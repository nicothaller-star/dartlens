// Verbindung zwischen iPad (Raum) und Handys (Kameras) über PeerJS (WebRTC).
/* global Peer */
const PREFIX = 'dartlens-v1-';
// Für Tests kann ein eigener Server gesetzt werden (window.DARTLENS_PEER)
const opts = () => window.DARTLENS_PEER || {};

export function hostRoom({ onCam, onMsg, onClose, onReady, onError }) {
  const code = String(Math.floor(1000 + Math.random() * 9000));
  const peer = new Peer(PREFIX + code, opts());
  const conns = new Map();
  peer.on('open', () => onReady(code));
  peer.on('error', (e) => {
    if (e.type === 'unavailable-id') { peer.destroy(); hostRoom({ onCam, onMsg, onClose, onReady, onError }); return; }
    onError && onError(e);
  });
  peer.on('connection', (c) => {
    c.on('open', () => { conns.set(c.peer, c); onCam(c.peer, c); });
    c.on('data', (d) => onMsg(c.peer, d));
    c.on('close', () => { conns.delete(c.peer); onClose(c.peer); });
  });
  peer.on('disconnected', () => peer.reconnect());
  return {
    send(id, msg) { const c = conns.get(id); if (c && c.open) c.send(msg); },
    broadcast(msg) { for (const c of conns.values()) if (c.open) c.send(msg); },
    conns,
  };
}

export function joinRoom(code, { onOpen, onMsg, onClose, onError }) {
  const peer = new Peer(opts());
  let conn = null;
  peer.on('open', () => {
    conn = peer.connect(PREFIX + code, { reliable: true });
    conn.on('open', () => onOpen());
    conn.on('data', (d) => onMsg(d));
    conn.on('close', () => onClose());
    conn.on('error', (e) => onError(e));
  });
  peer.on('error', (e) => onError(e));
  peer.on('disconnected', () => peer.reconnect());
  return { send(msg) { if (conn && conn.open) conn.send(msg); } };
}
