#!/usr/bin/env python3
"""Acoustic & DSP Realism Analyzer for BassX rendered WAV files (pure stdlib wave + numpy)."""
import os
import sys
import wave
import numpy as np

def load_wav(path):
    with wave.open(path, "rb") as wf:
        sr = wf.getframerate()
        nch = wf.getnchannels()
        sw = wf.getsampwidth()
        nframes = wf.getnframes()
        raw = wf.readframes(nframes)

    if sw == 3:
        # 24-bit signed little-endian PCM
        b = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 3)
        vals = (b[:, 0].astype(np.int32)
                | (b[:, 1].astype(np.int32) << 8)
                | (b[:, 2].astype(np.int32) << 16))
        vals = np.where(vals >= 0x800000, vals - 0x1000000, vals)
        data = vals.astype(np.float64) / 8388608.0
    elif sw == 2:
        data = np.frombuffer(raw, dtype=np.int16).astype(np.float64) / 32768.0
    elif sw == 4:
        data = np.frombuffer(raw, dtype=np.int32).astype(np.float64) / 2147483648.0
    else:
        raise ValueError(f"Unsupported sample width: {sw}")

    data = data.reshape(-1, nch)
    if nch == 1:
        data = np.repeat(data, 2, axis=1)
    return sr, data

def analyze_pitch_and_harmonics(wav_path):
    sr, data = load_wav(wav_path)
    mono = 0.5 * (data[:, 0] + data[:, 1])

    notes = [
        ("B0", 0.05, 30.8677),
        ("E1", 1.35, 41.2034),
        ("A1", 2.65, 55.0000),
        ("D2", 3.95, 73.4162),
        ("G2", 5.25, 97.9989),
        ("E2", 6.55, 82.4069),
    ]

    print("=== Pitch Accuracy & Harmonic Weight (Steady Sustain 180ms..980ms) ===")
    max_cent_err = 0.0
    for name, t0, f_exp in notes:
        i0 = int((t0 + 0.18) * sr)
        i1 = int((t0 + 0.98) * sr)
        seg = mono[i0:i1]
        win = np.hanning(len(seg))
        nfft = 1 << 18 # ~0.18 Hz resolution at 48kHz
        spec = np.abs(np.fft.rfft(seg * win, n=nfft))
        freqs = np.fft.rfftfreq(nfft, 1.0 / sr)

        # Search around expected fundamental +-8%
        mask = (freqs >= f_exp * 0.92) & (freqs <= f_exp * 1.08)
        idx = np.argmax(spec[mask])
        f_meas = freqs[mask][idx]
        cents = 1200.0 * np.log2(f_meas / f_exp)
        max_cent_err = max(max_cent_err, abs(cents))

        # Measure harmonic amplitudes H1..H5 relative to H1 (in dB)
        h_amps = []
        for h in range(1, 6):
            fh = f_meas * h
            hm = (freqs >= fh * 0.95) & (freqs <= fh * 1.05)
            h_amps.append(np.max(spec[hm]) if np.any(hm) else 1e-12)
        h1 = max(h_amps[0], 1e-12)
        h_db = [20.0 * np.log10(max(a, 1e-12) / h1) for a in h_amps]

        # Spectral energy bands
        psd = spec ** 2
        total_e = np.sum(psd) + 1e-18
        e_sub = 100.0 * np.sum(psd[freqs < 120.0]) / total_e
        e_lmid = 100.0 * np.sum(psd[(freqs >= 120.0) & (freqs < 400.0)]) / total_e
        e_growl = 100.0 * np.sum(psd[(freqs >= 400.0) & (freqs < 1800.0)]) / total_e
        e_hi = 100.0 * np.sum(psd[freqs >= 1800.0]) / total_e

        # Check attack vs sustain energy (transient punch!)
        atk_seg = mono[int(t0 * sr):int((t0 + 0.08) * sr)]
        sus_seg = mono[int((t0 + 0.40) * sr):int((t0 + 0.80) * sr)]
        atk_rms = np.sqrt(np.mean(atk_seg ** 2)) + 1e-12
        sus_rms = np.sqrt(np.mean(sus_seg ** 2)) + 1e-12
        punch_db = 20.0 * np.log10(atk_rms / sus_rms)

        print(f"  {name:2s} ({f_exp:6.2f} Hz) -> {f_meas:6.2f} Hz ({cents:+5.1f} c) | "
              f"H1..H5 dB: [{h_db[0]:+4.1f},{h_db[1]:+5.1f},{h_db[2]:+5.1f},{h_db[3]:+5.1f},{h_db[4]:+5.1f}] | "
              f"Punch {punch_db:+4.1f}dB | <120:{e_sub:4.1f}% 120-400:{e_lmid:4.1f}% 400-1.8k:{e_growl:4.1f}% >1.8k:{e_hi:4.1f}%")

    print(f"Max pitch error across entire fretboard: {max_cent_err:.2f} cents\n")

def analyze_grooves(renders_dir):
    print("=== Groove & Tone Profile Summary ===")
    for fn in sorted(os.listdir(renders_dir)):
        if not fn.endswith(".wav") or "pitch_harmonic" in fn:
            continue
        sr, data = load_wav(os.path.join(renders_dir, fn))
        L, R = data[:, 0], data[:, 1]
        mono = 0.5 * (L + R)

        peak_db = 20.0 * np.log10(max(np.max(np.abs(data)), 1e-9))
        rms_db = 20.0 * np.log10(max(np.sqrt(np.mean(mono ** 2)), 1e-9))
        crest_db = peak_db - rms_db

        # FFT-based sub-120Hz stereo phase correlation
        n = len(mono)
        FL = np.fft.rfft(L)
        FR = np.fft.rfft(R)
        freqs = np.fft.rfftfreq(n, 1.0 / sr)
        sub_mask = (freqs >= 25.0) & (freqs <= 120.0)
        num = np.real(np.sum(FL[sub_mask] * np.conj(FR[sub_mask])))
        den = np.sqrt(np.sum(np.abs(FL[sub_mask]) ** 2) * np.sum(np.abs(FR[sub_mask]) ** 2)) + 1e-18
        corr = num / den

        psd = np.abs(np.fft.rfft(mono)) ** 2
        total_e = np.sum(psd) + 1e-18
        centroid = np.sum(freqs * psd) / total_e
        sub150_pct = 100.0 * np.sum(psd[freqs < 150.0]) / total_e
        mid_pct = 100.0 * np.sum(psd[(freqs >= 150.0) & (freqs < 1200.0)]) / total_e
        hi_pct = 100.0 * np.sum(psd[freqs >= 1200.0]) / total_e

        print(f"  {fn:30s} | Pk {peak_db:+5.1f} | RMS {rms_db:+5.1f} | Crest {crest_db:4.1f} | "
              f"<150:{sub150_pct:4.1f}% Mid:{mid_pct:4.1f}% Hi:{hi_pct:4.1f}% | Cent {centroid:4.0f}Hz | SubCorr {corr:.4f}")

if __name__ == "__main__":
    renders = sys.argv[1] if len(sys.argv) > 1 else "renders"
    pitch_wav = os.path.join(renders, "08_pitch_harmonic_test.wav")
    if os.path.exists(pitch_wav):
        analyze_pitch_and_harmonics(pitch_wav)
    analyze_grooves(renders)
