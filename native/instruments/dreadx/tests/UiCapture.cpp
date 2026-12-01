#include "PluginProcessor.h"
#include "PluginEditor.h"

#include <juce_gui_basics/juce_gui_basics.h>
#include <iostream>

int main(int argc, char* argv[]) {
    const juce::String outPath = (argc > 1) ? juce::String(argv[1]) : juce::String("./dreadx_ui.png");

    juce::ScopedJuceInitialiser_GUI juceInit;

    DreadXAudioProcessor processor;
    processor.prepareToPlay(48000.0, 256);

    // Load flagship preset "01 Waterphone Nightmare" & trigger an eerie chord so the Chaos Orb,
    // Output Meter, and 5-Octave Keyboard crimson active-note glow look alive in the screenshot!
    processor.setCurrentProgram(0);
    processor.getEngine().setModWheel(0.22f);

    juce::AudioBuffer<float> audioBuf(2, 256);
    juce::MidiBuffer midi;
    midi.addEvent(juce::MidiMessage::noteOn(1, 38, 0.85f), 0); // D2
    midi.addEvent(juce::MidiMessage::noteOn(1, 50, 0.90f), 0); // D3
    midi.addEvent(juce::MidiMessage::noteOn(1, 56, 0.82f), 0); // Ab3 (tritone)

    processor.processBlock(audioBuf, midi);
    midi.clear();
    for (int i = 0; i < 48; ++i) {
        processor.processBlock(audioBuf, midi);
    }

    std::unique_ptr<juce::AudioProcessorEditor> editor(processor.createEditor());
    if (!editor) {
        std::cerr << "Failed to create DreadX editor\n";
        return 1;
    }

    auto* dreadEditor = dynamic_cast<DreadXAudioProcessorEditor*>(editor.get());
    editor->setBounds(0, 0, editor->getWidth(), editor->getHeight());
    if (dreadEditor) {
        dreadEditor->refreshVisualsForCapture();
    }

    // Render crisp 2x HiDPI snapshot
    const int scale = 2;
    juce::Image img(juce::Image::ARGB, editor->getWidth() * scale, editor->getHeight() * scale, true);
    {
        juce::Graphics g(img);
        g.addTransform(juce::AffineTransform::scale(static_cast<float>(scale)));
        editor->paintEntireComponent(g, true);
    }

    const juce::File outFile = juce::File::getCurrentWorkingDirectory().getChildFile(outPath);
    outFile.deleteFile();
    std::unique_ptr<juce::FileOutputStream> stream(outFile.createOutputStream());
    if (!stream) {
        std::cerr << "Failed to open output PNG: " << outFile.getFullPathName() << "\n";
        return 1;
    }

    juce::PNGImageFormat png;
    if (!png.writeImageToStream(img, *stream)) {
        std::cerr << "Failed to encode PNG\n";
        return 1;
    }

    std::cout << "Captured DREADX UI (" << img.getWidth() << "x" << img.getHeight() << ") -> "
              << outFile.getFullPathName() << "\n";
    return 0;
}
