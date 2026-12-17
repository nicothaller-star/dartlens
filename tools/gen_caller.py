# Erzeugt die Caller-Ansagen als MP3 mit Kokoro (Apache-2.0, kokoro-onnx).
# Aufruf: python3 tools/gen_caller.py <modell.onnx> <voices.bin> <stimme> <zielordner>
import sys, os, subprocess, tempfile
import numpy as np, soundfile as sf
from kokoro_onnx import Kokoro

model, voicesbin, voice, out = sys.argv[1:5]
os.makedirs(out, exist_ok=True)
k = Kokoro(model, voicesbin)

ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split()
TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']
def words(n):
    if n < 20: return ONES[n]
    if n < 100: return TENS[n // 10] + ('-' + ONES[n % 10] if n % 10 else '')
    h, r = divmod(n, 100)
    return ONES[h] + ' hundred' + (' and ' + words(r) if r else '')

clips = {}  # name -> (text, speed)
for n in range(1, 181):
    if n == 180: clips['s180'] = ('One hundred... and eighty!', 0.78)
    elif n >= 100: clips[f's{n}'] = (words(n).capitalize() + '!', 0.88)
    else: clips[f's{n}'] = (words(n).capitalize() + '.', 0.95)
clips['s0'] = ('No score.', 0.95)
for n in range(2, 171): clips[f'r{n}'] = (f'You require {words(n)}.', 0.95)
for b in range(1, 21):
    clips[f'd1_{b}'] = (words(b).capitalize() + '.', 1.0)
    clips[f'd2_{b}'] = (f'Double {words(b)}.', 1.0)
    clips[f'd3_{b}'] = (f'Treble {words(b)}.', 1.0)
clips['bull'] = ('Bullseye!', 0.95)
clips['b25'] = ('Twenty-five.', 1.0)
clips['miss'] = ('Miss.', 1.0)
clips['bust'] = ('Bust!', 0.95)
clips['gameon'] = ('Game on!', 0.9)
clips['gameshot'] = ('Game shot... and the leg!', 0.85)
clips['nextp'] = ('Next player.', 0.95)

only = set(sys.argv[5:])
for name, (text, speed) in clips.items():
    if only and name not in only: continue
    s, sr = k.create(text, voice=voice, speed=speed, lang='en-gb')
    a = np.abs(s); thr = 0.01 * a.max()
    idx = np.where(a > thr)[0]
    s = s[max(0, idx[0] - int(0.03 * sr)): idx[-1] + int(0.12 * sr)]
    with tempfile.NamedTemporaryFile(suffix='.wav') as t:
        sf.write(t.name, s, sr)
        subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', t.name,
                        '-af', 'loudnorm=I=-16:TP=-1.5,aecho=0.8:0.5:40:0.12',
                        '-ac', '1', '-ar', '24000', '-b:a', '48k', f'{out}/{name}.mp3'], check=True)
print(len(clips), 'Ansagen')
