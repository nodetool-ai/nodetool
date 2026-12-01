#include "PluginEditor.h"
#include "PluginProcessor.h"

#include <juce_gui_basics/juce_gui_basics.h>
#include <iostream>

int main(int argc, char** argv)
{
    juce::ScopedJuceInitialiser_GUI guiInit;

    junox::JunoXAudioProcessor processor;
    processor.prepareToPlay(48000.0, 512);
    processor.applyFactoryPreset(0); // 11 Warm Juno Strings

    // Feed a rich chord so the live phosphor oscilloscope & 6 voice LEDs show live analog output!
    juce::AudioBuffer<float> buffer(2, 512);
    juce::MidiBuffer midi;
    midi.addEvent(juce::MidiMessage::noteOn(1, 45, 0.85f), 0);
    midi.addEvent(juce::MidiMessage::noteOn(1, 52, 0.85f), 0);
    midi.addEvent(juce::MidiMessage::noteOn(1, 60, 0.85f), 0);
    midi.addEvent(juce::MidiMessage::noteOn(1, 64, 0.85f), 0);
    processor.processBlock(buffer, midi);

    juce::MidiBuffer emptyMidi;
    for (int i = 0; i < 40; ++i)
        processor.processBlock(buffer, emptyMidi);

    auto editor = std::make_unique<junox::JunoXAudioProcessorEditor>(processor);
    editor->setBounds(0, 0, editor->getWidth(), editor->getHeight());
    editor->refreshVisualState();

    // Render crisp 2x HiDPI snapshot
    const auto snapshot = editor->createComponentSnapshot(editor->getLocalBounds(), true, 2.0f);

    juce::File outFile = (argc > 1)
                             ? juce::File(argv[1])
                             : juce::File::getCurrentWorkingDirectory().getChildFile("junox_ui.png");

    outFile.deleteFile();
    juce::PNGImageFormat png;
    if (auto stream = outFile.createOutputStream())
    {
        png.writeImageToStream(snapshot, *stream);
        std::cout << "Captured UI screenshot: " << outFile.getFullPathName()
                  << " (" << snapshot.getWidth() << "x" << snapshot.getHeight() << ")\n";
        return 0;
    }

    std::cerr << "Failed to write UI screenshot to " << outFile.getFullPathName() << "\n";
    return 1;
}
