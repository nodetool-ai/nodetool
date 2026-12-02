// Renders the Physix showcase audio track + frame-accurate MIDI metadata JSON:
// Pachelbel's Canon in D played as one continuous piece through all 5 engines.

#include "../src/dsp/PianoPresets.h"
#include "../src/dsp/PianoSynth.h"
#include "../strings/src/dsp/BowedStringSynth.h"
#include "../brass/src/dsp/BrassSynth.h"
#include "../percussion/src/dsp/PercussionSynth.h"
#include "../plucked/src/dsp/PluckedSynth.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <functional>
#include <iomanip>
#include <iostream>
#include <string>
#include <vector>

namespace
{

struct NoteEvent
{
    int    midi = 60;
    double vel  = 0.75;
    double tOn  = 0.0;
    double tOff = 1.0;
};

struct ClipMeta
{
    std::string plugin;
    std::string preset;
    std::string physics;
    std::string accentHex;
    std::string bgHex;
    double      startSec = 0.0;
    double      endSec   = 0.0;
    std::vector<NoteEvent> notes;
};

void writeWav16Stereo(const std::string& path,
                      const std::vector<float>& L,
                      const std::vector<float>& R,
                      int sr)
{
    const uint32_t n        = static_cast<uint32_t>(L.size());
    const uint32_t dataSize = n * 4;
    const uint32_t riffSize = 36 + dataSize;
    std::ofstream out(path, std::ios::binary);
    auto w16 = [&](uint16_t v) { out.write(reinterpret_cast<const char*>(&v), 2); };
    auto w32 = [&](uint32_t v) { out.write(reinterpret_cast<const char*>(&v), 4); };

    out.write("RIFF", 4); w32(riffSize); out.write("WAVE", 4);
    out.write("fmt ", 4); w32(16); w16(1); w16(2);
    w32(static_cast<uint32_t>(sr)); w32(static_cast<uint32_t>(sr * 4));
    w16(4); w16(16);
    out.write("data", 4); w32(dataSize);

    for (uint32_t i = 0; i < n; ++i)
    {
        const int16_t sL = static_cast<int16_t>(std::clamp(L[i], -1.0f, 1.0f) * 32767.0f);
        const int16_t sR = static_cast<int16_t>(std::clamp(R[i], -1.0f, 1.0f) * 32767.0f);
        out.write(reinterpret_cast<const char*>(&sL), 2);
        out.write(reinterpret_cast<const char*>(&sR), 2);
    }
}

std::string jsonEscape(const std::string& s)
{
    std::string out;
    out.reserve(s.size() + 8);
    for (char c : s)
    {
        if (c == '"' || c == '\\') out.push_back('\\');
        out.push_back(c);
    }
    return out;
}

// Helper to render a clip with note scheduling, clean loudness normalization, and smooth fades
template <typename NoteOnFn, typename NoteOffFn, typename RenderFn>
void renderClip(double sr,
                double durationSec,
                const std::vector<NoteEvent>& notes,
                NoteOnFn&& onNoteOn,
                NoteOffFn&& onNoteOff,
                RenderFn&& onRender,
                std::vector<float>& outL,
                std::vector<float>& outR,
                float targetPeak = 0.78f)
{
    const int total = static_cast<int>(std::round(durationSec * sr));
    std::vector<float> bufL(static_cast<size_t>(total), 0.0f);
    std::vector<float> bufR(static_cast<size_t>(total), 0.0f);

    struct Scheduled { int sample; bool isOn; int midi; double vel; };
    std::vector<Scheduled> sched;
    sched.reserve(notes.size() * 2);
    for (const auto& ne : notes)
    {
        sched.push_back({ std::clamp(static_cast<int>(std::round(ne.tOn * sr)), 0, total - 1), true, ne.midi, ne.vel });
        sched.push_back({ std::clamp(static_cast<int>(std::round(ne.tOff * sr)), 0, total - 1), false, ne.midi, 0.0 });
    }
    std::stable_sort(sched.begin(), sched.end(), [](const Scheduled& a, const Scheduled& b)
    {
        if (a.sample != b.sample) return a.sample < b.sample;
        return (!a.isOn && b.isOn); // noteOff before noteOn at same sample
    });

    size_t evIdx = 0;
    float peak = 1.0e-6f;
    for (int i = 0; i < total; ++i)
    {
        while (evIdx < sched.size() && sched[evIdx].sample <= i)
        {
            if (sched[evIdx].isOn) onNoteOn(sched[evIdx].midi, sched[evIdx].vel);
            else                   onNoteOff(sched[evIdx].midi);
            ++evIdx;
        }
        float l = 0.0f, r = 0.0f;
        onRender(l, r);
        bufL[static_cast<size_t>(i)] = l;
        bufR[static_cast<size_t>(i)] = r;
        peak = std::max({ peak, std::abs(l), std::abs(r) });
    }

    // Normalize gently (cap gain at 6.5x so quiet passages stay natural)
    const float gain = std::min(6.5f, targetPeak / peak);
    const int fadeIn  = static_cast<int>(0.015 * sr);
    const int fadeOut = static_cast<int>(0.22 * sr);

    for (int i = 0; i < total; ++i)
    {
        float env = 1.0f;
        if (i < fadeIn)
            env = static_cast<float>(i) / static_cast<float>(fadeIn);
        else if (i > total - fadeOut)
            env = static_cast<float>(total - i) / static_cast<float>(fadeOut);

        const float sL = std::tanh(bufL[static_cast<size_t>(i)] * gain * env * 1.05f);
        const float sR = std::tanh(bufR[static_cast<size_t>(i)] * gain * env * 1.05f);
        outL.push_back(sL);
        outR.push_back(sR);
    }
}

physix::PianoParams fromPianoPreset(const physix::PianoPreset& pr, bool sustain)
{
    physix::PianoParams p;
    p.paradigm           = pr.paradigm;
    p.wgInterp           = pr.wgInterp;
    p.hammerStiffness    = pr.hammerStiffness;
    p.hammerNonlinearity = pr.hammerNonlin;
    p.hammerHysteresis   = pr.hammerHyst;
    p.strikePosition     = pr.strikePos;
    p.inharmonicityScale = pr.inharmonicity;
    p.airDamping         = pr.airDamping;
    p.viscoelasticLoss   = pr.viscoLoss;
    p.unisonDetuneCents  = pr.unisonDetune;
    p.fdtdOversample2x   = pr.fdtdOversample;
    p.soundboardMix      = pr.boardMix;
    p.soundboardDecay    = pr.boardDecay;
    p.sympatheticLevel   = pr.sympathetic;
    p.sustainPedal       = sustain;
    p.masterGain         = pr.masterGain;
    return p;
}

physix_strings::BowedParams fromStringsPreset(const physix_strings::BowedPreset& pr)
{
    physix_strings::BowedParams p;
    p.instrument     = pr.instrument;
    p.playMode       = pr.playMode;
    p.bowForce       = pr.bowForce;
    p.bowVelocity    = pr.bowVelocity;
    p.bowPosition    = pr.bowPosition;
    p.ensembleSpread = pr.ensembleSpread;
    p.attackSec      = pr.attackSec;
    p.releaseSec     = pr.releaseSec;
    p.vibratoRate    = pr.vibratoRate;
    p.vibratoDepth   = pr.vibratoDepth;
    p.stringBright   = pr.stringBright;
    p.bodyMix        = pr.bodyMix;
    p.roomMix        = pr.roomMix;
    p.masterGain     = pr.masterGain;
    return p;
}

physix_brass::BrassParams fromBrassPreset(const physix_brass::BrassPreset& pr)
{
    physix_brass::BrassParams p;
    p.instrument     = pr.instrument;
    p.breathPressure = pr.breathPressure;
    p.lipTension     = pr.lipTension;
    p.flareBright    = pr.flareBright;
    p.ensembleSpread = pr.ensembleSpread;
    p.attackSec      = pr.attackSec;
    p.releaseSec     = pr.releaseSec;
    p.vibratoRate    = pr.vibratoRate;
    p.vibratoDepth   = pr.vibratoDepth;
    p.slideGlideSec  = pr.slideGlideSec;
    p.roomMix        = pr.roomMix;
    p.masterGain     = pr.masterGain;
    return p;
}

physix_perc::PercParams fromPercPreset(const physix_perc::PercPreset& pr)
{
    physix_perc::PercParams p;
    p.geometry       = pr.geometry;
    p.malletHardness = pr.malletHardness;
    p.malletNonlin   = pr.malletNonlin;
    p.strikePosition = pr.strikePosition;
    p.malletMass     = pr.malletMass;
    p.nonlinTension  = pr.nonlinTension;
    p.snareWireMix   = pr.snareWireMix;
    p.damping        = pr.damping;
    p.inharmonicWarp = pr.inharmonicWarp;
    p.resonatorMix   = pr.resonatorMix;
    p.motorRate      = pr.motorRate;
    p.roomMix        = pr.roomMix;
    p.masterGain     = pr.masterGain;
    return p;
}

physix_plucked::PluckedParams fromPluckedPreset(const physix_plucked::PluckedPreset& pr)
{
    physix_plucked::PluckedParams p;
    p.instrument       = pr.instrument;
    p.pluckPosition    = pr.pluckPosition;
    p.plectrumHardness = pr.plectrumHardness;
    p.tensionMod       = pr.tensionMod;
    p.fretBuzz         = pr.fretBuzz;
    p.stringBright     = pr.stringBright;
    p.decayScale       = pr.decayScale;
    p.stiffness        = pr.stiffness;
    p.sympatheticMix   = pr.sympatheticMix;
    p.bodyMix          = pr.bodyMix;
    p.bodySize         = pr.bodySize;
    p.roomMix          = pr.roomMix;
    p.masterGain       = pr.masterGain;
    p.palmMute         = pr.palmMute;
    return p;
}

} // namespace



// =============================================================================
// One continuous piece: Johann Pachelbel, Canon in D (public domain), arranged
// for orchestra. Every instrument is a track that runs over the whole piece.
// Each section features one patch, but the instruments that came before stay
// in as accompaniment, so the texture builds like an orchestra to a tutti finale.
// =============================================================================
namespace score
{
constexpr double kBpm  = 80.0;
constexpr double kBeat = 60.0 / kBpm;           // 0.75 s

constexpr int kBass[8]   = { 50, 45, 47, 42, 43, 38, 43, 45 };
constexpr int kTriad[8][3] = {
    { 50, 54, 57 }, { 49, 52, 57 }, { 50, 54, 59 }, { 49, 54, 57 },
    { 50, 55, 59 }, { 50, 54, 57 }, { 50, 55, 59 }, { 49, 52, 57 } };
constexpr int kV1[8]  = { 78, 76, 74, 73, 71, 69, 71, 73 };
constexpr int kV2[8]  = { 74, 73, 71, 69, 67, 66, 67, 64 };
constexpr int kV3[16] = { 62, 66, 69, 67, 66, 62, 66, 64, 62, 59, 62, 69, 67, 71, 69, 73 };
constexpr int kTimp[8] = { 38, 45, 47, 42, 43, 38, 43, 45 };

// Section starts (beats). One cycle of the ground bass = 16 beats.
constexpr double kPiano = 0, kStrings = 32, kBrass = 48, kHorns = 56, kClar = 64,
                 kMarimba = 80, kGong = 96, kTimpani = 100, kGuitar = 108, kFinale = 124,
                 kLastChord = 140, kEnd = 144;

struct Track
{
    std::string hex;               // colour of the plugin, for the video
    std::vector<NoteEvent> notes;  // beats, absolute
    void add(int midi, double vel, double beatOn, double beats)
    {
        notes.push_back({ midi, std::clamp(vel, 0.05, 1.0), beatOn, beatOn + beats });
    }
    // Sustained triads (optionally with the canon melody on top)
    void chords(double b0, int c0, int c1, double vel, int oct = 12, double len = 2.08, const int* top = nullptr, int topOct = 0)
    {
        for (int c = c0; c < c1; ++c)
        {
            const double on = b0 + (c - c0) * 2.0;
            for (int k = 0; k < 3; ++k) add(kTriad[c][k] + oct, vel, on, len);
            if (top) add(top[c] + topOct, vel + 0.08, on, len);
        }
    }
    // Ground bass: root on the beat, octave on the off-beat
    void walkingBass(double b0, int c0, int c1, double vel, int oct = 0)
    {
        for (int c = c0; c < c1; ++c)
        {
            const double on = b0 + (c - c0) * 2.0;
            add(kBass[c] + oct, vel, on, 0.9);
            add(kBass[c] + oct + 12, vel - 0.14, on + 1.0, 0.9);
        }
    }
};
} // namespace score

int main()
{
    using namespace score;
    constexpr double sr = 48000.0;
    const double tailSec = 6.0;
    const double totalSec = kEnd * kBeat + tailSec;
    const size_t total = static_cast<size_t>(totalSec * sr);

    const char* cPiano = "#38bdf8"; const char* cStr = "#fb7185"; const char* cBrass = "#eab308";
    const char* cPerc = "#14b8a6";  const char* cPl = "#f59e0b";

    Track pno{ cPiano }, pad{ cStr }, pizz{ cStr }, ens{ cBrass }, horn{ cBrass }, clar{ cBrass },
          mar{ cPerc }, ensAcc{ cBrass }, hornAcc{ cBrass }, gong{ cPerc }, timp{ cPerc }, gtr{ cPl }, slap{ cPl };

    // ---------------- 1. Piano solo, then the strings creep in
    for (int cyc = 0; cyc < 2; ++cyc)
        for (int c = 0; c < 8; ++c)
        {
            const double b0 = kPiano + cyc * 16 + c * 2;
            pno.add(kBass[c], cyc ? 0.66 : 0.58, b0, 2.1);
            if (cyc) pno.add(kBass[c] - 12, 0.56, b0, 2.1);
            const int pat[4] = { kTriad[c][0] + 12, kTriad[c][1] + 12, kTriad[c][2] + 12, kTriad[c][1] + 12 };
            for (int k = 0; k < 4; ++k) pno.add(pat[k], (cyc ? 0.36 : 0.46) + (k == 0 ? 0.06 : 0.0), b0 + k * 0.5, 1.2);
            if (cyc) pno.add(kV1[c], 0.80, b0, 2.05);
        }
    pno.add(81, 0.66, 31.0, 1.2);
    pad.chords(24, 4, 8, 0.26);                                  // soft swell under the piano

    // ---------------- 2. Strings: pizzicato theme, pad, piano keeps rippling
    for (int c = 0; c < 8; ++c)
    {
        const double b0 = kStrings + c * 2;
        pizz.add(kBass[c], 0.84, b0, 0.9);
        pizz.add(kBass[c] + 12, 0.62, b0 + 1.0, 0.9);
        for (int k = 0; k < 2; ++k) pizz.add(kV3[c * 2 + k] + 12, 0.80 + (k ? 0.0 : 0.05), b0 + k, 0.9);
        for (int k = 0; k < 4; ++k) pno.add(kTriad[c][k % 3 == 0 ? 0 : (k == 1 ? 1 : 2)] + 24, 0.34, b0 + k * 0.5, 1.0);
    }
    pad.chords(kStrings, 0, 8, 0.40);

    // ---------------- 3. Brass fanfare over pizz bass, strings and timpani
    {
        const double hits[3][2] = { { 0.0, 0.9 }, { 1.0, 0.42 }, { 1.5, 0.42 } };
        for (int c = 0; c < 4; ++c)
        {
            const double b0 = kBrass + c * 2;
            const bool last = (c == 3);
            for (int h = 0; h < (last ? 1 : 3); ++h)
            {
                const double on = b0 + hits[h][0], ln = last ? 2.0 : hits[h][1];
                const double v = h == 0 ? 0.92 : 0.80;
                ens.add(kBass[c], v, on, ln);
                for (int k = 0; k < 3; ++k) ens.add(kTriad[c][k] + (k == 0 ? 12 : 0), v - 0.04, on, ln);
                ens.add(kV1[c] - 12, v + 0.04, on, ln);
            }
            timp.add(kTimp[c], 0.72, b0, 1.0);
        }
    }
    pizz.walkingBass(kBrass, 0, 4, 0.72);
    pad.chords(kBrass, 0, 4, 0.40);

    // ---------------- 4. Horns answer; strings and pizz stay underneath
    {
        const int third[4] = { 55, 54, 55, 57 };
        for (int c = 4; c < 8; ++c)
        {
            const double b0 = kHorns + (c - 4) * 2;
            horn.add(kV1[c] - 12, 0.86, b0, 2.0);
            horn.add(third[c - 4], 0.74, b0, 2.0);
            horn.add(kBass[c], 0.72, b0, 2.0);
        }
    }
    pizz.walkingBass(kHorns, 4, 8, 0.66);
    pad.chords(kHorns, 4, 8, 0.36);

    // ---------------- 5. Clarinet duet; horns hold soft pedal notes, pizz walks
    for (int q = 0; q < 16; ++q) clar.add(kV3[q], 0.76 + ((q % 2) == 0 ? 0.05 : 0.0), kClar + q, q == 15 ? 1.2 : 0.96);
    for (int c = 0; c < 8; ++c)
    {
        clar.add(kV2[c] - 12, 0.56, kClar + c * 2, 1.96);
        hornAcc.add(kBass[c], 0.48, kClar + c * 2, 2.0);
    }
    pizz.walkingBass(kClar, 0, 8, 0.58);
    pad.chords(kClar, 0, 8, 0.28);

    // ---------------- 6. Marimba 16ths; clarinet sings the long theme over it
    for (int c = 0; c < 8; ++c)
    {
        const double b0 = kMarimba + c * 2;
        const int t0 = kTriad[c][0] + 12, t1 = kTriad[c][1] + 12, t2 = kTriad[c][2] + 12;
        const int arp[8] = { t0, t1, t2, t0 + 12, t1 + 12, t0 + 12, t2, t1 };
        mar.add(kBass[c] + 12, 0.84, b0, 1.0);
        for (int k = 0; k < 8; ++k) mar.add(arp[k], (k % 4 == 0) ? 0.82 : 0.62, b0 + k * 0.25, 0.4);
        clar.add(kV1[c] - 12, 0.48, b0, 1.96);
    }
    pizz.walkingBass(kMarimba, 0, 8, 0.56);
    pad.chords(kMarimba, 0, 8, 0.26);

    // ---------------- 7. Tam-tam fermata; strings hold the dominant
    gong.add(38, 0.97, kGong, 4.0);
    pad.chords(kGong, 7, 8, 0.46, 12, 4.05);

    // ---------------- 8. Timpani build-up with a brass and string crescendo
    {
        const int pitch[4] = { 43, 38, 43, 45 };
        for (int c = 0; c < 3; ++c)
            for (int k = 0; k < 4; ++k)
                timp.add(pitch[c], 0.60 + 0.04 * c + (k == 0 ? 0.14 : 0.0), kTimpani + c * 2 + k * 0.5, 0.5);
        for (int k = 0; k < 8; ++k) timp.add(45, 0.66 + 0.045 * k, kTimpani + 6.0 + k * 0.25, 0.25);
        for (int c = 4; c < 8; ++c)
        {
            const double b0 = kTimpani + (c - 4) * 2, v = 0.38 + 0.07 * (c - 4);
            ensAcc.add(kBass[c], v, b0, 2.0);
            for (int k = 0; k < 3; ++k) ensAcc.add(kTriad[c][k] + 12, v, b0, 2.0);
            pad.chords(b0, c, c + 1, 0.40 + 0.06 * (c - 4));
        }
    }

    // ---------------- 9. Guitar fingerstyle; horn counter-melody, strings and pizz underneath
    for (int c = 0; c < 8; ++c)
    {
        const double b0 = kGuitar + c * 2;
        gtr.add(kBass[c], 0.80, b0, 2.0);
        gtr.add(kTriad[c][1] + 12, 0.62, b0 + 0.5, 1.5);
        gtr.add(kV1[c] - 12, 0.84, b0 + 1.0, 1.0);
        gtr.add(kTriad[c][2] + 12 == kV1[c] - 12 ? kTriad[c][0] + 12 : kTriad[c][2] + 12, 0.60, b0 + 1.5, 0.5);
        hornAcc.add(kV2[c] - 12, 0.40, b0, 2.0);
    }
    pizz.walkingBass(kGuitar, 0, 8, 0.52);
    pad.chords(kGuitar, 0, 8, 0.24);

    // ---------------- 10. Tutti finale: slap bass drives the whole orchestra
    {
        const int root[8] = { 38, 33, 35, 30, 31, 38, 31, 33 };
        for (int c = 0; c < 8; ++c)
        {
            const double b0 = kFinale + c * 2;
            const int r = root[c];
            slap.add(r,      0.90, b0 + 0.00, 0.40);
            slap.add(r + 12, 0.84, b0 + 0.50, 0.22);
            slap.add(r,      0.55, b0 + 0.75, 0.20);
            slap.add(r,      0.88, b0 + 1.00, 0.40);
            slap.add(r + 12, 0.86, b0 + 1.50, 0.22);
            slap.add(r + 7,  0.80, b0 + 1.75, 0.22);
            for (int h = 0; h < 2; ++h)
                for (int k = 0; k < 3; ++k) gtr.add(kTriad[c][k] + 12, 0.66, b0 + 0.5 + h + k * 0.02, 0.35);
            // Brass: the theme, with full chords
            ensAcc.add(kV1[c] - 12, 0.78, b0, 2.0);
            for (int k = 1; k < 3; ++k) ensAcc.add(kTriad[c][k], 0.64, b0, 2.0);
            hornAcc.add(kV2[c] - 12, 0.64, b0, 2.0);
            timp.add(kTimp[c], 0.80, b0, 1.0);
            // Marimba sparkle in 8ths, piano octave chords on the beats
            const int t0 = kTriad[c][0] + 24, t1 = kTriad[c][1] + 24, t2 = kTriad[c][2] + 24;
            const int arp[4] = { t0, t1, t2, t1 };
            for (int k = 0; k < 4; ++k) mar.add(arp[k], 0.72, b0 + k * 0.5, 0.4);
            for (int k = 0; k < 2; ++k)
            {
                pno.add(kBass[c] - 12, 0.56, b0 + k, 0.9);
                for (int n = 0; n < 3; ++n) pno.add(kTriad[c][n] + 12, 0.48, b0 + k, 0.9);
            }
        }
        pad.chords(kFinale, 0, 8, 0.60, 12, 2.08, kV1, 0);

        // Final D major chord, everyone
        const double f = kLastChord;
        slap.add(26, 1.00, f, 4.0); slap.add(38, 0.90, f, 4.0);
        const int fin[6] = { 50, 57, 62, 66, 69, 74 };
        for (int k = 0; k < 6; ++k) gtr.add(fin[k], 0.95, f + k * 0.03, 4.0);
        for (int n : { 38, 50, 57, 62, 66, 69, 74, 78 }) pno.add(n, 0.82, f, 4.0);
        for (int n : { 50, 57, 62, 66, 74 }) ensAcc.add(n, 0.92, f, 3.6);
        for (int n : { 62, 66, 69, 74 }) pad.add(n, 0.70, f, 4.0);
        hornAcc.add(57, 0.80, f, 3.6); hornAcc.add(62, 0.80, f, 3.6);
        for (int k = 0; k < 12; ++k) timp.add(38, 0.55 + 0.035 * k, f + k * 0.125, 0.125);
        gong.add(38, 0.90, f, 4.0);
        mar.add(74, 0.85, f, 2.0); mar.add(86, 0.80, f, 2.0);
    }

    // ---------------- Render every track over the whole timeline
    std::vector<float> mixL(total, 0.0f), mixR(total, 0.0f);
    auto renderTrack = [&](auto& synth, const Track& tr, float levelDb, const char* name)
    {
        struct Ev { size_t s; bool on; int midi; double vel; };
        std::vector<Ev> ev;
        for (const auto& n : tr.notes)
        {
            ev.push_back({ static_cast<size_t>(n.tOn * kBeat * sr), true, n.midi, n.vel });
            ev.push_back({ static_cast<size_t>(n.tOff * kBeat * sr), false, n.midi, 0.0 });
        }
        std::stable_sort(ev.begin(), ev.end(), [](const Ev& a, const Ev& b)
        { return a.s != b.s ? a.s < b.s : (!a.on && b.on); });
        std::vector<float> L(total), R(total);
        float peak = 1.0e-6f;
        size_t e = 0;
        for (size_t i = 0; i < total; ++i)
        {
            while (e < ev.size() && ev[e].s <= i)
            {
                if (ev[e].on) synth.noteOn(ev[e].midi, ev[e].vel); else synth.noteOff(ev[e].midi);
                ++e;
            }
            float l = 0.0f, r = 0.0f;
            synth.renderSample(l, r);
            L[i] = l; R[i] = r;
            peak = std::max({ peak, std::abs(l), std::abs(r) });
        }
        const float g = std::pow(10.0f, levelDb / 20.0f) / peak;
        for (size_t i = 0; i < total; ++i) { mixL[i] += L[i] * g; mixR[i] += R[i] * g; }
        // Level of this track in each section (dB), to check the balance
        std::printf("  %-16s", name);
        const double secs[] = { kPiano, kStrings, kBrass, kHorns, kClar, kMarimba, kGong, kTimpani, kGuitar, kFinale, kEnd };
        for (int k = 0; k < 10; ++k)
        {
            const size_t i0 = static_cast<size_t>(secs[k] * kBeat * sr), i1 = static_cast<size_t>(secs[k + 1] * kBeat * sr);
            double acc = 0.0;
            for (size_t i = i0; i < i1; ++i) acc += (L[i] * g) * (L[i] * g);
            const double db = 10.0 * std::log10(acc / static_cast<double>(i1 - i0) + 1e-12);
            if (db < -60.0) std::printf("     .");
            else            std::printf(" %5.0f", db);
        }
        std::printf("\n");
    };

    {
        physix::PianoSynth s; s.prepare(sr);
        s.setParameters(fromPianoPreset(physix::kFactoryPresets[0], false));
        renderTrack(s, pno, 0.0f, "piano");
    }
    {
        physix_strings::BowedStringSynth a, p;
        a.prepare(sr); a.setParameters(fromStringsPreset(physix_strings::kBowedPresets[5]));
        p.prepare(sr); p.setParameters(fromStringsPreset(physix_strings::kBowedPresets[7]));
        renderTrack(a, pad, -10.0f, "adagio strings");
        renderTrack(p, pizz, -2.0f, "pizzicato");
    }
    {
        physix_brass::BrassSynth e, h, c;
        e.prepare(sr); e.setParameters(fromBrassPreset(physix_brass::kBrassPresets[0]));
        h.prepare(sr); h.setParameters(fromBrassPreset(physix_brass::kBrassPresets[1]));
        c.prepare(sr); c.setParameters(fromBrassPreset(physix_brass::kBrassPresets[4]));
        renderTrack(e, ens, -1.0f, "brass ensemble");
        renderTrack(h, horn, -2.0f, "horns");
        renderTrack(c, clar, -2.0f, "clarinet");
        physix_brass::BrassSynth e2, h2;
        e2.prepare(sr); e2.setParameters(fromBrassPreset(physix_brass::kBrassPresets[0]));
        h2.prepare(sr); h2.setParameters(fromBrassPreset(physix_brass::kBrassPresets[1]));
        renderTrack(e2, ensAcc, -7.0f, "brass (accomp)");
        renderTrack(h2, hornAcc, -9.0f, "horns (accomp)");
    }
    {
        physix_perc::PercussionSynth m, g, t;
        m.prepare(sr); m.setParameters(fromPercPreset(physix_perc::kPercPresets[0]));
        g.prepare(sr); g.setParameters(fromPercPreset(physix_perc::kPercPresets[2]));
        t.prepare(sr); t.setParameters(fromPercPreset(physix_perc::kPercPresets[1]));
        renderTrack(m, mar, -3.0f, "marimba");
        renderTrack(g, gong, -2.0f, "tam-tam");
        renderTrack(t, timp, 0.0f, "timpani");
    }
    {
        physix_plucked::PluckedSynth g, b;
        g.prepare(sr); g.setParameters(fromPluckedPreset(physix_plucked::kPluckedPresets[0]));
        b.prepare(sr); b.setParameters(fromPluckedPreset(physix_plucked::kPluckedPresets[4]));
        renderTrack(g, gtr, 2.0f, "guitar");
        renderTrack(b, slap, 3.0f, "slap bass");
    }

    // ---------------- Master: soft-knee limiter and normalisation
    std::vector<float> a(total);
    for (size_t i = 0; i < total; ++i) a[i] = std::max(std::abs(mixL[i]), std::abs(mixR[i]));
    std::vector<float> srt(a);
    const size_t q = static_cast<size_t>(srt.size() * 0.9995);
    std::nth_element(srt.begin(), srt.begin() + static_cast<long>(q), srt.end());
    const float g = 0.80f / std::max(1.0e-6f, srt[q]);
    float mpk = 1.0e-6f;
    for (size_t i = 0; i < total; ++i)
    {
        mixL[i] = std::tanh(mixL[i] * g);
        mixR[i] = std::tanh(mixR[i] * g);
        mpk = std::max({ mpk, std::abs(mixL[i]), std::abs(mixR[i]) });
    }
    for (size_t i = 0; i < total; ++i)
    {
        float env = 1.0f;
        const double t = static_cast<double>(i) / sr;
        if (t > totalSec - 1.5) env = static_cast<float>((totalSec - t) / 1.5);
        mixL[i] *= 0.92f / mpk * env; mixR[i] *= 0.92f / mpk * env;
    }

    // ---------------- Featured sections for the video
    struct Feature { const char* plugin; const char* preset; const char* physics; const char* hex; const char* bg; double b0, b1; };
    const Feature feats[] = {
        { "PHYSIX PIANO", "Concert Grand (Hybrid)", "Hunt-Crossley Newton-Raphson Hammer + 3-String Waveguide + Modal/FDN Spruce Board", cPiano, "#0d1117", kPiano, kStrings },
        { "PHYSIX STRINGS", "Pizzicato Section + Adagio Strings", "Staggered Plucked Waveguides over Elasto-Plastic Bowed Swell + Hall FDN", cStr, "#0f0c12", kStrings, kBrass },
        { "PHYSIX BRASS", "Symphonic Brass Ensemble", "Webster's Horn Kelly-Lochbaum Flared Bell + Lip-Reed Bernoulli Flow + Cuivre", cBrass, "#0e1118", kBrass, kHorns },
        { "PHYSIX BRASS", "Heroic French Horns", "Conical-Flared Horn Bore + 3-Player Horn Section + Concert Hall", cBrass, "#0e1118", kHorns, kClar },
        { "PHYSIX BRASS", "Warm Orchestral Clarinet", "Single-Reed Bernoulli Nonlinearity + Cylindrical Odd-Harmonic Bore", cBrass, "#0e1118", kClar, kMarimba },
        { "PHYSIX PERCUSSION", "Concert Rosewood Marimba", "Euler-Bernoulli Arch-Cut Free-Free Bars + Helmholtz Resonator Tubes", cPerc, "#0c1214", kMarimba, kGong },
        { "PHYSIX PERCUSSION", "Sympathetic Tam-Tam Gong", "2D Foppl-von Karman Nonlinear Plate: Cubic Pitch Glide & u^3 Shimmer Cascade", cPerc, "#0c1214", kGong, kTimpani },
        { "PHYSIX PERCUSSION", "Orchestral Timpani", "Circular Drumhead Bessel Zeros J_m(a_mn)=0 + Copper Kettle Air Loading", cPerc, "#0c1214", kTimpani, kGuitar },
        { "PHYSIX PLUCKED", "Dreadnought Steel Guitar", "Dual-Polarization Waveguide + Guitar A0/T(1,1) Spruce Body + Sympathetic Coupling", cPl, "#120f0d", kGuitar, kFinale },
        { "PHYSIX PLUCKED", "Funk Slap Bass + Full Orchestra", "Kirchhoff-Carrier Tension Pitch-Glide + Unilateral Fretboard Collision + Tutti", cPl, "#120f0d", kFinale, kEnd },
    };
    const Track* all[] = { &pno, &pad, &pizz, &ens, &ensAcc, &horn, &hornAcc, &clar, &mar, &gong, &timp, &gtr, &slap };

    const std::string wavPath  = "/Users/mg/dev/physix/demo/physix_demo_audio.wav";
    const std::string jsonPath = "/Users/mg/dev/physix/demo/physix_demo_meta.json";
    writeWav16Stereo(wavPath, mixL, mixR, static_cast<int>(sr));

    std::ofstream jf(jsonPath);
    jf << std::fixed << std::setprecision(4);
    jf << "{\n  \"sampleRate\": " << static_cast<int>(sr)
       << ",\n  \"durationSec\": " << totalSec
       << ",\n  \"piece\": \"Johann Pachelbel \\u2014 Canon in D\""
       << ",\n  \"bpm\": " << kBpm
       << ",\n  \"clips\": [\n";
    const size_t nf = sizeof(feats) / sizeof(feats[0]);
    for (size_t i = 0; i < nf; ++i)
    {
        const auto& c = feats[i];
        jf << "    {\n"
           << "      \"plugin\": \"" << c.plugin << "\",\n"
           << "      \"preset\": \"" << jsonEscape(c.preset) << "\",\n"
           << "      \"physics\": \"" << jsonEscape(c.physics) << "\",\n"
           << "      \"accentHex\": \"" << c.hex << "\",\n"
           << "      \"bgHex\": \"" << c.bg << "\",\n"
           << "      \"startSec\": " << c.b0 * kBeat << ",\n"
           << "      \"endSec\": " << c.b1 * kBeat << ",\n"
           << "      \"notes\": [";
        bool first = true;
        for (const auto* tr : all)
            for (const auto& n : tr->notes)
            {
                if (n.tOn < c.b0 - 1e-9 || n.tOn >= c.b1 - 1e-9) continue;
                jf << (first ? "" : ",") << "{\"midi\":" << n.midi << ",\"vel\":" << n.vel
                   << ",\"tOn\":" << n.tOn * kBeat << ",\"tOff\":" << n.tOff * kBeat
                   << ",\"hex\":\"" << tr->hex << "\"}";
                first = false;
            }
        jf << "]\n    }" << (i + 1 < nf ? "," : "") << "\n";
    }
    jf << "  ]\n}\n";

    std::cout << "Rendered orchestral arrangement (" << totalSec << " sec) -> " << wavPath << "\n";
    return 0;
}
