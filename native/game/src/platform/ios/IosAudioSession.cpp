#include "platform/ios/IosAudioSession.h"

#include <utility>

namespace nodetool::game::platform::ios {

IosAudioSession::IosAudioSession(AudioStreamCallbacks callbacks)
    : callbacks_(std::move(callbacks)) {}

IosAudioSession::~IosAudioSession() {
  detachSystemNotifications();
  std::scoped_lock lock(mutex_);
  stopStreamLocked();
  wantsPlayback_ = false;
  audioFocusHeld_ = false;
  resumeBlockedByInterruption_ = false;
  state_ = AudioSessionState::Inactive;
}

void IosAudioSession::attachSystemNotifications() {
  std::unique_ptr<IosAudioNotificationBridge> newBridge = createIosAudioNotificationBridge(*this);
  std::unique_ptr<IosAudioNotificationBridge> oldBridge;
  {
    std::scoped_lock lock(mutex_);
    oldBridge = std::exchange(systemBridge_, std::move(newBridge));
  }
  // Destroy any previous bridge outside mutex_ to prevent AB-BA lock inversion
  // with notification callbacks (target->mutex -> IosAudioSession::mutex_).
  oldBridge.reset();
}

void IosAudioSession::detachSystemNotifications() {
  std::unique_ptr<IosAudioNotificationBridge> oldBridge;
  {
    std::scoped_lock lock(mutex_);
    oldBridge = std::move(systemBridge_);
  }
  // Destroy outside mutex_ so in-flight notification callbacks cannot deadlock on teardown.
  oldBridge.reset();
}

bool IosAudioSession::startStreamLocked() {
  // Enforce invariant: at most one active stream at any time.
  if (activeStreamCount_ > 0) {
    audioFocusHeld_ = true;
    state_ = AudioSessionState::Active;
    return true;
  }
  if (!callbacks_.onStartStream || !callbacks_.onStartStream()) {
    audioFocusHeld_ = false;
    state_ = AudioSessionState::Inactive;
    return false;
  }
  activeStreamCount_ = 1;
  ++streamGeneration_;
  audioFocusHeld_ = true;
  state_ = AudioSessionState::Active;
  return true;
}

void IosAudioSession::stopStreamLocked() {
  if (activeStreamCount_ > 0) {
    if (callbacks_.onStopStream) {
      callbacks_.onStopStream();
    }
    activeStreamCount_ = 0;
  }
  audioFocusHeld_ = false;
}

bool IosAudioSession::activate() {
  std::scoped_lock lock(mutex_);
  wantsPlayback_ = true;
  resumeBlockedByInterruption_ = false;
  if (suspended_) {
    state_ = AudioSessionState::Suspended;
    return false;
  }
  if (interrupted_) {
    state_ = AudioSessionState::Interrupted;
    return false;
  }
  return startStreamLocked();
}

void IosAudioSession::deactivate() {
  std::scoped_lock lock(mutex_);
  wantsPlayback_ = false;
  resumeBlockedByInterruption_ = false;
  stopStreamLocked();
  if (!suspended_ && !interrupted_) {
    state_ = AudioSessionState::Inactive;
  }
}

void IosAudioSession::onInterruptionBegan() {
  std::scoped_lock lock(mutex_);
  if (!interrupted_) {
    ++interruptionCount_;
  }
  interrupted_ = true;
  stopStreamLocked();
  state_ = suspended_ ? AudioSessionState::Suspended : AudioSessionState::Interrupted;
}

void IosAudioSession::onInterruptionEnded(bool shouldResume) {
  std::scoped_lock lock(mutex_);
  interrupted_ = false;
  if (!shouldResume) {
    // Preserve the negative resume decision across suspension so returning to the
    // foreground later does not erroneously restart audio without explicit reactivation.
    resumeBlockedByInterruption_ = true;
    state_ = suspended_ ? AudioSessionState::Suspended : AudioSessionState::Inactive;
    return;
  }
  resumeBlockedByInterruption_ = false;
  if (suspended_) {
    state_ = AudioSessionState::Suspended;
    return;
  }
  if (wantsPlayback_) {
    if (startStreamLocked()) {
      ++resumeCount_;
    }
  } else {
    state_ = AudioSessionState::Inactive;
  }
}

void IosAudioSession::onRouteChange(bool outputUnavailable) {
  std::scoped_lock lock(mutex_);
  ++routeChangeCount_;
  if (outputUnavailable) {
    stopStreamLocked();
    if (!suspended_ && !interrupted_) {
      state_ = AudioSessionState::Inactive;
    }
  }
}

void IosAudioSession::onSuspend() {
  std::scoped_lock lock(mutex_);
  suspended_ = true;
  stopStreamLocked();
  state_ = AudioSessionState::Suspended;
}

void IosAudioSession::onResume(bool allowRestoreAudio) {
  std::scoped_lock lock(mutex_);
  suspended_ = false;
  if (interrupted_) {
    state_ = AudioSessionState::Interrupted;
    return;
  }
  if (allowRestoreAudio && wantsPlayback_ && !resumeBlockedByInterruption_) {
    if (startStreamLocked()) {
      ++resumeCount_;
    }
  } else {
    state_ = AudioSessionState::Inactive;
  }
}

AudioSessionTelemetry IosAudioSession::telemetry() const {
  std::scoped_lock lock(mutex_);
  return AudioSessionTelemetry{
      .state = state_,
      .activeStreamCount = activeStreamCount_,
      .streamGeneration = streamGeneration_,
      .interruptionCount = interruptionCount_,
      .resumeCount = resumeCount_,
      .routeChangeCount = routeChangeCount_,
      .audioFocusHeld = audioFocusHeld_,
      .suspended = suspended_,
      .interrupted = interrupted_,
  };
}

bool IosAudioSession::isAudioActive() const {
  std::scoped_lock lock(mutex_);
  return state_ == AudioSessionState::Active && activeStreamCount_ == 1;
}

std::uint32_t IosAudioSession::activeStreamCount() const {
  std::scoped_lock lock(mutex_);
  return activeStreamCount_;
}

} // namespace nodetool::game::platform::ios
