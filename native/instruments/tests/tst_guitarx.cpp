// GuitarX regression tests: pre-port state migration, lazy re-pluck mute gain, pending slide.
#include <juce_audio_processors/juce_audio_processors.h>
#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <complex>
#include <cstdint>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

#include "../Factories.h"

// Internal DSP state is checked directly. The header is self contained and header only.
#define private public
#include "dsp/GuitarString.h"
#undef private

namespace {

using guitarx::GuitarParameters;
using guitarx::GuitarString;
using guitarx::PlayMode;

struct Failure : std::runtime_error
{
    using std::runtime_error::runtime_error;
};

void require(bool ok, const std::string& message)
{
    if (!ok) { throw Failure(message); }
}

// ---------------------------------------------------------------- state migration

juce::AudioParameterFloat* ampNoise(juce::AudioProcessor& p)
{
    for (auto* parameter : p.getParameters()) {
        if (auto* f = dynamic_cast<juce::AudioParameterFloat*>(parameter)) {
            if (f->paramID == "ampNoise") { return f; }
        }
    }
    return nullptr;
}

std::unique_ptr<juce::AudioProcessor> makeProcessor()
{
    std::unique_ptr<juce::AudioProcessor> p(nt_create_guitarx());
    require(p != nullptr, "no processor");
    return p;
}

juce::MemoryBlock stateWith(juce::AudioProcessor& source, bool schemaVersion, bool ampNoiseParam, float noise)
{
    ampNoise(source)->setValueNotifyingHost(ampNoise(source)->convertTo0to1(noise));
    juce::MemoryBlock block;
    source.getStateInformation(block);
    auto xml = juce::AudioProcessor::getXmlFromBinary(block.getData(), static_cast<int>(block.getSize()));
    require(xml != nullptr, "state is not xml");
    auto tree = juce::ValueTree::fromXml(*xml);
    if (!schemaVersion) { tree.removeProperty("schemaVersion", nullptr); }
    if (!ampNoiseParam) {
        for (int i = tree.getNumChildren() - 1; i >= 0; --i) {
            if (tree.getChild(i).getProperty("id").toString() == "ampNoise") { tree.removeChild(i, nullptr); }
        }
    }
    std::unique_ptr<juce::XmlElement> out(tree.createXml());
    juce::MemoryBlock result;
    juce::AudioProcessor::copyXmlToBinary(*out, result);
    return result;
}

void testStateMigration()
{
    // Fresh instance
    {
        auto p = makeProcessor();
        require(std::abs(ampNoise(*p)->get() - 0.5f) < 1.0e-4f, "fresh ampNoise is not 0.5");
    }
    // Pre-port state: no schemaVersion and no ampNoise entry. Load onto a fresh (0.5) instance.
    {
        auto source = makeProcessor();
        const auto old = stateWith(*source, false, false, 0.5f);
        auto p = makeProcessor();
        require(std::abs(ampNoise(*p)->get() - 0.5f) < 1.0e-4f, "precondition");
        p->setStateInformation(old.getData(), static_cast<int>(old.getSize()));
        require(std::abs(ampNoise(*p)->get()) < 1.0e-4f, "pre-port state must load with ampNoise 0");
    }
    // Pre-port state that still carries an ampNoise value: it is forced to 0 too.
    {
        auto source = makeProcessor();
        const auto old = stateWith(*source, false, true, 0.8f);
        auto p = makeProcessor();
        p->setStateInformation(old.getData(), static_cast<int>(old.getSize()));
        require(std::abs(ampNoise(*p)->get()) < 1.0e-4f, "unversioned state must load with ampNoise 0");
    }
    // Versioned state keeps its own value
    for (const float noise : { 0.8f, 0.0f, 0.25f }) {
        auto source = makeProcessor();
        const auto saved = stateWith(*source, true, true, noise);
        auto p = makeProcessor();
        p->setStateInformation(saved.getData(), static_cast<int>(saved.getSize()));
        require(std::abs(ampNoise(*p)->get() - noise) < 1.0e-3f, "versioned state lost its ampNoise");
    }
    // Round trip through the real writer carries schemaVersion
    {
        auto source = makeProcessor();
        ampNoise(*source)->setValueNotifyingHost(ampNoise(*source)->convertTo0to1(0.7f));
        juce::MemoryBlock block;
        source->getStateInformation(block);
        auto p = makeProcessor();
        p->setStateInformation(block.getData(), static_cast<int>(block.getSize()));
        require(std::abs(ampNoise(*p)->get() - 0.7f) < 1.0e-3f, "round trip lost ampNoise");
    }
}

// ---------------------------------------------------------------- string helpers

struct Out { double a, b, c; };

Out step(GuitarString& s, const GuitarParameters& params)
{
    const auto o = s.process(0.0, 0.0, params, 0.0, 0.0);
    return { o.neck, o.middle, o.bridge };
}

void prepared(GuitarString& s, double sr, int idx = 2, int open = 50)
{
    s.prepare(sr, idx, open);
}

bool finiteAndBounded(const Out& o, double bound)
{
    return std::isfinite(o.a) && std::isfinite(o.b) && std::isfinite(o.c)
        && std::abs(o.a) < bound && std::abs(o.b) < bound && std::abs(o.c) < bound;
}

bool bufferFinite(const guitarx::FracDelayLine<double>& d)
{
    for (const double v : d.buffer) { if (!std::isfinite(v)) { return false; } }
    return true;
}

// Reference mute: the buffers are physically scaled by g[n] / g[n-1] each sample.
// The string under test applies the same fade lazily.
struct RefPair
{
    GuitarString lazy;
    GuitarString ref;
    GuitarParameters params;
    double refGain = 1.0;
    int ringSamples = 0;

    void start(double sr, PlayMode mode)
    {
        prepared(lazy, sr);
        prepared(ref, sr);
        lazy.noteOn(57, 0.9f, mode, 0.0f);
        ref.noteOn(57, 0.9f, mode, 0.0f);
        const int ring = static_cast<int>(sr * 0.08);
        for (int i = 0; i < ring; ++i) {
            const auto a = step(lazy, params);
            const auto b = step(ref, params);
            require(std::abs(a.a - b.a) < 1.0e-12 && std::abs(a.c - b.c) < 1.0e-12, "twins diverged before repluck");
        }
        require(lazy.energyEnv > GuitarString::kMuteEnergyThreshold, "string is not ringing");
        lazy.noteOn(60, 0.9f, mode, 0.0f);
        ref.noteOn(60, 0.9f, mode, 0.0f);
        require(lazy.muting && ref.muting, "repluck did not start a mute");
        refGain = 1.0;
    }

    // Advances both strings one mute sample (not the final one) and returns the max difference.
    double stepFade()
    {
        // Reference: scale buffers by the gain ratio, then run the string with muting off.
        const double u = static_cast<double>(ref.mutePos + 1) / static_cast<double>(ref.muteTotal);
        const double shaped = (u >= 1.0) ? 1.0 : (0.5 - 0.5 * std::cos(guitarx::kPi * u));
        const double g = 1.0 - 0.995 * shaped;
        const double ratio = g / refGain;
        ref.delayV.scale(ratio);
        ref.delayH.scale(ratio);
        refGain = g;
        ++ref.mutePos;
        ref.muting = false;
        const auto b = step(ref, params);
        ref.muting = true;
        const auto a = step(lazy, params);
        return std::max({ std::abs(a.a - b.a), std::abs(a.b - b.b), std::abs(a.c - b.c) });
    }
};

void testMuteEquivalence(double sr)
{
    for (const PlayMode mode : { PlayMode::Pick, PlayMode::Finger }) {
        RefPair pair;
        pair.start(sr, mode);
        const int total = pair.lazy.muteTotal;
        require(total >= 8, "mute too short");
        double worst = 0.0;
        for (int i = 1; i < total; ++i) {
            worst = std::max(worst, pair.stepFade());
        }
        require(pair.lazy.mutePos == total - 1, "lazy fade did not advance in step");
        require(worst < 1.0e-9, "lazy mute differs from per-sample buffer scaling: " + std::to_string(worst));
        // Stored lazy buffer times its gain equals the physically scaled reference buffer
        const double g = pair.lazy.muteGainPrev;
        require(std::abs(g - pair.refGain) < 1.0e-12, "gain differs");
        double worstBuf = 0.0;
        for (size_t i = 0; i < pair.lazy.delayV.buffer.size(); ++i) {
            worstBuf = std::max(worstBuf, std::abs(pair.lazy.delayV.buffer[i] * g - pair.ref.delayV.buffer[i]));
        }
        require(worstBuf < 1.0e-9, "lazy buffer differs from scaled reference buffer");
    }
}

void testMuteBounded(double sr)
{
    GuitarString s;
    GuitarParameters params;
    prepared(s, sr);
    s.noteOn(52, 1.0f, PlayMode::Pick, 0.0f);
    double peak = 0.0;
    int repluckMutes = 0;
    const int gap = static_cast<int>(sr * 0.021);
    for (int n = 0; n < static_cast<int>(sr * 0.6); ++n) {
        if (n > 0 && n % gap == 0) {
            s.noteOn(52 + (n / gap) % 12, 1.0f, (n / gap) % 2 ? PlayMode::Finger : PlayMode::Pick, 0.0f);
            if (s.muting) { ++repluckMutes; }
        }
        const auto o = step(s, params);
        require(finiteAndBounded(o, 10.0), "re-pluck output not finite and bounded");
        peak = std::max({ peak, std::abs(o.a), std::abs(o.b), std::abs(o.c) });
    }
    require(repluckMutes >= 10, "too few re-plucks hit the mute path");
    require(peak > 1.0e-3, "silent");
    require(bufferFinite(s.delayV) && bufferFinite(s.delayH), "delay buffers not finite");
    require(s.muteGainPrev > 0.0 && std::isfinite(s.muteGainInv), "mute gain invalid");
}

void testKillFastDuringFade(double sr)
{
    RefPair pair;
    pair.start(sr, PlayMode::Pick);
    const int half = pair.lazy.muteTotal / 2;
    for (int i = 1; i <= half; ++i) { pair.stepFade(); }
    require(pair.lazy.muting && pair.lazy.muteGainPrev < 0.9, "not in the middle of the fade");
    pair.lazy.killFast();
    pair.ref.killFast();
    require(!pair.lazy.muting, "killFast left muting on");
    require(pair.lazy.muteGainPrev == 1.0 && pair.lazy.muteGainInv == 1.0, "killFast left a deferred gain");
    double worstBuf = 0.0;
    for (size_t i = 0; i < pair.lazy.delayV.buffer.size(); ++i) {
        worstBuf = std::max(worstBuf, std::abs(pair.lazy.delayV.buffer[i] - pair.ref.delayV.buffer[i]));
        worstBuf = std::max(worstBuf, std::abs(pair.lazy.delayH.buffer[i] - pair.ref.delayH.buffer[i]));
    }
    require(worstBuf < 1.0e-9, "killFast buffers differ from the scaled reference (jump)");
    require(bufferFinite(pair.lazy.delayV) && bufferFinite(pair.lazy.delayH), "NaN in buffers after killFast");
    double worst = 0.0;
    for (int i = 0; i < 2000; ++i) {
        const auto a = step(pair.lazy, pair.params);
        const auto b = step(pair.ref, pair.params);
        require(finiteAndBounded(a, 10.0), "output after killFast not finite");
        worst = std::max({ worst, std::abs(a.a - b.a), std::abs(a.b - b.b), std::abs(a.c - b.c) });
    }
    require(worst < 1.0e-9, "output after killFast jumps away from the reference");
}

// A re-pluck at 192 kHz must cost about as much as a plain note. The old code scaled both
// delay buffers every sample of the fade, which is O(buffer) per sample.
void testRepluckCost192k()
{
    constexpr double sr = 192000.0;
    GuitarParameters params;
    GuitarString s;
    prepared(s, sr);
    const auto run = [&](bool repluck) {
        double best = 1.0e9;
        double sink = 0.0;
        for (int rep = 0; rep < 5; ++rep) {
            const auto t0 = std::chrono::steady_clock::now();
            for (int cycle = 0; cycle < 300; ++cycle) {
                s.reset();
                s.noteOn(52, 1.0f, PlayMode::Pick, 0.0f);
                for (int i = 0; i < 3000; ++i) { sink += step(s, params).a; }
                if (repluck) {
                    s.noteOn(55, 1.0f, PlayMode::Pick, 0.0f);
                    require(s.muting, "repluck did not mute");
                }
                for (int i = 0; i < 900; ++i) { sink += step(s, params).a; }
            }
            const auto t1 = std::chrono::steady_clock::now();
            best = std::min(best, std::chrono::duration<double>(t1 - t0).count());
        }
        require(std::isfinite(sink), "non finite");
        return best;
    };
    const double plain = run(false);
    const double repluck = run(true);
    std::cout << "guitarx repluck cost 192k: plain " << plain << " s, repluck " << repluck << " s\n";
    require(repluck < plain * 2.0 + 0.002, "re-pluck at 192k costs far more than a plain note");
}

// ---------------------------------------------------------------- pending slide

double rms(GuitarString& s, const GuitarParameters& params, int samples)
{
    double acc = 0.0;
    for (int i = 0; i < samples; ++i) {
        const auto o = step(s, params);
        require(finiteAndBounded(o, 10.0), "slide output not finite");
        acc += o.c * o.c + o.a * o.a;
    }
    return std::sqrt(acc / samples);
}

void ringUntilRepick(GuitarString& s, const GuitarParameters& params, double sr)
{
    s.noteOn(45, 0.9f, PlayMode::Pick, 0.0f);
    for (int i = 0; i < static_cast<int>(sr * 0.2); ++i) { step(s, params); }
    require(s.ageSamples > s.repickAgeSamples && !s.sliding, "string not ready for pick-and-slide");
}

void testPendingSlideCancelled(double sr, bool kill, double offAtSeconds)
{
    GuitarParameters params;
    GuitarString s, control;
    prepared(s, sr);
    prepared(control, sr);
    ringUntilRepick(s, params, sr);
    ringUntilRepick(control, params, sr);
    s.slideTo(52, 0.9f, PlayMode::Pick, 0.0f, 0.08);
    control.slideTo(52, 0.9f, PlayMode::Pick, 0.0f, 0.08);
    require(s.pendingSlide, "pick-and-slide did not arm");

    const int off = static_cast<int>(sr * offAtSeconds);
    for (int i = 0; i < off; ++i) { step(s, params); step(control, params); }
    require(s.pendingSlide, "pending slide fired before the test released the note");
    if (kill) { s.killFast(); } else { s.noteOff(); }

    // The control keeps the gate: its slide starts and the string rings on.
    for (int i = 0; i < static_cast<int>(sr * 0.06); ++i) { step(s, params); step(control, params); }
    require(!s.isGateOpen(), "pending slide reopened the gate after note off");
    require(!s.sliding && !s.pendingSlide, "pending slide still started after note off");
    require(control.sliding || control.isGateOpen(), "control slide never started");

    for (int i = 0; i < static_cast<int>(sr * 0.3); ++i) { step(s, params); step(control, params); }
    const double released = rms(s, params, static_cast<int>(sr * 0.1));
    const double held = rms(control, params, static_cast<int>(sr * 0.1));
    require(held > 1.0e-4, "control is silent");
    require(released < held * 0.25, "released string still rings near full level: " + std::to_string(released) + " vs " + std::to_string(held));
}

} // namespace

static int runTest(int argc, char** argv)
{
    juce::ScopedJuceInitialiser_GUI juceInit;
    const std::string which = argc > 1 ? argv[1] : "";
    try {
        if (which == "state") {
            testStateMigration();
        } else if (which == "mute_equiv_48k") {
            testMuteEquivalence(48000.0);
        } else if (which == "mute_equiv_192k") {
            testMuteEquivalence(192000.0);
        } else if (which == "mute_bounded_48k") {
            testMuteBounded(48000.0);
        } else if (which == "mute_bounded_192k") {
            testMuteBounded(192000.0);
        } else if (which == "killfast_fade_48k") {
            testKillFastDuringFade(48000.0);
        } else if (which == "killfast_fade_192k") {
            testKillFastDuringFade(192000.0);
        } else if (which == "repluck_cost_192k") {
            testRepluckCost192k();
        } else if (which == "slide_noteoff") {
            testPendingSlideCancelled(48000.0, false, 0.010);
            testPendingSlideCancelled(48000.0, false, 0.0005);
            testPendingSlideCancelled(192000.0, false, 0.010);
        } else if (which == "slide_killfast") {
            testPendingSlideCancelled(48000.0, true, 0.010);
            testPendingSlideCancelled(48000.0, true, 0.0005);
            testPendingSlideCancelled(192000.0, true, 0.010);
        } else {
            std::cerr << "unknown test: " << which << "\n";
            return 2;
        }
    } catch (const Failure& f) {
        std::cerr << "FAIL " << which << ": " << f.what() << "\n";
        return 1;
    } catch (const std::exception& e) {
        std::cerr << "ERROR " << which << ": " << e.what() << "\n";
        return 1;
    }
    std::cout << "ok " << which << "\n";
    return 0;
}

int main(int argc, char** argv)
{
    try {
        return runTest(argc, argv);
    } catch (const std::exception& e) {
        std::cerr << "ERROR: " << e.what() << "\n";
    } catch (...) {
        std::cerr << "ERROR: unknown exception\n";
    }
    return 1;
}
