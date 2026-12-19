#include "LiveSurfaceMac.h"

#import <AppKit/AppKit.h>
#import <QuartzCore/CAMetalLayer.h>

namespace nodetool::node_editor::macos {

MetalSurfaceInfo attachMetalLayer(void *nsViewPtr) {
    MetalSurfaceInfo info;
    if (!nsViewPtr) {
        return info;
    }
    @autoreleasepool {
        NSView *view = (__bridge NSView *)nsViewPtr;
        view.wantsLayer = YES;
        CAMetalLayer *metalLayer = nil;
        if ([view.layer isKindOfClass:[CAMetalLayer class]]) {
            metalLayer = (CAMetalLayer *)view.layer;
        } else {
            metalLayer = [CAMetalLayer layer];
            view.layer = metalLayer;
        }
        NSScreen *screen = view.window.screen ? view.window.screen : [NSScreen mainScreen];
        const CGFloat scale = view.window ? view.window.backingScaleFactor
                                          : (screen ? screen.backingScaleFactor : 1.0);
        metalLayer.contentsScale = scale > 0.0 ? scale : 1.0;
        metalLayer.displaySyncEnabled = YES;
        info.layer = (__bridge void *)metalLayer;
        info.backingScale = static_cast<double>(metalLayer.contentsScale);
        if (screen) {
            const NSInteger maxFps = screen.maximumFramesPerSecond;
            if (maxFps > 0) {
                info.maxRefreshHz = static_cast<double>(maxFps);
            }
        }
    }
    return info;
}

double updateMetalLayerScale(void *nsViewPtr, void *metalLayerPtr) {
    if (!nsViewPtr || !metalLayerPtr) {
        return 1.0;
    }
    double effectiveScale = 1.0;
    @autoreleasepool {
        NSView *view = (__bridge NSView *)nsViewPtr;
        CAMetalLayer *metalLayer = (__bridge CAMetalLayer *)metalLayerPtr;
        NSScreen *screen = view.window.screen ? view.window.screen : [NSScreen mainScreen];
        const CGFloat scale = view.window ? view.window.backingScaleFactor
                                          : (screen ? screen.backingScaleFactor : 1.0);
        if (scale > 0.0) {
            metalLayer.contentsScale = scale;
            effectiveScale = static_cast<double>(scale);
        }
    }
    return effectiveScale;
}

}  // namespace nodetool::node_editor::macos
