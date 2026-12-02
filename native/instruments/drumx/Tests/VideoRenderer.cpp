#include <juce_gui_basics/juce_gui_basics.h>
#include <juce_audio_formats/juce_audio_formats.h>
#include "PluginProcessor.h"
#include "UI/PluginEditor.h"

#include <cstdio>
#include <fstream>
#include <iostream>
#include <vector>

static void writeWav16(const std::string& path, const std::vector<float>& L, const std::vector<float>& R, int sr) {
    std::ofstream f(path, std::ios::binary);
    if (!f) return;
    uint32_t numFrames = static_cast<uint32_t>(L.size());
    uint16_t numChannels = 2;
    uint16_t bitsPerSample = 16;
    uint32_t byteRate = sr * numChannels * (bitsPerSample / 8);
    uint16_t blockAlign = numChannels * (bitsPerSample / 8);
    uint32_t dataSize = numFrames * blockAlign;
    uint32_t chunkSize = 36 + dataSize;

    f.write("RIFF", 4);
    f.write(reinterpret_cast<const char*>(&chunkSize), 4);
    f.write("WAVE", 4);
    f.write("fmt ", 4);
    uint32_t sub1 = 16;
    uint16_t audioFmt = 1;
    f.write(reinterpret_cast<const char*>(&sub1), 4);
    f.write(reinterpret_cast<const char*>(&audioFmt), 2);
    f.write(reinterpret_cast<const char*>(&numChannels), 2);
    uint32_t sr32 = static_cast<uint32_t>(sr);
    f.write(reinterpret_cast<const char*>(&sr32), 4);
    f.write(reinterpret_cast<const char*>(&byteRate), 4);
    f.write(reinterpret_cast<const char*>(&blockAlign), 2);
    f.write(reinterpret_cast<const char*>(&bitsPerSample), 2);
    f.write("data", 4);
    f.write(reinterpret_cast<const char*>(&dataSize), 4);

    for (uint32_t i = 0; i < numFrames; ++i) {
        auto toS16 = [](float x) -> int16_t {
            float c = drumx::clampf(x, -1.0f, 1.0f);
            return static_cast<int16_t>(std::lrintf(c * 32767.0f));
        };
        int16_t sL = toS16(L[i]);
        int16_t sR = toS16(R[i]);
        f.write(reinterpret_cast<const char*>(&sL), 2);
        f.write(reinterpret_cast<const char*>(&sR), 2);
    }
}

int main() {
    juce::ScopedJuceInitialiser_GUI juceInit;

    constexpr int kWidth = 1280;
    constexpr int kEditorHeight = 720;
    constexpr int kFooterHeight = 32;
    constexpr int kHeight = kEditorHeight + kFooterHeight; // 1280x752 (even for yuv420p)
    constexpr int kFps = 60;
    constexpr int kSampleRate = 48000;
    constexpr int kSamplesPerFrame = kSampleRate / kFps; // Exact 800 samples/frame
    constexpr int kDurationSec = 26;
    constexpr int kTotalFrames = kDurationSec * kFps;

    DrumXAudioProcessor processor;
    processor.prepareToPlay(static_cast<double>(kSampleRate), kSamplesPerFrame);

    std::unique_ptr<DrumXAudioProcessorEditor> editor(
        dynamic_cast<DrumXAudioProcessorEditor*>(processor.createEditor()));
    editor->setBounds(0, 0, kWidth, kEditorHeight);
    editor->resized();

    // Open ffmpeg pipe to encode crisp 1280x752 60fps H.264 video
    const std::string tempVideo = "drumx_temp_video.mp4";
    const std::string tempAudio = "drumx_temp_audio.wav";
    const std::string finalMp4  = "drumx_demo.mp4";

    std::string ffCmd =
        "ffmpeg -y -loglevel error "
        "-f rawvideo -pix_fmt rgb24 -s 1280x752 -r 60 -i - "
        "-c:v libx264 -preset fast -crf 18 -pix_fmt yuv420p " + tempVideo;

    FILE* ffPipe = popen(ffCmd.c_str(), "w");
    if (!ffPipe) {
        std::cerr << "Failed to open ffmpeg pipe!\n";
        return 1;
    }

    juce::Image frameImg(juce::Image::RGB, kWidth, kHeight, true, juce::SoftwareImageType());
    std::vector<uint8_t> rgbBuffer(static_cast<size_t>(kWidth) * kHeight * 3);
    std::vector<float> audioL;
    std::vector<float> audioR;
    audioL.reserve(static_cast<size_t>(kTotalFrames) * kSamplesPerFrame);
    audioR.reserve(static_cast<size_t>(kTotalFrames) * kSamplesPerFrame);

    juce::AudioBuffer<float> blockBuf(2, kSamplesPerFrame);
    juce::MidiBuffer emptyMidi;

    std::string activeBanner = "RAW PHYSICAL KIT SOUNDCHECK  •  ZERO SAMPLES";

    std::cout << "Rendering " << kDurationSec << "s 1280x720 @ 60fps DRUMX demo video...\n";

    for (int f = 0; f < kTotalFrames; ++f) {
        // Timeline choreography
        // 0.0s - 5.2s (frames 0..311): Individual drum showcase (all 8 physical voices!)
        if (f == 0) {
            editor->selectKitAndPatternFromDemo(0, 0);
            editor->setPlayingFromDemo(false);
            activeBanner = "PHYSICAL MODELING SOUNDCHECK  •  ALL 8 VOICES  •  ZERO SAMPLES";
        }
        if (f == 12)  { editor->selectVoiceFromDemo(drumx::Kick);      processor.triggerPadFromUI(drumx::Kick, 0.96f); }
        if (f == 48)  { editor->selectVoiceFromDemo(drumx::Snare);     processor.triggerPadFromUI(drumx::Snare, 0.96f); }
        if (f == 84)  { editor->selectVoiceFromDemo(drumx::Clap);      processor.triggerPadFromUI(drumx::Clap, 0.94f); }
        if (f == 120) { editor->selectVoiceFromDemo(drumx::ClosedHat); processor.triggerPadFromUI(drumx::ClosedHat, 0.90f); }
        if (f == 150) { editor->selectVoiceFromDemo(drumx::OpenHat);   processor.triggerPadFromUI(drumx::OpenHat, 0.92f); }
        if (f == 176) { editor->selectVoiceFromDemo(drumx::ClosedHat); processor.triggerPadFromUI(drumx::ClosedHat, 0.88f); } // Physical choke!
        if (f == 204) { editor->selectVoiceFromDemo(drumx::HighTom);   processor.triggerPadFromUI(drumx::HighTom, 0.92f); }
        if (f == 234) { editor->selectVoiceFromDemo(drumx::LowTom);    processor.triggerPadFromUI(drumx::LowTom, 0.95f); }
        if (f == 266) { editor->selectVoiceFromDemo(drumx::Cymbal);    processor.triggerPadFromUI(drumx::Cymbal, 0.90f); }

        // 5.2s - 10.4s: Studio Maple + Studio Pocket
        if (f == 312) {
            editor->selectKitAndPatternFromDemo(0, 0);
            editor->selectVoiceFromDemo(drumx::Kick);
            editor->setPlayingFromDemo(true);
            activeBanner = "KIT: STUDIO MAPLE   •   PATTERN: STUDIO POCKET (104 BPM)";
        }
        if (f == 468) {
            editor->selectVoiceFromDemo(drumx::Snare);
        }

        // 10.4s - 15.6s: Bonham Room + Tom Thunder
        if (f == 624) {
            editor->selectKitAndPatternFromDemo(1, 3);
            editor->selectVoiceFromDemo(drumx::LowTom);
            editor->setPlayingFromDemo(true);
            activeBanner = "KIT: BONHAM ROOM   •   PATTERN: TOM THUNDER (98 BPM)";
        }
        if (f == 780) {
            editor->selectVoiceFromDemo(drumx::Cymbal);
        }

        // 15.6s - 20.8s: Punchy Hip-Hop + Boom Bap
        if (f == 936) {
            editor->selectKitAndPatternFromDemo(3, 1);
            editor->selectVoiceFromDemo(drumx::Kick);
            editor->setPlayingFromDemo(true);
            activeBanner = "KIT: PUNCHY HIP-HOP   •   PATTERN: BOOM BAP (92 BPM)";
        }
        if (f == 1092) {
            editor->selectVoiceFromDemo(drumx::Clap);
        }

        // 20.8s - 25.0s: Tight Funk + Funk Ghost
        if (f == 1248) {
            editor->selectKitAndPatternFromDemo(2, 2);
            editor->selectVoiceFromDemo(drumx::Snare);
            editor->setPlayingFromDemo(true);
            activeBanner = "KIT: TIGHT FUNK   •   PATTERN: FUNK GHOST (112 BPM)";
        }
        // Stop sequencer at 24.8s to let natural acoustic room tail ring out cleanly!
        if (f == 1488) {
            editor->setPlayingFromDemo(false);
            activeBanner = "DRUMX  •  PHYSICALLY MODELED JUCE DRUM WORKSTATION";
        }

        // 1. Render exact audio block for this frame
        blockBuf.clear();
        processor.processBlock(blockBuf, emptyMidi);

        const float* pL = blockBuf.getReadPointer(0);
        const float* pR = blockBuf.getReadPointer(1);
        float fadeOut = (f > kTotalFrames - 36)
                            ? static_cast<float>(kTotalFrames - f) / 36.0f
                            : 1.0f;
        for (int i = 0; i < kSamplesPerFrame; ++i) {
            audioL.push_back(pL[i] * fadeOut);
            audioR.push_back(pR[i] * fadeOut);
        }

        // 2. Sync live oscilloscope, pad glow, meters, and playhead
        editor->syncVisualsForFrame();

        // 3. Paint the real JUCE UI offscreen into frameImg + clean studio footer bar
        {
            juce::Graphics g(frameImg);
            editor->paintEntireComponent(g, true);

            auto footer = juce::Rectangle<float>(0.0f, static_cast<float>(kEditorHeight),
                                                 static_cast<float>(kWidth), static_cast<float>(kFooterHeight));
            g.setColour(juce::Colour(0xFF0A0C10));
            g.fillRect(footer);
            g.setColour(drumx::ui::Palette::border);
            g.drawHorizontalLine(kEditorHeight, 0.0f, static_cast<float>(kWidth));

            // Progress bar along top of footer
            float prog = static_cast<float>(f + 1) / static_cast<float>(kTotalFrames);
            g.setColour(drumx::ui::Palette::accentCoral);
            g.fillRect(0.0f, static_cast<float>(kEditorHeight), static_cast<float>(kWidth) * prog, 2.0f);

            g.setColour(drumx::ui::Palette::accentAmber);
            g.setFont(juce::FontOptions(11.5f, juce::Font::bold));
            g.drawText(juce::String::fromUTF8(activeBanner.c_str()), footer.reduced(16.0f, 0.0f), juce::Justification::centredLeft);

            g.setColour(drumx::ui::Palette::textMuted);
            g.setFont(juce::FontOptions(10.5f));
            g.drawText(juce::String::fromUTF8("100% PHYSICAL MODELING  •  48 kHz STEREO  •  ZERO SAMPLES"),
                       footer.reduced(16.0f, 0.0f), juce::Justification::centredRight);
        }

        // 4. Fast direct PixelRGB conversion to tightly packed RGB24 for ffmpeg
        juce::Image::BitmapData bmp(frameImg, juce::Image::BitmapData::readOnly);
        uint8_t* dst = rgbBuffer.data();
        for (int y = 0; y < kHeight; ++y) {
            const uint8_t* srcRow = bmp.getLinePointer(y);
            for (int x = 0; x < kWidth; ++x) {
                const auto* px = reinterpret_cast<const juce::PixelRGB*>(srcRow + x * bmp.pixelStride);
                *dst++ = px->getRed();
                *dst++ = px->getGreen();
                *dst++ = px->getBlue();
            }
        }

        fwrite(rgbBuffer.data(), 1, rgbBuffer.size(), ffPipe);

        if ((f + 1) % 180 == 0) {
            std::cout << "  Rendered " << (f + 1) / kFps << "s / " << kDurationSec << "s\n";
        }
    }

    pclose(ffPipe);

    std::cout << "Writing synchronized 48kHz stereo audio...\n";
    writeWav16(tempAudio, audioL, audioR, kSampleRate);

    std::cout << "Muxing final MP4 (" << finalMp4 << ")...\n";
    std::string muxCmd =
        "ffmpeg -y -loglevel error -i " + tempVideo + " -i " + tempAudio +
        " -c:v copy -c:a aac -b:a 256k -movflags +faststart " + finalMp4 +
        " && rm -f " + tempVideo + " " + tempAudio;
    int rc = std::system(muxCmd.c_str());
    if (rc != 0) {
        std::cerr << "ffmpeg mux failed with code " << rc << "\n";
        return 1;
    }

    std::cout << "Done! Saved " << finalMp4 << "\n";
    return 0;
}
