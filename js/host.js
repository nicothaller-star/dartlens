// iPad: Raum öffnen, Kameras verbinden, 501 spielen
/* global qrcode */
import { hostRoom } from './net.js';
import { Collector } from './collector.js';
import { scoreAt } from './board.js';
import { boardSVG, svgPoint, drawMarks, drawLines } from './boardsvg.js';
import { X01, checkout } from './game.js';
import { call, settings as cs, save as csave, voiceList } from './caller.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function startHost(root) {
  const cams = new Map(); // id -> {name, n, status, last}
  let camCount = 0;
  let code = null, game = null, sel = -1, debug = [], lastLines = null;
  let setup = { players: ['Spieler 1'], start: 501, doubleOut: true };
  try { Object.assign(setup, JSON.parse(localStorage.getItem('dartlens-setup')) || {}); } catch { /* leer */ }

  const net = hostRoom({
    onReady: (c) => { code = c; renderRoom(); },
    onCam: (id) => {
      const c = cams.get(id);
      if (c) { c.online = true; c.seen = Date.now(); } else cams.set(id, { n: ++camCount, status: null, online: true, seen: Date.now() });
      renderCams();
    },
    onClose: (id) => { const c = cams.get(id); if (c) { c.online = false; renderCams(); } },
    onMsg,
    onError: (e) => { $('#roomcode').textContent = 'Fehler: ' + (e.type || e.message); },
  });

  root.innerHTML = `
  <section class="host">
    <header class="bar">
      <div class="brand">DartLens</div>
      <div class="room">Raum <b id="roomcode">…</b></div>
      <div id="camchips" class="chips"></div>
      <button id="mute" class="ghost small"></button>
      <button id="qrbtn" class="ghost">Kamera verbinden</button>
    </header>
    <div id="qrpanel" class="qrpanel" hidden>
      <div id="qr"></div>
      <p>Mit der Handy-Kamera scannen, oder auf dem Handy die Seite öffnen, „Kamera“ wählen und den Code <b id="qrcode2"></b> eingeben. Am besten ein Handy links unten und eins rechts unten neben die Scheibe stellen.</p>
      <button id="qrclose" class="primary">Fertig</button>
    </div>
    <main id="hostmain"></main>
  </section>`;
  setInterval(() => {
    let changed = false;
    for (const c of cams.values()) if (c.online && Date.now() - c.seen > 5000) { c.online = false; changed = true; }
    if (changed) renderCams();
  }, 1000);
  $('#qrbtn').onclick = () => { $('#qrpanel').hidden = false; };
  const muteLabel = () => { $('#mute').textContent = cs.on ? 'Caller an' : 'Caller aus'; $('#mute').setAttribute('aria-pressed', String(cs.on)); };
  muteLabel();
  $('#mute').onclick = () => { cs.on = !cs.on; csave(); muteLabel(); if (!game) renderSetup(); };
  $('#qrclose').onclick = () => { $('#qrpanel').hidden = true; };
  renderSetup();

  function camUrl() { return location.origin + location.pathname + '?raum=' + code; }

  function renderRoom() {
    $('#roomcode').textContent = code;
    $('#qrcode2').textContent = code;
    try {
      const q = qrcode(0, 'M'); q.addData(camUrl()); q.make();
      $('#qr').innerHTML = q.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
    } catch { $('#qr').textContent = camUrl(); }
    if (!cams.size) $('#qrpanel').hidden = false;
  }

  function renderCams() {
    $('#camchips').innerHTML = cams.size
      ? [...cams.values()].map((c) => {
        const s = c.status;
        if (!c.online) return `<span class="chip bad">Kamera ${c.n}: getrennt, verbindet neu …</span>`;
        const ok = s && s.mode === 'run';
        return `<span class="chip ${ok ? 'ok' : 'wait'}">Kamera ${c.n}: ${ok ? (s.fps || 0) * 1 + ' Bilder/s' : 'misst Scheibe ein'}</span>`;
      }).join('')
      : '<span class="chip off">Keine Kamera</span>';
  }

  function onMsg(id, m) {
    const c = cams.get(id); if (!c) return;
    c.seen = Date.now();
    if (!c.online) c.online = true;
    if (m.type === 'status') { c.status = m; renderCams(); return; }
    if (m.type === 'dart') { addCamDart(id, m); return; }
    if (m.type === 'takeout') { takeout(); }
  }

  // Meldungen der Kameras zu Treffern zusammenführen
  const collector = new Collector({
    running: () => [...cams.values()].filter((c) => c.online && c.status?.mode === 'run').length,
    onHit: (h, evs) => {
      debug.unshift({ t: new Date().toLocaleTimeString(), evs, hit: h });
      debug = debug.slice(0, 30);
      lastLines = { lines: evs.map((e) => ({ dir: e.dir })), hit: h, n: game ? game.turn.length : 0 };
      if (game && game.state === 'throw') { game.add(h); afterThrow(h); }
    },
    onTakeout: () => {
      net.broadcast({ type: 'reset' });
      if (!game || (game.turn.length === 0 && game.state === 'throw')) return;
      nextTurn();
    },
  });
  const addCamDart = (id, ev) => collector.dart(id, ev);
  const takeout = () => collector.takeout();

  function nextTurn() {
    if (!game) return;
    if (game.state === 'won') return;
    // Darts nach 1 oder 2 Würfen gezogen: Caller sagt trotzdem die Punkte an
    const early = game.state === 'throw' && !game.bust && game.turn.length > 0 && game.turn.length < 3;
    const sum = game.turnSum();
    game.next();
    if (early) call.score(sum);
    sel = -1;
    net.broadcast({ type: 'reset' });
    renderGame();
    const rest = game.player.score;
    if (checkout(rest)) call.require(game.player.name, rest);
    else if (game.players.length > 1) call.next(game.player.name);
  }

  function afterThrow(hit) {
    renderGame();
    if (game.state === 'won') { call.gameShot(game.player.name); return; }
    if (game.bust) { call.bust(); return; }
    if (game.state === 'pull') call.score(game.turnSum());
    else if (hit) call.dart(hit);
  }

  // Spiel einrichten
  function renderSetup() {
    game = null;
    $('#hostmain').innerHTML = `
    <div class="setup">
      <h1>Neues Spiel</h1>
      <div class="field"><span>Modus</span>
        <div class="seg" id="mode">${[501, 301].map((v) => `<button data-v="${v}" class="${setup.start === v ? 'on' : ''}">${v}</button>`).join('')}</div>
      </div>
      <div class="field"><span>Checkout</span>
        <div class="seg" id="out"><button data-v="1" class="${setup.doubleOut ? 'on' : ''}">Double-Out</button><button data-v="0" class="${!setup.doubleOut ? 'on' : ''}">Single-Out</button></div>
      </div>
      <div class="field"><span>Spieler</span><div id="plist"></div></div>
      <button id="addp" class="ghost">Spieler hinzufügen</button>
      <div class="field"><span>Caller</span>
        <div class="seg" id="clang"><button data-v="en" class="${cs.on && cs.lang === 'en' ? 'on' : ''}">Englisch (TV)</button><button data-v="de" class="${cs.on && cs.lang === 'de' ? 'on' : ''}">Deutsch</button><button data-v="off" class="${!cs.on ? 'on' : ''}">Aus</button></div>
        <div class="crow" ${cs.on ? '' : 'hidden'}>
          <select id="cvoice" aria-label="Stimme"></select>
          <label class="check"><input type="checkbox" id="cdart" ${cs.perDart ? 'checked' : ''}> Jeden Dart ansagen</label>
          <button id="ctest" class="ghost small">Probe hören</button>
        </div>
      </div>
      <button id="go" class="primary big">Spiel starten</button>
      ${loadGame() ? '<button id="resume" class="ghost big">Letztes Spiel fortsetzen</button>' : ''}
    </div>`;
    const plist = () => {
      $('#plist').innerHTML = setup.players.map((p, i) => `<div class="prow"><input data-i="${i}" value="${esc(p)}" aria-label="Name Spieler ${i + 1}">${setup.players.length > 1 ? `<button data-del="${i}" class="ghost small">Entfernen</button>` : ''}</div>`).join('');
      $('#addp').hidden = setup.players.length >= 4;
    };
    plist();
    $('#plist').oninput = (e) => { if (e.target.dataset.i) setup.players[+e.target.dataset.i] = e.target.value; };
    $('#plist').onclick = (e) => { if (e.target.dataset.del) { setup.players.splice(+e.target.dataset.del, 1); plist(); } };
    $('#addp').onclick = () => { setup.players.push('Spieler ' + (setup.players.length + 1)); plist(); };
    $('#mode').onclick = (e) => { if (e.target.dataset.v) { setup.start = +e.target.dataset.v; renderSetup(); } };
    $('#out').onclick = (e) => { if (e.target.dataset.v) { setup.doubleOut = e.target.dataset.v === '1'; renderSetup(); } };
    const fillVoices = () => {
      const list = voiceList();
      const nat = cs.lang === 'en';
      $('#cvoice').innerHTML = (nat ? `<option value="natural" ${cs.natural ? 'selected' : ''}>Natürliche Caller-Stimme (empfohlen)</option>` : '')
        + (list.length
          ? list.map((v) => `<option value="${esc(v.voiceURI)}" ${!(nat && cs.natural) && v.voiceURI === cs.voice ? 'selected' : ''}>Gerätestimme: ${esc(v.name)} (${esc(v.lang)})</option>`).join('')
          : '<option value="">Standardstimme</option>');
    };
    fillVoices();
    speechSynthesis?.addEventListener?.('voiceschanged', fillVoices);
    $('#clang').onclick = (e) => {
      const v = e.target.dataset.v; if (!v) return;
      if (v === 'off') cs.on = false; else { cs.on = true; if (cs.lang !== v) { cs.lang = v; cs.voice = ''; } }
      csave(); renderSetup();
    };
    $('#cvoice').onchange = (e) => {
      if (e.target.value === 'natural') cs.natural = true; else { cs.natural = false; cs.voice = e.target.value; }
      csave(); call.unlock(); call.test();
    };
    $('#cdart').onchange = (e) => { cs.perDart = e.target.checked; csave(); };
    $('#ctest').onclick = () => { call.unlock(); call.test(); };
    if ($('#resume')) $('#resume').onclick = () => {
      const d = loadGame(); if (!d) return;
      setup = d.setup;
      game = Object.assign(new X01(setup), d.g);
      call.unlock();
      net.broadcast({ type: 'reset' });
      renderGame(true);
      call.next(game.player.name);
    };
    $('#go').onclick = () => {
      setup.players = setup.players.map((p, i) => p.trim() || 'Spieler ' + (i + 1));
      localStorage.setItem('dartlens-setup', JSON.stringify(setup));
      game = new X01(setup);
      net.broadcast({ type: 'reset' });
      call.unlock();
      call.gameOn(game.player.name);
      renderGame(true);
    };
  }

  // Spielstand sichern, damit nach dem Neuladen des iPads weitergespielt werden kann
  function saveGame() {
    try {
      if (game && game.state !== 'won') localStorage.setItem('dartlens-game', JSON.stringify({ t: Date.now(), setup, g: game }));
      else localStorage.removeItem('dartlens-game');
    } catch { /* egal */ }
  }
  function loadGame() {
    try {
      const d = JSON.parse(localStorage.getItem('dartlens-game'));
      if (!d || Date.now() - d.t > 6 * 3600e3) return null;
      return d;
    } catch { return null; }
  }

  function renderGame(first) {
    saveGame();
    if (first || !$('#gboard')) {
      $('#hostmain').innerHTML = `
      <div class="game">
        <div class="boardwrap" id="gboard">${boardSVG()}</div>
        <div class="side">
          <div id="players" class="players"></div>
          <div class="checkout" id="co" hidden></div>
          <div class="turn" id="turn"></div>
          <div id="msg" class="msg"></div>
          <div class="row">
            <button id="miss" class="ghost">Miss</button>
            <button id="undo" class="ghost">Rückgängig</button>
            <button id="next" class="primary">Darts gezogen</button>
          </div>
          <details class="dbg"><summary>Erkennung (Details)</summary><div id="dbg"></div></details>
          <button id="newgame" class="ghost small">Neues Spiel</button>
        </div>
      </div>`;
      const svg = $('#gboard svg');
      svg.addEventListener('click', (e) => {
        if (!game) return;
        const p = svgPoint(svg, e);
        const hit = { ...scoreAt(p.x, p.y), x: p.x, y: p.y };
        if (sel >= 0) { game.replace(sel, hit); sel = -1; afterThrow(); }
        else if (game.state === 'throw') { game.add(hit); afterThrow(hit); }
      });
      $('#turn').onclick = (e) => { const i = e.target.closest('[data-i]')?.dataset.i; if (i != null) { sel = sel === +i ? -1 : +i; renderGame(); } };
      $('#miss').onclick = () => {
        const hit = { value: 0, mult: 0, base: 0, label: 'Miss' };
        if (sel >= 0) { game.replace(sel, hit); sel = -1; afterThrow(); } else if (game.state === 'throw') { game.add(hit); afterThrow(hit); }
      };
      $('#undo').onclick = () => { game.undo(); sel = -1; renderGame(); };
      $('#next').onclick = () => nextTurn();
      $('#newgame').onclick = () => { game = null; saveGame(); renderSetup(); };
    }
    const g = game;
    $('#players').innerHTML = g.players.map((p, i) => {
      const active = i === g.cur;
      const rest = active ? g.remaining() : p.score;
      return `<div class="pl ${active ? 'on' : ''}"><div class="pn">${esc(p.name)}</div><div class="ps">${g.bust && active ? p.score : rest}</div>
      <div class="pm">Ø ${g.average(p)} · ${p.darts} Darts</div></div>`;
    }).join('');
    // Checkout-Weg groß anzeigen, nach jedem Dart neu berechnet
    const left = 3 - g.turn.length, rest = g.remaining();
    const route = g.state === 'throw' && !g.bust && left > 0 ? checkout(rest, left, g.doubleOut) : null;
    const coEl = $('#co');
    if (route) {
      coEl.hidden = false;
      coEl.innerHTML = `<span class="col">Checkout ${rest}</span><div class="cor">${route.map((x) => `<b>${esc(x)}</b>`).join('')}</div>`;
    } else if (g.state === 'throw' && !g.bust && rest <= 170 && rest > 1 && left > 0) {
      coEl.hidden = false;
      coEl.innerHTML = `<span class="col">${rest} ist mit ${left} Dart${left > 1 ? 's' : ''} nicht zu checken</span>`;
    } else coEl.hidden = true;
    $('#turn').innerHTML = [0, 1, 2].map((i) => {
      const d = g.turn[i];
      return `<button class="slot ${i === sel ? 'sel' : ''} ${d ? '' : 'empty'}" ${d ? `data-i="${i}"` : 'disabled'}>${d ? esc(d.label) : '–'}<small>${d ? d.value : ''}</small></button>`;
    }).join('') + `<div class="tsum">${g.turnSum()}</div>`;
    $('#msg').textContent = g.state === 'won' ? `${g.player.name} gewinnt!` : g.bust ? 'Bust! Darts ziehen.' : g.state === 'pull' ? 'Darts ziehen' : sel >= 0 ? `Dart ${sel + 1}: tippe auf die richtige Stelle` : '';
    $('#msg').className = 'msg' + (g.state === 'won' ? ' win' : g.bust ? ' bust' : '');
    drawMarks($('#gboard svg'), g.turn, sel);
    const showL = lastLines && lastLines.n === g.turn.length - 1 && g.turn[g.turn.length - 1]?.cam;
    drawLines($('#gboard svg'), showL ? lastLines.lines : null, showL ? lastLines.hit : null);
    $('#dbg').innerHTML = debug.map((d) => `<div>${d.t}: ${esc(d.hit.method)} → ${esc(scoreAt(d.hit.x, d.hit.y).label)} (${d.evs.length} Kamera${d.evs.length > 1 ? 's' : ''})</div>`).join('') || 'Noch nichts erkannt.';
    if (g.state === 'won') $('#next').textContent = 'Nochmal'; else $('#next').textContent = 'Darts gezogen';
    if (g.state === 'won') $('#next').onclick = () => { game = new X01(setup); renderGame(true); };
    else $('#next').onclick = () => nextTurn();
  }
}
