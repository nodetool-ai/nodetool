#!/usr/bin/env python3
"""
Acoustic & Spectral Verification Harness for RHODEX Physical-Modeling Rhodes Simulator.
Analyzes rendered WAVs for:
  1. Signal integrity (zero NaNs/Infs, DC offset < -55 dB, healthy headroom, zero digital clipping)
  2. Velocity-dependent Rhodes BARK (H2/H1, H3/H1, H4/H1, H5/H1 harmonic growth from pp -> mf -> ff)
  3. Authentic Rhodes BELL overtone (~6.0-6.4x f1 inharmonic cantilever mode)
  4. Dynamic decay realism (bark melts into singing fundamental over time; damper release speed)
  5. Register balance across E1..C7 (fat bass, balanced mids, non-shrill treble, low aliasing)
  6. Stereo imaging on Suitcase Opto-Vibrato, Chorus, Phaser & Reverb
"""
import os
import sys
import wave
import numpy as np


def load_wav(path):
    with wave.open(path, "rb") as wf:
        sr = wf.getframerate()
        nch = wf.getnchannels()
        raw = wf.readframes(wf.getnframes())
    data = np.frombuffer(raw, dtype=np.int16)
    x = data.astype(np.float64) / 32768.0
    if nch == 1:
        x = np.stack([x, x], axis=1)
    else:
        x = x.reshape(-1, nch)
    return sr, x


def db(val):
    return 20.0 * np.log10(max(val, 1e-12))


def measure_peak_at_freq(sig, sr, target_hz, tol_hz=12.0):
    n = len(sig)
    win = np.hanning(n)
    spec = np.abs(np.fft.rfft(sig * win)) / (np.sum(win) * 0.5)
    freqs = np.fft.rfftfreq(n, 1.0 / sr)
    mask = (freqs >= target_hz - tol_hz) & (freqs <= target_hz + tol_hz)
    if not np.any(mask):
        return 1e-12, target_hz
    idx = np.argmax(spec[mask])
    band_freqs = freqs[mask]
    band_vals = spec[mask]
    return band_vals[idx], band_freqs[idx]


def analyze_c4_velocity(path):
    print("\n=== 1. C4 VELOCITY & BARK PHYSICS (Raw Harp DI) ===")
    sr, x = load_wav(path)
    mono = 0.5 * (x[:, 0] + x[:, 1])
    f1 = 261.625565
    labels = ["pp (v=0.28)", "mf (v=0.62)", "ff (v=0.98)"]
    starts = [0.05, 2.55, 5.05]

    bark_h2 = []
    bark_h3 = []
    bell_ratios = []

    for label, t0 in zip(labels, starts):
        # Attack window (20ms..320ms after strike)
        s0 = int((t0 + 0.02) * sr)
        s1 = int((t0 + 0.34) * sr)
        seg_atk = mono[s0:s1]

        # Sustain window (0.8s..1.4s after strike)
        t_s0 = int((t0 + 0.80) * sr)
        t_s1 = int((t0 + 1.40) * sr)
        seg_sus = mono[t_s0:t_s1]

        h1, f1_meas = measure_peak_at_freq(seg_atk, sr, f1, 10.0)
        h2, _ = measure_peak_at_freq(seg_atk, sr, 2 * f1, 14.0)
        h3, _ = measure_peak_at_freq(seg_atk, sr, 3 * f1, 16.0)
        h4, _ = measure_peak_at_freq(seg_atk, sr, 4 * f1, 18.0)
        h5, _ = measure_peak_at_freq(seg_atk, sr, 5 * f1, 20.0)
        # Bell mode sits around ~6.0-6.5x f1 (distinct from H6 = 6.0x!)
        bell, f_bell = measure_peak_at_freq(seg_atk, sr, 6.2 * f1, 90.0)

        h1_sus, _ = measure_peak_at_freq(seg_sus, sr, f1, 10.0)
        h2_sus, _ = measure_peak_at_freq(seg_sus, sr, 2 * f1, 14.0)
        h3_sus, _ = measure_peak_at_freq(seg_sus, sr, 3 * f1, 16.0)

        bark_h2.append(db(h2 / h1))
        bark_h3.append(db(h3 / h1))
        bell_ratios.append(db(bell / h1))

        # Check damper release (t0+2.0 -> t0+2.15)
        d0 = int((t0 + 2.00) * sr)
        d1 = int((t0 + 2.18) * sr)
        rms_pre_rel = np.sqrt(np.mean(mono[d0 - int(0.05 * sr):d0] ** 2))
        rms_post_rel = np.sqrt(np.mean(mono[d1:d1 + int(0.05 * sr)] ** 2))

        print(f"  {label}: peak={db(np.max(np.abs(seg_atk))):+.1f} dBFS | f1={f1_meas:.1f} Hz")
        print(f"    Attack  : H2={db(h2/h1):+.1f} dB, H3={db(h3/h1):+.1f} dB, H4={db(h4/h1):+.1f} dB, H5={db(h5/h1):+.1f} dB | Bell({f_bell/f1:.2f}x)={db(bell/h1):+.1f} dB")
        print(f"    Sustain : H1 drop={db(h1_sus/h1):+.1f} dB | H2={db(h2_sus/h1_sus):+.1f} dB, H3={db(h3_sus/h1_sus):+.1f} dB | Damper drop={db(rms_post_rel/rms_pre_rel):+.1f} dB")

    print(f"  -> Bark H2 growth (pp->ff): {bark_h2[2] - bark_h2[0]:+.1f} dB | H3 growth: {bark_h3[2] - bark_h3[0]:+.1f} dB")


def analyze_register_sweep(path):
    print("\n=== 2. REGISTER BALANCE & ALIASING CHECK (E1..C7) ===")
    sr, x = load_wav(path)
    mono = 0.5 * (x[:, 0] + x[:, 1])
    notes = [("E1", 28), ("E2", 40), ("C3", 48), ("C4", 60), ("C5", 72), ("C6", 84), ("C7", 96)]
    for i, (name, midi) in enumerate(notes):
        t0 = 0.05 + i * 1.4
        s0 = int((t0 + 0.01) * sr)
        s1 = int((t0 + 0.50) * sr)
        seg = mono[s0:s1]
        f1 = 440.0 * (2.0 ** ((midi - 69.0) / 12.0))
        rms = np.sqrt(np.mean(seg ** 2))
        peak = np.max(np.abs(seg))
        h1, _ = measure_peak_at_freq(seg, sr, f1, max(8.0, 0.03 * f1))
        # High frequency energy above 14 kHz (sanity check for harshness/aliasing)
        spec = np.abs(np.fft.rfft(seg * np.hanning(len(seg))))
        freqs = np.fft.rfftfreq(len(seg), 1.0 / sr)
        hi_energy = np.sqrt(np.mean(spec[freqs > 14000] ** 2))
        tot_energy = np.sqrt(np.mean(spec ** 2))
        print(f"  {name:2s} ({f1:7.1f} Hz): RMS={db(rms):+5.1f} dBFS | Peak={db(peak):+5.1f} dBFS | >14kHz ratio={db(hi_energy/tot_energy):+5.1f} dB")


def analyze_demo(name, path):
    sr, x = load_wav(path)
    L, R = x[:, 0], x[:, 1]
    peak = np.max(np.abs(x))
    rms_l = np.sqrt(np.mean(L ** 2))
    rms_r = np.sqrt(np.mean(R ** 2))
    dc = max(abs(np.mean(L)), abs(np.mean(R)))
    nans = int(np.sum(~np.isfinite(x)))
    clipped = int(np.sum(np.abs(x) >= 0.999))
    # Stereo width (side/mid energy ratio)
    mid = 0.5 * (L + R)
    side = 0.5 * (L - R)
    sm_ratio = np.sqrt(np.mean(side ** 2)) / max(np.sqrt(np.mean(mid ** 2)), 1e-12)
    # Spectral warmth balance: Low (40-350Hz) vs Mid (350-2000Hz) vs High (2000-8000Hz)
    spec = np.abs(np.fft.rfft(mid))
    freqs = np.fft.rfftfreq(len(mid), 1.0 / sr)
    e_low = np.sqrt(np.mean(spec[(freqs >= 40) & (freqs < 350)] ** 2))
    e_mid = np.sqrt(np.mean(spec[(freqs >= 350) & (freqs < 2000)] ** 2))
    e_hi  = np.sqrt(np.mean(spec[(freqs >= 2000) & (freqs < 8000)] ** 2))
    print(f"  {name:24s}: Peak={db(peak):+5.1f} dB | RMS={db(0.5*(rms_l+rms_r)):+5.1f} dB | DC={db(dc):+5.1f} dB | S/M={sm_ratio:.2f} | Lo/Mid/Hi={db(e_low/e_mid):+.1f}/{0.0:+.1f}/{db(e_hi/e_mid):+.1f} dB | clip={clipped} nan={nans}")


def main():
    out_dir = sys.argv[1] if len(sys.argv) > 1 else "renders"
    analyze_c4_velocity(os.path.join(out_dir, "diag_c4_vel_raw.wav"))
    analyze_register_sweep(os.path.join(out_dir, "diag_register_sweep.wav"))
    print("\n=== 3. PRESET & MUSICAL DEMO METRICS ===")
    demos = [
        ("Suitcase '75 Chords", "demo_suitcase75_chords.wav"),
        ("Neo-Soul Butter",    "demo_neosoul_butter.wav"),
        ("Dyno-My-Piano '81",  "demo_dyno81_chords.wav"),
        ("70s Fusion Phaser",  "demo_fusion_phaser.wav"),
        ("Mk I '73 Funk Bark", "demo_mki_funk_bark.wav"),
    ]
    for label, fn in demos:
        analyze_demo(label, os.path.join(out_dir, fn))


if __name__ == "__main__":
    main()
