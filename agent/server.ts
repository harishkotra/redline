/**
 * Agent server — owns the engagement, streams events over SSE, and serves the
 * replay/report endpoints the web UI uses.
 *
 *   POST /api/engagement      start a run with a per-request model config
 *   GET  /api/stream          SSE: {type:'event'|'state'|'done'|'error'}
 *   GET  /api/state           current snapshot
 *   POST /api/replay          re-send a finding's exact request, live
 *   GET  /api/report          rendered report.md
 *   POST /api/report/export   write report.md into runs/<id>/
 *   POST /api/test-connection one real model call
 */
import express from 'express';
import { EventEmitter } from 'node:events';
import { writeFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildEngagementGraph, BUDGET, type RunContext, type RunControl } from './graph.ts';
import { makeModel, testConnection } from './llm.ts';
import { McpTools, mcpState, resetEngagementRun, MCP_CONTROL } from './mcp-client.ts';
import { renderReport, type TranscriptLike } from './report.ts';
import { DEFAULT_CONFIG, type EngagementConfig, type RunSnapshot } from './types.ts';

const PORT = 4012;
const app = express();
app.use(express.json({ limit: '1mb' }));

interface ActiveRun {
  runId: string;
  startedAt: number;
  config: EngagementConfig;
  emitter: EventEmitter;
  clients: Set<express.Response>;
  snapshot: RunSnapshot;
  transcripts: TranscriptLike[];
  report: string;
  finished: boolean;
  mcpDir: string;
  control: RunControl;
  stopped: boolean;
}

let active: ActiveRun | null = null;

function emptySnapshot(runId: string): RunSnapshot {
  return {
    runId,
    status: 'idle',
    node: 'idle',
    routes: [],
    hypotheses: [],
    findings: [],
    protectedRoutes: [],
    requestsUsed: 0,
    budget: BUDGET,
    events: [],
    summary: '',
    wallClockMs: 0,
    paused: false,
  };
}

function broadcast(run: ActiveRun, message: unknown) {
  const line = `data: ${JSON.stringify(message)}\n\n`;
  for (const res of run.clients) res.write(line);
}

function publicConfig(c: EngagementConfig): EngagementConfig {
  return { ...c, apiKey: c.apiKey ? '***' : '' };
}

/** Write the same meta.json the headless runner writes, so History can summarize UI runs. */
function writeMeta(run: ActiveRun) {
  const meta = {
    runId: run.runId,
    model: run.config.model,
    baseUrl: run.config.baseUrl,
    startedAt: new Date(run.startedAt).toISOString(),
    wallClockMs: run.snapshot.wallClockMs,
    requestsUsed: run.snapshot.requestsUsed,
    budget: run.snapshot.budget,
    findings: run.snapshot.findings.length,
    protected: run.snapshot.protectedRoutes.length,
    hypotheses: run.snapshot.hypotheses.map((h) => ({
      route: h.route,
      status: h.status,
      attempts: h.attempts.length,
    })),
    status: run.snapshot.status,
  };
  writeFileSync(join(run.mcpDir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
}

function validateConfig(raw: any): EngagementConfig {
  const c: EngagementConfig = {
    baseUrl: String(raw?.baseUrl ?? DEFAULT_CONFIG.baseUrl).replace(/\/+$/, ''),
    apiKey: String(raw?.apiKey ?? ''),
    model: String(raw?.model ?? DEFAULT_CONFIG.model),
    temperature: Math.min(2, Math.max(0, Number(raw?.temperature ?? DEFAULT_CONFIG.temperature))),
    maxHypotheses: Math.min(6, Math.max(1, Number(raw?.maxHypotheses ?? DEFAULT_CONFIG.maxHypotheses))),
    maxRequests: Math.min(BUDGET, Math.max(1, Number(raw?.maxRequests ?? DEFAULT_CONFIG.maxRequests))),
    focus: String(raw?.focus ?? '').slice(0, 500),
  };
  if (!/^https?:\/\//.test(c.baseUrl)) throw new Error('baseUrl must start with http:// or https://');
  if (!c.model) throw new Error('model is required');
  return c;
}

async function runEngagement(run: ActiveRun, ctx: RunContext) {
  try {
    const graph = buildEngagementGraph();
    const thread = { configurable: { thread_id: run.runId, ctx } };
    const stream = await graph.stream(
      {
        runId: run.runId,
        maxHypotheses: run.config.maxHypotheses,
        budget: run.config.maxRequests,
        focus: run.config.focus,
        status: 'recon',
      },
      { ...thread, streamMode: 'values', recursionLimit: 120 },
    );

    let last: any = null;
    for await (const values of stream as AsyncIterable<any>) {
      last = values;
      run.snapshot = {
        ...run.snapshot,
        ...values,
        runId: run.runId,
        node: ctx.node,
        budget: values.budget ?? run.config.maxRequests,
        paused: run.control.paused,
        events: (values.events ?? []).slice(-400),
      };
      broadcast(run, { type: 'state', state: run.snapshot });
    }

    const mcp = await mcpState();
    run.transcripts = (mcp.transcripts ?? []).filter((t: any) => t.kind !== 'replay');
    run.snapshot.wallClockMs = Date.now() - run.startedAt;
    run.snapshot.requestsUsed = mcp.requestsUsed ?? run.snapshot.requestsUsed;
    run.snapshot.budget = mcp.budget ?? run.config.maxRequests;
    run.snapshot.status = (last?.status ?? 'complete') as RunSnapshot['status'];
    run.snapshot.node = 'report';
    run.snapshot.summary = last?.summary ?? '';

    run.report = renderReport({
      runId: run.runId,
      model: run.config.model,
      baseUrl: run.config.baseUrl,
      startedAt: run.startedAt,
      wallClockMs: run.snapshot.wallClockMs,
      requestsUsed: run.snapshot.requestsUsed,
      budget: run.snapshot.budget,
      routes: run.snapshot.routes,
      hypotheses: run.snapshot.hypotheses,
      findings: run.snapshot.findings,
      protectedRoutes: run.snapshot.protectedRoutes,
      transcripts: run.transcripts,
    });
    writeFileSync(join(run.mcpDir, 'report.md'), run.report);
    writeMeta(run);
    run.finished = true;
    broadcast(run, { type: 'state', state: run.snapshot });
    broadcast(run, { type: 'done', snapshot: run.snapshot });
  } catch (err) {
    run.finished = true;
    if (run.stopped) {
      run.snapshot.status = 'stopped';
      run.snapshot.node = 'stopped';
      run.snapshot.summary = `Stopped by operator after ${run.snapshot.requestsUsed} requests.`;
      run.snapshot.wallClockMs = Date.now() - run.startedAt;
      const mcp = await mcpState().catch(() => null);
      if (mcp) {
        run.snapshot.requestsUsed = mcp.requestsUsed ?? run.snapshot.requestsUsed;
        run.snapshot.budget = mcp.budget ?? run.snapshot.budget;
        run.transcripts = (mcp.transcripts ?? []).filter((t: any) => t.kind !== 'replay');
      }
      run.report = renderReport({
        runId: run.runId,
        model: run.config.model,
        baseUrl: run.config.baseUrl,
        startedAt: run.startedAt,
        wallClockMs: run.snapshot.wallClockMs,
        requestsUsed: run.snapshot.requestsUsed,
        budget: run.snapshot.budget,
        routes: run.snapshot.routes,
        hypotheses: run.snapshot.hypotheses,
        findings: run.snapshot.findings,
        protectedRoutes: run.snapshot.protectedRoutes,
        transcripts: run.transcripts,
      });
      writeFileSync(join(run.mcpDir, 'report.md'), run.report);
      writeMeta(run);
      broadcast(run, { type: 'state', state: run.snapshot });
      broadcast(run, { type: 'done', snapshot: run.snapshot });
      return;
    }
    run.snapshot.status = 'error';
    run.snapshot.error = (err as Error).message;
    broadcast(run, { type: 'error', error: (err as Error).message });
    broadcast(run, { type: 'state', state: run.snapshot });
  }
}

app.post('/api/engagement', async (req, res) => {
  if (active && !active.finished) {
    res.status(409).json({ error: 'an engagement is already running' });
    return;
  }
  let config: EngagementConfig;
  try {
    config = validateConfig(req.body ?? {});
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
    return;
  }

  try {
    const reset = await resetEngagementRun(config.maxRequests);
    const tools = await McpTools.connect();
    const model = makeModel(config);
    const startedAt = Date.now();

    let resumeResolve: (() => void) | null = null;
    const control: RunControl = {
      paused: false,
      aborted: false,
      resume: () => {
        const resolve = resumeResolve;
        resumeResolve = null;
        resolve?.();
      },
      wait: async () => {
        if (control.aborted) throw new Error('STOPPED_BY_OPERATOR');
        if (!control.paused) return;
        await new Promise<void>((resolve) => {
          resumeResolve = resolve;
        });
        if (control.aborted) throw new Error('STOPPED_BY_OPERATOR');
      },
    };

    const run: ActiveRun = {
      runId: reset.runId,
      startedAt,
      config,
      emitter: new EventEmitter(),
      clients: new Set(),
      snapshot: emptySnapshot(reset.runId),
      transcripts: [],
      report: '',
      finished: false,
      mcpDir: reset.dir,
      control,
      stopped: false,
    };
    run.snapshot.status = 'recon';
    active = run;

    const ctx: RunContext = {
      runId: run.runId,
      config,
      model,
      tools,
      control,
      source: '',
      seed: '',
      startedAt,
      buffer: [],
      node: 'init',
      emit: (event) => {
        run.snapshot.node = event.node;
        broadcast(run, { type: 'event', event });
      },
    };

    res.json({
      ok: true,
      runId: run.runId,
      dir: reset.dir,
      model: config.model,
      config: publicConfig(config),
      budget: config.maxRequests,
    });

    void runEngagement(run, ctx).finally(() => {
      void tools.close();
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

app.get('/api/stream', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');
  if (active) {
    active.clients.add(res);
    res.write(`data: ${JSON.stringify({ type: 'state', state: active.snapshot })}\n\n`);
    if (active.report) res.write(`data: ${JSON.stringify({ type: 'report', report: active.report })}\n\n`);
  }
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  req.on('close', () => {
    clearInterval(ping);
    if (active) active.clients.delete(res);
  });
});

app.get('/api/state', (_req, res) => {
  if (!active) {
    res.json({ state: emptySnapshot(''), running: false });
    return;
  }
  res.json({
    state: active.snapshot,
    running: !active.finished,
    paused: active.control.paused,
    runId: active.runId,
    dir: active.mcpDir,
    model: active.config.model,
    config: publicConfig(active.config),
  });
});

app.get('/api/transcripts', (_req, res) => {
  res.json({ transcripts: active?.transcripts ?? [] });
});

app.post('/api/pause', (req, res) => {
  if (!active || active.finished) {
    res.status(409).json({ error: 'no running engagement' });
    return;
  }
  const paused = Boolean(req.body?.paused);
  active.control.paused = paused;
  active.snapshot.paused = paused;
  const event = {
    node: 'operator',
    phase: paused ? 'paused' : 'resumed',
    payload: { paused },
    t: Date.now(),
  };
  broadcast(active, { type: 'event', event });
  broadcast(active, { type: 'state', state: active.snapshot });
  if (!paused) active.control.resume();
  res.json({ ok: true, paused });
});

app.post('/api/stop', async (_req, res) => {
  if (!active || active.finished) {
    res.status(409).json({ error: 'no running engagement' });
    return;
  }
  active.stopped = true;
  active.control.aborted = true;
  active.control.paused = false;
  active.control.resume();
  active.snapshot.status = 'stopped';
  active.snapshot.paused = false;
  broadcast(active, {
    type: 'event',
    event: { node: 'operator', phase: 'stopped', payload: {}, t: Date.now() },
  });
  broadcast(active, { type: 'state', state: active.snapshot });
  res.json({ ok: true, stopped: true });
});

const RUNS_DIR = join(process.cwd(), 'runs');
app.get('/api/runs', (_req, res) => {
  let dirs: string[] = [];
  try {
    dirs = readdirSync(RUNS_DIR).filter((d) => /^[A-Za-z0-9._-]+$/.test(d));
  } catch {
    res.json({ runs: [] });
    return;
  }
  const runs = dirs
    .map((id) => {
      const metaPath = join(RUNS_DIR, id, 'meta.json');
      let meta: any = null;
      try {
        meta = JSON.parse(readFileSync(metaPath, 'utf8'));
      } catch {
        meta = null;
      }
      return {
        runId: id,
        findings: meta?.findings ?? null,
        protected: meta?.protected ?? null,
        requestsUsed: meta?.requestsUsed ?? null,
        budget: meta?.budget ?? 120,
        wallClockMs: meta?.wallClockMs ?? null,
        model: meta?.model ?? null,
        hasReport: existsSync(join(RUNS_DIR, id, 'report.md')),
      };
    })
    .sort((a, b) => (a.runId < b.runId ? 1 : -1));
  res.json({ runs });
});

app.get('/api/runs/:id', (req, res) => {
  const id = req.params.id;
  if (!/^[A-Za-z0-9._-]+$/.test(id)) {
    res.status(400).json({ error: 'invalid run id' });
    return;
  }
  const base = join(RUNS_DIR, id);
  if (!existsSync(base)) {
    res.status(404).json({ error: 'run not found' });
    return;
  }
  let report = '';
  let meta: any = null;
  try {
    report = readFileSync(join(base, 'report.md'), 'utf8');
  } catch {
    report = '';
  }
  try {
    meta = JSON.parse(readFileSync(join(base, 'meta.json'), 'utf8'));
  } catch {
    meta = null;
  }
  let transcripts: any[] = [];
  try {
    transcripts = readFileSync(join(base, 'transcripts.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    transcripts = [];
  }
  res.json({ runId: id, report, meta, transcripts });
});

app.post('/api/replay', async (req, res) => {
  const transcriptId = String(req.body?.transcriptId ?? '');
  if (!active) {
    res.status(404).json({ error: 'no engagement' });
    return;
  }
  const recorded = active.transcripts.find((t) => t.transcriptId === transcriptId);
  if (!recorded) {
    res.status(404).json({ error: `transcript ${transcriptId} not found` });
    return;
  }
  try {
    const r = await fetch(`${MCP_CONTROL}/control/replay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        method: recorded.method,
        path: recorded.path,
        headers: {},
        body: undefined,
      }),
    });
    if (!r.ok) {
      res.status(502).json({ error: (await r.json().catch(() => ({ error: r.statusText }))).error });
      return;
    }
    const live = await r.json();
    res.json({ recorded, live });
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});

app.get('/api/report', (_req, res) => {
  if (!active?.report) {
    res.status(404).json({ error: 'no report yet' });
    return;
  }
  res.type('text/markdown').send(active.report);
});

app.post('/api/report/export', (_req, res) => {
  if (!active?.report) {
    res.status(404).json({ error: 'no report yet' });
    return;
  }
  const path = join(active.mcpDir, 'report.md');
  writeFileSync(path, active.report);
  res.json({ ok: true, path });
});

app.post('/api/test-connection', async (req, res) => {
  let config: EngagementConfig;
  try {
    config = validateConfig(req.body ?? {});
  } catch (err) {
    res.status(400).json({ ok: false, error: (err as Error).message });
    return;
  }
  try {
    const out = await testConnection(config);
    res.json({ ...out, ok: true, model: config.model, baseUrl: config.baseUrl });
  } catch (err) {
    res.status(200).json({ ok: false, error: (err as Error).message, model: config.model, baseUrl: config.baseUrl });
  }
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, budget: BUDGET, running: !!active && !active.finished });
});

// If the web bundle has been built, serve it so the demo runs on one origin.
const dist = join(process.cwd(), 'web', 'dist');
if (existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api|mcp).*/, (_req, res) => res.sendFile(join(dist, 'index.html')));
}

app.listen(PORT, '127.0.0.1', () => {
  console.log(`[agent] listening on http://127.0.0.1:${PORT}`);
  console.log(`[agent] budget ${BUDGET} requests · target http://127.0.0.1:4010`);
});
