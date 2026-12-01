#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_dsp/juce_dsp.h>
#include <juce_gui_extra/juce_gui_extra.h>

#include "PluginEditor.h"
#include "PluginProcessor.h"
#include "UI/RhodesLookAndFeel.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <iostream>
#include <memory>
#include <string>
#include <vector>

namespace {

constexpr int kWidth = 1920;
constexpr int kHeight = 1080;
constexpr int kFps = 60;
constexpr int kSampleRate = 48000;
constexpr int kSamplesPerFrame = kSampleRate / kFps; // Exact 800 samples/frame!
constexpr int kFftOrder = 11;                        // 2048-point FFT
constexpr int kFftSize = 1 << kFftOrder;

struct DemoEvent {
    int samplePos = 0;
    enum class Type { NoteOn, NoteOff, Sustain, Preset } type = Type::NoteOn;
    int data1 = 0;
    float data2 = 0.0f;
};

struct ActInfo {
    double startSec;
    double endSec;
    int presetIndex;
    const char* badge;
    const char* title;
    const char* subtitle;
};

int secToSamp(double sec) {
    return static_cast<int>(std::round(sec * static_cast<double>(kSampleRate)));
}

void addChord(std::vector<DemoEvent>& evs, double t0, double dur,
              const std::vector<int>& notes, float baseVel, double strumSec = 0.011) {
    for (size_t i = 0; i < notes.size(); ++i) {
        double dt = static_cast<double>(i) * strumSec;
        // Gentle velocity contour: root & top melody voice slightly emphasized
        float vMod = (i == 0) ? 0.03f : (i + 1 == notes.size() ? 0.07f : -0.02f);
        float vel = std::clamp(baseVel + vMod, 0.12f, 1.0f);
        evs.push_back({ secToSamp(t0 + dt), DemoEvent::Type::NoteOn, notes[i], vel });
        evs.push_back({ secToSamp(t0 + dur), DemoEvent::Type::NoteOff, notes[i], 0.0f });
    }
}

void addNote(std::vector<DemoEvent>& evs, double t0, double dur, int note, float vel) {
    evs.push_back({ secToSamp(t0), DemoEvent::Type::NoteOn, note, std::clamp(vel, 0.08f, 1.0f) });
    evs.push_back({ secToSamp(t0 + dur), DemoEvent::Type::NoteOff, note, 0.0f });
}

void addSustain(std::vector<DemoEvent>& evs, double t0, bool down) {
    evs.push_back({ secToSamp(t0), DemoEvent::Type::Sustain, 64, down ? 1.0f : 0.0f });
}

void addPreset(std::vector<DemoEvent>& evs, double t0, int presetIdx) {
    evs.push_back({ secToSamp(t0), DemoEvent::Type::Preset, presetIdx, 0.0f });
}

std::vector<ActInfo> getActs() {
    return {
        {  0.0,  9.5, 0, "ACT 1 / 5", "CLASSIC '75 SUITCASE",
           "Coupled Tine/Tonebar Resonator  |  Opto-LDR Stereo Vibrato  |  Suitcase 4x12 Cab" },
        {  9.5, 18.5, 1, "ACT 2 / 5", "MK I '73 FUNK BARK - VELOCITY DYNAMICS",
           "4x Oversampled Faraday Magnetic Pickup  |  pp Velvet to ff Asymmetric Growl" },
        { 18.5, 26.5, 2, "ACT 3 / 5", "NEO-SOUL BUTTER",
           "12AX7/6L6 Tube Warmth  |  Warm Studio Cab  |  Pillowy Extended Voicings" },
        { 26.5, 34.0, 3, "ACT 4 / 5", "DYNO-MY-PIANO '81",
           "6.2x Cantilever Bell & Glassy Chime  |  Mid-Scoop Preamp  |  Tri-Stereo BBD Chorus" },
        { 34.0, 43.0, 4, "ACT 5 / 5", "70s JAZZ FUSION PHASER",
           "6-Stage Optical Small Stone Phaser  |  Twin 2x12 Bite  |  FDN Studio Reverb" }
    };
}

std::vector<DemoEvent> buildMusicalScore() {
    std::vector<DemoEvent> evs;

    // =========================================================================
    // ACT 1 (0.0 - 9.5s): Classic '75 Suitcase — Soulful Jazz/Neo-Soul Intro
    // Progression: Fmaj9 -> Em7b5 -> A7#9 -> Dm9 -> G13 -> Cmaj9
    // =========================================================================
    addPreset(evs, 0.00, 0);
    addSustain(evs, 0.15, true);
    // Fmaj9
    addChord(evs, 0.25, 1.55, { 41, 52, 57, 60, 67 }, 0.56f, 0.016);
    addNote(evs, 0.95, 0.40, 69, 0.54f);
    addNote(evs, 1.35, 0.45, 72, 0.62f);

    // Em7b5 -> A7#9b13
    addSustain(evs, 1.88, false);
    addSustain(evs, 1.96, true);
    addChord(evs, 2.00, 1.10, { 40, 50, 55, 58, 64 }, 0.60f, 0.012);
    addSustain(evs, 3.16, false);
    addSustain(evs, 3.24, true);
    addChord(evs, 3.28, 1.25, { 33, 55, 61, 65, 72 }, 0.78f, 0.010);
    addNote(evs, 4.10, 0.40, 70, 0.66f);

    // Dm9 (expressive fill)
    addSustain(evs, 4.58, false);
    addSustain(evs, 4.66, true);
    addChord(evs, 4.70, 1.55, { 38, 53, 57, 60, 64 }, 0.64f, 0.014);
    addNote(evs, 5.42, 0.35, 67, 0.60f);
    addNote(evs, 5.76, 0.45, 69, 0.70f);

    // G13 -> Cmaj9 bloom
    addSustain(evs, 6.32, false);
    addSustain(evs, 6.40, true);
    addChord(evs, 6.44, 1.15, { 43, 53, 57, 59, 64 }, 0.74f, 0.011);
    addSustain(evs, 7.66, false);
    addSustain(evs, 7.74, true);
    addChord(evs, 7.78, 1.45, { 36, 48, 55, 59, 62, 64, 67 }, 0.58f, 0.018);
    addSustain(evs, 9.30, false);

    // =========================================================================
    // ACT 2 (9.5 - 18.5s): Mk I '73 Funk Bark — pp Velvet to ff Explosive Bark!
    // =========================================================================
    addPreset(evs, 9.50, 1);
    // Velocity demonstration on E minor 9: soft pp -> medium mf -> hard ff BARK!
    addSustain(evs, 9.60, true);
    addChord(evs, 9.75, 0.90, { 40, 55, 59, 62, 66 }, 0.24f, 0.010); // pp velvety
    addSustain(evs, 10.75, false);
    addSustain(evs, 10.82, true);
    addChord(evs, 10.88, 0.90, { 40, 55, 59, 62, 66 }, 0.62f, 0.008); // mf warm meat
    addSustain(evs, 11.88, false);
    addSustain(evs, 11.95, true);
    addChord(evs, 12.00, 1.00, { 40, 55, 59, 62, 66 }, 0.98f, 0.006); // ff EXPLOSIVE BARK!
    addSustain(evs, 13.08, false);

    // Greasy syncopated Herbie/Stevie funk riff (no sustain -> crisp felt dampers!)
    const double f0 = 13.25;
    addChord(evs, f0 + 0.00, 0.16, { 40, 55, 62, 66 }, 0.94f, 0.004);
    addNote (evs, f0 + 0.24, 0.12, 43, 0.72f);
    addChord(evs, f0 + 0.42, 0.22, { 45, 57, 64, 67 }, 0.96f, 0.005);
    addNote (evs, f0 + 0.74, 0.12, 47, 0.76f);
    addChord(evs, f0 + 0.92, 0.36, { 52, 59, 66, 69 }, 0.98f, 0.005);
    addNote (evs, f0 + 1.42, 0.14, 50, 0.84f);
    addNote (evs, f0 + 1.62, 0.14, 47, 0.80f);
    addChord(evs, f0 + 1.82, 0.18, { 45, 55, 61, 66 }, 0.95f, 0.005);
    addChord(evs, f0 + 2.12, 0.15, { 43, 53, 59, 64 }, 0.90f, 0.005);
    addChord(evs, f0 + 2.38, 0.22, { 40, 55, 59, 62, 66 }, 0.98f, 0.004);
    addNote (evs, f0 + 2.74, 0.14, 69, 0.88f);
    addNote (evs, f0 + 2.94, 0.14, 71, 0.94f);
    addChord(evs, f0 + 3.16, 0.20, { 38, 54, 57, 60, 64 }, 0.95f, 0.005);
    addSustain(evs, f0 + 3.48, true);
    addChord(evs, f0 + 3.52, 1.35, { 40, 52, 58, 62, 67, 71 }, 0.98f, 0.008);
    addSustain(evs, 18.30, false);

    // =========================================================================
    // ACT 3 (18.5 - 26.5s): Neo-Soul Butter — Lush Thick Extended Voicings
    // Progression: Bbmaj9 -> Am11 -> Abmaj13 -> Gm9 -> C13b9
    // =========================================================================
    addPreset(evs, 18.50, 2);
    addSustain(evs, 18.62, true);
    // Bbmaj9
    addChord(evs, 18.70, 1.50, { 34, 46, 53, 57, 60, 62 }, 0.56f, 0.018);
    addNote(evs, 19.65, 0.45, 65, 0.52f);

    // Am11
    addSustain(evs, 20.28, false);
    addSustain(evs, 20.36, true);
    addChord(evs, 20.42, 1.45, { 33, 48, 52, 55, 62, 64 }, 0.60f, 0.016);

    // Abmaj13
    addSustain(evs, 21.95, false);
    addSustain(evs, 22.02, true);
    addChord(evs, 22.08, 1.50, { 32, 48, 53, 55, 60, 63 }, 0.64f, 0.017);
    addNote(evs, 23.02, 0.50, 67, 0.58f);

    // Gm9 -> C13b9 warm resolution
    addSustain(evs, 23.68, false);
    addSustain(evs, 23.76, true);
    addChord(evs, 23.82, 1.10, { 31, 46, 53, 57, 60, 62 }, 0.58f, 0.015);
    addSustain(evs, 25.00, false);
    addSustain(evs, 25.08, true);
    addChord(evs, 25.14, 1.15, { 36, 46, 52, 57, 61, 64 }, 0.68f, 0.014);
    addSustain(evs, 26.35, false);

    // =========================================================================
    // ACT 4 (26.5 - 34.0s): Dyno-My-Piano '81 — Glassy 80s Bell & Tri-Stereo
    // Sparkling arpeggiated Eb maj9 -> Cm11 -> Abmaj9 -> Bb13sus4
    // =========================================================================
    addPreset(evs, 26.50, 3);
    addSustain(evs, 26.62, true);
    // Cascading bell arpeggio on Ebmaj9
    const std::vector<int> arp1 = { 39, 51, 58, 62, 65, 67, 70, 74, 79 };
    for (size_t i = 0; i < arp1.size(); ++i) {
        addNote(evs, 26.70 + static_cast<double>(i) * 0.125, 1.5, arp1[i], 0.62f + 0.03f * static_cast<float>(i));
    }

    // Cm11 glassy chord + high bell melody
    addSustain(evs, 28.45, false);
    addSustain(evs, 28.52, true);
    addChord(evs, 28.58, 1.45, { 36, 48, 55, 58, 62, 65 }, 0.72f, 0.014);
    addNote(evs, 29.10, 0.45, 79, 0.76f);
    addNote(evs, 29.48, 0.55, 77, 0.72f);
    addNote(evs, 29.85, 0.55, 74, 0.68f);

    // Abmaj9 shimmer
    addSustain(evs, 30.35, false);
    addSustain(evs, 30.42, true);
    addChord(evs, 30.48, 1.45, { 32, 44, 51, 55, 60, 63, 67 }, 0.70f, 0.016);
    addNote(evs, 31.30, 0.45, 75, 0.78f);
    addNote(evs, 31.68, 0.55, 79, 0.84f);

    // Bb13sus4 -> Ebmaj9 sparkling close
    addSustain(evs, 32.18, false);
    addSustain(evs, 32.25, true);
    addChord(evs, 32.30, 1.45, { 34, 46, 53, 56, 60, 63, 67, 72 }, 0.76f, 0.015);
    addSustain(evs, 33.85, false);

    // =========================================================================
    // ACT 5 (34.0 - 43.0s): 70s Jazz Fusion Phaser — Swirling Finale!
    // Cm11 -> F13 -> Abmaj9#11 -> G7alt -> Huge Cm9 Finale
    // =========================================================================
    addPreset(evs, 34.00, 4);
    addSustain(evs, 34.12, true);
    addChord(evs, 34.20, 1.45, { 36, 51, 55, 58, 62, 65 }, 0.84f, 0.010);
    addNote(evs, 35.05, 0.30, 67, 0.80f);
    addNote(evs, 35.38, 0.35, 70, 0.86f);

    addSustain(evs, 35.75, false);
    addSustain(evs, 35.82, true);
    addChord(evs, 35.88, 1.40, { 41, 51, 55, 57, 62, 67 }, 0.88f, 0.010);
    addNote(evs, 36.85, 0.40, 72, 0.90f);

    addSustain(evs, 37.35, false);
    addSustain(evs, 37.42, true);
    addChord(evs, 37.48, 1.40, { 32, 48, 55, 58, 62, 67 }, 0.82f, 0.012);

    addSustain(evs, 38.95, false);
    addSustain(evs, 39.02, true);
    addChord(evs, 39.08, 1.15, { 31, 47, 53, 56, 61, 63 }, 0.92f, 0.010);

    // Grand finale sustained Cm9 chord blooming into phaser + reverb tail
    addSustain(evs, 40.32, false);
    addSustain(evs, 40.40, true);
    addChord(evs, 40.46, 2.10, { 36, 48, 55, 58, 62, 67, 74 }, 0.86f, 0.018);
    addSustain(evs, 42.65, false);

    std::sort(evs.begin(), evs.end(), [](const DemoEvent& a, const DemoEvent& b) {
        return a.samplePos < b.samplePos;
    });
    return evs;
}

bool writeWavStereo16(const std::string& path, const std::vector<float>& L, const std::vector<float>& R, int sr) {
    juce::File f(path);
    f.deleteFile();
    std::unique_ptr<juce::FileOutputStream> stream(f.createOutputStream());
    if (!stream) return false;

    juce::WavAudioFormat wav;
    std::unique_ptr<juce::OutputStream> outStream(std::move(stream));
    auto writer = wav.createWriterFor(
        outStream,
        juce::AudioFormatWriterOptions{}
            .withSampleRate(static_cast<double>(sr))
            .withNumChannels(2)
            .withBitsPerSample(16));
    if (!writer) return false;

    const int total = static_cast<int>(L.size());
    juce::AudioBuffer<float> buf(2, total);
    std::copy(L.begin(), L.end(), buf.getWritePointer(0));
    std::copy(R.begin(), R.end(), buf.getWritePointer(1));
    return writer->writeFromAudioSampleBuffer(buf, 0, total);
}

// Compute 64 log-spaced spectrum bars (40 Hz .. 10 kHz) smoothly decayed
void updateSpectrumBars(const std::array<float, kFftSize>& ring, int ringPos,
                        juce::dsp::FFT& fft,
                        std::array<float, 64>& smoothedBars) {
    alignas(16) std::array<float, kFftSize * 2> fftData{};
    for (int i = 0; i < kFftSize; ++i) {
        float win = 0.5f * (1.0f - std::cos(2.0f * juce::MathConstants<float>::pi * static_cast<float>(i) / static_cast<float>(kFftSize - 1)));
        int idx = (ringPos + i) & (kFftSize - 1);
        fftData[static_cast<size_t>(i)] = ring[static_cast<size_t>(idx)] * win;
    }
    fft.performFrequencyOnlyForwardTransform(fftData.data());

    const float minF = 38.0f;
    const float maxF = 9800.0f;
    const float binHz = static_cast<float>(kSampleRate) / static_cast<float>(kFftSize);

    for (int b = 0; b < 64; ++b) {
        float t0 = static_cast<float>(b) / 64.0f;
        float t1 = static_cast<float>(b + 1) / 64.0f;
        float f0 = minF * std::pow(maxF / minF, t0);
        float f1 = minF * std::pow(maxF / minF, t1);
        int k0 = std::clamp(static_cast<int>(std::floor(f0 / binHz)), 1, kFftSize / 2 - 1);
        int k1 = std::clamp(static_cast<int>(std::ceil(f1 / binHz)), k0, kFftSize / 2 - 1);

        float mag = 0.0f;
        for (int k = k0; k <= k1; ++k) {
            mag = std::max(mag, fftData[static_cast<size_t>(k)]);
        }
        mag /= (static_cast<float>(kFftSize) * 0.25f);
        float db = 20.0f * std::log10(std::max(mag, 1e-6f));
        float norm = juce::jlimit(0.0f, 1.0f, (db + 64.0f) / 60.0f);

        // Fast attack, smooth phosphor decay
        if (norm > smoothedBars[static_cast<size_t>(b)]) {
            smoothedBars[static_cast<size_t>(b)] = 0.65f * norm + 0.35f * smoothedBars[static_cast<size_t>(b)];
        } else {
            smoothedBars[static_cast<size_t>(b)] = 0.84f * smoothedBars[static_cast<size_t>(b)] + 0.16f * norm;
        }
    }
}

void drawStudioCanvas(juce::Graphics& g,
                      const juce::Image& pluginImg,
                      const ActInfo& act,
                      double timeSec,
                      double totalSec,
                      const std::array<float, 64>& specBars,
                      float peakLevel,
                      float lampL,
                      float lampR,
                      float voicingNorm,
                      float barkNorm) {
    using namespace rhodex::ui;

    // 1. Deep studio background with warm reactive amber stage glow
    g.fillAll(juce::Colour(0xFF0A0B0E));
    {
        float glowAlpha = 0.08f + 0.14f * std::clamp(peakLevel * 1.4f, 0.0f, 1.0f);
        juce::ColourGradient rad(juce::Colour(Palette::kAmber).withAlpha(glowAlpha),
                                 static_cast<float>(kWidth) * 0.5f, static_cast<float>(kHeight) * 0.48f,
                                 juce::Colours::transparentBlack,
                                 static_cast<float>(kWidth) * 0.5f, 0.0f, true);
        g.setGradientFill(rad);
        g.fillAll();

        // Subtle reactive left/right Suitcase lamp studio edge washes
        juce::ColourGradient leftWash(juce::Colour(Palette::kAmber).withAlpha(0.05f * lampL),
                                      0.0f, static_cast<float>(kHeight) * 0.5f,
                                      juce::Colours::transparentBlack,
                                      420.0f, static_cast<float>(kHeight) * 0.5f, false);
        g.setGradientFill(leftWash);
        g.fillRect(0, 0, 420, kHeight);

        juce::ColourGradient rightWash(juce::Colour(Palette::kAmber).withAlpha(0.05f * lampR),
                                       static_cast<float>(kWidth), static_cast<float>(kHeight) * 0.5f,
                                       juce::Colours::transparentBlack,
                                       static_cast<float>(kWidth) - 420.0f, static_cast<float>(kHeight) * 0.5f, false);
        g.setGradientFill(rightWash);
        g.fillRect(kWidth - 420, 0, 420, kHeight);
    }

    // 2. Top Cinema Banner (y = 18..96)
    const int contentW = 1480;
    const int contentX = (kWidth - contentW) / 2;
    {
        // Smooth fade-in on each act change
        double actElapsed = timeSec - act.startSec;
        float textAlpha = static_cast<float>(std::clamp(actElapsed / 0.35, 0.0, 1.0));

        // Left: Brand + "100% SAMPLE-FREE PHYSICAL MODELING"
        g.setColour(juce::Colour(Palette::kAmber));
        g.fillRoundedRectangle(static_cast<float>(contentX), 26.0f, 5.0f, 52.0f, 2.5f);

        g.setColour(juce::Colour(Palette::kIvory));
        g.setFont(juce::FontOptions(32.0f, juce::Font::bold));
        g.drawText("RHODEX", contentX + 18, 22, 180, 34, juce::Justification::centredLeft);

        g.setColour(juce::Colour(Palette::kMutedText));
        g.setFont(juce::FontOptions(12.5f, juce::Font::bold));
        g.drawText("JUCE C++20 PHYSICAL-MODELING RHODES  |  ZERO SAMPLES",
                   contentX + 18, 56, 460, 20, juce::Justification::centredLeft);

        // Right: Current Act Callout Badge + Title + Subtitle
        auto pill = juce::Rectangle<float>(static_cast<float>(contentX + contentW - 106), 24.0f, 106.0f, 22.0f);
        g.setColour(juce::Colour(Palette::kAmber).withAlpha(0.18f * textAlpha));
        g.fillRoundedRectangle(pill, 4.0f);
        g.setColour(juce::Colour(Palette::kAmber).withAlpha(0.85f * textAlpha));
        g.drawRoundedRectangle(pill, 4.0f, 1.0f);
        g.setFont(juce::FontOptions(11.5f, juce::Font::bold));
        g.drawText(act.badge, pill, juce::Justification::centred);

        g.setColour(juce::Colour(Palette::kIvory).withAlpha(textAlpha));
        g.setFont(juce::FontOptions(24.0f, juce::Font::bold));
        g.drawText(act.title, contentX + 490, 20, contentW - 608, 30, juce::Justification::centredRight);

        g.setColour(juce::Colour(Palette::kAmberGlow).withAlpha(0.82f * textAlpha));
        g.setFont(juce::FontOptions(13.0f, juce::Font::plain));
        g.drawText(act.subtitle, contentX + 490, 54, contentW - 490, 22, juce::Justification::centredRight);
    }

    // 3. Center Hero: Actual Live JUCE Plugin Snapshot (1060x660 scaled cleanly to 1280x797)
    const int plugW = 1280;
    const int plugH = static_cast<int>(std::round(660.0 * (static_cast<double>(plugW) / 1060.0))); // 797 px
    const int plugX = (kWidth - plugW) / 2;
    const int plugY = 98;
    {
        // Soft drop shadow
        for (int s = 12; s >= 2; s -= 2) {
            g.setColour(juce::Colours::black.withAlpha(0.06f));
            g.fillRoundedRectangle(static_cast<float>(plugX - s), static_cast<float>(plugY - s + 8),
                                   static_cast<float>(plugW + s * 2), static_cast<float>(plugH + s * 2), 14.0f);
        }
        g.setOpacity(1.0f);
        g.setImageResamplingQuality(juce::Graphics::highResamplingQuality);
        g.drawImage(pluginImg, plugX, plugY, plugW, plugH, 0, 0, pluginImg.getWidth(), pluginImg.getHeight());
        g.setColour(juce::Colour(Palette::kAmber).withAlpha(0.26f));
        g.drawRoundedRectangle(static_cast<float>(plugX), static_cast<float>(plugY),
                               static_cast<float>(plugW), static_cast<float>(plugH), 10.0f, 1.4f);
    }

    // 4. Bottom Telemetry Deck (y = 910..1046): Live FFT Bark/Bell Analyzer + Tine/Magnet Physics Diagram
    const auto deckRect = juce::Rectangle<float>(static_cast<float>(plugX), 912.0f, static_cast<float>(plugW), 132.0f);
    {
        // Left 68%: Log-Frequency Harmonic Spectrum Analyzer (40 Hz .. 10 kHz)
        auto specCard = deckRect.withWidth(deckRect.getWidth() * 0.675f);
        g.setColour(juce::Colour(0xFF131418));
        g.fillRoundedRectangle(specCard, 8.0f);
        g.setColour(juce::Colour(Palette::kPanelBorder));
        g.drawRoundedRectangle(specCard, 8.0f, 1.0f);

        g.setColour(juce::Colour(Palette::kAmber));
        g.setFont(juce::FontOptions(11.5f, juce::Font::bold));
        g.drawText("REAL-TIME HARMONIC SPECTRUM  (FUNDAMENTAL  |  2nd-5th MAGNETIC BARK  |  6.2x TINE BELL)",
                   specCard.reduced(14.0f, 7.0f).withHeight(16.0f), juce::Justification::centredLeft);

        auto barsArea = specCard.reduced(14.0f, 10.0f).withTrimmedTop(20.0f).withTrimmedBottom(14.0f);
        const float bw = barsArea.getWidth() / 64.0f;
        for (int b = 0; b < 64; ++b) {
            float v = specBars[static_cast<size_t>(b)];
            float bh = std::max(2.0f, v * barsArea.getHeight());
            float bx = barsArea.getX() + static_cast<float>(b) * bw + 1.2f;
            float by = barsArea.getBottom() - bh;

            // Color bands subtly: warm gold low/fundamental, fiery amber midrange bark, bright ivory-gold high bell!
            juce::Colour barCol = (b < 20) ? juce::Colour(0xFFE89832)
                                : (b < 44) ? juce::Colour(0xFFF6B94D)
                                           : juce::Colour(0xFFFFDF9B);
            g.setColour(barCol.withAlpha(0.25f + 0.75f * v));
            g.fillRoundedRectangle(bx, by, std::max(2.0f, bw - 2.8f), bh, 1.6f);
        }

        // Frequency markers along bottom
        g.setColour(juce::Colour(Palette::kMutedText));
        g.setFont(juce::FontOptions(10.0f, juce::Font::plain));
        const std::array<std::pair<float, const char*>, 6> marks = {{
            { 0.02f, "50 Hz" }, { 0.22f, "150 Hz" }, { 0.44f, "500 Hz" },
            { 0.64f, "1.5 kHz" }, { 0.81f, "4 kHz" }, { 0.94f, "9 kHz" }
        }};
        for (const auto& [pos, txt] : marks) {
            g.drawText(txt,
                       juce::Rectangle<float>(barsArea.getX() + pos * barsArea.getWidth() - 22.0f,
                                              specCard.getBottom() - 18.0f, 52.0f, 14.0f),
                       juce::Justification::centred);
        }

        // Right 31%: Live Tine & Alnico Magnetic Pickup Physics Diagram
        auto physCard = deckRect.withLeft(specCard.getRight() + 14.0f);
        g.setColour(juce::Colour(0xFF131418));
        g.fillRoundedRectangle(physCard, 8.0f);
        g.setColour(juce::Colour(Palette::kPanelBorder));
        g.drawRoundedRectangle(physCard, 8.0f, 1.0f);

        g.setColour(juce::Colour(Palette::kAmber));
        g.setFont(juce::FontOptions(11.5f, juce::Font::bold));
        g.drawText("TINE & MAGNETIC PICKUP PHYSICS",
                   physCard.reduced(14.0f, 7.0f).withHeight(16.0f), juce::Justification::centredLeft);

        auto diag = physCard.reduced(16.0f, 10.0f).withTrimmedTop(22.0f);
        const float midY = diag.getCentreY() + 2.0f;

        // Magnetic pole piece on right
        const float gapPx = 12.0f + (1.0f - barkNorm) * 24.0f;
        const float tineEndX = diag.getRight() - 78.0f - gapPx;
        const float poleX = tineEndX + gapPx;

        // Glowing magnetic flux field rings around pole piece
        for (int r = 3; r >= 1; --r) {
            float rad = 14.0f * static_cast<float>(r) + peakLevel * 12.0f;
            g.setColour(juce::Colour(Palette::kAmber).withAlpha(0.06f * static_cast<float>(4 - r) * (0.6f + peakLevel)));
            g.fillEllipse(poleX - rad * 0.55f, midY - rad * 0.7f, rad * 1.1f, rad * 1.4f);
        }

        // Pickup coil + Alnico pole piece
        g.setColour(juce::Colour(0xFF7D4822));
        g.fillRoundedRectangle(poleX + 12.0f, midY - 22.0f, 44.0f, 44.0f, 4.0f);
        g.setColour(juce::Colour(Palette::kChromeMid));
        g.fillRoundedRectangle(poleX, midY - 7.0f, 22.0f, 14.0f, 2.0f);

        // Vibrating cantilevered steel tine (amplitude scales with live peakLevel!)
        const float yOffset = (voicingNorm - 0.5f) * 18.0f;
        const float vibAmp = std::clamp(peakLevel * 28.0f, 0.5f, 24.0f);
        const float vibY = std::sin(static_cast<float>(timeSec) * 58.0f) * vibAmp;
        const float tipY = midY - yOffset + vibY;

        // Tine motion blur envelope
        if (vibAmp > 3.0f) {
            juce::Path blur;
            blur.startNewSubPath(diag.getX() + 10.0f, midY - yOffset);
            blur.lineTo(tineEndX, midY - yOffset - vibAmp);
            blur.lineTo(tineEndX, midY - yOffset + vibAmp);
            blur.closeSubPath();
            g.setColour(juce::Colour(Palette::kAmberGlow).withAlpha(0.14f));
            g.fillPath(blur);
        }

        // Clamped tine base block
        g.setColour(juce::Colour(0xFF424652));
        g.fillRoundedRectangle(diag.getX(), midY - 14.0f, 18.0f, 28.0f, 3.0f);

        // Bending steel tine spline
        juce::Path tinePath;
        tinePath.startNewSubPath(diag.getX() + 16.0f, midY - yOffset);
        tinePath.quadraticTo((diag.getX() + 16.0f + tineEndX) * 0.5f, midY - yOffset + vibY * 0.28f,
                             tineEndX, tipY);
        g.setColour(juce::Colour(Palette::kChromeLight));
        g.strokePath(tinePath, juce::PathStrokeType(3.0f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

        // Tuning spring collar on tine
        float springX = diag.getX() + (tineEndX - diag.getX()) * 0.56f;
        float springY = midY - yOffset + vibY * 0.36f;
        g.setColour(juce::Colour(Palette::kAmber));
        g.fillRoundedRectangle(springX - 6.0f, springY - 4.5f, 12.0f, 9.0f, 2.0f);

        g.setColour(juce::Colour(Palette::kMutedText));
        g.setFont(juce::FontOptions(9.5f, juce::Font::bold));
        g.drawText("STEEL TINE", juce::Rectangle<float>(diag.getX() + 24.0f, physCard.getBottom() - 18.0f, 80.0f, 14.0f),
                   juce::Justification::centredLeft);
        g.drawText("ALNICO COIL", juce::Rectangle<float>(poleX - 6.0f, physCard.getBottom() - 18.0f, 80.0f, 14.0f),
                   juce::Justification::centredLeft);
    }

    // 5. Sleek Bottom Timeline Progress Bar (y = 1060)
    {
        float prog = static_cast<float>(std::clamp(timeSec / std::max(0.01, totalSec), 0.0, 1.0));
        auto bar = juce::Rectangle<float>(static_cast<float>(plugX), 1058.0f, static_cast<float>(plugW), 4.0f);
        g.setColour(juce::Colour(0xFF20222A));
        g.fillRoundedRectangle(bar, 2.0f);
        g.setColour(juce::Colour(Palette::kAmber));
        g.fillRoundedRectangle(bar.withWidth(bar.getWidth() * prog), 2.0f);
    }
}

} // namespace

int main(int argc, char** argv) {
    juce::ScopedJuceInitialiser_GUI juceInit;

    const std::string outMp4 = (argc > 1) ? argv[1] : "rhodex_demo.mp4";
    const std::string outWav = (argc > 2) ? argv[2] : "renders/rhodex_demo_audio.wav";
    std::filesystem::create_directories(std::filesystem::path(outWav).parent_path());

    const auto acts = getActs();
    const double totalDurationSec = acts.back().endSec;
    const int totalFrames = static_cast<int>(std::round(totalDurationSec * static_cast<double>(kFps)));
    const int totalSamples = totalFrames * kSamplesPerFrame;

    auto events = buildMusicalScore();

    // Instantiate real JUCE AudioProcessor & AudioProcessorEditor offscreen
    auto processor = std::make_unique<RhodexAudioProcessor>();
    processor->prepareToPlay(static_cast<double>(kSampleRate), kSamplesPerFrame);

    std::unique_ptr<juce::AudioProcessorEditor> baseEditor(processor->createEditor());
    auto* editor = dynamic_cast<RhodexAudioProcessorEditor*>(baseEditor.get());
    if (!editor) {
        std::cerr << "Failed to create RhodexAudioProcessorEditor\n";
        return 1;
    }
    editor->setBounds(0, 0, editor->getWidth(), editor->getHeight());

    // Phase 1: Render exact audio + stream raw 1080p 60fps RGB frames directly into ffmpeg!
    // Wait: we first write the lossless WAV AND pipe video to a temp video stream, or pipe video
    // into ffmpeg and then mux with the exact WAV so A/V sync is 100.00% sample-accurate!
    const std::string tempVideoPath = outMp4 + ".video_only.mp4";
    const std::string ffmpegVideoCmd =
        "ffmpeg -y -hide_banner -loglevel error "
        "-f rawvideo -pix_fmt rgb24 -s 1920x1080 -r 60 -i - "
        "-c:v libx264 -preset medium -crf 18 -pix_fmt yuv420p -movflags +faststart "
        "\"" + tempVideoPath + "\"";

    FILE* ffmpegPipe = popen(ffmpegVideoCmd.c_str(), "w");
    if (!ffmpegPipe) {
        std::cerr << "Failed to launch ffmpeg pipe\n";
        return 1;
    }

    std::vector<float> audioL(static_cast<size_t>(totalSamples), 0.0f);
    std::vector<float> audioR(static_cast<size_t>(totalSamples), 0.0f);
    std::vector<uint8_t> rgbRowBuf(static_cast<size_t>(kWidth * kHeight * 3));

    juce::Image pluginSnapshot(juce::Image::RGB, editor->getWidth(), editor->getHeight(), true);
    juce::Image frameImg(juce::Image::RGB, kWidth, kHeight, true);

    juce::dsp::FFT fft(kFftOrder);
    std::array<float, kFftSize> fftRing{};
    int fftRingPos = 0;
    std::array<float, 64> specBars{};

    juce::AudioBuffer<float> blockBuf(2, kSamplesPerFrame);
    size_t evIdx = 0;
    size_t actIdx = 0;

    std::cout << "Rendering " << totalFrames << " frames (" << totalDurationSec << "s @ 1080p60)...\n";

    for (int frame = 0; frame < totalFrames; ++frame) {
        const int frameStartSample = frame * kSamplesPerFrame;
        const int frameEndSample = frameStartSample + kSamplesPerFrame;
        const double timeSec = static_cast<double>(frame) / static_cast<double>(kFps);

        while (actIdx + 1 < acts.size() && timeSec >= acts[actIdx + 1].startSec) {
            ++actIdx;
        }

        juce::MidiBuffer midi;
        bool hadUiStateChange = false;

        while (evIdx < events.size() && events[evIdx].samplePos < frameEndSample) {
            const auto& ev = events[evIdx++];
            int offset = std::clamp(ev.samplePos - frameStartSample, 0, kSamplesPerFrame - 1);
            if (ev.type == DemoEvent::Type::Preset) {
                processor->loadFactoryPreset(ev.data1);
                hadUiStateChange = true;
            } else if (ev.type == DemoEvent::Type::NoteOn) {
                midi.addEvent(juce::MidiMessage::noteOn(1, ev.data1, ev.data2), offset);
                hadUiStateChange = true;
            } else if (ev.type == DemoEvent::Type::NoteOff) {
                midi.addEvent(juce::MidiMessage::noteOff(1, ev.data1, 0.0f), offset);
                hadUiStateChange = true;
            } else if (ev.type == DemoEvent::Type::Sustain) {
                midi.addEvent(juce::MidiMessage::controllerEvent(1, 64, ev.data2 >= 0.5f ? 127 : 0), offset);
                hadUiStateChange = true;
            }
        }

        // Process exact audio block for this frame
        blockBuf.clear();
        processor->processBlock(blockBuf, midi);

        const float* pL = blockBuf.getReadPointer(0);
        const float* pR = blockBuf.getReadPointer(1);
        for (int s = 0; s < kSamplesPerFrame; ++s) {
            audioL[static_cast<size_t>(frameStartSample + s)] = pL[s];
            audioR[static_cast<size_t>(frameStartSample + s)] = pR[s];
            fftRing[static_cast<size_t>(fftRingPos)] = 0.5f * (pL[s] + pR[s]);
            fftRingPos = (fftRingPos + 1) & (kFftSize - 1);
        }

        // Let JUCE APVTS attachments & MidiKeyboardState sync synchronously when events happen
        if (hadUiStateChange || frame == 0) {
            juce::MessageManager::getInstance()->runDispatchLoopUntil(1);
        }

        editor->updateVisualsNow();

        // Render live plugin UI into pluginSnapshot
        {
            juce::Graphics pg(pluginSnapshot);
            editor->paintEntireComponent(pg, false);
        }

        // Update real-time FFT spectrum bars
        updateSpectrumBars(fftRing, fftRingPos, fft, specBars);

        // Read current voicing & bark for physics diagram
        float voicingVal = processor->getAPVTS().getRawParameterValue("voicing")->load();
        float barkVal    = processor->getAPVTS().getRawParameterValue("bark")->load();
        float peakLvl    = std::max(processor->getPeakL(), processor->getPeakR());

        // Compose full 1920x1080 studio showcase frame
        {
            juce::Graphics fg(frameImg);
            drawStudioCanvas(fg, pluginSnapshot, acts[actIdx], timeSec, totalDurationSec,
                             specBars, peakLvl, processor->getLampL(), processor->getLampR(),
                             voicingVal, barkVal);
        }

        // Extract RGB24 bytes from juce::Image (CoreGraphics RGB is 32-bit BGRx/RGBx per pixel)
        juce::Image::BitmapData bmp(frameImg, juce::Image::BitmapData::readOnly);
        uint8_t* dst = rgbRowBuf.data();
        for (int y = 0; y < kHeight; ++y) {
            const uint8_t* row = bmp.getLinePointer(y);
            for (int x = 0; x < kWidth; ++x) {
                const auto px = bmp.getPixelColour(x, y);
                *dst++ = px.getRed();
                *dst++ = px.getGreen();
                *dst++ = px.getBlue();
                (void)row;
            }
        }

        fwrite(rgbRowBuf.data(), 1, rgbRowBuf.size(), ffmpegPipe);

        if ((frame + 1) % 300 == 0 || frame + 1 == totalFrames) {
            std::cout << "  Progress: " << (frame + 1) << " / " << totalFrames
                      << " frames (" << static_cast<int>(100.0 * (frame + 1) / totalFrames) << "%)\n" << std::flush;
        }
    }

    int pipeStatus = pclose(ffmpegPipe);
    if (pipeStatus != 0) {
        std::cerr << "ffmpeg video encoding failed with status " << pipeStatus << "\n";
        return 1;
    }

    // Write master stereo 48kHz WAV
    if (!writeWavStereo16(outWav, audioL, audioR, kSampleRate)) {
        std::cerr << "Failed to write master WAV: " << outWav << "\n";
        return 1;
    }

    // Mux video + high-bitrate AAC audio into final MP4
    const std::string muxCmd =
        "ffmpeg -y -hide_banner -loglevel error "
        "-i \"" + tempVideoPath + "\" -i \"" + outWav + "\" "
        "-c:v copy -c:a aac -b:a 320k -ar 48000 -shortest -movflags +faststart "
        "\"" + outMp4 + "\"";
    int muxStatus = std::system(muxCmd.c_str());
    std::filesystem::remove(tempVideoPath);

    if (muxStatus != 0) {
        std::cerr << "ffmpeg mux failed with status " << muxStatus << "\n";
        return 1;
    }

    std::cout << "Successfully created demo video: " << outMp4 << "\n";
    return 0;
}
