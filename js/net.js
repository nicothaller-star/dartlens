// Verbindung zwischen iPad (Raum) und Handys (Kameras) über PeerJS (WebRTC).
// Der Server vermittelt nur den Start. Danach gehen die Daten direkt von Gerät zu Gerät.
/* global Peer */
const PREFIX = 'dartlens-v1-';
// Für Tests kann ein eigener Server gesetzt werden (window.DARTLENS_PEER)
const opts = () => window.DARTLENS_PEER || {};
const ROOM_KEY = 'dartlens-room';

// iPad: Raum öffnen. Der Code bleibt nach dem Neuladen gleich, damit die Handys wieder hineinfinden.
export function hostRoom({ onCam, onMsg, onClose, onReady, onError }) {
  const conns = new Map();
  let peer = null, tries = 0;
  let code = null;
  try { code = localStorage.getItem(ROOM_KEY); } catch { /* leer */ }
  if (!/^\d{4}$/.test(code || '')) code = String(Math.floor(1000 + Math.random() * 9000));

  function open() {
    peer = new Peer(PREFIX + code, opts());
    peer.on('open', () => { tries = 0; try { localStorage.setItem(ROOM_KEY, code); } catch { /* leer */ } onReady(code); });
    peer.on('error', (e) => {
      if (e.type === 'unavailable-id') {
        // Der alte Raum ist beim Server noch eingetragen (z.B. direkt nach dem Neuladen). Kurz warten, dann neuer Versuch.
        peer.destroy();
        tries++;
        if (tries > 6) code = String(Math.floor(1000 + Math.random() * 9000));
        setTimeout(open, 2000);
        return;
      }
      if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(e.type)) { peer.destroy(); setTimeout(open, 3000); }
      onError && onError(e);
    });
    peer.on('connection', (c) => {
      const id = c.metadata?.camId || c.peer;
      c.on('open', () => {
        const old = conns.get(id);
        if (old && old !== c) try { old.close(); } catch { /* egal */ }
        conns.set(id, c);
        onCam(id, c);
      });
      c.on('data', (d) => onMsg(id, d));
      c.on('close', () => { if (conns.get(id) === c) { conns.delete(id); onClose(id); } });
    });
    peer.on('disconnected', () => { if (!peer.destroyed) peer.reconnect(); });
  }
  open();
  // Lebenszeichen an die Handys, damit sie merken, wenn das iPad weg ist
  setInterval(() => { for (const c of conns.values()) if (c.open) c.send({ type: 'ping' }); }, 2000);
  return {
    send(id, msg) { const c = conns.get(id); if (c && c.open) c.send(msg); },
    broadcast(msg) { for (const c of conns.values()) if (c.open) c.send(msg); },
    conns,
  };
}

// Handy: dem Raum beitreten und bei Abbruch selbst neu verbinden
export function joinRoom(code, { onOpen, onMsg, onClose, onError }) {
  let camId = null;
  try { camId = sessionStorage.getItem('dartlens-camid'); } catch { /* leer */ }
  if (!camId) { camId = 'cam' + Math.random().toString(36).slice(2, 10); try { sessionStorage.setItem('dartlens-camid', camId); } catch { /* leer */ } }
  let peer = null, conn = null, timer = null, alive = 0;

  function connect() {
    clearTimeout(timer);
    if (!peer || peer.destroyed) {
      peer = new Peer(opts());
      peer.on('open', () => dial());
      peer.on('error', (e) => { onError(e); retry(); });
      peer.on('disconnected', () => { if (!peer.destroyed) peer.reconnect(); });
    } else if (peer.open) dial();
    else retry();
  }
  function dial() {
    if (conn) try { conn.close(); } catch { /* egal */ }
    const c = peer.connect(PREFIX + code, { reliable: true, metadata: { camId } });
    conn = c;
    c.on('open', () => { alive = Date.now(); onOpen(); });
    c.on('data', (d) => { alive = Date.now(); if (d.type !== 'ping') onMsg(d); });
    c.on('close', () => { if (conn === c) { onClose(); retry(); } });
    c.on('error', (e) => { if (conn === c) { onError(e); retry(); } });
  }
  function retry() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      // Wenn auch der Vermittlungs-Server weg ist: komplett neu anfangen
      if (peer && (peer.destroyed || peer.disconnected)) { try { peer.destroy(); } catch { /* egal */ } peer = null; }
      connect();
    }, 2000);
  }
  // Wächter: kommt vom iPad 6 Sekunden nichts mehr, neu verbinden
  setInterval(() => {
    if (conn && conn.open && alive && Date.now() - alive > 6000) { alive = 0; try { conn.close(); } catch { /* egal */ } retry(); }
  }, 2000);
  connect();
  return { send(msg) { if (conn && conn.open) conn.send(msg); } };
}
