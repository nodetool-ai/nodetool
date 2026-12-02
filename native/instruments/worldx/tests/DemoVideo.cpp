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
constexpr int kSamplesPerFrame = static_cast<int>(kSampleRate) / kFps; // 1600 samples/frame (exact!)
constexpr double kDurationSec = 31.5;
constexpr int kTotalFrames = static_cast<int>(kDurationSec * kFps);    // 945 frames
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
    { 0.0,  6.8,  "01", "DESERT DUDUK LAMENT",          "Armenian Apricot-Wood Double Reed  |  Dorian Desert + CC1 Breath Swell & Canyon FDN",    juce::Colour(0xFFE2AE5B) },
    { 6.8,  13.0, "02", "SAMURAI SHAKUHACHI WIND",      "Japanese Bamboo Flute (Hirajoshi)  |  Sweeping Muraiki Breath Chiff & Air-Jet Overblow", juce::Colour(0xFF9AC2A0) },
    { 13.0, 19.2, "03", "MIDNIGHT ERHU SOLO",           "Chinese Bowed Spike Fiddle  |  Expressive Portamento Glide & Python-Skin Vocal Vibrato", juce::Colour(0xFFD76E3B) },
    { 19.2, 25.4, "04", "DAMASCUS OUD  ->  VARANASI SITAR", "Bayati Quarter-Tone Maqam Lute  ->  Curved-Bridge Jawari Buzz & Sympathetic Taraf",   juce::Colour(0xFFE59A4B) },
    { 25.4, 31.5, "05", "SHERLOCK CIMBALOM TENSION",    "Triple-Course Hammered Dulcimer  |  Mallet Hardness Sweep + Ping-Pong Temple Echo",      juce::Colour(0xFFD85B42) }
};

void setParamPlain(worldx::WorldXAudioProcessor& proc, const char* id, float plainValue)
{
    if (auto* p = proc.getAPVTS().getParameter(id))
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

std::vector<NoteEvent> buildCinemaScore()
{
    std::vector<NoteEvent> ev;
    auto add = [&](double t0, double dur, int midi, float vel) {
        ev.push_back({ t0, t0 + dur, midi, vel });
    };

    // =========================================================================
    // SCENE 1 (0.0 - 6.8s): 01 Desert Duduk Lament (D Dorian, soulful mono-legato)
    // =========================================================================
    add(0.18, 1.40, 62, 0.80f); // D4
    add(1.48, 0.78, 65, 0.84f); // F4 (legato overlap)
    add(2.18, 1.15, 64, 0.86f); // E4
    add(3.25, 0.82, 62, 0.78f); // D4
    add(4.00, 0.88, 60, 0.74f); // C4
    add(4.80, 1.65, 62, 0.88f); // D4 mournful hold

    // =========================================================================
    // SCENE 2 (6.8 - 13.0s): 02 Samurai Shakuhachi Wind (D Hirajoshi: D, E, F, A, Bb)
    // =========================================================================
    add(7.00, 1.20, 69, 0.84f); // A4
    add(8.12, 0.78, 65, 0.80f); // F4
    add(8.84, 0.95, 64, 0.86f); // E4
    add(9.72, 1.10, 70, 0.92f); // Bb4 (dramatic muraiki chiff peak!)
    add(10.75, 0.85, 69, 0.84f); // A4
    add(11.52, 1.25, 74, 0.90f); // D5 overblow shimmer

    // =========================================================================
    // SCENE 3 (13.0 - 19.2s): 03 Midnight Erhu Solo (Expressive legato slides)
    // =========================================================================
    add(13.18, 1.05, 69, 0.82f); // A4
    add(14.14, 0.92, 72, 0.88f); // C5 (portamento glide up)
    add(14.98, 1.22, 76, 0.92f); // E5 (soaring singing cry)
    add(16.12, 0.74, 74, 0.84f); // D5
    add(16.78, 0.78, 72, 0.82f); // C5
    add(17.48, 1.45, 69, 0.86f); // A4 vibrato settle

    // =========================================================================
    // SCENE 4a (19.2 - 22.3s): Damascus Oud in Bayati Quarter-Tone Maqam (Root D)
    // Note: E4 (64) is microtonally lowered by -50 cents (neutral 2nd!)
    // =========================================================================
    add(19.35, 0.45, 50, 0.88f); // D3
    add(19.72, 0.40, 57, 0.82f); // A3
    add(20.06, 0.48, 62, 0.88f); // D4
    add(20.46, 0.52, 64, 0.90f); // E4 (quarter-tone Bayati neutral 2nd!)
    add(20.92, 0.48, 65, 0.86f); // F4
    add(21.34, 0.42, 64, 0.84f); // E4 (quarter-tone!)
    add(21.70, 0.52, 62, 0.86f); // D4

    // =========================================================================
    // SCENE 4b (22.3 - 25.4s): Varanasi Sitar Jawari (Bhairav Raga + Taraf Strings)
    // =========================================================================
    add(22.42, 0.85, 50, 0.94f); // D3 deep metallic jawari buzz
    add(23.02, 0.58, 57, 0.86f); // A3
    add(23.48, 0.62, 63, 0.90f); // Eb4 (komal re)
    add(23.98, 0.64, 66, 0.92f); // F#4
    add(24.48, 0.85, 62, 0.94f); // D4 + sympathetic taraf ring

    // =========================================================================
    // SCENE 5 (25.4 - 31.5s): Sherlock Cimbalom Tension (Hammered Dulcimer Ostinato)
    // =========================================================================
    const int ostinato[] = {
        50, 57, 62, 65, 64, 62, 61, 57,
        50, 62, 65, 69, 70, 69, 65, 64
    };
    for (int i = 0; i < 16; ++i)
    {
        const double t0 = 25.55 + static_cast<double>(i) * 0.195;
        const float vel = 0.80f + 0.01f * static_cast<float>(i);
        add(t0, 0.42, ostinato[i], std::min(0.96f, vel));
    }
    // Dramatic closing rolled Cimbalom Dm9 chord at 28.75s with long shimmering temple tail!
    add(28.75, 2.15, 50, 0.96f); // D3
    add(28.79, 2.12, 57, 0.90f); // A3
    add(28.83, 2.08, 62, 0.92f); // D4
    add(28.87, 2.04, 65, 0.90f); // F4
    add(28.91, 2.00, 69, 0.94f); // A4
    add(28.95, 1.96, 76, 0.92f); // E5

    return ev;
}

void drawBackdropAndOverlay(juce::Graphics& g,
                            const juce::Image& synthFrame,
                            double timeSec,
                            const SceneInfo& scene,
                            const std::string& liveActionText)
{
    // 1. Artisanal warm obsidian-ebony & sandstone studio backdrop with ambient spotlight
    juce::ColourGradient bgGrad(juce::Colour(0xFF211A15), kVideoW * 0.5f, kVideoH * 0.46f,
                                juce::Colour(0xFF0A0807), 0.0f, 0.0f, true);
    g.setGradientFill(bgGrad);
    g.fillRect(0, 0, kVideoW, kVideoH);

    // Warm ambient aura matched to current scene accent
    juce::ColourGradient aura(scene.accent.withAlpha(0.15f), kVideoW * 0.5f, kVideoH * 0.50f,
                              scene.accent.withAlpha(0.0f), kVideoW * 0.5f, 45.0f, true);
    g.setGradientFill(aura);
    g.fillRect(0, 0, kVideoW, kVideoH);

    // 2. Top Studio Header Bar (y = 0 .. 84, aligned to x = 96 .. 1824)
    const juce::Font brandFont(juce::FontOptions(32.0f, juce::Font::bold));
    g.setFont(brandFont);
    const int worldW = static_cast<int>(std::ceil(juce::GlyphArrangement::getStringWidth(brandFont, "WORLD")));
    g.setColour(juce::Colour(0xFFE2AE5B));
    g.drawText("WORLD", 96, 20, worldW + 4, 38, juce::Justification::centredLeft, false);
    g.setColour(juce::Colour(0xFFD76E3B));
    g.drawText("X", 96 + worldW + 1, 20, 34, 38, juce::Justification::centredLeft, false);

    g.setColour(juce::Colour(0xFFA8937B));
    g.setFont(juce::FontOptions(13.5f, juce::Font::bold));
    g.drawText("PURE-DSP PHYSICAL WORLD CINEMA SUITE  |  ZERO SAMPLES",
               96 + worldW + 44, 28, 560, 22, juce::Justification::centredLeft, false);

    // Live action pill on top right
    if (!liveActionText.empty())
    {
        const auto pill = juce::Rectangle<float>(1155.0f, 22.0f, 540.0f, 34.0f);
        g.setColour(juce::Colour(0xFF17120F));
        g.fillRoundedRectangle(pill, 6.0f);
        g.setColour(scene.accent.withAlpha(0.85f));
        g.drawRoundedRectangle(pill, 6.0f, 1.4f);

        // Glowing indicator dot
        g.setColour(scene.accent);
        g.fillEllipse(pill.getX() + 14.0f, pill.getCentreY() - 4.5f, 9.0f, 9.0f);

        g.setColour(juce::Colour(0xFFF3E6D3));
        g.setFont(juce::FontOptions(13.5f, juce::Font::bold));
        g.drawFittedText(liveActionText, pill.withTrimmedLeft(30.0f).withTrimmedRight(10.0f).toNearestInt(),
                         juce::Justification::centredLeft, 1);
    }

    // Timecode readout
    g.setColour(juce::Colour(0xFFA8937B));
    g.setFont(juce::FontOptions(15.0f, juce::Font::bold));
    const std::string tc = formatTime(timeSec) + " / " + formatTime(kDurationSec);
    g.drawText(tc, 1708, 27, 116, 24, juce::Justification::centredRight, false);

    // Burnished bronze-terracotta accent divider under top bar
    juce::ColourGradient ruleGrad(juce::Colour(0xFFD76E3B), 96.0f, 70.0f,
                                  juce::Colour(0xFFE2AE5B), 1824.0f, 70.0f, false);
    g.setGradientFill(ruleGrad);
    g.fillRect(96.0f, 70.0f, 1728.0f, 2.0f);

    // 3. Drop shadow & Crisp Supersampled WORLDX Plugin Window centered at (250, 90, 1420, 852)
    // Exact 5:3 aspect ratio matching 1200x720 native editor!
    const int synthW = 1420;
    const int synthH = 852;
    const int synthX = (kVideoW - synthW) / 2; // 250
    const int synthY = 90;

    for (int i = 1; i <= 5; ++i)
    {
        g.setColour(juce::Colours::black.withAlpha(0.16f));
        g.fillRoundedRectangle(static_cast<float>(synthX - i * 3),
                               static_cast<float>(synthY + i * 4),
                               static_cast<float>(synthW + i * 6),
                               static_cast<float>(synthH + i * 4),
                               10.0f);
    }

    g.setOpacity(1.0f);
    g.setImageResamplingQuality(juce::Graphics::highResamplingQuality);
    g.drawImage(synthFrame, synthX, synthY, synthW, synthH,
                0, 0, synthFrame.getWidth(), synthFrame.getHeight());

    g.setColour(juce::Colour(0xFF6B523B).withAlpha(0.65f));
    g.drawRoundedRectangle(static_cast<float>(synthX), static_cast<float>(synthY),
                           static_cast<float>(synthW), static_cast<float>(synthH), 8.0f, 1.2f);

    // 4. Bottom Scene Caption Card & Timeline Progress Bar (y = 960 .. 1066)
    const auto card = juce::Rectangle<float>(96.0f, 960.0f, 1728.0f, 76.0f);
    g.setColour(juce::Colour(0xFF17120F));
    g.fillRoundedRectangle(card, 7.0f);
    g.setColour(juce::Colour(0xFF4E3B2B));
    g.drawRoundedRectangle(card, 7.0f, 1.2f);

    // Scene number badge
    const auto badgeRect = juce::Rectangle<float>(card.getX() + 18.0f, card.getY() + 14.0f, 62.0f, 48.0f);
    g.setColour(juce::Colour(0xFF0E0B09));
    g.fillRoundedRectangle(badgeRect, 5.0f);
    g.setColour(scene.accent);
    g.drawRoundedRectangle(badgeRect, 5.0f, 1.5f);
    g.setFont(juce::FontOptions(26.0f, juce::Font::bold));
    g.drawText(scene.badge, badgeRect.toNearestInt(), juce::Justification::centred, false);

    // Scene Title + Subtitle
    g.setColour(juce::Colour(0xFFF3E6D3));
    g.setFont(juce::FontOptions(21.5f, juce::Font::bold));
    g.drawFittedText(scene.title, static_cast<int>(badgeRect.getRight() + 20), static_cast<int>(card.getY() + 12),
                     980, 26, juce::Justification::centredLeft, 1);

    g.setColour(juce::Colour(0xFFB59F85));
    g.setFont(juce::FontOptions(14.5f, juce::Font::plain));
    g.drawFittedText(scene.subtitle, static_cast<int>(badgeRect.getRight() + 20), static_cast<int>(card.getY() + 41),
                     1240, 22, juce::Justification::centredLeft, 1);

    // 5 Scene pills on right side of bottom card
    const float dotsStartX = card.getRight() - 254.0f;
    for (size_t i = 0; i < kScenes.size(); ++i)
    {
        const bool active = (timeSec >= kScenes[i].startSec && timeSec < kScenes[i].endSec);
        const float dx = dotsStartX + static_cast<float>(i) * 46.0f;
        const auto pRect = juce::Rectangle<float>(dx, card.getCentreY() - 13.0f, 38.0f, 26.0f);
        g.setColour(active ? kScenes[i].accent : juce::Colour(0xFF251E19));
        g.fillRoundedRectangle(pRect, 4.0f);
        g.setColour(active ? juce::Colour(0xFF14100D) : juce::Colour(0xFF8A755E));
        g.setFont(juce::FontOptions(12.5f, juce::Font::bold));
        g.drawText(kScenes[i].badge, pRect.toNearestInt(), juce::Justification::centred, false);
    }

    // Bottom Timeline Progress Bar
    const float prog = std::clamp(static_cast<float>(timeSec / kDurationSec), 0.0f, 1.0f);
    const auto barBg = juce::Rectangle<float>(96.0f, 1048.0f, 1728.0f, 6.0f);
    g.setColour(juce::Colour(0xFF251E19));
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
                                  : juce::File::getCurrentWorkingDirectory().getChildFile("worldx_demo.mp4");
    const juce::File tempWav = outMp4.getSiblingFile("worldx_demo_track.wav");
    const juce::File tempSilentMp4 = outMp4.getSiblingFile("worldx_demo_silent.mp4");

    tempSilentMp4.deleteFile();
    tempWav.deleteFile();
    outMp4.deleteFile();

    worldx::WorldXAudioProcessor processor;
    processor.prepareToPlay(kSampleRate, kSamplesPerFrame);

    auto editor = std::make_unique<worldx::WorldXAudioProcessorEditor>(processor);
    editor->setBounds(0, 0, editor->getWidth(), editor->getHeight());

    const auto score = buildCinemaScore();
    juce::AudioBuffer<float> fullAudio(2, kTotalFrames * kSamplesPerFrame);
    fullAudio.clear();

    // Stream raw 1080p BGRA frames directly into Homebrew ffmpeg stdin (zero huge raw files)
    const std::string ffmpegBin = "/opt/homebrew/bin/ffmpeg";
    std::string ffmpegCmd =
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
    bool switchedToSitar = false;

    std::cout << "Rendering " << kTotalFrames << " synchronized 1080p frames (" << kDurationSec
              << "s @ 30fps, 1600 samples/frame @ 48kHz)...\n";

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

        // Clean scene transition + preset load
        juce::MidiBuffer midi;
        if (sceneIdx != lastSceneIdx)
        {
            if (lastSceneIdx >= 0)
            {
                juce::MidiBuffer flushMidi;
                flushMidi.addEvent(juce::MidiMessage::allNotesOff(1), 0);
                flushMidi.addEvent(juce::MidiMessage::controllerEvent(1, 1, 0), 0);
                processor.processBlock(frameAudio, flushMidi);
            }

            if (sceneIdx == 0)
            {
                // Scene 1: 01 Desert Duduk Lament (D Dorian + Tanpura + Canyon)
                processor.applyFactoryPreset(0);
                setParamPlain(processor, worldx::param::droneLevel, 0.30f);
                setParamPlain(processor, worldx::param::reverbMix, 0.54f);
            }
            else if (sceneIdx == 1)
            {
                // Scene 2: 02 Samurai Shakuhachi Wind in Hirajoshi scale
                processor.applyFactoryPreset(1);
                setParamPlain(processor, worldx::param::scale, static_cast<float>(static_cast<int>(worldx::dsp::ScaleType::Hirajoshi)));
                setParamPlain(processor, worldx::param::rootNote, 2.0f); // D
                setParamPlain(processor, worldx::param::jawari, 0.25f);
            }
            else if (sceneIdx == 2)
            {
                // Scene 3: 03 Midnight Erhu Solo
                processor.applyFactoryPreset(2);
                setParamPlain(processor, worldx::param::glideSec, 0.08f);
                setParamPlain(processor, worldx::param::vibratoDepth, 0.48f);
            }
            else if (sceneIdx == 3)
            {
                // Scene 4a: 04 Damascus Oud with Bayati Quarter-Tone Maqam!
                processor.applyFactoryPreset(3);
                setParamPlain(processor, worldx::param::scale, static_cast<float>(static_cast<int>(worldx::dsp::ScaleType::BayatiQuarterTone)));
                setParamPlain(processor, worldx::param::rootNote, 2.0f); // D
                setParamPlain(processor, worldx::param::droneLevel, 0.22f);
                switchedToSitar = false;
            }
            else if (sceneIdx == 4)
            {
                // Scene 5: 05 Sherlock Cimbalom Tension
                processor.applyFactoryPreset(4);
                setParamPlain(processor, worldx::param::spaceType, static_cast<float>(static_cast<int>(worldx::dsp::SpaceType::Temple)));
                setParamPlain(processor, worldx::param::exciter, 0.42f);
                setParamPlain(processor, worldx::param::echoMix, 0.16f);
                setParamPlain(processor, worldx::param::reverbMix, 0.42f);
            }

            lastSceneIdx = sceneIdx;
        }

        // Mid-Scene 4 transition: Oud -> 07 Varanasi Sitar Jawari at 22.30s
        if (sceneIdx == 3 && !switchedToSitar && t0 >= 22.30)
        {
            switchedToSitar = true;
            juce::MidiBuffer flushMidi;
            flushMidi.addEvent(juce::MidiMessage::allNotesOff(1), 0);
            processor.processBlock(frameAudio, flushMidi);

            processor.applyFactoryPreset(6); // 07 Varanasi Sitar Jawari (Bhairav Raga)
            setParamPlain(processor, worldx::param::jawari, 0.62f);
            setParamPlain(processor, worldx::param::sympathetic, 0.68f);
            setParamPlain(processor, worldx::param::droneLevel, 0.36f);
        }

        // Real-time automated expressive knob & CC1 choreography
        std::string liveAction;
        if (sceneIdx == 0)
        {
            const float cc1Norm = (t0 < 3.4)
                                      ? smoothLerp(t0, 0.2, 3.4, 0.35f, 0.92f)
                                      : smoothLerp(t0, 3.4, 6.4, 0.92f, 0.62f);
            midi.addEvent(juce::MidiMessage::controllerEvent(1, 1, static_cast<int>(std::round(cc1Norm * 127.0f))), 0);
            setParamPlain(processor, worldx::param::expression, smoothLerp(t0, 0.2, 5.8, 0.68f, 0.88f));
            setParamPlain(processor, worldx::param::bodyRes, smoothLerp(t0, 0.2, 5.8, 0.72f, 0.88f));
            liveAction = "CC1 BREATH SWELL  |  DORIAN DESERT + TANPURA";
        }
        else if (sceneIdx == 1)
        {
            const float chiffSweep = (t0 < 10.6)
                                         ? smoothLerp(t0, 7.0, 10.6, 0.24f, 0.95f)
                                         : smoothLerp(t0, 10.6, 12.8, 0.95f, 0.58f);
            setParamPlain(processor, worldx::param::jawari, chiffSweep);
            setParamPlain(processor, worldx::param::exciter, smoothLerp(t0, 7.0, 11.4, 0.48f, 0.86f));
            midi.addEvent(juce::MidiMessage::controllerEvent(1, 1, static_cast<int>(std::round(smoothLerp(t0, 7.0, 11.5, 58.0f, 114.0f)))), 0);
            liveAction = "SWEEPING MURAIKI CHIFF  |  HIRAJOSHI OVERBLOW";
        }
        else if (sceneIdx == 2)
        {
            setParamPlain(processor, worldx::param::glideSec, smoothLerp(t0, 13.2, 16.5, 0.08f, 0.165f));
            setParamPlain(processor, worldx::param::vibratoDepth, smoothLerp(t0, 13.5, 18.2, 0.46f, 0.78f));
            midi.addEvent(juce::MidiMessage::controllerEvent(1, 1, static_cast<int>(std::round(smoothLerp(t0, 13.2, 16.0, 76.0f, 118.0f)))), 0);
            liveAction = "PORTAMENTO GLIDE  |  PYTHON-SKIN VIBRATO";
        }
        else if (sceneIdx == 3)
        {
            if (!switchedToSitar)
            {
                setParamPlain(processor, worldx::param::jawari, smoothLerp(t0, 19.3, 22.1, 0.44f, 0.72f));
                liveAction = "BAYATI 1/4-TONE OUD  |  DOUBLE-COURSE RISHA";
            }
            else
            {
                setParamPlain(processor, worldx::param::jawari, smoothLerp(t0, 22.4, 25.0, 0.62f, 0.96f));
                setParamPlain(processor, worldx::param::sympathetic, smoothLerp(t0, 22.4, 25.0, 0.68f, 0.95f));
                liveAction = "SITAR JAWARI BUZZ  +  SYMPATHETIC TARAF";
            }
        }
        else if (sceneIdx == 4)
        {
            setParamPlain(processor, worldx::param::exciter, smoothLerp(t0, 25.5, 29.0, 0.42f, 0.96f));
            setParamPlain(processor, worldx::param::echoMix, smoothLerp(t0, 25.5, 29.2, 0.16f, 0.44f));
            setParamPlain(processor, worldx::param::reverbDecay, smoothLerp(t0, 25.5, 29.5, 0.52f, 0.78f));
            liveAction = (t0 < 28.75)
                             ? "MALLET HARDNESS SWEEP  |  PING-PONG TEMPLE ECHO"
                             : "CIMBALOM FINALE CHORD  |  TEMPLE FDN TAIL";
        }

        // Gather sample-accurate MIDI note events in [t0, t1)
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

        // Render exact 1600 samples of stereo pure-DSP audio
        frameAudio.clear();
        processor.processBlock(frameAudio, midi);

        const int dstStart = frame * kSamplesPerFrame;
        fullAudio.copyFrom(0, dstStart, frameAudio, 0, 0, kSamplesPerFrame);
        fullAudio.copyFrom(1, dstStart, frameAudio, 1, 0, kSamplesPerFrame);

        // Synchronously update all plugin UI controls, tabs, visualizer, meters & keyboard
        editor->refreshVisualState();
        const auto synthSnap = editor->createComponentSnapshot(editor->getLocalBounds(), true, 2.0f);

        // Compose 1920x1080 studio frame
        {
            juce::Graphics g(canvas);
            drawBackdropAndOverlay(g, synthSnap, t0, kScenes[static_cast<size_t>(sceneIdx)], liveAction);
        }

        // Stream raw BGRA pixels straight into ffmpeg stdin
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
        return 1;
    }

    // Gentle 200ms fade-out at end of audio track
    const int fadeSamples = static_cast<int>(0.20 * kSampleRate);
    const int totalAudioSamples = fullAudio.getNumSamples();
    for (int i = 0; i < fadeSamples; ++i)
    {
        const float g = static_cast<float>(fadeSamples - i) / static_cast<float>(fadeSamples);
        const int idx = totalAudioSamples - fadeSamples + i;
        fullAudio.setSample(0, idx, fullAudio.getSample(0, idx) * g);
        fullAudio.setSample(1, idx, fullAudio.getSample(1, idx) * g);
    }

    // Write temporary synchronized 24-bit / 48 kHz stereo WAV for AAC muxing
    {
        juce::WavAudioFormat wavFormat;
        if (auto stream = std::unique_ptr<juce::FileOutputStream>(tempWav.createOutputStream()))
        {
            if (auto writer = std::unique_ptr<juce::AudioFormatWriter>(
                    wavFormat.createWriterFor(stream.get(), kSampleRate, 2, 24, {}, 0)))
            {
                stream.release();
                writer->writeFromAudioSampleBuffer(fullAudio, 0, totalAudioSamples);
            }
        }
    }

    // Mux video + 256 kbps AAC stereo audio with +faststart
    std::string muxCmd =
        ffmpegBin + " -y -loglevel warning "
        "-i \"" + tempSilentMp4.getFullPathName().toStdString() + "\" "
        "-i \"" + tempWav.getFullPathName().toStdString() + "\" "
        "-c:v copy -c:a aac -b:a 256k -movflags +faststart -shortest "
        "\"" + outMp4.getFullPathName().toStdString() + "\"";

    if (std::system(muxCmd.c_str()) != 0)
    {
        std::cerr << "ffmpeg audio muxing failed!\n";
        return 1;
    }

    // Clean up temporary intermediate files
    tempSilentMp4.deleteFile();
    tempWav.deleteFile();

    std::cout << "\nSUCCESS! Rendered synchronized 1080p 30fps demo video: "
              << outMp4.getFullPathName() << "\n";
    return 0;
}
