import wave, struct, math, sys
import numpy as np

def load_mono(path):
    with wave.open(path, 'rb') as w:
        sr = w.getframerate()
        nch = w.getnchannels()
        sw = w.getsampwidth()
        n = w.getnframes()
        raw = w.readframes(n)
    if sw == 2:
        data = np.frombuffer(raw, dtype=np.int16).astype(np.float64) / 32768.0
    else:
        raise ValueError(f"Unsupported sampwidth {sw}")
    if nch == 2:
        data = 0.5 * (data[0::2] + data[1::2])
    # Trim leading silence
    peak = np.max(np.abs(data)) + 1e-12
    idx = np.argmax(np.abs(data) > peak * 0.01)
    return sr, data[max(0, idx - 48):]

def analyze(path, f0):
    sr, x = load_mono(path)
    def seg_fft(t0, t1):
        s0, s1 = int(t0 * sr), min(len(x), int(t1 * sr))
        seg = x[s0:s1]
        if len(seg) < 512:
            return None, None
        win = np.hanning(len(seg))
        spec = np.abs(np.fft.rfft(seg * win)) / (np.sum(win) * 0.5)
        freqs = np.fft.rfftfreq(len(seg), 1.0 / sr)
        return freqs, spec

    def harm_db(t0, t1, max_k=10):
        freqs, spec = seg_fft(t0, t1)
        if freqs is None:
            return []
        vals = []
        for k in range(1, max_k + 1):
            fk = k * f0
            if fk > 0.45 * sr:
                break
            lo = max(1, int((fk * 0.94) / (freqs[1] - freqs[0])))
            hi = min(len(spec) - 1, int((fk * 1.08) / (freqs[1] - freqs[0])))
            mag = np.max(spec[lo:hi + 1]) if hi >= lo else 1e-12
            vals.append(20.0 * math.log10(max(mag, 1e-9)))
        if vals:
            h1 = vals[0]
            vals = [v - h1 for v in vals]
        return vals

    def centroid(t0, t1):
        freqs, spec = seg_fft(t0, t1)
        if freqs is None:
            return 0.0
        p = spec ** 2
        return float(np.sum(freqs * p) / (np.sum(p) + 1e-18))

    def rms_db(t0, t1):
        s0, s1 = int(t0 * sr), min(len(x), int(t1 * sr))
        if s1 <= s0:
            return -90.0
        r = math.sqrt(float(np.mean(x[s0:s1] ** 2)) + 1e-18)
        return 20.0 * math.log10(r)

    env_windows = [(0.0, 0.06), (0.06, 0.18), (0.18, 0.45), (0.45, 1.0), (1.0, 2.0)]
    env = [rms_db(a, b) for a, b in env_windows]
    e0 = env[0]
    env_rel = [v - e0 for v in env]

    return {
        "h_atk": harm_db(0.01, 0.14, 10),
        "h_sus": harm_db(0.35, 0.85, 10),
        "c_atk": centroid(0.005, 0.12),
        "c_sus": centroid(0.35, 0.85),
        "env": env_rel,
    }

notes = [("A2", 110.0), ("C4", 261.63), ("A4", 440.0), ("C6", 1046.5)]
for name, f0 in notes:
    ref = analyze(f"/Users/mg/dev/physix/reference/{name}.wav", f0)
    syn = analyze(f"/Users/mg/dev/physix/reference/physix_{name}.wav", f0)
    print(f"\n=== {name} ({f0:.1f} Hz) ===")
    print(f"  Centroid Atk->Sus:  Yamaha={ref['c_atk']:.0f}->{ref['c_sus']:.0f} Hz | Physix={syn['c_atk']:.0f}->{syn['c_sus']:.0f} Hz")
    print(f"  Env decay (dB):     Yamaha={[round(v,1) for v in ref['env']]} | Physix={[round(v,1) for v in syn['env']]}")
    print(f"  Harm Atk (dB/H1):   Yamaha={[round(v,1) for v in ref['h_atk'][:8]]}")
    print(f"                      Physix={[round(v,1) for v in syn['h_atk'][:8]]}")
    print(f"  Harm Sus (dB/H1):   Yamaha={[round(v,1) for v in ref['h_sus'][:8]]}")
    print(f"                      Physix={[round(v,1) for v in syn['h_sus'][:8]]}")
