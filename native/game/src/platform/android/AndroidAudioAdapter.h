#pragma once
// Thread affinity: thread-safe. All public methods synchronize via `mutex_`
// so Android's AudioManager focus listener thread, UI lifecycle thread, and
// simulation thread can update and inspect audio focus without races or
// duplicate audio streams.

#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>

namespace nodetool::game::platform::android {

// Matches android.media.AudioManager AUDIOFOCUS_* constants.
enum class AudioFocusChange : std::int32_t {
  Gain = 1,                    // AUDIOFOCUS_GAIN
  Loss = -1,                   // AUDIOFOCUS_LOSS
  LossTransient = -2,          // AUDIOFOCUS_LOSS_TRANSIENT
  LossTransientCanDuck = -3,   // AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK
};

enum class AudioFocusState : std::uint8_t {
  Released = 0,
  Gained = 1,
  Ducked = 2,
  LostTransient = 3,
  LostPermanent = 4,
};

// Abstract RAII audio output stream handle owned uniquely by AndroidAudioAdapter.
// Implementations (AAudio/Oboe on Android or mock streams on host) must close and
// release their native audio handle in ~IAudioOutputStream().
// Thread affinity: owned and destroyed under AndroidAudioAdapter::mutex_.
class IAudioOutputStream {
public:
  virtual ~IAudioOutputStream() = default;
  virtual void setGain(float linearGain) noexcept = 0;
  virtual bool isRunning() const noexcept = 0;
};

struct AndroidAudioState {
  AudioFocusState focusState = AudioFocusState::Released;
  bool foreground = false;
  bool playbackWanted = false;
  bool streamOpen = false;
  float outputGain = 0.0f;
  std::uint64_t streamGeneration = 0;
  std::uint64_t totalStreamsOpened = 0;
  std::uint64_t totalStreamsClosed = 0;
  std::size_t activeStreamCount = 0;
};

// Thread affinity: thread-safe (synchronized via `mutex_`).
class AndroidAudioAdapter {
public:
  using StreamFactory = std::function<std::unique_ptr<IAudioOutputStream>(std::uint32_t sampleRate)>;
  using FocusRequestCallback = std::function<bool(bool requestFocus)>;

  static constexpr float kFullGain = 1.0f;
  static constexpr float kDuckedGain = 0.25f;

  explicit AndroidAudioAdapter(std::uint32_t sampleRate = 48000, StreamFactory streamFactory = {},
                               FocusRequestCallback focusCallback = {});
  ~AndroidAudioAdapter();

  AndroidAudioAdapter(const AndroidAudioAdapter &) = delete;
  AndroidAudioAdapter &operator=(const AndroidAudioAdapter &) = delete;

  // Enable/disable game audio output (e.g. when a session starts or user mutes/unmutes).
  void setPlaybackWanted(bool wanted);

  // Lifecycle hooks called by AndroidPlatformAdapter.
  // onSuspend releases audio focus and tears down any live output stream immediately.
  void onSuspend();
  // onResume re-requests audio focus if playback is wanted and allowed; opens at most one stream.
  void onResume(bool allowAutoFocusRestore = true);

  // Android AudioManager.OnAudioFocusChangeListener callback ingress.
  void onAudioFocusChanged(AudioFocusChange change);

  // Explicitly request focus again (e.g. after user taps to resume following AUDIOFOCUS_LOSS).
  bool requestAudioFocus();

  AndroidAudioState state() const;

private:
  void closeStreamLocked();
  void ensureStreamStateLocked();
  float computeGainLocked() const noexcept;

  mutable std::mutex mutex_; // Guards all audio focus state and owned stream lifetime.
  std::uint32_t sampleRate_ = 48000;
  StreamFactory streamFactory_;
  FocusRequestCallback focusCallback_;

  AudioFocusState focusState_ = AudioFocusState::Released;
  bool foreground_ = false;
  bool playbackWanted_ = false;
  bool lostPermanently_ = false;
  bool autoFocusRestoreAllowed_ = true;

  std::unique_ptr<IAudioOutputStream> activeStream_;
  std::uint64_t streamGeneration_ = 0;
  std::uint64_t totalStreamsOpened_ = 0;
  std::uint64_t totalStreamsClosed_ = 0;
};

} // namespace nodetool::game::platform::android
