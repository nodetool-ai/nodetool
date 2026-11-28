#include "../src/dsp/PianoSynth.h"
#include <cmath>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

static void writeWav16(const std::string& path, const std::vector<float>& L, const std::vector<float>& R, int sr)
{
    uint32_t n = static_cast<uint32_t>(L.size());
    uint32_t dataSize = n * 4;
    uint32_t riffSize = 36 + dataSize;
    std::ofstream out(path, std::ios::binary);
    auto w16 = [&](uint16_t v) { out.write(reinterpret_cast<const char*>(&v), 2); };
    auto w32 = [&](uint32_t v) { out.write(reinterpret_cast<const char*>(&v), 4); };
    out.write("RIFF", 4); w32(riffSize); out.write("WAVE", 4);
    out.write("fmt ", 4); w32(16); w16(1); w16(2); w32(static_cast<uint32_t>(sr)); w32(static_cast<uint32_t>(sr * 4)); w16(4); w16(16);
    out.write("data", 4); w32(dataSize);
    for (uint32_t i = 0; i < n; ++i)
    {
        int16_t sL = static_cast<int16_t>(std::clamp(L[i], -1.0f, 1.0f) * 32767.0f);
        int16_t sR = static_cast<int16_t>(std::clamp(R[i], -1.0f, 1.0f) * 32767.0f);
        out.write(reinterpret_cast<const char*>(&sL), 2);
        out.write(reinterpret_cast<const char*>(&sR), 2);
    }
}

int main(int argc, char** argv)
{
    int paradigmInt = (argc > 1) ? std::stoi(argv[1]) : 3; // Hybrid default
    int sr = 48000;
    int numSamples = sr * 3;

    struct NoteInfo { const char* name; int midi; };
    NoteInfo notes[] = { {"A2", 45}, {"C4", 60}, {"A4", 69}, {"C6", 84} };

    for (auto& ni : notes)
    {
        physix::PianoSynth synth;
        synth.prepare(sr);
        physix::PianoParams p;
        p.paradigm = static_cast<physix::SynthesisParadigm>(paradigmInt);
        p.soundboardMix = 0.72;
        synth.setParameters(p);
        synth.noteOn(ni.midi, 0.72);

        std::vector<float> L(static_cast<size_t>(numSamples)), R(static_cast<size_t>(numSamples));
        for (int i = 0; i < numSamples; ++i)
            synth.renderSample(L[static_cast<size_t>(i)], R[static_cast<size_t>(i)]);

        writeWav16(std::string("/Users/mg/dev/physix/reference/physix_") + ni.name + ".wav", L, R, sr);
    }
    return 0;
}
