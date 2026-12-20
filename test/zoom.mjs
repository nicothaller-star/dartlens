// Zoom testen: digital (Handy ohne Kamera-Zoom) und echter Kamera-Zoom (vorgetäuscht)
import { chromium } from '/tmp/npmw/node_modules/playwright-core/index.mjs';
const PEER = { host: 'localhost', port: 9000, path: '/myapp', secure: false };
const exe = '/usr/bin/google-chrome';
for (const hw of [false, true, 'kaputt']) {
  const b = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=/tmp/cam0.y4m'] });
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 }, permissions: ['camera'] })).newPage();
  p.on('pageerror', (e) => console.log('FEHLER', e.message));
  await p.addInitScript(([peer, hw]) => {
    window.DARTLENS_PEER = peer;
    if (hw) {
      window.__zoom = [];
      MediaStreamTrack.prototype.getCapabilities = function () { return { zoom: { min: 1, max: 5, step: 0.1 } }; };
      let cur = 1;
      MediaStreamTrack.prototype.getSettings = function () { return { zoom: cur }; };
      MediaStreamTrack.prototype.applyConstraints = async function (c) { const z = c.zoom ?? c.advanced[0].zoom; window.__zoom.push(z); if (hw !== 'kaputt') cur = z; };
    }
  }, [PEER, hw]);
  await p.goto('http://localhost:8080/?raum=1234');
  await p.waitForFunction(() => /eingemessen/.test(document.querySelector('#hint')?.textContent), null, { timeout: 20000 });
  await p.screenshot({ path: `/tmp/z_${hw}_1.png` });
  for (let i = 0; i < 4; i++) await p.click('#zin');
  await p.waitForTimeout(400);
  console.log(hw === 'kaputt' ? 'Kamera ignoriert Zoom' : hw ? 'Kamera-Zoom' : 'Digital', 'nach 4x +:', await p.textContent('#zval'), '|', await p.textContent('#hint'));
  if (hw === true) {
    console.log('Zoom an Kamera gesendet:', await p.evaluate(() => window.__zoom.map((z) => z.toFixed(2)).join(' ')));
    await p.waitForFunction(() => /eingemessen/.test(document.querySelector('#hint')?.textContent), null, { timeout: 20000 });
    console.log('danach:', await p.textContent('#hint'));
  }
  console.log('Video-Transform:', await p.evaluate(() => document.querySelector('#vid').style.transform || '(keiner)'));
  await p.screenshot({ path: `/tmp/z_${hw}_2.png` });
  await b.close();
}
process.exit(0);
