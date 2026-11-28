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
    { 0.0,  7.0,  "11", "WARM JUNO STRINGS",  "MN3009 Dual-BBD Stereo Chorus  |  OFF -> I -> II  +  IR3109 Cutoff Bloom", juce::Colour(0xFF3993D0) },
    { 7.0,  14.0, "15", "SYNTHWAVE PLUCK",    "Hardware Arpeggiator (UP&DOWN, 2 OCT)  +  Live IR3109 24 dB/oct Sweep",   juce::Colour(0xFFD93B2B) },
    { 14.0, 20.0, "13", "SUB BASS MONSTER",   "Authentic Juno-60 HPF Position 0 Bass Boost (+4.7 dB @ 95 Hz)",            juce::Colour(0xFFE58A2E) },
    { 20.0, 25.0, "22", "ROTARY ORGAN I+II",  "BA662 VCA GATE Mode  +  Hidden Dual-Button Chorus I+II (9.75 Hz Shimmer)",   juce::Colour(0xFFE6D7AE) },
    { 25.0, 30.5, "12", "1982 POLY BRASS",    "6-Voice Analog Polyphony  +  Expressive Pitch Bender  |  Zero Samples",      juce::Colour(0xFFD93B2B) }
};

void setParamNorm(junox::JunoXAudioProcessor& proc, const char* id, float realValue)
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

std::vector<NoteEvent> buildMusicalScore()
{
    std::vector<NoteEvent> events;
    auto addChord = [&](double t0, double t1, std::initializer_list<int> notes, float vel = 0.88f) {
        for (int n : notes)
            events.push_back({ t0, t1, n, vel });
    };

    // Scene 1 (0.0 - 7.0s): Warm Juno Strings (Am9 -> Fmaj9 lush 6-voice pads)
    addChord(0.15, 3.45, { 45, 52, 57, 60, 64, 71 }, 0.85f); // Am9
    addChord(3.55, 6.65, { 41, 48, 53, 57, 60, 67 }, 0.85f); // Fmaj9

    // Scene 2 (7.0 - 14.0s): Synthwave Pluck Arpeggiator (Am7 -> G6)
    addChord(7.15, 10.45, { 45, 52, 60, 64 }, 0.90f); // Am7 arp
    addChord(10.55, 13.70, { 43, 50, 59, 64 }, 0.90f); // G6 arp

    // Scene 3 (14.0 - 20.0s): Sub Bass Monster driving 1982 synthwave bassline (120 BPM 8ths)
    const int bassNotes[] = {
        45, 57, 45, 57,  45, 55, 43, 55,   // Bar 1 (HPF 1 Flat)
        41, 53, 41, 53,  40, 52, 43, 55,   // Bar 2 (HPF 0 Bass Boost!)
        45, 57, 45, 57,  48, 60, 47, 59    // Bar 3 (HPF 0 Bass Boost!)
    };
    const double stepDur = 0.24;
    for (int i = 0; i < 24; ++i)
    {
        const double t0 = 14.12 + i * stepDur;
        if (t0 + 0.19 < 19.85)
            events.push_back({ t0, t0 + 0.17, bassNotes[i], 0.92f });
    }

    // Scene 4 (20.0 - 25.0s): Rotary Organ I+II soulful stabs (Dm9 -> G13 -> Cmaj9)
    addChord(20.15, 21.45, { 50, 57, 60, 64, 69 }, 0.86f); // Dm9
    addChord(21.65, 22.95, { 43, 53, 59, 64, 67 }, 0.86f); // G13
    addChord(23.15, 24.70, { 48, 55, 59, 62, 64 }, 0.88f); // Cmaj9

    // Scene 5 (25.0 - 30.5s): 1982 Poly Brass triumphant finale (Fmaj7 -> G6 -> Cmaj9)
    addChord(25.15, 26.25, { 41, 48, 57, 60, 64 }, 0.90f); // Fmaj7
    addChord(26.40, 27.35, { 43, 50, 59, 62, 64 }, 0.90f); // G6
    addChord(27.50, 29.45, { 48, 55, 60, 64, 67, 74 }, 0.92f); // Cmaj9 big finale!

    return events;
}

void drawBackdropAndOverlay(juce::Graphics& g,
                            const juce::Image& synthFrame,
                            double timeSec,
                            const SceneInfo& scene,
                            const std::string& liveActionText)
{
    // 1. Sleek obsidian studio backdrop with subtle radial spotlight behind the Juno-60
    juce::ColourGradient bgGrad(juce::Colour(0xFF1A1E28), kVideoW * 0.5f, kVideoH * 0.45f,
                                juce::Colour(0xFF0A0C10), 0.0f, 0.0f, true);
    g.setGradientFill(bgGrad);
    g.fillRect(0, 0, kVideoW, kVideoH);

    // Subtle colored ambient aura matching the current scene accent
    juce::ColourGradient aura(scene.accent.withAlpha(0.14f), kVideoW * 0.5f, kVideoH * 0.52f,
                              scene.accent.withAlpha(0.0f), kVideoW * 0.5f, 40.0f, true);
    g.setGradientFill(aura);
    g.fillRect(0, 0, kVideoW, kVideoH);

    // 2. Top Studio Header Bar (y = 0 .. 98)
    g.setColour(juce::Colour(0xFFEAECEF));
    g.setFont(juce::FontOptions(32.0f, juce::Font::bold));
    g.drawText("JUNO-X", 78, 22, 150, 38, juce::Justification::centredLeft);

    g.setColour(juce::Colour(0xFFD93B2B));
    g.fillRoundedRectangle(212.0f, 25.0f, 56.0f, 32.0f, 4.0f);
    g.setColour(juce::Colours::white);
    g.setFont(juce::FontOptions(24.0f, juce::Font::bold));
    g.drawText("60", 212, 25, 56, 32, juce::Justification::centred);

    g.setColour(juce::Colour(0xFF9EA6B4));
    g.setFont(juce::FontOptions(14.5f, juce::Font::bold));
    g.drawText("PURE ANALOG CIRCUIT MODELLING IN JUCE  |  ZERO SAMPLES", 284, 32, 620, 22, juce::Justification::centredLeft);

    // Live action badge on top right
    if (!liveActionText.empty())
    {
        const auto pill = juce::Rectangle<float>(1280.0f, 24.0f, 430.0f, 34.0f);
        g.setColour(juce::Colour(0xFF131720));
        g.fillRoundedRectangle(pill, 6.0f);
        g.setColour(scene.accent.withAlpha(0.85f));
        g.drawRoundedRectangle(pill, 6.0f, 1.4f);

        // Glowing indicator dot
        g.setColour(scene.accent);
        g.fillEllipse(pill.getX() + 14.0f, pill.getCentreY() - 4.5f, 9.0f, 9.0f);

        g.setColour(juce::Colours::white);
        g.setFont(juce::FontOptions(14.0f, juce::Font::bold));
        g.drawText(liveActionText, pill.withTrimmedLeft(30.0f).toNearestInt(), juce::Justification::centredLeft);
    }

    // Timecode
    g.setColour(juce::Colour(0xFF8C95A5));
    g.setFont(juce::FontOptions(15.0f, juce::Font::bold));
    const std::string tc = formatTime(timeSec) + " / " + formatTime(kDurationSec);
    g.drawText(tc, 1730, 29, 112, 24, juce::Justification::centredRight);

    // Thin Roland red/blue accent line under top bar
    g.setColour(juce::Colour(0xFFD93B2B));
    g.fillRect(75.0f, 76.0f, 885.0f, 2.5f);
    g.setColour(juce::Colour(0xFF3993D0));
    g.fillRect(960.0f, 76.0f, 885.0f, 2.5f);

    // 3. Drop shadow & Crisp 1.5x Synth Panel centered at (75, 102, 1770, 840)
    const int synthX = 75;
    const int synthY = 102;
    const int synthW = 1770;
    const int synthH = 840;

    for (int i = 1; i <= 5; ++i)
    {
        g.setColour(juce::Colours::black.withAlpha(0.14f));
        g.fillRoundedRectangle(static_cast<float>(synthX - i * 3),
                               static_cast<float>(synthY + i * 4),
                               static_cast<float>(synthW + i * 6),
                               static_cast<float>(synthH + i * 4),
                               8.0f);
    }

    g.setOpacity(1.0f);
    g.drawImage(synthFrame, synthX, synthY, synthW, synthH,
                0, 0, synthFrame.getWidth(), synthFrame.getHeight());

    g.setColour(juce::Colours::white.withAlpha(0.12f));
    g.drawRect(synthX, synthY, synthW, synthH, 1);

    // 4. Bottom Scene Caption & Timeline Progress Bar (y = 964 .. 1068)
    const auto card = juce::Rectangle<float>(75.0f, 962.0f, 1770.0f, 74.0f);
    g.setColour(juce::Colour(0xFF12161E));
    g.fillRoundedRectangle(card, 7.0f);
    g.setColour(juce::Colour(0xFF2B3240));
    g.drawRoundedRectangle(card, 7.0f, 1.2f);

    // Patch number badge
    const auto badgeRect = juce::Rectangle<float>(card.getX() + 18.0f, card.getY() + 14.0f, 64.0f, 46.0f);
    g.setColour(juce::Colour(0xFF0A080A));
    g.fillRoundedRectangle(badgeRect, 5.0f);
    g.setColour(scene.accent);
    g.drawRoundedRectangle(badgeRect, 5.0f, 1.5f);
    g.setColour(juce::Colour(0xFFFF3A26));
    g.setFont(juce::FontOptions(28.0f, juce::Font::bold));
    g.drawText(scene.badge, badgeRect.toNearestInt(), juce::Justification::centred);

    // Scene Title + Subtitle
    g.setColour(juce::Colours::white);
    g.setFont(juce::FontOptions(22.0f, juce::Font::bold));
    g.drawText(scene.title, static_cast<int>(badgeRect.getRight() + 20), static_cast<int>(card.getY() + 12),
               700, 26, juce::Justification::centredLeft);

    g.setColour(juce::Colour(0xFFA7B0BF));
    g.setFont(juce::FontOptions(14.5f, juce::Font::plain));
    g.drawText(scene.subtitle, static_cast<int>(badgeRect.getRight() + 20), static_cast<int>(card.getY() + 40),
               1100, 22, juce::Justification::centredLeft);

    // Scene pill dots on right side of bottom card
    const float dotsStartX = card.getRight() - 250.0f;
    for (size_t i = 0; i < kScenes.size(); ++i)
    {
        const bool active = (timeSec >= kScenes[i].startSec && timeSec < kScenes[i].endSec);
        const float dx = dotsStartX + static_cast<float>(i) * 46.0f;
        const auto pRect = juce::Rectangle<float>(dx, card.getCentreY() - 12.0f, 36.0f, 24.0f);
        g.setColour(active ? kScenes[i].accent : juce::Colour(0xFF1F2530));
        g.fillRoundedRectangle(pRect, 4.0f);
        g.setColour(active ? juce::Colours::black : juce::Colour(0xFF7D8696));
        g.setFont(juce::FontOptions(12.5f, juce::Font::bold));
        g.drawText(kScenes[i].badge, pRect.toNearestInt(), juce::Justification::centred);
    }

    // Bottom Timeline Progress Bar
    const float prog = std::clamp(static_cast<float>(timeSec / kDurationSec), 0.0f, 1.0f);
    const auto barBg = juce::Rectangle<float>(75.0f, 1048.0f, 1770.0f, 6.0f);
    g.setColour(juce::Colour(0xFF202530));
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
                                  : juce::File::getCurrentWorkingDirectory().getChildFile("junox_demo.mp4");
    const juce::File tempWav = outMp4.getSiblingFile("junox_demo_track.wav");
    const juce::File tempRaw = outMp4.getSiblingFile("junox_demo_video.raw");

    junox::JunoXAudioProcessor processor;
    processor.prepareToPlay(kSampleRate, kSamplesPerFrame);

    auto editor = std::make_unique<junox::JunoXAudioProcessorEditor>(processor);
    editor->setBounds(0, 0, editor->getWidth(), editor->getHeight());

    const auto score = buildMusicalScore();
    juce::AudioBuffer<float> fullAudio(2, kTotalFrames * kSamplesPerFrame);
    fullAudio.clear();

    // Open ffmpeg directly for real-time piped video encoding (zero giant uncompressed disk file!)
    const juce::File tempSilentMp4 = outMp4.getSiblingFile("junox_demo_silent.mp4");
    tempSilentMp4.deleteFile();
    tempWav.deleteFile();
    outMp4.deleteFile();
    (void) tempRaw;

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
    std::cout << "Rendering " << kTotalFrames << " synchronized 1080p frames + 48kHz stereo audio...\n";

    for (int frame = 0; frame < kTotalFrames; ++frame)
    {
        const double t0 = static_cast<double>(frame) / static_cast<double>(kFps);
        const double t1 = static_cast<double>(frame + 1) / static_cast<double>(kFps);

        // Determine active scene
        int sceneIdx = static_cast<int>(kScenes.size()) - 1;
        for (size_t i = 0; i < kScenes.size(); ++i)
        {
            if (t0 >= kScenes[i].startSec && t0 < kScenes[i].endSec)
            {
                sceneIdx = static_cast<int>(i);
                break;
            }
        }

        // Apply preset & scene transitions on scene boundary
        if (sceneIdx != lastSceneIdx)
        {
            // Flush notes cleanly before preset switch
            juce::MidiBuffer allOff;
            allOff.addEvent(juce::MidiMessage::allNotesOff(1), 0);
            processor.processBlock(frameAudio, allOff);
            processor.setUiPitchBend(0.0f);
            processor.setUiModWheel(0.0f);
            editor->setBenderVisual(0.0f, 0.0f);

            if (sceneIdx == 0)
            {
                processor.applyFactoryPreset(0); // 11 Warm Juno Strings
                setParamNorm(processor, junox::ParamIDs::chorusMode, 0.0f); // Start OFF!
                setParamNorm(processor, junox::ParamIDs::vcfFreq, 0.42f);
            }
            else if (sceneIdx == 1)
            {
                processor.applyFactoryPreset(4); // 15 Synthwave Pluck
                setParamNorm(processor, junox::ParamIDs::arpOn, 1.0f);
                setParamNorm(processor, junox::ParamIDs::arpMode, 1.0f);  // UP&DOWN
                setParamNorm(processor, junox::ParamIDs::arpRange, 1.0f); // 2 OCT
                setParamNorm(processor, junox::ParamIDs::arpRate, 0.52f);
            }
            else if (sceneIdx == 2)
            {
                processor.applyFactoryPreset(2); // 13 Sub Bass Monster
                setParamNorm(processor, junox::ParamIDs::hpfFreq, 1.0f); // Start HPF 1 Flat
                setParamNorm(processor, junox::ParamIDs::vcfFreq, 0.28f);
            }
            else if (sceneIdx == 3)
            {
                processor.applyFactoryPreset(9); // 22 Rotary Organ I+II
            }
            else if (sceneIdx == 4)
            {
                processor.applyFactoryPreset(1); // 12 1982 Poly Brass
                setParamNorm(processor, junox::ParamIDs::vcfFreq, 0.34f);
            }
            lastSceneIdx = sceneIdx;
        }

        // Real-time automated live knob/fader/button choreography!
        std::string liveAction;
        if (sceneIdx == 0)
        {
            if (t0 < 1.55)
            {
                setParamNorm(processor, junox::ParamIDs::chorusMode, 0.0f);
                liveAction = "CHORUS: OFF (PURE DUAL DCO)";
            }
            else if (t0 < 3.50)
            {
                setParamNorm(processor, junox::ParamIDs::chorusMode, 1.0f);
                liveAction = "CHORUS: MODE I ENGAGED";
            }
            else
            {
                setParamNorm(processor, junox::ParamIDs::chorusMode, 2.0f);
                liveAction = "CHORUS: MODE II + VCF BLOOM";
            }
            setParamNorm(processor, junox::ParamIDs::vcfFreq, smoothLerp(t0, 0.2, 6.4, 0.42f, 0.72f));
        }
        else if (sceneIdx == 1)
        {
            const float freqSweep = (t0 < 10.6)
                                        ? smoothLerp(t0, 7.2, 10.6, 0.22f, 0.74f)
                                        : smoothLerp(t0, 10.6, 13.7, 0.74f, 0.30f);
            const float resSweep = (t0 < 11.2)
                                       ? smoothLerp(t0, 7.5, 11.2, 0.26f, 0.68f)
                                       : smoothLerp(t0, 11.2, 13.7, 0.68f, 0.32f);
            setParamNorm(processor, junox::ParamIDs::vcfFreq, freqSweep);
            setParamNorm(processor, junox::ParamIDs::vcfRes, resSweep);
            liveAction = "ARP UP&DOWN 2-OCT  |  SWEEPING IR3109";
        }
        else if (sceneIdx == 2)
        {
            if (t0 < 16.05)
            {
                setParamNorm(processor, junox::ParamIDs::hpfFreq, 1.0f);
                liveAction = "HPF POS 1 (FLAT)";
            }
            else
            {
                setParamNorm(processor, junox::ParamIDs::hpfFreq, 0.0f);
                liveAction = "HPF POS 0+ BASS BOOST ENGAGED!";
            }
            setParamNorm(processor, junox::ParamIDs::vcfFreq, smoothLerp(t0, 16.0, 19.5, 0.25f, 0.44f));
        }
        else if (sceneIdx == 3)
        {
            liveAction = "VCA GATE MODE  |  CHORUS I+II SHIMMER";
        }
        else if (sceneIdx == 4)
        {
            setParamNorm(processor, junox::ParamIDs::vcfFreq, smoothLerp(t0, 25.2, 29.2, 0.34f, 0.66f));
            // Expressive pitch bender scoop into the grand finale chord at 27.5s!
            float bend = 0.0f;
            float mod = 0.0f;
            if (t0 >= 27.45 && t0 < 27.85)
            {
                bend = smoothLerp(t0, 27.45, 27.85, -0.75f, 0.0f);
                liveAction = "LIVE PITCH BENDER SCOOP!";
            }
            else if (t0 >= 28.15 && t0 < 29.40)
            {
                mod = smoothLerp(t0, 28.15, 28.85, 0.0f, 0.85f);
                liveAction = "MOD LEVER VIBRATO + FINALE SWELL";
            }
            else
            {
                liveAction = "6-VOICE 1982 POLY BRASS FINALE";
            }
            processor.setUiPitchBend(bend);
            processor.setUiModWheel(mod);
            editor->setBenderVisual(bend, mod);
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

        // Refresh UI state (scope waveform, 6-voice LEDs, LFO LED, Chorus & Range buttons, patch display)
        editor->refreshVisualState();
        const auto synthSnap = editor->createComponentSnapshot(editor->getLocalBounds(), true, 1.5f);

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

    // Mux video + 320 kbps AAC stereo audio with faststart for instant playback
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

    tempSilentMp4.deleteFile();
    std::cout << "\nSUCCESS! Rendered synchronized 1080p demo video: " << outMp4.getFullPathName() << "\n";
    return 0;
}
