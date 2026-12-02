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
constexpr double kDurationSec = 30.0;
constexpr int kTotalFrames = static_cast<int>(kDurationSec * kFps);
constexpr int kVideoW = 1920;
constexpr int kVideoH = 1080;

struct MidiNoteEvent
{
    double startSec;
    double endSec; // < 0 means percussive one-shot (no explicit noteOff needed)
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
    { 0.0,  7.5,  "01", "TENSION RISER & SEISMIC SUB DROP",
      "Exponential Riser + Bowed Metal Horror Stinger + Doppler Whoosh  ->  Sub Drop & Tam-Tam Gong",
      juce::Colour(0xFF38BDF8) },
    { 7.5,  15.0, "02", "SAMURAI TAIKO ENSEMBLE",
      "Multi-Drummer Micro-Flam Spread (0-18 ms)  |  Live Stage Space: STUDIO -> STAGE -> COLOSSEUM",
      juce::Colour(0xFFFF6A1A) },
    { 15.0, 22.0, "03", "INDUSTRIAL ANVIL & SCRAPYARD SLAMS",
      "12-Mode Inharmonic Steel & Brake Drum Resonators  +  Parallel 8:1 Slam Compression Pumping",
      juce::Colour(0xFFFFB238) },
    { 22.0, 30.0, "04", "HYBRID BRAAAM & TRAILER TUTTI FINALE",
      "Chromatic Zimmer-Style Brass (C3 -> Eb3 -> F3 -> G3 -> C3)  +  Colossal O-Daiko & Colosseum Tail",
      juce::Colour(0xFFFF5722) }
};

void setParamPlain(impactx::ImpactXAudioProcessor& proc, const juce::String& id, float plainValue)
{
    if (auto* p = proc.apvts.getParameter(id))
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

std::vector<MidiNoteEvent> buildTrailerScore()
{
    std::vector<MidiNoteEvent> ev;
    auto hit = [&](double t, int note, float vel, double holdSec = -1.0)
    {
        ev.push_back({ t, holdSec > 0.0 ? (t + holdSec) : -1.0, note, vel });
    };

    // ------------------------------------------------------------------------
    // SCENE 1 (0.0 - 7.5s): Tension Riser + Bowed Metal + Whoosh -> Seismic Sub Drop + O-Daiko + Gong
    // ------------------------------------------------------------------------
    hit(0.12, 46, 0.94f);        // Riser Boom (~2.8s build into climax)
    hit(0.45, 43, 0.80f, 2.35);  // Bowed Metal Horror Stinger
    hit(2.38, 47, 0.90f);        // Doppler Whoosh Pass-By
    hit(3.05, 44, 1.00f);        // Seismic Sub Drop!
    hit(3.05, 36, 0.98f);        // O-Daiko War Drum Boom
    hit(3.10, 42, 0.88f);        // Tam-Tam Gong Swell

    hit(4.95, 47, 0.86f);        // Second Doppler Whoosh R->L
    hit(5.55, 44, 0.96f);        // Second Seismic Sub Drop
    hit(5.55, 38, 0.92f);        // Gran Cassa Boom
    hit(5.60, 42, 0.82f);        // Gong Shimmer

    // ------------------------------------------------------------------------
    // SCENE 2 (7.5 - 15.0s): Samurai Taiko Ensemble (sequencer runs at 128 BPM + dramatic fills)
    // ------------------------------------------------------------------------
    // Add extra cinematic punctuation accents on bar boundaries while the 16-step ostinato drives
    hit(7.55,  36, 0.98f);       // Opening O-Daiko slam
    hit(9.42,  37, 0.96f);       // Bar 2 Taiko Ensemble accent
    hit(10.00, 36, 0.96f);       // Stage -> Scoring Stage hit
    hit(11.30, 38, 0.92f);       // Gran Cassa swell
    hit(12.50, 36, 1.00f);       // Stage -> Colosseum colossal slam
    hit(12.50, 37, 0.98f);
    hit(14.35, 37, 0.94f);       // Flam roll lead-in to Scene 3
    hit(14.60, 39, 0.92f);
    hit(14.80, 37, 0.98f);

    // ------------------------------------------------------------------------
    // SCENE 3 (15.0 - 22.0s): Industrial Anvil & Scrapyard Slams (126 BPM action chase + slam comp)
    // ------------------------------------------------------------------------
    hit(15.05, 40, 1.00f);       // Heavy Blacksmith Anvil Slam
    hit(15.05, 36, 0.96f);       // O-Daiko punch
    hit(16.00, 41, 0.90f);       // Scrapyard Pipe clang
    hit(16.95, 40, 0.98f);       // Anvil Slam
    hit(17.90, 47, 0.88f);       // Action chase Whoosh
    hit(18.85, 40, 1.00f);       // Anvil + Brake Drum + Gran Cassa
    hit(18.85, 38, 0.94f);
    hit(19.80, 41, 0.92f);
    hit(20.75, 40, 1.00f);
    hit(21.25, 47, 0.92f);       // Transition Whoosh into Braaam Finale

    // ------------------------------------------------------------------------
    // SCENE 4 (22.0 - 30.0s): Chromatic Zimmer Hybrid Braaam (C3 -> Eb3 -> F3 -> G3 -> C3+G3 Finale)
    // ------------------------------------------------------------------------
    // Bar 1: C3 (MIDI 48)
    hit(22.10, 48, 0.98f, 1.40);
    hit(22.10, 44, 0.96f);       // Sub Drop
    hit(22.10, 36, 1.00f);       // O-Daiko
    hit(22.65, 37, 0.86f);       // Taiko Ensemble
    hit(23.05, 40, 0.92f);       // Anvil Slam
    hit(23.40, 37, 0.88f);

    // Bar 2: Eb3 (MIDI 51)
    hit(23.70, 51, 0.98f, 1.30);
    hit(23.70, 38, 0.95f);       // Gran Cassa
    hit(23.70, 36, 0.96f);
    hit(24.25, 40, 0.92f);       // Anvil
    hit(24.65, 47, 0.90f);       // Whoosh

    // Bar 3: F3 (MIDI 53)
    hit(25.15, 53, 0.98f, 1.15);
    hit(25.15, 36, 1.00f);       // O-Daiko
    hit(25.15, 37, 0.94f);       // Taiko Ens
    hit(25.70, 41, 0.88f);       // Scrap Pipe
    hit(26.05, 39, 0.90f);       // War Toms

    // Bar 4: G3 (MIDI 55)
    hit(26.40, 55, 1.00f, 1.15);
    hit(26.40, 40, 0.98f);       // Anvil Slam
    hit(26.40, 36, 0.98f);
    hit(27.00, 37, 0.92f);       // Taiko build-up roll
    hit(27.25, 37, 0.96f);
    hit(27.45, 39, 0.94f);

    // GRAND FINALE: C3 + G3 Power Fifth Braaam Tutti + Seismic Sub Drop + Gong + Anvil + O-Daiko!
    hit(27.65, 48, 1.00f, 1.85); // C3 Braaam
    hit(27.65, 55, 0.94f, 1.85); // G3 Braaam
    hit(27.65, 44, 1.00f);       // Seismic Sub Drop
    hit(27.65, 36, 1.00f);       // O-Daiko
    hit(27.65, 40, 0.96f);       // Anvil Slam
    hit(27.70, 42, 0.94f);       // Tam-Tam Gong Swell into Colosseum tail!

    return ev;
}

void drawBackdropAndOverlay(juce::Graphics& g,
                            const juce::Image& synthFrame,
                            double timeSec,
                            const SceneInfo& scene,
                            const std::string& liveActionText)
{
    // 1. Sleek obsidian cinematic studio backdrop with subtle radial spotlight
    juce::ColourGradient bgGrad(juce::Colour(0xFF171C26), kVideoW * 0.5f, kVideoH * 0.45f,
                                juce::Colour(0xFF07090D), 0.0f, 0.0f, true);
    g.setGradientFill(bgGrad);
    g.fillRect(0, 0, kVideoW, kVideoH);

    // Subtle colored ambient aura matching the current scene accent
    juce::ColourGradient aura(scene.accent.withAlpha(0.13f), kVideoW * 0.5f, kVideoH * 0.50f,
                              scene.accent.withAlpha(0.0f), kVideoW * 0.5f, 30.0f, true);
    g.setGradientFill(aura);
    g.fillRect(0, 0, kVideoW, kVideoH);

    // 2. Top Studio Header Bar (y = 0 .. 90)
    g.setColour(juce::Colour(0xFFFF6A1A));
    g.fillRoundedRectangle(76.0f, 22.0f, 6.0f, 38.0f, 2.5f);

    g.setColour(juce::Colour(0xFFF2F5FA));
    g.setFont(juce::Font(juce::FontOptions(32.0f, juce::Font::bold)));
    g.drawText("IMPACTX", 94, 20, 170, 40, juce::Justification::centredLeft);

    g.setColour(juce::Colour(0xFFFFB238));
    g.fillRoundedRectangle(252.0f, 26.0f, 66.0f, 28.0f, 4.0f);
    g.setColour(juce::Colour(0xFF0E1116));
    g.setFont(juce::Font(juce::FontOptions(14.0f, juce::Font::bold)));
    g.drawText("DSP", 252, 26, 66, 28, juce::Justification::centred);

    g.setColour(juce::Colour(0xFF9AA6B8));
    g.setFont(juce::Font(juce::FontOptions(14.5f, juce::Font::bold)));
    g.drawText("PURE-DSP CINEMATIC PERCUSSION, TAIKO & TRAILER FX  |  ZERO SAMPLES",
               334, 29, 760, 22, juce::Justification::centredLeft);

    // Live action badge pill on top right
    if (!liveActionText.empty())
    {
        const auto pill = juce::Rectangle<float>(1210.0f, 22.0f, 505.0f, 36.0f);
        g.setColour(juce::Colour(0xFF121620));
        g.fillRoundedRectangle(pill, 6.0f);
        g.setColour(scene.accent.withAlpha(0.88f));
        g.drawRoundedRectangle(pill, 6.0f, 1.4f);

        g.setColour(scene.accent);
        g.fillEllipse(pill.getX() + 14.0f, pill.getCentreY() - 4.5f, 9.0f, 9.0f);

        g.setColour(juce::Colours::white);
        g.setFont(juce::Font(juce::FontOptions(13.5f, juce::Font::bold)));
        g.drawText(liveActionText, pill.withTrimmedLeft(32.0f).withTrimmedRight(10.0f).toNearestInt(),
                   juce::Justification::centredLeft, false);
    }

    // Timecode readout
    g.setColour(juce::Colour(0xFF8C95A5));
    g.setFont(juce::Font(juce::FontOptions(15.0f, juce::Font::bold)));
    const std::string tc = formatTime(timeSec) + " / " + formatTime(kDurationSec);
    g.drawText(tc, 1730, 28, 114, 24, juce::Justification::centredRight);

    // Dual ember-orange / tungsten-amber accent underline under top bar
    g.setColour(juce::Colour(0xFFFF6A1A));
    g.fillRect(76.0f, 74.0f, 884.0f, 2.5f);
    g.setColour(juce::Colour(0xFFFFB238));
    g.fillRect(960.0f, 74.0f, 884.0f, 2.5f);

    // 3. Drop shadow & Crisp IMPACTX Console centered cleanly at (270, 96, 1380, 846)
    const int synthW = 1380;
    const int synthH = 846;
    const int synthX = (kVideoW - synthW) / 2;
    const int synthY = 96;

    for (int i = 1; i <= 5; ++i)
    {
        g.setColour(juce::Colours::black.withAlpha(0.16f));
        g.fillRoundedRectangle(static_cast<float>(synthX - i * 4),
                               static_cast<float>(synthY + i * 4),
                               static_cast<float>(synthW + i * 8),
                               static_cast<float>(synthH + i * 4),
                               10.0f);
    }

    g.setImageResamplingQuality(juce::Graphics::highResamplingQuality);
    g.setOpacity(1.0f);
    g.drawImage(synthFrame, synthX, synthY, synthW, synthH,
                0, 0, synthFrame.getWidth(), synthFrame.getHeight());

    g.setColour(scene.accent.withAlpha(0.28f));
    g.drawRoundedRectangle(static_cast<float>(synthX) - 0.5f, static_cast<float>(synthY) - 0.5f,
                           static_cast<float>(synthW) + 1.0f, static_cast<float>(synthH) + 1.0f,
                           8.0f, 1.2f);

    // 4. Bottom Scene Caption Card & Timeline Progress Bar (y = 958 .. 1062)
    const auto card = juce::Rectangle<float>(76.0f, 958.0f, 1768.0f, 74.0f);
    g.setColour(juce::Colour(0xFF12161F));
    g.fillRoundedRectangle(card, 7.0f);
    g.setColour(juce::Colour(0xFF2B3242));
    g.drawRoundedRectangle(card, 7.0f, 1.2f);

    // Scene number badge
    const auto badgeRect = juce::Rectangle<float>(card.getX() + 18.0f, card.getY() + 14.0f, 64.0f, 46.0f);
    g.setColour(juce::Colour(0xFF0A0C10));
    g.fillRoundedRectangle(badgeRect, 5.0f);
    g.setColour(scene.accent);
    g.drawRoundedRectangle(badgeRect, 5.0f, 1.6f);
    g.setColour(scene.accent);
    g.setFont(juce::Font(juce::FontOptions(26.0f, juce::Font::bold)));
    g.drawText(scene.badge, badgeRect.toNearestInt(), juce::Justification::centred);

    // Scene Title + Subtitle
    g.setColour(juce::Colours::white);
    g.setFont(juce::Font(juce::FontOptions(21.5f, juce::Font::bold)));
    g.drawText(scene.title, static_cast<int>(badgeRect.getRight() + 20), static_cast<int>(card.getY() + 11),
               900, 26, juce::Justification::centredLeft, false);

    g.setColour(juce::Colour(0xFFA7B2C4));
    g.setFont(juce::Font(juce::FontOptions(14.5f, juce::Font::plain)));
    g.drawText(scene.subtitle, static_cast<int>(badgeRect.getRight() + 20), static_cast<int>(card.getY() + 40),
               1320, 22, juce::Justification::centredLeft, false);

    // Scene indicator pills on right side of bottom card
    const float dotsStartX = card.getRight() - 210.0f;
    for (size_t i = 0; i < kScenes.size(); ++i)
    {
        const bool active = (timeSec >= kScenes[i].startSec && timeSec < kScenes[i].endSec);
        const float dx = dotsStartX + static_cast<float>(i) * 48.0f;
        const auto pRect = juce::Rectangle<float>(dx, card.getCentreY() - 13.0f, 38.0f, 26.0f);
        g.setColour(active ? kScenes[i].accent : juce::Colour(0xFF1E2430));
        g.fillRoundedRectangle(pRect, 4.0f);
        g.setColour(active ? juce::Colour(0xFF0B0E14) : juce::Colour(0xFF7D8696));
        g.setFont(juce::Font(juce::FontOptions(13.0f, juce::Font::bold)));
        g.drawText(kScenes[i].badge, pRect.toNearestInt(), juce::Justification::centred);
    }

    // Bottom Timeline Progress Bar
    const float prog = std::clamp(static_cast<float>(timeSec / kDurationSec), 0.0f, 1.0f);
    const auto barBg = juce::Rectangle<float>(76.0f, 1044.0f, 1768.0f, 6.0f);
    g.setColour(juce::Colour(0xFF1F2530));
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
                                  : juce::File::getCurrentWorkingDirectory().getChildFile("impactx_demo.mp4");
    const juce::File tempWav = outMp4.getSiblingFile("impactx_demo_track_tmp.wav");
    const juce::File tempSilentMp4 = outMp4.getSiblingFile("impactx_demo_silent_tmp.mp4");

    tempSilentMp4.deleteFile();
    tempWav.deleteFile();
    outMp4.deleteFile();

    impactx::ImpactXAudioProcessor processor;
    processor.prepareToPlay(kSampleRate, kSamplesPerFrame);

    auto editor = std::make_unique<impactx::ImpactXAudioProcessorEditor>(processor);
    editor->setBounds(0, 0, editor->getWidth(), editor->getHeight());

    const auto score = buildTrailerScore();
    juce::AudioBuffer<float> fullAudio(2, kTotalFrames * kSamplesPerFrame);
    fullAudio.clear();

    // Stream raw 1080p BGRA frames straight into /opt/homebrew/bin/ffmpeg
    const std::string ffmpegCmd =
        "/opt/homebrew/bin/ffmpeg -y -loglevel warning "
        "-f rawvideo -pix_fmt bgra -s 1920x1080 -r 30 -i - "
        "-c:v libx264 -preset medium -crf 18 -pix_fmt yuv420p "
        "\"" + tempSilentMp4.getFullPathName().toStdString() + "\"";

    FILE* ffmpegPipe = popen(ffmpegCmd.c_str(), "w");
    if (ffmpegPipe == nullptr)
    {
        std::cerr << "Failed to launch /opt/homebrew/bin/ffmpeg pipe!\n";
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

        // Scene boundary transitions
        if (sceneIdx != lastSceneIdx)
        {
            if (sceneIdx == 0)
            {
                processor.applyFactoryPreset(14); // 15 Tension Risers & Whooshes
                setParamPlain(processor, "seqPlay", 0.0f);
                setParamPlain(processor, "stageSpace", 2.0f); // CATHEDRAL
                setParamPlain(processor, "stageSize", 0.72f);
                setParamPlain(processor, "stageMix", 0.42f);
                setParamPlain(processor, "subWeight", 0.64f);
                setParamPlain(processor, "slamComp", 0.52f);
                setParamPlain(processor, "outputGain", 0.86f);
                setParamPlain(processor, impactx::ImpactXAudioProcessor::padParamId(10, "decay"), 0.62f);
                setParamPlain(processor, impactx::ImpactXAudioProcessor::padParamId(10, "punch"), 0.85f);
                processor.setSelectedPad(10); // RISER BOOM
            }
            else if (sceneIdx == 1)
            {
                processor.applyFactoryPreset(3); // 04 Samurai Taiko Dojo
                setParamPlain(processor, "bpm", 128.0f);
                setParamPlain(processor, "intensity", 2.0f); // EPIC
                setParamPlain(processor, "seqPlay", 1.0f);
                setParamPlain(processor, "stageSpace", 0.0f); // Start STUDIO!
                setParamPlain(processor, "stageSize", 0.35f);
                setParamPlain(processor, "stageMix", 0.34f);
                setParamPlain(processor, "outputGain", 0.86f);
                processor.setSelectedPad(1); // TAIKO ENS
            }
            else if (sceneIdx == 2)
            {
                processor.applyFactoryPreset(5); // 06 Industrial Scrapyard
                setParamPlain(processor, "bpm", 126.0f);
                setParamPlain(processor, "intensity", 2.0f);
                setParamPlain(processor, "seqPlay", 1.0f);
                setParamPlain(processor, "stageSpace", 1.0f); // SCORING STAGE
                setParamPlain(processor, "stageSize", 0.58f);
                setParamPlain(processor, "stageMix", 0.36f);
                setParamPlain(processor, "slamComp", 0.25f);
                setParamPlain(processor, "outputGain", 0.86f);
                processor.setSelectedPad(4); // ANVIL SLAM
            }
            else if (sceneIdx == 3)
            {
                processor.applyFactoryPreset(15); // 16 Hybrid Trailer Tutti
                setParamPlain(processor, "seqPlay", 0.0f);
                setParamPlain(processor, "stageSpace", 3.0f); // COLOSSEUM
                setParamPlain(processor, "stageSize", 0.82f);
                setParamPlain(processor, "stageMix", 0.42f);
                setParamPlain(processor, "subWeight", 0.72f);
                setParamPlain(processor, "slamComp", 0.68f);
                setParamPlain(processor, "chromaticTarget", 0.0f); // BRAAAM
                setParamPlain(processor, "outputGain", 0.86f);
                setParamPlain(processor, impactx::ImpactXAudioProcessor::padParamId(9, "tune"), 0.0f);
                setParamPlain(processor, impactx::ImpactXAudioProcessor::padParamId(9, "level"), 0.96f);
                processor.setSelectedPad(9); // BRAAAM
            }
            lastSceneIdx = sceneIdx;
        }

        // Real-time automated live knob/stage/pad choreography
        std::string liveAction;
        if (sceneIdx == 0)
        {
            if (t0 < 2.35)
            {
                processor.setSelectedPad(10);
                setParamPlain(processor, impactx::ImpactXAudioProcessor::padParamId(10, "drive"),
                              smoothLerp(t0, 0.1, 2.35, 0.25f, 0.68f));
                liveAction = "RISER BOOM + BOWED METAL SUSPENSE";
            }
            else if (t0 < 3.05)
            {
                processor.setSelectedPad(11);
                liveAction = "DOPPLER WHOOSH STEREO PASS-BY";
            }
            else if (t0 < 4.95)
            {
                processor.setSelectedPad(8);
                liveAction = "SEISMIC SUB DROP + O-DAIKO + GONG!";
            }
            else
            {
                processor.setSelectedPad(6);
                liveAction = "TAM-TAM SHIMMER CASCADE & SUB IMPACT";
            }
        }
        else if (sceneIdx == 1)
        {
            processor.setSelectedPad(1); // TAIKO ENS
            const float flam = smoothLerp(t0, 7.6, 14.5, 0.14f, 0.94f);
            setParamPlain(processor, impactx::ImpactXAudioProcessor::padParamId(1, "flam"), flam);
            setParamPlain(processor, "stageSize", smoothLerp(t0, 7.6, 14.5, 0.34f, 0.86f));
            setParamPlain(processor, "stageMix", smoothLerp(t0, 7.6, 14.5, 0.26f, 0.46f));

            if (t0 < 10.0)
            {
                setParamPlain(processor, "stageSpace", 0.0f);
                liveAction = "STAGE: STUDIO  |  SWEEPING ENSEMBLE FLAM";
            }
            else if (t0 < 12.5)
            {
                setParamPlain(processor, "stageSpace", 1.0f);
                liveAction = "STAGE: SCORING STAGE  |  6-DRUMMER FLAM";
            }
            else
            {
                setParamPlain(processor, "stageSpace", 3.0f);
                liveAction = "STAGE: COLOSSEUM  |  WIDE WAR DRUM ROLL";
            }
        }
        else if (sceneIdx == 2)
        {
            const float slam = smoothLerp(t0, 15.2, 21.4, 0.26f, 0.88f);
            const float drv = smoothLerp(t0, 15.2, 21.4, 0.36f, 0.78f);
            setParamPlain(processor, "slamComp", slam);
            setParamPlain(processor, impactx::ImpactXAudioProcessor::padParamId(4, "drive"), drv);
            setParamPlain(processor, impactx::ImpactXAudioProcessor::padParamId(5, "drive"), drv);

            if (t0 < 18.6)
            {
                processor.setSelectedPad(4); // ANVIL SLAM
                liveAction = "12-MODE ANVIL SLAM  |  SLAM COMP PUMPING";
            }
            else
            {
                processor.setSelectedPad(5); // SCRAP PIPE
                liveAction = "SCRAP PIPE & WAR TOMS  |  MAX PARALLEL SLAM";
            }
        }
        else if (sceneIdx == 3)
        {
            processor.setSelectedPad(9); // BRAAAM
            setParamPlain(processor, impactx::ImpactXAudioProcessor::padParamId(9, "drive"),
                          smoothLerp(t0, 22.1, 28.0, 0.48f, 0.82f));
            setParamPlain(processor, "stageMix", smoothLerp(t0, 22.1, 29.5, 0.38f, 0.56f));

            if (t0 < 23.70)      liveAction = "CHROMATIC BRAAAM: C3  +  SEISMIC SUB";
            else if (t0 < 25.15) liveAction = "CHROMATIC BRAAAM: Eb3  +  GRAN CASSA";
            else if (t0 < 26.40) liveAction = "CHROMATIC BRAAAM: F3  +  WAR DRUMS";
            else if (t0 < 27.65) liveAction = "CHROMATIC BRAAAM: G3  +  ANVIL BUILD";
            else                 liveAction = "FINALE: C3+G3 BRAAAM TUTTI  |  COLOSSEUM";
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
            if (ev.endSec >= 0.0 && ev.endSec >= t0 && ev.endSec < t1)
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

        // Synchronously update all UI controls, pads, waveform, 24-band spectrum, meters, and step indicator
        editor->refreshVisualState();
        const auto synthSnap = editor->createComponentSnapshot(editor->getLocalBounds(), true, 1.5f);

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

    // Write synchronized 24-bit / 48 kHz stereo WAV for muxing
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

    // Mux H.264 video + 256 kbps AAC stereo audio with faststart
    const std::string muxCmd =
        "/opt/homebrew/bin/ffmpeg -y -loglevel warning "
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

    std::cout << "\nSUCCESS! Rendered synchronized 1080p 30fps HD showcase video: "
              << outMp4.getFullPathName() << "\n";
    return 0;
}
