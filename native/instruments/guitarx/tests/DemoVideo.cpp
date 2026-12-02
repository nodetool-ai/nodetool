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
constexpr double kDurationSec = 30.0;
constexpr int kTotalFrames = static_cast<int>(kDurationSec * kFps);    // 900 frames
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
    { 0.0,  7.5,  "01", "SPAGHETTI WESTERN TWANG", "T-Style Bridge Twang  |  Optical Tremolo + Dispersive 3-Spring Drip Tank",      juce::Colour(0xFFE58C35) },
    { 7.5,  15.0, "02", "POST-ROCK SHIMMER SWELL", "Volume-Pedal SWELL Mode  |  Stereo Chorus + Tape Delay + Octave Shimmer Hall",  juce::Colour(0xFF66A8F5) },
    { 15.0, 22.0, "03", "NOIR MIDNIGHT ARCHTOP",   "Carved Hollowbody Archtop (Neck)  |  Fingerstyle Jazz + Twin Clean Headroom",   juce::Colour(0xFFD8A657) },
    { 22.0, 30.0, "08", "BRITISH PLEXI ANTHEM",    "LP Humbucker -> 4x Oversampled Plexi Crunch + 4x12 Cab  |  Harmonic Feedback",  juce::Colour(0xFFEF6B78) }
};

void setParamPlain(guitarx::GuitarXAudioProcessor& proc, const char* id, float realValue)
{
    if (auto* p = proc.getAPVTS().getParameter(id))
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
    std::vector<NoteEvent> ev;

    auto addNote = [&](double t0, double dur, int note, float vel)
    {
        ev.push_back({ t0, t0 + dur, note, vel });
    };

    auto addChord = [&](double t0, double dur, std::initializer_list<int> notes, float vel)
    {
        for (int n : notes)
            ev.push_back({ t0, t0 + dur, n, vel });
    };

    // =========================================================================
    // Scene 1 (0.0 - 7.5s): 01 Spaghetti Western Twang (Morricone desert cinema!)
    // =========================================================================
    addNote(0.15, 0.55, 40, 0.90f); // E2
    addNote(0.72, 0.38, 43, 0.84f); // G2
    addNote(1.12, 0.42, 47, 0.86f); // B2
    addNote(1.56, 1.25, 52, 0.94f); // E3 (twang ring with optical tremolo!)

    addNote(2.90, 0.36, 50, 0.86f); // D3
    addNote(3.28, 0.36, 47, 0.84f); // B2
    addNote(3.66, 0.38, 45, 0.82f); // A2
    addNote(4.06, 0.44, 43, 0.84f); // G2
    addNote(4.52, 0.95, 40, 0.90f); // E2 low twang

    // Iconic wide Spaghetti Western Em9 arpeggiated strum
    addChord(5.55, 1.75, { 40, 47, 52, 55, 62, 66 }, 0.86f);

    // =========================================================================
    // Scene 2 (7.5 - 15.0s): 02 Post-Rock Shimmer Swell (Ambient volume swells!)
    // =========================================================================
    addChord(7.70,  2.20, { 40, 47, 54, 59, 67 }, 0.84f); // Em9 swell
    addChord(10.05, 2.20, { 48, 55, 59, 64, 67 }, 0.86f); // Cmaj7 swell
    addChord(12.40, 2.35, { 50, 57, 62, 66, 71 }, 0.88f); // D6add9 soaring swell!

    // =========================================================================
    // Scene 3 (15.0 - 22.0s): 03 Noir Midnight Archtop (Smoky jazz chord-melody!)
    // =========================================================================
    addChord(15.20, 1.45, { 50, 53, 57, 60, 64 }, 0.78f); // Dm9
    addNote(16.15,  0.55, 67, 0.76f);                     // G4 melody top
    addChord(16.80, 1.45, { 43, 53, 59, 64, 69 }, 0.76f); // G13
    addNote(17.75,  0.55, 65, 0.74f);                     // F4 melody step
    addChord(18.40, 1.50, { 48, 52, 59, 62, 67 }, 0.80f); // Cmaj9
    addChord(20.05, 1.65, { 45, 52, 55, 61, 64 }, 0.78f); // A7 moody turnaround

    // =========================================================================
    // Scene 4 (22.0 - 30.0s): 08 British Plexi Anthem (Crunch chords + singing lead!)
    // =========================================================================
    addChord(22.15, 0.78, { 40, 47, 52 }, 0.92f); // E5
    addChord(23.02, 0.78, { 43, 50, 55 }, 0.90f); // G5
    addChord(23.90, 0.78, { 45, 52, 57 }, 0.92f); // A5
    addChord(24.78, 0.82, { 48, 55, 60 }, 0.92f); // C5
    addChord(25.68, 0.72, { 50, 57, 62 }, 0.94f); // D5
    // Grand finale E5 power chord + soaring lead octave E4 with live feedback sustain!
    addChord(26.50, 2.85, { 40, 47, 52, 64 }, 0.96f);
    addNote(27.25,  2.10, 71, 0.90f); // B4 soaring overtone harmonic lead
    addNote(27.85,  1.65, 76, 0.92f); // E5 dramatic guitar finale!

    return ev;
}

void drawBackdropAndOverlay(juce::Graphics& g,
                            const juce::Image& pluginFrame,
                            double timeSec,
                            const SceneInfo& scene,
                            const std::string& liveActionText)
{
    // 1. Sleek obsidian-charcoal studio backdrop with warm spotlight behind GUITARX
    juce::ColourGradient bgGrad(juce::Colour(0xFF1C1713), kVideoW * 0.5f, kVideoH * 0.46f,
                                juce::Colour(0xFF0A0908), 0.0f, 0.0f, true);
    g.setGradientFill(bgGrad);
    g.fillRect(0, 0, kVideoW, kVideoH);

    // Subtle colored ambient aura matching the current scene accent
    juce::ColourGradient aura(scene.accent.withAlpha(0.15f), kVideoW * 0.5f, kVideoH * 0.50f,
                              scene.accent.withAlpha(0.0f), kVideoW * 0.5f, 40.0f, true);
    g.setGradientFill(aura);
    g.fillRect(0, 0, kVideoW, kVideoH);

    // 2. Top Studio Header Bar (y = 0 .. 84)
    g.setColour(juce::Colour(0xFFF2E7D3));
    g.setFont(juce::Font(juce::FontOptions(32.0f, juce::Font::bold)));
    g.drawText("GUITARX", 75, 20, 175, 38, juce::Justification::centredLeft);

    g.setColour(juce::Colour(0xFFE58C35));
    g.fillRoundedRectangle(242.0f, 24.0f, 76.0f, 30.0f, 4.0f);
    g.setColour(juce::Colour(0xFF14100C));
    g.setFont(juce::Font(juce::FontOptions(17.0f, juce::Font::bold)));
    g.drawText("RIG", 242, 24, 76, 30, juce::Justification::centred);

    g.setColour(juce::Colour(0xFFB5A48B));
    g.setFont(juce::Font(juce::FontOptions(14.5f, juce::Font::bold)));
    g.drawText("PURE-DSP PHYSICAL GUITAR, 4x TUBE AMP & SWELL RIG  |  ZERO SAMPLES",
               334, 30, 740, 22, juce::Justification::centredLeft);

    // Live action badge pill on top right
    if (!liveActionText.empty())
    {
        const auto pill = juce::Rectangle<float>(1210.0f, 22.0f, 502.0f, 34.0f);
        g.setColour(juce::Colour(0xFF15120F));
        g.fillRoundedRectangle(pill, 6.0f);
        g.setColour(scene.accent.withAlpha(0.88f));
        g.drawRoundedRectangle(pill, 6.0f, 1.4f);

        // Glowing indicator dot
        g.setColour(scene.accent);
        g.fillEllipse(pill.getX() + 14.0f, pill.getCentreY() - 4.5f, 9.0f, 9.0f);

        g.setColour(juce::Colour(0xFFF2E7D3));
        g.setFont(juce::Font(juce::FontOptions(13.5f, juce::Font::bold)));
        g.drawFittedText(liveActionText, pill.withTrimmedLeft(30.0f).withTrimmedRight(10.0f).toNearestInt(),
                         juce::Justification::centredLeft, 1);
    }

    // Timecode
    g.setColour(juce::Colour(0xFF9C8D78));
    g.setFont(juce::Font(juce::FontOptions(15.0f, juce::Font::bold)));
    const std::string tc = formatTime(timeSec) + " / " + formatTime(kDurationSec);
    g.drawText(tc, 1730, 27, 115, 24, juce::Justification::centredRight);

    // Warm sunburst gold/amber studio accent line under top bar
    juce::ColourGradient lineGrad(juce::Colour(0xFFB84323), 75.0f, 74.0f,
                                  juce::Colour(0xFFD8A657), 1845.0f, 74.0f, false);
    lineGrad.addColour(0.5, juce::Colour(0xFFE58C35));
    g.setGradientFill(lineGrad);
    g.fillRect(75.0f, 74.0f, 1770.0f, 2.5f);

    // 3. Drop shadow & Crisp Exact-Aspect GUITARX Panel centered at (274, 88, 1372, 860)
    // Exact 1180:740 aspect ratio -> zero distortion!
    const int synthW = 1372;
    const int synthH = 860;
    const int synthX = (kVideoW - synthW) / 2;
    const int synthY = 88;

    for (int i = 1; i <= 5; ++i)
    {
        g.setColour(juce::Colours::black.withAlpha(0.16f));
        g.fillRoundedRectangle(static_cast<float>(synthX - i * 3),
                               static_cast<float>(synthY + i * 4),
                               static_cast<float>(synthW + i * 6),
                               static_cast<float>(synthH + i * 4),
                               8.0f);
    }

    g.setImageResamplingQuality(juce::Graphics::highResamplingQuality);
    g.setOpacity(1.0f);
    g.drawImage(pluginFrame, synthX, synthY, synthW, synthH,
                0, 0, pluginFrame.getWidth(), pluginFrame.getHeight());

    g.setColour(juce::Colour(0xFFD8A657).withAlpha(0.24f));
    g.drawRect(synthX, synthY, synthW, synthH, 1);

    // 4. Bottom Scene Caption Card & Timeline Progress Bar (y = 962 .. 1054)
    const auto card = juce::Rectangle<float>(75.0f, 962.0f, 1770.0f, 74.0f);
    g.setColour(juce::Colour(0xFF14110E));
    g.fillRoundedRectangle(card, 7.0f);
    g.setColour(juce::Colour(0xFF3E3226));
    g.drawRoundedRectangle(card, 7.0f, 1.2f);

    // Preset number badge
    const auto badgeRect = juce::Rectangle<float>(card.getX() + 18.0f, card.getY() + 14.0f, 64.0f, 46.0f);
    g.setColour(juce::Colour(0xFF0B0908));
    g.fillRoundedRectangle(badgeRect, 5.0f);
    g.setColour(scene.accent);
    g.drawRoundedRectangle(badgeRect, 5.0f, 1.5f);
    g.setColour(scene.accent);
    g.setFont(juce::Font(juce::FontOptions(26.0f, juce::Font::bold)));
    g.drawText(scene.badge, badgeRect.toNearestInt(), juce::Justification::centred);

    // Scene Title + Subtitle
    g.setColour(juce::Colour(0xFFF2E7D3));
    g.setFont(juce::Font(juce::FontOptions(22.0f, juce::Font::bold)));
    g.drawText(scene.title, static_cast<int>(badgeRect.getRight() + 20), static_cast<int>(card.getY() + 12),
               780, 26, juce::Justification::centredLeft);

    g.setColour(juce::Colour(0xFFB5A48B));
    g.setFont(juce::Font(juce::FontOptions(14.5f, juce::Font::plain)));
    g.drawText(scene.subtitle, static_cast<int>(badgeRect.getRight() + 20), static_cast<int>(card.getY() + 40),
               1200, 22, juce::Justification::centredLeft);

    // Scene selector pills on right side of bottom card
    const float dotsStartX = card.getRight() - 210.0f;
    for (size_t i = 0; i < kScenes.size(); ++i)
    {
        const bool active = (timeSec >= kScenes[i].startSec && timeSec < kScenes[i].endSec)
                         || (i + 1 == kScenes.size() && timeSec >= kScenes[i].startSec);
        const float dx = dotsStartX + static_cast<float>(i) * 48.0f;
        const auto pRect = juce::Rectangle<float>(dx, card.getCentreY() - 12.0f, 38.0f, 24.0f);
        g.setColour(active ? kScenes[i].accent : juce::Colour(0xFF211C17));
        g.fillRoundedRectangle(pRect, 4.0f);
        g.setColour(active ? juce::Colour(0xFF14100C) : juce::Colour(0xFF8C7B66));
        g.setFont(juce::Font(juce::FontOptions(12.5f, juce::Font::bold)));
        g.drawText(kScenes[i].badge, pRect.toNearestInt(), juce::Justification::centred);
    }

    // Bottom Timeline Progress Bar
    const float prog = std::clamp(static_cast<float>(timeSec / kDurationSec), 0.0f, 1.0f);
    const auto barBg = juce::Rectangle<float>(75.0f, 1048.0f, 1770.0f, 6.0f);
    g.setColour(juce::Colour(0xFF221C17));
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
                                  : juce::File::getCurrentWorkingDirectory().getChildFile("guitarx_demo.mp4");
    const juce::File tempSilentMp4 = outMp4.getSiblingFile("guitarx_demo_silent.mp4");
    const juce::File tempWav       = outMp4.getSiblingFile("guitarx_demo_track.wav");

    outMp4.getParentDirectory().createDirectory();
    tempSilentMp4.deleteFile();
    tempWav.deleteFile();
    outMp4.deleteFile();

    guitarx::GuitarXAudioProcessor processor;
    processor.prepareToPlay(kSampleRate, kSamplesPerFrame);

    auto editor = std::make_unique<guitarx::GuitarXAudioProcessorEditor>(processor);
    editor->setBounds(0, 0, editor->getWidth(), editor->getHeight());

    const auto score = buildMusicalScore();
    juce::AudioBuffer<float> fullAudio(2, kTotalFrames * kSamplesPerFrame);
    fullAudio.clear();

    // Stream raw BGRA frames directly into /opt/homebrew/bin/ffmpeg (no giant uncompressed file on disk!)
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
    std::cout << "Rendering " << kTotalFrames << " synchronized 1080p frames + 48kHz stereo audio ("
              << std::fixed << std::setprecision(1) << kDurationSec << "s)...\n";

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

        // Clean scene transition: release prior voices & load preset
        if (sceneIdx != lastSceneIdx)
        {
            juce::MidiBuffer allOff;
            allOff.addEvent(juce::MidiMessage::allNotesOff(1), 0);
            allOff.addEvent(juce::MidiMessage::pitchWheel(1, 8192), 0);
            allOff.addEvent(juce::MidiMessage::controllerEvent(1, 1, 0), 0);
            processor.processBlock(frameAudio, allOff);

            if (sceneIdx == 0)
                processor.applyFactoryPreset(0); // 01 Spaghetti Western Twang
            else if (sceneIdx == 1)
                processor.applyFactoryPreset(1); // 02 Post-Rock Shimmer Swell
            else if (sceneIdx == 2)
                processor.applyFactoryPreset(2); // 03 Noir Midnight Archtop
            else if (sceneIdx == 3)
                processor.applyFactoryPreset(7); // 08 British Plexi Anthem

            lastSceneIdx = sceneIdx;
        }

        // Live real-time automated rig choreography per scene!
        std::string liveAction;
        juce::MidiBuffer midi;

        if (sceneIdx == 0)
        {
            const float tremD = smoothLerp(t0, 0.3, 6.2, 0.44f, 0.78f);
            const float springM = smoothLerp(t0, 0.5, 6.8, 0.34f, 0.56f);
            setParamPlain(processor, guitarx::ParamIds::tremDepth, tremD);
            setParamPlain(processor, guitarx::ParamIds::reverbMix, springM);
            if (t0 < 2.8)
                liveAction = "BRIDGE PICKUP  |  OPTICAL TREMOLO + SPRING DRIP";
            else if (t0 < 5.4)
                liveAction = "SWEEPING TREMOLO DEPTH + 3-SPRING REVERB";
            else
                liveAction = "EM9 DESERT STRUM  |  LIVE 6-STRING WAVEGUIDE";
        }
        else if (sceneIdx == 1)
        {
            const float shimMix = smoothLerp(t0, 7.8, 14.2, 0.46f, 0.68f);
            const float delayFb = smoothLerp(t0, 8.0, 14.0, 0.46f, 0.64f);
            setParamPlain(processor, guitarx::ParamIds::reverbMix, shimMix);
            setParamPlain(processor, guitarx::ParamIds::delayFeedback, delayFb);
            if (t0 < 10.0)
                liveAction = "SWELL MODE ACTIVE  |  ZERO PICK TRANSIENT";
            else if (t0 < 12.4)
                liveAction = "CHORUS + TAPE DELAY  |  OCTAVE SHIMMER BLOOM";
            else
                liveAction = "CINEMATIC POST-ROCK AMBIENT SHIMMER SWELL";
        }
        else if (sceneIdx == 2)
        {
            const float toneSweep = smoothLerp(t0, 15.4, 21.2, 0.36f, 0.56f);
            const float tremSweep = smoothLerp(t0, 16.0, 21.0, 0.18f, 0.36f);
            setParamPlain(processor, guitarx::ParamIds::guitarTone, toneSweep);
            setParamPlain(processor, guitarx::ParamIds::tremDepth, tremSweep);
            if (t0 < 18.3)
                liveAction = "JAZZ ARCHTOP NECK  |  FINGERSTYLE WARMTH";
            else
                liveAction = "TWIN CLEAN + 1x12 TWEED  |  TONE POT SWEEP";
        }
        else if (sceneIdx == 3)
        {
            const float gainSweep = smoothLerp(t0, 22.3, 27.6, 0.54f, 0.88f);
            const float fbSweep   = smoothLerp(t0, 24.5, 29.0, 0.12f, 0.68f);
            setParamPlain(processor, guitarx::ParamIds::ampGain, gainSweep);
            setParamPlain(processor, guitarx::ParamIds::feedback, fbSweep);

            // Subtle expressive mod-wheel vibrato on the grand singing finale!
            if (t0 >= 27.6 && t0 < 29.6)
            {
                const int modVal = static_cast<int>(std::lround(smoothLerp(t0, 27.6, 28.8, 0.0f, 88.0f)));
                midi.addEvent(juce::MidiMessage::controllerEvent(1, 1, std::clamp(modVal, 0, 127)), 0);
                liveAction = "HARMONIC FEEDBACK BLOOM + VIBRATO FINALE";
            }
            else if (t0 >= 24.8)
            {
                liveAction = "SWEEPING PLEXI GAIN + SPEAKER FEEDBACK";
            }
            else
            {
                liveAction = "4x OVERSAMPLED PLEXI CRUNCH + 4x12 CLOSED";
            }
        }

        // Gather sample-accurate MIDI note events for this frame [t0, t1)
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

        // Render exact 1600 samples of stereo pure-DSP guitar & amp audio
        frameAudio.clear();
        processor.processBlock(frameAudio, midi);

        const int dstStart = frame * kSamplesPerFrame;
        fullAudio.copyFrom(0, dstStart, frameAudio, 0, 0, kSamplesPerFrame);
        fullAudio.copyFrom(1, dstStart, frameAudio, 1, 0, kSamplesPerFrame);

        // Synchronously refresh ALL UI controls, fretboard, pickups, LEDs, scope & keyboard!
        editor->refreshVisualState();
        const auto pluginSnap = editor->createComponentSnapshot(editor->getLocalBounds(), true, 2.0f);

        // Compose 1920x1080 studio frame
        {
            juce::Graphics g(canvas);
            drawBackdropAndOverlay(g, pluginSnap, t0, kScenes[static_cast<size_t>(sceneIdx)], liveAction);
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
        return 1;
    }

    // Gentle broadcast normalize (-1.0 dBFS ceiling) + 0.4s end fadeout
    float maxAbs = 0.0f;
    const int totalSamps = fullAudio.getNumSamples();
    for (int ch = 0; ch < 2; ++ch)
    {
        const float* ptr = fullAudio.getReadPointer(ch);
        for (int i = 0; i < totalSamps; ++i)
            maxAbs = std::max(maxAbs, std::abs(ptr[i]));
    }
    const float gain = (maxAbs > 0.001f) ? std::min(1.35f, 0.89f / maxAbs) : 1.0f;
    const int fadeLen = static_cast<int>(kSampleRate * 0.40);
    for (int ch = 0; ch < 2; ++ch)
    {
        float* ptr = fullAudio.getWritePointer(ch);
        for (int i = 0; i < totalSamps; ++i)
        {
            float env = 1.0f;
            if (i > totalSamps - fadeLen)
                env = static_cast<float>(totalSamps - i) / static_cast<float>(fadeLen);
            ptr[i] *= gain * env;
        }
    }

    // Write synchronized 24-bit / 48 kHz stereo WAV
    {
        juce::WavAudioFormat wavFormat;
        if (auto stream = std::unique_ptr<juce::FileOutputStream>(tempWav.createOutputStream()))
        {
            if (auto writer = std::unique_ptr<juce::AudioFormatWriter>(
                    wavFormat.createWriterFor(stream.get(), kSampleRate, 2, 24, {}, 0)))
            {
                stream.release();
                writer->writeFromAudioSampleBuffer(fullAudio, 0, totalSamps);
            }
        }
    }

    // Mux video + 256 kbps AAC stereo audio with faststart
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

    // Clean up temporary files immediately after muxing
    tempSilentMp4.deleteFile();
    tempWav.deleteFile();

    std::cout << "\nSUCCESS! Rendered synchronized 1080p 30fps demo video: " << outMp4.getFullPathName() << "\n";
    return 0;
}
