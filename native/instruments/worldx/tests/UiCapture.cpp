#include "PluginEditor.h"
#include "PluginProcessor.h"

#include <juce_gui_basics/juce_gui_basics.h>
#include <iostream>

int main(int argc, char** argv)
{
    juce::ScopedJuceInitialiser_GUI guiInit;

    worldx::WorldXAudioProcessor processor;
    processor.prepareToPlay(48000.0, 512);

    // Load 07 Varanasi Sitar Jawari or 01 Desert Duduk Lament — let's use Preset 0 (Desert Duduk Lament)
    // or allow passing preset index as optional arg 2
    const int presetIdx = (argc > 2) ? std::stoi(argv[2]) : 0;
    processor.applyFactoryPreset(presetIdx);

    // Feed an expressive cinema phrase so waveform, formant spectrum, gauges & keyboard glow live!
    juce::AudioBuffer<float> buffer(2, 512);
    juce::MidiBuffer midi;
    midi.addEvent(juce::MidiMessage::controllerEvent(1, 1, 102), 0); // Expressive CC1 breath
    midi.addEvent(juce::MidiMessage::noteOn(1, 62, 0.88f), 0);       // D4
    midi.addEvent(juce::MidiMessage::noteOn(1, 69, 0.80f), 128);     // A4 (legato / poly)
    processor.processBlock(buffer, midi);

    juce::MidiBuffer emptyMidi;
    for (int i = 0; i < 36; ++i)
        processor.processBlock(buffer, emptyMidi);

    auto editor = std::make_unique<worldx::WorldXAudioProcessorEditor>(processor);
    editor->setBounds(0, 0, editor->getWidth(), editor->getHeight());
    editor->refreshVisualState();

    // Render crisp 2x HiDPI snapshot
    const auto snapshot = editor->createComponentSnapshot(editor->getLocalBounds(), true, 2.0f);

    juce::File outFile = (argc > 1)
                             ? juce::File(argv[1])
                             : juce::File::getCurrentWorkingDirectory().getChildFile("worldx_ui.png");

    outFile.deleteFile();
    juce::PNGImageFormat png;
    if (auto stream = outFile.createOutputStream())
    {
        png.writeImageToStream(snapshot, *stream);
        std::cout << "Captured WORLDX UI screenshot: " << outFile.getFullPathName()
                  << " (" << snapshot.getWidth() << "x" << snapshot.getHeight() << ")\n";
        return 0;
    }

    std::cerr << "Failed to write UI screenshot to " << outFile.getFullPathName() << "\n";
    return 1;
}
