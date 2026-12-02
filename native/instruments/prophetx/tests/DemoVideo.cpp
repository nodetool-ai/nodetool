#include "PluginEditor.h"
#include "PluginProcessor.h"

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

namespace
{

constexpr double kSampleRate = 48000.0;
constexpr int kFps = 30;
constexpr int kSamplesPerFrame = static_cast<int>(kSampleRate) / kFps; // 1600 samples/frame (exact!)
constexpr double kDurationSec = 30.5;
constexpr int kTotalFrames = static_cast<int>(kDurationSec * kFps);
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
    {  0.0,  6.5, "11", "PROPHET BRASS '78",        "5-Voice Analog Polyphony  |  REV 3 (CEM3320) Cutoff Swell + Vintage Bloom",   juce::Colour(0xFFE63829) },
    {  6.5, 13.0, "12", "SYNC LEAD (CARS)",         "Unison Mode  |  OSC B -> OSC A Hard Sync + Poly-Mod FILT ENV -> FREQ A",     juce::Colour(0xFFF29A2E) },
    { 13.0, 19.0, "14", "POLY-MOD BELL FM",         "Per-Voice Audio-Rate Poly-Mod  |  OSC B -> FILTER & FREQ A Metallic FM",     juce::Colour(0xFFD8B264) },
    { 19.0, 24.5, "13", "WARM REV2 STRINGS",        "Live Filter Switch to REV 2 (SSM2040)  +  Vintage Drift + BBD Stereo Chorus",juce::Colour(0xFFE07034) },
    { 24.5, 30.5, "16", "BLADE SWELL  (10-VOICE)",  "Prophet-10 10-Voice Mode  |  SSM2040 Lush Swell + Vintage Plate Reverb",     juce::Colour(0xFFE63829) }
};

void setParamReal(prophetx::ProphetXAudioProcessor& proc, const char* id, float realValue)
{
    if (auto* p = proc.apvts.getParameter(id))
        p->setValueNotifyingHost(p->convertTo0to1(realValue));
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
    auto addChord = [&](double t0, double t1, std::initializer_list<int> notes, float vel = 0.88f) {
        for (int n : notes)
            events.push_back({ t0, t1, n, vel });
    };

    // -------------------------------------------------------------------------
    // Scene 1 (0.0 - 6.5s): Prophet Brass '78 — iconic 5-voice analog brass chords
    // -------------------------------------------------------------------------
    addChord(0.15, 1.55, { 48, 55, 60, 64, 67 }, 0.88f); // Cmaj
    addChord(1.68, 3.05, { 45, 52, 57, 60, 64 }, 0.86f); // Am
    addChord(3.18, 4.55, { 41, 48, 53, 57, 60 }, 0.88f); // Fmaj
    addChord(4.68, 6.20, { 43, 50, 55, 59, 62 }, 0.90f); // Gmaj

    // -------------------------------------------------------------------------
    // Scene 2 (6.5 - 13.0s): Sync Lead (Cars) — expressive Hard Sync mono/unison lead
    // -------------------------------------------------------------------------
    const std::vector<std::tuple<double, double, int, float>> leadNotes = {
        {  6.70,  7.18, 60, 0.92f },
        {  7.22,  7.68, 64, 0.90f },
        {  7.72,  8.18, 67, 0.92f },
        {  8.22,  9.05, 72, 0.95f }, // High C5 sync tear + pitch scoop
        {  9.12,  9.52, 71, 0.90f },
        {  9.56,  9.98, 67, 0.90f },
        { 10.02, 10.72, 69, 0.92f },
        { 10.78, 11.20, 64, 0.88f },
        { 11.24, 11.68, 67, 0.90f },
        { 11.72, 12.75, 72, 0.94f }  // Sustained C5 + mod wheel vibrato
    };
    for (const auto& [t0, t1, note, vel] : leadNotes)
        events.push_back({ t0, t1, note, vel });

    // -------------------------------------------------------------------------
    // Scene 3 (13.0 - 19.0s): Poly-Mod Bell FM — shimmering audio-rate FM arpeggio & chords
    // -------------------------------------------------------------------------
    const int bellArp[] = { 60, 67, 72, 76, 74, 69, 71, 79, 76, 72, 67, 74 };
    for (int i = 0; i < 12; ++i)
    {
        const double t0 = 13.18 + i * 0.34;
        events.push_back({ t0, t0 + 0.30, bellArp[i], 0.88f });
    }
    addChord(17.35, 18.65, { 60, 67, 72, 76, 79 }, 0.86f); // Shimmering FM bell chord

    // -------------------------------------------------------------------------
    // Scene 4 (19.0 - 24.5s): Warm Rev2 Strings — live switch to SSM2040 + Vintage drift
    // -------------------------------------------------------------------------
    addChord(19.15, 21.00, { 45, 52, 60, 64, 67 }, 0.85f); // Am7 (starts Rev 3 -> flips Rev 2 @ 20.1s!)
    addChord(21.12, 22.75, { 41, 48, 57, 60, 64 }, 0.85f); // Fmaj7 (pure Rev 2 SSM2040)
    addChord(22.88, 24.25, { 43, 50, 59, 62, 67 }, 0.86f); // G6 (lush BBD chorus + vintage)

    // -------------------------------------------------------------------------
    // Scene 5 (24.5 - 30.5s): Blade Swell (10-Voice Prophet-10 Finale!)
    // -------------------------------------------------------------------------
    addChord(24.70, 26.25, { 41, 48, 53, 57, 60, 64, 67, 72 }, 0.86f); // 8-voice Fmaj9
    addChord(26.40, 29.15, { 36, 48, 55, 60, 64, 67, 71, 74, 76, 79 }, 0.90f); // Massive 10-voice Cmaj9 finale!

    return events;
}

void drawBackdropAndOverlay(juce::Graphics& g,
                            const juce::Image& synthFrame,
                            double timeSec,
                            const SceneInfo& scene,
                            const std::string& liveActionText)
{
    // 1. Warm obsidian studio backdrop with subtle walnut-tinted radial spotlight
    juce::ColourGradient bgGrad(juce::Colour(0xFF1D1816), kVideoW * 0.5f, kVideoH * 0.45f,
                                juce::Colour(0xFF09090B), 0.0f, 0.0f, true);
    g.setGradientFill(bgGrad);
    g.fillRect(0, 0, kVideoW, kVideoH);

    // Ambient accent aura matching current scene
    juce::ColourGradient aura(scene.accent.withAlpha(0.13f), kVideoW * 0.5f, kVideoH * 0.50f,
                              scene.accent.withAlpha(0.0f), kVideoW * 0.5f, 40.0f, true);
    g.setGradientFill(aura);
    g.fillRect(0, 0, kVideoW, kVideoH);

    // Aligned studio frame column: x = 192 .. 1728 (width = 1536, matching 1.2x of 1280x720!)
    constexpr int kColX = 192;
    constexpr int kColW = 1536;

    // 2. Top Studio Header Bar (y = 14 .. 80)
    g.setColour(juce::Colour(0xFFD8B264)); // Sequential Gold
    g.setFont(juce::FontOptions(30.0f, juce::Font::bold));
    g.drawText("PROPHET-X", kColX, 20, 186, 36, juce::Justification::centredLeft);

    g.setColour(juce::Colour(0xFFE63829)); // Crimson 5 badge
    g.fillRoundedRectangle(static_cast<float>(kColX + 188), 23.0f, 36.0f, 30.0f, 4.0f);
    g.setColour(juce::Colours::white);
    g.setFont(juce::FontOptions(23.0f, juce::Font::bold));
    g.drawText("5", kColX + 188, 23, 36, 30, juce::Justification::centred);

    g.setColour(juce::Colour(0xFFA7A29A));
    g.setFont(juce::FontOptions(13.5f, juce::Font::bold));
    g.drawText("PURE CIRCUIT-MODELED ANALOG SYNTHESIZER  |  ZERO SAMPLES",
               kColX + 240, 29, 580, 20, juce::Justification::centredLeft);

    // Live action pill on top right
    if (!liveActionText.empty())
    {
        const auto pill = juce::Rectangle<float>(static_cast<float>(kColX + kColW - 560), 21.0f, 444.0f, 34.0f);
        g.setColour(juce::Colour(0xFF131317));
        g.fillRoundedRectangle(pill, 6.0f);
        g.setColour(scene.accent.withAlpha(0.88f));
        g.drawRoundedRectangle(pill, 6.0f, 1.4f);

        // Glowing indicator dot
        g.setColour(scene.accent.withAlpha(0.35f));
        g.fillEllipse(pill.getX() + 10.0f, pill.getCentreY() - 8.0f, 16.0f, 16.0f);
        g.setColour(scene.accent);
        g.fillEllipse(pill.getX() + 13.5f, pill.getCentreY() - 4.5f, 9.0f, 9.0f);

        g.setColour(juce::Colours::white);
        g.setFont(juce::FontOptions(13.2f, juce::Font::bold));
        g.drawFittedText(liveActionText, pill.withTrimmedLeft(30.0f).withTrimmedRight(8.0f).toNearestInt(),
                         juce::Justification::centredLeft, 1);
    }

    // Timecode
    g.setColour(juce::Colour(0xFF96918A));
    g.setFont(juce::FontOptions(14.5f, juce::Font::bold));
    const std::string tc = formatTime(timeSec) + " / " + formatTime(kDurationSec);
    g.drawText(tc, kColX + kColW - 106, 27, 106, 22, juce::Justification::centredRight);

    // Sequential gold + crimson hairline accent bar
    g.setColour(juce::Colour(0xFFD8B264));
    g.fillRect(static_cast<float>(kColX), 70.0f, static_cast<float>(kColW) * 0.5f, 2.2f);
    g.setColour(juce::Colour(0xFFE63829));
    g.fillRect(static_cast<float>(kColX) + static_cast<float>(kColW) * 0.5f, 70.0f, static_cast<float>(kColW) * 0.5f, 2.2f);

    // 3. Soft drop shadow & Crisp 1536x864 (exact 16:9) PROPHET-X 5 Hardware Panel
    constexpr int synthX = kColX;
    constexpr int synthY = 86;
    constexpr int synthW = kColW;  // 1536
    constexpr int synthH = 864;    // 1536 * 9 / 16 = 864 exact!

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

    g.setColour(juce::Colours::white.withAlpha(0.10f));
    g.drawRect(synthX, synthY, synthW, synthH, 1);

    // 4. Bottom Scene Caption Card & Progress Bar (y = 964 .. 1060)
    const auto card = juce::Rectangle<float>(static_cast<float>(kColX), 964.0f, static_cast<float>(kColW), 74.0f);
    g.setColour(juce::Colour(0xFF131317));
    g.fillRoundedRectangle(card, 7.0f);
    g.setColour(juce::Colour(0xFF332E2C));
    g.drawRoundedRectangle(card, 7.0f, 1.2f);

    // Patch number badge (classic red LED box)
    const auto badgeRect = juce::Rectangle<float>(card.getX() + 16.0f, card.getY() + 14.0f, 62.0f, 46.0f);
    g.setColour(juce::Colour(0xFF0B0505));
    g.fillRoundedRectangle(badgeRect, 5.0f);
    g.setColour(scene.accent);
    g.drawRoundedRectangle(badgeRect, 5.0f, 1.5f);
    g.setColour(juce::Colour(0xFFFF3622));
    g.setFont(juce::FontOptions(27.0f, juce::Font::bold));
    g.drawText(scene.badge, badgeRect.toNearestInt(), juce::Justification::centred);

    // Scene Title + Subtitle
    g.setColour(juce::Colours::white);
    g.setFont(juce::FontOptions(21.5f, juce::Font::bold));
    g.drawText(scene.title, static_cast<int>(badgeRect.getRight() + 18), static_cast<int>(card.getY() + 12),
               760, 26, juce::Justification::centredLeft);

    g.setColour(juce::Colour(0xFFB5AFA6));
    g.setFont(juce::FontOptions(14.0f, juce::Font::plain));
    g.drawText(scene.subtitle, static_cast<int>(badgeRect.getRight() + 18), static_cast<int>(card.getY() + 40),
               1050, 22, juce::Justification::centredLeft);

    // 5 Scene pill badges on right side of caption card
    const float dotsStartX = card.getRight() - 244.0f;
    for (size_t i = 0; i < kScenes.size(); ++i)
    {
        const bool active = (timeSec >= kScenes[i].startSec && timeSec < kScenes[i].endSec);
        const float dx = dotsStartX + static_cast<float>(i) * 45.0f;
        const auto pRect = juce::Rectangle<float>(dx, card.getCentreY() - 12.0f, 36.0f, 24.0f);
        g.setColour(active ? kScenes[i].accent : juce::Colour(0xFF202127));
        g.fillRoundedRectangle(pRect, 4.0f);
        g.setColour(active ? juce::Colours::black : juce::Colour(0xFF837E78));
        g.setFont(juce::FontOptions(12.2f, juce::Font::bold));
        g.drawText(kScenes[i].badge, pRect.toNearestInt(), juce::Justification::centred);
    }

    // Timeline Progress Bar
    const float prog = std::clamp(static_cast<float>(timeSec / kDurationSec), 0.0f, 1.0f);
    const auto barBg = juce::Rectangle<float>(static_cast<float>(kColX), 1050.0f, static_cast<float>(kColW), 6.0f);
    g.setColour(juce::Colour(0xFF232226));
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
                                  : juce::File::getCurrentWorkingDirectory().getChildFile("prophetx_demo.mp4");
    const juce::File tempWav       = outMp4.getSiblingFile("prophetx_demo_video_audio.wav");
    const juce::File tempSilentMp4 = outMp4.getSiblingFile("prophetx_demo_video_silent.mp4");

    tempSilentMp4.deleteFile();
    tempWav.deleteFile();
    outMp4.deleteFile();

    prophetx::ProphetXAudioProcessor processor;
    processor.prepareToPlay(kSampleRate, kSamplesPerFrame);

    auto editor = std::make_unique<prophetx::ProphetXAudioProcessorEditor>(processor);
    editor->setBounds(0, 0, editor->getWidth(), editor->getHeight());

    const auto score = buildMusicalScore();
    juce::AudioBuffer<float> fullAudio(2, kTotalFrames * kSamplesPerFrame);
    fullAudio.clear();

    // Stream raw BGRA pixels straight into /opt/homebrew/bin/ffmpeg (zero massive temp frame dump!)
    const std::string ffmpegBin = "/opt/homebrew/bin/ffmpeg";
    const std::string ffmpegCmd =
        ffmpegBin + " -y -loglevel warning "
        "-f rawvideo -pix_fmt bgra -s 1920x1080 -r 30 -i - "
        "-c:v libx264 -preset medium -crf 18 -pix_fmt yuv420p "
        "\"" + tempSilentMp4.getFullPathName().toStdString() + "\"";

    FILE* ffmpegPipe = popen(ffmpegCmd.c_str(), "w");
    if (ffmpegPipe == nullptr)
    {
        std::cerr << "Failed to launch ffmpeg pipe: " << ffmpegCmd << "\n";
        return 1;
    }

    juce::Image canvas(juce::Image::ARGB, kVideoW, kVideoH, true);
    juce::AudioBuffer<float> frameAudio(2, kSamplesPerFrame);

    int lastSceneIdx = -1;
    std::cout << "Rendering " << kTotalFrames << " synchronized 1080p 30fps frames + 48kHz stereo audio...\n";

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

        // Apply scene preset transition cleanly on scene boundary
        if (sceneIdx != lastSceneIdx)
        {
            juce::MidiBuffer allOff;
            allOff.addEvent(juce::MidiMessage::allNotesOff(1), 0);
            processor.processBlock(frameAudio, allOff);
            processor.keyboardState.allNotesOff(0);
            processor.setPitchBendFromUi(0.0f);
            processor.setModWheelFromUi(0.0f);

            if (sceneIdx == 0)
            {
                processor.applyFactoryPreset(0); // 11 Prophet Brass '78
                setParamReal(processor, prophetx::ParamIDs::filterRev, 1.0f); // REV 3 CEM3320
                setParamReal(processor, prophetx::ParamIDs::voiceMode, 0.0f); // 5 VOICE
                setParamReal(processor, prophetx::ParamIDs::filterCutoff, 0.28f);
                setParamReal(processor, prophetx::ParamIDs::vintage, 0.18f);
            }
            else if (sceneIdx == 1)
            {
                processor.applyFactoryPreset(1); // 12 Sync Lead (Cars)
                setParamReal(processor, prophetx::ParamIDs::voiceMode, 0.0f); // 5 VOICE UNISON
            }
            else if (sceneIdx == 2)
            {
                processor.applyFactoryPreset(3); // 14 Poly-Mod Bell FM
                setParamReal(processor, prophetx::ParamIDs::voiceMode, 0.0f);
                setParamReal(processor, prophetx::ParamIDs::polyOscB, 0.30f);
            }
            else if (sceneIdx == 3)
            {
                processor.applyFactoryPreset(2); // 13 Warm Rev2 Strings
                setParamReal(processor, prophetx::ParamIDs::filterRev, 1.0f); // Start briefly Rev 3, flip to Rev 2 live!
                setParamReal(processor, prophetx::ParamIDs::vintage, 0.28f);
                setParamReal(processor, prophetx::ParamIDs::fxChorusOn, 0.0f);
            }
            else if (sceneIdx == 4)
            {
                processor.applyFactoryPreset(5); // 16 Blade Swell
                setParamReal(processor, prophetx::ParamIDs::filterRev, 0.0f); // REV 2 SSM2040
                setParamReal(processor, prophetx::ParamIDs::voiceMode, 1.0f); // 10 VOICE Prophet-10!
                setParamReal(processor, prophetx::ParamIDs::vintage, 0.56f);
                setParamReal(processor, prophetx::ParamIDs::filterCutoff, 0.20f);
                setParamReal(processor, prophetx::ParamIDs::fxReverbOn, 1.0f);
                setParamReal(processor, prophetx::ParamIDs::fxReverbMix, 0.30f);
            }
            lastSceneIdx = sceneIdx;
        }

        // Frame-accurate live knob, rocker, and wheel choreography!
        std::string liveAction;
        if (sceneIdx == 0)
        {
            setParamReal(processor, prophetx::ParamIDs::filterCutoff, smoothLerp(t0, 0.2, 5.8, 0.28f, 0.56f));
            setParamReal(processor, prophetx::ParamIDs::filterEnvAmt, smoothLerp(t0, 0.5, 5.6, 0.44f, 0.66f));
            setParamReal(processor, prophetx::ParamIDs::vintage,      smoothLerp(t0, 1.0, 5.8, 0.18f, 0.64f));
            liveAction = (t0 < 3.2)
                ? "REV 3 (CEM3320)  |  SWEEPING CUTOFF & ENV AMT"
                : "VINTAGE KNOB BLOOM  |  ANALOG VOICE DRIFT";
        }
        else if (sceneIdx == 1)
        {
            const float polySweep = (t0 < 9.8)
                ? smoothLerp(t0, 6.7, 9.8, 0.38f, 0.86f)
                : smoothLerp(t0, 9.8, 12.6, 0.86f, 0.52f);
            setParamReal(processor, prophetx::ParamIDs::polyFiltEnv, polySweep);

            float bend = 0.0f;
            float mod  = 0.0f;
            if (t0 >= 8.15 && t0 < 8.55)
            {
                bend = smoothLerp(t0, 8.15, 8.55, -0.82f, 0.0f);
                liveAction = "LIVE PITCH WHEEL SCOOP  |  HARD SYNC TEAR";
            }
            else if (t0 >= 11.75 && t0 < 12.85)
            {
                mod = smoothLerp(t0, 11.75, 12.45, 0.0f, 0.82f);
                liveAction = "MOD WHEEL VIBRATO  |  UNISON SYNC LEAD";
            }
            else
            {
                liveAction = "OSC B -> A HARD SYNC  |  POLY-MOD SWEEP";
            }
            processor.setPitchBendFromUi(bend);
            processor.setModWheelFromUi(mod);
        }
        else if (sceneIdx == 2)
        {
            const float fmAmt = (t0 < 16.5)
                ? smoothLerp(t0, 13.2, 16.5, 0.28f, 0.72f)
                : smoothLerp(t0, 16.5, 18.7, 0.72f, 0.48f);
            setParamReal(processor, prophetx::ParamIDs::polyOscB,  fmAmt);
            setParamReal(processor, prophetx::ParamIDs::filterRes, smoothLerp(t0, 13.2, 17.5, 0.44f, 0.64f));
            liveAction = "AUDIO-RATE POLY-MOD  |  OSC B -> FILTER & FREQ A";
        }
        else if (sceneIdx == 3)
        {
            if (t0 < 20.15)
            {
                setParamReal(processor, prophetx::ParamIDs::filterRev, 1.0f); // REV 3
                setParamReal(processor, prophetx::ParamIDs::fxChorusOn, 0.0f);
                liveAction = "FILTER: REV 3 (CEM3320) DRY";
            }
            else if (t0 < 21.85)
            {
                setParamReal(processor, prophetx::ParamIDs::filterRev, 0.0f); // REV 2 SSM2040!
                setParamReal(processor, prophetx::ParamIDs::fxChorusOn, 0.0f);
                liveAction = "SWITCHED TO REV 2 (SSM2040)  |  WARMER CORE!";
            }
            else
            {
                setParamReal(processor, prophetx::ParamIDs::filterRev, 0.0f);
                setParamReal(processor, prophetx::ParamIDs::fxChorusOn, 1.0f);
                setParamReal(processor, prophetx::ParamIDs::fxChorusMix, smoothLerp(t0, 21.85, 24.0, 0.28f, 0.56f));
                liveAction = "REV 2 (SSM2040) + BBD CHORUS + VINTAGE DRIFT";
            }
            setParamReal(processor, prophetx::ParamIDs::vintage, smoothLerp(t0, 19.3, 24.0, 0.28f, 0.78f));
        }
        else if (sceneIdx == 4)
        {
            setParamReal(processor, prophetx::ParamIDs::filterCutoff, smoothLerp(t0, 24.7, 28.8, 0.20f, 0.60f));
            setParamReal(processor, prophetx::ParamIDs::fxReverbMix,  smoothLerp(t0, 25.0, 29.0, 0.30f, 0.46f));
            const float mod = (t0 >= 27.2 && t0 < 29.4) ? smoothLerp(t0, 27.2, 28.6, 0.0f, 0.55f) : 0.0f;
            processor.setModWheelFromUi(mod);
            liveAction = "10-VOICE PROPHET-10 MODE  |  SSM2040 + PLATE";
        }

        // Gather sample-accurate MIDI events for this frame [t0, t1)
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

        const int dstStart = frame * kSamplesPerFrame;
        fullAudio.copyFrom(0, dstStart, frameAudio, 0, 0, kSamplesPerFrame);
        fullAudio.copyFrom(1, dstStart, frameAudio, 1, 0, kSamplesPerFrame);

        // Sync every knob, LED switch, 7-seg patch display, voice LED, wheel, keyboard, and oscilloscope!
        editor->refreshVisualState();
        const auto synthSnap = editor->createComponentSnapshot(editor->getLocalBounds(), true, 1.5f);

        // Composite 1920x1080 studio frame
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

    // Mux video + 256 kbps AAC stereo audio with faststart
    const std::string muxCmd =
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

    // Clean up temporary files
    tempSilentMp4.deleteFile();
    tempWav.deleteFile();

    std::cout << "\nSUCCESS! Rendered synchronized 1080p HD demo video: " << outMp4.getFullPathName() << "\n";
    return 0;
}
