#import "GameViewController.h"

#import <GameController/GameController.h>
#import <QuartzCore/CAMetalLayer.h>
#import <QuartzCore/CADisplayLink.h>

#include "platform/ios/IosPlatformAdapter.h"

#include <cstdint>
#include <filesystem>
#include <memory>

namespace ios_host = nodetool::game::platform::ios;

// Weak forwarding proxy so CADisplayLink never creates a strong retain cycle
// with NTGameViewController. Thread affinity: UIKit main thread only.
@interface NTDisplayLinkProxy : NSObject
@property(nonatomic, weak) NTGameViewController *target;
- (instancetype)initWithTarget:(NTGameViewController *)target;
- (void)handleDisplayLink:(CADisplayLink *)link;
@end

// UIView subclass backed directly by CAMetalLayer for QRhi/Metal presentation.
// Thread affinity: UIKit main thread only.
@interface NTMetalGameView : UIView
@end

@implementation NTMetalGameView
+ (Class)layerClass {
  return [CAMetalLayer class];
}
@end

@interface NTGameViewController () {
  std::unique_ptr<ios_host::IosPlatformAdapter> _adapter;
  CADisplayLink *_displayLink;
  CFTimeInterval _lastFrameTimestamp;
  BOOL _hasLastTimestamp;
  id<NSObject> _controllerConnectObserver;
  id<NSObject> _controllerDisconnectObserver;
}
@property(nonatomic, strong) NTMetalGameView *metalView;
- (void)onDisplayLink:(CADisplayLink *)link;
@end

@implementation NTDisplayLinkProxy

- (instancetype)initWithTarget:(NTGameViewController *)target {
  self = [super init];
  if (self != nil) {
    _target = target;
  }
  return self;
}

- (void)handleDisplayLink:(CADisplayLink *)link {
  NTGameViewController *strongTarget = self.target;
  if (strongTarget == nil) {
    [link invalidate];
    return;
  }
  [strongTarget onDisplayLink:link];
}

@end

@implementation NTGameViewController

- (void)dealloc {
  [self stopDisplayLink];
  NSNotificationCenter *center = [NSNotificationCenter defaultCenter];
  if (_controllerConnectObserver != nil) {
    [center removeObserver:_controllerConnectObserver];
    _controllerConnectObserver = nil;
  }
  if (_controllerDisconnectObserver != nil) {
    [center removeObserver:_controllerDisconnectObserver];
    _controllerDisconnectObserver = nil;
  }
  if (_adapter) {
    _adapter->onSuspend();
    _adapter.reset();
  }
}

- (void)loadView {
  NTMetalGameView *view = [[NTMetalGameView alloc] initWithFrame:[UIScreen mainScreen].bounds];
  view.multipleTouchEnabled = YES;
  view.userInteractionEnabled = YES;
  view.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
  self.metalView = view;
  self.view = view;
}

- (void)viewDidLoad {
  [super viewDidLoad];

  NSString *resourcePath = [[NSBundle mainBundle] resourcePath];
  std::filesystem::path bundleRoot =
      resourcePath != nil ? std::filesystem::path([resourcePath UTF8String]) : std::filesystem::path{};

  NSArray<NSString *> *supportDirs =
      NSSearchPathForDirectoriesInDomains(NSApplicationSupportDirectory, NSUserDomainMask, YES);
  std::filesystem::path saveRoot =
      supportDirs.count > 0 ? std::filesystem::path([supportDirs.firstObject UTF8String]) / "NodeToolGame"
                            : std::filesystem::temp_directory_path() / "NodeToolGame";

  auto assetLoader = std::make_unique<ios_host::FilesystemAssetLoader>(bundleRoot);
  auto saveStorage = std::make_unique<ios_host::FilesystemSaveStorage>(saveRoot);
  ios_host::IosPlatformConfig config;
  config.audioCallbacks = ios_host::createIosSystemAudioCallbacks();
  _adapter = std::make_unique<ios_host::IosPlatformAdapter>(
      std::move(assetLoader), std::move(saveStorage), std::move(config));
  _adapter->audio().attachSystemNotifications();
  if (!_adapter->audio().activate()) {
    NSLog(@"[NodeToolGameIOS] AVAudioSession activation did not succeed on startup");
  }

  const ios_host::ViewportMetrics metrics = [self currentViewportMetrics];
  _adapter->metal().initializeDevice();
  _adapter->metal().attachMetalLayer((__bridge void *)self.metalView.layer, metrics);
  _adapter->updateViewport(metrics);

  // Load bundled multiplayer-playground.json when present in app bundle Resources.
  try {
    _adapter->loadBundledDocument("multiplayer-playground.json", 1);
  } catch (const std::exception &err) {
    NSLog(@"[NodeToolGameIOS] Failed to load bundled document: %s", err.what());
  }

  [self registerGameControllerObservers];
  [self startDisplayLink];
}

- (void)viewDidAppear:(BOOL)animated {
  [super viewDidAppear:animated];
  if (_adapter && !_adapter->status().suspended) {
    [self startDisplayLink];
  }
}

- (void)viewWillDisappear:(BOOL)animated {
  [super viewWillDisappear:animated];
  [self stopDisplayLink];
}

- (void)viewDidLayoutSubviews {
  [super viewDidLayoutSubviews];
  if (_adapter) {
    _adapter->updateViewport([self currentViewportMetrics]);
  }
}

- (void)viewSafeAreaInsetsDidChange {
  [super viewSafeAreaInsetsDidChange];
  if (_adapter) {
    _adapter->updateViewport([self currentViewportMetrics]);
  }
}

- (void)viewWillTransitionToSize:(CGSize)size
       withTransitionCoordinator:(id<UIViewControllerTransitionCoordinator>)coordinator {
  [super viewWillTransitionToSize:size withTransitionCoordinator:coordinator];
  __weak NTGameViewController *weakSelf = self;
  [coordinator
      animateAlongsideTransition:nil
                      completion:^(id<UIViewControllerTransitionCoordinatorContext> ctx) {
                        (void)ctx;
                        NTGameViewController *strongSelf = weakSelf;
                        if (strongSelf != nil && strongSelf->_adapter) {
                          strongSelf->_adapter->updateViewport([strongSelf currentViewportMetrics]);
                        }
                      }];
}

- (ios_host::ViewportMetrics)currentViewportMetrics {
  ios_host::ViewportMetrics metrics;
  const CGRect bounds = self.view.bounds;
  const UIEdgeInsets insets = self.view.safeAreaInsets;
  const CGFloat scale =
      self.view.window.screen != nil ? self.view.window.screen.scale : [UIScreen mainScreen].scale;

  metrics.widthPoints = bounds.size.width;
  metrics.heightPoints = bounds.size.height;
  metrics.scaleFactor = scale > 0.0 ? scale : 1.0;
  metrics.safeArea.top = insets.top;
  metrics.safeArea.left = insets.left;
  metrics.safeArea.bottom = insets.bottom;
  metrics.safeArea.right = insets.right;

  UIInterfaceOrientation orientation = UIInterfaceOrientationUnknown;
  if (self.view.window.windowScene != nil) {
    orientation = self.view.window.windowScene.interfaceOrientation;
  }
  switch (orientation) {
  case UIInterfaceOrientationPortraitUpsideDown:
    metrics.orientation = ios_host::InterfaceOrientation::PortraitUpsideDown;
    break;
  case UIInterfaceOrientationLandscapeLeft:
    metrics.orientation = ios_host::InterfaceOrientation::LandscapeLeft;
    break;
  case UIInterfaceOrientationLandscapeRight:
    metrics.orientation = ios_host::InterfaceOrientation::LandscapeRight;
    break;
  case UIInterfaceOrientationPortrait:
  case UIInterfaceOrientationUnknown:
  default:
    metrics.orientation = bounds.size.width >= bounds.size.height
                              ? ios_host::InterfaceOrientation::LandscapeLeft
                              : ios_host::InterfaceOrientation::Portrait;
    break;
  }
  return metrics;
}

- (void)registerGameControllerObservers {
  NSNotificationCenter *center = [NSNotificationCenter defaultCenter];
  __weak NTGameViewController *weakSelf = self;
  _controllerConnectObserver =
      [center addObserverForName:GCControllerDidConnectNotification
                          object:nil
                           queue:[NSOperationQueue mainQueue]
                      usingBlock:^(NSNotification *note) {
                        (void)note;
                        NTGameViewController *strongSelf = weakSelf;
                        if (strongSelf != nil) {
                          [strongSelf pollHardwareController];
                        }
                      }];
  _controllerDisconnectObserver =
      [center addObserverForName:GCControllerDidDisconnectNotification
                          object:nil
                           queue:[NSOperationQueue mainQueue]
                      usingBlock:^(NSNotification *note) {
                        (void)note;
                        NTGameViewController *strongSelf = weakSelf;
                        if (strongSelf != nil && strongSelf->_adapter) {
                          strongSelf->_adapter->input().onControllerDisconnected();
                        }
                      }];
}

- (void)pollHardwareController {
  if (!_adapter) {
    return;
  }
  GCController *controller = [GCController current];
  if (controller == nil && GCController.controllers.count > 0) {
    controller = GCController.controllers.firstObject;
  }
  if (controller == nil || controller.extendedGamepad == nil) {
    _adapter->input().onControllerDisconnected();
    return;
  }

  GCExtendedGamepad *pad = controller.extendedGamepad;
  ios_host::GameControllerState state;
  state.connected = true;
  state.leftStickX = pad.leftThumbstick.xAxis.value;
  state.leftStickY = pad.leftThumbstick.yAxis.value;
  state.rightStickX = pad.rightThumbstick.xAxis.value;
  state.rightStickY = pad.rightThumbstick.yAxis.value;
  state.jump = pad.buttonA.pressed;
  state.interact = pad.buttonX.pressed;
  state.primaryAction = pad.rightTrigger.pressed;
  state.secondaryAction = pad.leftTrigger.pressed;
  state.switchScene = pad.buttonY.pressed;
  _adapter->input().updateController(state);
}

- (void)startDisplayLink {
  if (_displayLink != nil) {
    return;
  }
  _hasLastTimestamp = NO;
  NTDisplayLinkProxy *proxy = [[NTDisplayLinkProxy alloc] initWithTarget:self];
  _displayLink = [CADisplayLink displayLinkWithTarget:proxy selector:@selector(handleDisplayLink:)];
  _displayLink.preferredFrameRateRange = CAFrameRateRangeMake(30, 60, 60);
  [_displayLink addToRunLoop:[NSRunLoop mainRunLoop] forMode:NSRunLoopCommonModes];
}

- (void)stopDisplayLink {
  if (_displayLink != nil) {
    [_displayLink invalidate];
    _displayLink = nil;
  }
  _hasLastTimestamp = NO;
}

- (void)onDisplayLink:(CADisplayLink *)link {
  if (!_adapter) {
    return;
  }
  double dt = ios_host::kFixedStepSeconds;
  if (_hasLastTimestamp) {
    dt = link.timestamp - _lastFrameTimestamp;
  }
  _lastFrameTimestamp = link.timestamp;
  _hasLastTimestamp = YES;

  [self pollHardwareController];
  if (_adapter->metal().state().surfaceRebuildRequired) {
    _adapter->metal().attachMetalLayer((__bridge void *)self.metalView.layer,
                                       [self currentViewportMetrics]);
    _adapter->rebuildSurface();
  }
  _adapter->advanceFrame(dt);
}

- (void)handleSuspend {
  [self stopDisplayLink];
  if (_adapter) {
    _adapter->onSuspend();
  }
}

- (void)handleResume {
  if (_adapter) {
    _adapter->onResume(true);
    _adapter->updateViewport([self currentViewportMetrics]);
  }
  [self startDisplayLink];
}

// --- Multi-touch input forwarding ---

- (void)touchesBegan:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
  (void)event;
  if (!_adapter) {
    return;
  }
  for (UITouch *touch in touches) {
    const CGPoint pt = [touch locationInView:self.view];
    _adapter->input().onTouchBegan(reinterpret_cast<std::uintptr_t>((__bridge void *)touch), pt.x,
                                   pt.y);
  }
}

- (void)touchesMoved:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
  (void)event;
  if (!_adapter) {
    return;
  }
  for (UITouch *touch in touches) {
    const CGPoint pt = [touch locationInView:self.view];
    _adapter->input().onTouchMoved(reinterpret_cast<std::uintptr_t>((__bridge void *)touch), pt.x,
                                   pt.y);
  }
}

- (void)touchesEnded:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
  (void)event;
  if (!_adapter) {
    return;
  }
  for (UITouch *touch in touches) {
    const CGPoint pt = [touch locationInView:self.view];
    _adapter->input().onTouchEnded(reinterpret_cast<std::uintptr_t>((__bridge void *)touch), pt.x,
                                   pt.y);
  }
}

- (void)touchesCancelled:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
  (void)event;
  if (!_adapter) {
    return;
  }
  for (UITouch *touch in touches) {
    _adapter->input().onTouchCancelled(reinterpret_cast<std::uintptr_t>((__bridge void *)touch));
  }
}

- (BOOL)prefersStatusBarHidden {
  return YES;
}

- (UIRectEdge)preferredScreenEdgesDeferringSystemGestures {
  return UIRectEdgeBottom;
}

@end
