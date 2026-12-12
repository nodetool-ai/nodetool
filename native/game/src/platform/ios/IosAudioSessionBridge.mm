#include "platform/ios/IosAudioSession.h"

#if defined(__APPLE__)
#include <TargetConditionals.h>
#endif

#if defined(__APPLE__) && TARGET_OS_IPHONE && defined(__OBJC__)
#import <AVFoundation/AVFoundation.h>
#import <Foundation/Foundation.h>

#include <memory>
#include <mutex>

namespace nodetool::game::platform::ios {
namespace {

struct ObserverTarget {
  std::mutex mutex;
  IosAudioSession *session = nullptr;
};

// Thread affinity: constructed/destroyed on host thread; NSNotificationCenter
// callbacks synchronize via weak_ptr<ObserverTarget> + target->mutex.
class AvAudioSessionNotificationBridge final : public IosAudioNotificationBridge {
public:
  explicit AvAudioSessionNotificationBridge(IosAudioSession &session)
      // shared_ptr is required so NSNotificationCenter blocks outliving a race
      // with teardown hold a weak_ptr and safely observe session == nullptr.
      : target_(std::make_shared<ObserverTarget>()) {
    target_->session = &session;

    AVAudioSession *audioSession = [AVAudioSession sharedInstance];
    NSError *error = nil;
    const BOOL configured =
        [audioSession setCategory:AVAudioSessionCategoryAmbient
                      withOptions:AVAudioSessionCategoryOptionMixWithOthers
                            error:&error];
    if (!configured || error != nil) {
      NSLog(@"[NodeToolGameIOS] AVAudioSession setCategory failed: %@", error);
    }

    NSNotificationCenter *center = [NSNotificationCenter defaultCenter];
    std::weak_ptr<ObserverTarget> weakInterruption = target_;
    interruptionObserver_ = [center
        addObserverForName:AVAudioSessionInterruptionNotification
                    object:audioSession
                     queue:nil
                usingBlock:^(NSNotification *notification) {
                  auto lockedTarget = weakInterruption.lock();
                  if (!lockedTarget) {
                    return;
                  }
                  NSDictionary *info = notification.userInfo;
                  const NSUInteger typeVal =
                      [info[AVAudioSessionInterruptionTypeKey] unsignedIntegerValue];
                  std::scoped_lock guard(lockedTarget->mutex);
                  if (!lockedTarget->session) {
                    return;
                  }
                  if (typeVal == AVAudioSessionInterruptionTypeBegan) {
                    lockedTarget->session->onInterruptionBegan();
                  } else if (typeVal == AVAudioSessionInterruptionTypeEnded) {
                    const NSUInteger optVal =
                        [info[AVAudioSessionInterruptionOptionKey] unsignedIntegerValue];
                    const bool shouldResume =
                        (optVal & AVAudioSessionInterruptionOptionShouldResume) != 0;
                    lockedTarget->session->onInterruptionEnded(shouldResume);
                  }
                }];

    std::weak_ptr<ObserverTarget> weakRoute = target_;
    routeObserver_ = [center
        addObserverForName:AVAudioSessionRouteChangeNotification
                    object:audioSession
                     queue:nil
                usingBlock:^(NSNotification *notification) {
                  auto lockedTarget = weakRoute.lock();
                  if (!lockedTarget) {
                    return;
                  }
                  NSDictionary *info = notification.userInfo;
                  const NSUInteger reason =
                      [info[AVAudioSessionRouteChangeReasonKey] unsignedIntegerValue];
                  const bool outputUnavailable =
                      reason == AVAudioSessionRouteChangeReasonOldDeviceUnavailable;
                  std::scoped_lock guard(lockedTarget->mutex);
                  if (!lockedTarget->session) {
                    return;
                  }
                  lockedTarget->session->onRouteChange(outputUnavailable);
                }];
  }

  ~AvAudioSessionNotificationBridge() override {
    NSNotificationCenter *center = [NSNotificationCenter defaultCenter];
    if (interruptionObserver_ != nil) {
      [center removeObserver:interruptionObserver_];
      interruptionObserver_ = nil;
    }
    if (routeObserver_ != nil) {
      [center removeObserver:routeObserver_];
      routeObserver_ = nil;
    }
    if (target_) {
      std::scoped_lock guard(target_->mutex);
      target_->session = nullptr;
    }
  }

private:
  std::shared_ptr<ObserverTarget> target_;
  id<NSObject> interruptionObserver_ = nil;
  id<NSObject> routeObserver_ = nil;
};

} // namespace

std::unique_ptr<IosAudioNotificationBridge>
createIosAudioNotificationBridge(IosAudioSession &session) {
  return std::make_unique<AvAudioSessionNotificationBridge>(session);
}

AudioStreamCallbacks createIosSystemAudioCallbacks() {
  AudioStreamCallbacks callbacks;
  callbacks.onStartStream = []() -> bool {
    @autoreleasepool {
      AVAudioSession *audioSession = [AVAudioSession sharedInstance];
      NSError *categoryError = nil;
      const BOOL categoryOk =
          [audioSession setCategory:AVAudioSessionCategoryAmbient
                        withOptions:AVAudioSessionCategoryOptionMixWithOthers
                              error:&categoryError];
      if (!categoryOk || categoryError != nil) {
        NSLog(@"[NodeToolGameIOS] AVAudioSession setCategory failed: %@", categoryError);
        return false;
      }
      NSError *activateError = nil;
      const BOOL activeOk = [audioSession setActive:YES error:&activateError];
      if (!activeOk || activateError != nil) {
        NSLog(@"[NodeToolGameIOS] AVAudioSession setActive(YES) failed: %@", activateError);
        return false;
      }
      return true;
    }
  };
  callbacks.onStopStream = []() {
    @autoreleasepool {
      AVAudioSession *audioSession = [AVAudioSession sharedInstance];
      NSError *deactivateError = nil;
      const BOOL ok = [audioSession
            setActive:NO
          withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation
                error:&deactivateError];
      if (!ok || deactivateError != nil) {
        NSLog(@"[NodeToolGameIOS] AVAudioSession setActive(NO) failed: %@", deactivateError);
      }
    }
  };
  return callbacks;
}

} // namespace nodetool::game::platform::ios

#else

namespace nodetool::game::platform::ios {

// Thread affinity: host thread only (no-op bridge outside iOS AVAudioSession).
class NullAudioNotificationBridge final : public IosAudioNotificationBridge {};

std::unique_ptr<IosAudioNotificationBridge>
createIosAudioNotificationBridge(IosAudioSession &session) {
  (void)session;
  return std::make_unique<NullAudioNotificationBridge>();
}

AudioStreamCallbacks createIosSystemAudioCallbacks() {
  return AudioStreamCallbacks{};
}

} // namespace nodetool::game::platform::ios

#endif
