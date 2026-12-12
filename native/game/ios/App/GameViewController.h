#pragma once

#import <UIKit/UIKit.h>

// Thread affinity: UIKit main thread only.
@interface NTGameViewController : UIViewController
- (void)handleSuspend;
- (void)handleResume;
@end
