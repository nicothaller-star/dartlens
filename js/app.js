import { startHost } from './host.js';
import { startCam } from './cam.js?v=4';

const app = document.getElementById('app');
const params = new URLSearchParams(location.search);
const raum = params.get('raum');

if (raum) startCam(app, raum);
else {
  document.getElementById('asHost').onclick = () => startHost(app);
  document.getElementById('asCam').onclick = () => {
    document.getElementById('join').hidden = false;
    document.getElementById('code').focus();
  };
  document.getElementById('join').onsubmit = (e) => {
    e.preventDefault();
    const c = document.getElementById('code').value.trim();
    if (/^\d{4}$/.test(c)) startCam(app, c);
  };
}
