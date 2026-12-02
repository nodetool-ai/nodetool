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
constexpr int kSamplesPerFrame = static_cast<int>(kSampleRate) / kFps; // 1600 samples/frame (exact sync!)
constexpr double kDurationSec = 31.0;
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
    {  0.0,  6.8, "01", "CATHEDRAL SATB AAH",
      "Auto-SATB 4-Part Sacred Choir  |  Live OO -> AH -> OH Vowel XY Morph & CC1 Dynamics Swell",
      juce::Colour(0xFFD8B26E) },
    {  6.8, 13.0, "05", "SOLO SOPRANO LAMENT",
      "Expressive Legato Soloist  |  Natural Delayed Vibrato Bloom & Portamento Glide",
      juce::Colour(0xFFE38B40) },
    { 13.0, 19.6, "15", "GREGORIAN BASSES -> REQUIEM TUTTI",
      "Dark Monastic Fifths Swelling into Massive 8x Fortissimo Cathedral SATB Tutti",
      juce::Colour(0xFFC84B3E) },
    { 19.6, 25.0, "08", "GOTHIC WHISPER CLUSTER",
      "Eerie Horror/Thriller Unvoiced Choral Whisper  |  Live Tract Shift & Breath Cluster",
      juce::Colour(0xFFB84A4A) },
    { 25.0, 31.0, "11", "SCI-FI CELESTIAL SHIMMER",
      "Angelic Ethereal Choir Finale  |  8x8 Modulated Cathedral FDN + Octave Shimmer Tail",
      juce::Colour(0xFFF0D49B) }
};

void setParamReal(choirx::ChoirXAudioProcessor& proc, const char* id, float realValue)
{
    if (auto* p = proc.getApvts().getParameter(id))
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

std::vector<NoteEvent> buildFilmScore()
{
    std::vector<NoteEvent> ev;
    auto addChord = [&](double t0, double t1, std::initializer_list<int> notes, float vel = 0.86f) {
        for (int n : notes)
            ev.push_back({ t0, t1, n, vel });
    };

    // Scene 1 (0.0 - 6.8s): Cathedral SATB Aah — lush 4-part sacred progression (Dm9 -> Bbmaj7 -> C6 -> Dm)
    addChord(0.12, 2.35, { 38, 50, 57, 65, 72 }, 0.84f); // Dm7 (Bass D2, Tenor D3/A3, Alto F4, Sop C5)
    addChord(2.38, 4.45, { 46, 53, 62, 65, 69 }, 0.88f); // Bbmaj7
    addChord(4.48, 6.50, { 48, 55, 60, 64, 72 }, 0.90f); // C major cathedral resolution

    // Scene 2 (6.8 - 13.0s): Solo Soprano Lament — overlapping legato melody with graceful glides
    ev.push_back({  6.95,  8.05, 69, 0.80f }); // A4
    ev.push_back({  7.98,  8.85, 72, 0.85f }); // C5 (overlaps for legato glide!)
    ev.push_back({  8.78, 10.05, 74, 0.90f }); // D5
    ev.push_back({  9.98, 11.15, 76, 0.92f }); // E5 (soaring vibrato peak!)
    ev.push_back({ 11.08, 11.85, 74, 0.84f }); // D5
    ev.push_back({ 11.78, 12.78, 69, 0.78f }); // A4 lament rest

    // Scene 3 (13.0 - 19.6s): Dark Gregorian Basses -> Epic Cathedral Requiem Tutti
    // Part A: Deep Gregorian monastic fifths (13.0 - 16.0s)
    addChord(13.10, 14.55, { 38, 45, 50 }, 0.88f); // D2 + A2 + D3
    addChord(14.58, 15.95, { 36, 43, 48 }, 0.90f); // C2 + G2 + C3
    // Part B: Massive 8x Fortissimo Cathedral Requiem Tutti (16.0 - 19.35s)
    addChord(16.05, 17.55, { 38, 45, 50, 57, 65, 69, 74 }, 0.95f); // Dm Tutti!
    addChord(17.58, 19.30, { 40, 47, 52, 59, 64, 71, 76 }, 0.96f); // E major dramatic climax!

    // Scene 4 (19.6 - 25.0s): Gothic Whisper Cluster — eerie horror chromatic cluster
    addChord(19.75, 22.35, { 54, 55, 61, 62 }, 0.84f); // F#3, G3, C#4, D4
    addChord(21.40, 24.65, { 67, 68, 73 },     0.90f); // Expanding haunting upper cluster

    // Scene 5 (25.0 - 31.0s): Sci-Fi Celestial Shimmer — angelic ethereal chord finale
    addChord(25.15, 27.45, { 40, 47, 56, 63, 68, 71 }, 0.84f); // Emaj9
    addChord(27.50, 29.65, { 45, 52, 61, 64, 68, 76 }, 0.88f); // Amaj9 celestial finale + 1.35s shimmer tail!

    return ev;
}

void drawStudioBackdropAndOverlay(juce::Graphics& g,
                                  const juce::Image& synthFrame,
                                  double timeSec,
                                  const SceneInfo& scene,
                                  const std::string& liveActionText)
{
    // 1. Deep Cathedral-Obsidian Studio Backdrop with subtle warm champagne spotlight
    juce::ColourGradient bgGrad(juce::Colour(0xFF171B24), kVideoW * 0.5f, kVideoH * 0.44f,
                                juce::Colour(0xFF07090D), 0.0f, 0.0f, true);
    g.setGradientFill(bgGrad);
    g.fillRect(0, 0, kVideoW, kVideoH);

    // Ambient golden/crimson aura matching active scene
    juce::ColourGradient aura(scene.accent.withAlpha(0.14f), kVideoW * 0.5f, kVideoH * 0.50f,
                              scene.accent.withAlpha(0.0f), kVideoW * 0.5f, 40.0f, true);
    g.setGradientFill(aura);
    g.fillRect(0, 0, kVideoW, kVideoH);

    // 2. Top Studio Header Bar (y = 0 .. 96)
    g.setColour(juce::Colour(0xFFF3DAA6));
    g.setFont(juce::FontOptions(32.0f, juce::Font::bold));
    g.drawText("CHOIRX", 75, 21, 155, 38, juce::Justification::centredLeft);

    g.setColour(juce::Colour(0xFF221C14));
    g.fillRoundedRectangle(224.0f, 25.0f, 92.0f, 30.0f, 4.0f);
    g.setColour(juce::Colour(0xFFD8B26E));
    g.drawRoundedRectangle(224.0f, 25.0f, 92.0f, 30.0f, 4.0f, 1.3f);
    g.setFont(juce::FontOptions(14.0f, juce::Font::bold));
    g.drawText("PURE DSP", 224, 25, 92, 30, juce::Justification::centred);

    g.setColour(juce::Colour(0xFF9EA6B4));
    g.setFont(juce::FontOptions(14.5f, juce::Font::bold));
    g.drawText("SYMPHONIC CHOIR & SOLO VOCAL SYNTHESIZER  |  ZERO SAMPLES", 332, 31, 680, 22,
               juce::Justification::centredLeft);

    // Live action choreography badge (top right)
    if (!liveActionText.empty())
    {
        const auto pill = juce::Rectangle<float>(1250.0f, 23.0f, 468.0f, 34.0f);
        g.setColour(juce::Colour(0xFF11151E));
        g.fillRoundedRectangle(pill, 6.0f);
        g.setColour(scene.accent.withAlpha(0.85f));
        g.drawRoundedRectangle(pill, 6.0f, 1.4f);

        g.setColour(scene.accent);
        g.fillEllipse(pill.getX() + 14.0f, pill.getCentreY() - 4.5f, 9.0f, 9.0f);

        g.setColour(juce::Colour(0xFFEEE8DC));
        g.setFont(juce::FontOptions(13.5f, juce::Font::bold));
        g.drawText(liveActionText, pill.withTrimmedLeft(30.0f).toNearestInt(), juce::Justification::centredLeft);
    }

    // Timecode
    g.setColour(juce::Colour(0xFF8C95A5));
    g.setFont(juce::FontOptions(15.0f, juce::Font::bold));
    const std::string tc = formatTime(timeSec) + " / " + formatTime(kDurationSec);
    g.drawText(tc, 1732, 28, 113, 24, juce::Justification::centredRight);

    // Burnished gold / crimson studio divider line
    juce::ColourGradient ruleGrad(juce::Colour(0xFFD8B26E), 75.0f, 76.0f,
                                  juce::Colour(0xFFC84B3E), 1845.0f, 76.0f, false);
    g.setGradientFill(ruleGrad);
    g.fillRect(75.0f, 76.0f, 1770.0f, 2.0f);

    // 3. Drop shadow & Crisp 1.5x Synth Panel centered at (75, 102, 1770, 840)
    const int synthX = 75;
    const int synthY = 102;
    const int synthW = 1770;
    const int synthH = 840;

    for (int i = 1; i <= 5; ++i)
    {
        g.setColour(juce::Colours::black.withAlpha(0.15f));
        g.fillRoundedRectangle(static_cast<float>(synthX - i * 3),
                               static_cast<float>(synthY + i * 4),
                               static_cast<float>(synthW + i * 6),
                               static_cast<float>(synthH + i * 4),
                               8.0f);
    }

    g.setOpacity(1.0f);
    g.drawImage(synthFrame, synthX, synthY, synthW, synthH,
                0, 0, synthFrame.getWidth(), synthFrame.getHeight());

    g.setColour(juce::Colour(0xFFD8B26E).withAlpha(0.28f));
    g.drawRect(synthX, synthY, synthW, synthH, 1);

    // 4. Bottom Scene Card & Timeline Progress Bar (y = 962 .. 1066)
    const auto card = juce::Rectangle<float>(75.0f, 962.0f, 1770.0f, 74.0f);
    g.setColour(juce::Colour(0xFF10141C));
    g.fillRoundedRectangle(card, 7.0f);
    g.setColour(juce::Colour(0xFF2B3240));
    g.drawRoundedRectangle(card, 7.0f, 1.2f);

    // Preset number badge
    const auto badgeRect = juce::Rectangle<float>(card.getX() + 18.0f, card.getY() + 14.0f, 64.0f, 46.0f);
    g.setColour(juce::Colour(0xFF0A0B0F));
    g.fillRoundedRectangle(badgeRect, 5.0f);
    g.setColour(scene.accent);
    g.drawRoundedRectangle(badgeRect, 5.0f, 1.5f);
    g.setColour(juce::Colour(0xFFF3DAA6));
    g.setFont(juce::FontOptions(26.0f, juce::Font::bold));
    g.drawText(scene.badge, badgeRect.toNearestInt(), juce::Justification::centred);

    // Scene Title + Subtitle
    g.setColour(juce::Colour(0xFFEEE8DC));
    g.setFont(juce::FontOptions(22.0f, juce::Font::bold));
    g.drawText(scene.title, static_cast<int>(badgeRect.getRight() + 20), static_cast<int>(card.getY() + 12),
               920, 26, juce::Justification::centredLeft);

    g.setColour(juce::Colour(0xFFA7B0BF));
    g.setFont(juce::FontOptions(14.5f, juce::Font::plain));
    g.drawText(scene.subtitle, static_cast<int>(badgeRect.getRight() + 20), static_cast<int>(card.getY() + 40),
               1250, 22, juce::Justification::centredLeft);

    // Scene pill indicators on right side of bottom card
    const float dotsStartX = card.getRight() - 250.0f;
    for (size_t i = 0; i < kScenes.size(); ++i)
    {
        const bool active = (timeSec >= kScenes[i].startSec && timeSec < kScenes[i].endSec);
        const float dx = dotsStartX + static_cast<float>(i) * 46.0f;
        const auto pRect = juce::Rectangle<float>(dx, card.getCentreY() - 12.0f, 36.0f, 24.0f);
        g.setColour(active ? kScenes[i].accent : juce::Colour(0xFF1D222D));
        g.fillRoundedRectangle(pRect, 4.0f);
        g.setColour(active ? juce::Colour(0xFF0C0E13) : juce::Colour(0xFF7D8696));
        g.setFont(juce::FontOptions(12.5f, juce::Font::bold));
        g.drawText(kScenes[i].badge, pRect.toNearestInt(), juce::Justification::centred);
    }

    // Bottom Timeline Progress Bar
    const float prog = std::clamp(static_cast<float>(timeSec / kDurationSec), 0.0f, 1.0f);
    const auto barBg = juce::Rectangle<float>(75.0f, 1048.0f, 1770.0f, 6.0f);
    g.setColour(juce::Colour(0xFF1E232E));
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
                                  : juce::File::getCurrentWorkingDirectory().getChildFile("choirx_demo.mp4");
    const juce::File tempWav = outMp4.getSiblingFile("choirx_demo_track.wav");
    const juce::File tempSilentMp4 = outMp4.getSiblingFile("choirx_demo_silent.mp4");

    choirx::ChoirXAudioProcessor processor;
    processor.prepareToPlay(kSampleRate, kSamplesPerFrame);

    auto editor = std::make_unique<choirx::ChoirXAudioProcessorEditor>(processor);
    editor->setBounds(0, 0, editor->getWidth(), editor->getHeight());

    const auto score = buildFilmScore();
    juce::AudioBuffer<float> fullAudio(2, kTotalFrames * kSamplesPerFrame);
    fullAudio.clear();

    tempSilentMp4.deleteFile();
    tempWav.deleteFile();
    outMp4.deleteFile();

    std::string ffmpegCmd =
        "ffmpeg -y -loglevel warning "
        "-f rawvideo -pix_fmt bgra -s 1920x1080 -r 30 -i - "
        "-c:v libx264 -preset medium -crf 17 -pix_fmt yuv420p "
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
    bool switchedToTutti = false;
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

        // Apply scene preset transitions cleanly
        if (sceneIdx != lastSceneIdx)
        {
            juce::MidiBuffer allOff;
            allOff.addEvent(juce::MidiMessage::allNotesOff(1), 0);
            processor.processBlock(frameAudio, allOff);
            processor.getSynth().reset();

            if (sceneIdx == 0)
            {
                processor.applyFactoryPreset(0); // 01 Cathedral SATB Aah
                setParamReal(processor, choirx::ParamIDs::vowelX, 0.06f);
                setParamReal(processor, choirx::ParamIDs::vowelY, 0.12f);
                setParamReal(processor, choirx::ParamIDs::dynamics, 0.52f);
            }
            else if (sceneIdx == 1)
            {
                processor.applyFactoryPreset(4); // 05 Solo Soprano Lament
            }
            else if (sceneIdx == 2)
            {
                processor.applyFactoryPreset(6); // 07 Dark Gregorian Basses
                switchedToTutti = false;
            }
            else if (sceneIdx == 3)
            {
                processor.applyFactoryPreset(7); // 08 Gothic Whisper Cluster
                setParamReal(processor, choirx::ParamIDs::whisper, 0.72f);
                setParamReal(processor, choirx::ParamIDs::tractShift, -0.10f);
            }
            else if (sceneIdx == 4)
            {
                processor.applyFactoryPreset(10); // 11 Sci-Fi Celestial Shimmer
                setParamReal(processor, choirx::ParamIDs::shimmer, 0.45f);
            }
            lastSceneIdx = sceneIdx;
        }

        // Real-time automated live knob / Vowel XY / Dynamics choreography!
        std::string liveAction;
        if (sceneIdx == 0)
        {
            // Morph smoothly OO (0.06,0.12) -> AH (0.50,0.96) -> OH (0.08,0.92) + Dynamics swell
            if (t0 < 3.6)
            {
                setParamReal(processor, choirx::ParamIDs::vowelX, smoothLerp(t0, 0.4, 3.6, 0.06f, 0.50f));
                setParamReal(processor, choirx::ParamIDs::vowelY, smoothLerp(t0, 0.4, 3.6, 0.12f, 0.96f));
                setParamReal(processor, choirx::ParamIDs::dynamics, smoothLerp(t0, 0.2, 3.6, 0.48f, 0.90f));
                liveAction = "VOWEL XY MORPH: OO -> AH  |  DYNAMICS SWELL";
            }
            else
            {
                setParamReal(processor, choirx::ParamIDs::vowelX, smoothLerp(t0, 3.8, 6.2, 0.50f, 0.06f));
                setParamReal(processor, choirx::ParamIDs::vowelY, smoothLerp(t0, 3.8, 6.2, 0.96f, 0.92f));
                setParamReal(processor, choirx::ParamIDs::dynamics, smoothLerp(t0, 4.0, 6.4, 0.90f, 0.68f));
                liveAction = "VOWEL XY MORPH: AH -> OH  |  AUTO-SATB CHOIR";
            }
        }
        else if (sceneIdx == 1)
        {
            const float dyn = (t0 < 10.6)
                                  ? smoothLerp(t0, 7.0, 10.6, 0.68f, 0.92f)
                                  : smoothLerp(t0, 10.6, 12.7, 0.92f, 0.56f);
            setParamReal(processor, choirx::ParamIDs::dynamics, dyn);
            setParamReal(processor, choirx::ParamIDs::vibDepth, smoothLerp(t0, 7.2, 10.8, 0.48f, 0.72f));
            liveAction = "SOLO SOPRANO LEGATO  |  DELAYED VIBRATO BLOOM";
        }
        else if (sceneIdx == 2)
        {
            if (t0 < 16.00)
            {
                setParamReal(processor, choirx::ParamIDs::dynamics, smoothLerp(t0, 13.1, 15.8, 0.72f, 0.92f));
                liveAction = "DARK GREGORIAN BASSES  |  MONASTIC FIFTHS";
            }
            else
            {
                if (!switchedToTutti)
                {
                    processor.applyFactoryPreset(14); // 15 Cathedral Requiem Tutti (8x Massive SATB!)
                    switchedToTutti = true;
                }
                setParamReal(processor, choirx::ParamIDs::dynamics, smoothLerp(t0, 16.05, 18.8, 0.84f, 1.00f));
                setParamReal(processor, choirx::ParamIDs::effort, smoothLerp(t0, 16.05, 18.8, 0.82f, 0.98f));
                liveAction = "CATHEDRAL REQUIEM TUTTI  |  8x MASSIVE FORTISSIMO";
            }
        }
        else if (sceneIdx == 3)
        {
            setParamReal(processor, choirx::ParamIDs::whisper, smoothLerp(t0, 19.8, 22.8, 0.72f, 1.00f));
            setParamReal(processor, choirx::ParamIDs::tractShift, smoothLerp(t0, 20.0, 24.5, -0.14f, +0.24f));
            setParamReal(processor, choirx::ParamIDs::vowelX, smoothLerp(t0, 19.8, 24.4, 0.15f, 0.92f));
            setParamReal(processor, choirx::ParamIDs::vowelY, smoothLerp(t0, 19.8, 24.4, 0.75f, 0.15f));
            liveAction = "GOTHIC WHISPER 100%  |  TRACT SHIFT + CLUSTER";
        }
        else if (sceneIdx == 4)
        {
            setParamReal(processor, choirx::ParamIDs::shimmer, smoothLerp(t0, 25.2, 29.4, 0.45f, 0.92f));
            setParamReal(processor, choirx::ParamIDs::vowelX, smoothLerp(t0, 25.2, 29.0, 0.14f, 0.46f));
            setParamReal(processor, choirx::ParamIDs::vowelY, smoothLerp(t0, 25.2, 29.0, 0.22f, 0.78f));
            liveAction = "CELESTIAL SHIMMER FINALE  |  8x8 CATHEDRAL FDN";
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

        // Render exact 1600 samples of stereo pure-DSP choral audio
        frameAudio.clear();
        processor.processBlock(frameAudio, midi);

        const int dstStart = frame * kSamplesPerFrame;
        fullAudio.copyFrom(0, dstStart, frameAudio, 0, 0, kSamplesPerFrame);
        fullAudio.copyFrom(1, dstStart, frameAudio, 1, 0, kSamplesPerFrame);

        // Refresh UI state (Vowel XY crosshair + trail, 5-Formant curve, waveform, meters, SATB keyboard)
        editor->refreshVisualState();
        const auto synthSnap = editor->createComponentSnapshot(editor->getLocalBounds(), true, 1.5f);

        {
            juce::Graphics g(canvas);
            drawStudioBackdropAndOverlay(g, synthSnap, t0, kScenes[static_cast<size_t>(sceneIdx)], liveAction);
        }

        // Stream raw BGRA frame into ffmpeg pipe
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
                    wavFormat.createWriterFor(stream.release(), kSampleRate, 2, 24, {}, 0)))
            {
                writer->writeFromAudioSampleBuffer(fullAudio, 0, fullAudio.getNumSamples());
            }
        }
    }

    // Mux video + 320 kbps AAC stereo audio with faststart
    std::string muxCmd =
        "ffmpeg -y -loglevel warning "
        "-i \"" + tempSilentMp4.getFullPathName().toStdString() + "\" "
        "-i \"" + tempWav.getFullPathName().toStdString() + "\" "
        "-c:v copy -c:a aac -b:a 320k -movflags +faststart -shortest "
        "\"" + outMp4.getFullPathName().toStdString() + "\"";

    if (std::system(muxCmd.c_str()) != 0)
    {
        std::cerr << "ffmpeg audio muxing failed!\n";
        return 1;
    }

    // Clean up temporary files
    tempSilentMp4.deleteFile();
    tempWav.deleteFile();

    std::cout << "\nSUCCESS! Rendered synchronized 1080p demo video: " << outMp4.getFullPathName() << "\n";
    return 0;
}
