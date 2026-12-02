#include "PluginEditor.h"
#include "PluginProcessor.h"

#include <juce_gui_basics/juce_gui_basics.h>
#include <iostream>

int main(int argc, char** argv)
{
    juce::ScopedJuceInitialiser_GUI guiInit;

    prophetx::ProphetXAudioProcessor processor;
    processor.prepareToPlay(48000.0, 512);
    processor.applyFactoryPreset(0); // 11 Prophet Brass '78

    // Feed a lush 5-voice analog chord so the oscilloscope, voice LEDs, and pressed keys come alive!
    juce::AudioBuffer<float> buffer(2, 512);
    juce::MidiBuffer midi;
    const int chord[] = { 48, 55, 60, 64, 67 };
    for (int note : chord)
    {
        midi.addEvent(juce::MidiMessage::noteOn(1, note, 0.88f), 0);
        processor.keyboardState.noteOn(1, note, 0.88f);
    }
    processor.processBlock(buffer, midi);

    juce::MidiBuffer emptyMidi;
    for (int i = 0; i < 36; ++i)
        processor.processBlock(buffer, emptyMidi);

    auto editor = std::make_unique<prophetx::ProphetXAudioProcessorEditor>(processor);
    editor->setBounds(0, 0, editor->getWidth(), editor->getHeight());
    editor->refreshVisualState();

    // Render crisp 2x HiDPI snapshot (2560 x 1440)
    const auto snapshot = editor->createComponentSnapshot(editor->getLocalBounds(), true, 2.0f);

    const juce::File outFile = (argc > 1)
        ? juce::File(argv[1])
        : juce::File::getCurrentWorkingDirectory().getChildFile("prophetx_ui.png");

    outFile.deleteFile();
    juce::PNGImageFormat png;
    if (auto stream = outFile.createOutputStream())
    {
        png.writeImageToStream(snapshot, *stream);
        std::cout << "Captured PROPHET-X 5 UI screenshot: " << outFile.getFullPathName()
                  << " (" << snapshot.getWidth() << "x" << snapshot.getHeight() << ")\n";
        return 0;
    }

    std::cerr << "Failed to write UI screenshot to " << outFile.getFullPathName() << "\n";
    return 1;
}
