import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';

const KEY = process.env.REDLINE_API_KEY;
if (!KEY) { console.error('set REDLINE_API_KEY'); process.exit(1); }

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));

await page.goto('http://127.0.0.1:4012/', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);

// Layout probes
const layout = await page.evaluate(() => {
  const rail = document.querySelector('.rail');
  const body = getComputedStyle(document.body);
  return {
    railWidth: rail ? getComputedStyle(rail).width : null,
    bodyBg: body.backgroundColor,
    canvas: !!document.querySelector('canvas'),
    begin: !!Array.from(document.querySelectorAll('button')).find((b) => /Begin engagement/i.test(b.textContent || '')),
  };
});
console.log('LAYOUT', JSON.stringify(layout));

// Settings: real connection test
await page.getByTitle('Model settings').click();
await page.waitForTimeout(300);
await page.getByLabel(/Base URL/i).fill('https://api.particle.ai/v1');
await page.getByLabel(/API key/i).fill(KEY);
await page.getByLabel(/^Model/i).fill('deepseek-v4.1-flash');
await page.getByRole('button', { name: /Test connection/i }).click();
await page.waitForTimeout(6000);
console.log('TEST:', (await page.locator('.test-result').textContent().catch(() => 'none'))?.trim());
await page.getByRole('button', { name: /^Save$/ }).click();
await page.waitForTimeout(400);

await page.getByRole('button', { name: /Begin engagement/i }).click();
console.log('started');

let mid = false;
let status = '';
for (let i = 0; i < 300; i++) {
  await page.waitForTimeout(1000);
  const s = await fetch('http://127.0.0.1:4012/api/state').then((r) => r.json());
  status = s.state.status;
  const finds = s.state.findings.length;
  if (i % 10 === 0) console.log(`t=${i}s status=${status} requests=${s.state.requestsUsed} findings=${finds} protected=${s.state.protectedRoutes.length} node=${s.state.node}`);
  if (!mid && finds >= 3) {
    mid = true;
    await page.screenshot({ path: '/tmp/redline-mid.png' });
    writeFileSync('/tmp/redline-mid-state.json', JSON.stringify(s.state, null, 2));
    console.log('MID screenshot at findings=' + finds);
  }
  if (status === 'complete' || status === 'budget_exhausted' || status === 'error') break;
}
await page.waitForTimeout(2500);
await page.screenshot({ path: '/tmp/redline-complete.png' });
const final = await fetch('http://127.0.0.1:4012/api/state').then((r) => r.json());
writeFileSync('/tmp/redline-final-state.json', JSON.stringify(final.state, null, 2));
console.log('FINAL', JSON.stringify({
  status: final.state.status,
  requests: final.state.requestsUsed,
  findings: final.state.findings.length,
  protected: final.state.protectedRoutes.length,
  wall: final.state.wallClockMs,
  titles: final.state.findings.map((f) => `[${f.severity}] ${f.title} -> ${f.route}`),
  protectedRoutes: final.state.protectedRoutes.map((p) => `${p.route} ${p.status}`),
}, null, 2));

// Report + replay
if (final.state.status === 'complete' || final.state.status === 'budget_exhausted') {
  await page.getByRole('button', { name: /^Report$/ }).first().click().catch(() => {});
  await page.waitForTimeout(800);
  await page.screenshot({ path: '/tmp/redline-report.png' });
  const exportRes = await page.evaluate(async () => {
    const r = await fetch('/api/report/export', { method: 'POST' });
    return r.json();
  });
  console.log('EXPORT', JSON.stringify(exportRes));
  await page.keyboard.press('Escape');
  await page.locator('.modal-backdrop').click({ position: { x: 10, y: 10 } }).catch(() => {});

  const replayBtn = page.getByRole('button', { name: /Replay this finding/i }).first();
  if (await replayBtn.count()) {
    await replayBtn.click();
    await page.waitForTimeout(3000);
    await page.screenshot({ path: '/tmp/redline-replay.png' });
    const cols = await page.locator('.replay-columns').count();
    console.log('REPLAY columns:', cols);
  }
}

console.log('console errors:', errors.length ? errors.join('\n') : 'none');
await browser.close();
