#include "PluginEditor.h"
#include "PluginProcessor.h"
#include "synth/DreadParameters.h"

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_gui_basics/juce_gui_basics.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <iomanip>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

namespace {

constexpr double kSampleRate = 48000.0;
constexpr int kFps = 30;
constexpr int kSamplesPerFrame = static_cast<int>(kSampleRate) / kFps; // 1600 samples/frame (exact)
constexpr double kDurationSec = 30.0;
constexpr int kTotalFrames = static_cast<int>(kDurationSec * kFps);    // 900 frames
constexpr int kVideoW = 1920;
constexpr int kVideoH = 1080;

struct NoteEvent {
    double startSec;
    double endSec;
    int midiNote;
    float velocity;
};

struct SceneInfo {
    double startSec;
    double endSec;
    const char* badge;
    const char* title;
    const char* subtitle;
    juce::Colour accent;
};

const std::vector<SceneInfo> kScenes = {
    {
        0.0, 7.5, "01",
        "WATERPHONE NIGHTMARE",
        "Euler-Bernoulli Cantilever Rods + Sloshing Water Cavity  |  DREAD Macro 20% -> 85%",
        juce::Colour(0xFFC91D2F)
    },
    {
        7.5, 15.0, "02",
        "APPREHENSION BOW & METALLIC STINGER",
        "Scraped Spring-Tank Rulers -> Bowed Cymbal FvK Screech + ABYSS FREEZE Ghost Sustain",
        juce::Colour(0xFFC64E26)
    },
    {
        15.0, 22.5, "04",
        "INFINITE SHEPARD RISER",
        "8-Octave Click-Free Psychoacoustic Ascent  |  Live CC1 Mod Wheel & Dissonance Sweep",
        juce::Colour(0xFFE6253A)
    },
    {
        22.5, 30.0, "03",
        "CHERNOBYL GEIGER -> HURDY-GURDY DRONE",
        "Infrasonic Sub Beats + Geiger Crackle + Tape Corruption -> -6 ST Abyssal Cavern Fade",
        juce::Colour(0xFFB3532B)
    }
};

void setParamReal(DreadXAudioProcessor& proc, const char* id, float realValue) {
    if (auto* p = proc.getAPVTS().getParameter(id)) {
        p->setValueNotifyingHost(p->convertTo0to1(realValue));
    }
}

float smoothLerp(double t, double t0, double t1, float a, float b) {
    const double u = std::clamp((t - t0) / std::max(1.0e-6, t1 - t0), 0.0, 1.0);
    const double s = u * u * (3.0 - 2.0 * u);
    return a + static_cast<float>(s) * (b - a);
}

std::string formatTime(double sec) {
    const int s = std::max(0, static_cast<int>(std::floor(sec)));
    std::ostringstream oss;
    oss << std::setw(2) << std::setfill('0') << (s / 60) << ":"
        << std::setw(2) << std::setfill('0') << (s % 60);
    return oss.str();
}

std::vector<NoteEvent> buildHorrorScore() {
    std::vector<NoteEvent> ev;

    // Scene 1 (0.0 - 7.5s): Waterphone Nightmare — creeping bowed stainless-steel rods
    ev.push_back({ 0.15, 6.85, 50, 0.78f }); // D3 eerie root
    ev.push_back({ 1.85, 6.85, 38, 0.74f }); // D2 dark anchor
    ev.push_back({ 3.35, 6.75, 56, 0.86f }); // Ab3 tritone cantilever tension
    ev.push_back({ 4.90, 6.65, 55, 0.72f }); // G3 beating minor-2nd against Ab3

    // Scene 2 (7.5 - 15.0s): Apprehension Engine Bow -> Metallic Jump-Scare Stinger -> Frozen Cavern
    ev.push_back({ 7.65, 11.00, 38, 0.84f }); // D2 bowed spring tank
    ev.push_back({ 8.35, 11.00, 45, 0.68f }); // A2 sympathetic ruler
    ev.push_back({ 9.35, 11.00, 39, 0.78f }); // Eb2 unsettling minor-2nd scrape
    // Jump-Scare Bowed Cymbal Stinger at 11.12s!
    ev.push_back({ 11.12, 12.25, 61, 1.00f }); // C#4
    ev.push_back({ 11.12, 12.25, 62, 1.00f }); // D4 piercing minor-2nd clash
    ev.push_back({ 11.15, 12.25, 68, 0.94f }); // G#4 screech peak
    ev.push_back({ 11.15, 12.25, 37, 0.96f }); // C#2 seismic impact

    // Scene 3 (15.0 - 22.5s): Infinite Shepard Riser — unbearable Nolan-style suspense climb
    ev.push_back({ 15.15, 22.05, 36, 0.84f }); // C2 Shepard chroma
    ev.push_back({ 16.40, 22.05, 42, 0.76f }); // F#2 tritone twin
    ev.push_back({ 18.80, 22.05, 48, 0.80f }); // C3 upper pressure
    ev.push_back({ 20.10, 22.05, 49, 0.78f }); // C#3 minor-2nd terror climax

    // Scene 4 (22.5 - 30.0s): Chernobyl Geiger Drone -> Hurdy-Gurdy Folk Horror (driven with HOLD latch)
    ev.push_back({ 22.65, 23.20, 33, 0.88f }); // A1 seismic sub (latched by HOLD)
    ev.push_back({ 23.60, 24.10, 39, 0.74f }); // Eb2 tritone beat (latched by HOLD)
    // Shift latched Hurdy-Gurdy drone pitch at 26.05s
    ev.push_back({ 26.05, 26.60, 38, 0.86f }); // D2 folk-horror drone
    ev.push_back({ 26.10, 26.60, 45, 0.72f }); // A2 fifth string
    ev.push_back({ 26.85, 27.30, 39, 0.70f }); // Eb2 weeping dissonance

    return ev;
}

void drawStudioFrame(juce::Graphics& g,
                     const juce::Image& synthSnap,
                     double timeSec,
                     const SceneInfo& scene,
                     const std::string& liveAction,
                     float liveDread) {
    // 1. Stark Obsidian & Blood-Crimson Studio Backdrop
    juce::ColourGradient bgGrad(juce::Colour(0xFF13151C), kVideoW * 0.5f, kVideoH * 0.48f,
                                juce::Colour(0xFF050608), 0.0f, 0.0f, true);
    g.setGradientFill(bgGrad);
    g.fillRect(0, 0, kVideoW, kVideoH);

    // Atmospheric radial tension aura behind the instrument (intensifies with live DREAD)
    const float auraAlpha = 0.08f + liveDread * 0.16f;
    juce::ColourGradient aura(scene.accent.withAlpha(auraAlpha), kVideoW * 0.5f, kVideoH * 0.48f,
                              scene.accent.withAlpha(0.0f), kVideoW * 0.5f, 30.0f, true);
    g.setGradientFill(aura);
    g.fillRect(0, 0, kVideoW, kVideoH);

    // Subtle dark architectural vignette framing edges
    const float marginX = 160.0f;
    const float contentW = 1600.0f;

    // 2. Top Studio Header Bar (y = 0 .. 78)
    const juce::Font titleFont(juce::FontOptions(32.0f).withStyle("Bold"));
    g.setFont(titleFont);
    const float dreadW = juce::GlyphArrangement::getStringWidth(titleFont, "DREAD");
    g.setColour(juce::Colour(0xFFE4E8F0));
    g.drawText("DREAD", juce::Rectangle<float>(marginX, 18.0f, dreadW + 6.0f, 38.0f),
               juce::Justification::centredLeft, false);
    g.setColour(juce::Colour(0xFFFF3448));
    g.drawText("X", juce::Rectangle<float>(marginX + dreadW + 1.0f, 18.0f, 32.0f, 38.0f),
               juce::Justification::centredLeft, false);

    g.setColour(juce::Colour(0xFF8B94A4));
    g.setFont(juce::FontOptions(13.5f).withStyle("Bold"));
    g.drawText("PURE-DSP PHYSICAL HORROR SYNTHESIZER  |  ZERO SAMPLES",
               juce::Rectangle<float>(marginX + dreadW + 42.0f, 27.0f, 540.0f, 22.0f),
               juce::Justification::centredLeft, false);

    // Live Action Pill on top right
    if (!liveAction.empty()) {
        const auto pill = juce::Rectangle<float>(1152.0f, 20.0f, 488.0f, 34.0f);
        g.setColour(juce::Colour(0xFF0E1016));
        g.fillRoundedRectangle(pill, 6.0f);
        g.setColour(scene.accent.withAlpha(0.88f));
        g.drawRoundedRectangle(pill, 6.0f, 1.4f);

        // Glowing crimson status LED
        g.setColour(scene.accent.withAlpha(0.32f));
        g.fillEllipse(pill.getX() + 10.0f, pill.getCentreY() - 8.0f, 16.0f, 16.0f);
        g.setColour(scene.accent.brighter(0.25f));
        g.fillEllipse(pill.getX() + 13.5f, pill.getCentreY() - 4.5f, 9.0f, 9.0f);

        g.setColour(juce::Colour(0xFFE6EAF2));
        g.setFont(juce::FontOptions(13.0f).withStyle("Bold"));
        g.drawText(liveAction, pill.withTrimmedLeft(32.0f).withTrimmedRight(10.0f),
                   juce::Justification::centredLeft, false);
    }

    // Timecode
    g.setColour(juce::Colour(0xFF8E97A8));
    g.setFont(juce::FontOptions(15.0f).withStyle("Bold"));
    const std::string tc = formatTime(timeSec) + " / " + formatTime(kDurationSec);
    g.drawText(tc, juce::Rectangle<float>(1648.0f, 25.0f, 112.0f, 24.0f),
               juce::Justification::centredRight, false);

    // Blood-crimson & oxidized-rust razor hairline under top bar
    g.setColour(juce::Colour(0xFF232732));
    g.fillRect(marginX, 68.0f, contentW, 2.0f);
    g.setColour(scene.accent);
    g.fillRect(marginX, 68.0f, contentW * std::clamp(0.18f + liveDread * 0.82f, 0.18f, 1.0f), 2.0f);

    // 3. Crisp Centered Synth Panel (1.25x exact scale: 1400 x 850 at x=260, y=88)
    const int synthX = 260;
    const int synthY = 88;
    const int synthW = 1400;
    const int synthH = 850;

    // Deep sculptural drop shadow
    for (int i = 1; i <= 6; ++i) {
        g.setColour(juce::Colours::black.withAlpha(0.16f));
        g.fillRoundedRectangle(static_cast<float>(synthX - i * 3),
                               static_cast<float>(synthY + i * 4),
                               static_cast<float>(synthW + i * 6),
                               static_cast<float>(synthH + i * 4),
                               9.0f);
    }

    g.setImageResamplingQuality(juce::Graphics::highResamplingQuality);
    g.setOpacity(1.0f);
    g.drawImage(synthSnap, synthX, synthY, synthW, synthH,
                0, 0, synthSnap.getWidth(), synthSnap.getHeight());

    g.setColour(juce::Colour(0xFF394050).withAlpha(0.65f));
    g.drawRect(synthX, synthY, synthW, synthH, 1);

    // 4. Bottom Scene Caption Card & Timeline Bar (y = 956 .. 1064)
    const auto card = juce::Rectangle<float>(marginX, 956.0f, contentW, 76.0f);
    g.setColour(juce::Colour(0xFF0E1016));
    g.fillRoundedRectangle(card, 7.0f);
    g.setColour(juce::Colour(0xFF282D3A));
    g.drawRoundedRectangle(card, 7.0f, 1.2f);

    // Preset Number Badge
    const auto badgeRect = juce::Rectangle<float>(card.getX() + 18.0f, card.getY() + 14.0f, 64.0f, 48.0f);
    g.setColour(juce::Colour(0xFF07080B));
    g.fillRoundedRectangle(badgeRect, 5.0f);
    g.setColour(scene.accent);
    g.drawRoundedRectangle(badgeRect, 5.0f, 1.5f);
    g.setColour(juce::Colour(0xFFFF3A4F));
    g.setFont(juce::FontOptions(26.0f).withStyle("Bold"));
    g.drawText(scene.badge, badgeRect, juce::Justification::centred, false);

    // Scene Title + Subtitle
    g.setColour(juce::Colour(0xFFE8ECF4));
    g.setFont(juce::FontOptions(21.0f).withStyle("Bold"));
    g.drawText(scene.title,
               juce::Rectangle<float>(badgeRect.getRight() + 20.0f, card.getY() + 12.0f, 920.0f, 26.0f),
               juce::Justification::centredLeft, false);

    g.setColour(juce::Colour(0xFFA0A9B8));
    g.setFont(juce::FontOptions(14.0f));
    g.drawText(scene.subtitle,
               juce::Rectangle<float>(badgeRect.getRight() + 20.0f, card.getY() + 41.0f, 1160.0f, 22.0f),
               juce::Justification::centredLeft, false);

    // Scene Pill Indicators on right side of bottom card
    const float pillsStartX = card.getRight() - 216.0f;
    for (size_t i = 0; i < kScenes.size(); ++i) {
        const bool active = (timeSec >= kScenes[i].startSec && timeSec < kScenes[i].endSec)
                         || (i + 1 == kScenes.size() && timeSec >= kScenes[i].startSec);
        const float dx = pillsStartX + static_cast<float>(i) * 50.0f;
        const auto pRect = juce::Rectangle<float>(dx, card.getCentreY() - 13.0f, 40.0f, 26.0f);
        g.setColour(active ? kScenes[i].accent : juce::Colour(0xFF191D26));
        g.fillRoundedRectangle(pRect, 4.0f);
        g.setColour(active ? juce::Colours::white : juce::Colour(0xFF7D8696));
        g.setFont(juce::FontOptions(12.5f).withStyle("Bold"));
        g.drawText(kScenes[i].badge, pRect, juce::Justification::centred, false);
    }

    // Bottom Timeline Progress Bar
    const float prog = std::clamp(static_cast<float>(timeSec / kDurationSec), 0.0f, 1.0f);
    const auto barBg = juce::Rectangle<float>(marginX, 1046.0f, contentW, 6.0f);
    g.setColour(juce::Colour(0xFF1D212C));
    g.fillRoundedRectangle(barBg, 3.0f);
    g.setColour(scene.accent);
    g.fillRoundedRectangle(barBg.withWidth(barBg.getWidth() * prog), 3.0f);
}

} // namespace

int main(int argc, char** argv) {
    juce::ScopedJuceInitialiser_GUI guiInit;

    const juce::File outMp4 = (argc > 1)
                                  ? juce::File::getCurrentWorkingDirectory().getChildFile(argv[1])
                                  : juce::File::getCurrentWorkingDirectory().getChildFile("dreadx_demo.mp4");
    const juce::File tempSilentMp4 = outMp4.getSiblingFile("dreadx_demo_silent.mp4");
    const juce::File tempWav       = outMp4.getSiblingFile("dreadx_demo_audio.wav");

    tempSilentMp4.deleteFile();
    tempWav.deleteFile();
    outMp4.deleteFile();

    DreadXAudioProcessor processor;
    processor.prepareToPlay(kSampleRate, kSamplesPerFrame);

    auto editor = std::make_unique<DreadXAudioProcessorEditor>(processor);
    editor->setBounds(0, 0, editor->getWidth(), editor->getHeight());

    const auto score = buildHorrorScore();
    juce::AudioBuffer<float> fullAudio(2, kTotalFrames * kSamplesPerFrame);
    fullAudio.clear();

    // Stream raw 1080p BGRA frames directly into ffmpeg stdin (libx264, yuv420p, crf 18)
    const std::string ffmpegBin = "/opt/homebrew/bin/ffmpeg";
    const std::string encodeCmd =
        ffmpegBin + " -y -loglevel warning "
        "-f rawvideo -pix_fmt bgra -s 1920x1080 -r 30 -i - "
        "-c:v libx264 -preset medium -crf 18 -pix_fmt yuv420p "
        "\"" + tempSilentMp4.getFullPathName().toStdString() + "\"";

    FILE* pipe = popen(encodeCmd.c_str(), "w");
    if (!pipe) {
        std::cerr << "Failed to open ffmpeg pipe!\n";
        return 1;
    }

    juce::Image canvas(juce::Image::ARGB, kVideoW, kVideoH, true);
    juce::AudioBuffer<float> frameAudio(2, kSamplesPerFrame);

    int lastSceneIdx = -1;
    bool stingerTriggered = false;
    bool hurdySwitched = false;
    bool holdReleased = false;

    std::cout << "Rendering " << kTotalFrames << " synchronized 1080p 30fps frames + 48kHz stereo horror audio...\n";

    for (int frame = 0; frame < kTotalFrames; ++frame) {
        const double t0 = static_cast<double>(frame) / static_cast<double>(kFps);
        const double t1 = static_cast<double>(frame + 1) / static_cast<double>(kFps);

        int sceneIdx = static_cast<int>(kScenes.size()) - 1;
        for (size_t i = 0; i < kScenes.size(); ++i) {
            if (t0 >= kScenes[i].startSec && t0 < kScenes[i].endSec) {
                sceneIdx = static_cast<int>(i);
                break;
            }
        }

        // Scene boundary transitions
        if (sceneIdx != lastSceneIdx) {
            // Reset cleanly between scenes
            setParamReal(processor, dreadx::ParamIds::droneHold, 0.0f);
            setParamReal(processor, dreadx::ParamIds::abyssFreeze, 0.0f);
            processor.getEngine().allNotesOff();
            processor.getEngine().reset();
            processor.getEngine().setModWheel(0.0f);

            if (sceneIdx == 0) {
                // Scene 1: 01 Waterphone Nightmare
                processor.setCurrentProgram(0);
                setParamReal(processor, dreadx::ParamIds::dread, 0.20f);
                setParamReal(processor, dreadx::ParamIds::sloshWarp, 0.58f);
            } else if (sceneIdx == 1) {
                // Scene 2: 02 Apprehension Engine Bow -> 13 Metallic Stinger -> Freeze Cavern
                processor.setCurrentProgram(1);
                setParamReal(processor, dreadx::ParamIds::dread, 0.36f);
                setParamReal(processor, dreadx::ParamIds::bowPressure, 0.60f);
                stingerTriggered = false;
            } else if (sceneIdx == 2) {
                // Scene 3: 04 Infinite Shepard Riser
                processor.setCurrentProgram(3);
                setParamReal(processor, dreadx::ParamIds::dread, 0.24f);
                setParamReal(processor, dreadx::ParamIds::dissonance, 0.30f);
                setParamReal(processor, dreadx::ParamIds::sloshWarp, 0.48f);
            } else if (sceneIdx == 3) {
                // Scene 4: 03 Chernobyl Geiger Drone -> 08 Hurdy-Gurdy Folk Horror
                processor.setCurrentProgram(2);
                setParamReal(processor, dreadx::ParamIds::dread, 0.46f);
                setParamReal(processor, dreadx::ParamIds::droneHold, 1.0f);
                setParamReal(processor, dreadx::ParamIds::tapeCorrupt, 0.42f);
                hurdySwitched = false;
                holdReleased = false;
            }
            lastSceneIdx = sceneIdx;
        }

        // Real-time automated choreography per scene
        std::string liveAction;
        juce::MidiBuffer midi;

        if (sceneIdx == 0) {
            // Scene 1: Waterphone sloshing glissando & DREAD 20% -> 85%
            const float dreadSweep = smoothLerp(t0, 0.5, 6.8, 0.20f, 0.85f);
            const float sloshSweep = smoothLerp(t0, 0.3, 6.5, 0.58f, 0.94f);
            setParamReal(processor, dreadx::ParamIds::dread, dreadSweep);
            setParamReal(processor, dreadx::ParamIds::sloshWarp, sloshSweep);

            if (t0 < 2.4) {
                liveAction = "BOWING WATERPHONE RODS  |  DREAD RISING";
            } else if (t0 < 5.0) {
                liveAction = "SLOSHING WATER CAVITY  |  DREAD -> 85%";
            } else {
                liveAction = "TRITONE CANTILEVER GLISSANDO  |  PEAK DREAD";
            }
        } else if (sceneIdx == 1) {
            if (t0 < 11.10) {
                setParamReal(processor, dreadx::ParamIds::bowPressure, smoothLerp(t0, 7.6, 11.0, 0.60f, 0.90f));
                setParamReal(processor, dreadx::ParamIds::dread, smoothLerp(t0, 7.6, 11.0, 0.36f, 0.72f));
                liveAction = "APPREHENSION SPRING TANK  |  BOW PRESSURE UP";
            } else if (t0 < 12.28) {
                if (!stingerTriggered) {
                    processor.setCurrentProgram(12); // 13 Metallic Jump-Scare Stinger
                    setParamReal(processor, dreadx::ParamIds::dread, 0.90f);
                    setParamReal(processor, dreadx::ParamIds::abyssSize, 0.88f);
                    setParamReal(processor, dreadx::ParamIds::ghostShift, 0.84f);
                    setParamReal(processor, dreadx::ParamIds::fxMix, 0.58f);
                    stingerTriggered = true;
                }
                liveAction = "BOWED CYMBAL STINGER  |  FVK METALLIC SCREECH";
            } else {
                // Engage ABYSS FREEZE to sustain the eerie metallic ghost cavern!
                setParamReal(processor, dreadx::ParamIds::abyssFreeze, 1.0f);
                setParamReal(processor, dreadx::ParamIds::fxMix, smoothLerp(t0, 12.28, 13.6, 0.58f, 0.78f));
                setParamReal(processor, dreadx::ParamIds::ghostShift, smoothLerp(t0, 12.28, 14.5, 0.78f, 0.95f));
                liveAction = "ABYSS FREEZE LOCKED  |  -12 ST GHOST CAVERN";
            }
        } else if (sceneIdx == 2) {
            // Scene 3: Infinite Shepard Riser with live CC1 Mod Wheel & Dissonance sweep
            const float cc1 = smoothLerp(t0, 15.2, 22.0, 0.0f, 0.96f);
            const int cc1Midi = std::clamp(static_cast<int>(std::lround(cc1 * 127.0f)), 0, 127);
            midi.addEvent(juce::MidiMessage::controllerEvent(1, 1, cc1Midi), 0);

            setParamReal(processor, dreadx::ParamIds::dissonance, smoothLerp(t0, 15.4, 21.8, 0.30f, 0.92f));
            setParamReal(processor, dreadx::ParamIds::sloshWarp, smoothLerp(t0, 15.4, 21.8, 0.48f, 0.88f));

            if (t0 < 17.6) {
                liveAction = "8-OCTAVE SHEPARD RISER  |  CC1 MOD SWEEP";
            } else if (t0 < 20.1) {
                liveAction = "DISSONANCE + GLIDE ACCELERATING  |  HIGH DREAD";
            } else {
                liveAction = "PSYCHOLOGICAL TERROR  |  INFINITE ASCENT";
            }
        } else {
            // Scene 4: Chernobyl Geiger Drone -> Hurdy-Gurdy Folk Horror -> -6 ST Abyss Fade
            if (t0 < 26.00) {
                setParamReal(processor, dreadx::ParamIds::tapeCorrupt, smoothLerp(t0, 22.7, 25.8, 0.42f, 0.80f));
                setParamReal(processor, dreadx::ParamIds::dread, smoothLerp(t0, 22.7, 25.8, 0.46f, 0.74f));
                liveAction = "DRONE HOLD LATCH  |  GEIGER + TAPE CORRUPT";
            } else if (t0 < 28.20) {
                if (!hurdySwitched) {
                    processor.setCurrentProgram(7); // 08 Hurdy-Gurdy Folk Horror
                    setParamReal(processor, dreadx::ParamIds::droneHold, 1.0f);
                    setParamReal(processor, dreadx::ParamIds::dread, 0.62f);
                    setParamReal(processor, dreadx::ParamIds::tapeCorrupt, 0.58f);
                    setParamReal(processor, dreadx::ParamIds::abyssSize, 0.86f);
                    setParamReal(processor, dreadx::ParamIds::ghostShift, 0.58f); // -6 ST tritone cavern
                    setParamReal(processor, dreadx::ParamIds::fxMix, 0.52f);
                    hurdySwitched = true;
                }
                setParamReal(processor, dreadx::ParamIds::fxMix, smoothLerp(t0, 26.0, 28.1, 0.52f, 0.70f));
                liveAction = "HURDY-GURDY FOLK HORROR  |  -6 ST ABYSS TAIL";
            } else {
                if (!holdReleased) {
                    setParamReal(processor, dreadx::ParamIds::droneHold, 0.0f);
                    processor.getEngine().allNotesOff();
                    holdReleased = true;
                }
                setParamReal(processor, dreadx::ParamIds::dread, smoothLerp(t0, 28.2, 29.8, 0.62f, 0.25f));
                liveAction = "FADING INTO -6 ST ABYSSAL CAVERN  |  ZERO SAMPLES";
            }
        }

        // Sample-accurate MIDI notes for [t0, t1)
        for (const auto& ev : score) {
            if (ev.startSec >= t0 && ev.startSec < t1) {
                const int offset = std::clamp(static_cast<int>((ev.startSec - t0) * kSampleRate), 0, kSamplesPerFrame - 1);
                midi.addEvent(juce::MidiMessage::noteOn(1, ev.midiNote, ev.velocity), offset);
            }
            if (ev.endSec >= t0 && ev.endSec < t1) {
                const int offset = std::clamp(static_cast<int>((ev.endSec - t0) * kSampleRate), 0, kSamplesPerFrame - 1);
                midi.addEvent(juce::MidiMessage::noteOff(1, ev.midiNote), offset);
            }
        }

        // Render exact 1600 samples of stereo pure-DSP horror audio
        frameAudio.clear();
        processor.processBlock(frameAudio, midi);

        // Smooth 0.25s tail fade-out at the very end of the video
        if (t1 > kDurationSec - 0.25) {
            for (int s = 0; s < kSamplesPerFrame; ++s) {
                const double ts = t0 + static_cast<double>(s) / kSampleRate;
                const float fade = static_cast<float>(std::clamp((kDurationSec - ts) / 0.25, 0.0, 1.0));
                frameAudio.setSample(0, s, frameAudio.getSample(0, s) * fade);
                frameAudio.setSample(1, s, frameAudio.getSample(1, s) * fade);
            }
        }

        const int dstStart = frame * kSamplesPerFrame;
        fullAudio.copyFrom(0, dstStart, frameAudio, 0, 0, kSamplesPerFrame);
        fullAudio.copyFrom(1, dstStart, frameAudio, 1, 0, kSamplesPerFrame);

        // Synchronously update all headless UI widgets (Chaos Orb, knobs, faders, modes, HOLD/FREEZE, meter, keyboard)
        editor->refreshVisualsForCapture(1.0f / static_cast<float>(kFps));
        const auto synthSnap = editor->createComponentSnapshot(editor->getLocalBounds(), true, 1.5f);

        const float liveDread = processor.getEngine().getEffectiveDread();
        {
            juce::Graphics g(canvas);
            drawStudioFrame(g, synthSnap, t0, kScenes[static_cast<size_t>(sceneIdx)], liveAction, liveDread);
        }

        // Pipe raw BGRA pixels straight to ffmpeg
        juce::Image::BitmapData bmp(canvas, juce::Image::BitmapData::readOnly);
        for (int row = 0; row < kVideoH; ++row) {
            fwrite(bmp.getLinePointer(row), 1, static_cast<size_t>(kVideoW * 4), pipe);
        }

        if ((frame + 1) % 90 == 0 || frame + 1 == kTotalFrames) {
            std::cout << "  Encoded " << (frame + 1) << " / " << kTotalFrames << " frames ("
                      << std::fixed << std::setprecision(1) << t1 << "s)\n";
        }
    }

    if (pclose(pipe) != 0) {
        std::cerr << "ffmpeg video encoding failed!\n";
        return 1;
    }

    // Write synchronized 24-bit / 48 kHz stereo WAV
    {
        juce::WavAudioFormat wavFormat;
        if (auto stream = tempWav.createOutputStream()) {
            if (auto writer = std::unique_ptr<juce::AudioFormatWriter>(
                    wavFormat.createWriterFor(stream.release(), kSampleRate, 2, 24, {}, 0))) {
                writer->writeFromAudioSampleBuffer(fullAudio, 0, fullAudio.getNumSamples());
            }
        }
    }

    // Mux H.264 video + 256 kbps AAC stereo audio with +faststart
    const std::string muxCmd =
        ffmpegBin + " -y -loglevel warning "
        "-i \"" + tempSilentMp4.getFullPathName().toStdString() + "\" "
        "-i \"" + tempWav.getFullPathName().toStdString() + "\" "
        "-c:v copy -c:a aac -b:a 256k -movflags +faststart -shortest "
        "\"" + outMp4.getFullPathName().toStdString() + "\"";

    if (std::system(muxCmd.c_str()) != 0) {
        std::cerr << "ffmpeg audio muxing failed!\n";
        return 1;
    }

    // Clean up temporary intermediate files
    tempSilentMp4.deleteFile();
    tempWav.deleteFile();

    std::cout << "\nSUCCESS! Rendered synchronized 1080p 30fps HD showcase video: "
              << outMp4.getFullPathName() << "\n";
    return 0;
}
