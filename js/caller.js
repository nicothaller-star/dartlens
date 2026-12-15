// Caller: Ansagen wie bei TV-Turnieren, über die Sprachausgabe des Geräts.
const KEY = 'dartlens-caller-v1';
export const settings = { on: true, lang: 'en', voice: '', perDart: false, volume: 1 };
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

function speak(text, { rate = 1, pitch = 1, flush = false } = {}) {
  if (!settings.on || !synth) return;
  if (flush) synth.cancel();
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
  // iOS gibt die Sprachausgabe erst nach einer Berührung frei: beim Spielstart einmal leise anstoßen
  unlock() { if (synth) { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; synth.speak(u); } },
  test() { speak(en() ? 'One hundred and eighty!' : 'Hundertachtzig!', { rate: 0.8, pitch: 1.1, flush: true }); },
  gameOn(name) { speak(en() ? `Game on! ${name} to throw first.` : `Game on! ${name} beginnt.`, { flush: true }); },
  dart(hit) {
    if (!settings.perDart) return;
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
    if (n === 180) return speak(en() ? 'One hundred and eighty!' : 'Hundertachtzig!', { rate: 0.72, pitch: 1.15, flush: true });
    if (n === 0) return speak(en() ? 'No score.' : 'Kein Score.', { flush: true });
    const big = n >= 100;
    speak(en() ? words(n) + (big ? '!' : '') : String(n), { rate: big ? 0.88 : 1, pitch: big ? 1.08 : 1, flush: true });
  },
  bust() { speak(en() ? 'Bust!' : 'Bust!', { flush: true }); },
  require(name, rest) { speak(en() ? `${name}, you require ${words(rest)}.` : `${name}, du brauchst ${rest}.`); },
  next(name) { speak(name); },
  gameShot(name) { speak(en() ? `Game shot, and the leg! ${name}!` : `Game shot und das Leg! ${name}!`, { rate: 0.9, pitch: 1.1, flush: true }); },
};
