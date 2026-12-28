#include "audio/AudioEngine.h"
#include "media/ScopedThreadRole.h"
#include "audio/NodeJson.h"
#include "audio/DenormalGuard.h"
#include "audio/MasterLimiter.h"
#include "audio/automation/AutomationCurves.h"
#include <QJsonArray>
#include "audio/loudness/LiveLoudness.h"

#include "audio/AudioSource.h"
#include "audio/SincResampler.h"
#include "audio/ShuttleStretch.h"
#include "audio/PlaybackDevice.h"
#include "audio/hooks/OutputDevice.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <map>
#include <set>
#include <mutex>
#include <thread>
#include <unordered_map>

namespace nt::audio {
namespace {

using playback::AudioAnchor;
using playback::CallbackClockDriver;
using playback::DeviceInfo;

std::int64_t steadyNowNs() {
    return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch())
        .count();
}

// How far ahead of the play position the worker opens and fills rings, and
// how much each ring holds.
constexpr double kLookaheadMs = 3000.0;
constexpr double kRingSeconds = 2.0;
// A play or seek starts once every voice near the position holds this much.
constexpr double kPrimeMs = 250.0;
constexpr std::int64_t kChunkFrames = 4096;
// The audible burst of a scrub seek, within the primed span, with short ramps
// at both ends so a burst does not click.
// While a drag scrubs, a new burst starts only after the last one ends, so
// each burst is long enough to hear.
constexpr double kScrubMs = 70.0;
constexpr double kScrubRampMs = 5.0;
// At a loop wrap, the session that played up to the loop end keeps sounding
// past it for this long and fades out under the wrapped audio (MD19 step 4).
constexpr double kLoopFadeMs = 3.0;

// The life of a wrap session in the second slot. The callback claims a ready
// one when it crosses the loop end. The worker withdraws a ready one it
// replaces. One compare-exchange decides which happened first.
constexpr int kWrapReady = 0;
constexpr int kWrapClaimed = 1;
constexpr int kWrapWithdrawn = 2;

std::string voiceKey(const VoicePlan& voice) {
    return voice.segmentId.empty() ? voice.clipId : voice.clipId + '\x1f' + voice.segmentId;
}

// The document without its tracks, as the typed tree compares it.
schema::Document documentWithoutTracks(const Timeline& timeline) {
    auto header=timeline.document();
    header.tracks={};
    return header;
}

bool onlyMixerAutomationChanged(const Timeline& before,const Timeline& after) {
    if (documentWithoutTracks(before)!=documentWithoutTracks(after) || before.tracks.size()!=after.tracks.size() || before.clips.size()!=after.clips.size() || before.sourcePath!=after.sourcePath) { return false; }
    for (std::size_t i=0;i<before.clips.size();++i) {
        const auto& oldClip=before.clips[i]; const auto& newClip=after.clips[i];
        if (oldClip.mediaPath!=newClip.mediaPath || oldClip.audioPath!=newClip.audioPath || oldClip.originalMediaPath!=newClip.originalMediaPath) { return false; }
    }
    for (std::size_t i=0;i<before.tracks.size();++i) {
        const auto& oldTrack=before.tracks[i]; const auto& newTrack=after.tracks[i];
        if (oldTrack.mixerOverride!=newTrack.mixerOverride) { return false; }
        if (oldTrack.node==newTrack.node) { continue; }
        if (oldTrack.id!=newTrack.id || !oldTrack.mixerOverride ||
            (oldTrack.type!=TrackType::Audio && oldTrack.type!=TrackType::Midi)) { return false; }
        auto oldNode=oldTrack.node.get(),newNode=newTrack.node.get();
        if ((oldNode.automationModeOr()=="off")!=(newNode.automationModeOr()=="off")) { return false; }
        const auto inserts=[](const schema::TimelineTrack& track) {
            std::vector<schema::AutomationLane> result;
            for (const auto& lane:nodejson::automationLanes(track)) {
                if (nodejson::laneTarget(lane).kind!="mixer") { result.push_back(lane); }
            }
            return result;
        };
        if (inserts(oldNode)!=inserts(newNode)) { return false; }
        for (auto* node:{&oldNode,&newNode}) {
            node->automation.reset(); node->automationMode.reset();
            node->extras.remove("automation"); node->extras.remove("automationMode");
        }
        if (oldNode!=newNode) { return false; }
    }
    return true;
}

// Returns true when `before` and `after` differ only in `enabled` flags of existing
// track or master effects whose processors are already live in `plan`, updating those
// processors' atomic bypass flags in place so PDC delay lines crossfade without reset.
bool applyInPlaceEffectBypass(const Timeline& before, const Timeline& after, const MixPlan& plan) {
    if (before.tracks.size() != after.tracks.size() || before.clips.size() != after.clips.size() ||
        before.sourcePath != after.sourcePath || before.masterVolumeDb != after.masterVolumeDb) {
        return false;
    }
    for (std::size_t i = 0; i < before.clips.size(); ++i) {
        if (before.clips[i].id != after.clips[i].id || before.clips[i].mediaPath != after.clips[i].mediaPath ||
            before.clips[i].audioPath != after.clips[i].audioPath || before.clips[i].node != after.clips[i].node) {
            return false;
        }
    }
    auto stripMasterEffects = [](const Timeline& timeline) {
        auto copy = documentWithoutTracks(timeline);
        if (copy.master) {
            auto master = copy.master->get();
            master.effects.reset();
            master.extras.remove(QStringLiteral("effects"));
            copy.master = schema::Box<schema::TimelineMasterChannel>(std::move(master));
        }
        return copy;
    };
    if (stripMasterEffects(before) != stripMasterEffects(after)) { return false; }

    struct Toggle {
        BlockProcessor* processor;
        bool bypassed;
    };
    std::vector<Toggle> toggles;
    const auto withoutEnabled = [](const schema::TrackEffect& effect) -> schema::TrackEffect {
        return std::visit(
            [](const auto& alt) -> schema::TrackEffect {
                if constexpr (std::is_same_v<std::decay_t<decltype(alt)>, QJsonValue>) {
                    return alt;
                } else {
                    return alt.withEnabled(false);
                }
            },
            effect);
    };
    const auto collect = [&](const schema::List<schema::TrackEffect>& oldFx, const schema::List<schema::TrackEffect>& newFx,
                             const Processors& procs) -> bool {
        if (oldFx.size() != newFx.size()) { return false; }
        for (std::size_t i = 0; i < oldFx.size(); ++i) {
            const auto a = nodejson::effectRead(oldFx[i]);
            const auto b = nodejson::effectRead(newFx[i]);
            if (withoutEnabled(oldFx[i]) != withoutEnabled(newFx[i])) { return false; }
            if (a.enabled == b.enabled) { continue; }
            const std::string id = b.id.toStdString();
            if (id.empty()) { return false; }
            BlockProcessor* found = nullptr;
            for (const auto& proc : procs) {
                if (proc && proc->id == id) { found = proc.get(); break; }
            }
            if (!found) { return false; }
            toggles.push_back({found, !b.enabled});
        }
        return true;
    };

    if (!collect(nodejson::masterEffects(before), nodejson::masterEffects(after), plan.processors)) {
        return false;
    }
    for (std::size_t i = 0; i < before.tracks.size(); ++i) {
        const auto& oldT = before.tracks[i];
        const auto& newT = after.tracks[i];
        if (oldT.id != newT.id || oldT.type != newT.type || oldT.muted != newT.muted || oldT.solo != newT.solo ||
            oldT.volumeDb != newT.volumeDb || oldT.pan != newT.pan || oldT.mixerOverride != newT.mixerOverride) {
            return false;
        }
        auto oldNode = oldT.node.get();
        auto newNode = newT.node.get();
        const auto oldFx = nodejson::trackEffects(oldNode);
        const auto newFx = nodejson::trackEffects(newNode);
        for (auto* node : {&oldNode, &newNode}) {
            node->effects.reset();
            node->extras.remove(QStringLiteral("effects"));
        }
        if (oldNode != newNode) { return false; }
        if (oldFx == newFx) { continue; }
        const TrackPlan* bus = nullptr;
        for (const auto& tp : plan.tracks) {
            if (tp.trackId == newT.id) { bus = &tp; break; }
        }
        if (!bus || !collect(oldFx, newFx, bus->processors)) { return false; }
    }
    if (toggles.empty()) { return false; }
    for (const auto& t : toggles) {
        t.processor->setBypassed(t.bypassed);
    }
    return true;
}

int computeEffectivePlanLatency(const MixPlan& plan) noexcept {
    if (!plan.state) { return 0; }
    bool anyVoiceProc = false;
    for (const auto& v : plan.voices) {
        if (!v.processors.empty()) {
            anyVoiceProc = true;
            break;
        }
    }
    int maxTrack = 0;
    for (std::size_t i = 0; i < plan.tracks.size(); ++i) {
        int voiceMax = 0;
        if (anyVoiceProc) {
            for (const auto& v : plan.voices) {
                if (v.trackIndex == i && !v.processors.empty()) {
                    int sum = 0;
                    for (const auto& p : v.processors) {
                        if (p) { sum += p->effectiveLatencySamples(); }
                    }
                    voiceMax = std::max(voiceMax, sum);
                }
            }
        }
        int sum = voiceMax;
        for (const auto& p : plan.tracks[i].processors) {
            if (p) { sum += p->effectiveLatencySamples(); }
        }
        maxTrack = std::max(maxTrack, sum);
    }
    int master = 0;
    for (const auto& p : plan.processors) {
        if (p) { master += p->effectiveLatencySamples(); }
    }
    return maxTrack + master;
}

// One mix snapshot's PCM: rings are retained across unchanged mappings and
// released by the worker after the callback no longer reads their snapshots.
// Thread affinity: the decode worker builds, fills and frees it. The device
// callback reads it only while a hazard slot (Impl::inUse, Impl::inUseWrap)
// names it, and writes only the atomics, `pcm` and its rings' read floors.
// The plain fields other than `pcm` are set before the worker publishes it.
struct Session {
    std::atomic<std::uint64_t> seekSeq{0};
    double startMs = 0.0;
    std::uint64_t planVersion = 0;
    // Loop wraps since the seek: a wrap session is its current session's pass + 1.
    std::uint64_t pass = 0;
    // Wrap sessions only: kWrapReady, kWrapClaimed or kWrapWithdrawn.
    std::atomic<int> wrapState{kWrapReady};
    // Shared: every session built from one plan version holds it, and
    // Impl::plan holds the newest until the next edit replaces it.
    std::shared_ptr<const MixPlan> plan;
    // Shared only between worker-owned snapshots. The callback never copies
    // or destroys an owner. Old snapshots retain rings until their hazard clears.
    std::vector<std::shared_ptr<PcmRing>> rings;
    std::unique_ptr<std::atomic<PcmRing*>[]> live;         // published to the callback
    std::vector<std::int64_t> endFrame;                     // source frame past the clip end
    std::unique_ptr<std::atomic<bool>[]> failed;            // no PCM for this voice
    std::vector<VoicePcm> shuttlePcm;                       // worker-only scratch
    std::vector<VoicePcm> pcm;                              // callback scratch
    std::atomic<bool> primed{false};
    std::atomic<bool> consumed{false};
    std::atomic<double> doneMs{-1.0e300};                   // timeline end of the last mixed block
};

}  // namespace

struct AudioEngine::Impl {
    // ---- shared ----
    playback::AudioClockFeed feed;
    Options options;
    std::atomic<bool> running{false};
    std::atomic<Session*> published{nullptr};
    std::atomic<Session*> inUse{nullptr};
    // MD19: the session primed from the loop start, written by the worker,
    // and the callback's hazard slot for it. The worker frees a session only
    // when none of published, inUse, wrapSlot and inUseWrap names it.
    std::atomic<Session*> wrapSlot{nullptr};
    std::atomic<Session*> inUseWrap{nullptr};
    double sampleRate = 48000.0;
    int devicePeriodFrames = kMixBlockFrames;
    std::atomic<double> deviceLatencySec{0.0};
    std::atomic<int> pdcLatencyFrames{0};
    std::atomic<int> masterLimiterLatencyFrames{0};
    std::atomic<double> latencySec{0.0};
    std::atomic<std::uint64_t> generation{0};

    // ---- callback ----
    std::unique_ptr<CallbackClockDriver> driver;
    std::atomic<std::int64_t> callbacks{0};
    std::atomic<std::int64_t> framesRendered{0};
    std::atomic<std::int64_t> underruns{0};
    std::atomic<std::int64_t> waitBlocks{0};
    std::atomic<std::int64_t> playedFrames{0};  // frames mixed while playing
    std::atomic<std::int64_t> lateStarts{0};
    std::atomic<std::int64_t> loopWraps{0};
    std::atomic<std::int64_t> loopMisses{0};
    std::atomic<double> lastPlayStartMs{-1.0};
    std::int64_t seenStartNs = 0;
    // The loop crossing, callback only. `crossed` is the wrap session the
    // callback plays until the worker publishes it as current; inUseWrap
    // keeps naming it until then. During the fade the callback keeps both
    // hazard slots as they are, so `fadeFrom` (named by inUse) stays alive.
    Session* crossed = nullptr;
    Session* fadeFrom = nullptr;
    Session* heldCurrent = nullptr;  // the published session the fade holds
    double fadeFromMs = 0.0;         // timeline time of the next outgoing frame
    std::int64_t fadeFrames = 0;     // kLoopFadeMs at the device rate, set in start()
    std::int64_t fadeDone = 0;       // frames of the fade mixed so far
    std::vector<float> fadeScratch;  // fadeFrames stereo frames, sized in start()
    // The loudness meter of the played mix. Created in start() before the device runs, driven only by the
    // callback. `meterPlaying` and `meterSeq` are the callback's own: a pause or a seek restarts the short
    // windows once, not on every block.
    std::unique_ptr<LiveLoudness> liveLoudness;
    bool meterPlaying = false;
    std::uint64_t meterSeq = 0;
    // Master true-peak look-ahead limiter. Created and prepared in start() before the device runs,
    // touched only by the audio callback while running, and destroyed in stop().
    std::unique_ptr<MasterLimiter> masterLimiter;
    bool limiterPlaying = false;
    std::uint64_t limiterSeq = 0;
    std::uint64_t scrubLimiterSeq = 0;
    std::uint64_t scrubMeterSeq = 0;
    // Scrub burst. The worker publishes the seek to audition. Only the
    // callback touches its own progress.
    std::atomic<std::uint64_t> scrubRequest{0};
    std::uint64_t scrubSeq = 0;
    std::int64_t scrubPos = 0;
    std::vector<float> record;
    std::atomic<std::int64_t> recordedFrames{0};

    // The worker resets write indices then release-stamps a command. The
    // callback publishes a command-tagged read position, even for silence.
    // Indices are absolute output frames relative to that anchor. A late
    // producer skips to read, never overwrites unread frames. Atomic samples
    // also cover a reset overlapping the end of an old callback. A final
    // stamp check rejects that old block. No owner changes on the callback.
    struct ShuttleRead {
        std::uint64_t commandSeq = 0;
        std::int64_t frame = 0;
    };
    playback::SeqLock<ShuttleRead> shuttleRead;
    std::atomic<std::uint64_t> shuttleStamp{0};
    std::atomic<std::int64_t> shuttleWrite{0};
    std::atomic<std::int64_t> shuttleFirst{0};
    std::atomic<std::int64_t> shuttleFrames{0};
    std::atomic<std::int64_t> shuttleSkipped{0};
    std::unique_ptr<std::atomic<float>[]> shuttleRing;
    std::int64_t shuttleCapacity = 0;
    std::uint64_t shuttleHeard = 0;  // callback only
    std::unique_ptr<ShuttleStretcher> stretcher;
    std::vector<float> shuttleOutput;
    static_assert(std::atomic<float>::is_always_lock_free);

    // ---- async plan builder ----
    // Serializes buildMixPlan + prepareMixPlan off the GUI thread with latest-wins
    // coalescing. Lock order: planBuildMutex is never held across publishPlan(),
    // and never acquired while holding mutex.
    std::jthread planBuilder;
    std::mutex planBuildMutex;
    std::condition_variable planBuildWake;
    bool stopPlanBuilder = false;
    bool planBuildPending = false;
    std::shared_ptr<const Timeline> pendingTimeline;
    std::uint64_t pendingSeq = 0;
    std::uint64_t completedSeq = 0;
    std::uint64_t lastPublishedVersion = 1;

    // ---- worker ----
    std::jthread worker;
    std::stop_token readStop;  // decode worker only
    std::mutex mutex;  // guards plan, controlTimeline, planVersion, stopWorker
    std::condition_variable wake;
    bool stopWorker = false;
    // Shared with every session built from it (Session::plan).
    std::shared_ptr<const MixPlan> plan = std::make_shared<MixPlan>();
    // Shared with source snapshots. Only the control thread compares this immutable document.
    std::shared_ptr<const Timeline> controlTimeline;
    std::uint64_t planVersion = 1;
    std::uint64_t publishedPlanVersion = 0;  // guarded by mutex, caller publication acknowledgement
    std::map<std::string, std::unique_ptr<AudioSource>> sources;  // by clip id and path
    std::vector<std::unique_ptr<Session>> sessions;               // current is last
    std::atomic<std::int64_t> sessionCount{0};
    std::atomic<std::int64_t> planBuilds{0};
    std::atomic<std::int64_t> workerWakes{0};
    std::atomic<std::int64_t> ringsRetained{0};
    std::vector<float> chunk = std::vector<float>(static_cast<std::size_t>(kChunkFrames) * 2);

    // ---- device ----
    // Opened in start() and closed in stop(), on the caller thread. close()
    // returns after the device's callbacks have stopped.
    std::unique_ptr<PlaybackDevice> device;
    std::string backendName;
    std::string deviceName;
    bool selectedDevice = false;
    // CoreAudio latency facts, written at start and by the decode worker
    // after notifications, and read by stats().
    mutable std::mutex factsMutex;
    OutputLatency coreAudio;
    // F6: source failures, for the report.
    std::mutex failureMutex;
    std::vector<std::string> failures;
    std::atomic<std::int64_t> openFailures{0};
    std::atomic<std::int64_t> decodeErrors{0};
    std::int64_t evictedDecodeErrors = 0;
    std::atomic<std::int64_t> openSources{0};
    std::atomic<std::int64_t> sourcesOpened{0};
    std::atomic<std::int64_t> sourcesEvicted{0};
    // Lock-free device notification handoff from miniaudio's notificationCallback
    // (which PulseAudio dispatches inside its audio data loop) to the non-audio decode
    // worker thread, which is the sole writer to feed.device while running.
    // Bit layout of notifState:
    //   bit  0     : stopped (1 = stopped, 0 = running)
    //   bit  1     : needsLatencyQuery (1 = reroute/resume occurred; worker re-queries latency)
    //   bits 2..25 : 24-bit wrapping counter of reroute/resume generation bumps
    //   bits 26..63: 38-bit monotonic event sequence number
    static constexpr std::uint64_t kNotifStoppedBit = 1ull << 0;
    static constexpr std::uint64_t kNotifQueryBit = 1ull << 1;
    static constexpr std::uint64_t kNotifGenShift = 2;
    static constexpr std::uint64_t kNotifGenMask = (1ull << 24) - 1ull;
    static constexpr std::uint64_t kNotifSeqShift = 26;
    static_assert(std::atomic<std::uint64_t>::is_always_lock_free);

    std::atomic<std::uint64_t> notifState{0};
    std::atomic<double> pendingSimulatedLatencySec{0.0};
    // Guarded by mutex: written by publishPlan/start/stop, read by drainDevicePublications.
    int pendingPdcLatencyFrames = 0;
    int pendingLimiterLatencyFrames = 0;
    std::uint64_t latencyEditSeq = 0;
    std::uint64_t workerNotifSeq = 0;       // worker thread only while running
    std::uint64_t workerNotifGen = 0;       // worker thread only while running
    std::uint64_t workerLatencySeq = 0;     // worker thread only while running
    std::uint64_t publishedNotifSeq = 0;    // guarded by mutex
    std::atomic<bool> deviceStopped{false};  // worker thread writes, stats/control may read

    void updateTotalLatency() noexcept {
        const double dev = deviceLatencySec.load(std::memory_order_acquire);
        const int extra = pdcLatencyFrames.load(std::memory_order_acquire) +
                          masterLimiterLatencyFrames.load(std::memory_order_acquire);
        const double total = dev + (sampleRate > 0.0 ? static_cast<double>(extra) / sampleRate : 0.0);
        latencySec.store(total, std::memory_order_release);
    }

    // Sole writer to feed.device while running is the non-audio worker thread
    // (plus start() before worker launch and stop() after worker join).
    void publishDevice(bool isRunning) {
        DeviceInfo info;
        info.running = isRunning;
        info.sampleRate = sampleRate;
        info.outputLatencySec = latencySec.load(std::memory_order_acquire);
        info.generation = generation.load(std::memory_order_acquire);
        feed.device.store(info);
    }

    double queryLatency() {
        if (options.backend != Backend::System) return pendingSimulatedLatencySec.load(std::memory_order_acquire);
        // On CoreAudio the device facts, elsewhere the device buffer.
        const PlaybackDevice::Latency latency = device->outputLatency();
        if (latency.coreAudio) {
            std::lock_guard lock(factsMutex);
            coreAudio = *latency.coreAudio;
        }
        return latency.seconds;
    }

    // ---- callback ----
    // A hazard pointer: names the session in `slot` in `hazard`, and checks
    // that the slot still holds it, so the worker cannot have freed it.
    static Session* acquire(const std::atomic<Session*>& slot, std::atomic<Session*>& hazard) {
        Session* s = nullptr;
        do {
            s = slot.load(std::memory_order_seq_cst);
            hazard.store(s, std::memory_order_seq_cst);
        } while (s != slot.load(std::memory_order_seq_cst));
        return s;
    }

    // Mixes `frames` frames of `s` from timeline time `t0` into `out`.
    // Returns true when a voice lacked PCM.
    bool mixSession(Session& s, double t0, double msPerFrame, std::int64_t frames, float* out) {
        const double tEnd = t0 + msPerFrame * static_cast<double>(frames);
        const MixPlan& plan = *s.plan;
        bool missing = false;
        for (std::size_t i = 0; i < plan.voices.size(); ++i) {
            const VoicePlan& v = plan.voices[i];
            const bool overlaps = !v.silent && tEnd > v.startMs && t0 < v.startMs + v.durationMs;
            s.pcm[i].ring = overlaps ? s.live[i].load(std::memory_order_acquire) : nullptr;
            if (overlaps && !s.pcm[i].ring && !s.failed[i].load(std::memory_order_relaxed)) missing = true;
        }
        MixStats st;
        mixBlock(plan, s.pcm.data(), sampleRate, t0, msPerFrame, static_cast<int>(frames), out, st);
        s.doneMs.store(tEnd, std::memory_order_release);
        s.consumed.store(true, std::memory_order_release);
        return missing || st.underruns > 0;
    }

    // The fade of MD19 step 4 over `frames` frames of `out`, which hold the
    // wrapped audio: the session that played up to the loop end continues
    // past it with a gain from 1 down to 1/fadeFrames, and the wrapped audio
    // rises to match, so the first frame after the wrap continues the last
    // frame before it. A plan with effects or automation keeps its state in
    // the plan, so only a plan without either fades (a third mixBlock at
    // another time would advance that state); with one, the wrap is a cut.
    bool mixFade(float* out, std::int64_t frames, double msPerFrame) {
        const std::int64_t n = std::min(frames, fadeFrames - fadeDone);
        if (n <= 0 || !fadeFrom) return false;
        const bool missing = mixSession(*fadeFrom, fadeFromMs, msPerFrame, n, fadeScratch.data());
        for (std::int64_t i = 0; i < n; ++i) {
            const double out1 = 1.0 - static_cast<double>(fadeDone + i) / static_cast<double>(fadeFrames);
            for (int c = 0; c < 2; ++c) {
                const auto at = static_cast<std::size_t>(i * 2 + c);
                out[at] = static_cast<float>(out[at] * (1.0 - out1) + fadeScratch[at] * out1);
            }
        }
        fadeDone += n;
        fadeFromMs += msPerFrame * static_cast<double>(n);
        if (fadeDone >= fadeFrames) fadeFrom = nullptr;
        return missing;
    }

    // Audio callback only: applies the master limiter with phase-continuous delay slewing on live
    // toggles and keeps look-ahead detector state warm while bypassed (no allocation, no locks).
    void applyMasterLimiter(float* out, std::size_t frames, bool limiterOn, bool hardReset) noexcept {
        if (!masterLimiter || frames == 0) return;
        masterLimiter->processLive(std::span<float>(out, frames * 2), limiterOn, hardReset);
    }

    void render(float* out, std::uint32_t frames, std::int64_t hostNs) {
        const std::int64_t callbackStartNs = steadyNowNs();
        const ScopedDenormalGuard denormalGuard;
        // While a fade runs, both hazard slots keep the sessions they named
        // when the block crossed the loop end. Otherwise take the published
        // session, and the wrap slot unless the callback is still in a wrap
        // session the worker has not published.
        Session* s = fadeFrom ? heldCurrent : acquire(published, inUse);
        if (crossed && s && s->seekSeq.load(std::memory_order_acquire) == crossed->seekSeq.load(std::memory_order_acquire) &&
            s->pass == crossed->pass) {
            crossed = nullptr;  // the worker made it current
        }
        Session* wrap = crossed ? crossed : (fadeFrom ? inUseWrap.load(std::memory_order_relaxed) : acquire(wrapSlot, inUseWrap));
        Session* play = crossed ? crossed : s;
        const AudioAnchor anchor = driver->beginBlock(
            hostNs, frames, sampleRate,
            [s](std::uint64_t seq) {
                return s && s->seekSeq.load(std::memory_order_acquire) == seq && s->primed.load(std::memory_order_acquire);
            },
            [&](std::uint64_t seq, double loopStartMs) {
                // One crossing at a time, from the published session only.
                if (crossed || fadeFrom || !play || !wrap || wrap == play) return false;
                if (play->seekSeq.load(std::memory_order_acquire) != seq || wrap->seekSeq.load(std::memory_order_acquire) != seq ||
                    wrap->pass != play->pass + 1 || wrap->startMs != loopStartMs || !wrap->primed.load(std::memory_order_acquire)) {
                    return false;
                }
                int expected = kWrapReady;
                return wrap->wrapState.compare_exchange_strong(expected, kWrapClaimed, std::memory_order_acq_rel);
            });
        if (crossed && crossed->seekSeq.load(std::memory_order_acquire) != anchor.seekSeq) {
            // A seek started: the wrap session belongs to the one before.
            crossed = nullptr;
            fadeFrom = nullptr;
            play = s;
        }
        const std::int64_t framesAt = driver->framesRendered() - frames;
        if (driver->lastStartNs() != seenStartNs) {
            seenStartNs = driver->lastStartNs();
            lastPlayStartMs.store(static_cast<double>(driver->lastStartNs() - driver->lastStartIssuedNs()) / 1e6 +
                                  latencySec.load(std::memory_order_relaxed) * 1000.0);
            if (driver->lastStartLate()) lateStarts.fetch_add(1, std::memory_order_relaxed);
        }
        const auto silence = [&]() { std::fill(out, out + static_cast<std::size_t>(frames) * 2, 0.0f); };
        if (!anchor.playing || driver->seekPending()) fadeFrom = nullptr;
        if (driver->wrapMissed()) loopMisses.fetch_add(1, std::memory_order_relaxed);
        if (!anchor.playing) {
            meterPlaying = false;
            limiterPlaying = false;
            silence();
            if (renderScrub(s, out, frames)) {
                const bool limiterOn = s && s->plan && s->plan->masterLimiterEnabled && masterLimiter;
                const bool newScrub = scrubLimiterSeq != scrubSeq;
                applyMasterLimiter(out, frames, limiterOn, newScrub);
                scrubLimiterSeq = scrubSeq;
                if (liveLoudness) {
                    if (scrubMeterSeq != scrubSeq) {
                        liveLoudness->discontinuity();
                        scrubMeterSeq = scrubSeq;
                    }
                    liveLoudness->process(out, static_cast<int>(frames));
                }
            }
        } else if (driver->seekPending() || !play || play->seekSeq.load(std::memory_order_acquire) != anchor.seekSeq) {
            meterPlaying = false;
            limiterPlaying = false;
            silence();
            waitBlocks.fetch_add(1, std::memory_order_relaxed);
        } else if (anchor.keepPitch && shuttleKeepsPitch(anchor.rate)) {
            renderShuttle(anchor, framesAt - anchor.frame, frames, out);
            const bool limiterOn = play->plan->masterLimiterEnabled && masterLimiter;
            const bool hardReset = !limiterPlaying || limiterSeq != anchor.seekSeq;
            applyMasterLimiter(out, frames, limiterOn, hardReset);
            limiterPlaying = true;
            limiterSeq = anchor.seekSeq;
            if (liveLoudness) {
                if (!meterPlaying || meterSeq != anchor.seekSeq) {
                    liveLoudness->discontinuity();
                    meterPlaying = true;
                    meterSeq = anchor.seekSeq;
                }
                liveLoudness->process(out, static_cast<int>(frames));
            }
            playedFrames.fetch_add(frames, std::memory_order_relaxed);
        } else {
            const double t0 = CallbackClockDriver::timelineAt(anchor, framesAt, sampleRate);
            const double msPerFrame = 1000.0 / sampleRate * anchor.rate;
            const std::int64_t wrapAt = driver->wrapOffset();
            bool missing = false;
            if (wrapAt < 0) {
                missing = mixSession(*play, t0, msPerFrame, frames, out);
                if (fadeFrom) missing = mixFade(out, frames, msPerFrame) || missing;
            } else {
                // MD19 step 3: the frames before the wrap from the current
                // session, the frames after it from the wrap session.
                const double endMs = t0 + msPerFrame * static_cast<double>(wrapAt);
                if (wrapAt > 0) missing = mixSession(*play, t0, msPerFrame, wrapAt, out);
                float* after = out + wrapAt * 2;
                const std::int64_t rest = static_cast<std::int64_t>(frames) - wrapAt;
                missing = mixSession(*wrap, driver->command().loopStartMs, msPerFrame, rest, after) || missing;
                loopWraps.fetch_add(1, std::memory_order_relaxed);
                if (!play->plan->state) {
                    fadeFrom = play;
                    heldCurrent = s;
                    fadeFromMs = endMs;
                    fadeDone = 0;
                    missing = mixFade(after, rest, msPerFrame) || missing;
                }
                crossed = wrap;
            }
            if (missing) underruns.fetch_add(1, std::memory_order_relaxed);
            const bool limiterOn = play->plan->masterLimiterEnabled && masterLimiter;
            const bool hardReset = !limiterPlaying || limiterSeq != anchor.seekSeq;
            if (wrapAt >= 0) {
                if (wrapAt > 0) {
                    applyMasterLimiter(out, static_cast<std::size_t>(wrapAt), limiterOn, hardReset);
                }
                if (masterLimiter) {
                    masterLimiter->markLoopBoundary();
                }
                const std::size_t rest = static_cast<std::size_t>(frames) - static_cast<std::size_t>(wrapAt);
                if (rest > 0) {
                    applyMasterLimiter(out + wrapAt * 2, rest, limiterOn, wrapAt == 0 && hardReset);
                }
            } else {
                applyMasterLimiter(out, frames, limiterOn, hardReset);
            }
            limiterPlaying = true;
            limiterSeq = anchor.seekSeq;
            if (liveLoudness) {
                if (!meterPlaying || meterSeq != anchor.seekSeq) {
                    liveLoudness->discontinuity();
                    meterPlaying = true;
                    meterSeq = anchor.seekSeq;
                }
                liveLoudness->process(out, static_cast<int>(frames));
            }
            playedFrames.fetch_add(frames, std::memory_order_relaxed);
        }
        if (!record.empty()) {
            const std::int64_t cap = static_cast<std::int64_t>(record.size() / 2);
            const std::int64_t n = std::min<std::int64_t>(frames, std::max<std::int64_t>(0, cap - framesAt));
            if (n > 0) {
                std::copy(out, out + n * 2, record.begin() + framesAt * 2);
                recordedFrames.store(framesAt + n, std::memory_order_release);
            }
        }
        callbacks.fetch_add(1, std::memory_order_relaxed);
        framesRendered.store(driver->framesRendered(), std::memory_order_relaxed);
        if (sampleRate > 0.0 && frames > 0) {
            const std::int64_t elapsedNs = std::max<std::int64_t>(0, steadyNowNs() - callbackStartNs);
            const std::int64_t deadlineNs =
                static_cast<std::int64_t>(std::llround(static_cast<double>(frames) * 1.0e9 / sampleRate));
            feed.cpu.recordCallback(elapsedNs, deadlineNs);
        }
    }

    void renderShuttle(const AudioAnchor& anchor, std::int64_t at, std::uint32_t frames, float* out) {
        std::fill_n(out, static_cast<std::size_t>(frames) * 2, 0.f);
        std::int64_t copied = 0;
        if (shuttleStamp.load(std::memory_order_acquire) == anchor.commandSeq) {
            const auto end = shuttleWrite.load(std::memory_order_acquire);
            const auto first = shuttleFirst.load(std::memory_order_acquire);
            for (std::uint32_t i = 0; i < frames; ++i) {
                const auto f = at + i;
                if (f < first || f >= end) continue;
                const auto slot = static_cast<std::size_t>(f & (shuttleCapacity - 1)) * 2;
                out[2 * i] = shuttleRing[slot].load(std::memory_order_relaxed);
                out[2 * i + 1] = shuttleRing[slot + 1].load(std::memory_order_relaxed);
                ++copied;
            }
            if (shuttleStamp.load(std::memory_order_acquire) != anchor.commandSeq) {
                std::fill_n(out, static_cast<std::size_t>(frames) * 2, 0.f);
                copied = 0;
            }
        }
        // The block that first finds frames may be partly filled. It still counts as startup, not as an underrun.
        const bool playingSince = shuttleHeard == anchor.commandSeq;
        if (copied < frames) {
            if (playingSince) underruns.fetch_add(1, std::memory_order_relaxed);
            else waitBlocks.fetch_add(1, std::memory_order_relaxed);
        }
        if (copied > 0) shuttleHeard = anchor.commandSeq;
        shuttleFrames.fetch_add(copied, std::memory_order_relaxed);
        shuttleRead.store(ShuttleRead{anchor.commandSeq, at + frames});
    }

    // While paused, plays kScrubMs of the mix from the start of the primed session.
    // Returns true while a scrub burst (including limiter look-ahead drain) is active.
    bool renderScrub(Session* s, float* out, std::uint32_t frames) {
        const std::uint64_t request = scrubRequest.load(std::memory_order_acquire);
        if (request != scrubSeq) {
            scrubSeq = request;
            scrubPos = 0;
        }
        const auto total = static_cast<std::int64_t>(kScrubMs * sampleRate / 1000.0);
        if (!s || scrubSeq == 0 || s->seekSeq.load(std::memory_order_acquire) != scrubSeq ||
            !s->primed.load(std::memory_order_acquire)) {
            return false;
        }
        const MixPlan& plan = *s->plan;
        const std::int64_t drainPad = (plan.masterLimiterEnabled && masterLimiter) ? masterLimiter->latencySamples() : 0;
        if (scrubPos >= total + drainPad) {
            return false;
        }
        if (scrubPos < total) {
            const double msPerFrame = 1000.0 / sampleRate;
            const double t0 = s->startMs + msPerFrame * static_cast<double>(scrubPos);
            const double tEnd = t0 + msPerFrame * frames;
            for (std::size_t i = 0; i < plan.voices.size(); ++i) {
                const VoicePlan& v = plan.voices[i];
                const bool overlaps = !v.silent && tEnd > v.startMs && t0 < v.startMs + v.durationMs;
                s->pcm[i].ring = overlaps ? s->live[i].load(std::memory_order_acquire) : nullptr;
            }
            MixStats st;
            mixBlock(plan, s->pcm.data(), sampleRate, t0, msPerFrame, static_cast<int>(frames), out, st);
            const double ramp = std::max(1.0, kScrubRampMs * sampleRate / 1000.0);
            for (std::uint32_t i = 0; i < frames; ++i) {
                const double at = static_cast<double>(scrubPos + i);
                const double gain = at >= total ? 0.0 : std::min({1.0, (at + 1.0) / ramp, (static_cast<double>(total) - at) / ramp});
                out[2 * i] = static_cast<float>(out[2 * i] * gain);
                out[2 * i + 1] = static_cast<float>(out[2 * i + 1] * gain);
            }
        }
        scrubPos += frames;
        return true;
    }

    static void dataCallback(void* user, float* output, std::uint32_t frames) {
        const auto role = nt::scopedThreadRole(nodetool::ThreadRole::Realtime);
        static_cast<Impl*>(user)->render(output, frames, steadyNowNs());
    }

    static void notificationCallback(void* user, PlaybackDevice::Notification notification) {
        (void)static_cast<Impl*>(user)->onNotification(notification);
    }

    static void overloadCallback(void* user) noexcept {
        static_cast<Impl*>(user)->feed.cpu.recordDeviceUnderrun();
    }

    // Strictly lock-free and allocation-free: PulseAudio dispatches device notifications
    // directly inside its real-time audio data loop. Never acquires any mutex, never
    // queries OS latency, and never writes feed.device; the non-audio worker thread drains
    // notifState and publishes feed.device.
    // The backend can also report a reroute from inside PlaybackDevice::open before start()
    // sets `running`; start() reads latency again after `running` becomes true.
    std::uint64_t onNotification(PlaybackDevice::Notification type) noexcept {
        if (!running.load(std::memory_order_acquire)) {
            return notifState.load(std::memory_order_acquire) >> kNotifSeqShift;
        }
        std::uint64_t cur = notifState.load(std::memory_order_acquire);
        for (;;) {
            const bool isStopped = (cur & kNotifStoppedBit) != 0;
            std::uint64_t next = cur;
            bool changed = false;
            switch (type) {
                case PlaybackDevice::Notification::Rerouted: {
                    // D21 step 3: latency is re-queried on the worker thread; generation bumps.
                    const std::uint64_t gen = (((cur >> kNotifGenShift) & kNotifGenMask) + 1ull) & kNotifGenMask;
                    const std::uint64_t seq = (cur >> kNotifSeqShift) + 1ull;
                    next = kNotifQueryBit | (gen << kNotifGenShift) | (seq << kNotifSeqShift);
                    changed = true;
                    break;
                }
                case PlaybackDevice::Notification::Stopped: {
                    // Device stopped (suspend / lost device): clock falls back to monotonic.
                    const std::uint64_t gen = (cur >> kNotifGenShift) & kNotifGenMask;
                    const std::uint64_t seq = (cur >> kNotifSeqShift) + 1ull;
                    next = (cur & kNotifQueryBit) | kNotifStoppedBit | (gen << kNotifGenShift) | (seq << kNotifSeqShift);
                    changed = true;
                    break;
                }
                case PlaybackDevice::Notification::Started: {
                    // Resume after a prior stop: re-query latency on worker under a new generation.
                    if (isStopped) {
                        const std::uint64_t gen = (((cur >> kNotifGenShift) & kNotifGenMask) + 1ull) & kNotifGenMask;
                        const std::uint64_t seq = (cur >> kNotifSeqShift) + 1ull;
                        next = kNotifQueryBit | (gen << kNotifGenShift) | (seq << kNotifSeqShift);
                        changed = true;
                    }
                    break;
                }
                default:
                    break;
            }
            if (!changed) {
                return cur >> kNotifSeqShift;
            }
            if (notifState.compare_exchange_weak(cur, next, std::memory_order_acq_rel, std::memory_order_acquire)) {
                return next >> kNotifSeqShift;
            }
        }
    }

    // Worker thread only: sole publisher to feed.device while running.
    void drainDevicePublications() {
        const std::uint64_t state = notifState.load(std::memory_order_acquire);
        const std::uint64_t seq = state >> kNotifSeqShift;
        std::uint64_t latSeq = workerLatencySeq;
        int nextPdc = 0;
        int nextLimiter = 0;
        {
            std::lock_guard lock(mutex);
            latSeq = latencyEditSeq;
            nextPdc = pendingPdcLatencyFrames;
            nextLimiter = pendingLimiterLatencyFrames;
        }
        if (seq == workerNotifSeq && latSeq == workerLatencySeq) {
            return;
        }
        bool stopped = deviceStopped.load(std::memory_order_relaxed);
        if (seq != workerNotifSeq) {
            stopped = (state & kNotifStoppedBit) != 0;
            const std::uint64_t gen = (state >> kNotifGenShift) & kNotifGenMask;
            const std::uint64_t genDelta = (gen - workerNotifGen) & kNotifGenMask;
            if ((state & kNotifQueryBit) != 0) {
                const double queried = queryLatency();
                deviceLatencySec.store(queried, std::memory_order_release);
                std::uint64_t expected = state;
                (void)notifState.compare_exchange_strong(expected, state & ~kNotifQueryBit,
                                                         std::memory_order_acq_rel, std::memory_order_acquire);
            }
            if (genDelta > 0) {
                generation.fetch_add(genDelta, std::memory_order_acq_rel);
                workerNotifGen = gen;
            }
            deviceStopped.store(stopped, std::memory_order_release);
            workerNotifSeq = seq;
        }
        if (latSeq != workerLatencySeq) {
            pdcLatencyFrames.store(nextPdc, std::memory_order_release);
            masterLimiterLatencyFrames.store(nextLimiter, std::memory_order_release);
            workerLatencySeq = latSeq;
        }
        updateTotalLatency();
        publishDevice(running.load(std::memory_order_acquire) && !stopped);
        {
            std::lock_guard lock(mutex);
            publishedNotifSeq = workerNotifSeq;
        }
        wake.notify_all();
    }

    // ---- worker ----
    AudioSource* sourceFor(const VoicePlan& v) {
        const std::string key = v.clipId + '\n' + v.mediaPath;
        auto it = sources.find(key);
        if (it != sources.end()) return it->second.get();
        std::string error;
        auto src = AudioSource::open(v.mediaLease ? MediaInput(LeasedInput(v.mediaLease->clone())) : MediaInput(v.mediaPath), static_cast<int>(sampleRate), &error, {}, readStop);
        AudioSource* raw = src.get();
        if (raw) {
            sourcesOpened.fetch_add(1);
            openSources.fetch_add(1);
        } else {
            openFailures.fetch_add(1);
            std::lock_guard lock(failureMutex);
            if (failures.size() < 64) failures.push_back(v.clipId + ": " + v.mediaPath + ": " + error);
        }
        sources.emplace(key, std::move(src));  // a null entry remembers the failure
        return raw;
    }

    // Closes every decoder whose clip has no ring in the current session or
    // the wrap session: its clip has played out or is beyond the lookahead.
    // A later seek opens it again. Also totals the decode errors.
    void evictSources(const Session* current, const Session* wrap) {
        std::set<std::string> wanted;
        for (const Session* keep : {current, wrap}) {
            if (!keep) continue;
            for (std::size_t i = 0; i < keep->plan->voices.size(); ++i) {
                if (keep->rings[i]) {
                    const VoicePlan& v = keep->plan->voices[i];
                    wanted.insert(v.clipId + '\n' + v.mediaPath);
                }
            }
        }
        std::int64_t live = 0;
        for (auto it = sources.begin(); it != sources.end();) {
            if (it->second && !wanted.count(it->first)) {
                evictedDecodeErrors += it->second->decodeErrors();
                it = sources.erase(it);
                openSources.fetch_sub(1);
                sourcesEvicted.fetch_add(1);
                continue;
            }
            if (it->second) live += it->second->decodeErrors();
            ++it;
        }
        decodeErrors.store(evictedDecodeErrors + live);
    }

    std::unique_ptr<Session> buildSession(std::uint64_t seekSeq, double startMs, const Session* previous = nullptr) {
        auto s = std::make_unique<Session>();
        {
            std::lock_guard lock(mutex);
            s->plan = plan;
            s->planVersion = planVersion;
        }
        s->seekSeq.store(seekSeq);
        s->startMs = startMs;
        const std::size_t n = s->plan->voices.size();
        s->rings.resize(n);
        s->live = std::make_unique<std::atomic<PcmRing*>[]>(n);
        for (std::size_t i = 0; i < n; ++i) s->live[i].store(nullptr);
        s->endFrame.assign(n, 0);
        s->failed = std::make_unique<std::atomic<bool>[]>(n);
        for (std::size_t i = 0; i < n; ++i) s->failed[i].store(false);
        s->pcm.assign(n, VoicePcm{.live = true});
        s->shuttlePcm.assign(n, VoicePcm{.live = true});
        s->doneMs.store(startMs);
        if (previous) {
            // Identity plus the affine source mapping, not gain, fades, pan or
            // timeline extent, decides whether buffered PCM can continue.
            std::unordered_map<std::string, std::size_t> byId;
            byId.reserve(previous->plan->voices.size());
            for (std::size_t i = 0; i < previous->plan->voices.size(); ++i) {
                byId.emplace(voiceKey(previous->plan->voices[i]), i);
            }
            for (std::size_t i = 0; i < n; ++i) {
                const VoicePlan& v = s->plan->voices[i];
                if (v.silent) { continue; }
                const auto found = byId.find(voiceKey(v));
                if (found == byId.end()) {
                    continue;
                }
                const auto j = found->second;
                const VoicePlan& old = previous->plan->voices[j];
                if (v.mediaPath != old.mediaPath || v.sourceRate != old.sourceRate ||
                    v.inPointMs - v.startMs * v.sourceRate != old.inPointMs - old.startMs * old.sourceRate) {
                    continue;
                }
                s->rings[i] = previous->rings[j];
                if (s->rings[i]) { ringsRetained.fetch_add(1, std::memory_order_relaxed); }
                s->live[i].store(previous->live[j].load(std::memory_order_acquire));
                s->failed[i].store(previous->failed[j].load(std::memory_order_relaxed));
                // Reserve full max sinc wing so mid-session transport-rate jumps stay covered.
                const std::int64_t margin = static_cast<std::int64_t>(kSincMaxRadius) + 2;
                s->endFrame[i] = static_cast<std::int64_t>(
                    std::ceil(v.sourceFrameAt(v.startMs + v.durationMs, sampleRate))) + margin;
            }
            s->consumed.store(previous->consumed.load(std::memory_order_acquire));
            s->pass = previous->pass;
        }
        sessionCount.fetch_add(1);
        return s;
    }

    // Opens, fills and frees the rings of `s`. Returns true when every voice
    // near the start holds kPrimeMs of PCM (or all it will ever have). While
    // paused it fills only that much, so a scrub of paused seeks decodes
    // little.
    bool fill(Session& s, bool playing) {
        const MixPlan& plan = *s.plan;
        const double nowMs = std::max(s.startMs, s.doneMs.load(std::memory_order_acquire));
        bool primed = true;
        for (std::size_t i = 0; i < plan.voices.size(); ++i) {
            const VoicePlan& v = plan.voices[i];
            const double endMs = v.startMs + v.durationMs;
            if (v.silent || s.failed[i].load(std::memory_order_relaxed)) { continue; }
            if (endMs <= nowMs) {
                // The callback has mixed past this clip and never reads its
                // ring again (a block loads a ring only when it overlaps).
                if (s.rings[i] && s.doneMs.load(std::memory_order_acquire) >= endMs) {
                    s.live[i].store(nullptr, std::memory_order_release);
                    s.rings[i].reset();
                }
                continue;
            }
            if (v.startMs > nowMs + (playing ? kLookaheadMs : kPrimeMs)) continue;
            AudioSource* src = sourceFor(v);
            if (!src) {
                s.failed[i].store(true, std::memory_order_relaxed);
                continue;
            }
            const double transportRate = std::max(1.0, std::abs(feed.command.load().rate));
            const double effectiveSpeed = std::max(1.0, std::abs(v.sourceRate) * transportRate);
            // Reserve full max sinc wing so mid-session transport-rate jumps stay covered.
            const std::int64_t margin = static_cast<std::int64_t>(kSincMaxRadius) + 2;
            if (!s.rings[i]) {
                const double fromMs = std::max(v.startMs, s.startMs);
                const auto first = std::max<std::int64_t>(
                    0, static_cast<std::int64_t>(std::floor(v.sourceFrameAt(fromMs, sampleRate))) - margin);
                const auto cap = static_cast<std::int64_t>(kRingSeconds * sampleRate * effectiveSpeed) + 1024;
                s.rings[i] = std::make_shared<PcmRing>(cap, first);
                s.endFrame[i] = static_cast<std::int64_t>(std::ceil(v.sourceFrameAt(endMs, sampleRate))) + margin;
            }
            PcmRing& ring = *s.rings[i];
            const double minPrimeSpan = std::max(
                kPrimeMs * sampleRate / 1000.0 * std::abs(v.sourceRate) * transportRate,
                static_cast<double>(2 * margin));
            const auto primeFrames = static_cast<std::int64_t>(std::ceil(minPrimeSpan)) + 1024;
            const std::int64_t limit = playing ? s.endFrame[i] : std::min(s.endFrame[i], ring.firstFrame() + primeFrames);
            const double needFrames = std::min(minPrimeSpan, static_cast<double>(s.endFrame[i] - ring.firstFrame()));
            if (ring.writeEnd() < limit && src->position() != ring.writeEnd()) {
                if (!src->seek(ring.writeEnd())) {
                    ring.markEnd(ring.writeEnd());
                    s.failed[i].store(true, std::memory_order_relaxed);
                    s.live[i].store(s.rings[i].get(), std::memory_order_release);
                    continue;
                }
            }
            while (ring.writeEnd() < limit && ring.endFrame() == INT64_MAX) {
                const std::int64_t want = std::min({ring.freeFrames(), kChunkFrames, limit - ring.writeEnd()});
                if (want <= 0) break;
                const std::int64_t got = src->read(chunk.data(), want);
                if (got <= 0) {
                    ring.markEnd(ring.writeEnd());
                    break;
                }
                ring.write(chunk.data(), got);
                if (static_cast<double>(ring.writeEnd() - ring.firstFrame()) >= needFrames - 2.0) {
                    s.live[i].store(s.rings[i].get(), std::memory_order_release);
                }
            }
            // EOF also primes a short source. The callback never sees an
            // empty new ring while its decoder is opening.
            s.live[i].store(s.rings[i].get(), std::memory_order_release);
            // Primed: the voices within kPrimeMs of the start.
            if (v.startMs < s.startMs + kPrimeMs) {
                const bool full = static_cast<double>(ring.writeEnd() - ring.firstFrame()) >= needFrames - 2.0;
                if (!full && ring.endFrame() == INT64_MAX) primed = false;
            }
        }
        return primed;
    }

    // Frees every session that neither slot nor either hazard slot names.
    // The slots are read before the hazards, so a session the callback is
    // about to name has either left its slot (the callback's recheck then
    // fails) or is still named here.
    void retire() {
        Session* current = published.load(std::memory_order_seq_cst);
        Session* wrap = wrapSlot.load(std::memory_order_seq_cst);
        Session* used = inUse.load(std::memory_order_seq_cst);
        Session* usedWrap = inUseWrap.load(std::memory_order_seq_cst);
        std::erase_if(sessions, [&](const std::unique_ptr<Session>& s) {
            const Session* p = s.get();
            return p != current && p != wrap && p != used && p != usedWrap;
        });
    }

    // ---- loop (MD19) ----
    // Takes the wrap session out of its slot unless the callback crossed
    // into it first. Returns true when it did cross: the caller promotes it.
    bool withdrawWrap() {
        Session* w = wrapSlot.load(std::memory_order_seq_cst);
        if (!w) return false;
        int expected = kWrapReady;
        if (w->wrapState.compare_exchange_strong(expected, kWrapWithdrawn, std::memory_order_acq_rel) ||
            expected == kWrapWithdrawn) {
            wrapSlot.store(nullptr, std::memory_order_seq_cst);
            return false;
        }
        return true;
    }

    // MD19 step 5: the wrap session the callback crossed into becomes current.
    Session* promoteWrap() {
        Session* w = wrapSlot.load(std::memory_order_seq_cst);
        published.store(w, std::memory_order_seq_cst);
        wrapSlot.store(nullptr, std::memory_order_seq_cst);
        return w;
    }

    bool wrapClaimed() const {
        const Session* w = wrapSlot.load(std::memory_order_seq_cst);
        return w && w->wrapState.load(std::memory_order_acquire) == kWrapClaimed;
    }

    // Keeps a primed session from the loop start in the second slot while
    // the command loops: builds it, rebuilds it after an edit (retaining
    // its rings) or a changed range, and drops it when the loop ends.
    void maintainWrap(const playback::TransportCommand& cmd, Session*& current) {
        const bool loops = cmd.playing && cmd.rate == 1.0 && !cmd.keepPitch && cmd.loopEndMs > cmd.loopStartMs &&
                           cmd.loopStartMs >= 0.0 && current && current->seekSeq.load() == cmd.seekSeq &&
                           current->primed.load(std::memory_order_acquire);
        Session* w = wrapSlot.load(std::memory_order_seq_cst);
        if (w && w->wrapState.load(std::memory_order_acquire) == kWrapReady) {
            const bool fits = loops && w->seekSeq.load() == current->seekSeq.load() && w->pass == current->pass + 1 &&
                              w->startMs == cmd.loopStartMs;
            if (fits && w->planVersion == current->planVersion) {
                if (!w->primed.load(std::memory_order_acquire) && fill(*w, false)) {
                    w->primed.store(true, std::memory_order_release);
                }
                return;
            }
            // An edit: the wrap session follows it as the current one did,
            // retaining its rings. The old one stays in the slot while the
            // new one primes, so a loop end meanwhile still wraps.
            std::unique_ptr<Session> next = fits ? buildWrap(cmd, *current, w) : nullptr;
            if (withdrawWrap()) {
                // The callback crossed meanwhile. The next pass rebuilds it.
                current = promoteWrap();
                return;
            }
            if (next) installWrap(std::move(next));
            return;
        }
        if (!w && loops) installWrap(buildWrap(cmd, *current, nullptr));
    }

    std::unique_ptr<Session> buildWrap(const playback::TransportCommand& cmd, const Session& current,
                                       const Session* previous) {
        auto w = buildSession(current.seekSeq.load(), cmd.loopStartMs, previous);
        w->pass = current.pass + 1;
        w->primed.store(fill(*w, false), std::memory_order_release);
        return w;
    }

    void installWrap(std::unique_ptr<Session> w) {
        Session* raw = w.get();
        sessions.push_back(std::move(w));
        wrapSlot.store(raw, std::memory_order_seq_cst);
    }

    // Worker thread only. Stack-owned for one synthesis attempt, borrowing the
    // worker-retained session and engine. Its scoped lease ends before either borrow.
    struct ShuttleMixSource : ShuttleSource {
        Impl& engine;
        Session& session;
        MixRenderLease lease;
        ShuttleMixSource(Impl& e, Session& s) : engine(e), session(s), lease(*s.plan) {}
        bool ready() const noexcept override { return static_cast<bool>(lease); }
        void mix(double timelineMs, int frames, float* out) override {
            const double step = 1000. / engine.sampleRate;
            const double end = timelineMs + frames * step;
            const MixPlan& plan = *session.plan;
            bool missing = false;
            for (std::size_t i = 0; i < plan.voices.size(); ++i) {
                const VoicePlan& voice = plan.voices[i];
                const bool overlaps = !voice.silent && end > voice.startMs && timelineMs < voice.startMs + voice.durationMs;
                session.shuttlePcm[i].ring = overlaps ? session.live[i].load(std::memory_order_acquire) : nullptr;
                if (overlaps && !session.shuttlePcm[i].ring && !session.failed[i].load(std::memory_order_relaxed)) missing = true;
            }
            MixStats stats;
            lease.mix(session.shuttlePcm, engine.sampleRate, timelineMs, step,
                      {out,static_cast<std::size_t>(frames)*2}, stats);
            if (stats.underruns > 0 || missing) engine.underruns.fetch_add(1, std::memory_order_relaxed);
            session.doneMs.store(std::max(session.doneMs.load(std::memory_order_relaxed), end), std::memory_order_release);
            session.consumed.store(true, std::memory_order_release);
        }
    };

    void produceShuttle(Session* current) {
        const ScopedDenormalGuard denormalGuard;
        const auto cb = feed.callback.load();
        const auto anchor = cb.cur();
        if (!anchor.playing || !anchor.keepPitch || !shuttleKeepsPitch(anchor.rate) || !current ||
            current != published.load() || current->seekSeq.load() != anchor.seekSeq || !current->primed.load()) return;
        if (shuttleStamp.load(std::memory_order_relaxed) != anchor.commandSeq) {
            shuttleStamp.store(0, std::memory_order_release);
            stretcher->begin(anchor.rate, anchor.timelineMs);
            shuttleWrite.store(0, std::memory_order_relaxed);
            shuttleFirst.store(0, std::memory_order_relaxed);
            shuttleStamp.store(anchor.commandSeq, std::memory_order_release);
        }
        auto write = shuttleWrite.load(std::memory_order_relaxed);
        const auto lead = static_cast<std::int64_t>(sampleRate * std::min(.100, .900 / anchor.rate));
        const auto quantum = std::max<std::int64_t>(1, static_cast<std::int64_t>(sampleRate * .010));
        // Fill the whole lead on each wake. Wakes can be 15.6 ms apart on Windows
        // and further on a loaded macOS, so one quantum per wake falls behind the callback.
        for (;;) {
            const auto readState = shuttleRead.load();
            const auto read = readState.commandSeq == anchor.commandSeq ? readState.frame : 0;
            if (read > write) {
                shuttleSkipped.fetch_add(read - write, std::memory_order_relaxed);
                write = read;
                shuttleFirst.store(read, std::memory_order_release);
                shuttleWrite.store(write, std::memory_order_release);
            }
            const auto n = std::min({quantum, std::int64_t(kShuttleMaxRequestFrames), read + lead - write,
                                     read + shuttleCapacity - write});
            if (n <= 0) return;
            ShuttleMixSource source(*this, *current);
            if (!source.ready()) { return; }
            stretcher->render(source, write, static_cast<int>(n), shuttleOutput.data());
            // Reads that advanced during synthesis simply discard these late frames
            // on their next block. Capacity is measured against the older read,
            // so producing cannot catch and overwrite unread samples.
            for (std::int64_t i = 0; i < n; ++i) {
                const auto slot = static_cast<std::size_t>((write + i) & (shuttleCapacity - 1)) * 2;
                shuttleRing[slot].store(shuttleOutput[2 * i], std::memory_order_relaxed);
                shuttleRing[slot + 1].store(shuttleOutput[2 * i + 1], std::memory_order_relaxed);
            }
            write += n;
            shuttleWrite.store(write, std::memory_order_release);
        }
    }

    std::uint64_t lastScrubArmed = 0;
    std::chrono::steady_clock::time_point lastScrubBuild{};

    // Paused with nothing to fill: the worker sleeps until a new plan, a stop,
    // or the slow poll that catches transport commands (written without a notify).
    static constexpr auto kIdlePoll = std::chrono::milliseconds(10);
    static constexpr auto kBusyPoll = std::chrono::milliseconds(2);

    void workerLoop() {
        bool idle = false;
        bool wasPlaying = false;
        bool wasDeviceStopped = false;
        std::uint64_t seenVersion = 0;
        for (;;) {
            {
                std::unique_lock lock(mutex);
                const auto hasPendingWork = [&] {
                    return stopWorker || planVersion != seenVersion ||
                           (notifState.load(std::memory_order_acquire) >> kNotifSeqShift) != workerNotifSeq ||
                           latencyEditSeq != workerLatencySeq;
                };
                if (idle) {
                    wake.wait_for(lock, kIdlePoll, hasPendingWork);
                } else {
                    wake.wait_for(lock, kBusyPoll, hasPendingWork);
                }
                if (stopWorker) return;
                workerWakes.fetch_add(1, std::memory_order_relaxed);
                seenVersion = planVersion;
            }
            drainDevicePublications();
            const bool nowDeviceStopped = deviceStopped.load(std::memory_order_acquire);
            const playback::TransportCommand cmd = feed.command.load();
            Session* current = published.load();
            const auto now = std::chrono::steady_clock::now();
            const bool scrubWait = cmd.scrub && !cmd.playing && current &&
                std::chrono::duration<double, std::milli>(now - lastScrubBuild).count() < kScrubMs;
            bool armedThisIter = false;
            const auto armIfReady = [&](const std::shared_ptr<const MixPlan>& targetPlan) {
                if (targetPlan) {
                    armMixPlanForPlayback(*targetPlan);
                    armedThisIter = true;
                }
            };
            if (cmd.seekSeq != 0 && !scrubWait && (!current || current->seekSeq.load() != cmd.seekSeq)) {
                if (cmd.scrub && !cmd.playing) lastScrubBuild = now;
                std::uint64_t version = 0;
                {
                    std::lock_guard lock(mutex);
                    version = planVersion;
                }
                if (current && !current->consumed.load() && current->startMs == cmd.seekMs &&
                    current->planVersion == version) {
                    // A play at the paused-seek position reuses its rings.
                    // Arm async processors before exposing seekSeq to the RT callback (G1).
                    if (cmd.playing || cmd.scrub) armIfReady(current->plan);
                    current->seekSeq.store(cmd.seekSeq, std::memory_order_release);
                } else {
                    auto s = buildSession(cmd.seekSeq, cmd.seekMs);
                    const bool sPrimed = fill(*s, cmd.playing);
                    s->primed.store(sPrimed, std::memory_order_release);
                    if (cmd.playing || cmd.scrub) armIfReady(s->plan);
                    current = s.get();
                    sessions.push_back(std::move(s));
                    published.store(current, std::memory_order_seq_cst);
                }
                // The wrap session belongs to the old position. A callback
                // that crossed into it still plays the old seek, which ends
                // in silence as soon as it reads the new command.
                if (Session* w = wrapSlot.exchange(nullptr, std::memory_order_seq_cst)) {
                    int expected = kWrapReady;
                    w->wrapState.compare_exchange_strong(expected, kWrapWithdrawn, std::memory_order_acq_rel);
                }
            }
            if (wrapClaimed()) {
                if (current && wrapSlot.load()->seekSeq.load() == current->seekSeq.load()) {
                    current = promoteWrap();
                } else {
                    wrapSlot.store(nullptr, std::memory_order_seq_cst);  // crossed under an older seek
                }
            }
            std::uint64_t version = 0;
            {
                std::lock_guard lock(mutex);
                version = planVersion;
            }
            if (current && current->planVersion != version) {
                const double liveMs = std::max(current->startMs, current->doneMs.load(std::memory_order_acquire));
                auto replacement = buildSession(current->seekSeq.load(), liveMs, current);
                if (cmd.playing || cmd.scrub) armIfReady(replacement->plan);
                current = replacement.get();
                sessions.push_back(std::move(replacement));
                // Gain/removal edits are visible immediately. Filling a new
                // voice cannot hold up publication or the continuing voices.
                published.store(current, std::memory_order_seq_cst);
            }
            if (!armedThisIter && current && ((cmd.playing && !wasPlaying) || (wasDeviceStopped && !nowDeviceStopped && cmd.playing))) {
                armIfReady(current->plan);
            }
            {
                std::lock_guard lock(mutex);
                publishedPlanVersion = current ? current->planVersion : version;
            }
            drainDevicePublications();
            wake.notify_all();
            if (current && current->plan) {
                serviceMixPlanControl(*current->plan);
                const int livePdc = computeEffectivePlanLatency(*current->plan);
                bool applyLivePdc = false;
                {
                    std::lock_guard lock(mutex);
                    if (latencyEditSeq == workerLatencySeq && planVersion == current->planVersion &&
                        livePdc != pdcLatencyFrames.load(std::memory_order_acquire)) {
                        pdcLatencyFrames.store(livePdc, std::memory_order_release);
                        applyLivePdc = true;
                    }
                }
                if (applyLivePdc) {
                    updateTotalLatency();
                    publishDevice(running.load(std::memory_order_acquire) &&
                                  !deviceStopped.load(std::memory_order_relaxed));
                }
            }
            if (current) {
                const bool primed = fill(*current, cmd.playing);
                if (primed) {
                    if (!current->primed.load(std::memory_order_relaxed) && (cmd.playing || cmd.scrub)) {
                        armIfReady(current->plan);
                    }
                    current->primed.store(true, std::memory_order_release);
                }
            }
            maintainWrap(cmd, current);
            if (current && cmd.scrub && !cmd.playing && cmd.seekSeq == current->seekSeq.load() && cmd.seekSeq != lastScrubArmed &&
                current->primed.load(std::memory_order_acquire)) {
                armIfReady(current->plan);
                lastScrubArmed = cmd.seekSeq;
                scrubRequest.store(cmd.seekSeq, std::memory_order_release);
            }
            produceShuttle(current);
            evictSources(current, wrapSlot.load(std::memory_order_seq_cst));
            retire();
            wasPlaying = cmd.playing;
            wasDeviceStopped = nowDeviceStopped;
            idle = !cmd.playing && (!current || (current->seekSeq.load() == cmd.seekSeq &&
                                                 current->primed.load(std::memory_order_acquire) &&
                                                 !(cmd.scrub && cmd.seekSeq != lastScrubArmed)));
        }
    }
};

AudioEngine::AudioEngine() : m_impl(std::make_unique<Impl>()) {}

AudioEngine::~AudioEngine() {
    stop();
}

playback::AudioClockFeed& AudioEngine::feed() {
    return m_impl->feed;
}

bool AudioEngine::running() const {
    return m_impl->running.load();
}

void AudioEngine::setTimeline(std::shared_ptr<const Timeline> timeline) {
    Impl& d = *m_impl;
    std::uint64_t version = 0;
    bool queued = false;
    std::uint64_t targetSeq = 0;
    {
        std::lock_guard lock(d.planBuildMutex);
        if (d.planBuilder.joinable() && !d.stopPlanBuilder) {
            d.pendingTimeline = std::move(timeline);
            d.planBuildPending = true;
            targetSeq = ++d.pendingSeq;
            queued = true;
        }
    }
    if (queued) {
        d.planBuildWake.notify_all();
        std::unique_lock lock(d.planBuildMutex);
        d.planBuildWake.wait(lock, [&d, targetSeq] {
            return d.stopPlanBuilder || d.completedSeq >= targetSeq;
        });
        version = d.lastPublishedVersion;
    } else {
        version = publishPlan(std::move(timeline));
    }
    std::unique_lock lock(d.mutex);
    // The caller may wait for the worker, never the real-time callback.
    // On return, any callback that starts observes this plan or a newer one.
    d.wake.wait(lock, [&d, version] {
        return !d.running.load() || d.stopWorker || d.publishedPlanVersion >= version;
    });
}

void AudioEngine::setTimelineAsync(std::shared_ptr<const Timeline> timeline) {
    Impl& d = *m_impl;
    bool queued = false;
    {
        std::lock_guard lock(d.planBuildMutex);
        if (d.planBuilder.joinable() && !d.stopPlanBuilder) {
            d.pendingTimeline = std::move(timeline);
            d.planBuildPending = true;
            ++d.pendingSeq;
            queued = true;
        }
    }
    if (queued) {
        d.planBuildWake.notify_all();
    } else {
        publishPlan(std::move(timeline));
    }
}

std::uint64_t AudioEngine::publishPlan(std::shared_ptr<const Timeline> timeline) {
    Impl& d=*m_impl;
    std::shared_ptr<const MixPlan> previous;
    std::shared_ptr<const Timeline> document;
    {
        std::lock_guard lock(d.mutex); previous=d.plan; document=d.controlTimeline;
    }
    std::shared_ptr<MixPlan> plan;
    if (timeline && document && previous->state && onlyMixerAutomationChanged(*document,*timeline)) {
        // Old and new sessions share the same DSP and prepared scratch buffers.
        // The engine's active renderer continues them serially. No control-thread prepare/reset occurs.
        plan=std::make_shared<MixPlan>(*previous);
        automation::refreshMixerAutomation(*timeline,*plan);
        applyMixPlanStage("automationMeters",*timeline,*plan);
    } else if (timeline && document && previous->state && applyInPlaceEffectBypass(*document,*timeline,*previous)) {
        // Bypass toggled in place on live processors so PDC delay lines crossfade smoothly without reset.
        plan=std::make_shared<MixPlan>(*previous);
    } else {
        plan=std::make_shared<MixPlan>(
            timeline ? buildMixPlan(*timeline, RenderMode::Live, d.sampleRate, d.devicePeriodFrames) : MixPlan{});
        prepareMixPlan(*plan,d.sampleRate,d.devicePeriodFrames);
        d.planBuilds.fetch_add(1);
    }
    armMixPlanForPlayback(*plan);
    const int nextPdcLatency = computeEffectivePlanLatency(*plan);
    const int nextLimiterLatency = plan->masterLimiterEnabled
        ? MasterLimiter::latencyFramesForRate(d.sampleRate) : 0;
    std::uint64_t version = 0;
    {
        std::lock_guard lock(d.mutex);
        d.controlTimeline=std::move(timeline);
        d.plan=std::move(plan);
        d.pendingPdcLatencyFrames = nextPdcLatency;
        d.pendingLimiterLatencyFrames = nextLimiterLatency;
        ++d.latencyEditSeq;
        version = ++d.planVersion;
        d.wake.notify_all();
    }
    return version;
}

bool AudioEngine::start(const Options& options, std::string* error) {
    Impl& d = *m_impl;
    if (d.running.load()) return true;
    d.options = options;
    d.pendingSimulatedLatencySec.store(options.simulatedLatencySec, std::memory_order_release);
    d.notifState.store(0, std::memory_order_release);
    d.workerNotifSeq = 0;
    d.workerNotifGen = 0;
    d.workerLatencySeq = 0;
    d.publishedNotifSeq = 0;
    {
        std::lock_guard lock(d.mutex);
        d.latencyEditSeq = 0;
    }
    d.deviceStopped.store(false, std::memory_order_release);
    d.feed.cpu.reset();
    const auto fail = [&](const std::string& why) {
        if (error) *error = why;
        stop();
        return false;
    };
    const bool manual = options.backend == Backend::Manual;
    d.selectedDevice = false;
    if (manual) {
        d.sampleRate = options.sampleRate > 0 ? options.sampleRate : kDefaultMixRate;
        d.devicePeriodFrames = options.periodFrames > 0 ? options.periodFrames : kMixBlockFrames;
    } else {
        PlaybackDevice::Config config;
        config.backend = options.backend == Backend::Null ? PlaybackDevice::Backend::Null : PlaybackDevice::Backend::System;
        config.sampleRate = options.sampleRate;
        config.periodFrames = options.periodFrames;
        config.channels = 2;
        PlaybackDevice::Selector select;
        if (hasOutputDeviceProvider()) {
            select = [](std::span<const std::string> names) { return selectedOutputDevice(names); };
        }
        std::string why;
        // stop() joins the worker and closes the device before destroying d.
        d.device = PlaybackDevice::open(
            config, {&Impl::dataCallback, &Impl::notificationCallback, &d, &Impl::overloadCallback}, select, &why);
        if (!d.device) return fail(why);
        d.selectedDevice = d.device->selectedDevice();
        d.sampleRate = d.device->sampleRate();
        const int internalPeriod = d.device->periodFrames();
        d.devicePeriodFrames = internalPeriod > 0 ? internalPeriod : std::max(64, options.periodFrames);
    }
    prepareMixPlan(*d.plan, d.sampleRate, d.devicePeriodFrames);
    armMixPlanForPlayback(*d.plan);
    // Prepare meters and limiter before the callback starts.
    d.liveLoudness.reset();
    d.meterPlaying = false;
    if (options.loudness) {
        d.liveLoudness = std::make_unique<LiveLoudness>(*options.loudness);
        d.liveLoudness->prepare(d.sampleRate);
    }
    d.masterLimiter = std::make_unique<MasterLimiter>();
    d.masterLimiter->prepare(d.sampleRate);
    d.limiterPlaying = false;
    d.limiterSeq = 0;
    d.scrubLimiterSeq = 0;
    d.scrubMeterSeq = 0;
    d.backendName = manual ? "manual" : d.device->backendName();
    d.deviceName = manual ? "manual" : d.device->deviceName();
    const double initialDevLatency = d.queryLatency();
    const int initialPdc = planLatencySamples(*d.plan);
    const int initialLimiter = d.plan->masterLimiterEnabled ? d.masterLimiter->latencySamples() : 0;
    d.pdcLatencyFrames.store(initialPdc, std::memory_order_release);
    d.masterLimiterLatencyFrames.store(initialLimiter, std::memory_order_release);
    {
        std::lock_guard lock(d.mutex);
        d.pendingPdcLatencyFrames = initialPdc;
        d.pendingLimiterLatencyFrames = initialLimiter;
    }
    d.deviceLatencySec.store(initialDevLatency, std::memory_order_release);
    d.updateTotalLatency();
    d.driver = std::make_unique<CallbackClockDriver>(d.feed);
    d.shuttleStamp.store(0);
    d.shuttleRead.store(Impl::ShuttleRead{});
    d.shuttleHeard = 0;
    d.shuttleCapacity = 1;
    while (d.shuttleCapacity < static_cast<std::int64_t>(d.sampleRate)) d.shuttleCapacity *= 2;
    d.shuttleRing = std::make_unique<std::atomic<float>[]>(static_cast<std::size_t>(d.shuttleCapacity) * 2);
    d.stretcher = std::make_unique<ShuttleStretcher>(d.sampleRate);
    d.shuttleOutput.resize(kShuttleMaxRequestFrames * 2);
    if (options.recordSeconds > 0.0) {
        d.record.assign(static_cast<std::size_t>(options.recordSeconds * d.sampleRate) * 2, 0.0f);
    }
    // The loop fade's scratch: only the callback touches it, at most
    // fadeFrames frames per block.
    d.fadeFrames = std::max<std::int64_t>(1, std::llround(kLoopFadeMs * d.sampleRate / 1000.0));
    d.fadeScratch.assign(static_cast<std::size_t>(d.fadeFrames) * 2, 0.0f);
    d.crossed = nullptr;
    d.fadeFrom = nullptr;
    d.heldCurrent = nullptr;
    // Publish initial DeviceInfo before starting worker or device so the worker
    // is the sole writer to feed.device for the entire running lifetime.
    // Re-read latency after `running` becomes true so a reroute that arrived
    // during open() is covered and any later reroute is handled by onNotification.
    d.running.store(true, std::memory_order_release);
    d.deviceLatencySec.store(d.queryLatency(), std::memory_order_release);
    d.updateTotalLatency();
    d.generation.fetch_add(1, std::memory_order_acq_rel);
    d.publishDevice(true);
    {
        std::lock_guard lock(d.mutex);
        d.stopWorker = false;
    }
    {
        std::lock_guard lock(d.planBuildMutex);
        d.stopPlanBuilder = false;
        d.planBuildPending = false;
        d.pendingTimeline.reset();
    }
    d.planBuilder = std::jthread([this]() {
        Impl& impl = *m_impl;
        for (;;) {
            std::shared_ptr<const Timeline> next;
            std::uint64_t seq = 0;
            {
                std::unique_lock lock(impl.planBuildMutex);
                impl.planBuildWake.wait(lock, [&impl] {
                    return impl.stopPlanBuilder || impl.planBuildPending;
                });
                if (impl.stopPlanBuilder) { return; }
                next = std::move(impl.pendingTimeline);
                impl.planBuildPending = false;
                seq = impl.pendingSeq;
            }
            const auto version = publishPlan(std::move(next));
            {
                std::lock_guard lock(impl.planBuildMutex);
                impl.lastPublishedVersion = version;
                impl.completedSeq = seq;
            }
            impl.planBuildWake.notify_all();
        }
    });
    d.worker = std::jthread([&d](std::stop_token stop) {
        d.readStop = stop;
        d.workerLoop();
    });
    if (!manual && !d.device->start()) return fail("cannot start the audio device");
    return true;
}

void AudioEngine::renderManual(std::span<float> out, std::int64_t hostNs) {
    Impl& d = *m_impl;
    if (d.options.backend != Backend::Manual || !d.running.load()) return;
    d.render(out.data(), static_cast<std::uint32_t>(out.size() / 2), hostNs);
}

void AudioEngine::stop() {
    Impl& d = *m_impl;
    if (d.planBuilder.joinable()) {
        {
            std::lock_guard lock(d.planBuildMutex);
            d.stopPlanBuilder = true;
            d.planBuildPending = false;
            d.pendingTimeline.reset();
        }
        d.planBuildWake.notify_all();
        d.planBuilder.join();
    }
    const bool wasRunning = d.running.exchange(false);
    d.wake.notify_all();
    if (d.worker.joinable()) {
        {
            std::lock_guard lock(d.mutex);
            d.stopWorker = true;
        }
        d.wake.notify_all();
        d.worker.request_stop();
        d.worker.join();
    }
    // The worker may query latency, so keep the device alive until it joins.
    if (d.device) {
        d.device->close();
        d.device.reset();
    }
    // Device and worker are both joined; no other writer to feed.device exists.
    if (wasRunning) d.publishDevice(false);
    d.pdcLatencyFrames.store(0, std::memory_order_release);
    d.masterLimiterLatencyFrames.store(0, std::memory_order_release);
    {
        std::lock_guard lock(d.mutex);
        d.pendingPdcLatencyFrames = 0;
        d.pendingLimiterLatencyFrames = 0;
    }
    d.published.store(nullptr);
    d.inUse.store(nullptr);
    d.wrapSlot.store(nullptr);
    d.inUseWrap.store(nullptr);
    d.crossed = nullptr;
    d.fadeFrom = nullptr;
    d.heldCurrent = nullptr;
    d.sessions.clear();
    d.stretcher.reset();
    d.shuttleRing.reset();
    d.shuttleOutput.clear();
    d.sources.clear();
    // The device is stopped, so the callback no longer reads the meter or limiter.
    d.liveLoudness.reset();
    d.masterLimiter.reset();
}

void AudioEngine::simulateDeviceChange(double latencySec) {
    Impl& d = *m_impl;
    if (d.options.backend == Backend::System) return;
    d.pendingSimulatedLatencySec.store(latencySec, std::memory_order_release);
    const std::uint64_t targetSeq = d.onNotification(PlaybackDevice::Notification::Rerouted);
    std::unique_lock lock(d.mutex);
    d.wake.notify_all();
    d.wake.wait(lock, [&d, targetSeq] {
        return !d.running.load(std::memory_order_acquire) || d.stopWorker || d.publishedNotifSeq >= targetSeq;
    });
}

void AudioEngine::simulateDeviceNotification(bool started) {
    Impl& d = *m_impl;
    if (d.options.backend == Backend::System) return;
    const std::uint64_t targetSeq = d.onNotification(
        started ? PlaybackDevice::Notification::Started : PlaybackDevice::Notification::Stopped);
    std::unique_lock lock(d.mutex);
    d.wake.notify_all();
    d.wake.wait(lock, [&d, targetSeq] {
        return !d.running.load(std::memory_order_acquire) || d.stopWorker || d.publishedNotifSeq >= targetSeq;
    });
}

void AudioEngine::simulateDeviceNotificationAsync(bool started) noexcept {
    Impl& d = *m_impl;
    if (d.options.backend == Backend::System) return;
    (void)d.onNotification(started ? PlaybackDevice::Notification::Started : PlaybackDevice::Notification::Stopped);
}

AudioEngine::Stats AudioEngine::stats() const {
    const Impl& d = *m_impl;
    Stats s;
    s.shuttleFrames = d.shuttleFrames.load();
    s.shuttleSkipped = d.shuttleSkipped.load();
    s.callbacks = d.callbacks.load();
    s.framesRendered = d.framesRendered.load();
    s.underruns = d.underruns.load();
    s.waitBlocks = d.waitBlocks.load();
    s.playedFrames = d.playedFrames.load();
    s.lateStarts = d.lateStarts.load();
    s.loopWraps = d.loopWraps.load();
    s.loopMisses = d.loopMisses.load();
    s.lastPlayStartMs = d.lastPlayStartMs.load();
    s.sampleRate = d.sampleRate;
    s.outputLatencySec = d.latencySec.load(std::memory_order_acquire);
    s.pdcLatencyFrames = d.pdcLatencyFrames.load(std::memory_order_acquire);
    s.masterLimiterLatencyFrames = d.masterLimiterLatencyFrames.load(std::memory_order_acquire);
    s.generation = d.generation.load();
    s.sessions = d.sessionCount.load();
    s.planBuilds = d.planBuilds.load();
    s.workerWakes = d.workerWakes.load();
    s.ringsRetained = d.ringsRetained.load();
    s.backend = d.backendName;
    s.deviceName = d.deviceName;
    s.selectedDevice = d.selectedDevice;
    {
        std::lock_guard lock(d.factsMutex);
        s.coreAudio = d.coreAudio;
    }
    s.openFailures = d.openFailures.load();
    s.decodeErrors = d.decodeErrors.load();
    s.openSources = d.openSources.load();
    s.sourcesOpened = d.sourcesOpened.load();
    s.sourcesEvicted = d.sourcesEvicted.load();
    {
        std::lock_guard lock(const_cast<Impl&>(d).failureMutex);
        s.failures = d.failures;
    }
    return s;
}

std::vector<float> AudioEngine::recording() const {
    const Impl& d = *m_impl;
    const std::int64_t n = d.recordedFrames.load(std::memory_order_acquire);
    return std::vector<float>(d.record.begin(), d.record.begin() + n * 2);
}

std::vector<float> renderOffline(const Timeline& timeline, int sampleRate, double startMs, double durationMs,
                                 std::vector<std::string>* report, std::function<bool()> cancelled) {
    const ScopedDenormalGuard denormalGuard;
    const auto interrupted = [&] { return cancelled && cancelled(); };
    if (interrupted()) return {};
    const MixPlan plan = buildMixPlan(timeline, RenderMode::Offline);
    prepareMixPlan(plan, sampleRate);
    reprobeMixPlanLatency(plan, sampleRate);
    if (plan.offlineStatus && plan.offlineStatus->failed()) {
        if (report) report->push_back(plan.offlineStatus->message());
        return {};
    }
    const double sr = sampleRate;
    const auto total = static_cast<std::int64_t>(std::llround(durationMs * sr / 1000.0));
    MasterLimiter limiter;
    const bool limiterOn = plan.masterLimiterEnabled;
    if (limiterOn) {
        limiter.prepare(sr);
    }
    const std::int64_t pdcLatency = planLatencySamples(plan);
    const std::int64_t limiterLatency = limiterOn ? limiter.latencySamples() : 0;
    const std::int64_t totalLatency = pdcLatency + limiterLatency;
    const double latencyMs = static_cast<double>(totalLatency) * 1000.0 / sr;

    std::vector<std::vector<float>> spans(plan.voices.size());
    std::vector<VoicePcm> pcm(plan.voices.size());
    for (std::size_t i = 0; i < plan.voices.size(); ++i) {
        if (interrupted()) return {};
        const VoicePlan& v = plan.voices[i];
        const double from = std::max(v.startMs, startMs);
        const double to = std::min(v.startMs + v.durationMs, startMs + durationMs + latencyMs);
        if (v.silent || to <= from) { continue; }
        std::string error;
        auto src = AudioSource::open(v.mediaLease ? MediaInput(LeasedInput(v.mediaLease->clone())) : MediaInput(v.mediaPath), sampleRate, &error, cancelled);
        if (!src) {
            if (report) report->push_back(v.clipId + ": " + error);
            continue;
        }
        const std::int64_t margin = static_cast<std::int64_t>(sincRadiusForRate(v.sourceRate)) + 2;
        const auto first = std::max<std::int64_t>(0, static_cast<std::int64_t>(std::floor(v.sourceFrameAt(from, sr))) - margin);
        const auto last = static_cast<std::int64_t>(std::ceil(v.sourceFrameAt(to, sr))) + margin;
        spans[i].resize(static_cast<std::size_t>(std::max<std::int64_t>(0, last - first)) * 2);
        if (!src->seek(first)) {
            if (report) report->push_back(v.clipId + ": cannot seek audio source");
            continue;
        }
        const std::int64_t errorsBefore = src->decodeErrors();
        const std::int64_t got = src->read(spans[i].data(), last - first);
        if (interrupted()) return {};
        if (src->decodeErrors() != errorsBefore) {
            if (report) report->push_back(v.clipId + ": audio decoding failed");
            continue;
        }
        pcm[i].linear = spans[i].data();
        pcm[i].linearFirst = first;
        pcm[i].linearCount = got;
    }
    if (interrupted()) return {};
    std::vector<float> out(static_cast<std::size_t>(total) * 2, 0.0f);
    MixStats stats;
    const std::int64_t block = 4096;
    const std::int64_t renderTotal = total + totalLatency;
    std::vector<float> scratch(static_cast<std::size_t>(block) * 2, 0.0f);
    for (std::int64_t at = 0; at < renderTotal; at += block) {
        if (interrupted()) return {};
        const int n = static_cast<int>(std::min(block, renderTotal - at));
        const auto sampleSpan = std::span<float>(scratch.data(), static_cast<std::size_t>(n) * 2);
        mixBlock(plan, pcm.data(), sr, startMs + static_cast<double>(at) * 1000.0 / sr, 1000.0 / sr, n,
                 sampleSpan.data(), stats);
        if (plan.offlineStatus && plan.offlineStatus->failed()) {
            if (report) report->push_back(plan.offlineStatus->message());
            return {};
        }
        serviceMixPlanControl(plan);
        if (limiterOn) {
            limiter.process(sampleSpan);
        }
        const std::int64_t from = std::max<std::int64_t>(0, totalLatency - at);
        const std::int64_t dest = std::max<std::int64_t>(0, at - totalLatency);
        const std::int64_t count = std::min<std::int64_t>(n - from, total - dest);
        if (count > 0) {
            std::copy_n(scratch.data() + from * 2, static_cast<std::size_t>(count) * 2, out.data() + dest * 2);
        }
    }
    return out;
}

}  // namespace nt::audio
