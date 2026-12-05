// Off-screen capture of a native view hierarchy (macOS). Plug-in editors draw into their own NSView,
// which the host's JUCE cannot paint; Cocoa can render the whole subtree into a bitmap without any
// screen-recording permission.
#import <AppKit/AppKit.h>
#include "NativeSnapshot.h"

bool nativeViewSnapshotPng(void* nsView, const char* path, double scale) {
    @autoreleasepool {
        NSView* view = (__bridge NSView*) nsView;
        if (view == nil) return false;
        const NSRect bounds = view.bounds;
        if (bounds.size.width < 1 || bounds.size.height < 1) return false;
        const NSInteger pw = (NSInteger) llround(bounds.size.width * scale);
        const NSInteger ph = (NSInteger) llround(bounds.size.height * scale);
        NSBitmapImageRep* rep = [[NSBitmapImageRep alloc]
            initWithBitmapDataPlanes:nil pixelsWide:pw pixelsHigh:ph bitsPerSample:8 samplesPerPixel:4
                            hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace
                         bytesPerRow:0 bitsPerPixel:0];
        rep.size = bounds.size;
        [view cacheDisplayInRect:bounds toBitmapImageRep:rep];
        NSData* png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        return [png writeToFile:[NSString stringWithUTF8String:path] atomically:YES];
    }
}
