// Test: iPad neu laden -> gleicher Raum-Code, Kameras verbinden sich selbst neu, Spiel geht weiter
import { chromium } from '/tmp/npmw/node_modules/playwright-core/index.mjs';
const PEER = { host: 'localhost', port: 9000, path: '/myapp', secure: false };
const URL = 'http://localhost:8080/', exe = '/usr/bin/google-chrome';
const hb = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const host = await (await hb.newContext({ viewport: { width: 1180, height: 820 } })).newPage();
await host.addInitScript((p) => { window.DARTLENS_PEER = p; }, PEER);
await host.goto(URL); await host.click('#asHost');
await host.waitForFunction(() => /^\d{4}$/.test(document.querySelector('#roomcode')?.textContent));
const code = await host.textContent('#roomcode'); console.log('Raum', code);
await host.click('#qrclose'); await host.click('#go');
const cams = [];
for (const ci of [0, 1]) {
  const b = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=/tmp/cam${ci}.y4m`] });
  const p = await (await b.newContext({ viewport: { width: 844, height: 390 } })).newPage();
  await p.addInitScript((peer) => { window.DARTLENS_PEER = peer; }, PEER);
  await p.goto(URL + '?raum=' + code); cams.push(p);
}
const chips = () => host.evaluate(() => [...document.querySelectorAll('.chip')].map((c) => c.textContent).join(', '));
await host.waitForTimeout(3500); console.log('vorher:', await chips());
await host.reload(); await host.click('#asHost');
await host.waitForFunction(() => /^\d{4}$/.test(document.querySelector('#roomcode')?.textContent), null, { timeout: 30000 });
console.log('Raum nach Neuladen', await host.textContent('#roomcode'), '| Fortsetzen-Knopf:', await host.isVisible('#resume'));
await host.click('#qrclose').catch(() => {});
await host.click('#resume');
for (let i = 0; i < 12; i++) { await host.waitForTimeout(1000); const c = await chips(); const t = await host.evaluate(() => [...document.querySelectorAll('.slot')].map((e) => e.firstChild?.textContent).join(' ')); console.log(i + 1 + 's', c, '|', t); }
for (const p of cams) console.log('Handy:', await p.textContent('#cst'));
process.exit(0);
