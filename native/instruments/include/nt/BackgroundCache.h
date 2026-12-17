#pragma once

#include <juce_gui_basics/juce_gui_basics.h>
#include <algorithm>
#include <cmath>
#include <cstdint>

namespace nt {

// Caches a component's static background painting into a physical-pixel-scaled
// offscreen RGB image so child repaints blit the dirty clip rect instead of
// re-executing chassis gradients, texture lines, and labels on the CPU.
class BackgroundCache {
public:
    void invalidate() noexcept {
        image_ = {};
        width_ = 0;
        height_ = 0;
        scale_ = 0.0f;
        key_ = 0;
    }

    template <typename DrawFn>
    void paint(juce::Graphics& g,
               const juce::Rectangle<int>& bounds,
               DrawFn&& drawStatic,
               uint64_t stateKey = 0) {
        const int w = bounds.getWidth();
        const int h = bounds.getHeight();
        if (w <= 0 || h <= 0) {
            return;
        }
        const float scale = std::max(1.0f, g.getInternalContext().getPhysicalPixelScaleFactor());
        const bool needsRebuild = !image_.isValid()
            || width_ != w
            || height_ != h
            || std::abs(scale_ - scale) > 0.01f
            || key_ != stateKey;
        if (needsRebuild) {
            const int pw = std::max(1, static_cast<int>(std::ceil(static_cast<float>(w) * scale)));
            const int ph = std::max(1, static_cast<int>(std::ceil(static_cast<float>(h) * scale)));
            image_ = juce::Image(juce::Image::RGB, pw, ph, false);
            juce::Graphics ig(image_);
            ig.addTransform(juce::AffineTransform::scale(
                static_cast<float>(pw) / static_cast<float>(w),
                static_cast<float>(ph) / static_cast<float>(h)));
            drawStatic(ig);
            width_ = w;
            height_ = h;
            scale_ = scale;
            key_ = stateKey;
        }
        g.drawImage(image_, bounds.toFloat(), juce::RectanglePlacement::stretchToFit, false);
    }

private:
    juce::Image image_;
    int width_ = 0;
    int height_ = 0;
    float scale_ = 0.0f;
    uint64_t key_ = 0;
};

struct NoteMask {
    uint64_t lo = 0;
    uint64_t hi = 0;

    void set(int note, bool held) noexcept {
        if (!held || note < 0 || note >= 128) {
            return;
        }
        if (note < 64) {
            lo |= (uint64_t{1} << static_cast<unsigned>(note));
        } else {
            hi |= (uint64_t{1} << static_cast<unsigned>(note - 64));
        }
    }

    template <typename Pred>
    static NoteMask fromPredicate(Pred&& isHeld, int startNote = 0, int endNote = 127) {
        NoteMask mask;
        const int loNote = std::max(0, startNote);
        const int hiNote = std::min(127, endNote);
        for (int n = loNote; n <= hiNote; ++n) {
            if (isHeld(n)) {
                mask.set(n, true);
            }
        }
        return mask;
    }

    bool operator==(const NoteMask&) const noexcept = default;
};

inline bool isAudioSilent(const float* samples, int count, float threshold = 1.0e-5f) noexcept {
    if (samples == nullptr || count <= 0) {
        return true;
    }
    for (int i = 0; i < count; ++i) {
        if (std::abs(samples[i]) > threshold) {
            return false;
        }
    }
    return true;
}

inline bool levelChanged(float a, float b, float eps = 1.0e-3f) noexcept {
    return std::abs(a - b) > eps || ((a <= 0.0f) != (b <= 0.0f));
}

} // namespace nt
