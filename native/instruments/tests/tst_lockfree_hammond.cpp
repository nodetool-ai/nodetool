// hammondx CC flush test. NT_JUCE_IN_PROCESS disables the processor's 20 Hz timer, so this
// calls flushPendingMidiCcToHost() directly. The timer wiring itself is not covered.
#include <JuceHeader.h>
#include "hammondx/source/PluginProcessor.h"

#include <cmath>
#include <iostream>
#include <stdexcept>
#include <string>

namespace {
void require(bool ok, const std::string& what) {
    if (!ok) throw std::runtime_error(what);
}

void hammondFlush() {
    HammondXProcessor proc;  // no editor is ever created
    proc.prepareToPlay(48000.0, 256);
    auto& apvts = proc.getAPVTS();
    auto* swell = apvts.getParameter("swell");
    auto* db0 = apvts.getParameter("upper_db_0");
    auto* db8 = apvts.getParameter("upper_db_8");
    require(swell && db0 && db8, "missing parameters");

    const float swell0 = swell->getValue(), db00 = db0->getValue(), db80 = db8->getValue();
    juce::AudioBuffer<float> buf(2, 256);
    juce::MidiBuffer midi;
    midi.addEvent(juce::MidiMessage::controllerEvent(1, 11, 32), 0);   // swell
    midi.addEvent(juce::MidiMessage::controllerEvent(1, 12, 0), 1);    // drawbar 0
    midi.addEvent(juce::MidiMessage::controllerEvent(1, 20, 127), 2);  // drawbar 8
    proc.processBlock(buf, midi);

    const float swellWant = 32.0f / 127.0f;
    require(std::abs(swellWant - swell0) > 0.05f && std::abs(db00) > 0.05f &&
                std::abs(1.0f - db80) > 0.05f,
            "fixture: CC values must differ from the starting parameters: " + std::to_string(swell0) +
                " " + std::to_string(db00) + " " + std::to_string(db80));
    // Before the flush the parameters are untouched: the audio thread must not write APVTS.
    require(swell->getValue() == swell0 && db0->getValue() == db00 && db8->getValue() == db80,
            "audio thread wrote APVTS before the flush");

    proc.flushPendingMidiCcToHost();
    require(std::abs(swell->getValue() - swellWant) < 1e-3f,
            "swell after flush " + std::to_string(swell->getValue()));
    require(std::abs(db0->getValue() - 0.0f) < 1e-3f,
            "drawbar 0 after flush " + std::to_string(db0->getValue()));
    require(std::abs(db8->getValue() - 1.0f) < 1e-3f,
            "drawbar 8 after flush " + std::to_string(db8->getValue()));

    // A second flush with no new CC must not overwrite a later parameter edit.
    swell->setValueNotifyingHost(0.9f);
    proc.flushPendingMidiCcToHost();
    require(std::abs(swell->getValue() - 0.9f) < 1e-3f, "flush replayed a consumed CC");
}
}  // namespace

int main() {
    try {
        hammondFlush();
        std::cout << "hammond_flush PASS\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "hammond_flush FAIL: " << e.what() << "\n";
        return 1;
    }
}
