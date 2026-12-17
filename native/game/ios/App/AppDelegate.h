#pragma once

#import <UIKit/UIKit.h>

// Thread affinity: UIKit main thread only.
@interface NTGameAppDelegate : UIResponder <UIApplicationDelegate>
@property(nonatomic, strong) UIWindow *window;
@end
