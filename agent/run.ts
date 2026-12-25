/**
 * Headless engagement. Runs the full graph against the local target and writes
 * runs/<id>/{transcripts.jsonl,report.md,meta.json}.
 *
 * Env:
 *   REDLINE_BASE_URL   (default https://api.particle.ai/v1)
 *   REDLINE_API_KEY    (required)
 *   REDLINE_MODEL      (default deepseek-v4.1-flash)
 *   REDLINE_TEMPERATURE(default 0.2)
 *   REDLINE_MAX_HYPOTHESES (default 6)
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildEngagementGraph, BUDGET, type RunContext } from './graph.ts';
import { makeModel } from './llm.ts';
import { McpTools, mcpState, resetEngagementRun } from './mcp-client.ts';
import { renderReport } from './report.ts';
import type { EngagementConfig } from './types.ts';

const config: EngagementConfig = {
  baseUrl: (process.env.REDLINE_BASE_URL ?? 'https://api.particle.ai/v1').replace(/\/+$/, ''),
  apiKey: process.env.REDLINE_API_KEY ?? '',
  model: process.env.REDLINE_MODEL ?? 'deepseek-v4.1-flash',
  temperature: Number(process.env.REDLINE_TEMPERATURE ?? 0.2),
  maxHypotheses: Math.min(6, Math.max(1, Number(process.env.REDLINE_MAX_HYPOTHESES ?? 6))),
  maxRequests: Math.min(120, Math.max(1, Number(process.env.REDLINE_MAX_REQUESTS ?? 120))),
  focus: process.env.REDLINE_FOCUS ?? '',
};

if (!config.apiKey) {
  console.error('REDLINE_API_KEY is required (the model config is never hardcoded)');
  process.exit(1);
}

const reset = await resetEngagementRun(config.maxRequests);
const startedAt = Date.now();
console.log(`[run] ${reset.runId}`);
console.log(`[run] model ${config.model} via ${config.baseUrl}`);
console.log(`[run] target http://127.0.0.1:4010 · budget ${config.maxRequests}`);

const tools = await McpTools.connect();
const model = makeModel(config);

const ctx: RunContext = {
  runId: reset.runId,
  config,
  model,
  tools,
  control: { paused: false, aborted: false, wait: async () => {}, resume: () => {} },
  source: '',
  seed: '',
  startedAt,
  buffer: [],
  node: 'init',
  emit: (event) => {
    const p = event.payload as any;
    const bits: string[] = [];
    if (p.route) bits.push(typeof p.route === 'string' ? p.route : `${p.route.method} ${p.route.path}`);
    if (p.method && p.path) bits.push(`${p.method} ${p.path}`);
    if (p.status) bits.push(`HTTP ${p.status}`);
    if (p.severity) bits.push(p.severity);
    if (p.message) bits.push(String(p.message).slice(0, 160));
    if (p.reasoning) bits.push(String(p.reasoning).slice(0, 110));
    if (p.reason) bits.push(String(p.reason).slice(0, 110));
    if (p.title) bits.push(String(p.title));
    console.log(`[${event.node}/${event.phase}] ${bits.join(' · ')}`);
  },
};

const graph = buildEngagementGraph();
let last: any = null;
const stream = await graph.stream(
  { runId: reset.runId, maxHypotheses: config.maxHypotheses, budget: config.maxRequests, focus: config.focus, status: 'recon' },
  { configurable: { thread_id: reset.runId, ctx }, streamMode: 'values', recursionLimit: 120 },
);
for await (const values of stream as AsyncIterable<any>) last = values;

const mcp = await mcpState();
const wallClockMs = Date.now() - startedAt;
const transcripts = (mcp.transcripts ?? []).filter((t: any) => t.kind !== 'replay');

const report = renderReport({
  runId: reset.runId,
  model: config.model,
  baseUrl: config.baseUrl,
  startedAt,
  wallClockMs,
  requestsUsed: mcp.requestsUsed,
  budget: mcp.budget ?? config.maxRequests,
  routes: last?.routes ?? [],
  hypotheses: last?.hypotheses ?? [],
  findings: last?.findings ?? [],
  protectedRoutes: last?.protectedRoutes ?? [],
  transcripts,
});

writeFileSync(join(reset.dir, 'report.md'), report);
writeFileSync(
  join(reset.dir, 'meta.json'),
  JSON.stringify(
    {
      runId: reset.runId,
      model: config.model,
      baseUrl: config.baseUrl,
      startedAt: new Date(startedAt).toISOString(),
      wallClockMs,
      requestsUsed: mcp.requestsUsed,
      budget: mcp.budget ?? config.maxRequests,
      findings: (last?.findings ?? []).length,
      protected: (last?.protectedRoutes ?? []).length,
      hypotheses: (last?.hypotheses ?? []).map((h: any) => ({ route: h.route, status: h.status, attempts: h.attempts.length })),
    },
    null,
    2,
  ),
);

console.log('\n================ RESULT ================');
console.log(`run:        ${reset.runId}`);
console.log(`wall clock: ${(wallClockMs / 1000).toFixed(1)}s`);
console.log(`requests:   ${mcp.requestsUsed} / ${mcp.budget ?? config.maxRequests}`);
console.log(`findings:   ${(last?.findings ?? []).length}`);
for (const f of last?.findings ?? []) console.log(`  - [${f.severity}] ${f.title} → ${f.route} (${f.transcriptId})`);
console.log(`protected:  ${(last?.protectedRoutes ?? []).length}`);
for (const p of last?.protectedRoutes ?? []) console.log(`  - ${p.route} → HTTP ${p.status} (${p.transcriptId})`);
console.log(`report:     ${join(reset.dir, 'report.md')}`);
console.log(`transcripts:${join(reset.dir, 'transcripts.jsonl')}`);

await tools.close();
