#include "platform/android/AndroidAudioAdapter.h"

#include <algorithm>
#include <utility>

namespace nodetool::game::platform::android {

namespace {

// Default null stream used on host tests or when no native AAudio/Oboe backend is attached.
// Thread affinity: owned and accessed exclusively under AndroidAudioAdapter::mutex_.
class NullAudioOutputStream final : public IAudioOutputStream {
public:
  explicit NullAudioOutputStream(std::uint32_t sampleRate) : sampleRate_(sampleRate) {
    (void)sampleRate_;
  }
  void setGain(float linearGain) noexcept override {
    gain_ = std::clamp(linearGain, 0.0f, 1.0f);
  }
  bool isRunning() const noexcept override { return running_; }

private:
  std::uint32_t sampleRate_ = 48000;
  float gain_ = 0.0f;
  bool running_ = true;
};

} // namespace

AndroidAudioAdapter::AndroidAudioAdapter(std::uint32_t sampleRate, StreamFactory streamFactory,
                                         FocusRequestCallback focusCallback)
    : sampleRate_(sampleRate == 0 ? 48000 : sampleRate), streamFactory_(std::move(streamFactory)),
      focusCallback_(std::move(focusCallback)) {}

AndroidAudioAdapter::~AndroidAudioAdapter() {
  std::scoped_lock lock(mutex_);
  closeStreamLocked();
  if (focusState_ != AudioFocusState::Released && focusCallback_) {
    focusCallback_(false);
  }
  focusState_ = AudioFocusState::Released;
  foreground_ = false;
}

void AndroidAudioAdapter::setPlaybackWanted(bool wanted) {
  std::scoped_lock lock(mutex_);
  playbackWanted_ = wanted;
  if (!playbackWanted_) {
    closeStreamLocked();
    if (focusState_ != AudioFocusState::Released) {
      if (focusCallback_) {
        focusCallback_(false);
      }
      focusState_ = AudioFocusState::Released;
    }
    return;
  }
  if (foreground_ && autoFocusRestoreAllowed_ && focusState_ == AudioFocusState::Released &&
      !lostPermanently_) {
    const bool granted = focusCallback_ ? focusCallback_(true) : true;
    focusState_ = granted ? AudioFocusState::Gained : AudioFocusState::LostTransient;
  }
  ensureStreamStateLocked();
}

void AndroidAudioAdapter::onSuspend() {
  std::scoped_lock lock(mutex_);
  foreground_ = false;
  autoFocusRestoreAllowed_ = true;
  closeStreamLocked();
  if (focusState_ != AudioFocusState::Released) {
    if (focusCallback_) {
      focusCallback_(false);
    }
    focusState_ = AudioFocusState::Released;
  }
}

void AndroidAudioAdapter::onResume(bool allowAutoFocusRestore) {
  std::scoped_lock lock(mutex_);
  foreground_ = true;
  autoFocusRestoreAllowed_ = allowAutoFocusRestore;
  if (!playbackWanted_) {
    closeStreamLocked();
    return;
  }
  if (allowAutoFocusRestore && !lostPermanently_ && focusState_ != AudioFocusState::Gained &&
      focusState_ != AudioFocusState::Ducked) {
    const bool granted = focusCallback_ ? focusCallback_(true) : true;
    focusState_ = granted ? AudioFocusState::Gained : AudioFocusState::LostTransient;
  }
  ensureStreamStateLocked();
}

void AndroidAudioAdapter::onAudioFocusChanged(AudioFocusChange change) {
  std::scoped_lock lock(mutex_);
  switch (change) {
  case AudioFocusChange::Gain:
    lostPermanently_ = false;
    focusState_ = AudioFocusState::Gained;
    ensureStreamStateLocked();
    break;
  case AudioFocusChange::LossTransientCanDuck:
    focusState_ = AudioFocusState::Ducked;
    ensureStreamStateLocked();
    break;
  case AudioFocusChange::LossTransient:
    focusState_ = AudioFocusState::LostTransient;
    closeStreamLocked();
    break;
  case AudioFocusChange::Loss:
    lostPermanently_ = true;
    focusState_ = AudioFocusState::LostPermanent;
    closeStreamLocked();
    break;
  }
}

bool AndroidAudioAdapter::requestAudioFocus() {
  std::scoped_lock lock(mutex_);
  lostPermanently_ = false;
  if (!foreground_) {
    return false;
  }
  const bool granted = focusCallback_ ? focusCallback_(true) : true;
  focusState_ = granted ? AudioFocusState::Gained : AudioFocusState::LostTransient;
  ensureStreamStateLocked();
  return granted;
}

float AndroidAudioAdapter::computeGainLocked() const noexcept {
  if (!foreground_ || !playbackWanted_) {
    return 0.0f;
  }
  switch (focusState_) {
  case AudioFocusState::Gained:
    return kFullGain;
  case AudioFocusState::Ducked:
    return kDuckedGain;
  case AudioFocusState::Released:
  case AudioFocusState::LostTransient:
  case AudioFocusState::LostPermanent:
    return 0.0f;
  }
  return 0.0f;
}

void AndroidAudioAdapter::closeStreamLocked() {
  if (activeStream_) {
    activeStream_->setGain(0.0f);
    activeStream_.reset();
    ++totalStreamsClosed_;
  }
}

void AndroidAudioAdapter::ensureStreamStateLocked() {
  const bool shouldBeOpen = foreground_ && playbackWanted_ &&
                            (focusState_ == AudioFocusState::Gained ||
                             focusState_ == AudioFocusState::Ducked);
  if (!shouldBeOpen) {
    closeStreamLocked();
    return;
  }
  // Never create a second stream if one is already open.
  if (!activeStream_) {
    if (streamFactory_) {
      activeStream_ = streamFactory_(sampleRate_);
    } else {
      activeStream_ = std::make_unique<NullAudioOutputStream>(sampleRate_);
    }
    if (activeStream_) {
      ++streamGeneration_;
      ++totalStreamsOpened_;
    }
  }
  if (activeStream_) {
    activeStream_->setGain(computeGainLocked());
  }
}

AndroidAudioState AndroidAudioAdapter::state() const {
  std::scoped_lock lock(mutex_);
  AndroidAudioState out;
  out.focusState = focusState_;
  out.foreground = foreground_;
  out.playbackWanted = playbackWanted_;
  out.streamOpen = activeStream_ != nullptr && activeStream_->isRunning();
  out.outputGain = computeGainLocked();
  out.streamGeneration = streamGeneration_;
  out.totalStreamsOpened = totalStreamsOpened_;
  out.totalStreamsClosed = totalStreamsClosed_;
  out.activeStreamCount = activeStream_ ? 1U : 0U;
  return out;
}

} // namespace nodetool::game::platform::android
