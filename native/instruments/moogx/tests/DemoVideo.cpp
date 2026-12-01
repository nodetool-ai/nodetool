#include "PluginEditor.h"
#include "PluginProcessor.h"

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_gui_basics/juce_gui_basics.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <iomanip>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

namespace
{

constexpr double kSampleRate = 48000.0;
constexpr int kFps = 30;
constexpr int kSamplesPerFrame = static_cast<int>(kSampleRate) / kFps; // Exact 1600 samples/frame
constexpr double kDurationSec = 30.5;
constexpr int kTotalFrames = static_cast<int>(kDurationSec * kFps);    // 915 frames
constexpr int kVideoW = 1920;
constexpr int kVideoH = 1080;

struct NoteEvent
{
    double startSec;
    double endSec;
    int midiNote;
    float velocity;
};

struct SceneInfo
{
    double startSec;
    double endSec;
    const char* badge;
    const char* title;
    const char* subtitle;
    juce::Colour accent;
};

const std::vector<SceneInfo> kScenes = {
    { 0.0,  6.5,  "01", "LUCKY MAN LEAD",         "3 Discrete VCOs  |  Exponential RC Legato Glide  +  Mod Wheel Vibrato & Cutoff Bloom", juce::Colour(0xFFF2AE49) },
    { 6.5,  12.5, "04", "FLASHLIGHT RUBBER BASS", "4x Oversampled ZDF 24 dB/oct Transistor Ladder  |  Live Cutoff & Emphasis Squelch",    juce::Colour(0xFF2882CA) },
    { 12.5, 18.5, "05", "CP3 OVERLOAD GROWL",     "Post-VCA -> External Input Feedback Loop  |  Asymmetric CP3 Transistor Saturation",    juce::Colour(0xFFE6482E) },
    { 18.5, 24.0, "09", "FILTER FM BELL (OSC 3)", "Oscillator 3 Audio-Rate Filter FM  |  Zero-Alias 4x Oversampled ZDF Sidebands",        juce::Colour(0xFF5CC8E8) },
    { 24.0, 30.5, "16", "VELVET POLY PAD FINALE", "4-Voice Poly Mode  |  Analog Thermal Drift  +  Warm Tape Delay & Studio Plate Reverb", juce::Colour(0xFFD99A4E) }
};

void setParamPlain(moogx::MoogXAudioProcessor& proc, const char* id, float plainValue)
{
    if (auto* p = proc.getApvts().getParameter(id))
        p->setValueNotifyingHost(p->convertTo0to1(plainValue));
}

float smoothLerp(double t, double t0, double t1, float a, float b)
{
    const double u = std::clamp((t - t0) / std::max(1.0e-6, t1 - t0), 0.0, 1.0);
    const double s = u * u * (3.0 - 2.0 * u);
    return a + static_cast<float>(s) * (b - a);
}

std::string formatTime(double sec)
{
    const int s = std::max(0, static_cast<int>(std::floor(sec)));
    std::ostringstream oss;
    oss << std::setw(2) << std::setfill('0') << (s / 60) << ":"
        << std::setw(2) << std::setfill('0') << (s % 60);
    return oss.str();
}

std::vector<NoteEvent> buildMusicalScore()
{
    std::vector<NoteEvent> events;

    auto addNote = [&](double t0, double t1, int midi, float vel = 0.90f) {
        events.push_back({ t0, t1, midi, vel });
    };
    auto addChord = [&](double t0, double t1, std::initializer_list<int> notes, float vel = 0.85f) {
        for (int n : notes)
            events.push_back({ t0, t1, n, vel });
    };

    // =========================================================================
    // Scene 1 (0.0 - 6.5s): 01 Lucky Man Lead — Soaring legato gliding solo (G major)
    // Overlapping note boundaries engage authentic Minimoog RC Glide!
    // =========================================================================
    addNote(0.15, 1.10, 55, 0.90f); // G3
    addNote(1.05, 1.90, 62, 0.92f); // D4 (glide up a 5th!)
    addNote(1.85, 2.75, 67, 0.92f); // G4
    addNote(2.70, 3.60, 69, 0.94f); // A4
    addNote(3.55, 4.75, 71, 0.96f); // B4 -> pitch bend & vibrato peak!
    addNote(4.70, 5.45, 69, 0.90f); // A4
    addNote(5.40, 6.25, 67, 0.92f); // G4 (warm gliding resolve)

    // =========================================================================
    // Scene 2 (6.5 - 12.5s): 04 Flashlight Rubber Bass — Funky P-Funk groove (C minor, 118 BPM)
    // =========================================================================
    struct BassStep { double beat; double dur; int note; float vel; };
    const BassStep funkLine[] = {
        { 0.00, 0.42, 36, 0.94f }, { 0.75, 0.35, 36, 0.86f }, { 1.50, 0.38, 43, 0.92f }, { 2.00, 0.42, 46, 0.94f },
        { 2.75, 0.45, 48, 0.96f }, { 3.50, 0.35, 46, 0.85f },
        { 4.00, 0.42, 36, 0.95f }, { 4.75, 0.32, 39, 0.88f }, { 5.25, 0.32, 41, 0.90f }, { 5.75, 0.42, 43, 0.93f },
        { 6.50, 0.38, 46, 0.92f }, { 7.00, 0.65, 48, 0.96f },
        { 8.00, 0.42, 36, 0.95f }, { 8.75, 0.35, 36, 0.86f }, { 9.50, 0.38, 41, 0.92f }, { 10.00, 0.42, 43, 0.94f },
        { 10.75, 0.65, 36, 0.95f }
    };
    const double s2BeatSec = 60.0 / 118.0;
    for (const auto& st : funkLine)
    {
        const double t0 = 6.62 + st.beat * s2BeatSec;
        const double t1 = std::min(12.32, t0 + st.dur * s2BeatSec);
        if (t0 < 12.25)
            addNote(t0, t1, st.note, st.vel);
    }

    // =========================================================================
    // Scene 3 (12.5 - 18.5s): 05 CP3 Overload Growl — Driving rock/electro riff (A minor)
    // Starts clean (12.5-13.8s), then slams Headphone Overload Feedback ON!
    // =========================================================================
    const int growlNotes[] = {
        33, 33, 36, 38,  40, 40, 43, 40,   // Clean -> Overload kicks in!
        33, 33, 45, 43,  40, 38, 36, 33,   // Heavy CP3 growl + red LED!
        33, 36, 40, 45,  43, 40, 38, 33    // Snarling climax!
    };
    const double s3Step = 0.24;
    for (int i = 0; i < 24; ++i)
    {
        const double t0 = 12.62 + i * s3Step;
        if (t0 + 0.18 < 18.35)
            addNote(t0, t0 + 0.19, growlNotes[i], 0.95f);
    }

    // =========================================================================
    // Scene 4 (18.5 - 24.0s): 09 Filter FM Bell — Expressive Osc 3 audio-rate FM chimes
    // =========================================================================
    const int bellNotes[] = { 60, 64, 67, 71, 72, 67, 64, 62, 67, 71, 72 };
    const double s4Step = 0.45;
    for (int i = 0; i < 11; ++i)
    {
        const double t0 = 18.65 + i * s4Step;
        const double dur = (i == 10) ? 0.85 : 0.40;
        if (t0 < 23.75)
            addNote(t0, std::min(23.85, t0 + dur), bellNotes[i], 0.90f);
    }

    // =========================================================================
    // Scene 5 (24.0 - 30.5s): 16 Velvet Poly Pad — 4-Voice Polyphonic finale (Fmaj7 -> G6 -> Cmaj9)
    // =========================================================================
    addChord(24.15, 25.75, { 41, 48, 57, 64 }, 0.84f); // Fmaj7
    addChord(25.85, 27.35, { 43, 50, 59, 64 }, 0.85f); // G6
    addChord(27.45, 29.35, { 48, 55, 60, 64 }, 0.88f); // Cmaj warm closing finale (+ delay/reverb tail to 30.5s)

    return events;
}

void drawBackdropAndOverlay(juce::Graphics& g,
                            const juce::Image& synthFrame,
                            double timeSec,
                            const SceneInfo& scene,
                            const std::string& liveActionText)
{
    // 1. Rich Obsidian Studio Backdrop with warm radial studio spotlight
    juce::ColourGradient bgGrad(juce::Colour(0xFF1B1917), kVideoW * 0.5f, kVideoH * 0.45f,
                                juce::Colour(0xFF0A0909), 0.0f, 0.0f, true);
    g.setGradientFill(bgGrad);
    g.fillRect(0, 0, kVideoW, kVideoH);

    // Subtle colored studio rim-light matching the active scene accent
    juce::ColourGradient aura(scene.accent.withAlpha(0.13f), kVideoW * 0.5f, kVideoH * 0.50f,
                              scene.accent.withAlpha(0.0f), kVideoW * 0.5f, 30.0f, true);
    g.setGradientFill(aura);
    g.fillRect(0, 0, kVideoW, kVideoH);

    // Geometry aligned mathematically to the 1.30x scaled MOOGX D chassis (1664 x 853)
    constexpr int synthW = 1664;
    constexpr int synthH = 853;
    constexpr int synthX = (kVideoW - synthW) / 2; // 128
    constexpr int synthY = 92;                     // 92..945

    // 2. Top Studio Header Bar (y = 0 .. 84, aligned to synthX .. synthX + synthW)
    g.setColour(juce::Colour(0xFFECEAE2));
    g.setFont(juce::Font(juce::FontOptions(32.0f).withStyle("Bold")));
    g.drawText("MOOGX", synthX, 20, 140, 38, juce::Justification::centredLeft, false);

    // Iconic amber-gold "D" hardware badge
    g.setColour(juce::Colour(0xFFD97C28));
    g.fillRoundedRectangle(static_cast<float>(synthX + 132), 23.0f, 40.0f, 32.0f, 4.0f);
    g.setColour(juce::Colour(0xFF0E0D0C));
    g.setFont(juce::Font(juce::FontOptions(25.0f).withStyle("Bold")));
    g.drawText("D", synthX + 132, 23, 40, 32, juce::Justification::centred, false);

    g.setColour(juce::Colour(0xFFA8A399));
    g.setFont(juce::Font(juce::FontOptions(14.0f).withStyle("Bold")));
    g.drawText("CIRCUIT-MODELED MINIMOOG MODEL D  |  PURE C++20 DSP", synthX + 188, 30, 560, 22, juce::Justification::centredLeft, false);

    // Live Action Pill on top right
    if (!liveActionText.empty())
    {
        const auto pill = juce::Rectangle<float>(static_cast<float>(synthX + synthW - 555), 22.0f, 430.0f, 34.0f);
        g.setColour(juce::Colour(0xFF141312));
        g.fillRoundedRectangle(pill, 6.0f);
        g.setColour(scene.accent.withAlpha(0.85f));
        g.drawRoundedRectangle(pill, 6.0f, 1.4f);

        // Glowing indicator dot
        g.setColour(scene.accent);
        g.fillEllipse(pill.getX() + 14.0f, pill.getCentreY() - 4.5f, 9.0f, 9.0f);

        g.setColour(juce::Colours::white);
        g.setFont(juce::Font(juce::FontOptions(13.5f).withStyle("Bold")));
        g.drawText(liveActionText, pill.withTrimmedLeft(30.0f).toNearestInt(), juce::Justification::centredLeft, false);
    }

    // Timecode on far right
    g.setColour(juce::Colour(0xFF9A958B));
    g.setFont(juce::Font(juce::FontOptions(15.0f).withStyle("Bold")));
    const std::string tc = formatTime(timeSec) + " / " + formatTime(kDurationSec);
    g.drawText(tc, synthX + synthW - 115, 27, 115, 24, juce::Justification::centredRight, false);

    // Classic Minimoog 3-color hardware accent rule (Blue / Red / Walnut-Gold)
    const float ruleY = 74.0f;
    const float segW = static_cast<float>(synthW) / 3.0f;
    g.setColour(juce::Colour(0xFF2882CA));
    g.fillRect(static_cast<float>(synthX), ruleY, segW, 2.5f);
    g.setColour(juce::Colour(0xFFDF4B24));
    g.fillRect(static_cast<float>(synthX) + segW, ruleY, segW, 2.5f);
    g.setColour(juce::Colour(0xFFD99A4E));
    g.fillRect(static_cast<float>(synthX) + segW * 2.0f, ruleY, segW, 2.5f);

    // 3. Soft Studio Desk Shadow + Crisp 2x-supersampled MOOGX D Faceplate
    for (int i = 1; i <= 5; ++i)
    {
        g.setColour(juce::Colours::black.withAlpha(0.16f));
        g.fillRoundedRectangle(static_cast<float>(synthX - i * 3),
                               static_cast<float>(synthY + i * 4),
                               static_cast<float>(synthW + i * 6),
                               static_cast<float>(synthH + i * 4),
                               8.0f);
    }

    g.setOpacity(1.0f);
    g.setImageResamplingQuality(juce::Graphics::highResamplingQuality);
    g.drawImage(synthFrame, synthX, synthY, synthW, synthH,
                0, 0, synthFrame.getWidth(), synthFrame.getHeight());

    g.setColour(juce::Colours::white.withAlpha(0.11f));
    g.drawRect(synthX, synthY, synthW, synthH, 1);

    // 4. Bottom Scene Caption Card & Timeline Progress Bar (y = 958 .. 1060)
    const auto card = juce::Rectangle<float>(static_cast<float>(synthX), 958.0f, static_cast<float>(synthW), 76.0f);
    g.setColour(juce::Colour(0xFF141312));
    g.fillRoundedRectangle(card, 7.0f);
    g.setColour(juce::Colour(0xFF332E28));
    g.drawRoundedRectangle(card, 7.0f, 1.2f);

    // Preset Number Badge
    const auto badgeRect = juce::Rectangle<float>(card.getX() + 18.0f, card.getY() + 15.0f, 64.0f, 46.0f);
    g.setColour(juce::Colour(0xFF0A0909));
    g.fillRoundedRectangle(badgeRect, 5.0f);
    g.setColour(scene.accent);
    g.drawRoundedRectangle(badgeRect, 5.0f, 1.6f);
    g.setColour(scene.accent);
    g.setFont(juce::Font(juce::FontOptions(26.0f).withStyle("Bold")));
    g.drawText(scene.badge, badgeRect.toNearestInt(), juce::Justification::centred, false);

    // Scene Title + Subtitle
    g.setColour(juce::Colour(0xFFF5F3EC));
    g.setFont(juce::Font(juce::FontOptions(21.5f).withStyle("Bold")));
    g.drawText(scene.title, static_cast<int>(badgeRect.getRight() + 20), static_cast<int>(card.getY() + 12),
               760, 26, juce::Justification::centredLeft, false);

    g.setColour(juce::Colour(0xFFADA89D));
    g.setFont(juce::Font(juce::FontOptions(14.0f)));
    g.drawText(scene.subtitle, static_cast<int>(badgeRect.getRight() + 20), static_cast<int>(card.getY() + 41),
               1160, 22, juce::Justification::centredLeft, false);

    // Scene pill dots on right side of bottom card
    const float dotsStartX = card.getRight() - 246.0f;
    for (size_t i = 0; i < kScenes.size(); ++i)
    {
        const bool active = (timeSec >= kScenes[i].startSec && timeSec < kScenes[i].endSec);
        const float dx = dotsStartX + static_cast<float>(i) * 46.0f;
        const auto pRect = juce::Rectangle<float>(dx, card.getCentreY() - 12.0f, 36.0f, 24.0f);
        g.setColour(active ? kScenes[i].accent : juce::Colour(0xFF22201D));
        g.fillRoundedRectangle(pRect, 4.0f);
        g.setColour(active ? juce::Colour(0xFF100F0E) : juce::Colour(0xFF837E74));
        g.setFont(juce::Font(juce::FontOptions(12.5f).withStyle("Bold")));
        g.drawText(kScenes[i].badge, pRect.toNearestInt(), juce::Justification::centred, false);
    }

    // Bottom Timeline Progress Bar
    const float prog = std::clamp(static_cast<float>(timeSec / kDurationSec), 0.0f, 1.0f);
    const auto barBg = juce::Rectangle<float>(static_cast<float>(synthX), 1046.0f, static_cast<float>(synthW), 6.0f);
    g.setColour(juce::Colour(0xFF22201D));
    g.fillRoundedRectangle(barBg, 3.0f);
    g.setColour(scene.accent);
    g.fillRoundedRectangle(barBg.withWidth(barBg.getWidth() * prog), 3.0f);
}

} // namespace

int main(int argc, char** argv)
{
    juce::ScopedJuceInitialiser_GUI guiInit;

    const juce::File outMp4 = (argc > 1)
                                  ? juce::File(argv[1])
                                  : juce::File::getCurrentWorkingDirectory().getChildFile("moogx_demo.mp4");
    const juce::File tempWav       = outMp4.getSiblingFile("moogx_demo_tmp_audio.wav");
    const juce::File tempSilentMp4 = outMp4.getSiblingFile("moogx_demo_tmp_silent.mp4");

    tempSilentMp4.deleteFile();
    tempWav.deleteFile();
    outMp4.deleteFile();

    moogx::MoogXAudioProcessor processor;
    processor.prepareToPlay(kSampleRate, kSamplesPerFrame);

    auto editor = std::make_unique<moogx::MoogXAudioProcessorEditor>(processor);
    editor->setBounds(0, 0, editor->getWidth(), editor->getHeight());

    const auto score = buildMusicalScore();
    juce::AudioBuffer<float> fullAudio(2, kTotalFrames * kSamplesPerFrame);
    fullAudio.clear();

    // Stream raw BGRA frames straight into /opt/homebrew/bin/ffmpeg (zero huge raw files on disk!)
    const std::string ffmpegBin = "/opt/homebrew/bin/ffmpeg";
    const std::string ffmpegCmd =
        ffmpegBin + " -y -loglevel warning "
        "-f rawvideo -pix_fmt bgra -s 1920x1080 -r 30 -i - "
        "-c:v libx264 -preset medium -crf 18 -pix_fmt yuv420p "
        "\"" + tempSilentMp4.getFullPathName().toStdString() + "\"";

    FILE* ffmpegPipe = popen(ffmpegCmd.c_str(), "w");
    if (ffmpegPipe == nullptr)
    {
        std::cerr << "Failed to launch ffmpeg pipe!\n";
        return 1;
    }

    juce::Image canvas(juce::Image::ARGB, kVideoW, kVideoH, true);
    juce::AudioBuffer<float> frameAudio(2, kSamplesPerFrame);

    int lastSceneIdx = -1;
    std::cout << "Rendering " << kTotalFrames << " synchronized 1080p frames + 48kHz stereo audio...\n";

    for (int frame = 0; frame < kTotalFrames; ++frame)
    {
        const double t0 = static_cast<double>(frame) / static_cast<double>(kFps);
        const double t1 = static_cast<double>(frame + 1) / static_cast<double>(kFps);

        int sceneIdx = static_cast<int>(kScenes.size()) - 1;
        for (size_t i = 0; i < kScenes.size(); ++i)
        {
            if (t0 >= kScenes[i].startSec && t0 < kScenes[i].endSec)
            {
                sceneIdx = static_cast<int>(i);
                break;
            }
        }

        // Clean scene preset switch on scene boundaries
        if (sceneIdx != lastSceneIdx)
        {
            processor.getSynth().reset();
            processor.setUiPitchBend(0.0f);

            if (sceneIdx == 0)
            {
                processor.applyFactoryPreset(0); // 01 Lucky Man Lead
                setParamPlain(processor, moogx::paramId::filterCutoff, 750.0f);
                setParamPlain(processor, moogx::paramId::modWheel, 0.04f);
            }
            else if (sceneIdx == 1)
            {
                processor.applyFactoryPreset(3); // 04 Flashlight Rubber Bass
                setParamPlain(processor, moogx::paramId::filterCutoff, 210.0f);
                setParamPlain(processor, moogx::paramId::filterEmphasis, 0.45f);
            }
            else if (sceneIdx == 2)
            {
                processor.applyFactoryPreset(4); // 05 CP3 Overload Growl
                setParamPlain(processor, moogx::paramId::mixOverloadOn, 0.0f);  // Start clean!
                setParamPlain(processor, moogx::paramId::mixOverloadVol, 0.20f);
                setParamPlain(processor, moogx::paramId::filterCutoff, 420.0f);
            }
            else if (sceneIdx == 3)
            {
                processor.applyFactoryPreset(8); // 09 Filter FM Bell
                setParamPlain(processor, moogx::paramId::modWheel, 0.22f);
                setParamPlain(processor, moogx::paramId::osc3Freq, 0.0f);
            }
            else if (sceneIdx == 4)
            {
                processor.applyFactoryPreset(15); // 16 Velvet Poly Pad (4-Voice Poly!)
                setParamPlain(processor, moogx::paramId::filterCutoff, 460.0f);
            }
            lastSceneIdx = sceneIdx;
        }

        // Frame-accurate live parameter choreography (turns knobs, flips switches, moves wheels!)
        std::string liveAction;
        if (sceneIdx == 0)
        {
            const float cut = smoothLerp(t0, 0.3, 5.4, 750.0f, 2600.0f);
            setParamPlain(processor, moogx::paramId::filterCutoff, cut);

            float bend = 0.0f;
            float mw = 0.04f;
            if (t0 < 2.2)
            {
                liveAction = "LEGATO RC GLIDE  |  3-OSC UNISON";
            }
            else if (t0 >= 3.55 && t0 < 4.10)
            {
                // Expressive Pitch Wheel scoop into B4 climax!
                bend = smoothLerp(t0, 3.55, 4.00, -0.65f, 0.0f);
                mw = smoothLerp(t0, 3.55, 4.10, 0.08f, 0.34f);
                liveAction = "LIVE PITCH WHEEL BEND + VIBRATO";
            }
            else
            {
                mw = smoothLerp(t0, 2.2, 5.5, 0.06f, 0.28f);
                liveAction = "MOD WHEEL VIBRATO + LADDER BLOOM";
            }
            processor.setUiPitchBend(bend);
            setParamPlain(processor, moogx::paramId::modWheel, mw);
        }
        else if (sceneIdx == 1)
        {
            const float cut = (t0 < 9.8)
                                  ? smoothLerp(t0, 6.7, 9.8, 200.0f, 980.0f)
                                  : smoothLerp(t0, 9.8, 12.2, 980.0f, 240.0f);
            const float emp = (t0 < 10.2)
                                  ? smoothLerp(t0, 6.8, 10.2, 0.44f, 0.80f)
                                  : smoothLerp(t0, 10.2, 12.2, 0.80f, 0.56f);
            setParamPlain(processor, moogx::paramId::filterCutoff, cut);
            setParamPlain(processor, moogx::paramId::filterEmphasis, emp);
            liveAction = "SWEEPING 24 dB/OCT CUTOFF + EMPHASIS";
        }
        else if (sceneIdx == 2)
        {
            if (t0 < 13.85)
            {
                setParamPlain(processor, moogx::paramId::mixOverloadOn, 0.0f);
                setParamPlain(processor, moogx::paramId::filterCutoff, 440.0f);
                liveAction = "CP3 MIXER CLEAN (OVERLOAD OFF)";
            }
            else
            {
                setParamPlain(processor, moogx::paramId::mixOverloadOn, 1.0f);
                const float ovld = smoothLerp(t0, 13.85, 17.6, 0.25f, 0.96f);
                const float cut  = smoothLerp(t0, 13.85, 17.8, 440.0f, 1520.0f);
                setParamPlain(processor, moogx::paramId::mixOverloadVol, ovld);
                setParamPlain(processor, moogx::paramId::filterCutoff, cut);
                liveAction = "HEADPHONE OVERLOAD FEEDBACK ENGAGED!";
            }
        }
        else if (sceneIdx == 3)
        {
            const float mw   = smoothLerp(t0, 18.7, 22.8, 0.22f, 0.78f);
            const float o3f  = (t0 < 21.6)
                                   ? smoothLerp(t0, 18.7, 21.6, 0.0f, 5.0f)
                                   : smoothLerp(t0, 21.6, 23.6, 5.0f, 7.0f);
            const float mmix = (t0 < 21.5)
                                   ? smoothLerp(t0, 19.5, 21.5, 0.0f, 0.16f)
                                   : smoothLerp(t0, 21.5, 23.2, 0.16f, 0.0f);
            setParamPlain(processor, moogx::paramId::modWheel, mw);
            setParamPlain(processor, moogx::paramId::osc3Freq, o3f);
            setParamPlain(processor, moogx::paramId::modMix, mmix);
            liveAction = "OSC 3 AUDIO-RATE FILTER FM SWEEP";
        }
        else if (sceneIdx == 4)
        {
            const float cut = smoothLerp(t0, 24.2, 29.0, 460.0f, 2300.0f);
            const float dly = smoothLerp(t0, 24.5, 28.8, 0.20f, 0.36f);
            const float rev = smoothLerp(t0, 24.5, 28.8, 0.32f, 0.48f);
            setParamPlain(processor, moogx::paramId::filterCutoff, cut);
            setParamPlain(processor, moogx::paramId::delayMix, dly);
            setParamPlain(processor, moogx::paramId::reverbMix, rev);
            liveAction = "4-VOICE POLY MODE + STUDIO TAPE/PLATE";
        }

        // Gather sample-accurate MIDI events for [t0, t1)
        juce::MidiBuffer midi;
        for (const auto& ev : score)
        {
            if (ev.startSec >= t0 && ev.startSec < t1)
            {
                const int offset = std::clamp(static_cast<int>((ev.startSec - t0) * kSampleRate), 0, kSamplesPerFrame - 1);
                midi.addEvent(juce::MidiMessage::noteOn(1, ev.midiNote, ev.velocity), offset);
            }
            if (ev.endSec >= t0 && ev.endSec < t1)
            {
                const int offset = std::clamp(static_cast<int>((ev.endSec - t0) * kSampleRate), 0, kSamplesPerFrame - 1);
                midi.addEvent(juce::MidiMessage::noteOff(1, ev.midiNote), offset);
            }
        }

        // Render exact 1600 samples of stereo analog-modeled audio
        frameAudio.clear();
        processor.processBlock(frameAudio, midi);

        // Gentle 120ms end fadeout at the very end of the 30.5s showcase
        if (t0 >= kDurationSec - 0.15)
        {
            for (int s = 0; s < kSamplesPerFrame; ++s)
            {
                const double ts = t0 + static_cast<double>(s) / kSampleRate;
                const float g = std::clamp(static_cast<float>((kDurationSec - ts) / 0.15), 0.0f, 1.0f);
                frameAudio.setSample(0, s, frameAudio.getSample(0, s) * g);
                frameAudio.setSample(1, s, frameAudio.getSample(1, s) * g);
            }
        }

        const int dstStart = frame * kSamplesPerFrame;
        fullAudio.copyFrom(0, dstStart, frameAudio, 0, 0, kSamplesPerFrame);
        fullAudio.copyFrom(1, dstStart, frameAudio, 1, 0, kSamplesPerFrame);

        // Synchronously update all UI knobs, rockers, wheels, scope, Overload LED & 44-key keyboard!
        editor->refreshVisualState();
        const auto synthSnap = editor->createComponentSnapshot(editor->getLocalBounds(), true, 2.0f);

        // Compose 1920x1080 studio frame
        {
            juce::Graphics g(canvas);
            drawBackdropAndOverlay(g, synthSnap, t0, kScenes[static_cast<size_t>(sceneIdx)], liveAction);
        }

        // Stream raw BGRA pixels straight to ffmpeg stdin
        juce::Image::BitmapData bmp(canvas, juce::Image::BitmapData::readOnly);
        for (int row = 0; row < kVideoH; ++row)
            fwrite(bmp.getLinePointer(row), 1, static_cast<size_t>(kVideoW * 4), ffmpegPipe);

        if ((frame + 1) % 90 == 0 || frame + 1 == kTotalFrames)
            std::cout << "  Encoded " << (frame + 1) << " / " << kTotalFrames << " frames ("
                      << std::fixed << std::setprecision(1) << t1 << "s)\n";
    }

    const int pipeStatus = pclose(ffmpegPipe);
    if (pipeStatus != 0)
    {
        std::cerr << "ffmpeg video encoding exited with status " << pipeStatus << "\n";
        tempSilentMp4.deleteFile();
        return 1;
    }

    // Write synchronized 24-bit / 48 kHz stereo WAV
    {
        juce::WavAudioFormat wavFormat;
        if (auto stream = tempWav.createOutputStream())
        {
            if (auto writer = std::unique_ptr<juce::AudioFormatWriter>(
                    wavFormat.createWriterFor(stream.get(), kSampleRate, 2, 24, {}, 0)))
            {
                stream.release();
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

    if (std::system(muxCmd.c_str()) != 0)
    {
        std::cerr << "ffmpeg audio muxing failed!\n";
        tempSilentMp4.deleteFile();
        tempWav.deleteFile();
        return 1;
    }

    // Clean up temporary intermediate files
    tempSilentMp4.deleteFile();
    tempWav.deleteFile();

    std::cout << "\nSUCCESS! Rendered synchronized 1080p HD demo video: "
              << outMp4.getFullPathName() << "\n";
    return 0;
}
