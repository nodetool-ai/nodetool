#include <juce_core/juce_core.h>
#include <juce_events/juce_events.h>
#include <juce_graphics/juce_graphics.h>
#include <juce_gui_basics/juce_gui_basics.h>
#include <juce_audio_formats/juce_audio_formats.h>
#include "PluginProcessor.h"
#include "PluginEditor.h"
#include "OrchestralStrings.h"
#include <cmath>
#include <cstdio>
#include <iostream>
#include <vector>
#include <array>
#include <algorithm>

namespace
{
    constexpr int kWidth = 1920;
    constexpr int kHeight = 1080;
    constexpr int kFps = 30;
    constexpr double kSampleRate = 48000.0;
    constexpr int kSamplesPerFrame = static_cast<int>(kSampleRate / kFps); // 1600 samples exact
    constexpr double kTotalDurationSec = 36.5;
    constexpr int kTotalFrames = static_cast<int>(kTotalDurationSec * kFps); // 1095 frames

    inline float smoothstep(float e0, float e1, float x) noexcept
    {
        const float t = std::clamp((x - e0) / std::max(1e-5f, e1 - e0), 0.0f, 1.0f);
        return t * t * (3.0f - 2.0f * t);
    }

    inline float lerp(float a, float b, float t) noexcept
    {
        return a + (b - a) * std::clamp(t, 0.0f, 1.0f);
    }

    struct DustParticle
    {
        float x, y, vx, vy, radius, alpha, hueMix, phase;
    };

    struct MidiEventSpec
    {
        double timeSec;
        int engineIdx; // 0 = Main A, 1 = Layer B (overlap for seamless tails)
        bool isNoteOn;
        int note;
        float velocity;
    };

    void setRawParam(strata::StrataAudioProcessor& proc, const char* id, float rawValue)
    {
        if (auto* p = proc.getAPVTS().getParameter(id))
            p->setValueNotifyingHost(std::clamp(p->convertTo0to1(rawValue), 0.0f, 1.0f));
    }

    void drawTrackedText(juce::Graphics& g, const juce::String& text,
                         juce::Rectangle<float> area, float fontSize,
                         float trackingPx, const juce::String& style,
                         juce::Colour colour)
    {
        const juce::Font font(juce::FontOptions(fontSize).withStyle(style));
        g.setFont(font);
        g.setColour(colour);

        float totalW = 0.0f;
        for (int i = 0; i < text.length(); ++i)
        {
            totalW += juce::GlyphArrangement::getStringWidth(font, text.substring(i, i + 1));
            if (i + 1 < text.length())
                totalW += trackingPx;
        }

        float curX = area.getCentreX() - totalW * 0.5f;
        const float baselineY = area.getCentreY() + fontSize * 0.34f;
        for (int i = 0; i < text.length(); ++i)
        {
            const juce::String ch = text.substring(i, i + 1);
            const float cw = juce::GlyphArrangement::getStringWidth(font, ch);
            g.drawSingleLineText(ch, static_cast<int>(std::round(curX)), static_cast<int>(std::round(baselineY)));
            curX += cw + trackingPx;
        }
    }

    void drawAtmosphericBackdrop(juce::Graphics& g, const std::vector<DustParticle>& dust,
                                 float timeSec, float warmthEnergy)
    {
        // Deep obsidian cinematic vignette backdrop
        juce::ColourGradient bg(juce::Colour(0xFF0E131D).interpolatedWith(juce::Colour(0xFF151924), warmthEnergy * 0.5f),
                                kWidth * 0.5f, kHeight * 0.38f,
                                juce::Colour(0xFF040508),
                                kWidth * 0.5f, static_cast<float>(kHeight), true);
        g.setGradientFill(bg);
        g.fillRect(0, 0, kWidth, kHeight);

        // Subtle warm golden & glacial cyan ambient volumetric light pools
        const float driftX = std::sin(timeSec * 0.25f) * 140.0f;
        const float driftY = std::cos(timeSec * 0.19f) * 60.0f;

        juce::ColourGradient goldGlow(juce::Colour(0xFFDDA968).withAlpha(0.065f + warmthEnergy * 0.045f),
                                      kWidth * 0.34f + driftX, kHeight * 0.42f + driftY,
                                      juce::Colours::transparentBlack,
                                      kWidth * 0.34f + driftX + 520.0f, kHeight * 0.42f + driftY + 420.0f, true);
        g.setGradientFill(goldGlow);
        g.fillRect(0, 0, kWidth, kHeight);

        juce::ColourGradient cyanGlow(juce::Colour(0xFF6BA8CE).withAlpha(0.055f + (1.0f - warmthEnergy) * 0.04f),
                                      kWidth * 0.68f - driftX * 0.8f, kHeight * 0.56f - driftY,
                                      juce::Colours::transparentBlack,
                                      kWidth * 0.68f - driftX * 0.8f + 540.0f, kHeight * 0.56f - driftY + 440.0f, true);
        g.setGradientFill(cyanGlow);
        g.fillRect(0, 0, kWidth, kHeight);

        // Drifting luminous bokeh dust particles
        for (const auto& p : dust)
        {
            const float px = std::fmod(p.x + p.vx * timeSec + kWidth * 4.0f, static_cast<float>(kWidth));
            const float py = std::fmod(p.y + p.vy * timeSec + kHeight * 4.0f, static_cast<float>(kHeight));
            const float twinkle = 0.55f + 0.45f * std::sin(timeSec * 1.4f + p.phase);
            const auto col = juce::Colour(0xFFDDA968).interpolatedWith(juce::Colour(0xFF6BA8CE), p.hueMix);

            const float r = p.radius * (0.85f + 0.3f * twinkle);
            g.setColour(col.withAlpha(p.alpha * twinkle * 0.22f));
            g.fillEllipse(px - r * 3.0f, py - r * 3.0f, r * 6.0f, r * 6.0f);
            g.setColour(col.withAlpha(p.alpha * twinkle));
            g.fillEllipse(px - r, py - r, r * 2.0f, r * 2.0f);
        }
    }

    void drawEditorialLowerThird(juce::Graphics& g, const juce::String& indexNum,
                                 const juce::String& headline, const juce::String& subtitle,
                                 float alpha)
    {
        if (alpha <= 0.005f) return;

        // Subtle bottom gradient scrim for crystal legibility
        juce::ColourGradient scrim(juce::Colours::transparentBlack, 0.0f, kHeight - 175.0f,
                                   juce::Colour(0xFF040508).withAlpha(0.84f * alpha), 0.0f, static_cast<float>(kHeight), false);
        g.setGradientFill(scrim);
        g.fillRect(0, kHeight - 175, kWidth, 175);

        const float y = static_cast<float>(kHeight) - 102.0f;
        const float x = 86.0f;

        // Accent hairline vertical bar
        g.setColour(juce::Colour(0xFFDDA968).withAlpha(0.92f * alpha));
        g.fillRect(x, y - 3.0f, 2.5f, 36.0f);

        // Index number
        g.setFont(juce::FontOptions(13.0f).withStyle("Bold"));
        g.setColour(juce::Colour(0xFFDDA968).withAlpha(0.95f * alpha));
        g.drawSingleLineText(indexNum, static_cast<int>(x + 16.0f), static_cast<int>(y + 12.0f));

        // Headline
        g.setFont(juce::FontOptions(17.5f).withStyle("Bold"));
        g.setColour(juce::Colour(0xFFEAEFF7).withAlpha(0.96f * alpha));
        g.drawSingleLineText(headline, static_cast<int>(x + 48.0f), static_cast<int>(y + 12.0f));

        // Subtitle
        g.setFont(juce::FontOptions(12.5f));
        g.setColour(juce::Colour(0xFF9BA5B9).withAlpha(0.92f * alpha));
        g.drawSingleLineText(subtitle, static_cast<int>(x + 48.0f), static_cast<int>(y + 32.0f));

        // Right-side brand bug
        g.setFont(juce::FontOptions(12.0f).withStyle("Bold"));
        g.setColour(juce::Colour(0xFF7A8499).withAlpha(0.80f * alpha));
        g.drawText("S T R A T A   //   J U C E", kWidth - 320, static_cast<int>(y + 6.0f), 234, 20,
                   juce::Justification::centredRight);
    }

    void drawLetterboxBars(juce::Graphics& g, float barHeight)
    {
        if (barHeight <= 0.5f) return;
        g.setColour(juce::Colour(0xFF030407));
        g.fillRect(0.0f, 0.0f, static_cast<float>(kWidth), barHeight);
        g.fillRect(0.0f, static_cast<float>(kHeight) - barHeight, static_cast<float>(kWidth), barHeight);
        g.setColour(juce::Colour(0xFF202736).withAlpha(0.45f));
        g.drawHorizontalLine(static_cast<int>(barHeight), 0.0f, static_cast<float>(kWidth));
        g.drawHorizontalLine(static_cast<int>(kHeight - barHeight), 0.0f, static_cast<float>(kWidth));
    }

    void drawPluginCardWithShadow(juce::Graphics& g, const juce::Image& pluginImg,
                                  juce::Rectangle<float> destRect, float opacity,
                                  juce::Rectangle<float> srcCropNorm = { 0.0f, 0.0f, 1.0f, 1.0f })
    {
        if (opacity <= 0.005f) return;

        // Soft ambient studio shadow underneath the plugin chassis
        for (int s = 5; s >= 1; --s)
        {
            const float spread = static_cast<float>(s) * 9.0f;
            g.setColour(juce::Colours::black.withAlpha(0.11f * opacity));
            g.fillRoundedRectangle(destRect.expanded(spread, spread).translated(0.0f, spread * 0.4f), 12.0f + spread * 0.3f);
        }

        // Subtle rim glow behind plugin frame
        g.setColour(juce::Colour(0xFFDDA968).withAlpha(0.09f * opacity));
        g.drawRoundedRectangle(destRect.expanded(1.5f), 9.0f, 2.0f);

        juce::Graphics::ScopedSaveState ss(g);
        juce::Path clip;
        clip.addRoundedRectangle(destRect, 8.0f);
        g.reduceClipRegion(clip);

        const int sx = static_cast<int>(std::round(srcCropNorm.getX() * static_cast<float>(pluginImg.getWidth())));
        const int sy = static_cast<int>(std::round(srcCropNorm.getY() * static_cast<float>(pluginImg.getHeight())));
        const int sw = std::max(1, static_cast<int>(std::round(srcCropNorm.getWidth() * static_cast<float>(pluginImg.getWidth()))));
        const int sh = std::max(1, static_cast<int>(std::round(srcCropNorm.getHeight() * static_cast<float>(pluginImg.getHeight()))));

        g.setOpacity(opacity);
        g.setImageResamplingQuality(juce::Graphics::highResamplingQuality);
        g.drawImage(pluginImg,
                    static_cast<int>(std::round(destRect.getX())),
                    static_cast<int>(std::round(destRect.getY())),
                    static_cast<int>(std::round(destRect.getWidth())),
                    static_cast<int>(std::round(destRect.getHeight())),
                    sx, sy, sw, sh, false);

        // Crisp glass highlight edge
        g.setOpacity(1.0f);
        g.setColour(juce::Colour(0xFF424E66).withAlpha(0.55f * opacity));
        g.drawRoundedRectangle(destRect.reduced(0.5f), 8.0f, 1.2f);
    }
}

int main(int argc, char** argv)
{
    juce::ScopedJuceInitialiser_GUI juceInit;

    juce::File outputMp4("/Users/mg/dev/grainy/strata_cinematic_demo.mp4");
    for (int i = 1; i < argc; ++i)
    {
        if (std::string(argv[i]) == "--out" && i + 1 < argc)
            outputMp4 = juce::File(argv[++i]);
    }

    const juce::File tempDir = outputMp4.getParentDirectory().getChildFile(".demo_render_tmp");
    tempDir.createDirectory();
    const juce::File wavFile = tempDir.getChildFile("strata_score.wav");
    const juce::File rawVideoFile = tempDir.getChildFile("strata_frames.rgb");

    std::cout << "=== STRATA Cinematic Demo Film Renderer ===\n";
    std::cout << "Resolution: " << kWidth << "x" << kHeight << " @ " << kFps << " fps ("
              << kTotalFrames << " frames, " << kTotalDurationSec << "s)\n";

    // Two overlapping STRATA engines so scene transitions carry lush natural FDN shimmer tails!
    strata::StrataAudioProcessor engineA;
    strata::StrataAudioProcessor engineB;
    engineA.prepareToPlay(kSampleRate, kSamplesPerFrame);
    engineB.prepareToPlay(kSampleRate, kSamplesPerFrame);

    // Preset schedule across our 6 cinematic acts:
    // Engine A: Act I-II Nordic Horizon (0s) -> Act IV Cycles Pulse (17.5s) -> Act V Solaris Bloom (28.0s)
    // Engine B: Act IIb-III Glass Cathedral (6.0s) -> Act IIIb Pharlight Choir (13.0s) -> Act V Submerged Monolith (24.5s)
    engineA.setCurrentProgram(0); // Nordic Horizon
    engineB.setCurrentProgram(1); // Glass Cathedral

    std::unique_ptr<strata::StrataAudioProcessorEditor> editorA(
        static_cast<strata::StrataAudioProcessorEditor*>(engineA.createEditor()));
    std::unique_ptr<strata::StrataAudioProcessorEditor> editorB(
        static_cast<strata::StrataAudioProcessorEditor*>(engineB.createEditor()));

    // ---- Compose a Genuine Film-Score Musical Arc in C Minor (90 BPM) ----
    std::vector<MidiEventSpec> score;
    auto addChord = [&](double startSec, double durSec, int eng, std::initializer_list<int> notes, float vel)
    {
        for (int n : notes)
        {
            score.push_back({ startSec, eng, true, n, vel });
            score.push_back({ startSec + durSec, eng, false, n, 0.0f });
        }
    };

    // Act I (0.2s - 7.5s): Nordic Horizon — Haunted opening C minor 9th swell
    addChord(0.15, 7.2, 0, { 36, 48, 55, 62, 63 }, 0.78f);

    // Act II (5.8s - 13.0s): Glass Cathedral — Ethereal Abmaj7(#11) -> Ebadd9 shimmer bloom
    addChord(5.8,  4.0, 1, { 44, 56, 63, 67, 74 }, 0.80f);
    addChord(9.6,  3.8, 1, { 43, 55, 62, 67, 72 }, 0.82f);

    // Act III (13.2s - 18.8s): Pharlight Choir + Orbit — Soaring Fm9 -> Cm9 vocal shimmer swell
    addChord(13.2, 3.0, 1, { 41, 53, 60, 67, 68 }, 0.86f);
    addChord(16.0, 3.0, 1, { 48, 55, 62, 63, 72 }, 0.84f);

    // Act IV (17.8s - 25.5s): Cycles Pulse (Metallophone 1/16 rhythmic pulse groove!)
    addChord(17.9, 2.0, 0, { 48, 55, 63, 70 }, 0.90f);
    addChord(19.9, 2.0, 0, { 41, 53, 60, 67 }, 0.88f);
    addChord(21.9, 1.9, 0, { 44, 56, 63, 67 }, 0.90f);
    addChord(23.8, 1.8, 0, { 43, 55, 62, 67 }, 0.92f);

    // Act V (25.0s - 32.0s): Submerged Monolith (massive low brass) + Solaris Bloom (climax)
    addChord(25.2, 5.8, 1, { 36, 48, 55, 63 }, 0.95f); // Deep monolith sub brass foundation
    addChord(27.8, 4.6, 0, { 48, 55, 62, 63, 74 }, 0.92f); // Solaris Bloom soaring crystal shimmer

    // Sort MIDI events chronologically
    std::sort(score.begin(), score.end(), [](const MidiEventSpec& a, const MidiEventSpec& b)
    {
        return a.timeSec < b.timeSec;
    });

    // ---- Compose Lush 4-Section Cinematic String Orchestra Arrangement (C minor, 90 BPM) ----
    strata::demo::CinematicStringOrchestra strings;
    strings.prepare(kSampleRate, kSamplesPerFrame);
    using Sec = strata::demo::StringSection;

    // 1. CONTRABASS FOUNDATION — Deep warm bowed pedal across all 6 acts
    strings.addNote({ 0.20,  5.6, Sec::Contrabass, 36, 0.72f }); // C2  (Act I opening swell)
    strings.addNote({ 5.80,  3.8, Sec::Contrabass, 32, 0.76f }); // Ab1 (Act II bloom)
    strings.addNote({ 9.60,  3.6, Sec::Contrabass, 31, 0.74f }); // G1
    strings.addNote({ 13.20, 2.8, Sec::Contrabass, 29, 0.80f }); // F1  (Act III Choir swell)
    strings.addNote({ 16.00, 2.2, Sec::Contrabass, 36, 0.78f }); // C2
    strings.addNote({ 18.00, 1.9, Sec::Contrabass, 36, 0.82f }); // C2  (Act IV Pulse anchor)
    strings.addNote({ 19.90, 1.9, Sec::Contrabass, 29, 0.82f }); // F1
    strings.addNote({ 21.85, 1.9, Sec::Contrabass, 32, 0.84f }); // Ab1
    strings.addNote({ 23.75, 1.6, Sec::Contrabass, 31, 0.86f }); // G1
    strings.addNote({ 25.30, 6.8, Sec::Contrabass, 36, 0.95f }); // C2  (Act V-VI monumental resolve)

    // 2. CELLI ENSEMBLE — Warm baritone harmony + Act IV driving spiccato rhythmic ostinato!
    strings.addNote({ 0.35,  5.5, Sec::Celli, 48, 0.70f }); // C3
    strings.addNote({ 0.60,  5.2, Sec::Celli, 55, 0.62f }); // G3
    strings.addNote({ 5.80,  3.8, Sec::Celli, 44, 0.74f }); // Ab2
    strings.addNote({ 5.80,  3.8, Sec::Celli, 51, 0.68f }); // Eb3
    strings.addNote({ 9.60,  3.6, Sec::Celli, 43, 0.74f }); // G2
    strings.addNote({ 9.60,  3.6, Sec::Celli, 50, 0.68f }); // D3
    strings.addNote({ 13.20, 2.8, Sec::Celli, 48, 0.78f }); // C3
    strings.addNote({ 13.20, 2.8, Sec::Celli, 53, 0.72f }); // F3
    strings.addNote({ 16.00, 2.2, Sec::Celli, 48, 0.80f }); // C3
    strings.addNote({ 16.00, 2.2, Sec::Celli, 55, 0.76f }); // G3

    // Act IV (18.0s - 25.2s): Driving 1/8th-note spiccato cello ostinato locked to 90 BPM!
    // 90 BPM -> 1/8th note = 0.3333s (22 pulses across the 7.3s pulse act)
    const double eighthSec = 60.0 / 90.0 / 2.0; // 0.3333s
    const int ostinatoRoots[4] = { 48, 41, 44, 43 }; // C3, F2, Ab2, G2
    const int ostinatoFifths[4] = { 55, 48, 51, 50 };
    for (int bar = 0; bar < 4; ++bar)
    {
        for (int beat = 0; beat < 6; ++beat)
        {
            const double t = 18.0 + (bar * 6 + beat) * eighthSec;
            if (t > 25.2) break;
            const bool accent = (beat == 0 || beat == 3);
            const float vel = accent ? 0.86f : 0.60f;
            const int note = (beat % 2 == 0) ? ostinatoRoots[bar] : ostinatoFifths[bar];
            strings.addNote({ t, 0.22, Sec::Celli, note, vel, true, false });
        }
    }

    // Act V-VI: Massive sustained Celli octave swell
    strings.addNote({ 25.30, 6.8, Sec::Celli, 48, 0.90f }); // C3
    strings.addNote({ 25.40, 6.8, Sec::Celli, 55, 0.84f }); // G3
    strings.addNote({ 27.80, 4.8, Sec::Celli, 60, 0.80f }); // C4

    // 3. VIOLAS — Lush inner velvet harmonic suspensions (9ths & minor 3rds)
    strings.addNote({ 1.40,  4.4, Sec::Violas, 62, 0.52f }); // D4 (add9 color)
    strings.addNote({ 2.20,  3.6, Sec::Violas, 63, 0.56f }); // Eb4
    strings.addNote({ 5.90,  3.7, Sec::Violas, 63, 0.64f }); // Eb4
    strings.addNote({ 5.90,  3.7, Sec::Violas, 67, 0.58f }); // G4
    strings.addNote({ 9.65,  3.5, Sec::Violas, 62, 0.64f }); // D4
    strings.addNote({ 9.65,  3.5, Sec::Violas, 67, 0.60f }); // G4
    strings.addNote({ 13.25, 2.8, Sec::Violas, 60, 0.68f }); // C4
    strings.addNote({ 13.25, 2.8, Sec::Violas, 68, 0.66f }); // Ab4
    strings.addNote({ 16.05, 2.2, Sec::Violas, 63, 0.72f }); // Eb4
    strings.addNote({ 16.05, 2.2, Sec::Violas, 67, 0.68f }); // G4
    strings.addNote({ 25.40, 6.7, Sec::Violas, 62, 0.76f }); // D4 (suspended warmth)
    strings.addNote({ 25.40, 6.7, Sec::Violas, 63, 0.80f }); // Eb4
    strings.addNote({ 27.90, 4.9, Sec::Violas, 67, 0.78f }); // G4

    // 4. SOARING FIRST VIOLINS — Expressive Legato Film-Score Melody in C Minor!
    // Act II (5.0s - 12.6s): Haunting Nordic motif floating over Glass Cathedral
    strings.addNote({ 5.00,  1.6, Sec::Violins, 67, 0.68f, false, true }); // G4
    strings.addNote({ 6.55,  1.9, Sec::Violins, 75, 0.78f, false, true }); // Eb5 (emotional leap!)
    strings.addNote({ 8.40,  1.2, Sec::Violins, 74, 0.75f, false, true }); // D5
    strings.addNote({ 9.60,  1.8, Sec::Violins, 72, 0.72f, false, true }); // C5
    strings.addNote({ 11.35, 1.5, Sec::Violins, 70, 0.66f, false, true }); // Bb4

    // Act III (13.1s - 18.0s): Ascending emotional phrase over Pharlight Choir & Orbit XY
    strings.addNote({ 13.15, 1.1, Sec::Violins, 72, 0.76f, false, true }); // C5
    strings.addNote({ 14.20, 1.1, Sec::Violins, 74, 0.80f, false, true }); // D5
    strings.addNote({ 15.25, 1.2, Sec::Violins, 75, 0.84f, false, true }); // Eb5
    strings.addNote({ 16.40, 1.7, Sec::Violins, 79, 0.88f, false, true }); // G5 (cresting)

    // Act IV (18.4s - 25.2s): Soaring sustained violin counter-melody over Cycles Pulse & Cello Spiccato
    strings.addNote({ 18.40, 1.8, Sec::Violins, 79, 0.76f, false, true }); // G5
    strings.addNote({ 20.15, 1.6, Sec::Violins, 77, 0.78f, false, true }); // F5
    strings.addNote({ 21.70, 1.7, Sec::Violins, 75, 0.82f, false, true }); // Eb5
    strings.addNote({ 23.35, 1.8, Sec::Violins, 74, 0.85f, false, true }); // D5

    // Act V-VI (25.3s - 33.2s): Epic Hollywood Climax -> Tender Nordic Resolution!
    strings.addNote({ 25.30, 1.8, Sec::Violins, 79, 0.94f, false, true }); // G5 (soaring climax!)
    strings.addNote({ 27.05, 1.5, Sec::Violins, 80, 0.96f, false, true }); // Ab5 (peak!)
    strings.addNote({ 28.50, 1.4, Sec::Violins, 79, 0.92f, false, true }); // G5
    strings.addNote({ 29.85, 1.2, Sec::Violins, 77, 0.86f, false, true }); // F5
    strings.addNote({ 31.00, 1.1, Sec::Violins, 75, 0.80f, false, true }); // Eb5
    strings.addNote({ 32.05, 1.1, Sec::Violins, 74, 0.72f, false, true }); // D5
    strings.addNote({ 33.10, 2.8, Sec::Violins, 72, 0.64f, false, true }); // C5 (gentle resolution into hall tail)

    strings.finalizeScore();

    // Generate deterministic atmospheric bokeh dust field
    std::vector<DustParticle> dust;
    uint32_t rng = 0xC14E8A71u;
    auto rand01 = [&]() -> float
    {
        rng = rng * 1664525u + 1013904223u;
        return static_cast<float>((rng >> 8) & 0x00FFFFFFu) / 16777216.0f;
    };
    for (int i = 0; i < 68; ++i)
    {
        dust.push_back({
            rand01() * kWidth,
            rand01() * kHeight,
            (rand01() - 0.5f) * 14.0f,
            -(4.0f + rand01() * 14.0f),
            1.2f + rand01() * 3.0f,
            0.12f + rand01() * 0.38f,
            rand01(),
            rand01() * 6.283185f
        });
    }

    // Master stereo audio recording buffer
    juce::AudioBuffer<float> masterAudio(2, kTotalFrames * kSamplesPerFrame);
    masterAudio.clear();

    // Open FFmpeg stdin pipe for direct lossless-quality H.264 video encoding (zero giant temp video file!)
    const juce::File silentVideoMp4 = tempDir.getChildFile("strata_video_only.mp4");
    const std::string ffmpegVideoCmd =
        "ffmpeg -y -hide_banner -loglevel error "
        "-f rawvideo -pix_fmt rgb24 -s " + std::to_string(kWidth) + "x" + std::to_string(kHeight) +
        " -r " + std::to_string(kFps) + " -i - "
        "-c:v libx264 -preset slow -crf 16 -pix_fmt yuv420p -movflags +faststart "
        "\"" + silentVideoMp4.getFullPathName().toStdString() + "\"";

    FILE* ffmpegPipe = popen(ffmpegVideoCmd.c_str(), "w");
    if (ffmpegPipe == nullptr)
    {
        std::cerr << "Failed to spawn ffmpeg video encoder!\n";
        return 1;
    }

    juce::Image frameImg(juce::Image::ARGB, kWidth, kHeight, true);
    std::vector<uint8_t> rgbRowBuf(static_cast<size_t>(kWidth * kHeight * 3));

    juce::AudioBuffer<float> bufA(2, kSamplesPerFrame);
    juce::AudioBuffer<float> bufB(2, kSamplesPerFrame);
    juce::AudioBuffer<float> bufStrings(2, kSamplesPerFrame);

    size_t scoreCursor = 0;
    bool switchedB_Choir = false;
    bool switchedA_Pulse = false;
    bool switchedB_Brass = false;
    bool switchedA_Solaris = false;

    for (int frame = 0; frame < kTotalFrames; ++frame)
    {
        const double t0 = static_cast<double>(frame) / static_cast<double>(kFps);
        const double t1 = static_cast<double>(frame + 1) / static_cast<double>(kFps);
        const float tf = static_cast<float>(t0);

        // ---- Preset Transitions (performed on the inactive engine so tails never cut!) ----
        if (!switchedB_Choir && t0 >= 13.0)
        {
            switchedB_Choir = true;
            engineB.setCurrentProgram(4); // Pharlight Choir
            setRawParam(engineB, strata::ParamID::orbitEnable, 1.0f);
            setRawParam(engineB, strata::ParamID::orbitRate, 0.24f);
            setRawParam(engineB, strata::ParamID::orbitDepth, 0.32f);
        }
        if (!switchedA_Pulse && t0 >= 17.5)
        {
            switchedA_Pulse = true;
            engineA.setCurrentProgram(2); // Cycles Pulse
        }
        if (!switchedB_Brass && t0 >= 24.8)
        {
            switchedB_Brass = true;
            engineB.setCurrentProgram(3); // Submerged Monolith
        }
        if (!switchedA_Solaris && t0 >= 27.6)
        {
            switchedA_Solaris = true;
            engineA.setCurrentProgram(11); // Solaris Bloom
        }

        // ---- Expressive Real-Time Parameter Automation (Performance Choreography) ----
        if (t0 < 11.5)
        {
            // Act I-II: Gently sweep Nordic Horizon & Glass Cathedral playhead + bloom
            const float prog = smoothstep(4.0f, 11.5f, tf);
            setRawParam(engineB, strata::ParamID::position, lerp(0.28f, 0.62f, prog));
            setRawParam(engineB, strata::ParamID::xyX, lerp(0.32f, 0.68f, prog));
            setRawParam(engineB, strata::ParamID::xyY, lerp(0.45f, 0.82f, prog));
            setRawParam(engineB, strata::ParamID::shimmerAmount, lerp(0.35f, 0.72f, prog));
        }
        else if (t0 >= 13.0 && t0 < 18.5)
        {
            // Act III: Pharlight Choir dramatic Bloom swell & Orbit XY choreography
            const float prog = smoothstep(13.0f, 18.0f, tf);
            setRawParam(engineB, strata::ParamID::xyY, lerp(0.38f, 0.88f, prog));
            setRawParam(engineB, strata::ParamID::filterCutoff, lerp(2400.0f, 9600.0f, prog));
            setRawParam(engineB, strata::ParamID::shimmerAmount, lerp(0.30f, 0.74f, prog));
        }
        else if (t0 >= 18.0 && t0 < 25.5)
        {
            // Act IV: Cycles Pulse scanning across Metallophone strikes & filter opening
            const float prog = smoothstep(18.0f, 25.0f, tf);
            setRawParam(engineA, strata::ParamID::position, lerp(0.05f, 0.52f, prog));
            setRawParam(engineA, strata::ParamID::xyX, lerp(0.40f, 0.76f, prog));
            setRawParam(engineA, strata::ParamID::xyY, lerp(0.42f, 0.74f, prog));
        }
        else if (t0 >= 25.5 && t0 < 33.0)
        {
            // Act V: Climax — Brass opens, Solaris Bloom rises to celestial shimmer peak
            const float prog = smoothstep(25.5f, 31.5f, tf);
            setRawParam(engineB, strata::ParamID::filterCutoff, lerp(950.0f, 4200.0f, prog));
            setRawParam(engineA, strata::ParamID::xyY, lerp(0.55f, 0.94f, prog));
            setRawParam(engineA, strata::ParamID::shimmerAmount, lerp(0.50f, 0.86f, prog));
        }

        // ---- Gather Sample-Accurate MIDI for this Frame ----
        juce::MidiBuffer midiA, midiB;
        while (scoreCursor < score.size() && score[scoreCursor].timeSec < t1)
        {
            const auto& ev = score[scoreCursor++];
            const int sampleOff = std::clamp(static_cast<int>((ev.timeSec - t0) * kSampleRate), 0, kSamplesPerFrame - 1);
            auto msg = ev.isNoteOn
                ? juce::MidiMessage::noteOn(1, ev.note, ev.velocity)
                : juce::MidiMessage::noteOff(1, ev.note);
            if (ev.engineIdx == 0) midiA.addEvent(msg, sampleOff);
            else                   midiB.addEvent(msg, sampleOff);
        }

        // ---- Render Audio Frame from Both Live STRATA Engines + Cinematic String Orchestra ----
        bufA.clear();
        bufB.clear();
        engineA.processBlock(bufA, midiA);
        engineB.processBlock(bufB, midiB);
        strings.renderBlock(bufStrings, t0);

        // Smooth master fade-in (0..1.2s) and fade-out (33.5..36.5s)
        const float fadeIn = smoothstep(0.0f, 1.2f, tf);
        const float fadeOut = 1.0f - smoothstep(33.5f, 36.45f, tf);
        const float env = fadeIn * fadeOut;

        const int dstOff = frame * kSamplesPerFrame;
        for (int ch = 0; ch < 2; ++ch)
        {
            auto* dst = masterAudio.getWritePointer(ch) + dstOff;
            const auto* sA = bufA.getReadPointer(ch);
            const auto* sB = bufB.getReadPointer(ch);
            const auto* sStr = bufStrings.getReadPointer(ch);
            for (int n = 0; n < kSamplesPerFrame; ++n)
                dst[n] = ((sA[n] + sB[n]) * 0.82f + sStr[n] * 0.72f) * env;
        }

        // Refresh UI telemetry on both editors
        editorA->refreshVisuals();
        editorB->refreshVisuals();

        // ---- Compose Cinematic 1920x1080 Frame ----
        {
            juce::Graphics g(frameImg);

            // Warmth ambiance shifts organically across acts
            const float warmth = 0.5f + 0.5f * std::sin(tf * 0.28f);
            drawAtmosphericBackdrop(g, dust, tf, warmth);

            // Determine active visual Act
            // Act I:   0.0 -  4.2s  Opening Title Card
            // Act II:  4.2 - 11.8s  Wide Hero Shot — Glass Cathedral (editorB)
            // Act III: 11.8 - 18.0s Macro Zoom — Waveform + Atmosphere XY & Orbit (editorB)
            // Act IV:  18.0 - 25.5s Wide Hero Shot — Cycles Pulse (editorA)
            // Act V:   25.5 - 32.2s Dramatic Climax — Submerged Monolith -> Solaris Bloom (editorB -> editorA)
            // Act VI:  32.2 - 36.5s Closing Architectural End Slate

            // --- ACT I: OPENING TITLE CARD ---
            if (t0 < 4.8)
            {
                const float inA  = smoothstep(0.35f, 1.75f, tf);
                const float outA = 1.0f - smoothstep(3.35f, 4.55f, tf);
                const float alpha = inA * outA;

                if (alpha > 0.005f)
                {
                    // Architectural golden horizon hairline expanding from center
                    const float lineW = lerp(40.0f, 520.0f, smoothstep(0.5f, 2.2f, tf));
                    g.setColour(juce::Colour(0xFFDDA968).withAlpha(0.55f * alpha));
                    g.fillRect(kWidth * 0.5f - lineW * 0.5f, kHeight * 0.5f + 18.0f, lineW, 1.5f);

                    // Subtle glowing centerpiece orb behind title
                    juce::ColourGradient orb(juce::Colour(0xFFDDA968).withAlpha(0.11f * alpha),
                                             kWidth * 0.5f, kHeight * 0.47f,
                                             juce::Colours::transparentBlack,
                                             kWidth * 0.5f + 260.0f, kHeight * 0.47f + 260.0f, true);
                    g.setGradientFill(orb);
                    g.fillRect(0, 0, kWidth, kHeight);

                    const float tracking = lerp(18.0f, 28.0f, smoothstep(0.4f, 3.8f, tf));
                    drawTrackedText(g, "STRATA",
                                    { 0.0f, kHeight * 0.5f - 62.0f, static_cast<float>(kWidth), 74.0f },
                                    66.0f, tracking, "Bold",
                                    juce::Colour(0xFFEAEFF7).withAlpha(alpha));

                    const float subIn = smoothstep(1.1f, 2.3f, tf) * outA;
                    drawTrackedText(g, "CINEMATIC GRANULAR INSTRUMENT",
                                    { 0.0f, kHeight * 0.5f + 34.0f, static_cast<float>(kWidth), 28.0f },
                                    14.0f, 6.5f, "Bold",
                                    juce::Colour(0xFFDDA968).withAlpha(0.88f * subIn));
                }
            }

            // --- ACT II: WIDE HERO SHOT — STOCHASTIC GRAIN CLOUDS (4.0s - 12.2s) ---
            if (t0 >= 3.9 && t0 < 12.4)
            {
                const float inA  = smoothstep(4.0f, 5.1f, tf);
                const float outA = 1.0f - smoothstep(11.3f, 12.2f, tf);
                const float alpha = inA * outA;

                // Show live Nordic Horizon (editorA) smoothly morphing into Glass Cathedral (editorB)
                const float cross = smoothstep(6.8f, 8.0f, tf);
                const float push = lerp(0.96f, 1.00f, smoothstep(4.0f, 12.2f, tf));
                const float w = 1320.0f * push;
                const float h = w * (826.0f / 1180.0f);
                const juce::Rectangle<float> dest((kWidth - w) * 0.5f, (kHeight - h) * 0.5f - 28.0f, w, h);

                if (cross < 0.99f)
                {
                    const auto snapA = editorA->createComponentSnapshot(editorA->getLocalBounds(), true, 1.5f);
                    drawPluginCardWithShadow(g, snapA, dest, alpha * (1.0f - cross));
                }
                if (cross > 0.01f)
                {
                    const auto snapB = editorB->createComponentSnapshot(editorB->getLocalBounds(), true, 1.5f);
                    drawPluginCardWithShadow(g, snapB, dest, alpha * cross);
                }

                const float capA = smoothstep(4.6f, 5.4f, tf) * (1.0f - smoothstep(10.8f, 11.6f, tf));
                drawEditorialLowerThird(g, "01", "STOCHASTIC GRAIN CLOUDS",
                                        juce::String::fromUTF8("128 POLYPHONIC GRAINS  \xC2\xB7  HERMITE INTERPOLATION  \xC2\xB7  8 PROCEDURAL ACOUSTIC SOURCES"), capA);
            }

            // --- ACT III: MACRO CINEMA ZOOM — WAVEFORM CLOUD + ATMOSPHERE XY & ORBIT (11.6s - 18.4s) ---
            if (t0 >= 11.5 && t0 < 18.5)
            {
                const float inA  = smoothstep(11.6f, 12.6f, tf);
                const float outA = 1.0f - smoothstep(17.5f, 18.3f, tf);
                const float alpha = inA * outA;
                const float prog = smoothstep(11.6f, 18.2f, tf);

                // Render high-res 2x snapshot for ultra-sharp macro close-up!
                const auto snapB = editorB->createComponentSnapshot(editorB->getLocalBounds(), true, 2.0f);

                // Crisp architectural macro crop framed purely on Hero Waveform + Pulse Bar + Atmosphere XY & Orbit
                const float cropX = lerp(0.01f, 0.22f, prog);
                const float cropY = 0.085f;
                const float cropW = 0.77f;
                const float cropH = 0.39f;

                const float destW = 1600.0f;
                const float destH = 620.0f;
                const juce::Rectangle<float> dest((kWidth - destW) * 0.5f, (kHeight - destH) * 0.5f - 28.0f, destW, destH);
                drawPluginCardWithShadow(g, snapB, dest, alpha, { cropX, cropY, cropW, cropH });

                const float capA = smoothstep(12.2f, 13.0f, tf) * (1.0f - smoothstep(17.1f, 17.9f, tf));
                drawEditorialLowerThird(g, "02", "ATMOSPHERE XY & ORBIT",
                                        juce::String::fromUTF8("TACTILE MOTION \xC3\x97 BLOOM MORPHING  \xC2\xB7  EVOLVING LISSAJOUS DRIFT MODULATION"), capA);
            }

            // --- ACT IV: CYCLES PULSE MODE (17.7s - 25.8s) ---
            if (t0 >= 17.6 && t0 < 25.9)
            {
                const float inA  = smoothstep(17.7f, 18.5f, tf);
                const float outA = 1.0f - smoothstep(24.9f, 25.8f, tf);
                const float alpha = inA * outA;
                const float prog = smoothstep(17.7f, 25.6f, tf);

                const auto snapA = editorA->createComponentSnapshot(editorA->getLocalBounds(), true, 1.5f);
                const float push = lerp(1.00f, 0.96f, prog);
                const float w = 1320.0f * push;
                const float h = w * (826.0f / 1180.0f);
                const juce::Rectangle<float> dest((kWidth - w) * 0.5f, (kHeight - h) * 0.5f - 28.0f, w, h);

                drawPluginCardWithShadow(g, snapA, dest, alpha);

                const float capA = smoothstep(18.2f, 19.0f, tf) * (1.0f - smoothstep(24.5f, 25.3f, tf));
                drawEditorialLowerThird(g, "03", "PULSE RHYTHM ENGINE",
                                        juce::String::fromUTF8("TEMPO-SYNCED 8-STEP GRAIN SEQUENCER  \xC2\xB7  PENTATONIC PITCH QUANTIZATION  \xC2\xB7  PING-PONG DELAY"), capA);
            }

            // --- ACT V: CLIMAX — SUBMERGED MONOLITH & 8x8 SHIMMER FDN (25.1s - 32.8s) ---
            if (t0 >= 25.0 && t0 < 33.0)
            {
                const float inA  = smoothstep(25.1f, 26.0f, tf);
                const float outA = 1.0f - smoothstep(31.6f, 32.8f, tf);
                const float alpha = inA * outA;
                const float prog = smoothstep(25.1f, 32.5f, tf);

                // Smooth opacity crossfade from Submerged Monolith (editorB) into Solaris Bloom (editorA)
                const float cross = smoothstep(28.0f, 29.4f, tf);
                const float push = lerp(0.96f, 1.01f, prog);
                const float w = 1320.0f * push;
                const float h = w * (826.0f / 1180.0f);
                const juce::Rectangle<float> dest((kWidth - w) * 0.5f, (kHeight - h) * 0.5f - 28.0f, w, h);

                if (cross < 0.99f)
                {
                    const auto snapB = editorB->createComponentSnapshot(editorB->getLocalBounds(), true, 1.6f);
                    drawPluginCardWithShadow(g, snapB, dest, alpha * (1.0f - cross));
                }
                if (cross > 0.01f)
                {
                    const auto snapA = editorA->createComponentSnapshot(editorA->getLocalBounds(), true, 1.6f);
                    drawPluginCardWithShadow(g, snapA, dest, alpha * cross);
                }

                const float capA = smoothstep(25.8f, 26.6f, tf) * (1.0f - smoothstep(31.2f, 32.2f, tf));
                drawEditorialLowerThird(g, "04", juce::String::fromUTF8("8\xC3\x97" "8 HOUSEHOLDER FDN SHIMMER"),
                                        juce::String::fromUTF8("OCTAVE PITCH-SHIFTED REVERB TAIL  \xC2\xB7  TAPE WARMTH  \xC2\xB7  ZERO-DELAY FEEDBACK FILTER"), capA);
            }

            // --- ACT VI: CLOSING ARCHITECTURAL END SLATE (32.0s - 36.5s) ---
            if (t0 >= 31.9)
            {
                const float inA = smoothstep(32.2f, 33.5f, tf);
                const float fadeFinal = 1.0f - smoothstep(35.3f, 36.45f, tf);
                const float alpha = inA * fadeFinal;

                if (alpha > 0.005f)
                {
                    const float lineW = lerp(80.0f, 460.0f, smoothstep(32.3f, 33.8f, tf));
                    g.setColour(juce::Colour(0xFF6BA8CE).withAlpha(0.55f * alpha));
                    g.fillRect(kWidth * 0.5f - lineW * 0.5f, kHeight * 0.5f + 16.0f, lineW, 1.5f);

                    drawTrackedText(g, "STRATA",
                                    { 0.0f, kHeight * 0.5f - 66.0f, static_cast<float>(kWidth), 74.0f },
                                    62.0f, 26.0f, "Bold",
                                    juce::Colour(0xFFEAEFF7).withAlpha(alpha));

                    drawTrackedText(g, juce::String::fromUTF8("AU   \xC2\xB7   VST3   \xC2\xB7   STANDALONE"),
                                    { 0.0f, kHeight * 0.5f + 34.0f, static_cast<float>(kWidth), 28.0f },
                                    14.0f, 6.0f, "Bold",
                                    juce::Colour(0xFFDDA968).withAlpha(0.92f * alpha));

                    drawTrackedText(g, juce::String::fromUTF8("12 CINEMATIC PRESETS   \xC2\xB7   8 PROCEDURAL SOURCES   \xC2\xB7   DRAG & DROP AUDIO"),
                                    { 0.0f, kHeight * 0.5f + 68.0f, static_cast<float>(kWidth), 24.0f },
                                    11.5f, 3.5f, "Plain",
                                    juce::Colour(0xFF8C96AA).withAlpha(0.85f * alpha));
                }
            }

            // Cinema 2.2:1 subtle matte bars for unmistakable theatrical framing
            drawLetterboxBars(g, 52.0f);
        }

        // Convert JUCE ARGB Image -> tight RGB24 buffer and stream into FFmpeg pipe
        {
            const juce::Image::BitmapData bd(frameImg, juce::Image::BitmapData::readOnly);
            uint8_t* dst = rgbRowBuf.data();
            for (int y = 0; y < kHeight; ++y)
            {
                const auto* row = reinterpret_cast<const juce::PixelARGB*>(bd.getLinePointer(y));
                for (int x = 0; x < kWidth; ++x)
                {
                    *dst++ = row[x].getRed();
                    *dst++ = row[x].getGreen();
                    *dst++ = row[x].getBlue();
                }
            }
            fwrite(rgbRowBuf.data(), 1, rgbRowBuf.size(), ffmpegPipe);
        }

        if (frame % 90 == 0 || frame == kTotalFrames - 1)
        {
            const int pct = static_cast<int>(std::round(100.0 * static_cast<double>(frame + 1) / kTotalFrames));
            std::cout << "Rendered frame " << (frame + 1) << "/" << kTotalFrames << " (" << pct << "%)\n" << std::flush;
        }
    }

    const int pipeExit = pclose(ffmpegPipe);
    if (pipeExit != 0)
    {
        std::cerr << "FFmpeg video encoding failed with exit code " << pipeExit << "\n";
        return 1;
    }

    // ---- Master Normalize Stereo Audio to -1.2 dBFS peak & Write 24-bit WAV ----
    float peak = 1e-6f;
    for (int ch = 0; ch < 2; ++ch)
        peak = std::max(peak, masterAudio.getMagnitude(ch, 0, masterAudio.getNumSamples()));

    const float targetPeak = 0.87f; // ~ -1.2 dBFS lush cinematic master headroom
    const float normGain = std::min(3.2f, targetPeak / peak);
    masterAudio.applyGain(normGain);

    // Gentle final safety soft ceiling
    for (int ch = 0; ch < 2; ++ch)
    {
        auto* ptr = masterAudio.getWritePointer(ch);
        for (int i = 0; i < masterAudio.getNumSamples(); ++i)
            if (std::abs(ptr[i]) > 0.92f)
                ptr[i] = std::tanh(ptr[i]);
    }

    wavFile.deleteFile();
    juce::WavAudioFormat wavFmt;
    std::unique_ptr<juce::FileOutputStream> wavStream(wavFile.createOutputStream());
    if (wavStream == nullptr)
    {
        std::cerr << "Failed to create WAV file!\n";
        return 1;
    }
    std::unique_ptr<juce::AudioFormatWriter> writer(
        wavFmt.createWriterFor(wavStream.get(), kSampleRate, 2, 24, {}, 0));
    if (writer == nullptr)
    {
        std::cerr << "Failed to initialize WAV writer!\n";
        return 1;
    }
    wavStream.release();
    writer->writeFromAudioSampleBuffer(masterAudio, 0, masterAudio.getNumSamples());
    writer.reset();

    std::cout << "Audio rendered & mastered (peak norm gain = " << normGain << "x)\n";

    // ---- Mux Video + Mastered 48kHz Audio (320kbps AAC) into Final Cinema MP4 ----
    const std::string muxCmd =
        "ffmpeg -y -hide_banner -loglevel error "
        "-i \"" + silentVideoMp4.getFullPathName().toStdString() + "\" "
        "-i \"" + wavFile.getFullPathName().toStdString() + "\" "
        "-c:v copy -c:a aac -b:a 320k -ar 48000 -shortest -movflags +faststart "
        "\"" + outputMp4.getFullPathName().toStdString() + "\"";

    const int muxRes = std::system(muxCmd.c_str());
    if (muxRes != 0)
    {
        std::cerr << "FFmpeg audio/video muxing failed!\n";
        return 1;
    }

    // Cleanup temp directory
    tempDir.deleteRecursively();

    std::cout << "=== Cinematic Demo Video Complete: " << outputMp4.getFullPathName() << " ===\n";
    return 0;
}
