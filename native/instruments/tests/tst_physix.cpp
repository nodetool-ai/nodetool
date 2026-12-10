#include <juce_audio_utils/juce_audio_utils.h>
#include <algorithm>
#include <cmath>
#include <iostream>
#include <memory>
#include <set>
#include <stdexcept>
#include <string>
#include <vector>

#include "../Factories.h"
#include "../physix/percussion/src/dsp/NonlinearModalBody.h"
#include "../physix/plucked/src/dsp/PluckedString.h"
#include "../physix/src/dsp/MidiFilePlayer.h"

namespace {
constexpr int kBlock = 512, kRate = 48000;

void require(bool condition, const char* message)
{
    if (!condition) { throw std::runtime_error(message); }
}

// Renders blocks, sends `first` in block 0, and returns the peak from skipFrames on.
float render(juce::AudioProcessor& processor, int frames, const juce::MidiBuffer& first, int skipFrames,
             double* energy = nullptr)
{
    juce::AudioBuffer<float> buffer(2, kBlock);
    float peak = 0.0f;
    for (int offset = 0; offset < frames; offset += kBlock) {
        buffer.clear();
        juce::MidiBuffer midi;
        if (offset == 0) { midi = first; }
        processor.processBlock(buffer, midi);
        for (int channel = 0; channel < 2; ++channel) {
            for (int i = 0; i < kBlock; ++i) {
                const float value = buffer.getSample(channel, i);
                require(std::isfinite(value), "non-finite audio");
                if (energy != nullptr) { *energy += static_cast<double>(value) * value; }
                if (offset + i >= skipFrames) { peak = std::max(peak, std::abs(value)); }
            }
        }
    }
    return peak;
}

juce::AudioProcessor* create(const std::string& name)
{
    if (name == "strings") { return nt_create_physix_strings(); }
    if (name == "brass") { return nt_create_physix_brass(); }
    if (name == "percussion") { return nt_create_physix_percussion(); }
    if (name == "plucked") { return nt_create_physix_plucked(); }
    return nullptr;
}

void checkEngine(const std::string& name, int note)
{
    std::unique_ptr<juce::AudioProcessor> processor(create(name));
    require(processor != nullptr, "unknown engine");
    processor->setPlayConfigDetails(0, 2, kRate, kBlock);
    processor->prepareToPlay(kRate, kBlock);

    juce::MidiBuffer on;
    on.addEvent(juce::MidiMessage::noteOn(1, note, 0.8f), 0);
    double energy = 0.0;
    render(*processor, kRate, on, 0, &energy);
    require(energy > 1.0e-10, "silent audio");
    std::cout << "audio PASS\n";

    // CC123 releases notes but lets the tail ring.
    processor->reset();
    processor->releaseResources();
    processor->prepareToPlay(kRate, kBlock);
    render(*processor, kRate / 4, on, 0);
    juce::MidiBuffer notesOff;
    for (int channel = 1; channel <= 16; ++channel) { notesOff.addEvent(juce::MidiMessage::allNotesOff(channel), 0); }
    const float tail = render(*processor, kBlock * 2, notesOff, 0);
    std::cout << "tail peak after All Notes Off = " << tail << '\n';
    require(tail > 1.0e-4f, "tail cut by All Notes Off");

    // CC120 silences everything from 50 ms on.
    processor->releaseResources();
    processor->prepareToPlay(kRate, kBlock);
    render(*processor, kRate / 2, on, 0);
    juce::MidiBuffer panic;
    for (int channel = 1; channel <= 16; ++channel) { panic.addEvent(juce::MidiMessage::allSoundOff(channel), 0); }
    const float peak = render(*processor, kRate / 20 + kRate / 2, panic, kRate / 20);
    const float limit = std::pow(10.0f, -60.0f / 20.0f);
    std::cout << "silence peak after All Sound Off = " << peak << " (limit " << limit << ")\n";
    require(peak < limit, "output not silent after All Sound Off");

    // Zero-length block note-off must release held notes (never dropped on numSamples == 0).
    processor->releaseResources();
    processor->prepareToPlay(kRate, kBlock);
    render(*processor, kRate / 4, on, 0);
    {
        juce::MidiBuffer off;
        off.addEvent(juce::MidiMessage::noteOff(1, note), 0);
        juce::AudioBuffer<float> empty(2, 0);
        processor->processBlock(empty, off);
    }
    const float zeroTailPeak = render(*processor, kRate * 4, {}, kRate * 7 / 2);
    std::cout << "zeroblock note-off tail peak = " << zeroTailPeak << '\n';
    require(zeroTailPeak < 0.01f, "output did not decay after 0-sample note-off");

    // End-of-block note-off (samplePosition >= numSamples) must be drained after sample loop.
    processor->releaseResources();
    processor->prepareToPlay(kRate, kBlock);
    render(*processor, kRate / 4, on, 0);
    {
        juce::MidiBuffer endOff;
        endOff.addEvent(juce::MidiMessage::noteOff(1, note), kBlock);
        juce::AudioBuffer<float> blockBuf(2, kBlock);
        blockBuf.clear();
        processor->processBlock(blockBuf, endOff);
    }
    const float endTailPeak = render(*processor, kRate * 4, {}, kRate * 7 / 2);
    std::cout << "end-of-block note-off tail peak = " << endTailPeak << '\n';
    require(endTailPeak < 0.01f, "output did not decay after end-of-block note-off");

    // State round trip with non-default values.
    const auto& parameters = processor->getParameters();
    require(parameters.size() > 0, "no parameters");
    for (int i = 0; i < parameters.size(); ++i) {
        const float candidate = (i % 7 + 1) / 8.0f;
        auto* ranged = dynamic_cast<juce::RangedAudioParameter*>(parameters[i]);
        parameters[i]->setValueNotifyingHost(
            ranged != nullptr ? ranged->convertTo0to1(ranged->convertFrom0to1(candidate)) : candidate);
    }
    std::vector<float> expected;
    for (auto* parameter : parameters) { expected.push_back(parameter->getValue()); }
    juce::MemoryBlock state;
    processor->getStateInformation(state);
    require(state.getSize() > 0, "empty state");
    for (auto* parameter : parameters) { parameter->setValueNotifyingHost(0.0f); }
    processor->setStateInformation(state.getData(), static_cast<int>(state.getSize()));
    for (int i = 0; i < parameters.size(); ++i) {
        require(std::abs(parameters[i]->getValue() - expected[static_cast<size_t>(i)]) < 1.0e-5f,
                "parameter state round trip");
    }
    processor->releaseResources();
    std::cout << "state PASS (" << parameters.size() << " parameters)\n";
}

void checkMidiOverflow()
{
    // Short notes on distinct pitches, so JUCE adds no extra note-offs to the sequence.
    constexpr int notes = 600;
    auto sequence = std::make_shared<juce::MidiMessageSequence>();
    for (int i = 0; i < notes; ++i) {
        const double start = 0.001 + i * 0.00001;
        sequence->addEvent(juce::MidiMessage::noteOn(1, i % 128, 0.5f), start);
        sequence->addEvent(juce::MidiMessage::noteOff(1, i % 128), start + 0.0005);
    }
    physix::MidiFilePlayer player;
    player.setLooping(false);
    player.loadCustomSequence(sequence, "dense");
    player.play();

    physix::MidiFilePlayer::BlockEvents events;
    int ons = 0, offs = 0, firstCount = -1, secondCount = -1;
    std::multiset<int> held;
    for (int block = 0; block < 6; ++block) {
        player.processBlock(events, kRate, kRate); // one huge 1 s block
        if (block == 0) { firstCount = events.count; }
        if (block == 1) { secondCount = events.count; }
        for (int i = 0; i < events.count; ++i) {
            const auto& ev = events.events[static_cast<size_t>(i)];
            if (ev.kind == physix::MidiFilePlayer::EventKind::NoteOn) { ++ons; held.insert(ev.noteOrCCVal); }
            if (ev.kind == physix::MidiFilePlayer::EventKind::NoteOff) {
                ++offs;
                const auto it = held.find(ev.noteOrCCVal);
                if (it != held.end()) { held.erase(it); }
            }
        }
    }
    std::cout << "first block " << firstCount << " events, second " << secondCount << ", on " << ons
              << ", off " << offs << ", stuck " << held.size() << '\n';
    require(firstCount == physix::MidiFilePlayer::kMaxBlockEvents, "block did not fill to capacity");
    require(secondCount > 0, "overflow events not played in next block");
    require(ons == notes, "note-on lost");
    require(offs == notes, "note-off lost");
    require(held.empty(), "note stuck");
}

std::vector<double> pluck(physix_plucked::PluckedString& string, const physix_plucked::PluckedParams& params, int frames)
{
    string.noteOn(52, 0.9, params);
    std::vector<double> out(static_cast<size_t>(frames));
    for (auto& sample : out) { sample = string.step(params, 0.0); }
    return out;
}

void checkPluckedNoise()
{
    physix_plucked::PluckedParams params;
    physix_plucked::PluckedString string;
    string.prepare(kRate);
    const auto first = pluck(string, params, 4800);
    const auto second = pluck(string, params, 4800);
    double energy = 0.0, diff = 0.0;
    for (size_t i = 0; i < first.size(); ++i) {
        require(std::isfinite(first[i]) && std::isfinite(second[i]), "non-finite");
        energy += first[i] * first[i];
        diff = std::max(diff, std::abs(first[i] - second[i]));
    }
    std::cout << "pluck energy " << energy << ", max diff between plucks " << diff << '\n';
    require(energy > 1.0e-12, "silent pluck");
    require(diff > 1.0e-9, "consecutive plucks identical");

    string.reset();
    require(pluck(string, params, 4800) == first, "reset did not reproduce first pluck");
    string.prepare(kRate);
    require(pluck(string, params, 4800) == first, "prepare did not reproduce first pluck");
    std::cout << "plucked noise PASS\n";
}

void checkPercRetrigger()
{
    physix_perc::PercParams params;
    params.geometry = physix_perc::PercGeometry::MarimbaBar;
    params.damping = 0.95; // fast decay so auto-deactivation finishes quickly

    physix_perc::NonlinearModalBody body;
    body.prepare(kRate, 42);
    body.trigger(60, 1.0, params);

    bool deactivated = false;
    double outL = 0.0, outR = 0.0;
    for (int n = 0; n < kRate * 5; ++n) {
        body.step(params, outL, outR);
        require(std::isfinite(outL) && std::isfinite(outR), "non-finite modal output");
        if (!body.isActive()) {
            deactivated = true;
            break;
        }
    }
    require(deactivated, "modal body never auto-deactivated");

    // Re-trigger after auto-deactivation: must NOT inject stale lastOutL_/lastOutR_.
    physix_perc::NonlinearModalBody fresh;
    fresh.prepare(kRate, 42);
    fresh.trigger(60, 0.05, params);
    double freshL = 0.0, freshR = 0.0;
    fresh.step(params, freshL, freshR);

    body.trigger(60, 0.05, params);
    body.step(params, outL, outR);
    require(std::isfinite(outL) && std::isfinite(outR), "non-finite retrigger output");
    require(std::abs(outL - freshL) < 1.0e-5 && std::abs(outR - freshR) < 1.0e-5,
            "inactive modal body leaked stale lastOut into fresh trigger");
    std::cout << "perc retrigger PASS\n";
}
} // namespace

int main(int argc, char** argv)
{
    juce::ScopedJuceInitialiser_GUI gui;
    try {
        const std::string mode = argc > 1 ? argv[1] : "";
        if (mode == "midi") { checkMidiOverflow(); }
        else if (mode == "pluck") { checkPluckedNoise(); }
        else if (mode == "perc_retrigger") { checkPercRetrigger(); }
        else if (mode == "percussion") { checkEngine(mode, 36); }
        else { checkEngine(mode, 60); }
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL: " << error.what() << '\n';
        return 1;
    }
}
