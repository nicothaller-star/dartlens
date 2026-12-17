// Caller: Ansagen wie bei TV-Turnieren, über die Sprachausgabe des Geräts.
const KEY = 'dartlens-caller-v1';
export const settings = { on: true, lang: 'en', voice: '', natural: true, perDart: false, volume: 1 };
try { Object.assign(settings, JSON.parse(localStorage.getItem(KEY)) || {}); } catch { /* leer */ }
export function save() { localStorage.setItem(KEY, JSON.stringify(settings)); }

const synth = window.speechSynthesis;
let voices = [];
function loadVoices() { voices = synth ? synth.getVoices() : []; }
if (synth) { loadVoices(); synth.addEventListener?.('voiceschanged', loadVoices); }

// Passende Stimmen, die besten zuerst (britische Stimmen klingen am meisten nach Darts-Caller)
export function voiceList(lang = settings.lang) {
  const pref = lang === 'en'
    ? ['Daniel', 'Arthur', 'Google UK English Male', 'Microsoft Ryan', 'Microsoft George', 'Oliver', 'Malcolm', 'Rocko']
    : ['Markus', 'Yannick', 'Google Deutsch', 'Microsoft Conrad', 'Microsoft Katja', 'Anna', 'Helena'];
  const rank = (v) => {
    const i = pref.findIndex((p) => v.name.includes(p));
    const loc = lang === 'en' ? (v.lang.startsWith('en-GB') ? 0 : 1) : 0;
    return (i < 0 ? 50 : i) + loc * 0.5 + (v.localService ? 0 : 0.1);
  };
  return voices.filter((v) => v.lang.toLowerCase().startsWith(lang)).sort((a, b) => rank(a) - rank(b));
}

function pickVoice() {
  const list = voiceList();
  return list.find((v) => v.voiceURI === settings.voice) || list[0] || null;
}

// Zahl als englische Wörter, britisch ("one hundred and forty")
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
export function words(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : '');
  const h = Math.floor(n / 100), r = n % 100;
  return ONES[h] + ' hundred' + (r ? ' and ' + words(r) : '');
}

// Natürliche Stimme: vorab erzeugte Aufnahmen (Kokoro-Sprachmodell), abgespielt über Web Audio
const CLIPS = new URL('../audio/en-george/', import.meta.url);
let ctx = null, gain = null, current = null, queue = [], playing = false;
const cache = new Map();
const natural = () => settings.lang === 'en' && settings.natural;
function audioCtx() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    // iPhone/iPad: auch bei Stumm-Schalter abspielen
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* egal */ }
    ctx = new AC(); gain = ctx.createGain(); gain.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}
function load(name) {
  if (!cache.has(name)) {
    const p = fetch(new URL(name + '.mp3', CLIPS)).then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then((b) => new Promise((ok, bad) => audioCtx().decodeAudioData(b, ok, bad)));
    p.catch(() => cache.delete(name));
    cache.set(name, p);
  }
  return cache.get(name);
}
async function pump() {
  if (playing) return;
  playing = true;
  while (queue.length) {
    const item = queue.shift();
    try {
      const buf = await item.buf;
      if (item.dead) continue;
      await new Promise((done) => {
        const src = ctx.createBufferSource();
        src.buffer = buf; src.connect(gain); gain.gain.value = settings.volume;
        current = { src, done }; src.onended = () => { current = null; done(); };
        src.start();
      });
    } catch { if (!item.dead && item.fallback) speak(item.fallback, { device: true }); }
  }
  playing = false;
}
function stopClips() {
  for (const q of queue) q.dead = true;
  queue = [];
  if (current) { try { current.src.stop(); } catch { /* schon zu Ende */ } current.done(); current = null; }
}
// Spielt eine Aufnahme; klappt das nicht, spricht die Gerätestimme den Ersatztext
function clip(name, fallback, flush = false) {
  if (!settings.on) return;
  if (flush) { stopClips(); synth?.cancel(); }
  if (!audioCtx()) return speak(fallback, { device: true });
  queue.push({ buf: load(name), fallback });
  pump();
}
function prefetch() {
  const names = ['s0', 'bust', 'gameshot', 'gameon'];
  for (let n = 1; n <= 180; n++) names.push('s' + n);
  let i = 0;
  const next = () => { if (i < names.length) load(names[i++]).catch(() => {}).finally(next); };
  for (let k = 0; k < 4; k++) next();
}

function speak(text, { rate = 1, pitch = 1, flush = false } = {}) {
  if (!settings.on || !synth) return;
  if (flush) { synth.cancel(); stopClips(); }
  const u = new SpeechSynthesisUtterance(text);
  const v = pickVoice();
  if (v) { u.voice = v; u.lang = v.lang; } else u.lang = settings.lang === 'en' ? 'en-GB' : 'de-DE';
  u.rate = rate * (settings.lang === 'en' ? 0.95 : 1);
  u.pitch = pitch;
  u.volume = settings.volume;
  synth.speak(u);
}

const en = () => settings.lang === 'en';

export const call = {
  // iOS gibt Ton erst nach einer Berührung frei: beim Spielstart einmal anstoßen
  unlock() {
    if (natural()) { audioCtx(); prefetch(); }
    if (synth) { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; synth.speak(u); }
  },
  test() {
    if (natural()) return clip('s180', 'One hundred and eighty!', true);
    speak(en() ? 'One hundred and eighty!' : 'Hundertachtzig!', { rate: 0.8, pitch: 1.1, flush: true });
  },
  gameOn(name) {
    if (natural()) return clip('gameon', 'Game on!', true);
    speak(en() ? `Game on! ${name} to throw first.` : `Game on! ${name} beginnt.`, { flush: true });
  },
  dart(hit) {
    if (!settings.perDart) return;
    if (natural()) {
      if (hit.label === 'Miss') return clip('miss', 'miss');
      if (hit.value === 50) return clip('bull', 'bullseye');
      if (hit.value === 25) return clip('b25', 'twenty-five');
      return clip(`d${hit.mult}_${hit.base}`, words(hit.base));
    }
    let t;
    if (hit.label === 'Miss') t = en() ? 'miss' : 'daneben';
    else if (hit.value === 50) t = en() ? 'bullseye' : 'Bull';
    else if (hit.value === 25) t = en() ? 'twenty-five' : 'fünfundzwanzig';
    else if (hit.mult === 3) t = en() ? 'treble ' + words(hit.base) : 'Triple ' + hit.base;
    else if (hit.mult === 2) t = en() ? 'double ' + words(hit.base) : 'Doppel ' + hit.base;
    else t = en() ? words(hit.base) : String(hit.base);
    speak(t, { rate: 1.1 });
  },
  score(n) {
    if (natural() && n >= 0 && n <= 180) return clip('s' + n, n ? words(n) : 'No score.', true);
    if (n === 180) return speak(en() ? 'One hundred and eighty!' : 'Hundertachtzig!', { rate: 0.72, pitch: 1.15, flush: true });
    if (n === 0) return speak(en() ? 'No score.' : 'Kein Score.', { flush: true });
    const big = n >= 100;
    speak(en() ? words(n) + (big ? '!' : '') : String(n), { rate: big ? 0.88 : 1, pitch: big ? 1.08 : 1, flush: true });
  },
  bust() { if (natural()) return clip('bust', 'Bust!', true); speak('Bust!', { flush: true }); },
  // Die natürliche Stimme kennt keine Spielernamen: sie sagt nur „You require …“
  require(name, rest) {
    if (natural() && rest >= 2 && rest <= 170) return clip('r' + rest, `You require ${words(rest)}.`);
    speak(en() ? `${name}, you require ${words(rest)}.` : `${name}, du brauchst ${rest}.`);
  },
  next(name) { if (!natural()) speak(name); },
  gameShot(name) {
    if (natural()) return clip('gameshot', 'Game shot, and the leg!', true);
    speak(en() ? `Game shot, and the leg! ${name}!` : `Game shot und das Leg! ${name}!`, { rate: 0.9, pitch: 1.1, flush: true });
  },
};
