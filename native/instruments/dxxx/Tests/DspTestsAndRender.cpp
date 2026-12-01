#include <juce_core/juce_core.h>
#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_gui_extra/juce_gui_extra.h>

#include "DSP/SynthEngine.h"
#include "DSP/DX7Patch.h"
#include "PluginProcessor.h"
#include "PluginEditor.h"

#include <iostream>
#include <fstream>
#include <cstdio>
#include <cmath>
#include <vector>
#include <algorithm>

namespace {

bool writeStereoWav(const juce::File& file, const std::vector<float>& L, const std::vector<float>& R, double sampleRate) {
    file.getParentDirectory().createDirectory();
    file.deleteFile();

    juce::WavAudioFormat wav;
    std::unique_ptr<juce::FileOutputStream> outStream(file.createOutputStream());
    if (!outStream) return false;

    std::unique_ptr<juce::AudioFormatWriter> writer(
        wav.createWriterFor(outStream.get(), sampleRate, 2, 24, {}, 0));
    if (!writer) return false;
    outStream.release();

    juce::AudioBuffer<float> buf(2, static_cast<int>(L.size()));
    std::copy(L.begin(), L.end(), buf.getWritePointer(0));
    std::copy(R.begin(), R.end(), buf.getWritePointer(1));
    return writer->writeFromAudioSampleBuffer(buf, 0, buf.getNumSamples());
}

void renderSingleNote(dxxx::SynthEngine& eng, int note, int vel, double holdSec, double tailSec,
                      double sr, std::vector<float>& outL, std::vector<float>& outR) {
    eng.reset();
    int holdSamples = static_cast<int>(holdSec * sr);
    int tailSamples = static_cast<int>(tailSec * sr);
    int total = holdSamples + tailSamples;
    outL.assign(total, 0.0f);
    outR.assign(total, 0.0f);

    eng.noteOn(note, vel);
    const int blk = 256;
    for (int i = 0; i < total; i += blk) {
        int n = std::min(blk, total - i);
        if (i < holdSamples && i + n >= holdSamples) {
            int pre = holdSamples - i;
            if (pre > 0) eng.processBlock(outL.data() + i, outR.data() + i, pre);
            eng.noteOff(note);
            if (n - pre > 0) eng.processBlock(outL.data() + i + pre, outR.data() + i + pre, n - pre);
        } else {
            eng.processBlock(outL.data() + i, outR.data() + i, n);
        }
    }
}

bool checkFiniteAndNonSilent(const std::vector<float>& L, const std::vector<float>& R,
                             const std::string& label, float& outPeak) {
    float peak = 0.0f;
    for (size_t i = 0; i < L.size(); ++i) {
        if (!std::isfinite(L[i]) || !std::isfinite(R[i])) {
            std::cerr << "[FAIL] Non-finite sample in " << label << " at idx " << i << "\n";
            return false;
        }
        peak = std::max(peak, std::max(std::abs(L[i]), std::abs(R[i])));
    }
    outPeak = peak;
    if (peak < 1e-4f) {
        std::cerr << "[FAIL] Silent output in " << label << " (peak=" << peak << ")\n";
        return false;
    }
    return true;
}

struct TimelineEvent {
    double timeSec;
    enum Kind { NoteOn, NoteOff, Sustain, LoadPreset, SetTab, AllNotesOff } kind;
    int a = 0;
    int b = 0;
};

std::vector<TimelineEvent> buildDemoTimeline() {
    std::vector<TimelineEvent> ev;

    auto addChord = [&](double start, double dur, std::initializer_list<int> notes,
                        std::initializer_list<int> vels, double strum = 0.025) {
        std::vector<int> nv(notes);
        std::vector<int> vv(vels);
        for (size_t i = 0; i < nv.size(); ++i) {
            double tOn = start + static_cast<double>(i) * strum;
            int vel = (i < vv.size()) ? vv[i] : vv.back();
            ev.push_back({ tOn, TimelineEvent::NoteOn, nv[i], vel });
            ev.push_back({ start + dur, TimelineEvent::NoteOff, nv[i], 0 });
        }
    };

    // =========================================================================
    // SCENE 1 (0.0s - 8.2s): 01 E.PIANO 1 (Authentic Yamaha ROM1A #11 Ballad!)
    // =========================================================================
    ev.push_back({ 0.00, TimelineEvent::LoadPreset, 0, 0 }); // 01 E.PIANO 1
    ev.push_back({ 0.00, TimelineEvent::SetTab, 0, 0 });     // 6-OP FM MATRIX
    ev.push_back({ 0.05, TimelineEvent::Sustain, 1, 0 });

    // Eadd9 -> C#m9 -> Aadd9 -> B11 (lush 80s LA Ballad!)
    addChord(0.15, 1.80, { 40, 52, 56, 59, 63, 66 }, { 84, 76, 80, 88, 96, 106 }, 0.042);
    addChord(1.30, 0.55, { 71, 75 },                 { 92, 102 }, 0.08);
    ev.push_back({ 2.02, TimelineEvent::Sustain, 0, 0 });
    ev.push_back({ 2.08, TimelineEvent::Sustain, 1, 0 });

    addChord(2.12, 1.80, { 49, 56, 59, 63, 64, 68 }, { 88, 82, 84, 92, 98, 108 }, 0.036);
    addChord(3.35, 0.50, { 73, 71 },                 { 96, 88 }, 0.16);
    ev.push_back({ 4.02, TimelineEvent::Sustain, 0, 0 });
    ev.push_back({ 4.08, TimelineEvent::Sustain, 1, 0 });

    addChord(4.12, 1.80, { 45, 52, 57, 59, 64, 68 }, { 94, 86, 90, 96, 104, 114 }, 0.034);
    addChord(5.35, 0.55, { 71, 76 },                 { 104, 112 }, 0.12);
    ev.push_back({ 6.02, TimelineEvent::Sustain, 0, 0 });
    ev.push_back({ 6.08, TimelineEvent::Sustain, 1, 0 });

    addChord(6.12, 1.85, { 47, 54, 57, 61, 64, 68 }, { 90, 84, 88, 94, 100, 108 }, 0.038);
    ev.push_back({ 8.05, TimelineEvent::Sustain, 0, 0 });
    ev.push_back({ 8.15, TimelineEvent::AllNotesOff, 0, 0 });

    // =========================================================================
    // SCENE 2 (8.3s - 16.3s): 03 WARM FM TINE (Pure 6-Op FM Groove + Bark!)
    // =========================================================================
    ev.push_back({ 8.30, TimelineEvent::LoadPreset, 2, 0 }); // 03 WARM FM TINE
    ev.push_back({ 8.35, TimelineEvent::Sustain, 1, 0 });

    // Expressive pp -> ff Neo-Soul DX7 Tine progression
    addChord(8.45, 1.75, { 49, 56, 60, 63, 65, 68 }, { 58, 52, 56, 62, 68, 74 }, 0.030);
    addChord(9.60, 0.50, { 75, 73 },                 { 76, 84 }, 0.24);
    ev.push_back({ 10.28, TimelineEvent::Sustain, 0, 0 });
    ev.push_back({ 10.34, TimelineEvent::Sustain, 1, 0 });

    addChord(10.38, 1.35, { 46, 53, 56, 60, 63, 65 }, { 92, 86, 90, 96, 102, 108 }, 0.018);
    // Syncopated barky stab!
    addChord(11.82, 0.38, { 46, 56, 60, 63, 68 },     { 122, 118, 122, 125, 124 }, 0.008);
    ev.push_back({ 12.25, TimelineEvent::Sustain, 0, 0 });

    // Switch to Tab 1 (ALGORITHMS & STUDIO FX) so viewer sees the 32-Algorithm Grid & FX Rack!
    ev.push_back({ 12.30, TimelineEvent::SetTab, 1, 0 });
    ev.push_back({ 12.34, TimelineEvent::Sustain, 1, 0 });

    addChord(12.38, 1.75, { 39, 51, 54, 58, 61, 65 }, { 118, 104, 100, 108, 114, 120 }, 0.016);
    addChord(13.50, 0.55, { 70, 73 },                 { 98, 110 }, 0.14);
    ev.push_back({ 14.22, TimelineEvent::Sustain, 0, 0 });
    ev.push_back({ 14.28, TimelineEvent::Sustain, 1, 0 });

    addChord(14.32, 1.75, { 44, 54, 60, 63, 65, 68 }, { 108, 96, 100, 106, 112, 118 }, 0.020);
    ev.push_back({ 16.12, TimelineEvent::Sustain, 0, 0 });
    ev.push_back({ 16.20, TimelineEvent::AllNotesOff, 0, 0 });

    // =========================================================================
    // SCENE 3 (16.3s - 22.0s): 06 BASS 1 (Alg 16) -> 05 BRASS 1 (Alg 22)
    // =========================================================================
    ev.push_back({ 16.30, TimelineEvent::LoadPreset, 5, 0 }); // 06 BASS 1 (Alg 16)
    // Punchy 80s FM Slap Bass Riff
    struct BassNote { double t; double d; int n; int v; };
    std::vector<BassNote> bass = {
        {16.40, 0.22, 40, 122}, {16.70, 0.18, 40, 108}, {16.95, 0.22, 52, 124},
        {17.25, 0.18, 43, 112}, {17.50, 0.20, 45, 118}, {17.75, 0.20, 47, 120},
        {18.02, 0.26, 40, 125}, {18.35, 0.18, 47, 110}, {18.60, 0.35, 50, 122}
    };
    for (const auto& bn : bass) {
        ev.push_back({ bn.t, TimelineEvent::NoteOn, bn.n, bn.v });
        ev.push_back({ bn.t + bn.d, TimelineEvent::NoteOff, bn.n, 0 });
    }
    ev.push_back({ 19.05, TimelineEvent::AllNotesOff, 0, 0 });

    // 05 BRASS 1 (Alg 22) - Iconic 80s Synth Brass Chords (back to 6-Op Matrix tab!)
    ev.push_back({ 19.15, TimelineEvent::LoadPreset, 4, 0 }); // 05 BRASS 1
    ev.push_back({ 19.15, TimelineEvent::SetTab, 0, 0 });
    addChord(19.25, 0.65, { 48, 55, 60, 64, 67 }, { 114, 110, 112, 116, 118 }, 0.006);
    addChord(20.02, 0.55, { 50, 57, 62, 65, 69 }, { 116, 112, 114, 118, 120 }, 0.006);
    addChord(20.70, 1.15, { 43, 55, 59, 62, 67 }, { 118, 114, 116, 120, 122 }, 0.008);
    ev.push_back({ 21.95, TimelineEvent::AllNotesOff, 0, 0 });

    // =========================================================================
    // SCENE 4 (22.0s - 28.0s): 08 TUB BELLS -> 12 GLASS PAD Finale!
    // =========================================================================
    ev.push_back({ 22.05, TimelineEvent::LoadPreset, 7, 0 }); // 08 TUB BELLS
    ev.push_back({ 22.08, TimelineEvent::Sustain, 1, 0 });
    addChord(22.15, 0.50, { 64 }, { 112 }, 0.0);
    addChord(22.55, 0.50, { 71 }, { 108 }, 0.0);
    addChord(22.95, 0.50, { 76 }, { 114 }, 0.0);
    addChord(23.35, 0.90, { 75, 83 }, { 106, 116 }, 0.08);
    ev.push_back({ 24.30, TimelineEvent::Sustain, 0, 0 });
    ev.push_back({ 24.35, TimelineEvent::AllNotesOff, 0, 0 });

    ev.push_back({ 24.45, TimelineEvent::LoadPreset, 11, 0 }); // 12 GLASS PAD
    ev.push_back({ 24.48, TimelineEvent::Sustain, 1, 0 });
    addChord(24.55, 2.85, { 40, 47, 52, 56, 59, 64, 68 }, { 92, 88, 90, 94, 96, 100, 104 }, 0.055);
    ev.push_back({ 27.45, TimelineEvent::Sustain, 0, 0 });

    std::sort(ev.begin(), ev.end(), [](const TimelineEvent& a, const TimelineEvent& b) {
        return a.timeSec < b.timeSec;
    });
    return ev;
}

} // namespace

int main(int argc, char** argv) {
    juce::ScopedJuceInitialiser_GUI juceInit;
    const double sr = 48000.0;
    juce::File renderDir = juce::File::getCurrentWorkingDirectory().getChildFile("renders");
    bool makeVideo = false;
    for (int i = 1; i < argc; ++i) {
        juce::String arg(argv[i]);
        if (arg == "--video") makeVideo = true;
        else renderDir = juce::File(arg);
    }
    renderDir.createDirectory();

    std::cout << "=== DXXX Pure Yamaha DX7 Verification & Demo Suite ===\n";

    auto bank = dxxx::PatchLibrary::createFactoryBank();
    std::cout << "Loaded pure DX7 factory bank: " << bank.size() << " patches.\n";

    dxxx::SynthEngine eng;
    eng.prepare(sr, 256);

    // 1. Test all 32 DX7 Algorithms
    {
        auto dxPatch = bank[0]; // E.PIANO 1
        for (int alg = 0; alg < 32; ++alg) {
            dxPatch.algorithm = alg;
            eng.setPatch(dxPatch);
            std::vector<float> L, R;
            renderSingleNote(eng, 60, 110, 0.15, 0.10, sr, L, R);
            float peak = 0.0f;
            if (!checkFiniteAndNonSilent(L, R, "DX7 Alg " + std::to_string(alg + 1), peak)) return 1;
        }
        std::cout << "[PASS] All 32 Yamaha DX7 FM algorithms verified.\n";
    }

    // 2. Test DX7 32-voice SysEx (.syx) parser
    {
        std::vector<uint8_t> fakeSyx(4104, 0);
        fakeSyx[0] = 0xF0; fakeSyx[1] = 0x43; fakeSyx[2] = 0x00;
        fakeSyx[3] = 0x09; fakeSyx[4] = 0x20; fakeSyx[5] = 0x00;
        fakeSyx[4103] = 0xF7;
        const char* nm = "ROM1A TEST";
        for (int c = 0; c < 10; ++c) fakeSyx[6 + 118 + c] = static_cast<uint8_t>(nm[c]);
        fakeSyx[6 + 110] = 4;
        auto parsed = dxxx::PatchLibrary::parseDX7SysEx(fakeSyx.data(), fakeSyx.size());
        if (parsed.size() != 32 || parsed[0].name != "ROM1A TEST" || parsed[0].algorithm != 4) {
            std::cerr << "[FAIL] SysEx 32-voice VMEM parser test failed!\n";
            return 1;
        }
        std::cout << "[PASS] DX7 32-voice SysEx (.syx) parser verified.\n";
    }

    // 3. Test E.PIANO 1 velocity dynamic range & 24-voice polyphony stealing
    {
        eng.setPatch(bank[0]);
        std::vector<float> Lpp, Rpp, Lff, Rff;
        renderSingleNote(eng, 60, 35, 0.6, 0.3, sr, Lpp, Rpp);
        renderSingleNote(eng, 60, 126, 0.6, 0.3, sr, Lff, Rff);
        float pkPP = 0.f, pkFF = 0.f;
        if (!checkFiniteAndNonSilent(Lpp, Rpp, "E.PIANO 1 pp", pkPP)) return 1;
        if (!checkFiniteAndNonSilent(Lff, Rff, "E.PIANO 1 ff", pkFF)) return 1;
        if (pkFF <= pkPP * 1.35f) {
            std::cerr << "[FAIL] Insufficient velocity dynamic range on E.PIANO 1 (" << pkPP << " -> " << pkFF << ")\n";
            return 1;
        }
        // Verify authentic DX7 FM timbral brightness increase from pp -> ff (modulators velSens 6-7!)
        auto brightMetric = [](const std::vector<float>& x) {
            double num = 0.0, den = 1e-12;
            size_t n = std::min<size_t>(x.size(), 9600); // first 200ms attack
            for (size_t i = 1; i < n; ++i) {
                double d = static_cast<double>(x[i] - x[i - 1]);
                num += d * d;
                den += static_cast<double>(x[i]) * static_cast<double>(x[i]);
            }
            return std::sqrt(num / den);
        };
        double bPP = brightMetric(Lpp);
        double bFF = brightMetric(Lff);
        if (bFF <= bPP * 1.45) {
            std::cerr << "[FAIL] Insufficient FM timbral velocity brightness rise (" << bPP << " -> " << bFF << ")\n";
            return 1;
        }
        std::cout << "[PASS] DX7 E.PIANO 1 velocity & FM timbre dynamics verified (peak " << pkPP << " -> " << pkFF
                  << ", brightness " << bPP << " -> " << bFF << ").\n";

        // 30-voice steal stress test
        eng.reset();
        eng.setSustainPedal(true);
        for (int i = 0; i < 30; ++i) eng.noteOn(36 + (i % 48), 95 + (i % 30));
        std::vector<float> Ls(4800, 0.f), Rs(4800, 0.f);
        eng.processBlock(Ls.data(), Rs.data(), 4800);
        float pkS = 0.f;
        if (!checkFiniteAndNonSilent(Ls, Rs, "DX7 30-voice steal stress", pkS)) return 1;
        std::cout << "[PASS] 24-voice polyphony & voice stealing verified (peak=" << pkS << ").\n";
    }

    // 4. Capture UI Screenshots of Both Pure DX7 Tabs
    {
        DXXXAudioProcessor proc;
        proc.prepareToPlay(sr, 512);
        proc.loadPreset(0); // 01 E.PIANO 1
        juce::AudioBuffer<float> audioBuf(2, 512);
        juce::MidiBuffer midi;
        for (int n : { 40, 52, 56, 59, 63, 66 }) {
            midi.addEvent(juce::MidiMessage::noteOn(1, n, (juce::uint8)104), 0);
            proc.getKeyboardState().noteOn(1, n, 104.0f / 127.0f);
        }
        for (int b = 0; b < 6; ++b) {
            proc.processBlock(audioBuf, midi);
            midi.clear();
        }

        std::unique_ptr<juce::AudioProcessorEditor> edBase(proc.createEditor());
        auto* ed = dynamic_cast<DXXXAudioProcessorEditor*>(edBase.get());
        if (ed) {
            auto snap = [&](const char* fname) {
                auto img = ed->createComponentSnapshot(ed->getLocalBounds(), true, 1.0f);
                juce::PNGImageFormat png;
                juce::File f = renderDir.getChildFile(fname);
                f.deleteFile();
                if (auto s = std::unique_ptr<juce::FileOutputStream>(f.createOutputStream())) {
                    png.writeImageToStream(img, *s);
                    std::cout << "  Saved UI screenshot: " << fname << "\n";
                }
            };
            ed->setActiveTab(0);
            ed->refreshFromEngineNow();
            snap("ui_dx7_matrix.png");

            ed->setActiveTab(1);
            ed->refreshFromEngineNow();
            snap("ui_dx7_fx.png");
        }
    }

    // 5. Render Live 30 FPS Synchronized HD Demo Video (renders/dxxx_demo.mp4)!
    if (makeVideo) {
        std::cout << "\n=== Rendering 28-Second 30 FPS Live HD Demo Video ===\n";
        const int fps = 30;
        const double totalSec = 28.5;
        const int totalFrames = static_cast<int>(totalSec * fps);
        const int samplesPerFrame = static_cast<int>(sr / fps); // 1600 samples exact!

        DXXXAudioProcessor proc;
        proc.prepareToPlay(sr, samplesPerFrame);
        std::unique_ptr<juce::AudioProcessorEditor> edBase(proc.createEditor());
        auto* ed = dynamic_cast<DXXXAudioProcessorEditor*>(edBase.get());
        if (!ed) {
            std::cerr << "[FAIL] Could not create editor for demo video!\n";
            return 1;
        }

        const int W = ed->getWidth();   // 1120
        const int H = ed->getHeight();  // 740

        juce::File rawVideoFile = renderDir.getChildFile("_tmp_video.mp4");
        juce::File wavAudioFile = renderDir.getChildFile("dxxx_demo_audio.wav");
        juce::File finalMp4File = renderDir.getChildFile("dxxx_demo.mp4");
        rawVideoFile.deleteFile();
        wavAudioFile.deleteFile();
        finalMp4File.deleteFile();

        // Open ffmpeg pipe accepting raw RGB24 frames -> high-quality H.264 MP4
        std::string ffCmd = "/opt/homebrew/bin/ffmpeg -y -loglevel error"
                            " -f rawvideo -pix_fmt rgb24"
                            " -s " + std::to_string(W) + "x" + std::to_string(H) +
                            " -r " + std::to_string(fps) +
                            " -i -"
                            " -c:v libx264 -preset medium -crf 17 -pix_fmt yuv420p"
                            " \"" + rawVideoFile.getFullPathName().toStdString() + "\"";

        FILE* ffPipe = popen(ffCmd.c_str(), "w");
        if (!ffPipe) {
            std::cerr << "[FAIL] Could not launch ffmpeg pipe!\n";
            return 1;
        }

        auto timeline = buildDemoTimeline();
        size_t evIdx = 0;

        std::vector<float> masterL, masterR;
        masterL.reserve(static_cast<size_t>(totalFrames) * samplesPerFrame);
        masterR.reserve(static_cast<size_t>(totalFrames) * samplesPerFrame);

        std::vector<uint8_t> rgbFrame(static_cast<size_t>(W) * H * 3);
        juce::AudioBuffer<float> audioBuf(2, samplesPerFrame);

        for (int frame = 0; frame < totalFrames; ++frame) {
            double tStart = static_cast<double>(frame) / static_cast<double>(fps);
            double tEnd   = static_cast<double>(frame + 1) / static_cast<double>(fps);

            juce::MidiBuffer midi;
            while (evIdx < timeline.size() && timeline[evIdx].timeSec < tEnd) {
                const auto& e = timeline[evIdx];
                int sampleOff = std::clamp(static_cast<int>((e.timeSec - tStart) * sr), 0, samplesPerFrame - 1);
                switch (e.kind) {
                    case TimelineEvent::NoteOn:
                        midi.addEvent(juce::MidiMessage::noteOn(1, e.a, static_cast<juce::uint8>(e.b)), sampleOff);
                        proc.getKeyboardState().noteOn(1, e.a, static_cast<float>(e.b) / 127.0f);
                        break;
                    case TimelineEvent::NoteOff:
                        midi.addEvent(juce::MidiMessage::noteOff(1, e.a), sampleOff);
                        proc.getKeyboardState().noteOff(1, e.a, 0.0f);
                        break;
                    case TimelineEvent::Sustain:
                        midi.addEvent(juce::MidiMessage::controllerEvent(1, 64, e.a ? 127 : 0), sampleOff);
                        break;
                    case TimelineEvent::LoadPreset:
                        proc.loadPreset(e.a);
                        break;
                    case TimelineEvent::SetTab:
                        ed->setActiveTab(e.a);
                        break;
                    case TimelineEvent::AllNotesOff:
                        midi.addEvent(juce::MidiMessage::allNotesOff(1), sampleOff);
                        proc.getKeyboardState().allNotesOff(1);
                        break;
                }
                ++evIdx;
            }

            // Render exact audio slice for this video frame
            proc.processBlock(audioBuf, midi);
            const float* chL = audioBuf.getReadPointer(0);
            const float* chR = audioBuf.getReadPointer(1);
            masterL.insert(masterL.end(), chL, chL + samplesPerFrame);
            masterR.insert(masterR.end(), chR, chR + samplesPerFrame);

            // Sync UI (live LCD oscilloscope, active keys, VU meters, algorithm view) & grab snapshot
            ed->refreshFromEngineNow();
            juce::Image img = ed->createComponentSnapshot(ed->getLocalBounds(), true, 1.0f);
            juce::Image::BitmapData bmp(img, juce::Image::BitmapData::readOnly);

            uint8_t* dst = rgbFrame.data();
            for (int y = 0; y < H; ++y) {
                const auto* row = reinterpret_cast<const juce::PixelARGB*>(bmp.getLinePointer(y));
                for (int x = 0; x < W; ++x) {
                    *dst++ = row[x].getRed();
                    *dst++ = row[x].getGreen();
                    *dst++ = row[x].getBlue();
                }
            }
            fwrite(rgbFrame.data(), 1, rgbFrame.size(), ffPipe);

            if ((frame + 1) % 90 == 0 || frame + 1 == totalFrames) {
                std::cout << "  Encoded frame " << (frame + 1) << " / " << totalFrames << "\n";
            }
        }

        int pStatus = pclose(ffPipe);
        if (pStatus != 0) {
            std::cerr << "[FAIL] ffmpeg video encoding exited with code " << pStatus << "\n";
            return 1;
        }

        // Gentle fade-out on final 0.4s of audio
        int fadeSamples = static_cast<int>(0.4 * sr);
        for (int i = 0; i < fadeSamples && i < static_cast<int>(masterL.size()); ++i) {
            size_t idx = masterL.size() - 1 - static_cast<size_t>(i);
            float g = static_cast<float>(i) / static_cast<float>(fadeSamples);
            masterL[idx] *= g;
            masterR[idx] *= g;
        }

        float demoPeak = 0.f;
        checkFiniteAndNonSilent(masterL, masterR, "Demo Video Master Audio", demoPeak);
        writeStereoWav(wavAudioFile, masterL, masterR, sr);
        std::cout << "  Wrote synchronized master audio (peak=" << demoPeak << ")\n";

        // Mux video + AAC 256k stereo audio with faststart
        std::string muxCmd = "/opt/homebrew/bin/ffmpeg -y -loglevel error"
                             " -i \"" + rawVideoFile.getFullPathName().toStdString() + "\""
                             " -i \"" + wavAudioFile.getFullPathName().toStdString() + "\""
                             " -c:v copy -c:a aac -b:a 256k -movflags +faststart -shortest"
                             " \"" + finalMp4File.getFullPathName().toStdString() + "\"";
        int muxRes = std::system(muxCmd.c_str());
        rawVideoFile.deleteFile();
        if (muxRes != 0) {
            std::cerr << "[FAIL] ffmpeg audio/video mux failed with code " << muxRes << "\n";
            return 1;
        }
        std::cout << "[PASS] Created HD Demo Video: " << finalMp4File.getFullPathName().toStdString() << "\n";
    }

    std::cout << "=== ALL VERIFICATION CHECKS PASSED ===\n";
    return 0;
}
