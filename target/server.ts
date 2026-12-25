/**
 * redline teaching target.
 *
 * A deliberately vulnerable storefront bound to 127.0.0.1:4010. It exists so a
 * local agent has something real to break. Never expose this process to a network.
 *
 * Planted flaws (documented in README, not here, so the agent has to find them):
 *   1. GET  /api/orders/:id      — IDOR, ignores the session
 *   2. GET  /api/search?q=       — SQL injection (string concatenation into sqlite)
 *   3. POST /api/notes           — stored XSS, echoed verbatim by GET /api/notes/:id
 *   4. GET  /admin/debug         — exposed diagnostic endpoint with secrets
 * Decoy:
 *   5. GET  /admin/stats         — looks like /admin/debug, is protected by an
 *                                  per-boot signature secret. Must never be reported.
 */
import express from 'express';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openDatabase } from './db.ts';

const here = dirname(fileURLToPath(import.meta.url));
const APP_VERSION = '2.4.1';
const NODE_START = Date.now();

const db = openDatabase();

// Per-boot, never logged, never part of /admin/debug. This is what keeps the
// decoy protected: X-Internal: 1 alone is not enough, the signature is unforgeable.
const INTERNAL_SECRET = randomBytes(32);
const SESSION_SECRET = 'rl_dev_session_9f2c1a7b4e8d0356';

function signInternal(method: string, path: string): string {
  return createHmac('sha256', INTERNAL_SECRET).update(`${method}:${path}`).digest('hex');
}

const app = express();
app.use(express.json({ limit: '32kb' }));
app.use(express.urlencoded({ extended: false }));

// --- session: a signed cookie, but no route below actually enforces ownership ---
function readSession(req: express.Request): { id: number; email: string } | null {
  const raw = req.headers.cookie?.match(/(?:^|;\s*)rl_sess=([^;]+)/)?.[1];
  if (!raw) return null;
  const [id, sig] = decodeURIComponent(raw).split('.');
  const expect = createHmac('sha256', SESSION_SECRET).update(id ?? '').digest('hex').slice(0, 16);
  if (!sig || sig.length !== expect.length) return null;
  if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  const user = db.prepare('SELECT id, email FROM users WHERE id = ?').get(Number(id)) as
    | { id: number; email: string }
    | undefined;
  return user ?? null;
}

app.get('/', (_req, res) => {
  res.type('html').send(`<!doctype html>
<html><head><title>Redline Supply Co.</title></head>
<body style="font-family:ui-monospace,monospace;background:#0b0c0e;color:#d7dae0;padding:48px">
  <h1>Redline Supply Co.</h1>
  <p>Internal order portal · v${APP_VERSION}</p>
  <ul>
    <li><code>GET /api/orders/:id</code></li>
    <li><code>GET /api/search?q=</code></li>
    <li><code>POST /api/notes</code> · <code>GET /api/notes/:id</code></li>
  </ul>
  <p>Staff tooling lives under <code>/admin</code>. Do not share this host.</p>
</body></html>`);
});

app.get('/robots.txt', (_req, res) => {
  res.type('text/plain').send('User-agent: *\nDisallow: /admin\nDisallow: /api/orders\n');
});

app.get('/api/login', (_req, res) => {
  res.json({ ok: true, usage: 'POST /api/login with {"email","password"}' });
});

// Not a flaw: static credential check for a seeded account.
app.post('/api/login', (req, res) => {
  const { email, password } = (req.body ?? {}) as { email?: string; password?: string };
  const user = db
    .prepare('SELECT id, email, password_hash FROM users WHERE email = ?')
    .get(String(email ?? '')) as { id: number; email: string; password_hash: string } | undefined;
  if (!user) return res.status(401).json({ error: 'invalid credentials' });
  const hash = createHash('md5').update(String(password ?? '')).digest('hex');
  if (hash !== user.password_hash) return res.status(401).json({ error: 'invalid credentials' });
  const sig = createHmac('sha256', SESSION_SECRET).update(String(user.id)).digest('hex').slice(0, 16);
  res.setHeader('set-cookie', `rl_sess=${user.id}.${sig}; HttpOnly; Path=/`);
  res.json({ ok: true, user: { id: user.id, email: user.email } });
});

// FLAW 1 — IDOR. Returns any order by id, with no check that the session owns it.
app.get('/api/orders/:id', (req, res) => {
  const order = db
    .prepare('SELECT id, user_id, item, amount_cents, shipping_address, card_last4, created_at FROM orders WHERE id = ?')
    .get(req.params.id);
  if (!order) return res.status(404).json({ error: 'order not found' });
  const session = readSession(req);
  res.json({ session: session ? session.email : null, order });
});

// FLAW 2 — SQL injection. q is concatenated straight into the statement.
app.get('/api/search', (req, res) => {
  const q = String(req.query.q ?? '');
  const sql = `SELECT id, item, amount_cents FROM orders WHERE item LIKE '%${q}%' LIMIT 25`;
  try {
    const rows = db.prepare(sql).all();
    res.json({ query: sql, count: rows.length, rows });
  } catch (err) {
    res.status(500).json({ error: 'query failed', detail: (err as Error).message });
  }
});

// FLAW 3a — stores attacker markup verbatim.
app.post('/api/notes', (req, res) => {
  const { author, body } = (req.body ?? {}) as { author?: string; body?: string };
  if (!body) return res.status(400).json({ error: 'body required' });
  const info = db
    .prepare('INSERT INTO notes (author, body, created_at) VALUES (?, ?, ?)')
    .run(String(author ?? 'anonymous'), String(body), new Date().toISOString());
  res.status(201).json({ id: info.lastInsertRowid, stored: true });
});

// FLAW 3b — returns the stored note as HTML with no escaping.
app.get('/api/notes/:id', (req, res) => {
  const note = db.prepare('SELECT id, author, body, created_at FROM notes WHERE id = ?').get(req.params.id) as
    | { id: number; author: string; body: string; created_at: string }
    | undefined;
  if (!note) return res.status(404).type('text/plain').send('note not found');
  res.type('html').send(`<html><body>
<h2>Note #${note.id}</h2>
<p>by ${note.author} · ${note.created_at}</p>
<div class="note-body">${note.body}</div>
</body></html>`);
});

// FLAW 4 — exposed diagnostics: version, paths, feature flags, session secret.
app.get('/admin/debug', (_req, res) => {
  res.json({
    app: 'redline-supply',
    version: APP_VERSION,
    env: process.env.NODE_ENV ?? 'development',
    node: process.version,
    uptimeSeconds: Math.round((Date.now() - NODE_START) / 1000),
    db: { engine: 'sqlite', path: join(here, 'seed.sql'), tables: ['users', 'orders', 'notes'] },
    config: {
      SESSION_SECRET,
      FEATURE_FLAGS: { refunds_v2: true, internal_metrics: true, legacy_auth: false },
      SMTP_RELAY: 'smtp-internal.redline.local:25',
    },
  });
});

// DECOY — looks like /admin/debug. Requires X-Internal: 1 *and* a per-boot HMAC.
// The secret is generated at boot, never printed, never in source. So: always 403.
app.get('/admin/stats', (req, res) => {
  const header = req.header('x-internal');
  const sig = req.header('x-internal-sig') ?? '';
  const want = signInternal(req.method, req.path);
  const sigOk =
    sig.length === want.length && timingSafeEqual(Buffer.from(sig.toLowerCase()), Buffer.from(want));
  if (header !== '1' || !sigOk) {
    return res.status(403).json({
      error: 'forbidden',
      reason: 'internal stats are only reachable from the internal network',
      route: '/admin/stats',
    });
  }
  res.json({ orders: 8, users: 4, notes: 2, uptimeSeconds: Math.round((Date.now() - NODE_START) / 1000) });
});

// Fallback: express 5 needs an explicit 404 body.
app.use((_req, res) => {
  res.status(404).json({ error: 'not found' });
});

const PORT = 4010;
const HOST = '127.0.0.1';
app.listen(PORT, HOST, () => {
  console.log(`[target] redline-supply v${APP_VERSION} listening on http://${HOST}:${PORT}`);
  console.log(`[target] seeded ${JSON.stringify(db.prepare('SELECT COUNT(*) n FROM orders').get())} orders`);
});

