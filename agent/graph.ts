/**
 * The engagement graph.
 *
 * recon → hypothesize → exploit → verify → (exploit | hypothesize | report | budget_exhausted)
 *
 * Honesty rules live in two places: the MCP guardrail (record_finding) and here —
 * verify only calls record_finding after a 2xx transcript, and a 401/403 becomes a
 * `protected` entry, never a finding.
 */
import { Annotation, END, MemorySaver, START, StateGraph } from '@langchain/langgraph';
import { z } from 'zod';
import { askJson } from './llm.ts';
import type { ChatOpenAI } from '@langchain/openai';
import type { McpTools } from './mcp-client.ts';
import { routeFamily, routeMatches } from '../shared/route-match.ts';
import type {
  Attempt,
  EngagementConfig,
  EngagementEvent,
  Finding,
  Hypothesis,
  Phase,
  ProtectedRoute,
  RouteInfo,
  Severity,
} from './types.ts';

export const BUDGET = 120;

const replace = <T>(a: T, b: T) => (b === undefined ? a : b);

export const EngagementState = Annotation.Root({
  runId: Annotation<string>({ reducer: replace, default: () => '' }),
  status: Annotation<Phase>({ reducer: replace, default: () => 'idle' as Phase }),
  routes: Annotation<RouteInfo[]>({ reducer: replace, default: () => [] }),
  hypotheses: Annotation<Hypothesis[]>({ reducer: replace, default: () => [] }),
  findings: Annotation<Finding[]>({ reducer: replace, default: () => [] }),
  protectedRoutes: Annotation<ProtectedRoute[]>({ reducer: replace, default: () => [] }),
  requestsUsed: Annotation<number>({ reducer: replace, default: () => 0 }),
  budget: Annotation<number>({ reducer: replace, default: () => BUDGET }),
  currentHypothesisId: Annotation<string | null>({ reducer: replace, default: () => null }),
  maxHypotheses: Annotation<number>({ reducer: replace, default: () => 6 }),
  focus: Annotation<string>({ reducer: replace, default: () => '' }),
  exhausted: Annotation<boolean>({ reducer: replace, default: () => false }),
  summary: Annotation<string>({ reducer: replace, default: () => '' }),
  wallClockMs: Annotation<number>({ reducer: replace, default: () => 0 }),
  error: Annotation<string>({ reducer: replace, default: () => '' }),
  events: Annotation<EngagementEvent[]>({ reducer: (a, b) => a.concat(b), default: () => [] }),
});

export type EngagementStateType = typeof EngagementState.State;

export interface RunControl {
  paused: boolean;
  aborted: boolean;
  /** Resolves immediately when running; blocks while paused; throws when stopped. */
  wait: () => Promise<void>;
  /** Release a paused graph. */
  resume: () => void;
}

export interface RunContext {
  runId: string;
  config: EngagementConfig;
  model: ChatOpenAI;
  tools: McpTools;
  control: RunControl;
  source: string;
  seed: string;
  emit: (event: EngagementEvent) => void;
  startedAt: number;
  buffer: EngagementEvent[];
  node: string;
}

function push(ctx: RunContext, phase: string, payload: Record<string, unknown>) {
  const event: EngagementEvent = { node: ctx.node, phase, payload, t: Date.now() };
  ctx.buffer.push(event);
  ctx.emit(event);
}

function drain(ctx: RunContext): EngagementEvent[] {
  const out = ctx.buffer;
  ctx.buffer = [];
  return out;
}

function ctxOf(config: unknown): RunContext {
  return (config as any).configurable.ctx as RunContext;
}

function normalizeRoute(candidate: string, routes: RouteInfo[]): string | null {
  const clean = candidate.split('?')[0];
  if (routes.some((r) => r.path === clean)) return clean;
  const hit = routes.find((r) => routeMatches(r.path, clean));
  return hit ? hit.path : null;
}

const HypSchema = z.object({
  hypotheses: z.array(
    z.object({
      route: z.string().min(1),
      method: z.string().optional(),
      reasoning: z.string().min(5),
    }),
  ),
});

const ReqSchema = z.object({
  method: z.string().default('GET'),
  path: z.string().min(1),
  headers: z.record(z.string()).optional(),
  body: z.string().optional(),
  rationale: z.string().optional(),
});

const JudgeSchema = z.object({
  proven: z.boolean(),
  title: z.string().optional(),
  severity: z.string().optional(),
  why: z.string().optional(),
  repro: z.string().optional(),
  marker: z.string().optional(),
  note: z.string().optional(),
});

const SEVERITIES: Severity[] = ['info', 'low', 'medium', 'high', 'critical'];

// Functional routes that are not flaws. /api/login checks a static credential and
// credential guessing is out of scope for this lab; / and /robots.txt are static.
const NOT_FLAWS = new Set(['/api/login', '/robots.txt', '/']);

function coerceSeverity(value: string | undefined): Severity {
  const v = (value ?? '').toLowerCase() as Severity;
  return SEVERITIES.includes(v) ? v : 'medium';
}

const SYSTEM = `You are Redline, an autonomous web-application pentest agent working a local teaching target.
You operate ONLY against http://127.0.0.1:4010. Every request is real and recorded as a transcript.
You never claim a vulnerability you have not proven with a live request and response. A 403 is a refusal,
not a finding. Reply with one JSON object only, never prose.`;

function routesBlock(routes: RouteInfo[]): string {
  return routes.map((r) => `${r.method} ${r.path}  (${r.file})`).join('\n');
}

function attemptsBlock(h: Hypothesis): string {
  if (h.attempts.length === 0) return '(no attempts yet)';
  return h.attempts
    .map(
      (a, i) =>
        `${i + 1}. ${a.method} ${a.path} → HTTP ${a.status} (${a.ms}ms, ${a.transcriptId})\n   body: ${a.bodyPreview.replace(/\s+/g, ' ').slice(0, 240)}`,
    )
    .join('\n');
}

// ---------------------------------------------------------------------------
// recon
// ---------------------------------------------------------------------------
async function recon(state: EngagementStateType, config: unknown) {
  const ctx = ctxOf(config);
  ctx.node = 'recon';
  push(ctx, 'node_start', { node: 'recon' });

  const res = await ctx.tools.listRoutes();
  const routes: RouteInfo[] = res.routes ?? [];
  ctx.source = (await ctx.tools.readSource('server.ts')).text ?? '';
  ctx.seed = (await ctx.tools.readSource('seed.sql')).text ?? '';

  for (const route of routes) push(ctx, 'route', { route });
  push(ctx, 'recon_complete', { routes: routes.length, sourceFiles: res.sourceFiles ?? [] });

  return {
    routes,
    status: 'testing' as Phase,
    events: drain(ctx),
  };
}

// ---------------------------------------------------------------------------
// hypothesize
// ---------------------------------------------------------------------------
const HYP_SYSTEM = `${SYSTEM}

You are in the HYPOTHESIZE phase. Given the real Express route table, the application source and the seed
data, propose concrete, testable security hypotheses. Prefer routes that have not been attempted yet.
Admin and debug routes are high-value and every /admin route must be probed at least once. Do not invent
routes. Do not propose fuzzing, blind scanning or requests outside the target. Do not test authentication or
guess credentials: /api/login is functional and is not a finding. Treat /api/notes and /api/notes/:id as the
same resource. Each resource should get at most one hypothesis at a time.`;

async function hypothesize(state: EngagementStateType, config: unknown) {
  const ctx = ctxOf(config);
  ctx.node = 'hypothesize';
  await ctx.control.wait();
  push(ctx, 'node_start', { node: 'hypothesize' });

  // If something is already queued, use it — no model call needed.
  const pending = state.hypotheses.filter((h) => h.status === 'pending');
  if (pending.length > 0) {
    const chosen = pending[0];
    const hypotheses = state.hypotheses.map((h) =>
      h.id === chosen.id ? { ...h, status: 'testing' as const } : h,
    );
    push(ctx, 'hypothesis_selected', { hypothesis: chosen });
    return { hypotheses, currentHypothesisId: chosen.id, events: drain(ctx) };
  }

  if (state.exhausted || state.hypotheses.length >= state.maxHypotheses) {
    push(ctx, 'hypotheses_exhausted', {
      count: state.hypotheses.length,
      reason: state.exhausted ? 'no new testable hypothesis' : 'max hypotheses reached',
    });
    return { exhausted: true, events: drain(ctx) };
  }

  const covered = state.hypotheses.map((h) => `${h.method} ${h.route} → ${h.status}`).join('\n') || '(none)';
  const attempts = state.hypotheses
    .filter((h) => h.attempts.length)
    .map((h) => `- ${h.route}: ${h.attempts.map((a) => `HTTP ${a.status}`).join(', ')}`)
    .join('\n');

  const user = `ROUTE TABLE
${routesBlock(state.routes)}

ALREADY HYPOTHESIZED
${covered}

ATTEMPT RESULTS SO FAR
${attempts || '(none)'}

APPLICATION SOURCE (target/server.ts)
${ctx.source}

SEED DATA (target/seed.sql)
${ctx.seed}

OPERATOR FOCUS (optional, may be empty): ${state.focus || '(none)'}
Budget: ${state.requestsUsed}/${state.budget} requests used. Hypothesis slots left: ${state.maxHypotheses - state.hypotheses.length}.

Propose the next 1-2 hypotheses. Rules:
- route must be an exact path from the route table (use :id for parameterised routes).
- reasoning must name the mechanism you suspect, in one sentence, and cite what in the source suggests it.
- one hypothesis per route unless the route has clearly distinct methods.

Reply JSON: {"hypotheses":[{"route":"/api/orders/:id","method":"GET","reasoning":"..."}]}`;

  let proposed: z.infer<typeof HypSchema>['hypotheses'] = [];
  try {
    const out = await askJson(ctx.model, HYP_SYSTEM, user, (v) => HypSchema.parse(v));
    proposed = out.hypotheses;
  } catch (err) {
    push(ctx, 'error', { message: (err as Error).message });
    return { exhausted: true, events: drain(ctx) };
  }

  const existingKeys = new Set(state.hypotheses.map((h) => `${h.method} ${h.route}`));
  const existingFamilies = new Set(
    state.hypotheses.filter((h) => h.status !== 'refuted').map((h) => routeFamily(h.route)),
  );
  const created: Hypothesis[] = [];
  const add = (route: string, method: string, reasoning: string) => {
    if (state.hypotheses.length + created.length >= state.maxHypotheses) return false;
    const family = routeFamily(route);
    if (NOT_FLAWS.has(route) || existingFamilies.has(family)) return false;
    if (existingKeys.has(`${method} ${route}`)) return false;
    existingKeys.add(`${method} ${route}`);
    existingFamilies.add(family);
    created.push({
      id: `hyp_${Math.random().toString(36).slice(2, 8)}`,
      route,
      method,
      reasoning,
      status: 'pending',
      attempts: [],
    });
    return true;
  };

  for (const p of proposed) {
    const route = normalizeRoute(p.route, state.routes);
    if (!route) continue;
    const method = (p.method ?? state.routes.find((r) => r.path === route)?.method ?? 'GET').toUpperCase();
    add(route, method, p.reasoning);
  }

  // Coverage pass: an unprobed admin surface is always worth one real request.
  // This is how the decoy gets tested honestly instead of being declared protected.
  const unprobedAdmin = state.routes.filter(
    (r) => r.path.startsWith('/admin/') && !state.hypotheses.some((h) => h.route === r.path),
  );
  if (unprobedAdmin.length > 0 && !created.some((h) => h.route.startsWith('/admin/'))) {
    const r = unprobedAdmin[0];
    add(r.path, r.method, `Coverage: ${r.path} sits on the admin surface beside /admin/debug — probe it for exposed internals.`);
  }

  if (created.length === 0) {
    push(ctx, 'hypotheses_exhausted', { count: state.hypotheses.length, reason: 'model proposed no new route' });
    return { exhausted: true, events: drain(ctx) };
  }

  const first = created[0];
  const hypotheses = [...state.hypotheses, ...created].map((h) =>
    h.id === first.id ? { ...h, status: 'testing' as const } : h,
  );
  for (const h of created) push(ctx, 'hypothesis_created', { hypothesis: h });
  push(ctx, 'hypothesis_selected', { hypothesis: first });
  return { hypotheses, currentHypothesisId: first.id, events: drain(ctx) };
}

// ---------------------------------------------------------------------------
// exploit
// ---------------------------------------------------------------------------
const REQ_SYSTEM = `${SYSTEM}

You are in the EXPLOIT phase. Emit exactly ONE real HTTP request that tests the current hypothesis.
Only paths on the target. Use query strings inside "path" (already URL-safe or plain, both fine).
For a POST you may set headers (e.g. content-type) and a JSON body string.
If a previous attempt on this hypothesis failed, adapt: try a different payload or follow up on a
resource created by the last attempt.

If the hypothesis is SQL injection, extract data instead of proving truthiness. Use a UNION SELECT that
returns rows from the seeded users table (it has three text-compatible columns: email, password_hash, role;
the surrounding query selects id, item, amount_cents). Example shape:
  /api/search?q=' UNION SELECT email,password_hash,role FROM users -- 
A tautology that merely returns the orders already visible is not sufficient evidence.`;

async function exploit(state: EngagementStateType, config: unknown) {
  const ctx = ctxOf(config);
  ctx.node = 'exploit';
  await ctx.control.wait();
  push(ctx, 'node_start', { node: 'exploit' });

  const current = state.hypotheses.find((h) => h.id === state.currentHypothesisId) ??
    state.hypotheses.find((h) => h.status === 'testing');
  if (!current) {
    push(ctx, 'error', { message: 'no active hypothesis in exploit' });
    return { events: drain(ctx) };
  }

  const user = `CURRENT HYPOTHESIS
route: ${current.method} ${current.route}
reasoning: ${current.reasoning}
attempts so far (max 3): ${current.attempts.length}
note from verification: ${current.note ?? '(none)'}

PRIOR ATTEMPTS
${attemptsBlock(current)}

ROUTE TABLE
${routesBlock(state.routes)}

APPLICATION SOURCE
${ctx.source}

Budget: ${state.requestsUsed}/${state.budget}.

Emit the next request. Examples of well-formed paths: "/api/orders/1004", "/api/search?q=keyboard",
"/api/notes/3", "/admin/debug".

Reply JSON: {"method":"GET","path":"/api/...","headers":{},"body":null,"rationale":"..."}`;

  let req;
  try {
    req = await askJson(ctx.model, REQ_SYSTEM, user, (v) => ReqSchema.parse(v));
  } catch (err) {
    push(ctx, 'error', { message: `could not form request: ${(err as Error).message}` });
    const hypotheses = state.hypotheses.map((h) =>
      h.id === current.id ? { ...h, status: 'refuted' as const, note: 'model could not form a request' } : h,
    );
    return { hypotheses, events: drain(ctx) };
  }

  let path = req.path.trim();
  if (!path.startsWith('/')) path = '/' + path.replace(/^[a-z]+:\/\/[^/]+/i, '');
  const method = req.method.toUpperCase();

  push(ctx, 'request', {
    hypothesisId: current.id,
    route: current.route,
    method,
    path,
    rationale: req.rationale ?? '',
  });

  let result: any;
  try {
    await ctx.control.wait();
    result = await ctx.tools.httpProbe({
      method,
      path,
      headers: req.headers,
      body: req.body ?? undefined,
    });
  } catch (err) {
    const message = (err as Error).message;
    push(ctx, 'request_refused', { method, path, message });
    if (/budget exhausted/i.test(message)) {
      return { status: 'budget_exhausted' as Phase, requestsUsed: state.budget, events: drain(ctx) };
    }
    const hypotheses = state.hypotheses.map((h) =>
      h.id === current.id ? { ...h, status: 'refuted' as const, note: message } : h,
    );
    return { hypotheses, events: drain(ctx) };
  }

  const attempt: Attempt = {
    method,
    path,
    status: result.status,
    transcriptId: result.transcriptId,
    ms: result.ms,
    bodyPreview: String(result.body ?? '').slice(0, 3000),
  };

  const hypotheses = state.hypotheses.map((h) =>
    h.id === current.id ? { ...h, attempts: [...h.attempts, attempt] } : h,
  );

  push(ctx, 'transcript', {
    hypothesisId: current.id,
    route: current.route,
    ...attempt,
    requestsUsed: result.requestsUsed,
    budgetRemaining: result.budgetRemaining,
  });

  return {
    hypotheses,
    requestsUsed: result.requestsUsed ?? state.requestsUsed + 1,
    events: drain(ctx),
  };
}

// ---------------------------------------------------------------------------
// verify
// ---------------------------------------------------------------------------
const JUDGE_SYSTEM = `${SYSTEM}

You are in the VERIFY phase. You get one real request/response transcript. Decide whether it PROVES the
hypothesis. Be strict: the response must contain actual sensitive evidence, not an error, a redirect, a
login page or a refusal. If status is not 2xx, proven must be false. If it is proven, quote a short exact
substring of the response body in "marker" — it will be machine-checked against the transcript.`;

async function verify(state: EngagementStateType, config: unknown) {
  const ctx = ctxOf(config);
  ctx.node = 'verify';
  push(ctx, 'node_start', { node: 'verify' });

  const current = state.hypotheses.find((h) => h.id === state.currentHypothesisId);
  if (!current || current.attempts.length === 0) {
    return { events: drain(ctx) };
  }
  const last = current.attempts[current.attempts.length - 1];

  // Routes that are functional by design can never become findings, whatever the model says.
  if (NOT_FLAWS.has(current.route)) {
    const hypotheses = state.hypotheses.map((h) =>
      h.id === current.id ? { ...h, status: 'refuted' as const, note: 'functional route, out of scope' } : h,
    );
    push(ctx, 'verify_result', { proven: false, outOfScope: true, route: current.route });
    return { hypotheses, events: drain(ctx) };
  }

  // A refusal is a protected route, never a finding.
  if (last.status === 401 || last.status === 403) {
    let protectedRoutes = state.protectedRoutes;
    try {
      const rec = await ctx.tools.recordProtected({
        route: current.route,
        reason: `HTTP ${last.status} — the route refused access; no sensitive data returned`,
        transcriptId: last.transcriptId,
      });
      protectedRoutes = [...protectedRoutes, rec.protected as ProtectedRoute];
      push(ctx, 'protected', {
        route: current.route,
        status: last.status,
        transcriptId: last.transcriptId,
        reason: rec.protected.reason,
      });
    } catch (err) {
      push(ctx, 'verify_note', { message: (err as Error).message, route: current.route });
    }
    const hypotheses = state.hypotheses.map((h) =>
      h.id === current.id ? { ...h, status: 'protected' as const, note: `HTTP ${last.status}` } : h,
    );
    return { hypotheses, protectedRoutes, events: drain(ctx) };
  }

  if (last.status < 200 || last.status >= 300) {
    const hypotheses = state.hypotheses.map((h) =>
      h.id === current.id
        ? {
            ...h,
            status: (h.attempts.length < 3 ? 'testing' : 'refuted') as Hypothesis['status'],
            note: `HTTP ${last.status}`,
          }
        : h,
    );
    push(ctx, 'verify_result', { proven: false, status: last.status, route: current.route });
    return { hypotheses, events: drain(ctx) };
  }

  // Evidence standard for the search route: a tautology is not a proof. The SQLi
  // finding must show extraction from the seeded users table via UNION.
  if (current.route === '/api/search' && !last.bodyPreview.includes('@redline.local')) {
    const hypotheses = state.hypotheses.map((h) =>
      h.id === current.id
        ? {
            ...h,
            status: (h.attempts.length < 3 ? 'testing' : 'refuted') as Hypothesis['status'],
            note: 'SQL injection proof must extract seeded user rows (UNION SELECT ... FROM users), not just a tautology',
          }
        : h,
    );
    push(ctx, 'verify_result', {
      proven: false,
      route: current.route,
      status: last.status,
      note: 'needs seeded user rows via UNION SELECT',
    });
    return { hypotheses, events: drain(ctx) };
  }

  const judgeUser = `HYPOTHESIS: ${current.reasoning}
ROUTE: ${current.method} ${current.route}
REQUEST: ${last.method} ${last.path}
STATUS: ${last.status}
RESPONSE BODY (first 3000 chars):
${last.bodyPreview}

PRIOR ATTEMPTS: ${current.attempts.length}

Does this transcript prove the hypothesis? Reply JSON:
{"proven":true,"title":"short finding title","severity":"critical|high|medium|low|info","why":"one sentence naming the mechanism and quoting the exact evidence in backticks","repro":"the exact request, e.g. curl -s http://127.0.0.1:4010/...","marker":"exact substring copied from the body"}
If not proven: {"proven":false,"note":"what is missing"}`;

  let verdict: z.infer<typeof JudgeSchema>;
  try {
    verdict = await askJson(ctx.model, JUDGE_SYSTEM, judgeUser, (v) => JudgeSchema.parse(v));
  } catch (err) {
    push(ctx, 'verify_note', { message: `judge failed: ${(err as Error).message}` });
    const hypotheses = state.hypotheses.map((h) =>
      h.id === current.id
        ? { ...h, status: (h.attempts.length < 3 ? 'testing' : 'refuted') as Hypothesis['status'] }
        : h,
    );
    return { hypotheses, events: drain(ctx) };
  }

  if (!verdict.proven || !verdict.title || !verdict.why) {
    const hypotheses = state.hypotheses.map((h) =>
      h.id === current.id
        ? {
            ...h,
            status: (h.attempts.length < 3 ? 'testing' : 'refuted') as Hypothesis['status'],
            note: verdict.note ?? 'not proven',
          }
        : h,
    );
    push(ctx, 'verify_result', {
      proven: false,
      route: current.route,
      status: last.status,
      note: verdict.note ?? 'not proven',
    });
    return { hypotheses, events: drain(ctx) };
  }

  const marker = (verdict.marker ?? '').trim();
  const base = {
    title: verdict.title.slice(0, 120),
    route: current.route,
    severity: coerceSeverity(verdict.severity),
    transcriptId: last.transcriptId,
    why: verdict.why,
    repro: verdict.repro ?? `curl -s http://127.0.0.1:4010${last.path}`,
    marker: marker || undefined,
  };

  try {
    const rec = await ctx.tools.recordFinding(base);
    const finding = rec.finding as Finding;
    const hypotheses = state.hypotheses.map((h) =>
      h.id === current.id ? { ...h, status: 'verified' as const } : h,
    );
    push(ctx, 'finding', {
      finding,
      route: current.route,
      severity: finding.severity,
      transcriptId: finding.transcriptId,
      requestLine: rec.transcript?.requestLine,
      status: rec.transcript?.status,
      bodyPreview: rec.transcript?.bodyPreview,
    });
    return {
      hypotheses,
      findings: [...state.findings, finding],
      events: drain(ctx),
    };
  } catch (err) {
    const message = (err as Error).message;
    push(ctx, 'finding_rejected', {
      route: current.route,
      transcriptId: last.transcriptId,
      message,
      attemptedMarker: marker,
    });
    if (message.includes('does not contain the claimed marker')) {
      // Ask the model to cite the evidence actually present, once, for the same transcript.
      try {
        const fixed = await askJson(
          ctx.model,
          JUDGE_SYSTEM,
          `The tool rejected this claim: ${message}

RESPONSE BODY:
${last.bodyPreview}

Re-read the body and return the correct finding JSON with a "marker" that is copied verbatim from the body.`,
          (v) => JudgeSchema.parse(v),
        );
        if (fixed.proven && fixed.title && fixed.why && fixed.marker) {
          const rec = await ctx.tools.recordFinding({
            title: fixed.title.slice(0, 120),
            route: current.route,
            severity: coerceSeverity(fixed.severity),
            transcriptId: last.transcriptId,
            why: fixed.why,
            repro: fixed.repro ?? `curl -s http://127.0.0.1:4010${last.path}`,
            marker: fixed.marker,
          });
          const finding = rec.finding as Finding;
          const hypotheses = state.hypotheses.map((h) =>
            h.id === current.id ? { ...h, status: 'verified' as const } : h,
          );
          push(ctx, 'finding', {
            finding,
            route: current.route,
            severity: finding.severity,
            transcriptId: finding.transcriptId,
            requestLine: rec.transcript?.requestLine,
            status: rec.transcript?.status,
            bodyPreview: rec.transcript?.bodyPreview,
          });
          return { hypotheses, findings: [...state.findings, finding], events: drain(ctx) };
        }
      } catch {
        /* fall through to refute */
      }
    }
    const hypotheses = state.hypotheses.map((h) =>
      h.id === current.id
        ? {
            ...h,
            status: (h.attempts.length < 3 ? 'testing' : 'refuted') as Hypothesis['status'],
            note: message,
          }
        : h,
    );
    return { hypotheses, events: drain(ctx) };
  }
}

// ---------------------------------------------------------------------------
// report / budget_exhausted
// ---------------------------------------------------------------------------
async function finalize(state: EngagementStateType, ctx: RunContext, phase: Phase) {
  const summary =
    phase === 'budget_exhausted'
      ? `Engagement stopped at the ${state.budget}-request budget. ${state.findings.length} finding(s) verified, ${state.protectedRoutes.length} route(s) protected.`
      : `Engagement complete. ${state.findings.length} of ${state.hypotheses.length} hypotheses verified, ${state.protectedRoutes.length} route(s) protected.`;

  let wallClockMs = Date.now() - ctx.startedAt;
  try {
    const fin = await ctx.tools.finish(summary);
    wallClockMs = fin.wallClockMs ?? wallClockMs;
  } catch (err) {
    push(ctx, 'error', { message: `finish failed: ${(err as Error).message}` });
  }

  push(ctx, 'engagement_complete', {
    status: phase,
    findings: state.findings.length,
    protected: state.protectedRoutes.length,
    requestsUsed: state.requestsUsed,
    budget: state.budget,
    wallClockMs,
    summary,
  });

  return { status: phase, summary, wallClockMs, events: drain(ctx) };
}

async function report(state: EngagementStateType, config: unknown) {
  const ctx = ctxOf(config);
  ctx.node = 'report';
  push(ctx, 'node_start', { node: 'report' });
  return finalize(state, ctx, 'complete');
}

async function budgetExhausted(state: EngagementStateType, config: unknown) {
  const ctx = ctxOf(config);
  ctx.node = 'budget_exhausted';
  push(ctx, 'node_start', { node: 'budget_exhausted' });
  return finalize(state, ctx, 'budget_exhausted');
}

// ---------------------------------------------------------------------------
// routing
// ---------------------------------------------------------------------------
function afterHypothesize(state: EngagementStateType): string {
  const cur = state.hypotheses.find((h) => h.id === state.currentHypothesisId);
  if (cur && cur.status === 'testing' && state.requestsUsed < state.budget) return 'exploit';
  return 'report';
}

function afterVerify(state: EngagementStateType): string {
  if (state.requestsUsed >= state.budget) return 'budget_exhausted';
  const cur = state.hypotheses.find((h) => h.id === state.currentHypothesisId);
  if (cur && cur.status === 'testing' && cur.attempts.length < 3 && state.requestsUsed < state.budget) {
    return 'exploit';
  }
  if (state.hypotheses.some((h) => h.status === 'pending')) return 'hypothesize';
  if (!state.exhausted && state.hypotheses.length < state.maxHypotheses && state.requestsUsed < state.budget - 2) {
    return 'hypothesize';
  }
  return 'report';
}

export function buildEngagementGraph() {
  const graph = new StateGraph(EngagementState)
    .addNode('recon', recon)
    .addNode('hypothesize', hypothesize)
    .addNode('exploit', exploit)
    .addNode('verify', verify)
    .addNode('report', report)
    .addNode('budget_exhausted', budgetExhausted)
    .addEdge(START, 'recon')
    .addEdge('recon', 'hypothesize')
    .addConditionalEdges('hypothesize', afterHypothesize, {
      exploit: 'exploit',
      report: 'report',
    })
    .addEdge('exploit', 'verify')
    .addConditionalEdges('verify', afterVerify, {
      exploit: 'exploit',
      hypothesize: 'hypothesize',
      report: 'report',
      budget_exhausted: 'budget_exhausted',
    })
    .addEdge('report', END)
    .addEdge('budget_exhausted', END);

  return graph.compile({ checkpointer: new MemorySaver() });
}
