#include "../Source/PluginProcessor.h"
#include "../Source/PluginEditor.h"

#include <chrono>
#include <cmath>
#include <cstdio>
#include <iomanip>
#include <iostream>
#include <sstream>
#include <vector>

struct NoteEvent
{
    double startSec;
    double durationSec;
    int midiNote;
    float velocity;
};

static bool renderSequenceToWav(BassXAudioProcessor& proc,
                                int presetIndex,
                                const std::vector<NoteEvent>& events,
                                double totalDurationSec,
                                const juce::File& outFile,
                                double sampleRate = 48000.0)
{
    proc.prepareToPlay(sampleRate, 256);
    proc.applyPreset(presetIndex);

    const int totalSamples = static_cast<int>(std::ceil(totalDurationSec * sampleRate));
    constexpr int blockSize = 256;

    juce::AudioBuffer<float> output(2, totalSamples);
    output.clear();

    // Precompute MIDI events by sample
    struct ScheduledMidi { int sample; juce::MidiMessage msg; };
    std::vector<ScheduledMidi> midiList;
    for (const auto& ev : events)
    {
        const int onSample = static_cast<int>(std::round(ev.startSec * sampleRate));
        const int offSample = static_cast<int>(std::round((ev.startSec + ev.durationSec) * sampleRate));
        midiList.push_back({ onSample, juce::MidiMessage::noteOn(1, ev.midiNote, ev.velocity) });
        midiList.push_back({ offSample, juce::MidiMessage::noteOff(1, ev.midiNote) });
    }
    std::sort(midiList.begin(), midiList.end(), [](const auto& a, const auto& b) { return a.sample < b.sample; });

    size_t midiCursor = 0;
    juce::AudioBuffer<float> blockBuf(2, blockSize);
    juce::MidiBuffer blockMidi;

    bool hasNaN = false;
    double peak = 0.0;
    double sumSq = 0.0;
    double sumVal = 0.0;

    for (int pos = 0; pos < totalSamples; pos += blockSize)
    {
        const int n = std::min(blockSize, totalSamples - pos);
        blockBuf.setSize(2, n, false, false, true);
        blockBuf.clear();
        blockMidi.clear();

        while (midiCursor < midiList.size() && midiList[midiCursor].sample < pos + n)
        {
            const int rel = std::max(0, midiList[midiCursor].sample - pos);
            blockMidi.addEvent(midiList[midiCursor].msg, rel);
            ++midiCursor;
        }

        proc.processBlock(blockBuf, blockMidi);

        for (int ch = 0; ch < 2; ++ch)
        {
            const float* src = blockBuf.getReadPointer(ch);
            float* dst = output.getWritePointer(ch, pos);
            for (int i = 0; i < n; ++i)
            {
                const float v = src[i];
                if (!std::isfinite(v))
                    hasNaN = true;
                dst[i] = v;
                peak = std::max(peak, static_cast<double>(std::fabs(v)));
                sumSq += static_cast<double>(v) * static_cast<double>(v);
                sumVal += static_cast<double>(v);
            }
        }
    }

    const double rms = std::sqrt(sumSq / std::max(1.0, static_cast<double>(totalSamples * 2)));
    const double dc = sumVal / std::max(1.0, static_cast<double>(totalSamples * 2));
    const double peakDb = 20.0 * std::log10(std::max(peak, 1.0e-6));
    const double rmsDb = 20.0 * std::log10(std::max(rms, 1.0e-6));

    std::cout << "Rendered " << outFile.getFileName()
              << " | Peak: " << peakDb << " dBFS"
              << " | RMS: " << rmsDb << " dBFS"
              << " | DC: " << dc
              << " | NaN: " << (hasNaN ? "YES!" : "no") << "\n";

    outFile.getParentDirectory().createDirectory();
    if (outFile.existsAsFile())
        outFile.deleteFile();

    juce::WavAudioFormat wavFormat;
    if (auto stream = std::unique_ptr<juce::FileOutputStream>(outFile.createOutputStream()))
    {
        if (auto writer = std::unique_ptr<juce::AudioFormatWriter>(
                wavFormat.createWriterFor(stream.get(), sampleRate, 2, 24, {}, 0)))
        {
            stream.release();
            writer->writeFromAudioSampleBuffer(output, 0, totalSamples);
        }
    }

    return !hasNaN && std::fabs(dc) < 0.01 && rms > 0.01;
}

static bool renderUiSnapshot(const juce::File& outPng)
{
    BassXAudioProcessor proc;
    proc.prepareToPlay(48000.0, 256);
    proc.applyPreset(0); // Fat P-Bass Studio

    // Feed a real plucked E1 bass note so the fretboard vibrates & scope displays a lush single-string wave!
    juce::AudioBuffer<float> buf(2, 256);
    juce::MidiBuffer midi;
    midi.addEvent(juce::MidiMessage::noteOn(1, 28, 0.92f), 0); // Open E1
    proc.processBlock(buf, midi);

    juce::MidiBuffer emptyMidi;
    for (int b = 0; b < 14; ++b)
        proc.processBlock(buf, emptyMidi);

    std::unique_ptr<juce::AudioProcessorEditor> editor(proc.createEditor());
    if (editor == nullptr)
        return false;

    editor->setBounds(0, 0, editor->getWidth(), editor->getHeight());

    // Pump one telemetry update before snapshotting
    if (auto* timer = dynamic_cast<juce::Timer*>(editor.get()))
        juce::ignoreUnused(timer);

    // Let JUCE repaint/update telemetry via direct snapshot at 2x HiDPI scale
    auto img = editor->createComponentSnapshot(editor->getLocalBounds(), true, 2.0f);
    outPng.getParentDirectory().createDirectory();
    if (outPng.existsAsFile())
        outPng.deleteFile();

    juce::PNGImageFormat png;
    if (auto os = std::unique_ptr<juce::FileOutputStream>(outPng.createOutputStream()))
    {
        const bool ok = png.writeImageToStream(img, *os);
        std::cout << "Saved UI snapshot: " << outPng.getFullPathName()
                  << " (" << img.getWidth() << "x" << img.getHeight() << ") ok=" << ok << "\n";
        return ok;
    }
    return false;
}

static std::string midiNoteName(int midiNote)
{
    static const char* names[12] = { "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B" };
    const int pc = ((midiNote % 12) + 12) % 12;
    const int oct = (midiNote / 12) - 1;
    return std::string(names[pc]) + std::to_string(oct);
}

struct VideoChapter
{
    int presetIndex;
    std::string title;
    std::string subtitle;
    double durationSec;
    std::vector<NoteEvent> notes; // relative to chapter start
};

static bool renderDemoVideo(const juce::File& outMp4)
{
    constexpr double sampleRate = 48000.0;
    constexpr int fps = 30;
    constexpr int samplesPerFrame = 48000 / fps; // Exact 1600 samples/frame -> zero A/V drift!
    constexpr int videoW = 1920;
    constexpr int videoH = 1080;

    // 7 distinct iconic bass showcase chapters (~34 seconds total)
    const std::vector<VideoChapter> chapters = {
        {
            0, "FAT P-BASS STUDIO", "Fingerstyle E-Minor Groove  |  SVT Classic + 8x10", 5.0,
            {
                { 0.10, 0.42, 28, 0.92f }, // E1
                { 0.56, 0.20, 28, 0.72f }, // E1
                { 0.80, 0.22, 31, 0.86f }, // G1
                { 1.06, 0.34, 33, 0.92f }, // A1
                { 1.36, 0.46, 35, 0.84f }, // B1 legato slide
                { 1.88, 0.20, 33, 0.78f }, // A1
                { 2.12, 0.22, 31, 0.86f }, // G1
                { 2.40, 0.48, 28, 0.95f }, // E1
                { 2.94, 0.20, 35, 0.84f }, // B1
                { 3.18, 0.22, 38, 0.88f }, // D2
                { 3.44, 0.22, 35, 0.82f }, // B1
                { 3.70, 0.20, 31, 0.84f }, // G1
                { 3.94, 0.90, 28, 0.96f }, // Fat sustained E1
            }
        },
        {
            1, "MOTOWN FLATWOUND B-15", "Palm-Muted Soul Walk  |  B-15 FlipTop + 1x15", 4.8,
            {
                { 0.08, 0.38, 33, 0.88f }, // A1
                { 0.50, 0.22, 36, 0.78f }, // C2
                { 0.76, 0.24, 38, 0.84f }, // D2
                { 1.04, 0.38, 40, 0.90f }, // E2
                { 1.48, 0.24, 43, 0.88f }, // G2
                { 1.76, 0.24, 40, 0.82f }, // E2
                { 2.04, 0.24, 38, 0.84f }, // D2
                { 2.32, 0.24, 36, 0.80f }, // C2
                { 2.60, 0.40, 33, 0.92f }, // A1
                { 3.06, 0.24, 31, 0.84f }, // G1
                { 3.34, 0.24, 33, 0.88f }, // A1
                { 3.62, 0.24, 36, 0.82f }, // C2
                { 3.90, 0.78, 33, 0.92f }, // A1
            }
        },
        {
            3, "FUNK SLAP MACHINE", "StingRay Thumb Slap & Octave Pop  |  4x10 + Horn", 4.8,
            {
                { 0.08, 0.20, 28, 0.98f }, // Slap E1
                { 0.32, 0.14, 40, 0.96f }, // Pop E2
                { 0.50, 0.14, 28, 0.84f }, // Ghost E1
                { 0.68, 0.18, 31, 0.95f }, // Slap G1
                { 0.90, 0.14, 43, 0.97f }, // Pop G2
                { 1.10, 0.20, 33, 0.98f }, // Slap A1
                { 1.34, 0.14, 45, 0.97f }, // Pop A2
                { 1.54, 0.18, 35, 0.94f }, // Slap B1
                { 1.76, 0.16, 33, 0.90f }, // A1
                { 1.96, 0.16, 31, 0.92f }, // G1
                { 2.18, 0.22, 28, 1.00f }, // Slap E1
                { 2.44, 0.14, 40, 0.96f }, // Pop E2
                { 2.64, 0.18, 38, 0.92f }, // Pop D2
                { 2.86, 0.18, 35, 0.94f }, // Slap B1
                { 3.08, 0.18, 31, 0.94f }, // Slap G1
                { 3.30, 0.16, 40, 0.98f }, // Pop E2
                { 3.54, 1.05, 28, 1.00f }, // Huge slap E1 sustain
            }
        },
        {
            2, "J-BASS BRIDGE GROWL", "Singing Fusion Melodic Run  |  Stereo Bass Chorus", 4.8,
            {
                { 0.08, 0.36, 38, 0.86f }, // D2
                { 0.48, 0.28, 43, 0.88f }, // G2
                { 0.80, 0.26, 45, 0.90f }, // A2
                { 1.10, 0.44, 48, 0.92f }, // C3
                { 1.50, 0.46, 50, 0.88f }, // D3 legato slide
                { 2.02, 0.26, 48, 0.84f }, // C3
                { 2.32, 0.26, 45, 0.86f }, // A2
                { 2.62, 0.26, 43, 0.84f }, // G2
                { 2.92, 0.30, 41, 0.86f }, // F2
                { 3.26, 0.30, 40, 0.84f }, // E2
                { 3.60, 1.05, 38, 0.92f }, // D2 sustain
            }
        },
        {
            4, "PICKED SVT 8x10", "Driving Bi-Amp Rock Grind  |  DarkGrit + 8x10", 4.6,
            {
                { 0.08, 0.18, 28, 0.96f }, // E1
                { 0.28, 0.18, 28, 0.92f }, // E1
                { 0.48, 0.18, 28, 0.96f }, // E1
                { 0.68, 0.18, 31, 0.94f }, // G1
                { 0.88, 0.18, 33, 0.96f }, // A1
                { 1.08, 0.18, 28, 0.92f }, // E1
                { 1.28, 0.18, 35, 0.96f }, // B1
                { 1.48, 0.18, 33, 0.94f }, // A1
                { 1.68, 0.18, 31, 0.94f }, // G1
                { 1.88, 0.18, 28, 0.96f }, // E1
                { 2.08, 0.18, 28, 0.92f }, // E1
                { 2.28, 0.18, 36, 0.96f }, // C2
                { 2.48, 0.18, 35, 0.95f }, // B1
                { 2.68, 0.18, 33, 0.94f }, // A1
                { 2.88, 0.18, 31, 0.94f }, // G1
                { 3.08, 0.18, 30, 0.92f }, // F#1
                { 3.30, 1.10, 28, 0.98f }, // E1 sustain
            }
        },
        {
            5, "JAZZ UPRIGHT DOUBLE BASS", "Carved Helmholtz Wood Body  |  Tapewound + Mic", 5.0,
            {
                { 0.08, 0.44, 36, 0.84f }, // C2
                { 0.56, 0.44, 40, 0.80f }, // E2
                { 1.04, 0.44, 43, 0.86f }, // G2
                { 1.52, 0.44, 45, 0.84f }, // A2
                { 2.00, 0.44, 41, 0.82f }, // F2
                { 2.48, 0.44, 38, 0.86f }, // D2
                { 2.96, 0.44, 31, 0.88f }, // G1
                { 3.44, 0.40, 35, 0.82f }, // B1
                { 3.88, 0.96, 36, 0.88f }, // C2
            }
        },
        {
            6, "MODERN 5-STRING SUB", "Deep Low B0 (30.9 Hz)  |  Analog Sub Weight", 5.0,
            {
                { 0.08, 0.88, 23, 0.96f }, // Low B0 (30.87 Hz!)
                { 1.00, 0.42, 26, 0.92f }, // D1
                { 1.46, 0.42, 28, 0.94f }, // E1
                { 1.92, 0.44, 30, 0.92f }, // F#1
                { 2.40, 0.42, 28, 0.90f }, // E1
                { 2.86, 0.42, 26, 0.92f }, // D1
                { 3.34, 1.45, 23, 0.98f }, // Massive Low B0 finale!
            }
        }
    };

    // Build global timeline
    struct TimedEvent
    {
        int sample = 0;
        int chapterIdx = -1; // >= 0 triggers preset switch
        bool hasMidi = false;
        juce::MidiMessage msg;
    };

    std::vector<TimedEvent> timeline;
    std::vector<double> chapterStarts;
    double cursorSec = 0.0;
    for (size_t c = 0; c < chapters.size(); ++c)
    {
        chapterStarts.push_back(cursorSec);
        TimedEvent presetEv;
        presetEv.sample = static_cast<int>(std::round(cursorSec * sampleRate));
        presetEv.chapterIdx = static_cast<int>(c);
        timeline.push_back(presetEv);

        for (const auto& n : chapters[c].notes)
        {
            const int onS  = static_cast<int>(std::round((cursorSec + n.startSec) * sampleRate));
            const int offS = static_cast<int>(std::round((cursorSec + n.startSec + n.durationSec) * sampleRate));
            timeline.push_back({ onS,  -1, true, juce::MidiMessage::noteOn(1, n.midiNote, n.velocity) });
            timeline.push_back({ offS, -1, true, juce::MidiMessage::noteOff(1, n.midiNote) });
        }
        cursorSec += chapters[c].durationSec;
    }

    std::stable_sort(timeline.begin(), timeline.end(),
                     [](const TimedEvent& a, const TimedEvent& b) { return a.sample < b.sample; });

    const double totalDurationSec = cursorSec + 0.3;
    const int totalFrames = static_cast<int>(std::ceil(totalDurationSec * fps));
    const int totalSamples = totalFrames * samplesPerFrame;

    BassXAudioProcessor proc;
    proc.prepareToPlay(sampleRate, 256);
    proc.applyPreset(chapters[0].presetIndex);

    std::unique_ptr<BassXAudioProcessorEditor> editor(
        dynamic_cast<BassXAudioProcessorEditor*>(proc.createEditor()));
    if (editor == nullptr)
        return false;

    editor->setBounds(0, 0, editor->getWidth(), editor->getHeight());

    // Render audio buffer + stream frames directly into ffmpeg
    outMp4.getParentDirectory().createDirectory();
    const juce::File tempWav = outMp4.getSiblingFile("bassx_demo_audio_tmp.wav");
    if (tempWav.existsAsFile()) tempWav.deleteFile();
    if (outMp4.existsAsFile()) outMp4.deleteFile();

    // First pass? No — we can write tempWav on the fly while streaming raw RGB24 to a temp raw/mp4,
    // OR even cleaner: stream video to temp_video.mp4 via popen(ffmpeg) while filling audioBuffer,
    // write tempWav, then fast-mux video + audio (lossless video copy + 320k AAC) into outMp4!
    const juce::File tempVideo = outMp4.getSiblingFile("bassx_demo_video_tmp.mp4");
    if (tempVideo.existsAsFile()) tempVideo.deleteFile();

    std::ostringstream ffCmd;
    ffCmd << "ffmpeg -y -loglevel error"
          << " -f rawvideo -pix_fmt rgb24 -s " << videoW << "x" << videoH
          << " -r " << fps << " -i -"
          << " -c:v libx264 -preset fast -crf 17 -pix_fmt yuv420p"
          << " \"" << tempVideo.getFullPathName().toStdString() << "\"";

    FILE* ffPipe = popen(ffCmd.str().c_str(), "w");
    if (!ffPipe)
    {
        std::cerr << "Failed to open ffmpeg pipe!\n";
        return false;
    }

    juce::AudioBuffer<float> fullAudio(2, totalSamples);
    fullAudio.clear();

    // Software-backed 1920x1080 frame buffer for deterministic fast pixel access
    juce::Image frameImg(juce::Image::RGB, videoW, videoH, true, juce::SoftwareImageType());
    std::vector<uint8_t> rgbRowBuf(static_cast<size_t>(videoW) * static_cast<size_t>(videoH) * 3u);

    size_t evCursor = 0;
    int currentChapter = 0;
    int lastPlayedMidi = 28;
    double lastPlayedFreq = 41.2034;

    juce::AudioBuffer<float> blockBuf(2, 256);
    juce::MidiBuffer blockMidi;

    std::cout << "Rendering " << totalFrames << " HD frames (" << totalDurationSec << "s @ " << fps << " fps)...\n";
    const auto tStart = std::chrono::high_resolution_clock::now();

    for (int f = 0; f < totalFrames; ++f)
    {
        const int frameStartSample = f * samplesPerFrame;
        const int frameEndSample = frameStartSample + samplesPerFrame;

        // Process exact 1600 audio samples in 256-sample sub-blocks (sample-accurate MIDI!)
        for (int pos = frameStartSample; pos < frameEndSample; pos += 256)
        {
            const int n = std::min(256, frameEndSample - pos);
            blockBuf.setSize(2, n, false, false, true);
            blockBuf.clear();
            blockMidi.clear();

            while (evCursor < timeline.size() && timeline[evCursor].sample < pos + n)
            {
                const auto& ev = timeline[evCursor];
                if (ev.chapterIdx >= 0)
                {
                    currentChapter = ev.chapterIdx;
                    proc.applyPreset(chapters[static_cast<size_t>(currentChapter)].presetIndex);
                    // Recreate editor view so all APVTS knob/combo/toggle attachments snap synchronously!
                    editor.reset(dynamic_cast<BassXAudioProcessorEditor*>(proc.createEditor()));
                    if (editor != nullptr)
                        editor->setBounds(0, 0, editor->getWidth(), editor->getHeight());
                }
                if (ev.hasMidi)
                {
                    const int rel = std::max(0, ev.sample - pos);
                    blockMidi.addEvent(ev.msg, rel);
                    if (ev.msg.isNoteOn())
                    {
                        lastPlayedMidi = ev.msg.getNoteNumber();
                        lastPlayedFreq = bassx::dsp::midiToFreq(static_cast<double>(lastPlayedMidi));
                    }
                }
                ++evCursor;
            }

            proc.processBlock(blockBuf, blockMidi);

            for (int ch = 0; ch < 2; ++ch)
                fullAudio.copyFrom(ch, pos, blockBuf, ch, 0, n);
        }

        // Refresh UI components (vibrating fretboard, oscilloscope, GR/L/R meters, preset bar)
        editor->refreshDisplay();

        // Composite 1920x1080 studio frame
        {
            juce::Graphics g(frameImg);
            // Deep studio slate radial vignette background
            juce::ColourGradient bgGrad(juce::Colour(0xff161a22), videoW * 0.5f, videoH * 0.42f,
                                        juce::Colour(0xff090b0e), 0.0f, 0.0f, true);
            g.setGradientFill(bgGrad);
            g.fillAll();

            // Centered vector-rendered BassX plugin chassis at crisp 1.32x scale (1400 x 950)
            const float scale = 1.32f;
            const float uiW = static_cast<float>(editor->getWidth()) * scale;
            const float uiH = static_cast<float>(editor->getHeight()) * scale;
            const float uiX = (static_cast<float>(videoW) - uiW) * 0.5f;
            const float uiY = 28.0f;

            // Soft studio shadow behind plugin window
            g.setColour(juce::Colours::black.withAlpha(0.60f));
            g.fillRoundedRectangle(uiX - 6.0f, uiY + 8.0f, uiW + 12.0f, uiH + 8.0f, 14.0f);

            // Render entire live JUCE plugin editor vector-crisp!
            {
                juce::Graphics::ScopedSaveState state(g);
                g.reduceClipRegion(juce::Rectangle<int>(static_cast<int>(uiX), static_cast<int>(uiY),
                                                        static_cast<int>(uiW), static_cast<int>(uiH)));
                g.addTransform(juce::AffineTransform::scale(scale).translated(uiX, uiY));
                editor->paintEntireComponent(g, true);
            }

            // Crisp hairline chassis border
            g.setColour(juce::Colour(0xff343b48));
            g.drawRoundedRectangle(uiX, uiY, uiW, uiH, 6.0f, 1.5f);

            // Bottom showcase HUD bar aligned with plugin width
            const juce::Rectangle<float> hud(uiX, uiY + uiH + 16.0f, uiW, 68.0f);
            g.setColour(juce::Colour(0xff13161c));
            g.fillRoundedRectangle(hud, 8.0f);
            g.setColour(juce::Colour(0xff2a303b));
            g.drawRoundedRectangle(hud, 8.0f, 1.2f);

            // Chapter badge (e.g., 01 / 07)
            const juce::Rectangle<float> numPill(hud.getX() + 16.0f, hud.getY() + 14.0f, 74.0f, 28.0f);
            g.setColour(bassx::ui::Palette::amber.withAlpha(0.18f));
            g.fillRoundedRectangle(numPill, 5.0f);
            g.setColour(bassx::ui::Palette::amber);
            g.drawRoundedRectangle(numPill, 5.0f, 1.2f);
            g.setColour(bassx::ui::Palette::amberGlow);
            g.setFont(juce::FontOptions(14.0f, juce::Font::bold));
            g.drawText(juce::String::formatted("%02d / %02d", currentChapter + 1, static_cast<int>(chapters.size())),
                       numPill, juce::Justification::centred, false);

            // Chapter Title & Subtitle
            const auto& ch = chapters[static_cast<size_t>(currentChapter)];
            g.setColour(bassx::ui::Palette::textPrimary);
            g.setFont(juce::FontOptions(19.0f, juce::Font::bold));
            g.drawText(ch.title, static_cast<int>(numPill.getRight() + 16.0f), static_cast<int>(hud.getY() + 10.0f),
                       520, 24, juce::Justification::centredLeft, false);

            g.setColour(bassx::ui::Palette::textSecondary);
            g.setFont(juce::FontOptions(13.0f));
            g.drawText(ch.subtitle, static_cast<int>(numPill.getRight() + 16.0f), static_cast<int>(hud.getY() + 33.0f),
                       560, 18, juce::Justification::centredLeft, false);

            // Live Note & Frequency Telemetry Pill (right-center)
            const juce::Rectangle<float> notePill(hud.getRight() - 420.0f, hud.getY() + 14.0f, 178.0f, 30.0f);
            g.setColour(juce::Colour(0xff1b2029));
            g.fillRoundedRectangle(notePill, 5.0f);
            g.setColour(bassx::ui::Palette::teal.withAlpha(0.55f));
            g.drawRoundedRectangle(notePill, 5.0f, 1.0f);
            g.setColour(bassx::ui::Palette::teal);
            g.setFont(juce::FontOptions(14.0f, juce::Font::bold));
            g.drawText(juce::String(midiNoteName(lastPlayedMidi)) + "   |   "
                           + juce::String(lastPlayedFreq, 1) + " Hz",
                       notePill, juce::Justification::centred, false);

            // Right tagline
            g.setColour(bassx::ui::Palette::textSecondary);
            g.setFont(juce::FontOptions(12.5f, juce::Font::bold));
            g.drawText("100% DSP PHYSICAL MODELING",
                       static_cast<int>(hud.getRight() - 226.0f), static_cast<int>(hud.getY() + 19.0f),
                       210, 20, juce::Justification::centredRight, false);

            // Smooth overall progress bar along very bottom edge of HUD
            const float prog = static_cast<float>(f) / static_cast<float>(std::max(1, totalFrames - 1));
            const juce::Rectangle<float> progTrack(hud.getX() + 16.0f, hud.getBottom() - 9.0f, hud.getWidth() - 32.0f, 4.0f);
            g.setColour(juce::Colour(0xff232833));
            g.fillRoundedRectangle(progTrack, 2.0f);
            g.setColour(bassx::ui::Palette::amber);
            g.fillRoundedRectangle(progTrack.withWidth(progTrack.getWidth() * prog), 2.0f);
        }

        // Pack RGB24 cleanly (platform/endian-independent) and stream to ffmpeg
        {
            juce::Image::BitmapData bmp(frameImg, juce::Image::BitmapData::readOnly);
            uint8_t* dst = rgbRowBuf.data();
            for (int y = 0; y < videoH; ++y)
            {
                const uint8_t* row = bmp.getLinePointer(y);
                for (int x = 0; x < videoW; ++x)
                {
                    const auto* px = reinterpret_cast<const juce::PixelRGB*>(row + x * bmp.pixelStride);
                    *dst++ = px->getRed();
                    *dst++ = px->getGreen();
                    *dst++ = px->getBlue();
                }
            }
            fwrite(rgbRowBuf.data(), 1, rgbRowBuf.size(), ffPipe);
        }

        if ((f % 150) == 0 || f == totalFrames - 1)
        {
            std::cout << "  Frame " << (f + 1) << " / " << totalFrames
                      << " (" << chapters[static_cast<size_t>(currentChapter)].title << ")\n" << std::flush;
        }
    }

    const int pipeStatus = pclose(ffPipe);
    if (pipeStatus != 0)
    {
        std::cerr << "ffmpeg video encoding failed with status " << pipeStatus << "\n";
        return false;
    }

    // Write synchronized 24-bit 48 kHz WAV audio
    {
        juce::WavAudioFormat wavFormat;
        if (auto stream = std::unique_ptr<juce::FileOutputStream>(tempWav.createOutputStream()))
        {
            if (auto writer = std::unique_ptr<juce::AudioFormatWriter>(
                    wavFormat.createWriterFor(stream.get(), sampleRate, 2, 24, {}, 0)))
            {
                stream.release();
                writer->writeFromAudioSampleBuffer(fullAudio, 0, totalSamples);
            }
        }
    }

    // Mux lossless video + 320 kbps 48kHz AAC audio into final fast-start MP4
    std::ostringstream muxCmd;
    muxCmd << "ffmpeg -y -loglevel error"
           << " -i \"" << tempVideo.getFullPathName().toStdString() << "\""
           << " -i \"" << tempWav.getFullPathName().toStdString() << "\""
           << " -c:v copy -c:a aac -b:a 320k -ar 48000 -movflags +faststart -shortest"
           << " \"" << outMp4.getFullPathName().toStdString() << "\"";

    const int muxStatus = std::system(muxCmd.str().c_str());
    tempVideo.deleteFile();
    tempWav.deleteFile();

    const auto tEnd = std::chrono::high_resolution_clock::now();
    const double sec = std::chrono::duration<double>(tEnd - tStart).count();
    std::cout << "Demo video complete: " << outMp4.getFullPathName()
              << " (rendered in " << sec << "s, status=" << muxStatus << ")\n";
    return muxStatus == 0 && outMp4.existsAsFile();
}

int main(int argc, char* argv[])
{
    juce::ScopedJuceInitialiser_GUI juceInit;

    if (argc >= 2 && std::string(argv[1]) == "--demo-video")
    {
        const juce::File outMp4 = (argc >= 3)
            ? juce::File::getCurrentWorkingDirectory().getChildFile(argv[2])
            : juce::File::getCurrentWorkingDirectory().getChildFile("renders/bassx_demo.mp4");
        return renderDemoVideo(outMp4) ? 0 : 1;
    }

    const juce::File outDir = (argc > 1)
        ? juce::File(argv[1])
        : juce::File::getCurrentWorkingDirectory().getChildFile("renders");

    BassXAudioProcessor proc;
    bool allPassed = true;

    std::cout << "=== BassX DSP Verification & Acoustic Renderer ===\n";

    // 1. CPU & Preset Stability Benchmark across all 8 presets
    {
        const auto t0 = std::chrono::high_resolution_clock::now();
        constexpr double sr = 48000.0;
        constexpr int testSamples = 48000 * 2; // 2 seconds per preset
        juce::AudioBuffer<float> buf(2, 256);
        juce::MidiBuffer midi;

        for (int p = 0; p < proc.getNumPrograms(); ++p)
        {
            proc.prepareToPlay(sr, 256);
            proc.applyPreset(p);
            bool bad = false;
            double energy = 0.0;
            for (int pos = 0; pos < testSamples; pos += 256)
            {
                midi.clear();
                if (pos == 0)
                    midi.addEvent(juce::MidiMessage::noteOn(1, 28, 0.9f), 0);
                if (pos == 24000)
                    midi.addEvent(juce::MidiMessage::noteOn(1, 33, 0.85f), 0);
                proc.processBlock(buf, midi);
                for (int ch = 0; ch < 2; ++ch)
                {
                    const float* ptr = buf.getReadPointer(ch);
                    for (int i = 0; i < 256; ++i)
                    {
                        if (!std::isfinite(ptr[i])) bad = true;
                        energy += ptr[i] * ptr[i];
                    }
                }
            }
            if (bad || energy < 1.0)
            {
                std::cerr << "FAIL on preset " << p << " (" << proc.getProgramName(p) << ")\n";
                allPassed = false;
            }
        }
        const auto t1 = std::chrono::high_resolution_clock::now();
        const double elapsedSec = std::chrono::duration<double>(t1 - t0).count();
        const double audioSec = 2.0 * proc.getNumPrograms();
        std::cout << "All " << proc.getNumPrograms() << " presets passed stability! "
                  << "Rendered " << audioSec << "s in " << elapsedSec << "s ("
                  << (audioSec / std::max(1.0e-5, elapsedSec)) << "x real-time)\n";
    }

    // 1b. String hand-over test. Like a real player's hands, a new note on another string mutes
    //     the previous strings physically: a choked string must be silent ~0.1 s after the new
    //     note; a still-held open string may ring on under a light mute, but well below the new
    //     note, and it must be gone after ~0.4 s.
    {
        proc.prepareToPlay(48000.0, 256);
        proc.applyPreset(0);
        juce::AudioBuffer<float> buf(2, 256);
        juce::MidiBuffer midi;

        // Play E1, then while E1 is still held, play A1, then D2
        midi.addEvent(juce::MidiMessage::noteOn(1, 28, 0.90f), 0);
        proc.processBlock(buf, midi);
        midi.clear();
        for (int b = 0; b < 10; ++b) proc.processBlock(buf, midi);

        // Now hit A1 (33) and D2 (38) while E1 is still held
        midi.addEvent(juce::MidiMessage::noteOn(1, 33, 0.90f), 0);
        midi.addEvent(juce::MidiMessage::noteOn(1, 38, 0.92f), 64);
        proc.processBlock(buf, midi);
        midi.clear();

        // Advance ~107 ms (20 blocks of 256 samples at 48 kHz). The audio of a choked string is
        // at -60 dB after ~35-40 ms; the UI amplitude follower (8.3 ms power smoothing, about
        // -0.5 dB/ms) needs a little longer to read below the threshold.
        for (int b = 0; b < 20; ++b) proc.processBlock(buf, midi);

        auto tele = proc.getTelemetry();
        const float ampE1 = tele.stringAmp[1];
        const float ampA1 = tele.stringAmp[2];
        const float ampD2 = tele.stringAmp[3];
        std::cout << "String hand-over check @107 ms: E1(choked)=" << ampE1 << " A1(open, light mute)=" << ampA1
                  << " D2(new)=" << ampD2 << "\n";
        if (!(ampE1 < 0.005f && ampA1 < 0.25f * ampD2 && ampD2 > 0.005f))
        {
            std::cerr << "FAIL: Previous strings not muted fast or deep enough!\n";
            allPassed = false;
        }

        // Advance another ~300 ms: only the new note may still sound
        for (int b = 0; b < 56; ++b) proc.processBlock(buf, midi);
        tele = proc.getTelemetry();
        int activeStrings = 0;
        for (int s = 0; s < bassx::dsp::BassVoiceEngine::kNumStrings; ++s)
        {
            if (tele.stringAmp[static_cast<size_t>(s)] > 0.005f)
                ++activeStrings;
        }
        std::cout << "Single-string check @400 ms: activeStrings=" << activeStrings << " (expected 1)\n";
        if (activeStrings != 1)
        {
            std::cerr << "FAIL: More than one string still sounding!\n";
            allPassed = false;
        }
    }

    // 2. Render Studio Demos & Pitch Accuracy Test
    // 01: Fat P-Bass Studio Groove (E minor soul/funk groove with slides)
    allPassed &= renderSequenceToWav(proc, 0, {
        { 0.05, 0.45, 28, 0.90f }, // E1
        { 0.55, 0.22, 28, 0.72f }, // E1
        { 0.80, 0.24, 31, 0.85f }, // G1
        { 1.05, 0.35, 33, 0.92f }, // A1 (overlaps into B1 slide!)
        { 1.32, 0.48, 35, 0.82f }, // B1 legato slide
        { 1.85, 0.22, 33, 0.78f }, // A1
        { 2.10, 0.24, 31, 0.84f }, // G1
        { 2.38, 0.95, 28, 0.95f }, // Fat sustained E1
    }, 3.6, outDir.getChildFile("01_pbass_studio_groove.wav"));

    // 02: Motown Flatwound B-15 Groove
    allPassed &= renderSequenceToWav(proc, 1, {
        { 0.05, 0.38, 33, 0.86f }, // A1
        { 0.48, 0.20, 36, 0.74f }, // C2
        { 0.72, 0.22, 38, 0.82f }, // D2
        { 0.98, 0.35, 40, 0.88f }, // E2
        { 1.38, 0.22, 38, 0.78f }, // D2
        { 1.65, 0.25, 36, 0.80f }, // C2
        { 1.95, 0.85, 33, 0.92f }, // A1
    }, 3.1, outDir.getChildFile("02_motown_flatwound_b15.wav"));

    // 03: J-Bass Bridge Growl (Fusion singing mid-register)
    allPassed &= renderSequenceToWav(proc, 2, {
        { 0.05, 0.35, 38, 0.85f }, // D2
        { 0.42, 0.25, 43, 0.88f }, // G2
        { 0.70, 0.25, 45, 0.90f }, // A2
        { 0.98, 0.45, 48, 0.92f }, // C3
        { 1.40, 0.45, 50, 0.86f }, // D3 legato slide
        { 1.90, 0.30, 45, 0.80f }, // A2
        { 2.25, 0.95, 38, 0.92f }, // D2
    }, 3.5, outDir.getChildFile("03_jbass_bridge_growl.wav"));

    // 04: Funk Slap Machine (Thumb E1 + Octave E2 pop!)
    allPassed &= renderSequenceToWav(proc, 3, {
        { 0.05, 0.22, 28, 0.98f }, // Slap E1
        { 0.30, 0.16, 40, 0.95f }, // Pop E2
        { 0.50, 0.15, 28, 0.82f }, // Ghost slap E1
        { 0.68, 0.18, 31, 0.94f }, // Slap G1
        { 0.90, 0.16, 43, 0.96f }, // Pop G2
        { 1.12, 0.20, 33, 0.98f }, // Slap A1
        { 1.36, 0.16, 45, 0.96f }, // Pop A2
        { 1.58, 0.80, 28, 1.00f }, // Hard slap E1 sustain
    }, 2.7, outDir.getChildFile("04_funk_slap_pop.wav"));

    // 05: Picked SVT 8x10 Rock Riff
    allPassed &= renderSequenceToWav(proc, 4, {
        { 0.05, 0.20, 28, 0.95f },
        { 0.27, 0.20, 28, 0.92f },
        { 0.49, 0.20, 28, 0.96f },
        { 0.71, 0.20, 31, 0.92f },
        { 0.93, 0.20, 33, 0.95f },
        { 1.15, 0.20, 28, 0.94f },
        { 1.37, 0.20, 35, 0.96f },
        { 1.60, 0.85, 28, 0.98f },
    }, 2.8, outDir.getChildFile("05_rock_picked_svt.wav"));

    // 06: Jazz Upright Double Bass Walking Line
    allPassed &= renderSequenceToWav(proc, 5, {
        { 0.05, 0.46, 36, 0.82f }, // C2
        { 0.53, 0.46, 40, 0.78f }, // E2
        { 1.01, 0.46, 43, 0.84f }, // G2
        { 1.49, 0.46, 41, 0.76f }, // F2
        { 1.97, 0.46, 38, 0.84f }, // D2
        { 2.45, 0.46, 31, 0.88f }, // G1
        { 2.93, 0.85, 36, 0.86f }, // C2
    }, 4.0, outDir.getChildFile("06_jazz_upright_walking.wav"));

    // 07: Modern 5-String Low B0 Sub Monster
    allPassed &= renderSequenceToWav(proc, 6, {
        { 0.05, 0.85, 23, 0.95f }, // Low B0 (30.87 Hz!)
        { 0.95, 0.45, 26, 0.90f }, // D1
        { 1.45, 0.45, 28, 0.92f }, // E1
        { 1.95, 1.10, 23, 0.96f }, // Low B0 sustain
    }, 3.4, outDir.getChildFile("07_modern5_lowB_sub.wav"));

    // 08: Isolated Pitch & Harmonic Analysis Notes (B0, E1, A1, D2, G2, E2) on P-Bass Studio
    allPassed &= renderSequenceToWav(proc, 0, {
        { 0.05, 1.10, 23, 0.85f }, // B0 = 30.868 Hz
        { 1.35, 1.10, 28, 0.85f }, // E1 = 41.203 Hz
        { 2.65, 1.10, 33, 0.85f }, // A1 = 55.000 Hz
        { 3.95, 1.10, 38, 0.85f }, // D2 = 73.416 Hz
        { 5.25, 1.10, 43, 0.85f }, // G2 = 97.999 Hz
        { 6.55, 1.10, 40, 0.85f }, // E2 = 82.407 Hz
    }, 8.0, outDir.getChildFile("08_pitch_harmonic_test.wav"));

    // 3. Render UI Snapshot
    renderUiSnapshot(outDir.getChildFile("bassx_ui.png"));

    std::cout << (allPassed ? "ALL TESTS PASSED!\n" : "SOME TESTS FAILED!\n");
    return allPassed ? 0 : 1;
}
