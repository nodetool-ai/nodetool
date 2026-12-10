// Lock-free hand-off tests: dxxx patch triple buffer and grainy SampleBank hazard pointer.
// The hammondx CC flush lives in tst_lockfree_hammond.cpp: its headers redefine dxxx types. Usage: tst_lockfree <dxxx_burst|dxxx_stress|grainy_bounded|
// grainy_hazard|grainy_stress>
#include <JuceHeader.h>
#include "dxxx/Source/PluginProcessor.h"
#include "grainy/Source/DSP/GranularEngine.h"
#include "grainy/Source/DSP/SampleBank.h"

#include <atomic>
#include <cstdlib>
#include <iostream>
#include <memory>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

namespace {
void require(bool ok, const std::string& what) {
    if (!ok) throw std::runtime_error(what);
}

// ---- dxxx -------------------------------------------------------------------------------
// Every field below encodes the same edit number k, so a torn patch shows as a mismatch.
void stampPatch(dxxx::DXXXPatch& p, int k) {
    const int m = k % 100;
    p.name = "edit#" + std::to_string(k);
    p.lfoSpeed = m;
    p.lfoDelay = m;
    p.lfoPmd = m;
    p.lfoAmd = m;
    for (auto& op : p.ops) op.outputLevel = m;
}

// Returns the edit number, 0 for the initial preset, or -1 if the patch is torn.
int readStamp(const dxxx::DXXXPatch& p) {
    const std::string name = p.name.str();
    if (name.rfind("edit#", 0) != 0) return 0;  // factory preset: no edit published yet
    const int k = static_cast<int>(std::strtol(name.c_str() + 5, nullptr, 10));
    const int m = k % 100;
    if (p.lfoSpeed != m || p.lfoDelay != m || p.lfoPmd != m || p.lfoAmd != m) return -1;
    for (const auto& op : p.ops) if (op.outputLevel != m) return -1;
    return k;
}

void renderBlock(DXXXAudioProcessor& proc, juce::AudioBuffer<float>& buf) {
    juce::MidiBuffer midi;
    proc.processBlock(buf, midi);
}

void dxxxBurst() {
    DXXXAudioProcessor proc;
    proc.prepareToPlay(48000.0, 256);
    juce::AudioBuffer<float> buf(2, 256);
    renderBlock(proc, buf);
    constexpr int kEdits = 40;  // far more than the old 8-slot queue could hold
    for (int k = 1; k <= kEdits; ++k)
        proc.applyPatchEdit([k](dxxx::DXXXPatch& p) { stampPatch(p, k); });
    renderBlock(proc, buf);  // exactly one block after all edits
    const int got = readStamp(proc.getEngine().getPatch());
    require(got == kEdits, "engine patch is edit " + std::to_string(got) + ", expected " +
                               std::to_string(kEdits));
}

void dxxxStress() {
    DXXXAudioProcessor proc;
    proc.prepareToPlay(48000.0, 64);
    constexpr int kEdits = 20000;
    std::atomic<bool> done{false};
    std::thread publisher([&] {
        for (int k = 1; k <= kEdits; ++k)
            proc.applyPatchEdit([k](dxxx::DXXXPatch& p) { stampPatch(p, k); });
        done.store(true, std::memory_order_release);
    });
    juce::AudioBuffer<float> buf(2, 64);
    int last = 0;
    int torn = 0, backwards = 0;
    auto check = [&] {
        renderBlock(proc, buf);
        const int k = readStamp(proc.getEngine().getPatch());
        if (k < 0) { ++torn; return; }
        if (k < last) ++backwards;
        if (k > last) last = k;
    };
    while (!done.load(std::memory_order_acquire)) check();
    publisher.join();
    check();
    require(torn == 0, std::to_string(torn) + " torn patches");
    require(backwards == 0, "patch went backwards " + std::to_string(backwards) + " times");
    require(last == kEdits, "final patch is " + std::to_string(last) + ", expected " +
                                std::to_string(kEdits));
}

// ---- grainy -----------------------------------------------------------------------------
using strata::dsp::SampleBank;
using strata::dsp::SampleData;

// Name encodes the length, so a reader can check the buffer it dereferences is intact.
juce::File writeWav(const juce::File& dir, int numSamples, int tag) {
    auto file = dir.getChildFile("s" + juce::String(numSamples) + "_" + juce::String(tag) + ".wav");
    juce::WavAudioFormat wav;
    std::unique_ptr<juce::OutputStream> out(file.createOutputStream());
    require(out != nullptr, "cannot create wav");
    std::unique_ptr<juce::AudioFormatWriter> w = wav.createWriterFor(
        out, juce::AudioFormatWriterOptions().withSampleRate(44100.0)
                 .withNumChannels(1).withBitsPerSample(16));
    require(w != nullptr, "cannot create wav writer");
    juce::AudioBuffer<float> b(1, numSamples);
    for (int i = 0; i < numSamples; ++i) b.setSample(0, i, 0.5f * std::sin(0.05f * float(i)));
    w->writeFromAudioSampleBuffer(b, 0, numSamples);
    w.reset();
    return file;
}

struct Wavs {
    juce::File dir = juce::File::getSpecialLocation(juce::File::tempDirectory)
                         .getChildFile("nt_lockfree_" + juce::String(juce::Time::currentTimeMillis()));
    std::vector<juce::File> files;
    explicit Wavs(int n) {
        dir.createDirectory();
        for (int i = 0; i < n; ++i) files.push_back(writeWav(dir, 1000 + 37 * i, i));
    }
    Wavs(const Wavs&) = delete;
    Wavs& operator=(const Wavs&) = delete;
    Wavs(Wavs&&) = delete;
    Wavs& operator=(Wavs&&) = delete;
    ~Wavs() { dir.deleteRecursively(); }
};

void load(SampleBank& bank, const juce::File& f) {
    juce::String err;
    require(bank.loadUserSample(f, err), "load failed: " + err.toStdString());
}

int liveCount(const std::vector<std::weak_ptr<const SampleData>>& all) {
    int n = 0;
    for (const auto& w : all) if (!w.expired()) ++n;
    return n;
}

void grainyBounded() {
    Wavs wavs(8);
    SampleBank bank;
    std::vector<std::weak_ptr<const SampleData>> all;
    constexpr int kLoads = 200;
    for (int i = 0; i < kLoads; ++i) {
        load(bank, wavs.files[size_t(i) % wavs.files.size()]);
        all.push_back(bank.getSample(SampleBank::kUserSourceIndex));
        (void)bank.getSampleRaw(SampleBank::kUserSourceIndex);  // audio side publishes its hazard
    }
    // The current sample plus at most one retired sample the audio thread may still read.
    const int live = liveCount(all);
    require(live <= 2, std::to_string(live) + " of " + std::to_string(kLoads) +
                           " loaded samples still alive, expected <= 2");
}

void grainyHazard() {
    Wavs wavs(4);
    SampleBank bank;
    load(bank, wavs.files[0]);
    const std::weak_ptr<const SampleData> first = bank.getSample(SampleBank::kUserSourceIndex);
    const SampleData* held = bank.getSampleRaw(SampleBank::kUserSourceIndex);  // hazard = first
    require(held == first.lock().get(), "raw accessor returned a different sample");
    for (int i = 1; i < 6; ++i) load(bank, wavs.files[size_t(i) % wavs.files.size()]);
    require(!first.expired(), "sample freed while the audio thread still held it");
    require(held->buffer.getNumSamples() == 1000, "held sample content changed");
    // Once the audio thread moves on, the old sample is released by the next load.
    (void)bank.getSampleRaw(SampleBank::kUserSourceIndex);
    load(bank, wavs.files[0]);
    require(first.expired(), "retired sample leaked after the audio thread moved on");
}

void grainyStress() {
    Wavs wavs(12);
    SampleBank bank;
    load(bank, wavs.files[0]);
    std::atomic<bool> stop{false};
    std::atomic<long> reads{0};
    std::atomic<int> bad{0};
    std::thread audio([&] {
        while (!stop.load(std::memory_order_acquire)) {
            const SampleData* s = bank.getSampleRaw(SampleBank::kUserSourceIndex);
            if (s == nullptr) { ++bad; continue; }
            const int n = s->buffer.getNumSamples();
            // "s<length>_<tag>" is the name, so the length must match the buffer.
            const int want = static_cast<int>(std::strtol(s->name.toRawUTF8() + 1, nullptr, 10));
            if (n != want || s->buffer.getNumChannels() != 2) ++bad;
            const float* l = s->buffer.getReadPointer(0);
            const float* r = s->buffer.getReadPointer(1);
            float acc = 0.0f;
            for (int i = 0; i < n; ++i) acc += l[i] - r[i];
            if (acc != 0.0f) ++bad;  // mono source: channels are identical
            reads.fetch_add(1, std::memory_order_relaxed);
        }
    });
    std::vector<std::weak_ptr<const SampleData>> all;
    constexpr int kLoads = 400;
    for (int i = 0; i < kLoads; ++i) {
        load(bank, wavs.files[size_t(i) % wavs.files.size()]);
        all.push_back(bank.getSample(SampleBank::kUserSourceIndex));
    }
    stop.store(true, std::memory_order_release);
    audio.join();
    require(bad.load() == 0, std::to_string(bad.load()) + " corrupt reads");
    require(reads.load() > 0, "audio thread never ran");
    const int live = liveCount(all);
    require(live <= 2, std::to_string(live) + " samples still alive after " +
                           std::to_string(kLoads) + " loads");
}

void grainyVisualStress() {
    SampleBank bank;
    strata::dsp::GranularEngine engine;
    engine.prepare(48000.0, 64);
    engine.setSample(bank.getSample(0));
    engine.noteOn(60, 0.9f);
    engine.noteOn(64, 0.8f);

    strata::dsp::GranularParams params;
    params.density = 32.0f;
    params.grainSizeMs = 120.0f;

    std::atomic<bool> done{false};
    std::atomic<long> uiReads{0};
    std::atomic<int> bad{0};

    std::thread audio([&] {
        juce::AudioBuffer<float> out(2, 16);
        for (int b = 0; b < 4000; ++b) {
            out.clear();
            engine.process(out, params, 0, 16);
        }
        done.store(true, std::memory_order_release);
    });

    std::array<strata::dsp::GrainVisualPoint, strata::dsp::GranularEngine::kVisualGrainSlots> snap{};
    while (!done.load(std::memory_order_acquire)) {
        engine.copyVisualGrains(snap);
        for (const auto& pt : snap) {
            if (!pt.active) continue;
            if (!std::isfinite(pt.position) || pt.position < 0.0f || pt.position > 1.0f
                || !std::isfinite(pt.pitchNorm) || pt.pitchNorm < 0.0f || pt.pitchNorm > 1.0f
                || !std::isfinite(pt.amplitude) || !std::isfinite(pt.pan)) {
                ++bad;
            }
        }
        uiReads.fetch_add(1, std::memory_order_relaxed);
    }
    audio.join();
    require(bad.load() == 0, std::to_string(bad.load()) + " invalid visual grain points");
    require(uiReads.load() > 0, "UI reader never ran");

    // Also verify SampleBank::loadUserSample rejects a 0-channel WAV cleanly without OOB read.
    auto tmpDir = juce::File::getSpecialLocation(juce::File::tempDirectory)
                      .getChildFile("nt_grainy_zeroch_" + juce::Uuid().toString());
    tmpDir.createDirectory();
    auto badWav = tmpDir.getChildFile("zero_channels.wav");
    {
        // Minimal 44-byte RIFF/WAVE header claiming numChannels = 0, sampleRate = 48000, 16-bit PCM.
        uint8_t hdr[44] = {
            'R','I','F','F', 36,0,0,0, 'W','A','V','E',
            'f','m','t',' ', 16,0,0,0, 1,0, 0,0,          // PCM, numChannels = 0
            0x80,0xBB,0,0, 0,0,0,0, 0,0, 16,0,            // 48000 Hz, 16-bit
            'd','a','t','a', 0,0,0,0
        };
        badWav.replaceWithData(hdr, sizeof(hdr));
    }
    juce::String err;
    const bool loaded = bank.loadUserSample(badWav, err);
    tmpDir.deleteRecursively();
    require(!loaded, "0-channel WAV should have been rejected");
}
}  // namespace

int main(int argc, char** argv) {
    try {
        require(argc == 2, "usage: tst_lockfree <case>");
        const std::string_view c(argv[1]);
        if (c == "dxxx_burst") dxxxBurst();
        else if (c == "dxxx_stress") dxxxStress();
        else if (c == "grainy_bounded") grainyBounded();
        else if (c == "grainy_hazard") grainyHazard();
        else if (c == "grainy_stress") grainyStress();
        else if (c == "grainy_visual_stress") grainyVisualStress();
        else throw std::runtime_error("unknown case");
        std::cout << c << " PASS\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << argv[1] << " FAIL: " << e.what() << "\n";
        return 1;
    }
}
