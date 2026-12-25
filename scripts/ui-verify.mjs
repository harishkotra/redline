import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { readFileSync } from 'node:fs';

function palette(path) {
  const png = PNG.sync.read(readFileSync(path));
  const targets = { teal: [45, 212, 191], red: [255, 84, 112], amber: [255, 176, 32], green: [111, 227, 168] };
  const counts = Object.fromEntries(Object.keys(targets).map((k) => [k, 0]));
  const px = png.data;
  for (let i = 0; i < px.length; i += 4) {
    for (const [k, [r, g, b]] of Object.entries(targets)) {
      if (Math.abs(px[i] - r) < 24 && Math.abs(px[i + 1] - g) < 24 && Math.abs(px[i + 2] - b) < 24) counts[k]++;
    }
  }
  return { size: [png.width, png.height], counts };
}
console.log('PALETTE mid', JSON.stringify(palette('/tmp/redline-mid.png')));
console.log('PALETTE complete', JSON.stringify(palette('/tmp/redline-complete.png')));

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
await page.goto('http://127.0.0.1:4012/', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
const replayBtn = page.getByRole('button', { name: /Replay this finding/i }).first();
console.log('replay buttons:', await replayBtn.count());
if (await replayBtn.count()) {
  await replayBtn.scrollIntoViewIfNeeded();
  await replayBtn.click();
  await page.waitForTimeout(3000);
  console.log('replay columns:', await page.locator('.replay-columns').count());
  console.log('replay headings:', JSON.stringify(await page.locator('.replay-columns h3').allTextContents()));
  await page.screenshot({ path: '/tmp/redline-replay.png' });
}
console.log('errors:', errors.length ? errors.join('\n') : 'none');
await browser.close();
