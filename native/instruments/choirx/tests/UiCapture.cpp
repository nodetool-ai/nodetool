#include "PluginEditor.h"
#include "PluginProcessor.h"

#include <juce_gui_basics/juce_gui_basics.h>
#include <iostream>

int main(int argc, char** argv)
{
    juce::ScopedJuceInitialiser_GUI guiInit;

    const juce::File outFile = (argc > 1)
                                   ? juce::File(argv[1])
                                   : juce::File::getCurrentWorkingDirectory().getChildFile("choirx_ui.png");

    choirx::ChoirXAudioProcessor proc;
    proc.prepareToPlay(48000.0, 512);
    proc.applyFactoryPreset(0); // 01 Cathedral SATB Aah

    // Play a lush 4-part SATB chord so the keyboard, voice readout, waveform, and meters are alive!
    juce::AudioBuffer<float> buf(2, 512);
    juce::MidiBuffer midi;
    midi.addEvent(juce::MidiMessage::noteOn(1, 38, 0.85f), 0); // D2 (Bass)
    midi.addEvent(juce::MidiMessage::noteOn(1, 57, 0.85f), 0); // A3 (Tenor)
    midi.addEvent(juce::MidiMessage::noteOn(1, 65, 0.88f), 0); // F4 (Alto)
    midi.addEvent(juce::MidiMessage::noteOn(1, 74, 0.90f), 0); // D5 (Soprano)

    for (int b = 0; b < 45; ++b)
    {
        proc.processBlock(buf, midi);
        midi.clear();
    }

    auto editor = std::make_unique<choirx::ChoirXAudioProcessorEditor>(proc);
    editor->setBounds(0, 0, editor->getWidth(), editor->getHeight());
    editor->refreshVisualState();

    // Render crisp 2x Retina PNG screenshot
    const auto snapshot = editor->createComponentSnapshot(editor->getLocalBounds(), true, 2.0f);
    outFile.deleteFile();

    juce::PNGImageFormat png;
    if (auto stream = outFile.createOutputStream())
    {
        if (png.writeImageToStream(snapshot, *stream))
        {
            std::cout << "Saved UI capture (" << snapshot.getWidth() << "x" << snapshot.getHeight()
                      << ") to: " << outFile.getFullPathName() << "\n";
            return 0;
        }
    }

    std::cerr << "Failed to write UI capture PNG!\n";
    return 1;
}
