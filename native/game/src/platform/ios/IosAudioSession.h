#pragma once
// Thread affinity: thread-safe (all mutable audio session state is guarded by
// mutex_; AVAudioSession notifications may arrive from OS notification threads).

#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>

namespace nodetool::game::platform::ios {

enum class AudioSessionState : std::uint8_t {
  Inactive = 0,
  Active = 1,
  Interrupted = 2,
  Suspended = 3,
};

struct AudioSessionTelemetry {
  AudioSessionState state = AudioSessionState::Inactive;
  std::uint32_t activeStreamCount = 0;
  std::uint64_t streamGeneration = 0;
  std::uint64_t interruptionCount = 0;
  std::uint64_t resumeCount = 0;
  std::uint64_t routeChangeCount = 0;
  bool audioFocusHeld = false;
  bool suspended = false;
  bool interrupted = false;

  bool operator==(const AudioSessionTelemetry &) const = default;
};

struct AudioStreamCallbacks {
  // Called when transitioning from 0 -> 1 active audio stream. Return false on failure.
  // Must not re-enter IosAudioSession.
  std::function<bool()> onStartStream;
  // Called when transitioning from 1 -> 0 active audio streams.
  // Must not re-enter IosAudioSession.
  std::function<void()> onStopStream;
};

class IosAudioSession;

// RAII handle owning AVAudioSession NSNotificationCenter observers on iOS.
// Thread affinity: created and destroyed on the owning host thread; observer
// callbacks synchronize through a weak/mutex-guarded target.
class IosAudioNotificationBridge {
public:
  virtual ~IosAudioNotificationBridge() = default;
};

std::unique_ptr<IosAudioNotificationBridge>
createIosAudioNotificationBridge(IosAudioSession &session);

// Creates AVAudioSession-backed stream activation/deactivation callbacks on iOS.
// Outside iOS, returns empty callbacks so hosts without an audio backend report inactive.
AudioStreamCallbacks createIosSystemAudioCallbacks();

// Thread affinity: thread-safe (all mutable state guarded by mutex_).
class IosAudioSession {
public:
  explicit IosAudioSession(AudioStreamCallbacks callbacks = {});
  ~IosAudioSession();

  IosAudioSession(const IosAudioSession &) = delete;
  IosAudioSession &operator=(const IosAudioSession &) = delete;

  // Attaches / detaches AVAudioSession interruption & route-change observers on iOS.
  void attachSystemNotifications();
  void detachSystemNotifications();

  // Requests audio playback focus and starts at most one audio stream.
  // Idempotent: repeated calls while active never create duplicate streams.
  bool activate();

  // Releases audio focus and stops the active stream if running.
  void deactivate();

  // Called on AVAudioSessionInterruptionTypeBegan (phone call, Siri, alarm).
  void onInterruptionBegan();

  // Called on AVAudioSessionInterruptionTypeEnded.
  void onInterruptionEnded(bool shouldResume);

  // Called on AVAudioSessionRouteChangeNotification (e.g. headphones unplugged).
  void onRouteChange(bool outputUnavailable);

  // App lifecycle hooks.
  void onSuspend();
  void onResume(bool allowRestoreAudio = true);

  AudioSessionTelemetry telemetry() const;
  bool isAudioActive() const;
  std::uint32_t activeStreamCount() const;

private:
  bool startStreamLocked();
  void stopStreamLocked();

  mutable std::mutex mutex_;
  AudioStreamCallbacks callbacks_;
  std::unique_ptr<IosAudioNotificationBridge> systemBridge_;

  AudioSessionState state_ = AudioSessionState::Inactive;
  std::uint32_t activeStreamCount_ = 0;
  std::uint64_t streamGeneration_ = 0;
  std::uint64_t interruptionCount_ = 0;
  std::uint64_t resumeCount_ = 0;
  std::uint64_t routeChangeCount_ = 0;
  bool wantsPlayback_ = false;
  bool audioFocusHeld_ = false;
  bool suspended_ = false;
  bool interrupted_ = false;
  bool resumeBlockedByInterruption_ = false;
};

} // namespace nodetool::game::platform::ios
