#include "PluginEditor.h"
#include "PluginProcessor.h"

#include <juce_gui_basics/juce_gui_basics.h>
#include <iostream>

int main(int argc, char** argv)
{
    juce::ScopedJuceInitialiser_GUI guiInit;

    guitarx::GuitarXAudioProcessor processor;
    processor.prepareToPlay(48000.0, 512);
    processor.applyFactoryPreset(0); // 01 Spaghetti Western Twang

    // Strum an open/fretted Em9 guitar chord so the live 6-string fretboard,
    // vibrating string displacement, oscilloscope, and stereo meters come alive!
    juce::AudioBuffer<float> buffer(2, 512);
    juce::MidiBuffer midi;
    midi.addEvent(juce::MidiMessage::noteOn(1, 40, 0.90f), 0);   // E2 (open Low E)
    midi.addEvent(juce::MidiMessage::noteOn(1, 47, 0.85f), 8);   // B2 (fret 2 A)
    midi.addEvent(juce::MidiMessage::noteOn(1, 52, 0.86f), 16);  // E3 (fret 2 D)
    midi.addEvent(juce::MidiMessage::noteOn(1, 55, 0.82f), 24);  // G3 (open G)
    midi.addEvent(juce::MidiMessage::noteOn(1, 62, 0.84f), 32);  // D4 (fret 3 B)
    midi.addEvent(juce::MidiMessage::noteOn(1, 66, 0.86f), 40);  // F#4 (fret 2 High E)
    processor.processBlock(buffer, midi);

    juce::MidiBuffer emptyMidi;
    for (int i = 0; i < 14; ++i)
        processor.processBlock(buffer, emptyMidi);

    auto editor = std::make_unique<guitarx::GuitarXAudioProcessorEditor>(processor);
    editor->setBounds(0, 0, editor->getWidth(), editor->getHeight());
    editor->refreshVisualState();

    // Render crisp 2x HiDPI snapshot
    const auto snapshot = editor->createComponentSnapshot(editor->getLocalBounds(), true, 2.0f);

    juce::File outFile = (argc > 1)
                             ? juce::File(argv[1])
                             : juce::File::getCurrentWorkingDirectory().getChildFile("guitarx_ui.png");

    outFile.getParentDirectory().createDirectory();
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
