#include <juce_core/juce_core.h>
#include <juce_events/juce_events.h>
#include <juce_graphics/juce_graphics.h>
#include <juce_gui_basics/juce_gui_basics.h>
#include "PluginProcessor.h"
#include "PluginEditor.h"
#include "DSP/PitchQuantizer.h"
#include "DSP/WindowFunctions.h"
#include <iostream>
#include <cmath>

namespace
{
    int failures = 0;

    void expect(bool cond, const std::string& msg)
    {
        if (!cond)
        {
            std::cerr << "[FAIL] " << msg << "\n";
            ++failures;
        }
        else
        {
            std::cout << "[PASS] " << msg << "\n";
        }
    }

    bool bufferIsFinite(const juce::AudioBuffer<float>& buf)
    {
        for (int ch = 0; ch < buf.getNumChannels(); ++ch)
        {
            const auto* ptr = buf.getReadPointer(ch);
            for (int i = 0; i < buf.getNumSamples(); ++i)
                if (!std::isfinite(ptr[i])) return false;
        }
        return true;
    }

    float bufferRms(const juce::AudioBuffer<float>& buf)
    {
        double sum = 0.0;
        const int n = buf.getNumSamples() * buf.getNumChannels();
        for (int ch = 0; ch < buf.getNumChannels(); ++ch)
        {
            const auto* ptr = buf.getReadPointer(ch);
            for (int i = 0; i < buf.getNumSamples(); ++i)
                sum += static_cast<double>(ptr[i]) * static_cast<double>(ptr[i]);
        }
        return static_cast<float>(std::sqrt(sum / std::max(1, n)));
    }
}

int main(int argc, char** argv)
{
    juce::ScopedJuceInitialiser_GUI juceInit;

    std::cout << "=== STRATA Cinematic Granular Synthesizer Verification ===\n";

    // 1. Window functions sanity: zero at edges, finite, peak ~1
    for (int wt = 0; wt < 5; ++wt)
    {
        const auto type = static_cast<strata::dsp::WindowType>(wt);
        const float start = strata::dsp::evaluateWindow(type, 0.0f);
        const float mid   = strata::dsp::evaluateWindow(type, 0.5f);
        const float end   = strata::dsp::evaluateWindow(type, 1.0f);
        expect(start < 0.02f && end < 0.02f && mid > 0.05f && std::isfinite(mid),
               "WindowType " + std::to_string(wt) + " smooth edges & finite body");
    }

    // 2. Musical Pitch Quantizer accuracy
    {
        const float q1 = strata::dsp::quantizePitchOffset(6.4f, strata::dsp::ScaleType::OctavesAndFifths);
        expect(std::abs(q1 - 7.0f) < 1e-4f, "OctavesAndFifths quantizes 6.4st -> +7st");

        const float q2 = strata::dsp::quantizePitchOffset(3.2f, strata::dsp::ScaleType::MinorPentatonic);
        expect(std::abs(q2 - 3.0f) < 1e-4f, "MinorPentatonic quantizes 3.2st -> +3st");

        const float q3 = strata::dsp::quantizePitchOffset(-11.8f, strata::dsp::ScaleType::OctavesAndFifths);
        expect(std::abs(q3 - (-12.0f)) < 1e-4f, "OctavesAndFifths quantizes -11.8st -> -12st");
    }

    // 3. Procedural Sample Bank integrity (8 stereo cinematic sources)
    {
        strata::dsp::SampleBank bank;
        for (int i = 0; i < strata::dsp::SampleBank::kNumFactorySources; ++i)
        {
            auto s = bank.getSample(i);
            expect(s != nullptr && s->buffer.getNumChannels() == 2 && s->buffer.getNumSamples() > 100000,
                   "Factory source #" + std::to_string(i) + " (" + s->name.toStdString() + ") valid stereo buffer");
            expect(bufferIsFinite(s->buffer) && bufferRms(s->buffer) > 0.02f,
                   "Factory source #" + std::to_string(i) + " finite & audible RMS");
        }
    }

    // 4. Full Processor Audio Render across ALL 12 Factory Presets (Cloud + Pulse + Shimmer FDN)
    strata::StrataAudioProcessor processor;
    processor.prepareToPlay(48000.0, 512);

    const int numPresets = processor.getNumPrograms();
    expect(numPresets == 20, "All 20 factory cinematic & orchestral presets registered");

    for (int p = 0; p < numPresets; ++p)
    {
        processor.setCurrentProgram(p);
        juce::AudioBuffer<float> buf(2, 512);
        juce::MidiBuffer midi;
        midi.addEvent(juce::MidiMessage::noteOn(1, 48, 0.85f), 0);
        midi.addEvent(juce::MidiMessage::noteOn(1, 55, 0.80f), 0);
        midi.addEvent(juce::MidiMessage::noteOn(1, 63, 0.78f), 0);

        float maxRms = 0.0f;
        float maxPeak = 0.0f;
        bool allFinite = true;

        // Render 1.2 seconds of audio per preset (112 blocks of 512)
        for (int blk = 0; blk < 112; ++blk)
        {
            if (blk > 0) midi.clear();
            if (blk == 80)
            {
                midi.addEvent(juce::MidiMessage::noteOff(1, 48), 0);
                midi.addEvent(juce::MidiMessage::noteOff(1, 55), 0);
                midi.addEvent(juce::MidiMessage::noteOff(1, 63), 0);
            }
            processor.processBlock(buf, midi);
            if (!bufferIsFinite(buf)) allFinite = false;
            maxRms = std::max(maxRms, bufferRms(buf));
            maxPeak = std::max(maxPeak, std::max(buf.getMagnitude(0, 0, 512), buf.getMagnitude(1, 0, 512)));
        }

        const std::string pName = processor.getProgramName(p).toStdString();
        expect(allFinite && maxRms > 0.01f && maxPeak <= 1.05f,
               "Preset '" + pName + "' renders clean, audible, limiter-safe stereo audio (rms="
               + std::to_string(maxRms) + ", peak=" + std::to_string(maxPeak) + ")");
    }

    // 5. State save & restore roundtrip
    {
        processor.setCurrentProgram(2); // Cycles Pulse
        juce::MemoryBlock saved;
        processor.getStateInformation(saved);
        processor.setCurrentProgram(0);
        processor.setStateInformation(saved.getData(), static_cast<int>(saved.getSize()));
        const float restoredMode = processor.getAPVTS().getRawParameterValue(strata::ParamID::engineMode)->load();
        expect(restoredMode > 0.5f, "State serialization restores Pulse engine mode accurately");
    }

    // 5b. On-screen MidiKeyboardState triggers audible synth output
    {
        processor.setCurrentProgram(12); // Chamber Divisi
        processor.getKeyboardState().noteOn(1, 60, 0.85f);
        juce::AudioBuffer<float> buf(2, 512);
        juce::MidiBuffer midi;
        float kbRms = 0.0f;
        for (int b = 0; b < 40; ++b)
        {
            midi.clear();
            processor.processBlock(buf, midi);
            kbRms = std::max(kbRms, bufferRms(buf));
        }
        processor.getKeyboardState().noteOff(1, 60, 0.0f);
        expect(kbRms > 0.01f, "On-screen MidiKeyboardState triggers audible audio (rms=" + std::to_string(kbRms) + ")");
    }

    // 6. Headless UI Snapshot Rendering (Cloud Mode with active grain cloud + Pulse Mode)
    bool writeSnapshots = false;
    juce::File outDir;
    for (int i = 1; i < argc; ++i)
    {
        if (std::string(argv[i]) == "--snapshot-dir" && i + 1 < argc)
        {
            writeSnapshots = true;
            outDir = juce::File(argv[++i]);
        }
    }

    {
        std::unique_ptr<strata::StrataAudioProcessorEditor> editor(
            static_cast<strata::StrataAudioProcessorEditor*>(processor.createEditor()));
        expect(editor != nullptr && editor->getWidth() == 1180 && editor->getHeight() == 826,
               "Editor constructs cleanly at 1180x826 with integrated keyboard");

        auto renderSnapshot = [&](int presetIdx, const juce::String& filename)
        {
            processor.setCurrentProgram(presetIdx);
            juce::AudioBuffer<float> buf(2, 512);
            juce::MidiBuffer midi;
            midi.addEvent(juce::MidiMessage::noteOn(1, 48, 0.9f), 0);
            midi.addEvent(juce::MidiMessage::noteOn(1, 55, 0.85f), 0);
            midi.addEvent(juce::MidiMessage::noteOn(1, 62, 0.82f), 0);
            midi.addEvent(juce::MidiMessage::noteOn(1, 63, 0.80f), 0);

            // Run 50 blocks (~0.55s) so live grain cloud, Orbit trail, and stereo meters are active!
            for (int b = 0; b < 50; ++b)
            {
                if (b > 0) midi.clear();
                processor.processBlock(buf, midi);
                editor->refreshVisuals();
            }

            juce::Image img = editor->createComponentSnapshot(editor->getLocalBounds(), true, 2.0f);
            expect(img.isValid() && img.getWidth() > 1000, "Rendered retina UI snapshot: " + filename.toStdString());

            if (writeSnapshots)
            {
                outDir.createDirectory();
                juce::File outFile = outDir.getChildFile(filename);
                outFile.deleteFile();
                juce::PNGImageFormat png;
                std::unique_ptr<juce::FileOutputStream> stream(outFile.createOutputStream());
                if (stream != nullptr)
                {
                    png.writeImageToStream(img, *stream);
                    std::cout << "[INFO] Saved UI snapshot: " << outFile.getFullPathName() << "\n";
                }
            }
        };

        renderSnapshot(1, "strata_ui_cloud.png"); // Glass Cathedral (Cloud + Orbit active)
        renderSnapshot(2, "strata_ui_pulse.png"); // Cycles Pulse (Pulse grid active)
    }

    std::cout << "=== Verification Complete: " << failures << " failures ===\n";
    return failures == 0 ? 0 : 1;
}
