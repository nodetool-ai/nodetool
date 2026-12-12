#import "AppDelegate.h"

#import "GameViewController.h"

@interface NTGameAppDelegate ()
@property(nonatomic, strong) NTGameViewController *gameViewController;
@end

@implementation NTGameAppDelegate

- (BOOL)application:(UIApplication *)application
    didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
  (void)application;
  (void)launchOptions;

  CGRect bounds = [UIScreen mainScreen].bounds;
  self.window = [[UIWindow alloc] initWithFrame:bounds];
  self.gameViewController = [[NTGameViewController alloc] init];
  self.window.rootViewController = self.gameViewController;
  [self.window makeKeyAndVisible];
  return YES;
}

- (void)applicationWillResignActive:(UIApplication *)application {
  (void)application;
  [self.gameViewController handleSuspend];
}

- (void)applicationDidEnterBackground:(UIApplication *)application {
  (void)application;
  [self.gameViewController handleSuspend];
}

- (void)applicationWillEnterForeground:(UIApplication *)application {
  (void)application;
  // Wait for applicationDidBecomeActive before resuming simulation, audio, and CADisplayLink.
}

- (void)applicationDidBecomeActive:(UIApplication *)application {
  (void)application;
  [self.gameViewController handleResume];
}

@end
