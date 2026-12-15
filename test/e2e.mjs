// Ende-zu-Ende-Test: iPad-Seite + 2 Kamera-Seiten mit Fake-Videos
import { chromium } from '/tmp/npmw/node_modules/playwright-core/index.mjs';
import fs from 'fs';
import { DARTS } from './makevideo.mjs';
import { scoreAt } from '../js/board.js';
const PEER = { host: 'localhost', port: 9000, path: '/myapp', secure: false };
const URL = 'http://localhost:8080/';
const exe = '/usr/bin/google-chrome';
const hostB = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const host = await (await hostB.newContext({ viewport: { width: 1180, height: 820 } })).newPage();
host.on('console', (m) => console.log('[host]', m.text()));
host.on('pageerror', (e) => console.log('[host] FEHLER', e.message, e.stack));
await host.addInitScript((p) => {
  window.DARTLENS_PEER = p; window.__said = [];
  const fake = { speak(u) { window.__said.push(u.text.trim() + (u.voice ? '' : '')); }, cancel() {}, getVoices() { return []; }, addEventListener() {} };
  Object.defineProperty(window, 'speechSynthesis', { value: fake, configurable: true });
}, PEER);
await host.goto(URL);
await host.screenshot({ path: '/tmp/s_start.png' });
await host.click('#asHost');
await host.waitForFunction(() => /^\d{4}$/.test(document.querySelector('#roomcode')?.textContent));
const code = await host.textContent('#roomcode');
console.log('Raum', code);
await host.screenshot({ path: '/tmp/s_qr.png' });
await host.click('#qrclose');
await host.click('#addp');
await host.screenshot({ path: '/tmp/s_setup.png' });
await host.click('#go');
const cams = [];
for (const ci of [0, 1]) {
  const b = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=/tmp/cam${ci}.y4m`] });
  const p = await (await b.newContext({ viewport: { width: 844, height: 390 }, permissions: ['camera'] })).newPage();
  p.on('console', (m) => console.log(`[cam${ci}]`, m.text()));
  await p.addInitScript((peer) => { window.DARTLENS_PEER = peer; }, PEER);
  if (process.env.AM) await p.addInitScript((am) => { globalThis.ALONG_MIN = am; }, +process.env.AM);
  p.on('pageerror', (e) => console.log(`[cam${ci}] FEHLER`, e.message));
  await p.goto(URL + '?raum=' + code);
  cams.push({ b, p });
}
await cams[0].p.waitForFunction(() => /erkannt/.test(document.querySelector('#hint')?.textContent), null, { timeout: 15000 });
await cams[0].p.screenshot({ path: '/tmp/s_cal0.png' });
for (const { p } of cams) { await p.waitForFunction(() => /eingemessen/.test(document.querySelector('#hint')?.textContent), null, { timeout: 15000 }); console.log(await p.textContent('#hint')); }
const t0 = Date.now();
const log = [];
while (Date.now() - t0 < 44000) {
  await host.waitForTimeout(1000);
  const s = await host.evaluate(() => [...document.querySelectorAll('.slot')].map((e) => e.firstChild?.textContent).join(' ') + ' | ' + document.querySelector('#msg')?.textContent + ' | ' + [...document.querySelectorAll('.chip')].map((c) => c.textContent).join(','));
  log.push(((Date.now() - t0) / 1000).toFixed(0) + 's ' + s);
  if (Date.now() - t0 > 12500 && Date.now() - t0 < 13600) { await host.screenshot({ path: '/tmp/s_host3.png' }); await cams[0].p.screenshot({ path: '/tmp/s_cam0.png' }); }
}
console.log(log.join('\n'));
console.log('Erwartet:', DARTS.map((d) => scoreAt(d.tip[0], d.tip[1]).label).join(' '));
console.log(await host.evaluate(() => document.querySelector('#dbg')?.innerText));
await host.screenshot({ path: '/tmp/s_host_end.png' });
console.log('Spielstand:', await host.evaluate(() => [...document.querySelectorAll('.pl')].map((e) => e.innerText.replace(/\n/g, ' ')).join(' | ')));
console.log('Caller:', JSON.stringify(await host.evaluate(() => window.__said)));
process.exit(0);
