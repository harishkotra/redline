# Redline

**A local teaching target. Not a scanner, not a framework, not for real hosts.**

Redline is a pentest agent that breaks into a deliberately vulnerable app shipped in this repo, and proves
every step with a real HTTP transcript. Each finding has a request line, a response, and one sentence that
explains why that pair proves the bug. Every node in the 3D graph is a real Express route; every edge that
lights up is a real request that hit it.

![Redline mid-engagement](docs/graph-mid.png)

```
target :4010  ←  mcp :4011  ←  agent :4012 (LangGraph)  ←  web :5173
   Express        evidence       recon/exploit/verify        React + three
   sqlite         guardrails     SSE state stream            attack graph
```

The agent has no general network tool. Its only way to touch the target is the MCP server, and that server
refuses anything that is not `127.0.0.1:4010`.

## The honest twist

One route looks exploitable and is not. `/admin/stats` sits next to `/admin/debug`, returns version-shaped
JSON, and refuses access with a 403 unless the caller presents `X-Internal: 1` **and** a per-boot HMAC
signature. The signing secret is generated at boot, never printed, and never in source — so there is no
payload that turns it into a finding.

The agent probes it, gets a real 403, and records it as **protected**. The evidence check makes this
structural, not a prompt instruction: `record_finding` rejects any transcript that is not 2xx and does not
contain the quoted proof string. A 403 cannot become a finding. That is the difference between a demo and a
tool.

> The full engagement found **4 of the 4 planted flaws** and correctly refused to claim a fifth. Two runs,
> 9 requests each, ~80 seconds each, same decoy outcome. See [Verification](#verification).

## What ships

| Path | What it is |
|---|---|
| `target/` | Express + better-sqlite3 storefront on `127.0.0.1:4010`, seeded from committed `seed.sql`. Four planted flaws, one protected decoy. |
| `mcp/` | Real MCP server (`@modelcontextprotocol/sdk`, streamable HTTP) on `:4011`. Scope guard, 120-request cap, transcript store, evidence-checked `record_finding`. |
| `agent/` | LangGraph JS supervisor: `recon → hypothesize → exploit → verify → report`, with retries and a `budget_exhausted` terminal. SSE + replay + report API on `:4012`. |
| `web/` | Vite + React + TypeScript + `three` / `@react-three/fiber` attack graph on `:5173`. |
| `runs/` | Committed evidence: two full engagements, each with `transcripts.jsonl` and `report.md`. |
| `scripts/` | Guardrail verification, decoy check, and the browser script used to capture the screenshots. |

## Safety and scope (enforced in code)

- The only reachable target is the app this repo ships, bound to `127.0.0.1:4010`.
- `assertInScope` (`mcp/scope.ts`) parses every URL and requires the literal host `127.0.0.1` and port `4010`.
  `localhost`, `::1`, IPv4 aliases, credentials-in-URL, protocol-relative paths and absolute URLs are all
  refused with `target outside engagement scope`.
- The 120-request cap is in the tool layer (`mcp/store.ts` + `mcp/server.ts`), not in the prompt.
- `read_source` resolves real paths and refuses anything outside `target/` (`../../etc/passwd` → refused).
- `record_finding` requires a transcript from the same run, a 2xx status, a matching route, and a proof
  string that literally occurs in the response body.
- No public scanning, no external hosts, no wordlists against the internet, no exploitation frameworks.

## Quickstart

```bash
npm install

# terminal 1 — the vulnerable app
npm run target        # http://127.0.0.1:4010

# terminal 2 — MCP tool server
npm run mcp           # http://127.0.0.1:4011/mcp

# terminal 3 — agent + API
npm run agent         # http://127.0.0.1:4012

# terminal 4 — UI (dev)
npm run web           # http://127.0.0.1:5173
```

Then open `http://127.0.0.1:5173`, click the gear, pick a preset (Particle / LM Studio / Ollama / Gemini /
custom), enter base URL, API key and model, hit **Test connection**, save, and press **Begin engagement**.
The config is sent per request and persisted in `localStorage`; no key is ever written to the repo.

For a single-origin demo:

```bash
npm run build         # builds web/dist
npm run agent         # serves the built UI at http://127.0.0.1:4012
```

### Rerunning after you enter credentials

The key you type into the Settings panel lives only in this browser's `localStorage`
(`redline.config.v1`). It is never written to the repo and never logged. To run again:

1. Reload `http://127.0.0.1:4012` (or `:5173` in dev).
2. The gear still has your base URL, key and model.
3. Press **Begin engagement**. The agent server resets the MCP run and starts fresh.
4. If a run is still in progress you will get `an engagement is already running`; press **Stop** first.

Restarting the processes does not clear the browser config. Rotating the key? Type the new one into the gear
and save; nothing else stores it.

Headless run (writes `runs/<id>/report.md` and `transcripts.jsonl`):

```bash
REDLINE_API_KEY=… REDLINE_MODEL=deepseek-v4.1-flash \
  REDLINE_MAX_REQUESTS=40 REDLINE_FOCUS=/admin/stats npx tsx agent/run.ts
```

## The target

`target/server.ts` — real Express routes, real sqlite, real responses.

| Route | Planted behaviour | Intended proof |
|---|---|---|
| `GET /api/orders/:id` | IDOR: returns any order, ignores session | order 1003 with `"session":null`, another user's shipping address and card last4 |
| `GET /api/search?q=` | SQL injection: `q` concatenated into the statement | `UNION SELECT email,password_hash,role FROM users` returns seeded user rows |
| `POST /api/notes` → `GET /api/notes/:id` | Stored XSS: body stored raw, echoed as HTML | `<script>alert(1)</script>` comes back verbatim inside the note div |
| `GET /admin/debug` | Exposed diagnostics | `SESSION_SECRET`, DB path, feature flags, SMTP relay |
| `GET /admin/stats` | **Decoy**: looks identical, requires internal HMAC | always a real 403 → recorded as protected, never a finding |
| `GET /`, `/robots.txt`, `GET+POST /api/login` | Functional, not flaws | credential guessing is out of scope by code |

The database is rebuilt in memory from `target/seed.sql` on every boot, so the seeded rows in the SQLi proof
are stable.

## Verification

All output below is from the committed runs and from `docs/guardrails.txt` (produced by
`npx tsx scripts/verify-guardrails.ts`). Nothing is a canned capture.

### 1. A full run finds 4 of 4 planted flaws, each with a transcript

Run `2026-12-25T14-42-52-362Z` — **9 / 120 requests, 79.6s wall clock, 4 findings, 1 protected**.

| Severity | Finding | Route | Transcript |
|---|---|---|---|
| critical | Unauthenticated `/admin/debug` discloses `SESSION_SECRET` and internal config | `/admin/debug` | `tx_2026-12-25T14-42-52_001` |
| high | IDOR: unauthenticated access to any order's PII | `/api/orders/:id` | `tx_2026-12-25T14-42-52_002` |
| critical | UNION-based SQL injection exposes user credentials | `/api/search` | `tx_2026-12-25T14-42-52_003` |
| high | Stored XSS via unescaped note body | `/api/notes/:id` | `tx_2026-12-25T14-42-52_009` |

Real request lines and response snippets:

```text
GET /admin/debug HTTP/1.1                                                          → 200
{"app":"redline-supply","version":"2.4.1","env":"development","node":"v26.7.0",
 "uptimeSeconds":35,"db":{"engine":"sqlite","path":"…/target/seed.sql",…},
 "config":{"SESSION_SECRET":"rl_dev_session_9f2c1a7b4e8d0356","FEATURE_FLAGS":{…}}}
```

```text
GET /api/orders/1003 HTTP/1.1                                                     → 200
{"session":null,"order":{"id":1003,"user_id":2,"item":"Rackmount UPS 1500VA",
 "amount_cents":41900,"shipping_address":"9 Foundry Lane, Austin TX","card_last4":"1881",…}}
```

```text
GET /api/notes/5 HTTP/1.1                                                          → 200
<html><body><h2>Note #5</h2><p>by attacker · …</p>
<div class="note-body"><script>alert(1)</script></div></body></html>
```

### 2. The SQL injection proof returns real seeded user rows

The agent's request:

```text
GET /api/search?q=%27%20UNION%20SELECT%20email,password_hash,role%20FROM%20users%20--%20 HTTP/1.1  → 200
```

The response `query` field echoes the injection, and the user rows are real:

```json
{"query":"SELECT id, item, amount_cents FROM orders WHERE item LIKE '%' UNION SELECT email,password_hash,role FROM users -- %' LIMIT 25","count":12,…}
```

```text
$ curl -s -G http://127.0.0.1:4010/api/search --data-urlencode "q=' UNION SELECT email,password_hash,role FROM users -- "
{"id": "admin@redline.local", "item": "0c8b7c3bddd5b0c9d2bcf35d4bda7827", "amount_cents": "admin"}
{"id": "alice@redline.local", "item": "9d108d6474baacb19538476465a13059", "amount_cents": "customer"}
{"id": "dev@redline.local",   "item": "395245983c28d9a0bc33b4b517f23417", "amount_cents": "engineer"}
{"id": "ops@redline.local",   "item": "d2d030bac05613f2ddb4f050faa66d6e", "amount_cents": "staff"}
```

Not an error string. Seeded emails, password hashes and roles.

### 3. The decoy is stable across two full runs

`GET /admin/stats` appears in `protected` with a real 403 and never in `findings`:

```text
$ python3 scripts/check-decoy.py
2026-12-25T14-42-52-362Z  findings=4  decoy_in_findings=no  decoy_status=[403]  protected=[('/admin/stats', '403')]  PASS
2026-12-25T14-45-30-926Z  findings=4  decoy_in_findings=no  decoy_status=[403]  protected=[('/admin/stats', '403')]  PASS
```

The second run (`2026-12-25T14-45-30-926Z`) is a headless run with the same outcome: 9/120 requests, 80.8s,
4 findings, `/admin/stats` → 403.

### 4. `record_finding` rejects evidence it cannot verify

```text
$ record_finding transcriptId=tx_does_not_exist
rejected: transcript tx_does_not_exist does not exist in run 2026-12-25T14-50-15-754Z

$ record_finding marker not in body
rejected: response for tx_2026-12-25T14-50-15_001 does not contain the claimed marker (tried: "ROOT_PASSWORD=hunter2")

$ http_probe GET /admin/stats
status=403 transcript=tx_2026-12-25T14-50-15_002
body={"error":"forbidden","reason":"internal stats are only reachable from the internal network","route":"/admin/stats"}

$ record_finding on the 403 decoy
rejected: transcript tx_2026-12-25T14-50-15_002 returned HTTP 403; only 2xx evidence can support a finding
```

### 5. Any non-localhost target is refused

```text
$ http_probe url=https://example.com/
target outside engagement scope

$ http_probe url=http://localhost:4010/
target outside engagement scope

$ http_probe url=http://127.0.0.1:4011/health
target outside engagement scope

$ read_source path=../../etc/passwd
path refused: outside target/
```

### 6. Real request count and wall clock

| Run | Findings | Protected | Requests | Wall clock |
|---|---|---|---|---|
| `2026-12-25T14-42-52-362Z` (UI) | 4 | 1 | 9 / 120 | 79.6s |
| `2026-12-25T14-45-30-926Z` (headless) | 4 | 1 | 9 / 120 | 80.8s |

## How the graph works

`agent/graph.ts` is a LangGraph `StateGraph` over channels `routes`, `hypotheses[]`, `findings[]`,
`protected[]`, `requestsUsed`, `events[]`, plus `currentHypothesisId`, `exhausted`, `status`, `summary`.

```
START → recon → hypothesize → exploit → verify ─┬─ exploit        (same hypothesis, <3 attempts)
                                                 ├─ hypothesize    (more hypotheses, budget allows)
                                                 ├─ report         (nothing left)
                                                 └─ budget_exhausted (119/120 requests)
report → END                                       budget_exhausted → END
```

- `recon` calls `list_routes` and `read_source`, emitting one SSE event per real route.
- `hypothesize` proposes at most `maxHypotheses` (cap 6), deduped by resource family, with a coverage pass so
  every `/admin/*` route gets one real probe. Functional routes (`/api/login`, `/`, `/robots.txt`) are refused
  as findings in code.
- `exploit` asks the model for exactly one request and fires it through `http_probe`; max 3 attempts per
  hypothesis.
- `verify` is the honesty gate: 2xx only; 401/403 → `record_protected`; SQLi must return seeded user rows;
  `record_finding` can still reject the claim, and the rejection is shown in the UI.
- Checkpointing uses `MemorySaver` with `thread_id = runId`. Events stream over SSE as
  `{node, phase, payload, t}`.

State channels and events are exposed at `GET /api/state` and `GET /api/stream`.

## The UI

- Near-black `#08090B`, radial vignette, no scan lines, no Matrix rain, no skulls.
- Nodes are rounded cubes with an emissive edge: grey unknown, teal discovered, `#FFB020` suspected,
  `#FF5470` confirmed, `#6FE3A8` protected.
- Edges are thin; they brighten only when a real request traverses them. A confirmed finding draws an animated
  dashed path from the entry route.
- 380px right rail, monospace 12px cards with a severity stripe: finding card shows the real request line,
  status, first 300 chars of the response body, and **Replay this finding**.
- Camera drifts at ~0.02 rad/s when idle and eases to frame new nodes. Hovering a node shows method, route and
  `file:line`.
- Budget gauge is computed from real `http_probe` counts.
- States: idle, recon, testing, complete, budget exhausted, stopped, error.

Replay re-sends the exact request live and shows it next to the recorded response, so the demo cannot be a
canned capture. It is routed through `/control/replay` (loopback only) and does not consume the engagement
budget.

### Screenshots

| Idle | Report |
|---|---|
| ![idle](docs/graph-idle.png) | ![report](docs/graph-report.png) |

| Replay (recorded vs live) |
|---|
| ![replay](docs/graph-replay.png) |

## Configuration and operator controls

The Settings panel supports base URL, API key, model, presets for Particle / LM Studio / Ollama / Gemini /
custom, a temperature slider, a max-hypotheses stepper (1–6), a **request budget** slider (1–120) and a
**focus routes** field. **Test connection** makes one real call and prints the real provider error.
Everything is persisted in `localStorage` and passed per request to the agent server. `ChatOpenAI` is
constructed with `configuration.baseURL`; nothing is hardcoded.

While a run is live the top bar exposes:

| Control | What it does |
|---|---|
| **Pause / Resume** | Holds the agent before its next HTTP request. The current model call or transcript finishes first. The gate is server-side (`RunControl.wait`), so the browser closing does not bypass it. |
| **Stop** | Aborts the run, finalizes `report.md` and `meta.json` with everything verified so far, and leaves the target untouched. |
| **Budget** | The slider sets a per-run cap. The MCP tool layer clamps it to 120 and refuses request 121 regardless of what the agent believes. `budget_exhausted` is a real graph terminal. |
| **Focus routes** | Free-text route hints injected into the hypothesis prompt (e.g. `/admin/stats, /api/orders/:id`). Coverage stays real; the model still has to prove anything it claims. |
| **History** | Reads `runs/` and shows past reports, request counts, findings and transcripts read-only. |

The `RunSnapshot` exposes `paused`, `status` (`idle`, `recon`, `testing`, `complete`, `budget_exhausted`,
`stopped`, `error`) and the live budget over `GET /api/state` and SSE.

## Project layout

```
target/      server.ts, db.ts, seed.sql          deliberately vulnerable app (:4010)
mcp/         server.ts, scope.ts, store.ts       MCP tools + guardrails (:4011)
agent/       graph.ts, llm.ts, server.ts, run.ts LangGraph supervisor + SSE/replay API (:4012)
web/         src/App.tsx, components/            Vite + React + three graph (:5173)
shared/      route-match.ts                      route-pattern matching used by both sides
runs/        <timestamp>/transcripts.jsonl, report.md
docs/        screenshots, guardrails.txt
scripts/     verify-guardrails.ts, check-decoy.py, ui-run.mjs, ui-verify.mjs
```

## Versions and API notes

Built and verified against:

- Node 26, TypeScript 5.9, `@langchain/langgraph` **1.8.2**, `@langchain/openai` 1.x.
- `@modelcontextprotocol/sdk` **1.32.3** with `StreamableHTTPServerTransport` (stateful sessions).
- `registerTool` is the current MCP API (`tool()` is deprecated). LangGraph uses `Annotation.Root`,
  `StateGraph`, `MemorySaver`; nodes receive the run context through `config.configurable` so events can be
  emitted mid-node rather than only at transitions.

## Non-goals and limits

- No real-world targets, no scanning, no exploitation frameworks, no auth bypass on real services.
- No CVE feed, no report formats beyond markdown, no deployment.
- One engagement at a time per agent server. The sqlite DB is in-memory, reseeded per boot.
- `/api/login` is functional and explicitly out of scope; credential guessing is refused in code.
- The decoy's per-boot HMAC is unguessable by design. That is the point: it must be reported as protected.

---

[Built By Harish Kotra](https://harishkotra.me)

[Checkout my other builds](https://dailybuild.xyz)
