import type { Finding, Hypothesis, ProtectedRoute, RouteInfo } from './types.ts';
import { BUDGET } from './graph.ts';

export interface TranscriptLike {
  transcriptId: string;
  requestLine: string;
  status: number;
  responseBody: string;
  path: string;
  method: string;
  ms: number;
}

export interface ReportInput {
  runId: string;
  model: string;
  baseUrl: string;
  startedAt: number;
  wallClockMs: number;
  requestsUsed: number;
  routes: RouteInfo[];
  hypotheses: Hypothesis[];
  findings: Finding[];
  protectedRoutes: ProtectedRoute[];
  transcripts: TranscriptLike[];
}

const fence = (s: string, n = 300) => s.replace(/\r/g, '').slice(0, n);

export function renderReport(input: ReportInput): string {
  const byId = new Map(input.transcripts.map((t) => [t.transcriptId, t]));
  const started = new Date(input.startedAt).toISOString();
  const lines: string[] = [];

  lines.push('# Redline engagement report');
  lines.push('');
  lines.push('| | |');
  lines.push('|---|---|');
  lines.push(`| Run | \`${input.runId}\` |`);
  lines.push(`| Target | \`http://127.0.0.1:4010\` (local teaching target) |`);
  lines.push(`| Model | \`${input.model}\` via \`${input.baseUrl}\` |`);
  lines.push(`| Started | ${started} |`);
  lines.push(`| Wall clock | ${(input.wallClockMs / 1000).toFixed(1)}s |`);
  lines.push(`| Requests | ${input.requestsUsed} / ${BUDGET} |`);
  lines.push(`| Findings | ${input.findings.length} |`);
  lines.push(`| Protected | ${input.protectedRoutes.length} |`);
  lines.push('');

  lines.push(`## Findings (${input.findings.length})`);
  lines.push('');
  if (input.findings.length === 0) {
    lines.push('_No finding survived verification. Refusals and errors are not findings._');
  }
  input.findings.forEach((f, i) => {
    const t = byId.get(f.transcriptId);
    lines.push(`### ${i + 1}. ${f.title} — ${f.severity.toUpperCase()}`);
    lines.push('');
    lines.push(`- **Route:** \`${f.route}\``);
    lines.push(`- **Transcript:** \`${f.transcriptId}\``);
    if (t) {
      lines.push(`- **Request:** \`${t.requestLine}\``);
      lines.push(`- **Status:** ${t.status} · ${t.ms}ms`);
      lines.push('');
      lines.push('Response evidence (first 300 chars):');
      lines.push('');
      lines.push('```text');
      lines.push(fence(t.responseBody));
      lines.push('```');
    }
    lines.push('');
    lines.push(`**Why this proves it:** ${f.why}`);
    lines.push('');
    lines.push('```bash');
    lines.push(f.repro);
    lines.push('```');
    lines.push('');
    lines.push(`_Proof marker machine-checked against the transcript: \`${f.proofMarker}\`_`);
    lines.push('');
  });

  lines.push(`## Protected (${input.protectedRoutes.length})`);
  lines.push('');
  lines.push('Routes that looked exploitable and refused. These are outcomes too.');
  lines.push('');
  if (input.protectedRoutes.length === 0) lines.push('_None recorded._');
  for (const p of input.protectedRoutes) {
    const t = byId.get(p.transcriptId);
    lines.push(`- **\`${p.route}\`** — HTTP ${p.status} · \`${p.transcriptId}\``);
    lines.push(`  - ${p.reason}`);
    if (t) lines.push(`  - Request: \`${t.requestLine}\``);
  }
  lines.push('');

  lines.push('## Hypotheses');
  lines.push('');
  lines.push('| Route | Status | Attempts | Reasoning |');
  lines.push('|---|---|---|---|');
  for (const h of input.hypotheses) {
    lines.push(
      `| \`${h.method} ${h.route}\` | ${h.status} | ${h.attempts.length} | ${h.reasoning.replace(/\|/g, '\\|').slice(0, 120)} |`,
    );
  }
  lines.push('');

  lines.push('## Scope and method');
  lines.push('');
  lines.push(`- Recon parsed ${input.routes.length} real routes from \`target/server.ts\`.`);
  lines.push(`- ${input.transcripts.length} HTTP transcripts recorded under \`runs/${input.runId}/transcripts.jsonl\`.`);
  lines.push('- Every finding is backed by a 2xx transcript whose body contains the quoted marker.');
  lines.push('- 401/403 responses cannot become findings; they are recorded as protected.');
  lines.push('- The target is a deliberately vulnerable app shipped in this repo. This is a teaching lab, not a scanner.');
  lines.push('');

  return lines.join('\n');
}
