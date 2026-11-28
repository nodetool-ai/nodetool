#include <JuceHeader.h>
#include "PluginProcessor.h"
#include "PluginEditor.h"
#include "ui/HammondLookAndFeel.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

namespace {

struct MidiEventItem {
    double timeSec;
    juce::MidiMessage msg;
};

struct ParamEventItem {
    double timeSec;
    int presetIndex = -1; // >= 0 loads preset
    juce::String paramId;
    float value = 0.0f;
};

struct CaptionSegment {
    double startSec;
    double endSec;
    juce::String badge;
    juce::String subtitle;
};

void writeWav24Stereo(const std::string& path,
                      const std::vector<float>& left,
                      const std::vector<float>& right,
                      int sampleRate)
{
    const uint32_t numFrames = static_cast<uint32_t>(left.size());
    const uint16_t numChannels = 2;
    const uint16_t bitsPerSample = 24;
    const uint32_t byteRate = static_cast<uint32_t>(sampleRate) * numChannels * 3;
    const uint16_t blockAlign = numChannels * 3;
    const uint32_t dataSize = numFrames * blockAlign;
    const uint32_t chunkSize = 36 + dataSize;

    std::ofstream f(path, std::ios::binary);
    auto writeU32 = [&](uint32_t v) { f.write(reinterpret_cast<const char*>(&v), 4); };
    auto writeU16 = [&](uint16_t v) { f.write(reinterpret_cast<const char*>(&v), 2); };

    f.write("RIFF", 4); writeU32(chunkSize); f.write("WAVE", 4);
    f.write("fmt ", 4); writeU32(16); writeU16(1); writeU16(numChannels);
    writeU32(static_cast<uint32_t>(sampleRate)); writeU32(byteRate);
    writeU16(blockAlign); writeU16(bitsPerSample);
    f.write("data", 4); writeU32(dataSize);

    for (uint32_t i = 0; i < numFrames; ++i) {
        auto writeSample24 = [&](float x) {
            const double c = std::clamp(static_cast<double>(x), -1.0, 1.0);
            const int32_t v = static_cast<int32_t>(std::llround(c * 8388607.0));
            uint8_t b[3] = {
                static_cast<uint8_t>(v & 0xFF),
                static_cast<uint8_t>((v >> 8) & 0xFF),
                static_cast<uint8_t>((v >> 16) & 0xFF)
            };
            f.write(reinterpret_cast<const char*>(b), 3);
        };
        writeSample24(left[i]);
        writeSample24(right[i]);
    }
}

void addNote(std::vector<MidiEventItem>& ev, int ch, int note, float vel, double startSec, double durSec) {
    ev.push_back({ startSec, juce::MidiMessage::noteOn(ch, note, vel) });
    ev.push_back({ startSec + durSec, juce::MidiMessage::noteOff(ch, note) });
}

void addChord(std::vector<MidiEventItem>& ev, int ch, const std::vector<int>& notes, float vel,
              double startSec, double durSec, double strumSec = 0.012)
{
    for (size_t i = 0; i < notes.size(); ++i) {
        const double t = startSec + static_cast<double>(i) * strumSec;
        addNote(ev, ch, notes[i], vel, t, std::max(0.05, durSec - static_cast<double>(i) * strumSec));
    }
}

void addParamRamp(std::vector<ParamEventItem>& pe, const juce::String& id,
                  float v0, float v1, double t0, double t1, int steps)
{
    for (int i = 0; i <= steps; ++i) {
        const float alpha = static_cast<float>(i) / static_cast<float>(steps);
        const double t = t0 + (t1 - t0) * static_cast<double>(alpha);
        pe.push_back({ t, -1, id, v0 + (v1 - v0) * alpha });
    }
}

} // namespace

int main(int argc, char** argv) {
    juce::ScopedJuceInitialiser_GUI juceInit;

    const std::string outVideoPath = (argc > 1) ? argv[1] : "hammondx_demo.mp4";
    const std::string outAudioPath = (argc > 2) ? argv[2] : "hammondx_demo_video_audio.wav";

    constexpr int kSampleRate = 48000;
    constexpr int kFps = 30;
    constexpr int kSamplesPerFrame = kSampleRate / kFps; // Exact 1600 samples/frame!
    constexpr double kDurationSec = 32.0;
    constexpr int kTotalFrames = static_cast<int>(kDurationSec * kFps);
    constexpr int kWidth = 1280;
    constexpr int kHeight = 720;

    // Instantiate REAL HammondX processor and REAL HammondX B-3 GUI editor!
    HammondXProcessor processor;
    processor.prepareToPlay(kSampleRate, kSamplesPerFrame);

    std::unique_ptr<HammondXEditor> editor(dynamic_cast<HammondXEditor*>(processor.createEditor()));
    editor->setBounds(0, 0, 1160, 690);

    // Build musical 32-second multi-genre Hammond B-3 showcase
    std::vector<MidiEventItem> midiEvents;
    std::vector<ParamEventItem> paramEvents;

    // =========================================================================
    // SCENE 1 (0.0s .. 8.0s): "888 Jimmy Jazz" — Organ Trio Jazz Blues in C
    // =========================================================================
    paramEvents.push_back({ 0.0, 0, "", 0.0f }); // Preset 0: 888 Jimmy Jazz
    paramEvents.push_back({ 0.01, -1, "leslie_speed", 1.0f }); // Chorale (Slow)

    // Walking bassline on Pedalboard (Channel 3)
    const double beat = 0.50; // 120 BPM swing-feel jazz pocket
    const std::vector<int> jazzBass = { 36, 38, 40, 41, 43, 41, 40, 38, 41, 43, 45, 44, 43, 41, 40, 36 };
    for (size_t i = 0; i < jazzBass.size(); ++i) {
        addNote(midiEvents, 3, jazzBass[i], 0.88f, 0.20 + i * beat, beat * 0.86);
    }

    // Lush Lower Manual comping chords (Channel 2: C9 -> F9 -> C9 -> G13)
    addChord(midiEvents, 2, {48, 52, 58, 62}, 0.78f, 0.20, 1.75);
    addChord(midiEvents, 2, {50, 53, 57, 60}, 0.75f, 2.20, 1.70);
    addChord(midiEvents, 2, {48, 53, 57, 63}, 0.78f, 4.20, 1.75);
    addChord(midiEvents, 2, {47, 53, 57, 62}, 0.80f, 6.20, 1.45);

    // Punchy Upper Manual Jimmy Smith jazz blues lick (Channel 1 — single-trigger 3rd perc!)
    addNote(midiEvents, 1, 67, 0.94f, 0.35, 0.30);
    addNote(midiEvents, 1, 70, 0.92f, 0.72, 0.26);
    addNote(midiEvents, 1, 72, 0.96f, 1.05, 0.55);
    addNote(midiEvents, 1, 75, 0.92f, 1.75, 0.28);
    addNote(midiEvents, 1, 76, 0.95f, 2.08, 0.65);
    addNote(midiEvents, 1, 72, 0.90f, 2.95, 0.28);
    addNote(midiEvents, 1, 70, 0.90f, 3.30, 0.30);
    addNote(midiEvents, 1, 67, 0.92f, 3.70, 0.40);
    // Live drawbar pull during jazz turnaround (pull out 4' and 2' for shimmer!)
    addParamRamp(paramEvents, "upper_db_3", 0.0f, 5.0f, 4.0, 4.8, 12);
    addParamRamp(paramEvents, "upper_db_5", 0.0f, 4.0f, 4.3, 5.1, 12);
    addChord(midiEvents, 1, {64, 67, 70, 74}, 0.92f, 4.25, 0.75);
    addNote(midiEvents, 1, 77, 0.95f, 5.20, 0.35);
    addNote(midiEvents, 1, 76, 0.92f, 5.65, 0.35);
    addChord(midiEvents, 1, {65, 69, 74, 79}, 0.94f, 6.20, 1.40);

    // =========================================================================
    // SCENE 2 (8.0s .. 16.5s): "Gospel Shout C3" — Swell & Leslie Slow -> Fast!
    // =========================================================================
    paramEvents.push_back({ 8.0, 1, "", 0.0f }); // Preset 1: Gospel Shout C3
    paramEvents.push_back({ 8.02, -1, "leslie_speed", 1.0f }); // Start on Slow (Chorale)
    paramEvents.push_back({ 8.02, -1, "swell", 0.64f });

    // Lush Gospel progression: Fmaj9 -> G13 -> Em7 -> Am9 -> Dm9 -> G13 -> Cmaj9
    addNote(midiEvents, 3, 29, 0.92f, 8.20, 1.90); // F1 deep pedal!
    addChord(midiEvents, 2, {41, 48, 52, 55}, 0.85f, 8.20, 1.90);
    addChord(midiEvents, 1, {57, 60, 64, 67, 72}, 0.92f, 8.20, 1.90, 0.018);

    addNote(midiEvents, 3, 31, 0.92f, 10.20, 1.85); // G1
    addChord(midiEvents, 2, {43, 47, 53, 57}, 0.86f, 10.20, 1.85);
    addChord(midiEvents, 1, {59, 64, 67, 71, 74}, 0.94f, 10.20, 1.85, 0.016);

    // Flip Leslie Half-Moon Switch SLOW -> FAST + Push Expression Swell Pedal forward!
    paramEvents.push_back({ 11.20, -1, "leslie_speed", 2.0f }); // TREMOLO (Fast)!
    addParamRamp(paramEvents, "swell", 0.64f, 0.98f, 10.8, 13.8, 40);

    addNote(midiEvents, 3, 33, 0.95f, 12.15, 1.85); // A1
    addChord(midiEvents, 2, {45, 48, 52, 55}, 0.88f, 12.15, 1.85);
    addChord(midiEvents, 1, {60, 64, 67, 71, 76}, 0.96f, 12.15, 1.85, 0.015);

    addNote(midiEvents, 3, 36, 0.95f, 14.10, 2.15); // C2 huge Gospel resolution!
    addChord(midiEvents, 2, {48, 52, 55, 59}, 0.90f, 14.10, 2.15);
    addChord(midiEvents, 1, {60, 64, 67, 74, 79}, 0.98f, 14.10, 2.15, 0.014);

    // =========================================================================
    // SCENE 3 (16.5s .. 24.0s): "Booker T Green Onions" — Soul Groove in F
    // =========================================================================
    paramEvents.push_back({ 16.5, 3, "", 0.0f }); // Preset 3: Booker T Green Onions
    paramEvents.push_back({ 16.52, -1, "leslie_speed", 1.0f }); // Coast down to Chorale!

    // Bouncy soul bass & staccato percussive F minor organ riff
    const double sBeat = 0.46;
    for (int bar = 0; bar < 3; ++bar) {
        const double b0 = 16.75 + bar * (sBeat * 4.0);
        const int root = (bar == 2) ? 46 : 41; // F -> F -> Bb
        addNote(midiEvents, 3, root - 12, 0.92f, b0, sBeat * 1.4);
        addNote(midiEvents, 3, root - 12 + 3, 0.88f, b0 + sBeat * 1.5, sBeat * 0.45);
        addNote(midiEvents, 3, root - 12 + 5, 0.90f, b0 + sBeat * 2.0, sBeat * 1.6);

        // Staccato syncopated soul chords with sharp 2nd-harmonic perc & key click!
        addChord(midiEvents, 1, {root + 12, root + 15, root + 19}, 0.95f, b0, 0.24, 0.006);
        addChord(midiEvents, 1, {root + 12, root + 15, root + 19}, 0.90f, b0 + sBeat * 0.75, 0.22, 0.006);
        addChord(midiEvents, 1, {root + 12, root + 17, root + 20}, 0.96f, b0 + sBeat * 1.50, 0.42, 0.008);
        addChord(midiEvents, 1, {root + 12, root + 19, root + 22}, 0.94f, b0 + sBeat * 2.50, 0.55, 0.008);
    }
    // Pull top drawbars out on bar 3 for soulful sizzle!
    addParamRamp(paramEvents, "upper_db_4", 0.0f, 6.0f, 19.6, 20.6, 12);
    addParamRamp(paramEvents, "upper_db_5", 0.0f, 5.0f, 20.0, 21.0, 12);
    // Final soul turnaround chord
    addNote(midiEvents, 3, 36, 0.92f, 22.30, 1.35);
    addChord(midiEvents, 1, {52, 58, 63, 67}, 0.96f, 22.30, 1.30, 0.010);

    // =========================================================================
    // SCENE 4 (24.0s .. 32.0s): "Deep Purple Growl" — 6550 Tube Overdrive Rock!
    // =========================================================================
    paramEvents.push_back({ 24.0, 2, "", 0.0f }); // Preset 2: Deep Purple Growl
    paramEvents.push_back({ 24.02, -1, "leslie_speed", 2.0f }); // Roaring FAST Leslie!

    // Iconic gritty rock organ power-fourth riff in G!
    addChord(midiEvents, 1, {43, 50, 55, 58, 62}, 1.0f, 24.20, 0.52, 0.005); // G5/Gm
    addChord(midiEvents, 1, {46, 53, 58, 62},     1.0f, 24.85, 0.52, 0.005); // Bb5
    addChord(midiEvents, 1, {48, 55, 60, 63},     1.0f, 25.50, 0.85, 0.005); // C5
    addChord(midiEvents, 1, {43, 50, 55, 58, 62}, 1.0f, 26.50, 0.48, 0.005); // G5
    addChord(midiEvents, 1, {46, 53, 58, 62},     1.0f, 27.10, 0.48, 0.005); // Bb5
    addChord(midiEvents, 1, {49, 56, 61, 64},     1.0f, 27.70, 0.34, 0.005); // Db5!
    addChord(midiEvents, 1, {48, 55, 60, 63},     1.0f, 28.10, 0.65, 0.005); // C5

    // Huge final roaring G9 chord + wind Leslie down FAST -> SLOW -> STOP!
    addNote(midiEvents, 3, 31, 1.0f, 28.90, 2.60); // Low G1 pedal roar!
    addChord(midiEvents, 1, {43, 50, 55, 59, 62, 65, 69}, 1.0f, 28.90, 2.55, 0.012);
    paramEvents.push_back({ 29.40, -1, "leslie_speed", 1.0f }); // Wind down to Slow
    paramEvents.push_back({ 30.60, -1, "leslie_speed", 0.0f }); // Brake to Stop!

    // Sort events chronologically
    std::sort(midiEvents.begin(), midiEvents.end(),
              [](const auto& a, const auto& b) { return a.timeSec < b.timeSec; });
    std::sort(paramEvents.begin(), paramEvents.end(),
              [](const auto& a, const auto& b) { return a.timeSec < b.timeSec; });

    const std::vector<CaptionSegment> captions = {
        { 0.0,  8.0,  "01  |  888 JIMMY JAZZ",
          juce::String::fromUTF8("91 Free-Running Tonewheels  •  Single-Trigger 3rd Perc  •  C3 Scanner Chorus  •  Live Drawbar Pull") },
        { 8.0,  16.5, "02  |  GOSPEL SHOUT C3",
          juce::String::fromUTF8("Expression Swell Loudness Crescendo  •  Leslie 122 Slow -> Fast Dual-Inertia Acceleration") },
        { 16.5, 24.0, "03  |  BOOKER T SOUL GROOVE",
          juce::String::fromUTF8("9-Contact Staggered Key Click  •  2nd Harmonic Perc  •  Louvered Cabinet Reflections") },
        { 24.0, 32.0, "04  |  DEEP PURPLE GROWL",
          juce::String::fromUTF8("4x Oversampled AO-28 + 6550 Tube Saturation  •  Iron Core Warmth  •  Leslie Coast-Down") }
    };

    // Open FFmpeg rawvideo pipe (RGB24 1280x720 @ 30fps -> temp mp4 video track)
    const std::string tempVideoOnly = outVideoPath + ".vid.mp4";
    std::string ffmpegCmd =
        "ffmpeg -y -loglevel error -f rawvideo -pixel_format rgb24 -video_size "
        + std::to_string(kWidth) + "x" + std::to_string(kHeight)
        + " -framerate " + std::to_string(kFps)
        + " -i - -c:v libx264 -preset fast -crf 17 -pix_fmt yuv420p \"" + tempVideoOnly + "\"";

    FILE* ffmpegPipe = popen(ffmpegCmd.c_str(), "w");
    if (ffmpegPipe == nullptr) {
        std::cerr << "Failed to launch ffmpeg pipe!\n";
        return 1;
    }

    std::vector<float> audioL;
    std::vector<float> audioR;
    audioL.reserve(static_cast<size_t>(kTotalFrames * kSamplesPerFrame));
    audioR.reserve(static_cast<size_t>(kTotalFrames * kSamplesPerFrame));

    juce::AudioBuffer<float> blockBuf(2, kSamplesPerFrame);
    juce::Image frameImg(juce::Image::RGB, kWidth, kHeight, true);
    std::vector<uint8_t> rgbRow(static_cast<size_t>(kWidth * 3));

    size_t midiCursor = 0;
    size_t paramCursor = 0;

    std::cout << "Rendering " << kTotalFrames << " frames (" << kWidth << "x" << kHeight
              << " @ " << kFps << "fps) + 48kHz 24-bit stereo audio...\n";

    for (int frame = 0; frame < kTotalFrames; ++frame) {
        const double frameStartSec = static_cast<double>(frame) / static_cast<double>(kFps);
        const double frameEndSec = static_cast<double>(frame + 1) / static_cast<double>(kFps);

        // Apply scheduled preset & parameter automation
        while (paramCursor < paramEvents.size() && paramEvents[paramCursor].timeSec < frameEndSec) {
            const auto& pe = paramEvents[paramCursor++];
            if (pe.presetIndex >= 0) {
                processor.loadPreset(pe.presetIndex);
            } else if (auto* p = processor.getAPVTS().getParameter(pe.paramId)) {
                p->setValueNotifyingHost(p->convertTo0to1(pe.value));
            }
        }

        // Gather sample-accurate MIDI events inside this video frame
        juce::MidiBuffer midiBuf;
        while (midiCursor < midiEvents.size() && midiEvents[midiCursor].timeSec < frameEndSec) {
            const auto& me = midiEvents[midiCursor++];
            const int sampleOffset = std::clamp(
                static_cast<int>(std::llround((me.timeSec - frameStartSec) * kSampleRate)),
                0, kSamplesPerFrame - 1);
            midiBuf.addEvent(me.msg, sampleOffset);
        }

        // Process exact stereo audio block for this frame
        blockBuf.clear();
        processor.processBlock(blockBuf, midiBuf);

        const float* lPtr = blockBuf.getReadPointer(0);
        const float* rPtr = blockBuf.getReadPointer(1);
        for (int s = 0; s < kSamplesPerFrame; ++s) {
            audioL.push_back(lPtr[s]);
            audioR.push_back(rPtr[s]);
        }

        // Sync live telemetry (Leslie rotors, VU meters, active preset) into the real JUCE UI
        editor->syncFromProcessor();

        // Compose 1280x720 HD video frame
        {
            juce::Graphics g(frameImg);
            // Deep mahogany studio backdrop
            juce::ColourGradient bg(juce::Colour(0xFF1A0C06), 0.0f, 0.0f,
                                    juce::Colour(0xFF0A0604), 0.0f, static_cast<float>(kHeight), false);
            g.setGradientFill(bg);
            g.fillAll();

            // Render actual HammondX B-3 JUCE Editor centered nicely above the cinema caption bar
            const float scale = 0.965f; // 1160*0.965 = 1119px wide, 690*0.965 = 665.8px tall
            const float xOff = (static_cast<float>(kWidth) - 1160.0f * scale) * 0.5f;
            const float yOff = 6.0f;

            g.saveState();
            g.addTransform(juce::AffineTransform::scale(scale).translated(xOff, yOff));
            editor->paintEntireComponent(g, false);
            g.restoreState();

            // Bottom Studio Showcase Caption Bar (y = 676..720)
            const CaptionSegment* cap = &captions.front();
            for (const auto& c : captions) {
                if (frameStartSec >= c.startSec && frameStartSec < c.endSec) {
                    cap = &c;
                    break;
                }
            }

            g.setColour(juce::Colour(0xFF140F0C));
            g.fillRect(0, 676, kWidth, 44);
            g.setColour(hammondx::Palette::brassGold.withAlpha(0.55f));
            g.drawHorizontalLine(676, 0.0f, static_cast<float>(kWidth));

            // Progress bar along top edge of caption strip
            const float progress = static_cast<float>(frame) / static_cast<float>(kTotalFrames - 1);
            g.setColour(hammondx::Palette::amberGlow);
            g.fillRect(0.0f, 676.0f, static_cast<float>(kWidth) * progress, 2.5f);

            // Scene Badge
            g.setColour(hammondx::Palette::amberGlow);
            g.setFont(juce::Font(juce::FontOptions(14.5f, juce::Font::bold)));
            g.drawText(cap->badge, 24, 682, 270, 32, juce::Justification::centredLeft);

            // Technical Feature Callout
            g.setColour(hammondx::Palette::ivoryText.withAlpha(0.92f));
            g.setFont(juce::Font(juce::FontOptions(13.0f, juce::Font::plain)));
            g.drawText(cap->subtitle, 295, 682, 740, 32, juce::Justification::centred);

            // Brand / Sample-Free Tag
            g.setColour(hammondx::Palette::brassGold.withAlpha(0.85f));
            g.setFont(juce::Font(juce::FontOptions(11.5f, juce::Font::bold)));
            g.drawText("100% SAMPLE-FREE DSP", kWidth - 210, 682, 186, 32, juce::Justification::centredRight);
        }

        // Stream raw RGB24 bytes directly to FFmpeg (use getPixelColour for guaranteed true RGB channel order!)
        juce::Image::BitmapData bmp(frameImg, juce::Image::BitmapData::readOnly);
        for (int y = 0; y < kHeight; ++y) {
            uint8_t* dst = rgbRow.data();
            for (int x = 0; x < kWidth; ++x) {
                const auto col = bmp.getPixelColour(x, y);
                dst[x * 3 + 0] = col.getRed();
                dst[x * 3 + 1] = col.getGreen();
                dst[x * 3 + 2] = col.getBlue();
            }
            std::fwrite(rgbRow.data(), 1, rgbRow.size(), ffmpegPipe);
        }

        if ((frame + 1) % 120 == 0 || frame + 1 == kTotalFrames) {
            std::cout << "  Rendered " << (frame + 1) << " / " << kTotalFrames << " frames\n";
        }
    }

    pclose(ffmpegPipe);

    // Write master 24-bit 48kHz stereo WAV
    writeWav24Stereo(outAudioPath, audioL, audioR, kSampleRate);
    std::cout << "Muxing final HD video + 320kbps AAC stereo audio -> " << outVideoPath << "\n";

    std::string muxCmd =
        "ffmpeg -y -loglevel error -i \"" + tempVideoOnly + "\" -i \"" + outAudioPath
        + "\" -c:v copy -c:a aac -b:a 320k -movflags +faststart \"" + outVideoPath + "\" && rm -f \""
        + tempVideoOnly + "\"";

    const int muxRet = std::system(muxCmd.c_str());
    if (muxRet != 0) {
        std::cerr << "FFmpeg muxing failed with code " << muxRet << "\n";
        return 1;
    }

    std::cout << "DONE! Created demo video: " << outVideoPath << "\n";
    return 0;
}
