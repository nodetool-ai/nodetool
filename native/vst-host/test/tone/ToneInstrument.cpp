// A minimal VST3 instrument for vst_host_test: one sine voice per note and a
// level parameter that its state saves, so the test needs no third-party plug-in.
#include <juce_audio_processors/juce_audio_processors.h>
#include <algorithm>
#include <array>
#include <cerrno>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <map>
#include <string>
#include <thread>
#include <vector>
#if !JUCE_WINDOWS
#include <unistd.h>
#endif

// Host calls are serialized by Instance::lock, including audio processing and program changes.
class ToneInstrument : public juce::AudioProcessor {
public:
    ToneInstrument()
        : AudioProcessor(BusesProperties().withOutput("Output", juce::AudioChannelSet::stereo(), true)) {
        // native-rules #2: naked new, ownership passes to the JUCE processor
        addParameter(level_ = new juce::AudioParameterFloat(juce::ParameterID { "level", 1 }, "Level", 0.0f, 1.0f, 0.5f));
        // native-rules #2: naked new, ownership passes to the JUCE processor
        addParameter(latency_ = new juce::AudioParameterInt(juce::ParameterID { "latency", 1 }, "Latency", 0, 2048, 0));
#if !JUCE_WINDOWS
        // Test-only hook for scanner teardown regression (ASTRA-R3-OTH-27): spawns a descendant
        // inheriting stdout (and optionally delays constructor return) only when env vars are set.
        const int spawnSleepSec = juce::SystemStats::getEnvironmentVariable("NT_TONE_SCAN_SPAWN_SLEEP_SEC", "0").getIntValue();
        if (spawnSleepSec > 0) {
            const std::string secs = std::to_string(spawnSleepSec);
            const pid_t child = ::fork();
            if (child == 0) {
                ::execl("/bin/sleep", "sleep", secs.c_str(), static_cast<char*>(nullptr));
                ::_exit(0);
            }
            if (child > 0) {
                const auto pidFile = juce::SystemStats::getEnvironmentVariable("NT_TONE_SCAN_SPAWN_PID_FILE", {});
                if (pidFile.isNotEmpty()) {
                    juce::File(pidFile).replaceWithText(juce::String(static_cast<juce::int64>(child)) + "\n");
                }
            }
        }
        const int spawnFloodSec = juce::SystemStats::getEnvironmentVariable("NT_TONE_SCAN_SPAWN_FLOOD_SEC", "0").getIntValue();
        if (spawnFloodSec > 0) {
            // Test-only hook for continuous scanner stdout regression (ASTRA-R4-OTH-21):
            // spawns a descendant that continuously floods stdout until killed or alarm expires.
            const unsigned alarmSec = static_cast<unsigned>(std::clamp(spawnFloodSec, 1, 60));
            const pid_t child = ::fork();
            if (child == 0) {
                ::alarm(alarmSec);
                std::array<char, 4096> noise{};
                noise.fill('X');
                for (;;) {
                    const ssize_t w = ::write(STDOUT_FILENO, noise.data(), noise.size());
                    if (w <= 0) {
                        if (w < 0 && errno == EINTR) continue;
                        break;
                    }
                }
                ::_exit(0);
            }
            if (child > 0) {
                const auto pidFile = juce::SystemStats::getEnvironmentVariable("NT_TONE_SCAN_SPAWN_PID_FILE", {});
                if (pidFile.isNotEmpty()) {
                    juce::File(pidFile).replaceWithText(juce::String(static_cast<juce::int64>(child)) + "\n");
                }
            }
        }
        const int hangMs = juce::SystemStats::getEnvironmentVariable("NT_TONE_SCAN_HANG_MS", "0").getIntValue();
        if (hangMs > 0) {
            std::this_thread::sleep_for(std::chrono::milliseconds(hangMs));
        }
#endif
    }

    const juce::String getName() const override { return "NodeTool Test Tone"; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    double getTailLengthSeconds() const override { return 0; }
    int getNumPrograms() override { return 2; }
    int getCurrentProgram() override { return currentProgram_; }
    void setCurrentProgram(int index) override {
        currentProgram_ = juce::jlimit(0, 1, index);
        *level_ = currentProgram_ == 0 ? 0.5f : 0.9f;
    }
    const juce::String getProgramName(int index) override { return index == 0 ? "Default" : "Bright"; }
    void changeProgramName(int, const juce::String&) override {}
    bool hasEditor() const override { return true; }
    // native-rules #4: returns a raw owning pointer the caller must free
    juce::AudioProcessorEditor* createEditor() override { return new juce::GenericAudioProcessorEditor(*this); }

    void prepareToPlay(double sampleRate, int) override {
        rate_ = sampleRate;
        logPath_ = juce::SystemStats::getEnvironmentVariable("NT_TONE_MIDI_LOG", {});
        injectDelayMs_ = juce::SystemStats::getEnvironmentVariable("NT_TONE_INJECT_DELAY_MS", "0").getIntValue();
        injectDelayEvery_ = juce::SystemStats::getEnvironmentVariable("NT_TONE_INJECT_DELAY_EVERY", "0").getIntValue();
        injectDelayStart_ = juce::SystemStats::getEnvironmentVariable("NT_TONE_INJECT_DELAY_START", "0").getIntValue();
        injectStateDelayMs_ = juce::SystemStats::getEnvironmentVariable("NT_TONE_INJECT_STATE_DELAY_MS", "0").getIntValue();
        blockCounter_ = 0;
        notes_.clear();
        setLatencySamples(latency_->get());
        delay_.assign(static_cast<size_t>(getLatencySamples()), 0.0f);
        delayAt_ = 0;
    }
    void releaseResources() override {}
    void reset() override { notes_.clear(); std::fill(delay_.begin(), delay_.end(), 0.0f); delayAt_ = 0; }

    void processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi) override {
        if (injectDelayMs_ > 0 && injectDelayEvery_ > 0) {
            const int blk = blockCounter_++;
            if (blk >= injectDelayStart_ && ((blk - injectDelayStart_) % injectDelayEvery_ == 0)) {
                std::this_thread::sleep_for(std::chrono::milliseconds(injectDelayMs_));
            }
        }
        buffer.clear();
        int pos = 0;
        for (const auto meta : midi) {
            render(buffer, pos, meta.samplePosition);
            pos = meta.samplePosition;
            const auto msg = meta.getMessage();
            if (msg.isNoteOn()) notes_[msg.getNoteNumber()] = 0.0;
            else if (msg.isNoteOff()) notes_.erase(msg.getNoteNumber());
            log(msg);
        }
        render(buffer, pos, buffer.getNumSamples());
        if (!delay_.empty()) {
            for (int i = 0; i < buffer.getNumSamples(); ++i) {
                const float delayed = delay_[delayAt_];
                delay_[delayAt_] = buffer.getSample(0, i);
                delayAt_ = (delayAt_ + 1) % delay_.size();
                for (int ch = 0; ch < buffer.getNumChannels(); ++ch) buffer.setSample(ch, i, delayed);
            }
        }
    }

    void getStateInformation(juce::MemoryBlock& dest) override {
        if (injectStateDelayMs_ > 0) {
            std::this_thread::sleep_for(std::chrono::milliseconds(injectStateDelayMs_));
        }
        juce::MemoryOutputStream stream(dest, false);
        stream.writeFloat(level_->get());
        stream.writeInt(currentProgram_);
    }
    void setStateInformation(const void* data, int size) override {
        if (injectStateDelayMs_ > 0) {
            std::this_thread::sleep_for(std::chrono::milliseconds(injectStateDelayMs_));
        }
        if (size >= static_cast<int>(sizeof(float))) {
            juce::MemoryInputStream stream(data, static_cast<size_t>(size), false);
            *level_ = stream.readFloat();
            currentProgram_ = size >= static_cast<int>(sizeof(float) + sizeof(int)) ? juce::jlimit(0, 1, stream.readInt()) : 0;
        }
    }

private:
    // Test hook: when NT_TONE_MIDI_LOG names a file, every MIDI message the plug-in
    // receives is appended there as "<kind> ch=<1..16> <values>", so a host test
    // can see what reached a plug-in through the VST3 event path.
    void log(const juce::MidiMessage& msg) {
        if (logPath_.isEmpty()) return;
        juce::String line;
        const auto ch = " ch=" + juce::String(msg.getChannel());
        if (msg.isNoteOn()) line = "noteOn" + ch + " " + juce::String(msg.getNoteNumber()) + " " + juce::String(msg.getVelocity());
        else if (msg.isNoteOff()) line = "noteOff" + ch + " " + juce::String(msg.getNoteNumber()) + " " + juce::String(msg.getVelocity());
        else if (msg.isController()) line = "cc" + ch + " " + juce::String(msg.getControllerNumber()) + " " + juce::String(msg.getControllerValue());
        else if (msg.isPitchWheel()) line = "bend" + ch + " " + juce::String(msg.getPitchWheelValue());
        else if (msg.isChannelPressure()) line = "chanPressure" + ch + " " + juce::String(msg.getChannelPressureValue());
        else if (msg.isAftertouch()) line = "polyPressure" + ch + " " + juce::String(msg.getNoteNumber()) + " " + juce::String(msg.getAfterTouchValue());
        else return;
        juce::File(logPath_).appendText(line + "\n");
    }

    void render(juce::AudioBuffer<float>& buffer, int from, int to) {
        const float gain = 0.2f * level_->get();
        for (auto& [pitch, phase] : notes_) {
            const double step = juce::MathConstants<double>::twoPi * 440.0 * std::pow(2.0, (pitch - 69) / 12.0) / rate_;
            for (int i = from; i < to; ++i) {
                const auto sample = gain * (float)std::sin(phase);
                for (int ch = 0; ch < buffer.getNumChannels(); ++ch) buffer.addSample(ch, i, sample);
                phase += step;
            }
        }
    }

    juce::AudioParameterFloat* level_;
    juce::AudioParameterInt* latency_;
    std::vector<float> delay_;
    size_t delayAt_ = 0;
    std::map<int, double> notes_;
    juce::String logPath_;
    double rate_ = 48000;
    int currentProgram_ = 0;
    int injectDelayMs_ = 0;
    int injectDelayEvery_ = 0;
    int injectDelayStart_ = 0;
    int injectStateDelayMs_ = 0;
    int blockCounter_ = 0;
};

// native-rules #4: returns a raw owning pointer the caller must free
juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new ToneInstrument(); }
