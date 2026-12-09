#include "motion/beat/Beat.h"
#include "motion/tracking/TrackBinding.h"
#include "preview/ClipFieldJson.h"
#include "preview/SceneEval.h"
#include "preview/layers/SceneHooks.h"
#include "preview/transitions/TransitionResolver.h"

#include "scene/ClipScene.h"
#include "scene/FlexLayout.h"
#include "scene/TextAnimation.h"

#include <QJsonArray>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <deque>
#include <map>
#include <memory>
#include <mutex>
#include <set>
#include <unordered_map>
#include <unordered_set>

namespace nt {

namespace {
// These callables keep context hooks in the existing registry, including its
// token allocation, snapshots and unregister lifetime. Dispatch follows legacy hooks.
struct ContextLayerHook {
    ContextLayerDecorator decorate;
    void operator()(ActiveLayer&, const Clip&, double) const {}
};
struct ContextAdjustmentHook {
    ContextAdjustmentDecorator decorate;
    void operator()(ActiveLayer&, const Clip&, double) const {}
};
struct ContextGroupHook {
    ContextGroupDecorator decorate;
    void operator()(PrecompositeLayer&, const Clip&, double) const {}
};
}

SceneHookToken registerContextLayerDecorator(ContextLayerDecorator decorator, LayerDecorationOrder order) {
    return registerLayerDecorator(ContextLayerHook{std::move(decorator)}, order);
}
bool hasContextLayerDecorator(void (*decorate)(ActiveLayer&, const Clip&, const SceneDecorationContext&)) {
    return std::ranges::any_of(sceneHooks().layers, [decorate](const LayerDecorator& layer) {
        const auto hook = layer.target<ContextLayerHook>();
        if (!hook) {
            return false;
        }
        const auto callback = hook->decorate.target<decltype(decorate)>();
        return callback && *callback == decorate;
    });
}

SceneHookToken registerContextGroupDecorator(ContextGroupDecorator decorator) {
    return registerGroupDecorator(ContextGroupHook{std::move(decorator)});
}

SceneHookToken registerContextAdjustmentDecorator(ContextAdjustmentDecorator decorator) {
    return registerLayerDecorator(ContextAdjustmentHook{std::move(decorator)});
}

bool isVisualMediaType(MediaType type) {
    switch (type) {
    case MediaType::Image:
    case MediaType::Video:
    case MediaType::Overlay:
    case MediaType::Text:
    case MediaType::Shape:
    case MediaType::Model3d:
        return true;
    case MediaType::Audio:
    case MediaType::Group:
    case MediaType::Adjustment:
    case MediaType::Midi:
        return false;
    }
    return false;
}

namespace {

constexpr double kPi = 3.14159265358979323846;

const scene::ClipScene& sceneOf(const Clip& clip) {
    static const scene::ClipScene empty;
    return clip.scene ? *clip.scene : empty;
}

bool isActiveAt(const Clip& clip, double timeMs) { return timeMs >= clip.startMs && timeMs < clip.startMs + clip.durationMs; }

double clamp01(double v) { return v < 0.0 ? 0.0 : (v > 1.0 ? 1.0 : v); }

ClipTransform identityTransform() { return ClipTransform{}; }

std::optional<ClipTransform> transitionTransform(const std::optional<ClipTransform>& transform,
                                                 const std::optional<LayerTransition>& tr, double w, double h) {
    if (!tr || (!tr->offset && !tr->scale)) return transform;
    const ClipTransform base = transform.value_or(identityTransform());
    ClipTransform out = base;
    out.depthPx.reset();
    out.position.x = base.position.x + (tr->offset ? tr->offset->x * w : 0);
    out.position.y = base.position.y + (tr->offset ? tr->offset->y * h : 0);
    out.scale.x = base.scale.x * tr->scale.value_or(1);
    out.scale.y = base.scale.y * tr->scale.value_or(1);
    return out;
}

// ── camera (spatial.ts) ───────────────────────────────────────────────────

scene::Camera2D sampleCamera(const scene::Camera2D& cam, double t) {
    const auto& f = cam.keyframes;
    if (f.empty() || !std::isfinite(t)) return cam;
    const auto apply = [&](const scene::CameraKeyframe& k) {
        scene::Camera2D c = cam;
        c.x = k.x;
        c.y = k.y;
        c.depthPx = k.depthPx;
        if (k.focusDepthPx) c.focusDepthPx = k.focusDepthPx;
        if (k.aperturePx) c.aperturePx = k.aperturePx;
        return c;
    };
    if (t <= f.front().timeMs) return apply(f.front());
    if (t >= f.back().timeMs) return apply(f.back());
    for (size_t i = 1; i < f.size(); i++) {
        const auto& end = f[i];
        if (t > end.timeMs) continue;
        const auto& start = f[i - 1];
        if (end.timeMs <= start.timeMs) return apply(end);
        const double u = (t - start.timeMs) / (end.timeMs - start.timeMs);
        const auto mix = [u](double a, double b) { return a + (b - a) * u; };
        scene::Camera2D c = cam;
        c.x = mix(start.x, end.x);
        c.y = mix(start.y, end.y);
        c.depthPx = mix(start.depthPx, end.depthPx);
        c.focusDepthPx = mix(start.focusDepthPx.value_or(cam.focusDepthPx.value_or(0)),
                             end.focusDepthPx.value_or(cam.focusDepthPx.value_or(0)));
        c.aperturePx = mix(start.aperturePx.value_or(cam.aperturePx.value_or(0)),
                           end.aperturePx.value_or(cam.aperturePx.value_or(0)));
        return c;
    }
    return cam;
}

// `resolveCamera2D`: the placed transform, and whether depth of field adds a blur.
std::pair<ClipTransform, bool> resolveCamera(const ClipTransform& t, const scene::Camera2D& cam) {
    const double depth = t.depthPx.value_or(0);
    const double distance = std::max(1.0, cam.focalLengthPx - cam.depthPx - depth);
    const double k = cam.focalLengthPx / distance;
    ClipTransform placed = t;
    placed.position = Vec2{(t.position.x - cam.x) * k, (t.position.y - cam.y) * k};
    placed.scale = Vec2{t.scale.x * k, t.scale.y * k};
    const double aperture = cam.aperturePx.value_or(0);
    const double focusDistance = std::max(1.0, cam.focalLengthPx - cam.depthPx - cam.focusDepthPx.value_or(0));
    const double radius = std::min(64.0, aperture * std::abs(distance - focusDistance) / distance);
    return {placed, radius >= 0.5};
}

// ── animation (resolveAnimatedLayerProps) ─────────────────────────────────

double steppedTime(const Clip& clip, double t) {
    const auto& fps = sceneOf(clip).steppedFps;
    if (!fps || !std::isfinite(*fps) || *fps <= 0) return t;
    const double frameMs = 1000 / *fps;
    return clip.startMs + std::floor((t - clip.startMs) / frameMs) * frameMs;
}

scene::CompileContext compileContext(const Clip& clip, double w, double h, std::optional<double> flexWidth = {}) {
    scene::CompileContext ctx;
    ctx.canvasWidth = w;
    ctx.canvasHeight = h;
    const auto& s = sceneOf(clip);
    if (clip.mediaType != MediaType::Text || !s.hasTextStyle) return ctx;
    for (const auto& a : *s.animations) {
        if (!a.enabled || !a.staggerUnit) continue;
        const std::string& unit = *a.staggerUnit;
        if (unit != "word" && unit != "character" && unit != "line") continue;
        ctx.staggerUnit = unit;
        if (unit == "word") ctx.staggerCount = scene::countWords(s.text);
        else if (unit == "character") ctx.staggerCount = scene::countCharacters(s.text);
        else {
            auto style = scene::parseTextStyle(preview::textStyleJson(clip.node.get()));  // json-boundary: scene::parseTextStyle takes a QJsonObject
            if (flexWidth) {
                style.maxWidthFrac = *flexWidth;
            }
            ctx.staggerCount = static_cast<int>(scene::layoutTextBlock(sceneHooks().measureText, style, w, h).lines.size());
        }
        break;
    }
    return ctx;
}

// `compiledFor`: compiled animations per clip revision. The key is the
// parsed animations (a new parse is a new pointer), the clip duration, the
// canvas size and the stagger context, as in the web's compile cache. Shared
// by the GUI and render threads.
std::shared_ptr<const std::vector<scene::CompiledAnimation>> compiledFor(
    const std::shared_ptr<const std::vector<scene::AnimationDef>>& anims, const Clip& clip, double w, double h,
    std::optional<double> flexWidth = {}) {
    struct Entry {
        std::weak_ptr<const std::vector<scene::AnimationDef>> source;
        double durationMs;
        double w, h;
        std::string staggerUnit;
        int staggerCount;
        std::shared_ptr<const std::vector<scene::CompiledAnimation>> compiled;
    };
    // native-rules #14: static mutable state
    static std::mutex mutex;
    // native-rules #14: static mutable cache
    static std::unordered_map<const void*, Entry> cache;
    const scene::CompileContext ctx = compileContext(clip, w, h, flexWidth);
    std::lock_guard lock(mutex);
    const auto it = cache.find(anims.get());
    if (it != cache.end() && it->second.source.lock() == anims && it->second.durationMs == clip.durationMs &&
        it->second.w == w && it->second.h == h && it->second.staggerUnit == ctx.staggerUnit &&
        it->second.staggerCount == ctx.staggerCount) {
        return it->second.compiled;
    }
    if (cache.size() >= 8192) cache.clear();
    auto compiled = std::make_shared<const std::vector<scene::CompiledAnimation>>(
        scene::compileAnimations(*anims, clip.durationMs, ctx));
    cache[anims.get()] = Entry{anims, clip.durationMs, w, h, ctx.staggerUnit, ctx.staggerCount, compiled};
    return compiled;
}

// A param curve of `clip` at `timeMs`, or nothing when the parameter has no keys.
std::optional<double> paramCurveAt(const Clip& clip, QStringView property, double timeMs) {
    const auto& curves = sceneOf(clip).paramCurves;
    if (!curves || clip.durationMs <= 0) return std::nullopt;
    return curves->value(property, clamp01((timeMs - clip.startMs) / clip.durationMs));
}

struct AnimatedProps {
    std::optional<ClipTransform> transform;
    double opacity = 1;
    std::optional<scene::WipeMask> mask;
    bool cameraBlur = false;
    double borderRadius = 0.0;
    scene::AnimationSample sample;
};

// One animation link as the old JSON read saw it. A link that failed to decode stays in the list as a
// QJsonValue (or the whole list stays in `extras`), and is read from that JSON as before.
struct LinkFields {
    QString target, kind, source, sourceClipId;
    double amplitude = 0, frequencyHz = 0, seed = 0, timeOffsetMs = 0, scale = 1, offset = 0;
    bool loop = false;
    std::vector<std::pair<double, double>> frames;
};
LinkFields linkFromJson(const QJsonObject& link) {
    LinkFields f;
    f.target = link.value(u"target").toString();
    f.kind = link.value(u"kind").toString();
    f.source = link.value(u"source").toString();
    f.sourceClipId = link.value(u"sourceClipId").toString();
    f.amplitude = link.value(u"amplitude").toDouble();
    f.frequencyHz = link.value(u"frequencyHz").toDouble();
    f.seed = link.value(u"seed").toDouble();
    f.timeOffsetMs = link.value(u"timeOffsetMs").toDouble();
    f.scale = link.value(u"scale").toDouble(1);
    f.offset = link.value(u"offset").toDouble();
    f.loop = link.value(u"loop").toBool();
    for (const auto& frame : link.value(u"amplitudeKeyframes").toArray()) {
        const auto o = frame.toObject();
        f.frames.emplace_back(o.value(u"timeMs").toDouble(), o.value(u"value").toDouble());
    }
    return f;
}
std::vector<LinkFields> animationLinkFields(const schema::TimelineClip& node) {
    std::vector<LinkFields> out;
    if (!node.animationLinks()) {
        for (const auto& value : node.extras.value(u"animationLinks").toArray()) { out.push_back(linkFromJson(value.toObject())); }
        return out;
    }
    for (const auto& item : *node.animationLinks()) {
        if (const auto* wiggle = std::get_if<schema::TimelineClipAnimationLinksItemOption1>(&item)) {
            LinkFields f;
            f.target = schema::toJsonString(wiggle->target);
            f.kind = wiggle->kind;
            f.amplitude = wiggle->amplitude;
            f.frequencyHz = wiggle->frequencyHz;
            f.seed = wiggle->seed.value_or(0.0);
            if (wiggle->amplitudeKeyframes) {
                for (const auto& frame : *wiggle->amplitudeKeyframes) { f.frames.emplace_back(frame.timeMs, frame.value); }
            }
            out.push_back(std::move(f));
        } else if (const auto* follow = std::get_if<schema::TimelineClipAnimationLinksItemOption0>(&item)) {
            LinkFields f;
            f.target = schema::toJsonString(follow->target);
            f.source = schema::toJsonString(follow->source);
            f.sourceClipId = follow->sourceClipId;
            f.timeOffsetMs = follow->timeOffsetMs.value_or(0.0);
            f.loop = follow->loop.value_or(false);
            f.scale = follow->scale.value_or(1.0);
            f.offset = follow->offset.value_or(0.0);
            out.push_back(std::move(f));
        } else {
            out.push_back(linkFromJson(std::get<QJsonValue>(item).toObject()));  // json-boundary: a link that failed to decode
        }
    }
    return out;
}
AnimatedProps resolveAnimated(const Clip& clip, const std::optional<ClipTransform>& layerTransform, double opacity,
                              const scene::Camera2D* camera, double timeMs, double w, double h,
                              const std::unordered_map<std::string, const Clip*>& sources, double opacityCoverage,
                              std::optional<double> flexWidth = {}, const QJsonArray& mediaTracks = {}) {
    const double t = steppedTime(clip, timeMs);
    AnimatedProps props;
    props.transform = layerTransform;
    props.opacity = opacity;
    props.borderRadius = clip.node.get().borderRadiusOr();
    const auto& anims = sceneOf(clip).animations;
    if (!anims->empty()) {
        const auto compiledPtr = compiledFor(anims, clip, w, h, flexWidth);
        const auto& compiled = *compiledPtr;
        props.borderRadius = scene::animatedBorderRadius(props.borderRadius, preview::animationsJson(clip.node.get()), compiled, t - clip.startMs);  // json-boundary: scene::animatedBorderRadius takes a QJsonArray
        if (!compiled.empty()) {
            const auto s = scene::sampleAnimations(compiled, t - clip.startMs, clipSourceMsAt(clip, steppedTime(clip, t)));
            props.sample = s;
            if (!s.isIdentity()) {
                const ClipTransform base = layerTransform.value_or(identityTransform());
                ClipTransform x;
                x.position.x = s.positionX.value_or(base.position.x) + s.offsetX;
                x.position.y = s.positionY.value_or(base.position.y) + s.offsetY;
                x.scale.x = base.scale.x * s.scale * s.scaleX;
                x.scale.y = base.scale.y * s.scale * s.scaleY;
                x.rotation = base.rotation + s.rotation;
                x.anchor = (!s.anchorX && !s.anchorY) ? base.anchor
                                                       : Vec2{s.anchorX.value_or(base.anchor.x), s.anchorY.value_or(base.anchor.y)};
                x.depthPx = base.depthPx;
                if (base.rotationX || s.rotationX != 0) x.rotationX = base.rotationX.value_or(0) + s.rotationX;
                if (base.rotationY || s.rotationY != 0) x.rotationY = base.rotationY.value_or(0) + s.rotationY;
                x.perspective = base.perspective;
                props.transform = x;
                props.opacity = opacity * s.opacity;
                props.mask = s.mask;
            }
        }
    }
    if (const auto keyedRadius = paramCurveAt(clip, u"borderRadius", t)) props.borderRadius = std::max(0.0, *keyedRadius);
    const auto keyedPerspective = paramCurveAt(clip, u"perspective", t);
    const auto keyedDepth = paramCurveAt(clip, u"depthPx", t);
    if (keyedPerspective || keyedDepth) {
        auto transform = props.transform.value_or(identityTransform());
        // The fold of `perspective` is a replace, and of `depthPx` an add, as the keyframe rows compose them.
        if (keyedPerspective && *keyedPerspective > 0) transform.perspective = *keyedPerspective;
        if (keyedDepth) transform.depthPx = transform.depthPx.value_or(0) + *keyedDepth;
        props.transform = transform;
    }
    if (const auto offset = motion::resolveTrackBinding(clip, mediaTracks, sources, t, w, h)) {
        auto transform = props.transform.value_or(identityTransform());
        transform.position.x += offset->x;
        transform.position.y += offset->y;
        transform.scale.x *= offset->scale;
        transform.scale.y *= offset->scale;
        transform.rotation += offset->rotation;
        props.transform = transform;
    }
    for (const auto& link : animationLinkFields(clip.node.get())) {
        const QString& target = link.target;
        std::optional<double> result;
        if (link.kind == u"wiggle") {
            double amplitude = link.amplitude;
            const auto& frames = link.frames;
            const double local = t - clip.startMs;
            std::optional<std::pair<double, double>> before, after;
            for (const auto& frame : frames) {
                const double t = frame.first, v = frame.second;
                if (t <= local && (!before || t > before->first)) {
                    before = {t, v};
                }
                if (t >= local && (!after || t < after->first)) {
                    after = {t, v};
                }
            }
            if (before && after && before->first != after->first) {
                amplitude = before->second +
                            (after->second - before->second) * (local - before->first) / (after->first - before->first);
            } else if (before) {
                amplitude = before->second;
            } else if (after) {
                amplitude = after->second;
            }
            const double position = t * std::max(0.0, link.frequencyHz) / 1000;
            const double index = std::floor(position), t = position - index, smooth = t * t * (3 - 2 * t),
                         seed = link.seed;
            const auto hash = [seed](double i) {
                const double n = std::sin(seed * 127.1 + i * 311.7) * 43758.5453123;
                return (n - std::floor(n)) * 2 - 1;
            };
            result = (target == u"scale" || target == u"opacity" ? 1.0 : 0.0) +
                     amplitude * (hash(index) * (1 - smooth) + hash(index + 1) * smooth);
        } else {
            const auto it = sources.find(link.sourceClipId.toStdString());
            if (it == sources.end() || it->second->durationMs <= 0) {
                continue;
            }
            const Clip& source = *it->second;
            double at = t + link.timeOffsetMs;
            if (link.loop) {
                at = source.startMs + std::fmod(std::fmod(at - source.startMs, source.durationMs) + source.durationMs,
                                                source.durationMs);
            }
            const double stepped = steppedTime(source, at);
            const auto compiled = compiledFor(sceneOf(source).animations, source, w, h);
            const auto sample =
                scene::sampleAnimations(*compiled, stepped - source.startMs, clipSourceMsAt(source, stepped));
            const auto base = source.transform.value_or(identityTransform());
            const QString channel = link.source;
            if (channel == u"positionX") {
                result = sample.positionX.value_or(base.position.x) + sample.offsetX;
            } else if (channel == u"positionY") {
                result = sample.positionY.value_or(base.position.y) + sample.offsetY;
            } else if (channel == u"rotation") {
                result = base.rotation + sample.rotation;
            } else if (channel == u"scale") {
                result = (base.scale.x + base.scale.y) / 2 * sample.scale;
            } else if (channel == u"opacity") {
                result = source.opacity * sample.opacity;
            }
            if (result) {
                result = *result * link.scale + link.offset;
            }
        }
        if (!result) {
            continue;
        }
        auto transform = props.transform.value_or(identityTransform());
        if (target == u"positionX") {
            transform.position.x = *result;
        } else if (target == u"positionY") {
            transform.position.y = *result;
        } else if (target == u"rotation") {
            transform.rotation = *result;
        } else if (target == u"scale") {
            transform.scale = {*result, *result};
        } else if (target == u"opacity") {
            props.opacity = std::clamp(*result * opacityCoverage, 0.0, 1.0);
        } else {
            continue;
        }
        props.transform = transform;
    }
    if (camera && props.transform) {
        const auto [placed, blur] = resolveCamera(*props.transform, sampleCamera(*camera, t));
        props.transform = placed;
        props.cameraBlur = blur;
    }
    return props;
}

// ── layoutClipsAt ─────────────────────────────────────────────────────────

// The animated text style of each text clip with animations under a flex
// group: its size moves the tree, so the layout reads it at this frame.
std::unordered_map<std::string, scene::TextStyle> flexTextStylesAt(const std::vector<const Clip*>& clips, double t,
                                                                   double w, double h) {
    std::unordered_map<std::string, scene::TextStyle> out;
    std::unordered_map<std::string, const Clip*> byId;
    for (const Clip* c : clips) byId[c->id] = c;
    const auto inFlexTree = [&](const Clip& clip) {
        std::string cursor = sceneOf(clip).parentId;
        for (int hops = 0; !cursor.empty() && hops < 64; hops++) {
            const auto it = byId.find(cursor);
            if (it == byId.end()) return false;
            if (preview::layoutIsFlex(it->second->node.get())) return true;
            cursor = sceneOf(*it->second).parentId;
        }
        return false;
    };
    for (const Clip* c : clips) {
        const auto& cnode = c->node.get();
        const QJsonArray animations = preview::animationsJson(cnode);  // json-boundary: scene and motion parsers take QJsonObject or QJsonArray
        if (!preview::fieldIsObject(cnode.textStyle(), cnode.extras, u"textStyle") || animations.isEmpty() || !inFlexTree(*c)) continue;
        const auto& s = sceneOf(*c);
        const auto compiled = compiledFor(s.animations, *c, w, h);
        const double localMs = steppedTime(*c, t) - c->startMs;
        out.emplace(c->id, scene::animatedTextStyle(scene::parseTextStyle(preview::textStyleJson(cnode)), animations, *compiled, localMs));  // json-boundary: scene and motion parsers take QJsonObject or QJsonArray
    }
    return out;
}

// The layout cache (`layoutCache` in layout.ts): one layout per document
// revision, canvas size and set of animated text styles. A ticker's layout
// changes only when its text does, so playback hits the cache between
// changes. Registered measurers bypass this fallback cache because font
// metrics can change independently of the document. Shared by GUI/render threads.
struct FlexCacheEntry {
    std::uint64_t revision = 0;
    double w = 0, h = 0;
    std::string textKey;
    std::shared_ptr<const scene::FlexResult> result;
};
// native-rules #14: global mutable state
std::mutex gFlexMutex;
// native-rules #14: global mutable state
std::deque<FlexCacheEntry> gFlexCache;  // most recent first
// native-rules #14: global mutable state
std::atomic<std::uint64_t> gFlexHits{0}, gFlexMisses{0};
constexpr size_t kFlexCacheMax = 64;

// The animated styles as a key: every field the text box reads.
std::string textStylesKey(const std::unordered_map<std::string, scene::TextStyle>& styles) {
    std::vector<const std::pair<const std::string, scene::TextStyle>*> sorted;
    for (const auto& e : styles) sorted.push_back(&e);
    std::sort(sorted.begin(), sorted.end(), [](const auto* a, const auto* b) { return a->first < b->first; });
    QByteArray key;
    const auto num = [&key](const std::optional<double>& v) {
        key += v ? QByteArray::number(*v, 'g', 17) : QByteArray("-");
        key += '\x1f';
    };
    for (const auto* e : sorted) {
        const scene::TextStyle& s = e->second;
        key += QByteArray::fromStdString(e->first) + '\x1f' + s.text.toUtf8() + '\x1f' + s.align.toUtf8() + '\x1f' +
               s.verticalAlign.toUtf8() + '\x1f';
        num(s.fontSizePx);
        num(s.lineHeight);
        num(s.letterSpacingPx);
        num(s.maxWidthFrac);
        key += '\x1e';
    }
    return key.toStdString();
}

std::shared_ptr<const scene::FlexResult> flexLayoutFor(const Timeline& timeline, const std::vector<const Clip*>& clips,
                                                       double t, double w, double h, const scene::MeasureText& measure) {
    const auto styles = flexTextStylesAt(clips, t, w, h);
    if (timeline.revision == 0 || measure) {
        gFlexMisses.fetch_add(1, std::memory_order_relaxed);
        return std::make_shared<const scene::FlexResult>(scene::resolveClipLayouts(clips, w, h, styles, measure));
    }
    const std::string key = textStylesKey(styles);
    {
        std::lock_guard lock(gFlexMutex);
        for (auto it = gFlexCache.begin(); it != gFlexCache.end(); ++it) {
            if (it->revision == timeline.revision && it->w == w && it->h == h && it->textKey == key) {
                FlexCacheEntry hit = *it;
                gFlexCache.erase(it);
                gFlexCache.push_front(hit);
                gFlexHits.fetch_add(1, std::memory_order_relaxed);
                return hit.result;
            }
        }
    }
    gFlexMisses.fetch_add(1, std::memory_order_relaxed);
    auto result = std::make_shared<const scene::FlexResult>(scene::resolveClipLayouts(clips, w, h, styles));
    std::lock_guard lock(gFlexMutex);
    gFlexCache.push_front(FlexCacheEntry{timeline.revision, w, h, key, result});
    if (gFlexCache.size() > kFlexCacheMax) gFlexCache.pop_back();
    return result;
}

// ── temporal.ts ───────────────────────────────────────────────────────────

std::vector<const Clip*> expandTemporal(const std::vector<Clip>& clips, std::deque<Clip>& store) {
    std::vector<const Clip*> out;
    out.reserve(clips.size());
    for (const Clip& clip : clips) {
        const auto& s = sceneOf(clip);
        if (!s.repeater && !s.temporalEcho) {
            out.push_back(&clip);
            continue;
        }
        std::vector<const Clip*> instances{&clip};
        if (s.repeater) {
            const auto& r = *s.repeater;
            const int count = r.count;
            const int columns = r.columns.value_or(count);
            for (int index = 1; index < count; index++) {
                Clip copy = clip;
                const ClipTransform base = clip.transform.value_or(identityTransform());
                const int column = index % columns;
                const int row = index / columns;
                ClipTransform x = base;
                x.position.x = base.position.x + column * r.stepX + row * r.rowStepX;
                x.position.y = base.position.y + column * r.stepY + row * r.rowStepY;
                copy.transform = x;
                copy.id = clip.id + ":repeat:" + std::to_string(index);
                copy.name = clip.name + " " + std::to_string(index + 1);
                copy.startMs = clip.startMs + index * r.timeStepMs;
                auto cs = std::make_shared<scene::ClipScene>(s);
                cs->repeater.reset();
                preview::editClipNode(copy, [](schema::TimelineClip& n) {
                    if (n.layout()) { n.editCold([](auto& cold) { cold.layout.reset(); }); }
                    n.extras.remove("layout");
                });
                const double hue = index * r.hueDegrees, brightness = index * r.brightness;
                if (hue != 0 || brightness != 0) {
                    cs->anyEnabledEffect = true;
                    auto effects = preview::effectsJson(copy.node.get());  // json-boundary: scene and motion parsers take QJsonObject or QJsonArray
                    const double wrapped = std::fmod(std::fmod(hue + 180, 360) + 360, 360) - 180;
                    effects.append(QJsonObject{{"id", "repeater-color"}, {"type", "color"}, {"enabled", true},
                        {"hue", wrapped}, {"brightness", std::clamp(brightness, -1.0, 1.0)}});
                    preview::editClipNode(copy, [&effects](schema::TimelineClip& n) {
                        schema::List<schema::ClipEffect> list;
                        for (const auto& e : effects) { list = list.push_back(schema::fromJson_ClipEffect(e)); }
                        n.effects = list;
                        n.extras.remove("effects");
                    });
                }
                copy.scene = cs;
                store.push_back(std::move(copy));
                instances.push_back(&store.back());
            }
        }
        for (const Clip* instance : instances) {
            out.push_back(instance);
            const auto& is = sceneOf(*instance);
            if (!is.temporalEcho) continue;
            const auto& echo = *is.temporalEcho;
            for (int index = echo.copies; index >= 1; index--) {
                Clip copy = *instance;
                copy.id = instance->id + ":echo:" + std::to_string(index);
                copy.name = instance->name + " echo " + std::to_string(index);
                preview::editClipNode(copy, [](schema::TimelineClip& n) {
                    if (n.layout()) { n.editCold([](auto& cold) { cold.layout.reset(); }); }
                    n.extras.remove("layout");
                });
                copy.startMs = instance->startMs + index * echo.intervalMs;
                copy.opacity = instance->opacity * std::pow(echo.opacityDecay, index);
                auto cs = std::make_shared<scene::ClipScene>(is);
                cs->repeater.reset();
                cs->temporalEcho.reset();
                copy.scene = cs;
                store.push_back(std::move(copy));
                out.push_back(&store.back());
            }
        }
    }
    return out;
}

// ── groups (resolveGroups) ────────────────────────────────────────────────

struct Precomposite {
    double opacity = 1;
    std::string blendMode;
    bool effects = false;
    std::optional<LayerTransition> transition;
    std::string parentSurfaceId;
};

struct ResolvedGroup {
    std::optional<Mat4> matrix;
    double opacity = 1;
    double windowStart = 0, windowEnd = 0;
    bool cycle = false;
    std::string surfaceId;
    std::optional<Precomposite> precomposite;
    bool cameraApplied = false;
};

std::unordered_map<std::string, ResolvedGroup> resolveGroups(
    const std::vector<const Clip*>& clips, double t, double w, double h,
    const std::unordered_map<std::string, LayerTransition>& transitions, const scene::Camera2D* camera,
    const std::unordered_map<std::string, const Clip*>& sources, const QJsonArray& mediaTracks) {
    std::unordered_map<std::string, const Clip*> groupById;
    std::vector<std::string> order;
    for (const Clip* c : clips) {
        if (c->mediaType != MediaType::Group) continue;
        if (!groupById.count(c->id)) order.push_back(c->id);
        groupById[c->id] = c;
    }
    if (order.empty()) return {};
    std::unordered_set<std::string> adjusted;
    for (const Clip* c : clips) {
        if (c->mediaType != MediaType::Adjustment || sceneOf(*c).parentId.empty()) continue;
        if (isActiveAt(*c, t)) adjusted.insert(sceneOf(*c).parentId);
    }
    std::unordered_map<std::string, ResolvedGroup> resolved;
    for (const std::string& gid : order) {
        if (resolved.count(gid)) continue;
        std::vector<const Clip*> chain;
        std::unordered_set<std::string> walked;
        const Clip* cursor = groupById[gid];
        bool cycle = false;
        while (cursor && !resolved.count(cursor->id)) {
            if (walked.count(cursor->id)) {
                cycle = true;
                break;
            }
            walked.insert(cursor->id);
            chain.push_back(cursor);
            const std::string& p = sceneOf(*cursor).parentId;
            const auto it = p.empty() ? groupById.end() : groupById.find(p);
            cursor = it == groupById.end() ? nullptr : it->second;
        }
        std::optional<ResolvedGroup> inherited;
        if (cursor) inherited = resolved[cursor->id];
        for (int i = static_cast<int>(chain.size()) - 1; i >= 0; i--) {
            const Clip& current = *chain[i];
            const std::optional<ResolvedGroup> parent = cycle ? std::nullopt : inherited;
            ResolvedGroup entry;
            entry.windowStart = std::max(current.startMs, parent ? parent->windowStart : -INFINITY);
            entry.windowEnd = std::min(current.startMs + current.durationMs, parent ? parent->windowEnd : INFINITY);
            if (t < entry.windowStart || t >= entry.windowEnd) {
                entry.opacity = 0;
                entry.cycle = cycle;
                resolved[current.id] = entry;
                inherited = entry;
                continue;
            }
            const AnimatedProps own = resolveAnimated(current, current.transform, current.opacity, nullptr, t, w, h, sources, 1.0, {}, mediaTracks);
            const bool spatial = camera && !(parent && parent->cameraApplied) && own.transform && own.transform->depthPx;
            std::optional<ClipTransform> placed = own.transform;
            bool dofBlur = false;
            if (spatial) {
                const auto [x, blur] = resolveCamera(*own.transform, sampleCamera(*camera, t));
                placed = x;
                dofBlur = blur;
            }
            const auto trIt = transitions.find(current.id);
            const std::optional<LayerTransition> transition =
                trIt == transitions.end() ? std::nullopt : std::optional<LayerTransition>(trIt->second);
            const auto& cs = sceneOf(current);
            const bool precompose = adjusted.count(current.id) || transition ||
                                    (current.transitionIn && current.transitionIn->durationMs > 0) ||
                                    cs.blendMode != "normal" || cs.anyEnabledEffect || dofBlur;
            const double folded = (parent ? parent->opacity : 1) * own.opacity;
            entry.opacity = precompose ? 1 : folded;
            entry.cameraApplied = spatial || (parent && parent->cameraApplied);
            entry.matrix = buildTransformMatrix(placed.value_or(identityTransform()), Vec2{1, 1}, w, h,
                                                parent ? parent->matrix : std::nullopt);
            entry.cycle = cycle;
            if (precompose) {
                entry.surfaceId = current.id;
                Precomposite pc;
                pc.opacity = clamp01(folded * (transition ? transition->opacity : 1));
                pc.blendMode = cs.blendMode;
                pc.effects = cs.anyEnabledEffect || dofBlur;
                pc.transition = transition;
                pc.parentSurfaceId = parent ? parent->surfaceId : std::string();
                entry.precomposite = pc;
            } else {
                entry.surfaceId = parent ? parent->surfaceId : std::string();
            }
            resolved[current.id] = entry;
            inherited = entry;
        }
    }
    return resolved;
}

std::optional<std::string> effectiveAssetId(const Clip& clip) {
    if (clip.status == "generated" || clip.status == "stale" || clip.status == "locked" || clip.status == "generating") {
        if (preview::fieldPresent(clip.node.get().currentAssetId(), clip.node.get().extras, u"currentAssetId")) return sceneOf(clip).currentAssetId;
    }
    return std::nullopt;
}

// `layerTime` gives a clip's own time in this shutter sample, as its transform reads it. It is only
// asked of a clip with param curves.
template <typename LayerTime>
double depthOf(const Clip& c, const LayerTime& layerTime) {
    const double base = c.transform && c.transform->depthPx ? *c.transform->depthPx : 0.0;
    if (!sceneOf(c).paramCurves) return base;
    return base + paramCurveAt(c, u"depthPx", steppedTime(c, layerTime(c))).value_or(0.0);
}
bool isEcho(const Clip& c) { return c.id.find(":echo:") != std::string::npos; }

template <typename LayerTime>
bool drawOrderLess(const Clip* a, const Clip* b, const LayerTime& layerTime) {
    const double depth = depthOf(*a, layerTime) - depthOf(*b, layerTime);
    if (depth != 0) return depth < 0;
    const int ae = isEcho(*a) ? 0 : 1;
    const int be = isEcho(*b) ? 0 : 1;
    if (ae != be) return ae < be;
    return a->startMs < b->startMs;
}

QJsonArray matrixJson(const Mat4& m) {  // json-boundary: scene and motion parsers take QJsonObject or QJsonArray
    QJsonArray a;
    for (float v : m) a.append(static_cast<double>(v));
    return a;
}

QJsonObject transitionJson(const LayerTransition& t) {  // json-boundary: scene and motion parsers take QJsonObject or QJsonArray
    QJsonObject o{{QStringLiteral("type"), QString::fromStdString(t.type)},
                  {QStringLiteral("role"), QString::fromStdString(t.role)},
                  {QStringLiteral("progress"), t.progress},
                  {QStringLiteral("opacity"), t.opacity}};
    if (t.scale) o.insert(QStringLiteral("scale"), *t.scale);
    if (t.offset) o.insert(QStringLiteral("offset"), QJsonObject{{QStringLiteral("x"), t.offset->x}, {QStringLiteral("y"), t.offset->y}});
    if (t.mask) {
        o.insert(QStringLiteral("mask"), QJsonObject{{QStringLiteral("direction"), QString::fromStdString(t.mask->direction)},
                                                     {QStringLiteral("progress"), t.mask->progress},
                                                     {QStringLiteral("softness"), t.mask->softness}});
    }
    if (t.solidColor) {
        o.insert(QStringLiteral("solid"), QJsonObject{{QStringLiteral("color"), QString::fromStdString(*t.solidColor)},
                                                      {QStringLiteral("opacity"), t.solidOpacity}});
    }
    if (t.effect) o.insert(QStringLiteral("effect"), *t.effect);
    if (t.iris) {
        o.insert(QStringLiteral("iris"), QJsonObject{{QStringLiteral("progress"), t.iris->first},
                                                     {QStringLiteral("softness"), t.iris->second}});
    }
    return o;
}

}  // namespace

double fadeShapeGain(const std::string& shape, double t) {
    const double x = clamp01(t);
    if (shape == "sCurve") return (1.0 - std::cos(x * kPi)) / 2.0;
    if (shape == "plus3dB") return std::sin(x * kPi / 2.0);
    if (shape == "minus3dB") return (2.0 / kPi) * std::asin(x);
    return x;
}

double clipFadeGain(const Clip& clip, double msIntoClip) {
    const double span = std::max(0.0, clip.durationMs);
    if (msIntoClip < 0.0 || msIntoClip > span) return 0.0;
    const auto cap = [span](double ms) { return std::min(span, std::max(0.0, std::isfinite(ms) ? ms : 0.0)); };
    double fadeIn = cap(clip.fadeInMs);
    double fadeOut = cap(clip.fadeOutMs);
    if (fadeIn + fadeOut > span) {
        fadeIn = std::min(fadeIn, span / 2.0);
        fadeOut = std::min(fadeOut, span / 2.0);
    }
    double gain = 1.0;
    if (fadeIn > 0.0 && msIntoClip < fadeIn) gain = std::min(gain, fadeShapeGain(clip.fadeInShape, msIntoClip / fadeIn));
    if (fadeOut > 0.0 && msIntoClip > span - fadeOut) {
        gain = std::min(gain, fadeShapeGain(clip.fadeOutShape, (span - msIntoClip) / fadeOut));
    }
    return gain;
}

double clipSourceMsAt(const Clip& clip, double timeMs) {
    if (auto mapped = mappedSourceTime(clip, timeMs)) { return *mapped; }
    const double rate = clip.speedBaked ? 1.0 : std::max(0.0001, clip.speedMultiplier);
    return std::max(0.0, (timeMs - clip.startMs) * rate + clip.inPointMs);
}

FlexCacheStats flexLayoutCacheStats() {
    return FlexCacheStats{gFlexHits.load(std::memory_order_relaxed), gFlexMisses.load(std::memory_order_relaxed)};
}

std::unordered_map<std::string, double> transitionOpacitiesAt(const Timeline& timeline, double timeMs) {
    std::vector<const Clip*> clips;
    for (const Clip& c : timeline.clips) clips.push_back(&c);
    std::unordered_map<std::string, double> out;
    for (const auto& [id, tr] : resolveDocumentTransitions(clips, timeMs)) out.emplace(id, tr.opacity);
    return out;
}

Vec2 containBaseScale(double layerWidth, double layerHeight, double canvasWidth, double canvasHeight) {
    if (canvasWidth == 0 || canvasHeight == 0 || layerWidth == 0 || layerHeight == 0) return Vec2{1, 1};
    const double canvasAspect = canvasWidth / canvasHeight;
    const double layerAspect = layerWidth / layerHeight;
    if (layerAspect > canvasAspect) return Vec2{1, canvasAspect / layerAspect};
    return Vec2{layerAspect / canvasAspect, 1};
}

Mat4 buildTransformMatrix(const ClipTransform& t, Vec2 base, double width, double height, const std::optional<Mat4>& parent) {
    // Every store rounds to float, as into the web's Float32Array; every
    // expression reads the rounded values back as doubles.
    Mat4 m{};
    const auto f = [](double v) { return static_cast<float>(v); };
    const auto d = [&m](int i) { return static_cast<double>(m[i]); };
    const double sx = base.x * t.scale.x;
    const double sy = base.y * t.scale.y;
    const double cosR = std::cos(t.rotation);
    const double sinR = -std::sin(t.rotation);
    const double aspect = width > 0 && height > 0 ? width / height : 1;
    const double r00 = cosR;
    const double r01 = -sinR / aspect;
    const double r10 = sinR * aspect;
    const double r11 = cosR;
    const double tx = width == 0 ? 0 : (t.position.x / width) * 2;
    const double ty = height == 0 ? 0 : -(t.position.y / height) * 2;
    const double ax = (t.anchor.x - 0.5) * 2;
    const double ay = (t.anchor.y - 0.5) * 2;
    m[0] = f(r00 * sx);
    m[1] = f(r10 * sx);
    m[4] = f(r01 * sy);
    m[5] = f(r11 * sy);
    m[10] = 1;
    m[12] = f(tx + ax - (d(0) * ax + d(4) * ay));
    m[13] = f(ty + ay - (d(1) * ax + d(5) * ay));
    m[15] = 1;
    const double rx = t.rotationX.value_or(0) * kPi / 180;
    const double ry = t.rotationY.value_or(0) * kPi / 180;
    if (rx != 0 || ry != 0) {
        const double cosX = std::cos(rx);
        const double sinX = std::sin(rx);
        const double cosY = std::cos(ry);
        const double sinY = std::sin(ry);
        const double xFromX = cosY * sx;
        const double yFromX = -aspect * sinX * sinY * sx;
        const double yFromY = cosX * sy;
        m[0] = f(r00 * xFromX + r01 * yFromX);
        m[1] = f(r10 * xFromX + r11 * yFromX);
        m[4] = f(r01 * yFromY);
        m[5] = f(r11 * yFromY);
        if (t.perspective && *t.perspective > 0) {
            m[3] = f(cosX * sinY * sx * width / (2 * *t.perspective));
            m[7] = f(sinX * sy * height / (2 * *t.perspective));
        }
        m[12] = f(tx + ax - (d(0) * ax + d(4) * ay));
        m[13] = f(ty + ay - (d(1) * ax + d(5) * ay));
        m[15] = f(1 - d(3) * ax - d(7) * ay);
    }
    if (parent) {
        const Mat4& p = *parent;
        if (m[3] != 0 || m[7] != 0 || p[3] != 0 || p[7] != 0) {
            Mat4 r{};
            for (int col = 0; col < 4; col++) {
                for (int row = 0; row < 4; row++) {
                    for (int k = 0; k < 4; k++) {
                        r[col * 4 + row] = f(static_cast<double>(r[col * 4 + row]) +
                                             static_cast<double>(p[k * 4 + row]) * static_cast<double>(m[col * 4 + k]));
                    }
                }
            }
            m = r;
        } else {
            const double a0 = m[0], a1 = m[1], a4 = m[4], a5 = m[5], a12 = m[12], a13 = m[13];
            const double p0 = p[0], p1 = p[1], p4 = p[4], p5 = p[5], p12 = p[12], p13 = p[13];
            m[0] = f(p0 * a0 + p4 * a1);
            m[1] = f(p1 * a0 + p5 * a1);
            m[4] = f(p0 * a4 + p4 * a5);
            m[5] = f(p1 * a4 + p5 * a5);
            m[12] = f(p0 * a12 + p4 * a13 + p12);
            m[13] = f(p1 * a12 + p5 * a13 + p13);
        }
    }
    return m;
}

std::pair<int, int> croppedSourceSize(const std::array<float, 4>& sourceRect, int sourceWidth, int sourceHeight) {
    if (sourceRect == std::array<float, 4>{0, 0, 1, 1} || sourceWidth <= 0 || sourceHeight <= 0) {
        return {sourceWidth, sourceHeight};
    }
    const auto extentPx = [](int sourceSize, float origin, float extent) {
        const int start = static_cast<int>(std::floor(static_cast<double>(origin) * sourceSize));
        const int size = static_cast<int>(std::round(static_cast<double>(extent) * sourceSize));
        return std::max(1, std::min(size, sourceSize - start));
    };
    return {extentPx(sourceWidth, sourceRect[0], sourceRect[2]),
            extentPx(sourceHeight, sourceRect[1], sourceRect[3])};
}

Mat4 layerDrawMatrix(const ActiveLayer& layer, int sourceWidth, int sourceHeight, int canvasWidth, int canvasHeight) {
    if (layer.kind == "caption") {
        return buildTransformMatrix(identityTransform(), Vec2{1, 1}, canvasWidth, canvasHeight);
    }
    const auto placed = transitionTransform(layer.transform, layer.transition, canvasWidth, canvasHeight);
    return buildTransformMatrix(placed.value_or(identityTransform()),
                                containBaseScale(sourceWidth, sourceHeight, canvasWidth, canvasHeight), canvasWidth,
                                canvasHeight, layer.parentMatrix);
}

std::array<float, 16> layerMatrix(const ClipTransform& transform, int sourceWidth, int sourceHeight, int canvasWidth,
                                  int canvasHeight) {
    if (canvasWidth <= 0 || canvasHeight <= 0 || sourceWidth <= 0 || sourceHeight <= 0) return Mat4{};
    return buildTransformMatrix(transform, containBaseScale(sourceWidth, sourceHeight, canvasWidth, canvasHeight),
                                canvasWidth, canvasHeight);
}

motion::Shutter resolveFrameShutter(const Timeline& timeline, double frameTimeMs, double frameMs) {
    const bool anyMotionBlur = std::any_of(timeline.clips.begin(), timeline.clips.end(), [](const Clip& clip) {
        const auto& node = clip.node.get();
        return node.motionBlur().has_value() || node.extras.contains(u"motionBlur");
    });
    if (!anyMotionBlur) {
        return motion::Shutter{1, 0};
    }
    std::deque<Clip> store;
    const auto expanded = expandTemporal(timeline.clips, store);
    return motion::frameShutter(timeline, expanded, frameTimeMs, frameMs);
}

SceneFrame evaluateScene(const Timeline& timeline, double timeMs) {
    return evaluateSceneTap(timeline, timeMs, timeMs, 0, 1);
}

SceneFrame evaluateSceneTap(const Timeline& timeline, double timeMs, double frameTimeMs,
                            int sampleIndex, int sampleCount) {
    const auto layerTime = [&](const Clip& clip) {
        if (sampleCount <= 1) { return frameTimeMs; }
        const auto& node = clip.node.get();
        if (!node.motionBlur().has_value() && !node.extras.contains(u"motionBlur")) { return frameTimeMs; }
        return motion::layerShutterTime(preview::motionBlurHolder(node), frameTimeMs, sampleIndex, sampleCount,  // json-boundary: scene and motion parsers take QJsonObject or QJsonArray
                                        (timeline.fps > 0 ? 1000.0 / timeline.fps : 1000.0 / 30.0));
    };
    const auto hooks = sceneHooks();
    std::vector<ContextLayerDecorator> contextLayers;
    std::vector<ContextGroupDecorator> contextGroups;
    std::vector<ContextAdjustmentDecorator> contextAdjustments;
    for (const auto& hook : hooks.layers) {
        if (const auto* context = hook.target<ContextAdjustmentHook>(); context && context->decorate) {
            contextAdjustments.push_back(context->decorate);
        }
        if (const auto* context = hook.target<ContextLayerHook>(); context && context->decorate) {
            contextLayers.push_back(context->decorate);
        }
    }
    for (const auto& hook : hooks.groups) {
        if (const auto* context = hook.target<ContextGroupHook>(); context && context->decorate) {
            contextGroups.push_back(context->decorate);
        }
    }
    std::unordered_map<std::string, const Track*> trackById;
    trackById.reserve(timeline.tracks.size());
    for (const auto& track : timeline.tracks) { trackById.emplace(track.id, &track); }
    const auto decorationContext = [&](const Clip& clip, double evaluationTimeMs, double sampleTimeMs) {
        const auto track = trackById.find(clip.trackId);
        return SceneDecorationContext{timeline, track == trackById.end() ? nullptr : track->second,
            evaluationTimeMs, timeMs, timeline.fps, static_cast<long long>(std::floor(sampleTimeMs * timeline.fps / 1000))};
    };
    const double W = timeline.width;
    const double H = timeline.height;
    const scene::Camera2D* camera =
        timeline.scene && timeline.scene->camera2d ? &*timeline.scene->camera2d : nullptr;

    std::deque<Clip> store;
    std::vector<const Clip*> clips = expandTemporal(timeline.clips, store);
    for (const Clip*& clip : clips) {
        const auto track = trackById.find(clip->trackId);
        if (track == trackById.end()) { continue; }
        for (const auto& provider : hooks.clipAnimations) {
            if (auto animation = provider(*track->second, *clip)) {
                Clip patched = *clip;
                preview::editClipNode(patched, [&animation](schema::TimelineClip& n) {
                    schema::List<schema::ClipAnimation> list = n.animations.value_or(schema::List<schema::ClipAnimation>{});
                    n.animations = list.push_back(schema::ClipAnimation::fromJson(*animation));  // json-boundary: scene and motion parsers take QJsonObject or QJsonArray
                    n.extras.remove("animations");
                });
                auto clipScene = std::make_shared<scene::ClipScene>(sceneOf(patched));
                auto definitions = std::make_shared<std::vector<scene::AnimationDef>>(*clipScene->animations);
                const auto added = scene::parseAnimations(QJsonArray{*animation});
                definitions->insert(definitions->end(), added.begin(), added.end());
                clipScene->animations = std::move(definitions);
                patched.scene = std::move(clipScene);
                store.push_back(std::move(patched));
                clip = &store.back();
            }
        }
    }
    std::optional<QJsonObject> cachedTempoJson;
    const auto resolveBeat = [&](const Clip* clip) -> const Clip* {
        const auto& definitions = sceneOf(*clip).animations;
        if (!definitions || std::none_of(definitions->begin(), definitions->end(), [](const auto& def) { return def.hasBeat; })) {
            return clip;
        }
        if (!cachedTempoJson) {
            cachedTempoJson = preview::tempoJson(timeline.document());  // json-boundary: scene and motion parsers take QJsonObject or QJsonArray
        }
        const auto resolved = motion::resolvedBeatDefinitions(definitions, preview::animationsJson(clip->node.get()),  // json-boundary: scene and motion parsers take QJsonObject or QJsonArray
                                                             clip->startMs, *cachedTempoJson);
        if (resolved == definitions) {
            return clip;
        }
        Clip patched = *clip;
        auto clipScene = std::make_shared<scene::ClipScene>(sceneOf(patched));
        clipScene->animations = resolved;
        patched.scene = std::move(clipScene);
        store.push_back(std::move(patched));
        return &store.back();
    };
    for (const Clip*& clip : clips) {
        clip = resolveBeat(clip);
    }
    std::unordered_map<std::string, const Clip*> sources;
    sources.reserve(timeline.clips.size());
    for (const auto& clip : timeline.clips) {
        sources[clip.id] = resolveBeat(&clip);
    }
    std::optional<QJsonArray> cachedMediaTracksJson;
    const auto mediaTracksJson = [&]() -> const QJsonArray& {
        if (!cachedMediaTracksJson) {
            cachedMediaTracksJson = preview::mediaTracksJson(timeline.document());  // json-boundary: scene and motion parsers take QJsonObject or QJsonArray
        }
        return *cachedMediaTracksJson;
    };
    const auto transitions = resolveDocumentTransitions(clips, timeMs);
    // Flex layout (layout.ts) over every clip, active or not. A laid-out
    // group places its children from its resolved transform; a nested flex
    // container with its position zeroed, since its children's boxes already
    // hold its translation (`groupPatchedFor`).
    std::shared_ptr<const scene::FlexResult> flex;
    if (scene::hasFlexLayout(clips)) flex = flexLayoutFor(timeline, clips, timeMs, W, H, hooks.measureText);
    const bool anyGroups = std::any_of(clips.begin(), clips.end(), [](const Clip* c) { return c->mediaType == MediaType::Group; });
    std::unordered_map<std::string, ResolvedGroup> groups;
    if (anyGroups) {
        std::vector<const Clip*> groupClips = clips;
        if (flex && !flex->transforms.empty()) {
            for (const Clip*& c : groupClips) {
                if (c->mediaType != MediaType::Group) continue;
                const auto it = flex->transforms.find(c->id);
                if (it == flex->transforms.end()) continue;
                Clip patched = *c;
                patched.transform = it->second;
                if (preview::layoutIsFlex(patched.node.get())) {
                    patched.transform->position = Vec2{0, 0};
                }
                store.push_back(std::move(patched));
                c = &store.back();
            }
        }
        groups = resolveGroups(groupClips, timeMs, W, H, transitions, camera, sources, mediaTracksJson());
    }

    std::unordered_map<std::string, const Clip*> clipById;
    clipById.reserve(clips.size());
    std::unordered_map<std::string, std::vector<const Clip*>> clipsByTrack;
    clipsByTrack.reserve(timeline.tracks.size());
    for (const Clip* c : clips) {
        clipById[c->id] = c;
        clipsByTrack[c->trackId].push_back(c);
    }
    std::unordered_set<std::string> matteSources;
    for (const Clip* c : clips) {
        const auto& src = sceneOf(*c).matteSource;
        if (!src) continue;
        const auto it = clipById.find(*src);
        if (it == clipById.end() || it->second->mediaType == MediaType::Adjustment) continue;
        matteSources.insert(*src);
    }

    struct Pending {
        ActiveLayer layer;
        const Clip* clip;
        std::optional<ClipTransform> transform;  // before animation
        bool camera = false;
        double opacityCoverage = 1;
    };
    std::vector<Pending> media;
    std::vector<Pending> captions;
    std::unordered_map<std::string, Pending> matteLayers;
    SceneFrame frame;
    // In the order the walk finds them, like the web's Set: equal sort keys
    // keep this order (collectPrecomposites).
    std::vector<std::string> usedSurfaces;
    std::unordered_set<std::string> usedSeen;
    int videoCount = 0;
    int model3dCount = 0;

    std::vector<const Track*> tracks;
    for (const Track& t : timeline.tracks) tracks.push_back(&t);
    std::stable_sort(tracks.begin(), tracks.end(), [](const Track* a, const Track* b) { return a->index < b->index; });

    for (const Track* track : tracks) {
        if (!track->visible) continue;
        const bool isVisual = track->type == TrackType::Video || track->type == TrackType::Overlay;
        if (isVisual && !contextAdjustments.empty()) {
            for (const Clip* clip : clipsByTrack[track->id]) {
                if (clip->mediaType != MediaType::Adjustment || clip->hidden || !isActiveAt(*clip, timeMs)) { continue; }
                const auto parentIt = groups.find(sceneOf(*clip).parentId);
                const auto* parent = parentIt == groups.end() ? nullptr : &parentIt->second;
                if (parent && (timeMs < parent->windowStart || timeMs >= parent->windowEnd)) { continue; }
                const double base = clip->opacity * (parent ? parent->opacity : 1) *
                    clipFadeGain(*clip, timeMs - clip->startMs);
                const auto animated = resolveAnimated(*clip, {}, base, nullptr, timeMs, W, H, sources, (parent ? parent->opacity : 1) * clipFadeGain(*clip, timeMs - clip->startMs), {}, mediaTracksJson());
                SceneAdjustment adjustment;
                adjustment.clipId = clip->id;
                adjustment.trackIndex = track->index;
                adjustment.z = trackZ(track->index);
                adjustment.opacity = clamp01(animated.opacity);
                adjustment.wipe = animated.mask;
                if (parent) { adjustment.precomposeGroupId = parent->surfaceId; }
                const auto context = decorationContext(*clip, steppedTime(*clip, timeMs), timeMs);
                bool accepted = false;
                for (const auto& decorate : contextAdjustments) { accepted = decorate(adjustment, *clip, context) || accepted; }
                if (accepted) { frame.adjustments.push_back(std::move(adjustment)); }
            }
        }
        std::vector<const Clip*> active;
        for (const Clip* c : clipsByTrack[track->id]) {
            if (c->mediaType == MediaType::Group || c->mediaType == MediaType::Adjustment) continue;
            if (c->hidden && !matteSources.count(c->id)) continue;
            if (!isActiveAt(*c, layerTime(*c))) continue;
            active.push_back(c);
        }
        std::stable_sort(active.begin(), active.end(), [](const Clip* a, const Clip* b) { return a->startMs < b->startMs; });
        std::stable_sort(active.begin(), active.end(), [&layerTime](const Clip* a, const Clip* b) { return drawOrderLess(a, b, layerTime); });

        for (const Clip* clipPtr : active) {
            const Clip& clip = *clipPtr;
            const auto& cs = sceneOf(clip);
            const ResolvedGroup* parent = nullptr;
            if (!cs.parentId.empty()) {
                const auto it = groups.find(cs.parentId);
                if (it != groups.end()) parent = &it->second;
            }
            if (parent && (timeMs < parent->windowStart || timeMs >= parent->windowEnd)) continue;
            if (parent && !parent->surfaceId.empty() && usedSeen.insert(parent->surfaceId).second) {
                usedSurfaces.push_back(parent->surfaceId);
            }

            const auto trIt = transitions.find(clip.id);
            const std::optional<LayerTransition> transition =
                trIt == transitions.end() ? std::nullopt : std::optional<LayerTransition>(trIt->second);
            const double fade = (clip.fadeInMs == 0.0 && clip.fadeOutMs == 0.0) ? 1.0 : clipFadeGain(clip, timeMs - clip.startMs);
            const double parentOpacity = parent ? parent->opacity : 1.0;
            const double opacity = clamp01(clip.opacity * parentOpacity * (transition ? transition->opacity : 1.0) * fade);

            ActiveLayer base;
            base.clipId = clip.id;
            base.trackId = clip.trackId;
            base.label = clip.name;
            base.mediaType = clip.mediaType;
            base.trackIndex = track->index;
            base.clipTimeMs = timeMs - clip.startMs;
            base.sourceTimeMs = clipSourceMsAt(clip, steppedTime(clip, layerTime(clip)));
            base.opacity = opacity;
            base.blendMode = cs.blendMode;
            if (parent) base.parentMatrix = parent->matrix;
            if (parent) base.precomposeGroupId = parent->surfaceId;
            base.transition = transition;
            base.sourceWidth = clip.width.value_or(timeline.width);
            base.sourceHeight = clip.height.value_or(timeline.height);
            base.mediaPath = clip.mediaPath;
            base.assetId = effectiveAssetId(clip);
            const bool cameraHere = !(base.parentMatrix && parent && parent->cameraApplied);

            if (cs.hasCaption && !matteSources.count(clip.id)) {
                // A caption layer is pushed straight, so it carries no camera.
                Pending p{base, &clip, clip.transform, false, parentOpacity * (transition ? transition->opacity : 1.0) * fade};
                p.layer.kind = "caption";
                p.layer.trackIndex = kCaptionTrackIndex;
                p.layer.mediaPath.clear();
                captions.push_back(std::move(p));
            }
            if (!isVisual) continue;
            if (clip.mediaType == MediaType::Audio || clip.mediaType == MediaType::Midi) continue;

            const auto emitLayer = [&](const std::string& kind) {
                Pending p{base, &clip, clip.transform, cameraHere, parentOpacity * (transition ? transition->opacity : 1.0) * fade};
                p.layer.kind = kind;
                if (flex) {
                    const auto t = flex->transforms.find(clip.id);
                    if (t != flex->transforms.end()) p.transform = t->second;
                    const auto size = flex->sizes.find(clip.id);
                    if (size != flex->sizes.end() && W > 0 && H > 0) {
                        if (clip.mediaType == MediaType::Shape && cs.hasShapeStyle) {
                            p.layer.flexShapeBox = std::array<double, 4>{0, 0, size->second.width / W, size->second.height / H};
                        } else if (clip.mediaType == MediaType::Text && cs.hasTextStyle) {
                            p.layer.flexTextMaxWidthFrac = std::min(1.0, std::max(0.05, size->second.width / W));
                        }
                    }
                }
                if (matteSources.count(clip.id)) matteLayers.emplace(clip.id, std::move(p));
                else media.push_back(std::move(p));
            };
            if (clip.mediaType == MediaType::Text) {
                if (cs.hasTextStyle) emitLayer("text");
                continue;
            }
            if (clip.mediaType == MediaType::Shape) {
                if (cs.hasShapeStyle) emitLayer("shape");
                continue;
            }
            if (clip.mediaType == MediaType::Model3d) {
                if (!cs.hasModel3dStyle) continue;
                if (effectiveAssetId(clip)) {
                    if (model3dCount >= kMaxModel3dLayers) {
                        frame.dropped.push_back({clip.id, "model3d_layer_cap"});
                        continue;
                    }
                    model3dCount += 1;
                }
                emitLayer("model3d");
                continue;
            }
            const auto assetId = effectiveAssetId(clip);
            if (cs.hasCaption && !assetId) continue;
            if (clip.mediaType == MediaType::Image) {
                emitLayer("image");
                continue;
            }
            if (assetId && !assetId->empty() && !matteSources.count(clip.id)) {
                if (videoCount >= kMaxVideoLayers) {
                    frame.dropped.push_back({clip.id, "video_layer_cap"});
                    continue;
                }
                videoCount += 1;
            }
            emitLayer("video");
        }
    }

    // attachMattes: a layer whose matte source drew nothing is dropped.
    std::vector<Pending> drawn;
    for (Pending& p : media) {
        const auto& cs = sceneOf(*p.clip);
        if (!cs.generatedMatte && cs.matteSource && !matteLayers.count(*cs.matteSource)) {
            const auto it = clipById.find(*cs.matteSource);
            if (it != clipById.end() && it->second->mediaType != MediaType::Adjustment) {
                frame.dropped.push_back({p.clip->id, "matte_source_inactive"});
                continue;
            }
        }
        drawn.push_back(std::move(p));
    }

    // collectPrecomposites
    if (!usedSurfaces.empty()) {
        std::vector<std::string> needed;
        std::unordered_set<std::string> neededSeen;
        for (const std::string& id : usedSurfaces) {
            std::string cursor = id;
            while (!cursor.empty() && neededSeen.insert(cursor).second) {
                needed.push_back(cursor);
                const auto it = groups.find(cursor);
                cursor = it != groups.end() && it->second.precomposite ? it->second.precomposite->parentSurfaceId : std::string();
            }
        }
        std::unordered_map<std::string, int> trackIndexById;
        for (const Track& t : timeline.tracks) trackIndexById[t.id] = t.index;
        const auto depthOfSurface = [&](const std::string& id) {
            int depth = 0;
            auto it = groups.find(id);
            std::string cursor = it != groups.end() && it->second.precomposite ? it->second.precomposite->parentSurfaceId : "";
            while (!cursor.empty()) {
                depth += 1;
                it = groups.find(cursor);
                cursor = it != groups.end() && it->second.precomposite ? it->second.precomposite->parentSurfaceId : "";
            }
            return depth;
        };
        std::vector<std::pair<PrecompositeLayer, double>> out;  // with the group's start
        for (const std::string& id : needed) {
            const auto g = groups.find(id);
            const auto c = clipById.find(id);
            if (g == groups.end() || !g->second.precomposite || c == clipById.end()) continue;
            const auto& pc = *g->second.precomposite;
            PrecompositeLayer layer;
            layer.clipId = id;
            const auto ti = trackIndexById.find(c->second->trackId);
            layer.trackIndex = ti != trackIndexById.end() ? ti->second : kCaptionTrackIndex;
            layer.z = trackZ(layer.trackIndex);
            layer.opacity = pc.opacity;
            layer.blendMode = pc.blendMode;
            layer.effects = pc.effects;
            layer.transition = pc.transition;
            layer.precomposeGroupId = pc.parentSurfaceId;
            out.emplace_back(layer, c->second->startMs);
        }
        std::stable_sort(out.begin(), out.end(), [&](const auto& a, const auto& b) {
            const int depth = depthOfSurface(b.first.clipId) - depthOfSurface(a.first.clipId);
            if (depth != 0) return depth < 0;
            const int track = b.first.trackIndex - a.first.trackIndex;
            if (track != 0) return track < 0;
            return a.second < b.second;
        });
        for (auto& [layer, start] : out) frame.precomposites.push_back(std::move(layer));
    }
    if (!frame.precomposites.empty()) {
        // stackOrderOf: every clip's bottom-to-top order on its track.
        std::unordered_map<std::string, int> stackOrder;
        for (const Track& t : timeline.tracks) {
            std::vector<const Clip*> ordered;
            for (const Clip* c : clipsByTrack[t.id]) {
                if (c->mediaType != MediaType::Adjustment) ordered.push_back(c);
            }
            std::stable_sort(ordered.begin(), ordered.end(), [&layerTime](const Clip* a, const Clip* b) { return drawOrderLess(a, b, layerTime); });
            for (size_t i = 0; i < ordered.size(); i++) stackOrder[ordered[i]->id] = static_cast<int>(i);
        }
        for (Pending& p : drawn) {
            const auto it = stackOrder.find(p.clip->id);
            if (it != stackOrder.end()) p.layer.stackOrder = it->second;
        }
        for (PrecompositeLayer& g : frame.precomposites) {
            const auto it = stackOrder.find(g.clipId);
            if (it != stackOrder.end()) g.stackOrder = it->second;
        }
    }

    for (auto& group : frame.precomposites) {
        const auto found = clipById.find(group.clipId);
        if (found == clipById.end()) { continue; }
        for (const auto& decorate : hooks.groups) { decorate(group, *found->second, timeMs); }
        const auto context = decorationContext(*found->second, timeMs, timeMs);
        for (const auto& decorate : contextGroups) { decorate(group, *found->second, context); }
    }
    std::unordered_map<std::string, const PrecompositeLayer*> surfaceById;
    for (const PrecompositeLayer& g : frame.precomposites) surfaceById[g.clipId] = &g;
    std::erase_if(frame.adjustments, [&](const SceneAdjustment& adjustment) {
        return !adjustment.precomposeGroupId.empty() && !surfaceById.contains(adjustment.precomposeGroupId);
    });
    const auto finish = [&](Pending& p) {
        const AnimatedProps a = resolveAnimated(*p.clip, p.transform, p.layer.opacity, p.camera ? camera : nullptr, layerTime(*p.clip), W, H, sources, p.opacityCoverage, p.layer.flexTextMaxWidthFrac, mediaTracksJson());
        p.layer.transform = a.transform;
        p.layer.opacity = a.opacity;
        p.layer.borderRadius = a.borderRadius;
        p.layer.mask = a.mask;
        p.layer.animationSample = a.sample;
        p.layer.z = trackZ(p.layer.trackIndex);
        double draw = a.opacity;
        std::string surface = p.layer.precomposeGroupId;
        for (int hops = 0; !surface.empty() && hops < 64; hops++) {
            const auto it = surfaceById.find(surface);
            if (it == surfaceById.end()) break;
            draw *= it->second->opacity;
            surface = it->second->precomposeGroupId;
        }
        p.layer.drawOpacity = draw;
        const double contentTime = p.layer.kind == "caption" ? timeMs : layerTime(*p.clip);
        for (const auto& decorate : hooks.layers) { decorate(p.layer, *p.clip, contentTime); }
        const auto context = decorationContext(*p.clip, steppedTime(*p.clip, layerTime(*p.clip)), layerTime(*p.clip));
        for (const auto& decorate : contextLayers) { decorate(p.layer, *p.clip, context); }
    };
    std::unordered_map<std::string, std::shared_ptr<const ActiveLayer>> resolvedMattes;
    for (Pending& p : drawn) {
        const auto& cs = sceneOf(*p.clip);
        if (!cs.generatedMatte && cs.matteSource) {
            const auto source = matteLayers.find(*cs.matteSource);
            if (source != matteLayers.end()) {
                auto [resolved, inserted] = resolvedMattes.try_emplace(*cs.matteSource);
                if (inserted) {
                    finish(source->second);
                    resolved->second = std::make_shared<const ActiveLayer>(std::move(source->second.layer));
                }
                const auto& matteNode = p.clip->node.get();
                const auto matte = preview::matteFields(matteNode);
                p.layer.matte = LayerMatte{matte.mode.toStdString(), matte.invert, resolved->second, {}, {}};
            }
        }
        finish(p);
        frame.layers.push_back(std::move(p.layer));
    }
    for (Pending& p : captions) {
        finish(p);
        frame.layers.push_back(std::move(p.layer));
    }
    std::stable_sort(frame.layers.begin(), frame.layers.end(),
                     [](const ActiveLayer& a, const ActiveLayer& b) { return a.z < b.z; });
    for (PrecompositeLayer& g : frame.precomposites) {
        for (const ActiveLayer& l : frame.layers) {
            if (l.precomposeGroupId == g.clipId) g.children.push_back(l.clipId);
        }
        for (const PrecompositeLayer& inner : frame.precomposites) {
            if (inner.precomposeGroupId == g.clipId) g.children.push_back(inner.clipId);
        }
    }
    frame.evaluatedClips.reserve(store.size());
    for (Clip& clip : store) { frame.evaluatedClips.push_back(std::move(clip)); }
    return frame;
}

std::vector<ActiveLayer> activeLayersAt(const Timeline& timeline, double timeMs) {
    return evaluateScene(timeline, timeMs).layers;
}

FramePlan buildFramePlan(const Timeline& timeline, double timeMs) {
    SceneFrame frame = evaluateScene(timeline, timeMs);
    FramePlan plan;
    plan.timeMs = timeMs;
    for (ActiveLayer& layer : frame.layers) {
        PlanLayer pl;
        const auto [sourceWidth, sourceHeight] = croppedSourceSize(layer.sourceRect, layer.sourceWidth, layer.sourceHeight);
        pl.matrix = layerDrawMatrix(layer, sourceWidth, sourceHeight, timeline.width, timeline.height);
        pl.layer = std::move(layer);
        plan.layers.push_back(std::move(pl));
    }
    plan.precomposites = std::move(frame.precomposites);
    plan.dropped = std::move(frame.dropped);
    return plan;
}

QJsonObject framePlanJson(const FramePlan& plan) {  // json-boundary: scene and motion parsers take QJsonObject or QJsonArray
    QJsonArray layers;
    for (const PlanLayer& pl : plan.layers) {
        const ActiveLayer& l = pl.layer;
        QJsonObject o{{QStringLiteral("clipId"), QString::fromStdString(l.clipId)},
                      {QStringLiteral("kind"), QString::fromStdString(l.kind)},
                      {QStringLiteral("trackIndex"), l.trackIndex},
                      {QStringLiteral("z"), l.z},
                      {QStringLiteral("opacity"), l.opacity},
                      {QStringLiteral("blendMode"), QString::fromStdString(l.blendMode)},
                      {QStringLiteral("sourceTimeMs"), l.sourceTimeMs},
                      {QStringLiteral("drawOpacity"), l.drawOpacity},
                      {QStringLiteral("matrix"), matrixJson(pl.matrix)}};  // json-boundary: scene and motion parsers take QJsonObject or QJsonArray
        if (!l.ext.isEmpty()) { o.insert(QStringLiteral("ext"), l.ext); }
        if (l.sourceRect != std::array<float, 4>{0, 0, 1, 1}) {
            o.insert(QStringLiteral("sourceRect"), QJsonArray{l.sourceRect[0], l.sourceRect[1], l.sourceRect[2], l.sourceRect[3]});
        }
        if (l.stackOrder) o.insert(QStringLiteral("stackOrder"), *l.stackOrder);
        if (l.assetId) o.insert(QStringLiteral("assetId"), QString::fromStdString(*l.assetId));
        if (!l.precomposeGroupId.empty()) o.insert(QStringLiteral("precomposeGroupId"), QString::fromStdString(l.precomposeGroupId));
        if (l.flexShapeBox) {
            const auto& box = *l.flexShapeBox;
            o.insert(QStringLiteral("flexShapeBox"), QJsonArray{box[0], box[1], box[2], box[3]});
        }
        if (l.flexTextMaxWidthFrac) o.insert(QStringLiteral("flexTextMaxWidthFrac"), *l.flexTextMaxWidthFrac);
        if (l.transition) o.insert(QStringLiteral("transition"), transitionJson(*l.transition));  // json-boundary: scene and motion parsers take QJsonObject or QJsonArray
        if (l.mask) {
            o.insert(QStringLiteral("mask"), QJsonObject{{QStringLiteral("direction"), QString::fromStdString(l.mask->direction)},
                                                         {QStringLiteral("progress"), l.mask->progress},
                                                         {QStringLiteral("softness"), l.mask->softness}});
        }
        if (l.transform) {
            const ClipTransform& t = *l.transform;
            QJsonObject x{{QStringLiteral("position"), QJsonObject{{QStringLiteral("x"), t.position.x}, {QStringLiteral("y"), t.position.y}}},
                          {QStringLiteral("scale"), QJsonObject{{QStringLiteral("x"), t.scale.x}, {QStringLiteral("y"), t.scale.y}}},
                          {QStringLiteral("rotation"), t.rotation},
                          {QStringLiteral("anchor"), QJsonObject{{QStringLiteral("x"), t.anchor.x}, {QStringLiteral("y"), t.anchor.y}}}};
            if (t.rotationX) x.insert(QStringLiteral("rotationX"), *t.rotationX);
            if (t.rotationY) x.insert(QStringLiteral("rotationY"), *t.rotationY);
            if (t.perspective) x.insert(QStringLiteral("perspective"), *t.perspective);
            if (t.depthPx) x.insert(QStringLiteral("depthPx"), *t.depthPx);
            o.insert(QStringLiteral("transform"), x);
        }
        layers.append(o);
    }
    QJsonArray precomposites;
    for (const PrecompositeLayer& g : plan.precomposites) {
        QJsonObject o{{QStringLiteral("clipId"), QString::fromStdString(g.clipId)},
                      {QStringLiteral("trackIndex"), g.trackIndex},
                      {QStringLiteral("z"), g.z},
                      {QStringLiteral("opacity"), g.opacity},
                      {QStringLiteral("blendMode"), QString::fromStdString(g.blendMode)},
                      {QStringLiteral("effects"), g.effects}};
        if (!g.ext.isEmpty()) { o.insert(QStringLiteral("ext"), g.ext); }
        if (g.stackOrder) o.insert(QStringLiteral("stackOrder"), *g.stackOrder);
        if (!g.precomposeGroupId.empty()) o.insert(QStringLiteral("precomposeGroupId"), QString::fromStdString(g.precomposeGroupId));
        if (g.transition) o.insert(QStringLiteral("transition"), transitionJson(*g.transition));  // json-boundary: scene and motion parsers take QJsonObject or QJsonArray
        QJsonArray children;
        for (const std::string& c : g.children) children.append(QString::fromStdString(c));
        o.insert(QStringLiteral("children"), children);
        precomposites.append(o);
    }
    QJsonArray dropped;
    for (const DroppedLayer& d : plan.dropped) {
        dropped.append(QJsonObject{{QStringLiteral("clipId"), QString::fromStdString(d.clipId)},
                                   {QStringLiteral("reason"), QString::fromStdString(d.reason)}});
    }
    return QJsonObject{{QStringLiteral("timeMs"), plan.timeMs},
                       {QStringLiteral("layers"), layers},
                       {QStringLiteral("precomposites"), precomposites},
                       {QStringLiteral("dropped"), dropped}};
}

}  // namespace nt
