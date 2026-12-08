#include "JuceInstrument.h"
#include "nt/FrozenConvolution.h"
#include "model/TimelineJson.h"
#if defined(__APPLE__)
// Darwin allocates dynamic TLS storage. Initialize it before installing hooks.
#define NT_TEST_MANUAL_ALLOCATION_HOOKS
#include <pthread.h>
#endif
#include "audio/TestAllocationCounter.h"
#include <QJsonDocument>
#include <QJsonArray>
#include <chrono>
#include <cmath>
#include <iostream>
#include <stdexcept>
#include <vector>
#include <thread>

namespace {
void require(bool value, const char* message) {
    if (!value) { throw std::runtime_error(message); }
}
void compareState(const QJsonObject& a, const QJsonObject& b) {
    const auto decode = [](const QJsonObject& object) {
        const auto bytes = QByteArray::fromBase64(object.value("state").toString().toLatin1());
        return juce::AudioProcessor::getXmlFromBinary(bytes.constData(), static_cast<int>(bytes.size()));
    };
    const auto x = decode(a), y = decode(b);
    require(x && y && x->getNumChildElements() == y->getNumChildElements(), "state structure changed");
    for (const auto* child : x->getChildIterator()) {
        if (!child->hasAttribute("id")) {
            require(child->isEquivalentTo(y->getChildByName(child->getTagName()), true), "non-parameter state changed");
            continue;
        }
        const auto* match = y->getChildByAttribute("id", child->getStringAttribute("id"));
        require(match != nullptr, "state parameter lost");
        const double value = child->getDoubleAttribute("value");
        require(std::abs(value - match->getDoubleAttribute("value")) <= 1e-5 * std::max(1.0, std::abs(value)), "state parameter changed");
    }
}
void checkConvolution() {
    constexpr int length = 1031, samples = 2071;
    juce::AudioBuffer<float> impulse(2, length);
    for (int c = 0; c < 2; ++c) {
        for (int i = 0; i < length; ++i) { impulse.setSample(c, i, static_cast<float>(std::sin(i * 0.17 + c)) * 0.01f); }
    }
    juce::MemoryBlock encoded;
    std::unique_ptr<juce::OutputStream> stream = std::make_unique<juce::MemoryOutputStream>(encoded, false);
    juce::WavAudioFormat format;
    auto writer = format.createWriterFor(stream, juce::AudioFormatWriterOptions().withSampleRate(48000).withNumChannels(2).withBitsPerSample(32).withSampleFormat(juce::AudioFormatWriterOptions::SampleFormat::floatingPoint));
    require(writer && writer->writeFromAudioSampleBuffer(impulse, 0, length), "impulse fixture failed");
    writer.reset();
    nt::FrozenConvolution convolution;
    convolution.loadImpulseResponse(encoded.getData(), encoded.getSize(), nt::FrozenConvolution::Stereo::yes, nt::FrozenConvolution::Trim::no, 0, nt::FrozenConvolution::Normalise::no);
    convolution.prepare({48000, 128, 2});
    juce::AudioBuffer<float> output(2, samples);
    output.clear();
    output.setSample(0, 0, 1); output.setSample(1, 0, 1);
    output.setSample(0, 519, 0.5f); output.setSample(1, 519, -0.25f);
    const std::array<int, 4> sizes{1, 17, 128, 33};
    nt::testing::allocations = 0;
    nt::testing::countAllocations = true;
    for (int offset = 0, fragment = 0; offset < samples; ++fragment) {
        const int count = std::min(sizes[static_cast<std::size_t>(fragment) % sizes.size()], samples - offset);
        auto block = juce::dsp::AudioBlock<float>(output).getSubBlock(static_cast<std::size_t>(offset), static_cast<std::size_t>(count));
        juce::dsp::ProcessContextReplacing<float> context(block);
        convolution.process(context);
        offset += count;
    }
    nt::testing::countAllocations = false;
    require(nt::testing::allocations == 0, "convolution allocated");
    for (int c = 0; c < 2; ++c) {
        for (int i = 0; i < samples; ++i) {
            const float expected = (i < length ? impulse.getSample(c, i) : 0) +
                (i >= 519 && i - 519 < length ? impulse.getSample(c, i - 519) * (c == 0 ? 0.5f : -0.25f) : 0);
            require(std::abs(output.getSample(c, i) - expected) < 1e-5f, "convolution differs from direct FIR");
        }
    }
}
void checkConcurrentQueue(const QJsonObject& state) {
    // GUI and render worker share lifetime until the worker has joined. The
    // control thread remains the last owner and destroys the retired processor.
    auto instrument = std::make_shared<nt::jucebridge::JuceInstrument>(state, std::vector<nt::jucebridge::Note>{});
    instrument->prepare(48000);
    std::jthread renderer([instrument](std::stop_token stop) {
        std::array<float, 256> output{};
        double time = 0;
        while (!stop.stop_requested()) {
            output.fill(0);
            instrument->process(output, {48000, time, 1000.0 / 48000});
            time += 128.0 / 48.0;
        }
    });
    for (int i = 0; i < 1000; ++i) {
        while (!instrument->enqueueParameter(0, static_cast<float>(i % 17) / 16.0f)) { std::this_thread::yield(); }
    }
    renderer.request_stop();
    renderer.join();
}
std::vector<float> render(nt::jucebridge::JuceInstrument& instrument, double& fraction, std::size_t& allocations) {
    constexpr int frames = 96000;
    constexpr int block = nt::audio::kMixBlockFrames;
    std::vector<float> output(static_cast<std::size_t>(frames) * 2);
    instrument.prepare(48000);
    nt::testing::allocations = 0;
    const auto start = std::chrono::steady_clock::now();
    nt::testing::countAllocations = true;
    for (int offset = 0; offset < frames; offset += block) {
        const int count = std::min(block, frames - offset);
        instrument.process(std::span(output).subspan(static_cast<std::size_t>(offset) * 2, static_cast<std::size_t>(count) * 2),
            {48000, offset / 48.0, 1000.0 / 48000});
    }
    nt::testing::countAllocations = false;
    fraction = std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count() / 2.0;
    allocations = nt::testing::allocations;
    return output;
}
void checkSeekBeforeFirstEvent(const QJsonObject& state, int pitch) {
    // A seek to a position before the first event must still deliver All Sound Off to the processor,
    // because it can hold voices from before the seek.
    const std::vector<nt::jucebridge::Note> notes{{500, 5000, pitch, 100}, {500, 5000, pitch + 4, 100}};
    constexpr int block = nt::audio::kMixBlockFrames;
    constexpr double msPerFrame = 1000.0 / 48000;
    nt::jucebridge::JuceInstrument instrument(state, notes);
    instrument.prepare(48000);
    std::vector<float> chunk(static_cast<std::size_t>(block) * 2);
    const auto run = [&](int fromBlock, int toBlock) {
        for (int i = fromBlock; i < toBlock; ++i) { instrument.process(chunk, {48000, i * block * msPerFrame, msPerFrame}); }
    };
    run(400, 430);
    instrument.reset();
    const auto before = instrument.soundOffBlocks();
    run(0, 200);  // idle blocks, then the block with the first event at 500 ms (block 187)
    require(instrument.soundOffBlocks() == before + 1, "an idle block dropped All Sound Off after a seek");
}
}
int main(int argc, char** argv) {
    try {
#if defined(__APPLE__) && defined(NT_SANITIZED)
        nt::testing::allocations = 0;
        nt::testing::countAllocations = false;
        const auto installed = __sanitizer_install_malloc_and_free_hooks(
            [](const volatile void*, std::size_t) {
                // These offline callbacks run on main. Ignore background threads
                // whose dynamic TLS has not been initialized by this test.
                if (pthread_main_np()) { nt::testing::noteAllocation(); }
            }, [](const volatile void*) {});
        require(installed != 0, "allocator hooks unavailable");
#endif
        require(argc == 2, "expected device");
        require(nt::testing::countsAnAllocation(), "allocation counter control failed");
        checkConvolution();
        const QString device = QString::fromUtf8(argv[1]);
        const int pitch = device == "drumx" || device == "impactx" ? 36 : 60;
        const std::vector<nt::jucebridge::Note> notes{{0, 250, pitch, 100}, {350, 600, pitch + 4, 95},
                                                    {700, 950, pitch + 7, 110}, {1050, 1400, pitch + 12, 100}};
        const QJsonObject document{{"type", "juce"}, {"device", device}, {"state", ""}, {"gainDb", -6}};
        nt::jucebridge::JuceInstrument source(document, {});
        const auto state = source.document();
        nt::jucebridge::JuceInstrument first(state, notes);
        require(!state.value("state").toString().isEmpty(), "empty processor state");
        const auto parsed = nt::parseTimeline(QJsonObject{{"tracks", QJsonArray{QJsonObject{{"id", "midi"}, {"type", "midi"}, {"instrument", state}}}},
                                                        {"clips", QJsonArray{}}});
        if (!parsed.timeline) { throw std::runtime_error("document parse failed"); }
        const auto& track = parsed.timeline->tracks[0].node.get();
        const QJsonObject restored = track.instrument ? nt::schema::toJson_MidiInstrument(track.instrument->get()).toObject() : track.extras.value(u"instrument").toObject();
        require(restored == state, "document state changed");
        nt::jucebridge::JuceInstrument second(restored, notes);
        compareState(state, second.document());
        require(!first.enqueueParameter(-1, 0.5f), "invalid parameter accepted");
        require(!first.enqueueParameter(0, 2.0f), "invalid normalized value accepted");
        for (int i = 0; i < 255; ++i) { require(first.enqueueParameter(0, 0.37f), "queue filled early"); }
        require(!first.enqueueParameter(0, 0.5f), "full queue accepted write");
        require(second.enqueueParameter(0, 0.37f), "parameter rejected");
        double cpu1 = 0, cpu2 = 0;
        std::size_t alloc1 = 0, alloc2 = 0;
        const auto a = render(first, cpu1, alloc1);
        const auto b = render(second, cpu2, alloc2);
        double energy = 0;
        float difference = 0;
        for (std::size_t i = 0; i < a.size(); ++i) {
            require(std::isfinite(a[i]) && std::isfinite(b[i]), "non-finite audio");
            energy += static_cast<double>(a[i]) * a[i];
            difference = std::max(difference, std::abs(a[i] - b[i]));
        }
        std::cout << argv[1] << " energy=" << energy << " difference=" << difference
                  << " allocations=" << alloc1 << ',' << alloc2 << " CPU=" << cpu1 * 100 << ',' << cpu2 * 100 << "%\n";
        require(first.document() == second.document(), "queued parameter state differs");
        nt::jucebridge::JuceInstrument updated(first.document(), {});
        compareState(first.document(), updated.document());
        require(energy > 1e-10, "silent phrase");
        require(difference == 0, "offline renders differ");
        require(alloc1 == 0 && alloc2 == 0, "allocation during processBlock");
#ifndef NT_SANITIZED
        // Production timing is qualified by the unsanitized Release run.
        require(cpu1 < 0.25 && cpu2 < 0.25, "CPU exceeds 25% real time");
#endif
        checkConcurrentQueue(state);
        checkSeekBeforeFirstEvent(state, pitch);
        return 0;
    } catch (const std::exception& e) {
        nt::testing::countAllocations = false;
        std::cerr << e.what() << '\n';
        return 1;
    }
}
