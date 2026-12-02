#include "PluginEditor.h"
#include "PluginProcessor.h"

#include <juce_gui_basics/juce_gui_basics.h>
#include <iostream>

int main(int argc, char** argv)
{
    juce::ScopedJuceInitialiser_GUI guiInit;

    impactx::ImpactXAudioProcessor processor;
    processor.prepareToPlay(48000.0, 512);
    processor.applyFactoryPreset(0); // 01 Epic Action Trailer
    processor.setSelectedPad(1);     // Highlight TAIKO ENS (Ensemble Flam)

    // Trigger an epic cinematic hit cluster so waveform, 24-band spectrum, pad flash rings, and meters are alive!
    juce::AudioBuffer<float> buffer(2, 512);
    juce::MidiBuffer midi;
    midi.addEvent(juce::MidiMessage::noteOn(1, 36, 0.96f), 0);   // O-DAIKO
    midi.addEvent(juce::MidiMessage::noteOn(1, 37, 0.92f), 40);  // TAIKO ENS
    midi.addEvent(juce::MidiMessage::noteOn(1, 40, 0.86f), 90);  // ANVIL SLAM
    midi.addEvent(juce::MidiMessage::noteOn(1, 45, 0.90f), 120); // BRAAAM
    processor.processBlock(buffer, midi);

    juce::MidiBuffer emptyMidi;
    for (int i = 0; i < 16; ++i)
        processor.processBlock(buffer, emptyMidi);

    auto editor = std::make_unique<impactx::ImpactXAudioProcessorEditor>(processor);
    editor->setBounds(0, 0, editor->getWidth(), editor->getHeight());
    editor->refreshVisualState();

    // Render crisp 2x HiDPI snapshot
    const auto snapshot = editor->createComponentSnapshot(editor->getLocalBounds(), true, 2.0f);

    const juce::File outFile = (argc > 1)
                                   ? juce::File(argv[1])
                                   : juce::File::getCurrentWorkingDirectory().getChildFile("impactx_ui.png");

    outFile.deleteFile();
    juce::PNGImageFormat png;
    if (auto stream = outFile.createOutputStream())
    {
        png.writeImageToStream(snapshot, *stream);
        std::cout << "Captured IMPACTX UI screenshot: " << outFile.getFullPathName()
                  << " (" << snapshot.getWidth() << "x" << snapshot.getHeight() << ")\n";
        return 0;
    }

    std::cerr << "Failed to write UI screenshot to " << outFile.getFullPathName() << "\n";
    return 1;
}
