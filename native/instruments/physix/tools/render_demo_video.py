#!/usr/bin/env python3
"""
Renders a 1920x1080 60fps showcase video (physix_demo.mp4) for the 5-plugin
Physix Physical Modeling Suite from physix_demo_audio.wav and
physix_demo_meta.json, piping frames directly into ffmpeg.

Features: title intro + outro cards, glowing stereo scope, scrolling
log-frequency spectrogram, mirrored spectrum bars, falling-note piano roll
into an illuminated keyboard with hit flashes, crossfaded patch transitions,
bass-reactive pulse and vignette.
"""

import json
import os
import math
import subprocess
import wave
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageChops

WAV_PATH  = "/Users/mg/dev/physix/demo/physix_demo_audio.wav"
META_PATH = "/Users/mg/dev/physix/demo/physix_demo_meta.json"
OUT_MP4   = "/Users/mg/dev/physix/demo/physix_demo.mp4"

W, H = 1920, 1080
FPS = 60
INTRO = 3.0   # seconds of title card before the audio starts
OUTRO = 3.5   # seconds of end card after the audio ends
LOOKAHEAD = 2.2  # seconds of falling notes visible above the keyboard

LO_MIDI, HI_MIDI = 28, 88
WHITE_PCS = {0, 2, 4, 5, 7, 9, 11}
PLUGINS = ["PHYSIX PIANO", "PHYSIX STRINGS", "PHYSIX BRASS", "PHYSIX PERCUSSION", "PHYSIX PLUCKED"]


# ---------------------------------------------------------------- helpers
def hex_rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def mix(a, b, t):
    t = max(0.0, min(1.0, t))
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def scale(c, k):
    return tuple(max(0, min(255, int(v * k))) for v in c)


def ease(x):
    x = max(0.0, min(1.0, x))
    return x * x * (3 - 2 * x)


def load_font(size, bold=False):
    paths = (["/System/Library/Fonts/Supplemental/Arial Bold.ttf", "/System/Library/Fonts/Helvetica.ttc"]
             if bold else
             ["/System/Library/Fonts/Supplemental/Arial.ttf", "/System/Library/Fonts/Helvetica.ttc"])
    for p in paths:
        try:
            return ImageFont.truetype(p, size)
        except Exception:
            pass
    return ImageFont.load_default()


def load_wav(path):
    with wave.open(path, "rb") as w:
        sr = w.getframerate()
        raw = w.readframes(w.getnframes())
    d = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    return sr, d[0::2].copy(), d[1::2].copy()


def text_w(draw, s, font):
    b = draw.textbbox((0, 0), s, font=font)
    return b[2] - b[0]


def spaced(s, n=1):
    return (" " * n).join(s)


# ---------------------------------------------------------------- keyboard geometry
def key_layout(x0, width):
    whites = [m for m in range(LO_MIDI, HI_MIDI + 1) if m % 12 in WHITE_PCS]
    kw = width / len(whites)
    geo = {}
    wx = {}
    for i, m in enumerate(whites):
        geo[m] = (x0 + i * kw, kw, False)
        wx[m] = x0 + i * kw
    bw = kw * 0.62
    for m in range(LO_MIDI, HI_MIDI + 1):
        if m % 12 not in WHITE_PCS and (m - 1) in wx:
            geo[m] = (wx[m - 1] + kw - bw * 0.5, bw, True)
    return geo, kw


# ---------------------------------------------------------------- main
def main():
    meta = json.load(open(META_PATH))
    clips = meta["clips"]
    piece = meta.get("piece", "")
    sr, left, right = load_wav(WAV_PATH)
    mono = 0.5 * (left + right)
    audio_dur = len(mono) / sr
    total_dur = INTRO + audio_dur + OUTRO
    total_frames = int(math.ceil(total_dur * FPS))

    # Notes: the suite renderer treats tOff as absolute; tOff < tOn means the
    # note was never released and rings to the end of its clip.
    notes = []
    for ci, c in enumerate(clips):
        for n in c["notes"]:
            end = n["tOff"] if n["tOff"] > n["tOn"] + 0.05 else c["endSec"]
            notes.append((n["tOn"], end if "hex" in n else min(end, c["endSec"]), n["midi"], n["vel"],
                          hex_rgb(n.get("hex", c["accentHex"]))))

    # Fonts
    f_brand = load_font(22, True)
    f_title = load_font(64, True)
    f_preset = load_font(40, True)
    f_sub = load_font(22)
    f_lbl = load_font(17, True)
    f_tiny = load_font(16)
    f_hero = load_font(150, True)
    f_hero_sub = load_font(30)

    # ---- Precompute spectrogram (one column per video frame)
    fft_n = 4096
    win = np.hanning(fft_n).astype(np.float32)
    freqs = np.fft.rfftfreq(fft_n, 1.0 / sr)
    SG_ROWS = 300
    edges = np.geomspace(40.0, 16000.0, SG_ROWS + 1)
    bins = [(int(np.searchsorted(freqs, edges[i])),
             max(int(np.searchsorted(freqs, edges[i])) + 1, int(np.searchsorted(freqs, edges[i + 1]))))
            for i in range(SG_ROWS)]
    n_audio_frames = int(math.ceil(audio_dur * FPS)) + 1
    padded = np.concatenate([np.zeros(fft_n, np.float32), mono, np.zeros(fft_n, np.float32)])
    sg = np.zeros((n_audio_frames, SG_ROWS), np.float32)
    for fi in range(n_audio_frames):
        c = int(fi / FPS * sr) + fft_n // 2
        spec = np.abs(np.fft.rfft(padded[c:c + fft_n] * win)) / (fft_n * 0.25)
        for r, (lo, hi) in enumerate(bins):
            sg[fi, r] = spec[lo:hi].max()
    sg_db = np.clip((20 * np.log10(np.maximum(sg, 1e-7)) + 80.0) / 72.0, 0, 1)
    # RMS envelope for pulse
    rms = np.array([float(np.sqrt(np.mean(mono[int(i / FPS * sr):int(i / FPS * sr) + sr // FPS + 1] ** 2) + 1e-12))
                    for i in range(n_audio_frames)])
    rms = np.nan_to_num(rms)
    rms_n = np.clip(rms / (np.percentile(rms, 98) + 1e-9), 0, 1.3)
    # Bass energy (40-160 Hz rows)
    bass_rows = np.where(edges[:-1] < 160)[0]
    bass = sg_db[:, bass_rows].mean(axis=1)

    # Vignette mask
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    d = np.sqrt(((xx - W / 2) / (W / 2)) ** 2 + ((yy - H / 2) / (H / 2)) ** 2)
    vignette = np.clip(1.0 - 0.45 * np.clip(d - 0.55, 0, 1) ** 1.6, 0, 1)[..., None]

    # Layout
    M = 60
    HDR_Y = 40
    PANEL_Y0, PANEL_Y1 = 330, 640
    ROLL_Y0, ROLL_Y1 = 660, 900
    KB_Y0, KB_Y1 = 900, 1030
    geo, white_w = key_layout(M, W - 2 * M)
    scope_box = (M, PANEL_Y0, M + 520, PANEL_Y1)
    sg_box = (M + 540, PANEL_Y0, W - M - 560, PANEL_Y1)
    sp_box = (W - M - 540, PANEL_Y0, W - M, PANEL_Y1)

    n_bars = 64
    bar_edges = np.linspace(0, SG_ROWS, n_bars + 1).astype(int)
    smooth = np.zeros(n_bars, np.float32)
    peaks = np.zeros(n_bars, np.float32)
    flashes = {}  # midi -> (time, color)

    # Stars / particles for background depth
    rng = np.random.default_rng(7)
    stars = rng.random((140, 3))

    cmd = [
        "ffmpeg", "-y", "-loglevel", "error",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
        "-i", WAV_PATH,
        "-filter_complex", f"[1:a]adelay={int(INTRO * 1000)}|{int(INTRO * 1000)},apad=whole_dur={total_dur:.3f},"
                           f"afade=t=out:st={total_dur - 1.5:.3f}:d=1.5[a]",
        "-map", "0:v", "-map", "[a]",
        "-c:v", "libx264", "-preset", "medium", "-crf", "17", "-pix_fmt", "yuv420p",
        "-movflags", "+faststart",
        "-c:a", "aac", "-b:a", "320k", OUT_MP4,
    ]
    preview = [float(x) for x in os.environ.get("PREVIEW", "").split(",") if x]
    proc = None if preview else subprocess.Popen(cmd, stdin=subprocess.PIPE)

    def clip_at(t):
        for i, c in enumerate(clips):
            if t <= c["endSec"] + 0.09:
                return i
        return len(clips) - 1

    for fidx in range(total_frames):
        T = fidx / FPS
        t = T - INTRO                       # audio time
        afi = int(np.clip(round(t * FPS), 0, n_audio_frames - 1))
        ci = clip_at(max(t, 0))
        clip = clips[ci]
        # Crossfade accent/background into the next clip
        nxt = clips[min(ci + 1, len(clips) - 1)]
        k = ease((t - (clip["endSec"] - 0.25)) / 0.35) if ci + 1 < len(clips) else 0.0
        accent = mix(hex_rgb(clip["accentHex"]), hex_rgb(nxt["accentHex"]), k)
        bg = mix(hex_rgb(clip["bgHex"]), hex_rgb(nxt["bgHex"]), k)
        level = float(rms_n[afi]) if 0 <= t <= audio_dur else 0.0
        pulse = float(bass[afi]) if 0 <= t <= audio_dur else 0.0

        # ---- Background: radial accent glow
        base = Image.new("RGB", (W, H), scale(bg, 0.8))
        glow = Image.new("RGB", (W // 4, H // 4), (0, 0, 0))
        gd = ImageDraw.Draw(glow)
        r = 120 + 60 * pulse
        gd.ellipse([W // 8 - r * 1.6, -r * 0.4, W // 8 + r * 1.6, r * 1.2], fill=scale(accent, 0.07 + 0.10 * pulse))
        gd.ellipse([W // 4 - 90, H // 4 - 30, W // 4 + 160, H // 4 + 120], fill=scale(accent, 0.04))
        glow = glow.filter(ImageFilter.GaussianBlur(40)).resize((W, H), Image.BILINEAR)
        img = ImageChops.add(base, glow)
        draw = ImageDraw.Draw(img)
        for sx, sy, sb in stars:
            px = (sx * W + T * 8 * (0.3 + sb)) % W
            py = sy * H
            v = int(40 + 70 * sb * (0.6 + 0.4 * math.sin(T * 2 + sx * 30)))
            draw.point((px, py), fill=mix(bg, accent, v / 255))

        fx = Image.new("RGB", (W, H), (0, 0, 0))  # glow layer
        fxd = ImageDraw.Draw(fx)

        card = scale(mix(bg, (255, 255, 255), 0.045), 1.0)
        border = mix(bg, accent, 0.22)
        muted = (150, 162, 182)

        # ---- Header
        a_in = ease((t - (clip["startSec"])) / 0.45) if ci > 0 else ease(t / 0.6)
        slide = int((1 - a_in) * 40)
        draw.text((M, HDR_Y), spaced("PHYSIX SUITE") + "   ·   " + spaced("PHYSICAL MODELING SYNTHESIS"),
                  font=f_brand, fill=muted)
        badge = f"PATCH {ci + 1:02d} / {len(clips):02d}"
        bwid = text_w(draw, badge, f_lbl) + 40
        draw.rounded_rectangle([W - M - bwid, HDR_Y - 4, W - M, HDR_Y + 32], radius=8, fill=card, outline=accent, width=2)
        draw.text((W - M - bwid + 20, HDR_Y + 3), badge, font=f_lbl, fill=accent)

        tcol = mix(bg, accent, a_in)
        draw.text((M - slide, HDR_Y + 40), clip["plugin"], font=f_title, fill=tcol)
        fxd.text((M - slide, HDR_Y + 40), clip["plugin"], font=f_title, fill=scale(accent, 0.7 * a_in))
        draw.text((M + slide, HDR_Y + 118), clip["preset"], font=f_preset, fill=mix(bg, (246, 248, 252), a_in))
        draw.text((M + slide * 2, HDR_Y + 172), clip["physics"], font=f_sub, fill=mix(bg, (170, 182, 200), a_in))

        # Live level meter beside the title
        lx = W - M - 360
        for i in range(24):
            on = i / 24 < level * 0.95
            colr = accent if i < 17 else ((250, 200, 60) if i < 21 else (250, 90, 80))
            draw.rounded_rectangle([lx + i * 15, HDR_Y + 80, lx + i * 15 + 10, HDR_Y + 112], radius=2,
                                   fill=colr if on else card)
            if on:
                fxd.rectangle([lx + i * 15, HDR_Y + 80, lx + i * 15 + 10, HDR_Y + 112], fill=scale(colr, 0.6))
        draw.text((lx, HDR_Y + 122), "OUTPUT LEVEL", font=f_tiny, fill=muted)
        if piece:
            draw.text((W - M - text_w(draw, piece, f_sub), HDR_Y + 172), piece, font=f_sub, fill=(205, 214, 228))

        # Suite pills
        pw = (W - 2 * M - 4 * 14) / 5
        for pi, pn in enumerate(PLUGINS):
            px = M + pi * (pw + 14)
            cur = pn == clip["plugin"]
            done = PLUGINS.index(clip["plugin"]) > pi
            draw.rounded_rectangle([px, 262, px + pw, 302], radius=10,
                                   fill=mix(card, accent, 0.28) if cur else card,
                                   outline=accent if cur else border, width=2 if cur else 1)
            if cur:
                fxd.rounded_rectangle([px, 262, px + pw, 302], radius=10, outline=accent, width=4)
            draw.text((px + 20, 272), f"{pi + 1:02d}  {pn.replace('PHYSIX ', '')}", font=f_lbl,
                      fill=(255, 255, 255) if cur else ((190, 200, 215) if done else (110, 122, 140)))
            if done:
                draw.line([(px + pw - 36, 282), (px + pw - 30, 289), (px + pw - 20, 274)], fill=accent, width=3)

        # ---- Panels
        for (x0, y0, x1, y1), lbl in ((scope_box, "STEREO PHASE SCOPE"),
                                      (sg_box, "SPECTROGRAM  ·  40 Hz – 16 kHz"),
                                      (sp_box, "HARMONIC SPECTRUM")):
            draw.rounded_rectangle([x0, y0, x1, y1], radius=14, fill=card, outline=border, width=1)
            draw.text((x0 + 20, y0 + 14), lbl, font=f_lbl, fill=muted)

        # Scope: Lissajous (mid/side) + waveform trace
        x0, y0, x1, y1 = scope_box
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2 + 14
        rad = min(x1 - x0, y1 - y0) * 0.40
        draw.line([(cx - rad, cy), (cx + rad, cy)], fill=border)
        draw.line([(cx, cy - rad), (cx, cy + rad)], fill=border)
        draw.ellipse([cx - rad, cy - rad, cx + rad, cy + rad], outline=border)
        if 0 <= t <= audio_dur:
            s = int(t * sr)
            n = 1600
            s0 = max(0, min(len(mono) - n, s - n))
            L, R = left[s0:s0 + n:2], right[s0:s0 + n:2]
            g = 2.2
            pts = [(cx + float(r - l) * rad * g * 0.7, cy - float(l + r) * rad * g * 0.7) for l, r in zip(L, R)]
            pts = [(min(max(px, x0 + 8), x1 - 8), min(max(py, y0 + 40), y1 - 8)) for px, py in pts]
            draw.line(pts, fill=mix(accent, (255, 255, 255), 0.35), width=2)
            fxd.line(pts, fill=accent, width=6)

        # Spectrogram scroll
        x0, y0, x1, y1 = sg_box
        sw, sh = int(x1 - x0 - 32), int(y1 - y0 - 56)
        if t >= 0:
            lo = afi - sw + 1
            cols = np.zeros((sw, SG_ROWS), np.float32)
            src_lo = max(lo, 0)
            cols[src_lo - lo:] = sg_db[src_lo:afi + 1]
            v = cols.T[::-1]  # rows: high freq on top
            acc = np.array(accent, np.float32) / 255
            # colormap: dark -> accent -> white
            v3 = v[..., None]
            rgb = np.where(v3 < 0.6, v3 / 0.6 * acc, acc + (v3 - 0.6) / 0.4 * (1 - acc))
            rgb = (rgb * 255).clip(0, 255).astype(np.uint8)
            sim = Image.fromarray(rgb, "RGB").resize((sw, sh), Image.BILINEAR)
            img.paste(ImageChops.lighter(img.crop((x0 + 16, y0 + 42, x0 + 16 + sw, y0 + 42 + sh)), sim),
                      (int(x0 + 16), int(y0 + 42)))
            fx.paste(sim.point(lambda p: int(p * 0.35)), (int(x0 + 16), int(y0 + 42)))
            # playhead
            draw.line([(x0 + 16 + sw - 1, y0 + 42), (x0 + 16 + sw - 1, y0 + 42 + sh)], fill=(255, 255, 255), width=2)
        for fhz in (100, 1000, 10000):
            ry = y0 + 42 + sh * (1 - math.log(fhz / 40) / math.log(16000 / 40))
            draw.text((x0 + 22, ry - 9), f"{fhz // 1000}k" if fhz >= 1000 else str(fhz), font=f_tiny, fill=muted)

        # Spectrum bars (mirrored with reflection)
        x0, y0, x1, y1 = sp_box
        spec_now = sg_db[afi] if 0 <= t <= audio_dur else np.zeros(SG_ROWS)
        for b in range(n_bars):
            val = float(spec_now[bar_edges[b]:bar_edges[b + 1]].max())
            smooth[b] = max(val, smooth[b] * 0.86)
            peaks[b] = max(smooth[b], peaks[b] - 0.008)
        pw_ = (x1 - x0 - 40) / n_bars
        base_y = y0 + (y1 - y0) * 0.74
        hmax = base_y - y0 - 52
        for b in range(n_bars):
            bx0 = x0 + 20 + b * pw_ + 1
            bx1 = bx0 + pw_ - 3
            hh = smooth[b] ** 1.4 * hmax
            colr = mix(accent, (255, 255, 255), 0.5 * smooth[b] ** 2)
            if hh > 1:
                draw.rounded_rectangle([bx0, base_y - hh, bx1, base_y], radius=2, fill=colr)
                fxd.rectangle([bx0, base_y - hh, bx1, base_y], fill=scale(accent, 0.55))
                draw.rectangle([bx0, base_y + 3, bx1, base_y + 3 + hh * 0.28], fill=mix(card, accent, 0.28))
            py = base_y - peaks[b] ** 1.4 * hmax - 4
            draw.line([(bx0, py), (bx1, py)], fill=(250, 252, 255), width=2)

        # ---- Falling-note roll
        draw.rounded_rectangle([M, ROLL_Y0, W - M, ROLL_Y1 + 8], radius=14, fill=scale(card, 0.92))
        for m in range(LO_MIDI, HI_MIDI + 1):
            if m % 12 == 0 and m in geo:
                gx = geo[m][0]
                draw.line([(gx, ROLL_Y0 + 6), (gx, ROLL_Y1)], fill=mix(card, border, 0.6))
        roll_h = ROLL_Y1 - ROLL_Y0
        active = {}
        for (on, off, m, vel, ncol) in notes:
            if off < t - 0.05 or on > t + LOOKAHEAD or m not in geo:
                continue
            gx, gw, black = geo[m]
            ya = ROLL_Y1 - (on - t) / LOOKAHEAD * roll_h
            yb = ROLL_Y1 - (off - t) / LOOKAHEAD * roll_h
            ya = min(ya, ROLL_Y1)
            yb = max(yb, ROLL_Y0 + 4)
            if ya - yb > 2:
                pad = 2
                fill = mix(ncol, (255, 255, 255), 0.15 + 0.3 * vel) if not black else scale(ncol, 0.8)
                draw.rounded_rectangle([gx + pad, yb, gx + gw - pad, ya], radius=5, fill=fill)
                fxd.rounded_rectangle([gx + pad, yb, gx + gw - pad, ya], radius=5, fill=scale(ncol, 0.5 + 0.4 * vel))
            if on <= t <= off:
                active[m] = (ncol, vel)
                if m not in flashes or flashes[m][0] < on:
                    flashes[m] = (on, ncol, vel)
        # Hit line
        draw.line([(M, ROLL_Y1), (W - M, ROLL_Y1)], fill=accent, width=2)
        fxd.line([(M, ROLL_Y1), (W - M, ROLL_Y1)], fill=accent, width=6)

        # ---- Keyboard
        for m, (gx, gw, black) in geo.items():
            if black:
                continue
            on = m in active
            colr = mix((236, 240, 246), active[m][0], 0.85) if on else (236, 240, 246)
            draw.rounded_rectangle([gx + 1, KB_Y0 + 6, gx + gw - 1, KB_Y1], radius=5, fill=colr)
            if on:
                fxd.rectangle([gx, KB_Y0, gx + gw, KB_Y1], fill=scale(active[m][0], 0.7))
        for m, (gx, gw, black) in geo.items():
            if not black:
                continue
            on = m in active
            colr = active[m][0] if on else (24, 27, 34)
            draw.rounded_rectangle([gx, KB_Y0 + 6, gx + gw, KB_Y0 + 6 + (KB_Y1 - KB_Y0) * 0.6], radius=4, fill=colr)
        # Hit flashes / sparks
        for m, (ton, ncol, vel) in list(flashes.items()):
            age = t - ton
            if age > 0.6 or age < 0:
                if age > 0.6:
                    del flashes[m]
                continue
            gx, gw, _ = geo[m]
            fcx = gx + gw / 2
            rr = 10 + 70 * age * (0.6 + vel)
            a = (1 - age / 0.6)
            fxd.ellipse([fcx - rr, ROLL_Y1 - rr * 0.6, fcx + rr, ROLL_Y1 + rr * 0.6],
                        fill=scale(ncol, 1.2 * a))
            for sp in range(6):
                ang = math.pi * (0.15 + 0.7 * ((m * 7 + sp * 13) % 17) / 17)
                dist = 160 * age * (0.5 + vel)
                spx = fcx + math.cos(ang) * dist * (1 if sp % 2 else -1)
                spy = ROLL_Y1 - math.sin(ang) * dist + 200 * age * age
                draw.ellipse([spx - 2, spy - 2, spx + 2, spy + 2], fill=mix(bg, (255, 255, 255), a))
                fxd.ellipse([spx - 5, spy - 5, spx + 5, spy + 5], fill=scale(ncol, a))

        # ---- Progress timeline with patch ticks
        py = 1050
        BW = W - 2 * M - 130
        draw.rounded_rectangle([M, py, M + BW, py + 8], radius=4, fill=card)
        frac = min(1, max(0, t / audio_dur))
        draw.rounded_rectangle([M, py, M + BW * frac, py + 8], radius=4, fill=accent)
        fxd.rounded_rectangle([M, py, M + BW * frac, py + 8], radius=4, fill=accent)
        for c in clips[1:]:
            tx = M + BW * c["startSec"] / audio_dur
            draw.line([(tx, py - 3), (tx, py + 11)], fill=muted, width=1)
        tt = max(0, min(t, audio_dur))
        draw.text((W - M - 108, py - 6), f"{int(tt) // 60}:{int(tt) % 60:02d} / {int(audio_dur) // 60}:{int(audio_dur) % 60:02d}",
                  font=f_tiny, fill=muted)

        # ---- Bloom composite
        small = fx.resize((W // 4, H // 4), Image.BILINEAR)
        bloom = small.filter(ImageFilter.GaussianBlur(6)).resize((W, H), Image.BILINEAR)
        bloom2 = fx.resize((W // 2, H // 2), Image.BILINEAR).filter(ImageFilter.GaussianBlur(3)).resize((W, H), Image.BILINEAR)
        img = ImageChops.add(img, bloom)
        img = ImageChops.add(img, bloom2.point(lambda p: p // 2))

        # ---- Intro / outro overlays
        if T < INTRO + 0.6 or T > INTRO + audio_dur:
            ov = Image.new("RGB", (W, H), (6, 8, 12))
            od = ImageDraw.Draw(ov)
            ofx = Image.new("RGB", (W, H), (0, 0, 0))
            ofd = ImageDraw.Draw(ofx)
            if T < INTRO + 0.6:
                p = T
                hero = "PHYSIX"
                a1 = ease(p / 0.9)
                hw = text_w(od, hero, f_hero)
                od.text(((W - hw) / 2, 330 + (1 - a1) * 30), hero, font=f_hero, fill=mix((6, 8, 12), (255, 255, 255), a1))
                # Colored underline sweeping in with each plugin color
                cols = [hex_rgb(h) for h in dict.fromkeys(c["accentHex"] for c in clips)][:5]
                sweep = ease((p - 0.5) / 1.2)
                seg = 700 / len(cols)
                for i, cc in enumerate(cols):
                    sx0 = W / 2 - 350 + i * seg
                    w_ = seg * max(0, min(1, sweep * len(cols) - i))
                    od.rectangle([sx0, 530, sx0 + w_, 538], fill=cc)
                    ofd.rectangle([sx0, 526, sx0 + w_, 542], fill=cc)
                a2 = ease((p - 1.1) / 0.8)
                sub = "PHYSICAL MODELING SYNTHESIS SUITE"
                sub_s = spaced(sub)
                od.text(((W - text_w(od, sub_s, f_hero_sub)) / 2, 580), sub_s, font=f_hero_sub,
                        fill=mix((6, 8, 12), (200, 210, 225), a2))
                a3 = ease((p - 1.7) / 0.7)
                line = f"{piece}   —   {len(clips)} patches, 5 engines, zero samples"
                od.text(((W - text_w(od, line, f_sub)) / 2, 640), line, font=f_sub, fill=mix((6, 8, 12), (140, 150, 168), a3))
                alpha = 1.0 - ease((T - INTRO) / 0.6)
            else:
                p = T - INTRO - audio_dur
                a1 = ease(p / 0.8)
                hero = "PHYSIX"
                hw = text_w(od, hero, f_hero)
                od.text(((W - hw) / 2, 360), hero, font=f_hero, fill=(255, 255, 255))
                cols = [hex_rgb(h) for h in dict.fromkeys(c["accentHex"] for c in clips)][:5]
                for i, cc in enumerate(cols):
                    sx0 = W / 2 - 350 + i * 140
                    od.rectangle([sx0, 560, sx0 + 140, 568], fill=cc)
                    ofd.rectangle([sx0, 556, sx0 + 140, 572], fill=cc)
                s2 = "Every sound in this video is computed from physics. No samples."
                od.text(((W - text_w(od, s2, f_hero_sub)) / 2, 610), s2, font=f_hero_sub, fill=(200, 210, 225))
                alpha = a1 * (1.0 - ease((p - OUTRO + 0.8) / 0.8) * 0.0)
                fade_black = ease((p - OUTRO + 0.7) / 0.7)
            ob = ofx.resize((W // 4, H // 4), Image.BILINEAR).filter(ImageFilter.GaussianBlur(8)).resize((W, H), Image.BILINEAR)
            ov = ImageChops.add(ov, ob)
            img = Image.blend(img, ov, max(0.0, min(1.0, alpha)))
            if T > INTRO + audio_dur:
                img = Image.blend(img, Image.new("RGB", (W, H), (0, 0, 0)), fade_black)

        # ---- Vignette
        arr = (np.asarray(img, np.float32) * vignette).astype(np.uint8)
        if preview:
            if any(abs(T - pt) < 0.5 / FPS for pt in preview):
                Image.fromarray(arr).save(os.environ.get("PREVIEW_DIR", ".") + f"/frame_{T:06.2f}.png")
            if T > max(preview):
                return
            continue
        proc.stdin.write(arr.tobytes())
        if fidx % 300 == 0:
            print(f"frame {fidx}/{total_frames}", flush=True)

    proc.stdin.close()
    if proc.wait() != 0:
        raise RuntimeError("ffmpeg failed")
    print(f"Rendered {total_frames} frames ({total_dur:.1f}s) -> {OUT_MP4}")


if __name__ == "__main__":
    main()
