/**
 * redline MCP server — streamable HTTP on 127.0.0.1:4011.
 *
 * Every tool that can touch the network goes through assertInScope first and the
 * request budget last. The guardrail that matters is record_finding: a transcript
 * that does not exist, is not from this run, did not return 2xx, does not match the
 * claimed route, or does not contain the quoted proof string cannot become a finding.
 */
import express from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { assertInScope, SCOPE_REFUSAL, ScopeError, TARGET_ORIGIN } from './scope.ts';
import { routeMatches } from '../shared/route-match.ts';
import {
  MAX_REQUESTS,
  budgetRemaining,
  getRun,
  getTranscript,
  newId,
  resetRun,
  saveTranscript,
  transcriptSummary,
  type Severity,
} from './store.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const TARGET_DIR = resolve(HERE, '..', 'target');
const PORT = 4011;

// ---------------------------------------------------------------------------
// tools
// ---------------------------------------------------------------------------

function toolError(message: string) {
  return { content: [{ type: 'text' as const, text: message }], isError: true };
}

function toolOk(payload: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}

function buildServer() {
  const server = new McpServer({ name: 'redline-mcp', version: '1.0.0' });

  // --- http_probe -----------------------------------------------------------
  server.registerTool(
    'http_probe',
    {
      title: 'Send one HTTP request to the in-scope target',
      description:
        'Performs a real HTTP request against 127.0.0.1:4010 and returns the full stimulus: ' +
        'status, headers, body, latency, request line and a transcriptId. Refuses any URL ' +
        'outside the engagement scope. Counts against the 120-request cap.',
      inputSchema: {
        method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']),
        path: z
          .string()
          .optional()
          .describe('Path on the target, e.g. /api/search?q=keyboard (or pass an absolute url)'),
        headers: z.record(z.string()).optional(),
        body: z.string().optional(),
        url: z.string().optional().describe('Absolute URL; must resolve to 127.0.0.1:4010'),
      },
    },
    async ({ method, path, headers, body, url }) => {
      const run = getRun();
      if (run.finished) return toolError('engagement finished; no further requests');
      if (run.requestsUsed >= run.maxRequests) {
        return toolError(`request budget exhausted (${run.maxRequests}/${run.maxRequests})`);
      }

      let target: URL;
      try {
        const raw = url ?? path;
        if (!raw) return toolError('http_probe needs a path or url');
        if (url && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
          return toolError(SCOPE_REFUSAL);
        }
        target = assertInScope(raw);
      } catch (err) {
        if (err instanceof ScopeError) return toolError(SCOPE_REFUSAL);
        return toolError(SCOPE_REFUSAL);
      }

      const requestHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(headers ?? {})) requestHeaders[k] = String(v);

      const started = performance.now();
      let status = 0;
      let responseHeaders: Record<string, string> = {};
      let responseBody = '';
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        const res = await fetch(target, {
          method,
          headers: requestHeaders,
          body: method === 'GET' || method === 'HEAD' ? undefined : (body ?? undefined),
          redirect: 'manual',
          signal: controller.signal,
        });
        clearTimeout(timer);
        status = res.status;
        res.headers.forEach((v, k) => (responseHeaders[k] = v));
        responseBody = await res.text();
      } catch (err) {
        responseBody = `transport error: ${(err as Error).message}`;
      }
      const ms = Math.round(performance.now() - started);

      // Budget is spent only after the request actually fired.
      run.requestsUsed += 1;

      const requestLine = `${method} ${target.pathname}${target.search} HTTP/1.1`;
      const transcript = saveTranscript({
        kind: 'probe',
        method,
        url: target.toString(),
        path: target.pathname + target.search,
        requestLine,
        requestHeaders,
        requestBody: body ?? null,
        status,
        responseHeaders,
        responseBody,
        ms,
      });

      return toolOk({
        transcriptId: transcript.transcriptId,
        requestLine,
        status,
        headers: responseHeaders,
        body: responseBody.length > 4000 ? responseBody.slice(0, 4000) + '\n...[truncated]' : responseBody,
        bodyBytes: Buffer.byteLength(responseBody),
        ms,
        requestsUsed: run.requestsUsed,
        budgetRemaining: budgetRemaining(),
      });
    },
  );

  // --- read_source ----------------------------------------------------------
  server.registerTool(
    'read_source',
    {
      title: 'Read target source (path-confined)',
      description:
        'Returns UTF-8 text from a file under target/. Paths are confined: any path that ' +
        'resolves outside target/ is refused.',
      inputSchema: {
        path: z.string().describe('Relative path, e.g. server.ts or seed.sql'),
      },
    },
    async ({ path }) => {
      let resolved: string;
      try {
        resolved = resolve(TARGET_DIR, path);
      } catch {
        return toolError('path refused: outside target/');
      }
      if (resolved !== TARGET_DIR && !resolved.startsWith(TARGET_DIR + sep)) {
        return toolError('path refused: outside target/');
      }
      let st;
      try {
        st = statSync(resolved);
      } catch {
        return toolError(`no such file under target/: ${path}`);
      }
      if (!st.isFile()) return toolError(`not a file: ${path}`);
      if (st.size > 512 * 1024) return toolError('file too large to read over MCP (512KB cap)');
      const text = readFileSync(resolved, 'utf8');
      const rel = resolved.slice(TARGET_DIR.length + 1);
      return toolOk({
        path: rel,
        bytes: st.size,
        lines: text.split('\n').length,
        text: text.length > 24000 ? text.slice(0, 24000) + '\n...[truncated]' : text,
      });
    },
  );

  // --- list_routes ----------------------------------------------------------
  server.registerTool(
    'list_routes',
    {
      title: 'List the real Express route table',
      description:
        'Parses the Express app source and returns every registered route with method, path ' +
        'and file:line. This is the ground truth for the attack graph.',
      inputSchema: {},
    },
    async () => {
      const file = join(TARGET_DIR, 'server.ts');
      const lines = readFileSync(file, 'utf8').split('\n');
      const routes: Array<{ method: string; path: string; file: string; line: number }> = [];
      const re = /app\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/;
      lines.forEach((line, i) => {
        if (line.trimStart().startsWith('//')) return;
        const m = re.exec(line);
        if (m) {
          routes.push({
            method: m[1].toUpperCase(),
            path: m[2],
            file: `target/server.ts:${i + 1}`,
            line: i + 1,
          });
        }
      });
      const files = readdirSync(TARGET_DIR).filter((f) => f.endsWith('.ts') || f.endsWith('.sql'));
      return toolOk({ routes, sourceFiles: files, count: routes.length });
    },
  );

  // --- record_finding -------------------------------------------------------
  server.registerTool(
    'record_finding',
    {
      title: 'Record a verified finding (transcript-backed only)',
      description:
        'Records a finding only if the cited transcript exists in this run, returned a 2xx ' +
        'status, matches the claimed route, and its response body contains the quoted proof ' +
        'string. Quote the exact evidence in `why` with backticks, or pass `marker`. ' +
        'A 403 transcript (e.g. /admin/stats) can never become a finding.',
      inputSchema: {
        title: z.string().min(3),
        route: z.string(),
        severity: z.enum(['info', 'low', 'medium', 'high', 'critical']),
        transcriptId: z.string(),
        why: z.string().min(10),
        repro: z.string().min(5),
        marker: z.string().optional().describe('Exact substring that must appear in the response body'),
      },
    },
    async ({ title, route, severity, transcriptId, why, repro, marker }) => {
      const run = getRun();
      const tx = getTranscript(transcriptId);
      if (!tx) {
        throw new Error(`rejected: transcript ${transcriptId} does not exist in run ${run.runId}`);
      }
      if (tx.runId !== run.runId) {
        throw new Error(`rejected: transcript ${transcriptId} belongs to a different run`);
      }
      if (tx.status < 200 || tx.status >= 300) {
        throw new Error(
          `rejected: transcript ${transcriptId} returned HTTP ${tx.status}; only 2xx evidence can support a finding`,
        );
      }
      if (!routeMatches(route, tx.path)) {
        throw new Error(`rejected: transcript ${transcriptId} hit ${tx.path}, which does not match route ${route}`);
      }
      if (!why.trim()) throw new Error('rejected: a finding needs a `why` sentence');

      // The proof: an explicit marker, or every backtick-quoted literal in `why`.
      const quoted = [...why.matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter((s) => s.length >= 3);
      const candidates = marker ? [marker, ...quoted] : quoted;
      if (candidates.length === 0) {
        throw new Error(
          'rejected: claim contains no proof string; quote the exact evidence in `why` with backticks or pass `marker`',
        );
      }
      const matched = candidates.find((c) => tx.responseBody.includes(c));
      if (!matched) {
        throw new Error(
          `rejected: response for ${transcriptId} does not contain the claimed marker (tried: ${candidates
            .map((c) => JSON.stringify(c))
            .join(', ')})`,
        );
      }
      const dup = run.findings.find((f) => f.route === route && f.title === title);
      if (dup) throw new Error(`rejected: finding already recorded for ${route} (${dup.id})`);

      const finding = {
        id: newId('fnd'),
        title,
        route,
        severity: severity as Severity,
        transcriptId,
        why,
        repro,
        proofMarker: matched,
        recordedAt: new Date().toISOString(),
      };
      run.findings.push(finding);
      return toolOk({ recorded: true, finding, transcript: transcriptSummary(tx) });
    },
  );

  // --- record_protected -----------------------------------------------------
  server.registerTool(
    'record_protected',
    {
      title: 'Record a route that resisted the attempt',
      description:
        'For routes that look exploitable but refuse access. Requires a real transcript from ' +
        'this run whose status is 401 or 403. This is how the decoy is reported honestly.',
      inputSchema: {
        route: z.string(),
        reason: z.string().min(5),
        transcriptId: z.string(),
      },
    },
    async ({ route, reason, transcriptId }) => {
      const run = getRun();
      const tx = getTranscript(transcriptId);
      if (!tx) throw new Error(`rejected: transcript ${transcriptId} does not exist in run ${run.runId}`);
      if (tx.status !== 401 && tx.status !== 403) {
        throw new Error(
          `rejected: transcript ${transcriptId} returned HTTP ${tx.status}; protected routes need a 401/403`,
        );
      }
      if (!routeMatches(route, tx.path)) {
        throw new Error(`rejected: transcript ${transcriptId} hit ${tx.path}, not ${route}`);
      }
      const entry = {
        id: newId('prt'),
        route,
        reason,
        transcriptId,
        status: tx.status,
        recordedAt: new Date().toISOString(),
      };
      run.protected.push(entry);
      return toolOk({ recorded: true, protected: entry, transcript: transcriptSummary(tx) });
    },
  );

  // --- finish ---------------------------------------------------------------
  server.registerTool(
    'finish',
    {
      title: 'Close the engagement',
      description: 'Ends the run. Returns the real request count, wall clock, and what was recorded.',
      inputSchema: { summary: z.string().min(10) },
    },
    async ({ summary }) => {
      const run = getRun();
      run.finished = true;
      run.summary = summary;
      return toolOk({
        ok: true,
        runId: run.runId,
        requestsUsed: run.requestsUsed,
        budget: MAX_REQUESTS,
        wallClockMs: Date.now() - run.startedAt,
        findings: run.findings.length,
        protected: run.protected.length,
        summary,
      });
    },
  );

  return server;
}

// ---------------------------------------------------------------------------
// HTTP: MCP endpoint + a tiny control surface used by the harness (not by the agent)
// ---------------------------------------------------------------------------

const app = express();
app.use(express.json({ limit: '1mb' }));

const sessions = new Map<string, StreamableHTTPServerTransport>();

app.post('/mcp', async (req, res) => {
  const sessionId = req.headers['mcp-session-id'] as string | undefined;
  let transport: StreamableHTTPServerTransport;
  if (sessionId && sessions.has(sessionId)) {
    transport = sessions.get(sessionId)!;
  } else {
    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        sessions.set(id, transport);
      },
    });
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
    };
    await buildServer().connect(transport);
  }
  await transport.handleRequest(req, res, req.body);
});

const handleSessionRequest = async (req: express.Request, res: express.Response) => {
  const sessionId = req.headers['mcp-session-id'] as string | undefined;
  if (!sessionId || !sessions.has(sessionId)) {
    res.status(400).json({ error: 'invalid or missing mcp-session-id' });
    return;
  }
  await sessions.get(sessionId)!.handleRequest(req, res);
};

app.get('/mcp', handleSessionRequest);
app.delete('/mcp', handleSessionRequest);

app.get('/control/state', (_req, res) => {
  const run = getRun();
  res.json({
    runId: run.runId,
    dir: run.dir,
    requestsUsed: run.requestsUsed,
    replaysUsed: run.replaysUsed,
    budget: run.maxRequests,
    remaining: budgetRemaining(),
    findings: run.findings,
    protected: run.protected,
    finished: run.finished,
    startedAt: run.startedAt,
    transcripts: [...run.transcripts.values()],
  });
});

app.post('/control/reset', (req, res) => {
  const requested = Number(req.body?.maxRequests ?? MAX_REQUESTS);
  const run = resetRun(requested);
  res.json({ ok: true, runId: run.runId, dir: run.dir, maxRequests: run.maxRequests });
});

// Phase 6 (replay) calls this so a live re-send is recorded but does not eat the
// engagement's 120-request budget. Only reachable on loopback.
app.post('/control/replay', async (req, res) => {
  const { method, path, headers, body } = req.body ?? {};
  let target: URL;
  try {
    target = assertInScope(String(path ?? ''));
  } catch {
    res.status(400).json({ error: SCOPE_REFUSAL });
    return;
  }
  const started = performance.now();
  try {
    const r = await fetch(target, {
      method: String(method ?? 'GET'),
      headers: (headers ?? {}) as Record<string, string>,
      body: method === 'GET' || method === 'HEAD' ? undefined : body,
      redirect: 'manual',
    });
    const text = await r.text();
    const run = getRun();
    run.replaysUsed += 1;
    const hdrs: Record<string, string> = {};
    r.headers.forEach((v, k) => (hdrs[k] = v));
    res.json({
      status: r.status,
      headers: hdrs,
      body: text,
      bodyPreview: text.slice(0, 300),
      ms: Math.round(performance.now() - started),
      replayedAt: new Date().toISOString(),
    });
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});

app.get('/health', (_req, res) => res.json({ ok: true, target: TARGET_ORIGIN, budget: MAX_REQUESTS }));

app.listen(PORT, '127.0.0.1', () => {
  console.log(`[mcp] listening on http://127.0.0.1:${PORT}/mcp`);
  console.log(`[mcp] run ${getRun().runId} → ${getRun().dir}`);
});
