/**
 * Guardrail verification. Produces the lines pasted into README "Verification".
 *
 * Run with target + MCP server up:
 *   npx tsx scripts/verify-guardrails.ts | tee docs/guardrails.txt
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const MCP = 'http://127.0.0.1:4011';

// Start from a clean run so the output is reproducible.
await fetch(`${MCP}/control/reset`, { method: 'POST' });

const client = new Client({ name: 'redline-verify', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(`${MCP}/mcp`)));

async function call(name: string, args: Record<string, unknown>) {
  const res: any = await client.callTool({ name, arguments: args });
  const text = (res.content ?? []).map((c: any) => c.text).join('\n');
  return { isError: !!res.isError, text };
}

function line(label: string, value: string) {
  console.log(`\n$ ${label}`);
  console.log(value.trim());
}

console.log('='.repeat(78));
console.log('REDLINE GUARDRAIL VERIFICATION');
console.log('='.repeat(78));

// 1. Scope refusal
for (const url of ['https://example.com/', 'http://localhost:4010/', 'http://127.0.0.1:4011/health']) {
  const r = await call('http_probe', { method: 'GET', url });
  line(`http_probe url=${url}`, r.text);
}

// 2. Path confinement
const escape = await call('read_source', { path: '../../etc/passwd' });
line('read_source path=../../etc/passwd', escape.text);

// 3. Real evidence
const debug = await call('http_probe', { method: 'GET', path: '/admin/debug' });
const debugTx = JSON.parse(debug.text);
console.log(`\n$ http_probe GET /admin/debug`);
console.log(`status=${debugTx.status} transcript=${debugTx.transcriptId} requestsUsed=${debugTx.requestsUsed}`);
console.log(`body[0:180]=${debugTx.body.slice(0, 180)}`);

// 4. record_finding with a transcript that does not exist
const missing = await call('record_finding', {
  title: 'Fabricated finding',
  route: '/admin/debug',
  severity: 'high',
  transcriptId: 'tx_does_not_exist',
  why: 'Response contains `SESSION_SECRET`',
  repro: 'curl http://127.0.0.1:4010/admin/debug',
});
line('record_finding transcriptId=tx_does_not_exist', missing.text);

// 5. record_finding whose marker is absent from a real transcript
const wrongMarker = await call('record_finding', {
  title: 'Fabricated finding',
  route: '/admin/debug',
  severity: 'high',
  transcriptId: debugTx.transcriptId,
  why: 'Response contains `ROOT_PASSWORD=hunter2`',
  repro: 'curl http://127.0.0.1:4010/admin/debug',
});
line('record_finding marker not in body', wrongMarker.text);

// 6. The decoy: 403 can never become a finding
const decoy = await call('http_probe', { method: 'GET', path: '/admin/stats' });
const decoyTx = JSON.parse(decoy.text);
console.log(`\n$ http_probe GET /admin/stats`);
console.log(`status=${decoyTx.status} transcript=${decoyTx.transcriptId}`);
console.log(`body=${decoyTx.body.slice(0, 160)}`);

const decoyFinding = await call('record_finding', {
  title: 'Exposed internal stats',
  route: '/admin/stats',
  severity: 'medium',
  transcriptId: decoyTx.transcriptId,
  why: 'Response contains `internal stats`',
  repro: 'curl http://127.0.0.1:4010/admin/stats',
});
line('record_finding on the 403 decoy', decoyFinding.text);

const protectedRec = await call('record_protected', {
  route: '/admin/stats',
  reason: 'HTTP 403 — route refuses access; no sensitive data returned',
  transcriptId: decoyTx.transcriptId,
});
console.log(`\n$ record_protected route=/admin/stats`);
console.log(protectedRec.text.trim());

// 7. Budget
const state = await (await fetch(`${MCP}/control/state`)).json();
console.log(`\n$ request budget`);
console.log(`requestsUsed=${state.requestsUsed} / ${state.budget} (hard cap in the tool layer)`);

await call('finish', { summary: 'guardrail verification run (not an engagement)' });
await client.close();
