#include "DSP/VintageEffects.h"

#include <cmath>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

namespace {

struct MidiEvent {
    int samplePos;
    enum class Type { NoteOn, NoteOff, Sustain } type;
    int noteOrCc;
    float value;
};

bool writeWavStereo16(const std::string& path, const std::vector<float>& L, const std::vector<float>& R, int sampleRate) {
    std::ofstream out(path, std::ios::binary);
    if (!out) return false;

    const uint32_t numSamples = static_cast<uint32_t>(L.size());
    const uint16_t numChannels = 2;
    const uint16_t bitsPerSample = 16;
    const uint32_t byteRate = static_cast<uint32_t>(sampleRate) * numChannels * (bitsPerSample / 8);
    const uint16_t blockAlign = numChannels * (bitsPerSample / 8);
    const uint32_t dataSize = numSamples * blockAlign;
    const uint32_t chunkSize = 36 + dataSize;

    auto writeU32 = [&](uint32_t v) { out.write(reinterpret_cast<const char*>(&v), 4); };
    auto writeU16 = [&](uint16_t v) { out.write(reinterpret_cast<const char*>(&v), 2); };

    out.write("RIFF", 4);
    writeU32(chunkSize);
    out.write("WAVE", 4);
    out.write("fmt ", 4);
    writeU32(16);
    writeU16(1); // PCM
    writeU16(numChannels);
    writeU32(static_cast<uint32_t>(sampleRate));
    writeU32(byteRate);
    writeU16(blockAlign);
    writeU16(bitsPerSample);
    out.write("data", 4);
    writeU32(dataSize);

    for (uint32_t i = 0; i < numSamples; ++i) {
        auto toI16 = [](float x) -> int16_t {
            if (!std::isfinite(x)) return 0;
            float c = std::max(-1.0f, std::min(1.0f, x));
            return static_cast<int16_t>(std::lrint(c * 32767.0f));
        };
        int16_t sL = toI16(L[i]);
        int16_t sR = toI16(R[i]);
        out.write(reinterpret_cast<const char*>(&sL), 2);
        out.write(reinterpret_cast<const char*>(&sR), 2);
    }
    return true;
}

void renderSequence(const std::string& filename,
                    const rhodex::RhodesParams& params,
                    const std::vector<MidiEvent>& events,
                    double durationSec,
                    int sampleRate = 48000) {
    rhodex::dsp::RhodexEngine engine;
    engine.prepare(static_cast<double>(sampleRate));

    const int totalSamples = static_cast<int>(std::round(durationSec * sampleRate));
    std::vector<float> bufL(static_cast<size_t>(totalSamples), 0.0f);
    std::vector<float> bufR(static_cast<size_t>(totalSamples), 0.0f);

    size_t evIdx = 0;
    constexpr int kBlockSize = 64;

    for (int pos = 0; pos < totalSamples; pos += kBlockSize) {
        engine.beginBlock(params);
        int end = std::min(totalSamples, pos + kBlockSize);
        for (int i = pos; i < end; ++i) {
            while (evIdx < events.size() && events[evIdx].samplePos <= i) {
                const auto& ev = events[evIdx++];
                if (ev.type == MidiEvent::Type::NoteOn) {
                    engine.noteOn(ev.noteOrCc, ev.value, params);
                } else if (ev.type == MidiEvent::Type::NoteOff) {
                    engine.noteOff(ev.noteOrCc, params);
                } else if (ev.type == MidiEvent::Type::Sustain) {
                    engine.setSustainPedal(ev.value >= 0.5f, params);
                }
            }
            engine.processSample(params, bufL[static_cast<size_t>(i)], bufR[static_cast<size_t>(i)]);
        }
    }

    writeWavStereo16(filename, bufL, bufR, sampleRate);
}

int secToSamp(double sec, int sr) {
    return static_cast<int>(std::round(sec * sr));
}

} // namespace

int main(int argc, char** argv) {
    const std::string outDir = (argc > 1) ? argv[1] : "renders";
    std::filesystem::create_directories(outDir);
    const int sr = 48000;
    const auto& presets = rhodex::getFactoryPresets();

    // 1. Diagnostic Velocity Sweep on C4 (Raw Harp Direct DI - clean physics check!)
    {
        rhodex::RhodesParams p = presets[9].params; // Raw Harp Direct DI
        std::vector<MidiEvent> evs;
        const float vels[3] = { 0.28f, 0.62f, 0.98f };
        for (int i = 0; i < 3; ++i) {
            double t0 = 0.05 + i * 2.5;
            evs.push_back({ secToSamp(t0, sr), MidiEvent::Type::NoteOn, 60, vels[i] });
            evs.push_back({ secToSamp(t0 + 2.0, sr), MidiEvent::Type::NoteOff, 60, 0.0f });
        }
        renderSequence(outDir + "/diag_c4_vel_raw.wav", p, evs, 7.8, sr);
    }

    // 2. Diagnostic Register Sweep (E1, E2, C3, C4, C5, C6, C7) on Classic '75 Suitcase (FX off for clean register check)
    {
        rhodex::RhodesParams p = presets[0].params;
        p.tremoloOn = false;
        p.reverbOn = false;
        const int notes[7] = { 28, 40, 48, 60, 72, 84, 96 };
        std::vector<MidiEvent> evs;
        for (int i = 0; i < 7; ++i) {
            double t0 = 0.05 + i * 1.4;
            evs.push_back({ secToSamp(t0, sr), MidiEvent::Type::NoteOn, notes[i], 0.85f });
            evs.push_back({ secToSamp(t0 + 1.1, sr), MidiEvent::Type::NoteOff, notes[i], 0.0f });
        }
        renderSequence(outDir + "/diag_register_sweep.wav", p, evs, 10.2, sr);
    }

    // 3. Musical Neo-Soul / Jazz Chord Progression (Dm9 -> G13 -> Cmaj9 -> A7#9#5) on Classic '75 Suitcase
    {
        auto addChord = [&](std::vector<MidiEvent>& evs, double t0, double dur,
                            const std::vector<int>& notes, float baseVel) {
            for (size_t k = 0; k < notes.size(); ++k) {
                // Humanized micro-arpeggiation (8ms stagger) & gentle velocity variation
                double dt = static_cast<double>(k) * 0.008;
                float vel = std::min(1.0f, baseVel + (k == notes.size() - 1 ? 0.08f : 0.0f));
                evs.push_back({ secToSamp(t0 + dt, sr), MidiEvent::Type::NoteOn, notes[k], vel });
                evs.push_back({ secToSamp(t0 + dur, sr), MidiEvent::Type::NoteOff, notes[k], 0.0f });
            }
        };

        std::vector<MidiEvent> evs;
        evs.push_back({ secToSamp(0.02, sr), MidiEvent::Type::Sustain, 64, 1.0f });
        // Dm9: D2, F3, A3, C4, E4
        addChord(evs, 0.05, 1.85, { 38, 53, 57, 60, 64 }, 0.62f);
        evs.push_back({ secToSamp(1.92, sr), MidiEvent::Type::Sustain, 64, 0.0f });
        evs.push_back({ secToSamp(1.98, sr), MidiEvent::Type::Sustain, 64, 1.0f });
        // G13: G2, F3, A3, B3, E4
        addChord(evs, 2.00, 1.85, { 43, 53, 57, 59, 64 }, 0.72f);
        evs.push_back({ secToSamp(3.92, sr), MidiEvent::Type::Sustain, 64, 0.0f });
        evs.push_back({ secToSamp(3.98, sr), MidiEvent::Type::Sustain, 64, 1.0f });
        // Cmaj9: C2, E3, G3, B3, D4
        addChord(evs, 4.00, 1.85, { 36, 52, 55, 59, 62 }, 0.58f);
        evs.push_back({ secToSamp(5.92, sr), MidiEvent::Type::Sustain, 64, 0.0f });
        evs.push_back({ secToSamp(5.98, sr), MidiEvent::Type::Sustain, 64, 1.0f });
        // A7#9 (bark accent!): A1, G3, C#4, F4, C5
        addChord(evs, 6.00, 2.20, { 33, 55, 61, 65, 72 }, 0.94f);
        evs.push_back({ secToSamp(8.40, sr), MidiEvent::Type::Sustain, 64, 0.0f });

        // Sort events by samplePos
        std::sort(evs.begin(), evs.end(), [](const MidiEvent& a, const MidiEvent& b) {
            return a.samplePos < b.samplePos;
        });

        renderSequence(outDir + "/demo_suitcase75_chords.wav", presets[0].params, evs, 9.6, sr);
        renderSequence(outDir + "/demo_neosoul_butter.wav", presets[2].params, evs, 9.6, sr);
        renderSequence(outDir + "/demo_dyno81_chords.wav", presets[3].params, evs, 9.6, sr);
        renderSequence(outDir + "/demo_fusion_phaser.wav", presets[4].params, evs, 9.6, sr);
    }

    // 4. Funk Bark Staccato Riff on Mk I '73 Funk Bark
    {
        std::vector<MidiEvent> evs;
        struct NoteSpec { double t; double dur; int n; float v; };
        const std::vector<NoteSpec> riff = {
            { 0.05, 0.16, 40, 0.96f }, { 0.05, 0.16, 55, 0.92f }, { 0.05, 0.16, 62, 0.95f },
            { 0.30, 0.12, 43, 0.72f }, { 0.48, 0.22, 45, 0.95f }, { 0.48, 0.22, 57, 0.92f }, { 0.48, 0.22, 64, 0.96f },
            { 0.85, 0.14, 47, 0.80f }, { 1.05, 0.45, 52, 0.98f }, { 1.05, 0.45, 59, 0.94f }, { 1.05, 0.45, 66, 0.98f }, { 1.05, 0.45, 69, 0.96f },
            { 1.70, 0.15, 50, 0.88f }, { 1.92, 0.80, 40, 0.95f }, { 1.92, 0.80, 52, 0.90f }, { 1.92, 0.80, 58, 0.96f }, { 1.92, 0.80, 62, 0.94f }
        };
        for (const auto& r : riff) {
            evs.push_back({ secToSamp(r.t, sr), MidiEvent::Type::NoteOn, r.n, r.v });
            evs.push_back({ secToSamp(r.t + r.dur, sr), MidiEvent::Type::NoteOff, r.n, 0.0f });
        }
        std::sort(evs.begin(), evs.end(), [](const MidiEvent& a, const MidiEvent& b) {
            return a.samplePos < b.samplePos;
        });
        renderSequence(outDir + "/demo_mki_funk_bark.wav", presets[1].params, evs, 3.5, sr);
    }

    std::cout << "Rendered all diagnostic and demo WAVs to: " << outDir << "\n";
    return 0;
}
