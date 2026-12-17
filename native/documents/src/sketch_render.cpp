#include "sketch_render.h"


#include <vips/vips.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <map>
#include <memory>
#include <numbers>
#include <utility>

namespace nodetool::documents::sketchrender {
namespace {

// ── Values of the document ──────────────────────────────────────────────────

const std::optional<std::string>& vipsStartup() {
    static const std::optional<std::string> outcome = []() -> std::optional<std::string> {
        if (vips_init("nodetool") == 0) {
            vips_cache_set_max(0);
            return std::nullopt;
        }
        const char* err = vips_error_buffer();
        return (err != nullptr && *err != '\0') ? std::string(err) : std::string("vips_init failed");
    }();
    return outcome;
}

const Ordered* memberOf(const Ordered& value, const char* key) {
    if (!value.is_object()) return nullptr;
    const auto it = value.find(key);
    return it == value.end() ? nullptr : &*it;
}

// num() of normalize.ts: a finite number, else the fallback.
double numberOr(const Ordered* value, double fallback) {
    if (value == nullptr || !value->is_number()) return fallback;
    const double number = value->get<double>();
    return std::isfinite(number) ? number : fallback;
}

std::optional<std::string> stringOf(const Ordered* value) {
    if (value == nullptr || !value->is_string()) return std::nullopt;
    return value->get<std::string>();
}

// Math.round of JavaScript.
double jsRound(double value) {
    return std::floor(value + 0.5);
}

struct Bounds {
    double x = 0;
    double y = 0;
    double width = 0;
    double height = 0;
};

struct Point {
    double x = 0;
    double y = 0;
};

enum class Blend : std::uint8_t { Normal, Multiply, Screen, Overlay, Darken, Lighten, ColorDodge, ColorBurn, HardLight, SoftLight, Difference, Exclusion, Add };

// coerceBlendMode of packages/gpu: an unknown name blends as normal.
Blend blendOf(const std::string& name) {
    static constexpr std::array<std::pair<std::string_view, Blend>, 14> kModes{{{"normal", Blend::Normal},
                                                                                {"over", Blend::Normal},
                                                                                {"multiply", Blend::Multiply},
                                                                                {"screen", Blend::Screen},
                                                                                {"overlay", Blend::Overlay},
                                                                                {"darken", Blend::Darken},
                                                                                {"lighten", Blend::Lighten},
                                                                                {"color-dodge", Blend::ColorDodge},
                                                                                {"color-burn", Blend::ColorBurn},
                                                                                {"hard-light", Blend::HardLight},
                                                                                {"soft-light", Blend::SoftLight},
                                                                                {"difference", Blend::Difference},
                                                                                {"exclusion", Blend::Exclusion},
                                                                                {"add", Blend::Add}}};
    for (const auto& [mode, blend] : kModes) {
        if (mode == name) return blend;
    }
    return Blend::Normal;
}

enum class FilterKind : std::uint8_t { Brightness, Contrast, HueRotate, Saturate };
struct Filter {
    FilterKind kind;
    double amount;
};

enum class LayerType : std::uint8_t { Raster, Mask, Group, Vector };
enum class Fit : std::uint8_t { None, Fill, Contain, Cover };

// One layer as normalizeRenderDocument makes it. A value.
struct Layer {
    std::string id;
    LayerType type = LayerType::Raster;
    bool visible = true;
    double opacity = 1;
    Blend blend = Blend::Normal;
    std::string data;  // empty: none
    std::string referenceUri;
    Fit referenceFit = Fit::None;
    bool quad = false;
    std::array<Point, 4> corners{};
    double x = 0;
    double y = 0;
    double scaleX = 1;
    double scaleY = 1;
    double rotation = 0;
    Bounds contentBounds;
    std::string parentId;  // empty: none
    std::vector<Filter> filters;
};

struct Document {
    double width = 0;
    double height = 0;
    std::vector<Layer> layers;
};

bool quadOf(const Ordered* value, std::array<Point, 4>& out) {
    if (value == nullptr || !value->is_array() || value->size() != 4) return false;
    for (std::size_t i = 0; i < 4; ++i) {
        const Ordered& point = (*value)[i];
        const Ordered* x = memberOf(point, "x");
        const Ordered* y = memberOf(point, "y");
        if (x == nullptr || y == nullptr || !x->is_number() || !y->is_number()) return false;
        out.at(i) = {x->get<double>(), y->get<double>()};
        if (!std::isfinite(out.at(i).x) || !std::isfinite(out.at(i).y)) return false;
    }
    return true;
}

// normalizeLayerTransform.
void transformOf(const Ordered* raw, Layer& layer) {
    static const Ordered kNone = Ordered::object();
    const Ordered& t = raw != nullptr && raw->is_object() ? *raw : kNone;
    const auto kind = stringOf(memberOf(t, "kind"));
    const auto mode = stringOf(memberOf(t, "mode"));
    if (kind != std::optional<std::string>("affine")) {
        const bool dual = kind == std::optional<std::string>("dual-quad") || mode == std::optional<std::string>("perspective-dual");
        static constexpr std::array<std::string_view, 6> kQuadModes{"distort", "skew", "perspective", "mesh-warp", "warp", "perspective-distort"};
        const bool known = mode && std::find(kQuadModes.begin(), kQuadModes.end(), *mode) != kQuadModes.end();
        if ((dual || known) && quadOf(memberOf(t, "quad"), layer.corners)) {
            layer.quad = true;
            return;
        }
    }
    layer.x = numberOr(memberOf(t, "x"), 0);
    layer.y = numberOr(memberOf(t, "y"), 0);
    layer.scaleX = numberOr(memberOf(t, "scaleX"), 1);
    layer.scaleY = numberOr(memberOf(t, "scaleY"), 1);
    layer.rotation = numberOr(memberOf(t, "rotation"), 0);
}

// normalizeLayerEffects, then layerColorFilters.
std::vector<Filter> filtersOf(const Ordered* raw) {
    std::vector<Filter> filters;
    if (raw == nullptr || !raw->is_array()) return filters;
    for (const Ordered& item : *raw) {
        const auto type = stringOf(memberOf(item, "type"));
        const Ordered* enabled = memberOf(item, "enabled");
        if (!type || enabled == nullptr || !enabled->is_boolean() || !enabled->get<bool>()) continue;
        const Ordered* params = memberOf(item, "params");
        const auto param = [&](const char* key, const char* legacy = nullptr) -> double {
            const Ordered* value = params != nullptr ? memberOf(*params, key) : nullptr;
            if (value != nullptr && value->is_number()) return value->get<double>();
            const Ordered* old = params != nullptr && legacy != nullptr ? memberOf(*params, legacy) : nullptr;
            return old != nullptr && old->is_number() ? old->get<double>() : 0;
        };
        if (*type == "brightness_contrast") {
            if (const double brightness = param("brightness"); brightness != 0) filters.push_back({FilterKind::Brightness, 1 + brightness});
            if (const double contrast = param("contrast"); contrast != 0) filters.push_back({FilterKind::Contrast, 1 + contrast});
        } else if (*type == "hue_saturation") {
            if (const double hue = param("hueDegrees", "hue"); hue != 0) filters.push_back({FilterKind::HueRotate, hue});
            if (const double saturation = param("saturation"); saturation != 0) filters.push_back({FilterKind::Saturate, 1 + saturation});
            if (const double lightness = param("lightness"); lightness != 0) filters.push_back({FilterKind::Brightness, 1 + lightness});
        } else if (*type == "exposure") {
            if (const double stops = param("exposureStops", "exposure"); stops != 0) filters.push_back({FilterKind::Brightness, std::pow(2.0, stops)});
        }
    }
    return filters;
}

// normalizeRenderDocument.
Document documentOf(const Ordered& raw) {
    static const Ordered kNone = Ordered::object();
    const Ordered* sketch = memberOf(raw, "sketch");
    const Ordered& root = sketch != nullptr && sketch->is_object() ? *sketch : raw;
    const Ordered& doc = root.is_object() ? root : kNone;
    const Ordered* canvasValue = memberOf(doc, "canvas");
    const Ordered& canvas = canvasValue != nullptr && canvasValue->is_object() ? *canvasValue : kNone;
    Document out;
    out.width = numberOr(memberOf(canvas, "width"), 512);
    out.height = numberOr(memberOf(canvas, "height"), 512);
    const Ordered* layers = memberOf(doc, "layers");
    if (layers == nullptr || !layers->is_array()) return out;
    std::size_t index = 0;
    for (const Ordered& entry : *layers) {
        const std::size_t at = index++;
        if (!entry.is_object()) continue;
        Layer layer;
        layer.id = stringOf(memberOf(entry, "id")).value_or("layer-" + std::to_string(at));
        const auto type = stringOf(memberOf(entry, "type"));
        if (type == std::optional<std::string>("mask")) layer.type = LayerType::Mask;
        else if (type == std::optional<std::string>("group")) layer.type = LayerType::Group;
        else if (type == std::optional<std::string>("vector")) layer.type = LayerType::Vector;
        const Ordered* visible = memberOf(entry, "visible");
        layer.visible = visible == nullptr || !visible->is_boolean() || visible->get<bool>();
        layer.opacity = numberOr(memberOf(entry, "opacity"), 1);
        layer.blend = blendOf(stringOf(memberOf(entry, "blendMode")).value_or("normal"));
        layer.data = stringOf(memberOf(entry, "data")).value_or("");
        if (const Ordered* reference = memberOf(entry, "imageReference")) {
            layer.referenceUri = stringOf(memberOf(*reference, "uri")).value_or("");
            const auto fit = stringOf(memberOf(*reference, "objectFit"));
            if (fit == std::optional<std::string>("fill")) layer.referenceFit = Fit::Fill;
            else if (fit == std::optional<std::string>("contain")) layer.referenceFit = Fit::Contain;
            else if (fit == std::optional<std::string>("cover")) layer.referenceFit = Fit::Cover;
        }
        transformOf(memberOf(entry, "transform"), layer);
        const Ordered* boundsValue = memberOf(entry, "contentBounds");
        const Ordered& bounds = boundsValue != nullptr && boundsValue->is_object() ? *boundsValue : kNone;
        layer.contentBounds = {numberOr(memberOf(bounds, "x"), 0), numberOr(memberOf(bounds, "y"), 0), numberOr(memberOf(bounds, "width"), out.width),
                               numberOr(memberOf(bounds, "height"), out.height)};
        layer.parentId = stringOf(memberOf(entry, "parentId")).value_or("");
        layer.filters = filtersOf(memberOf(entry, "effects"));
        out.layers.push_back(std::move(layer));
    }
    return out;
}

// ── Surfaces ────────────────────────────────────────────────────────────────

// Pixels with the colour multiplied by the alpha, as a canvas keeps them. A value.
struct Surface {
    int width = 0;
    int height = 0;
    std::vector<std::uint8_t> px;
};

struct Failure : std::runtime_error {
    using std::runtime_error::runtime_error;
};

// createSurface of the server's host: every surface is checked, not only the output.
Surface surfaceOf(double width, double height) {
    if (!(width >= 1) || !(height >= 1) || width > kMaxDimension || height > kMaxDimension || width * height > static_cast<double>(kMaxPixels)) {
        throw Failure{"A " + sketchjson::jsNumber(width) + "×" + sketchjson::jsNumber(height) + " surface is over the render limit: at most " +
                      std::to_string(kMaxDimension) + " px on a side and " + std::to_string(kMaxPixels) + " px in all."};
    }
    Surface surface;
    surface.width = static_cast<int>(width);
    surface.height = static_cast<int>(height);
    surface.px.assign(static_cast<std::size_t>(surface.width) * static_cast<std::size_t>(surface.height) * 4, 0);
    return surface;
}

std::uint8_t toByte(double value) {
    return static_cast<std::uint8_t>(std::clamp(value * 255.0 + 0.5, 0.0, 255.0));
}

// ── libvips ─────────────────────────────────────────────────────────────────

struct Unref {
    void operator()(VipsImage* image) const noexcept { g_object_unref(image); }
};
// Owns one reference to a libvips image (rule 6).
using VImage = std::unique_ptr<VipsImage, Unref>;
struct GFree {
    void operator()(void* memory) const noexcept { g_free(memory); }
};
// Owns memory that libvips allocated.
using VMemory = std::unique_ptr<void, GFree>;

std::string vipsError() {
    std::string text = vips_error_buffer();
    vips_error_clear();
    while (!text.empty() && (text.back() == '\n' || text.back() == ' ')) text.pop_back();
    return text.empty() ? "libvips failed" : text;
}

bool vipsReady(std::string& error) {
    if (const auto& failure = vipsStartup()) {
        error = "libvips did not start: " + *failure;
        return false;
    }
    return true;
}

// One step of a libvips chain: `image` becomes the result of `step`.
template <typename Step>
bool apply(VImage& image, Step step) {
    VipsImage* out = nullptr;
    if (step(image.get(), &out) != 0) return false;
    image.reset(out);
    return true;
}

// The straight-alpha pixels of an encoded image. `svgScale` enlarges an SVG.
std::optional<Image> decodeAt(std::string_view bytes, double svgScale, std::string& error) {
    if (!vipsReady(error)) return std::nullopt;
    if (bytes.empty()) {
        error = "the image is empty";
        return std::nullopt;
    }
    // Only loaders that read the buffer and nothing else.
    const char* loader = vips_foreign_find_load_buffer(bytes.data(), bytes.size());
    const std::string_view name = loader != nullptr ? loader : "";
    const bool svg = name == "VipsForeignLoadSvgBuffer";
    if (!svg && name != "VipsForeignLoadPngBuffer" && name != "VipsForeignLoadJpegBuffer" && name != "VipsForeignLoadWebpBuffer" &&
        name != "VipsForeignLoadNsgifBuffer") {
        vips_error_clear();
        error = "the image is not a PNG, JPEG, WebP, GIF or SVG";
        return std::nullopt;
    }
    VipsImage* loaded = nullptr;
    // libvips takes the buffer as non-const and does not write to it.
    void* buffer = const_cast<char*>(bytes.data());  // NOLINT(cppcoreguidelines-pro-type-const-cast)
    if (svg) {
        if (vips_svgload_buffer(buffer, bytes.size(), &loaded, "scale", svgScale, nullptr) != 0) loaded = nullptr;
    } else {
        loaded = vips_image_new_from_buffer(buffer, bytes.size(), "", nullptr);
    }
    VImage image(loaded);
    if (!image) {
        error = vipsError();
        return std::nullopt;
    }
    const int width = vips_image_get_width(image.get());
    const int height = vips_image_get_height(image.get());
    if (width < 1 || height < 1 || width > kMaxDimension || height > kMaxDimension || static_cast<std::int64_t>(width) * height > kMaxPixels) {
        error = "the image is over the render limit";
        return std::nullopt;
    }
    bool ok = svg || apply(image, [](VipsImage* in, VipsImage** out) { return vips_autorot(in, out, nullptr); });
    ok = ok && apply(image, [](VipsImage* in, VipsImage** out) { return vips_colourspace(in, out, VIPS_INTERPRETATION_sRGB, nullptr); });
    ok = ok && apply(image, [](VipsImage* in, VipsImage** out) { return vips_cast_uchar(in, out, nullptr); });
    if (ok && vips_image_get_bands(image.get()) == 3) {
        ok = apply(image, [](VipsImage* in, VipsImage** out) { return vips_bandjoin_const1(in, out, 255.0, nullptr); });
    }
    if (ok && vips_image_get_bands(image.get()) > 4) {
        ok = apply(image, [](VipsImage* in, VipsImage** out) { return vips_extract_band(in, out, 0, "n", 4, nullptr); });
    }
    if (!ok) {
        error = vipsError();
        return std::nullopt;
    }
    if (vips_image_get_bands(image.get()) != 4) {
        error = "the image has no colour channels";
        return std::nullopt;
    }
    std::size_t size = 0;
    const VMemory memory(vips_image_write_to_memory(image.get(), &size));
    Image out;
    out.width = vips_image_get_width(image.get());
    out.height = vips_image_get_height(image.get());
    if (!memory || size != static_cast<std::size_t>(out.width) * static_cast<std::size_t>(out.height) * 4) {
        error = vipsError();
        return std::nullopt;
    }
    out.rgba.resize(size);
    std::memcpy(out.rgba.data(), memory.get(), size);
    return out;
}

Surface premultiplied(const Image& image) {
    Surface surface;
    surface.width = image.width;
    surface.height = image.height;
    surface.px.resize(image.rgba.size());
    for (std::size_t i = 0; i + 3 < image.rgba.size(); i += 4) {
        const unsigned alpha = image.rgba[i + 3];
        for (std::size_t c = 0; c < 3; ++c) surface.px[i + c] = static_cast<std::uint8_t>((image.rgba[i + c] * alpha + 127U) / 255U);
        surface.px[i + 3] = static_cast<std::uint8_t>(alpha);
    }
    return surface;
}

Image straight(const Surface& surface) {
    Image image;
    image.width = surface.width;
    image.height = surface.height;
    image.rgba.resize(surface.px.size());
    for (std::size_t i = 0; i + 3 < surface.px.size(); i += 4) {
        const unsigned alpha = surface.px[i + 3];
        for (std::size_t c = 0; c < 3; ++c) {
            image.rgba[i + c] = alpha == 0 ? 0 : static_cast<std::uint8_t>(std::min(255U, (surface.px[i + c] * 255U + alpha / 2U) / alpha));
        }
        image.rgba[i + 3] = static_cast<std::uint8_t>(alpha);
    }
    return image;
}

// ── Data URLs ───────────────────────────────────────────────────────────────

int base64Value(char c) {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '+' || c == '-') return 62;
    if (c == '/' || c == '_') return 63;
    return -1;
}

int hexValue(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

// decodeDataUrl of the server's host. Throws Failure as the server throws.
std::string dataUrlBytes(std::string_view uri) {
    // ^data:([^;,]*)((?:;[^;,]*)*),(.*)$
    const std::size_t comma = uri.find(',');
    if (!uri.starts_with("data:") || comma == std::string_view::npos) throw Failure{"it is a malformed data URL"};
    const std::string_view header = uri.substr(5, comma - 5);
    const std::string_view payload = uri.substr(comma + 1);
    bool base64 = false;
    std::size_t start = header.find(';');
    while (start != std::string_view::npos) {
        const std::size_t next = header.find(';', start + 1);
        if (header.substr(start + 1, next == std::string_view::npos ? next : next - start - 1) == "base64") base64 = true;
        start = next;
    }
    if (base64) return fromBase64(payload, false).value_or(std::string());
    // decodeURIComponent.
    std::string out;
    for (std::size_t i = 0; i < payload.size(); ++i) {
        if (payload[i] != '%') {
            out.push_back(payload[i]);
            continue;
        }
        if (i + 2 >= payload.size()) throw Failure{"URI malformed"};
        const int high = hexValue(payload[i + 1]);
        const int low = hexValue(payload[i + 2]);
        if (high < 0 || low < 0) throw Failure{"URI malformed"};
        out.push_back(static_cast<char>(high * 16 + low));
        i += 2;
    }
    return out;
}

// ── Drawing ─────────────────────────────────────────────────────────────────

// The matrix of a canvas: x' = a x + c y + e, y' = b x + d y + f.
struct Affine {
    double a = 1;
    double b = 0;
    double c = 0;
    double d = 1;
    double e = 0;
    double f = 0;
    // This matrix with `next` applied first, as a canvas call does.
    Affine then(const Affine& next) const {
        return {a * next.a + c * next.b, b * next.a + d * next.b, a * next.c + c * next.d, b * next.c + d * next.d, a * next.e + c * next.f + e,
                b * next.e + d * next.f + f};
    }
    Point at(double x, double y) const { return {a * x + c * y + e, b * x + d * y + f}; }
};

Affine translation(double x, double y) {
    return {1, 0, 0, 1, x, y};
}
Affine scaling(double x, double y) {
    return {x, 0, 0, y, 0, 0};
}
Affine rotationOf(double angle) {
    return {std::cos(angle), std::sin(angle), -std::sin(angle), std::cos(angle), 0, 0};
}

using Triangle = std::array<Point, 3>;

bool inside(const Triangle& t, double x, double y) {
    const auto edge = [&](const Point& from, const Point& to) { return (to.x - from.x) * (y - from.y) - (to.y - from.y) * (x - from.x); };
    const double e0 = edge(t[0], t[1]);
    const double e1 = edge(t[1], t[2]);
    const double e2 = edge(t[2], t[0]);
    return (e0 >= 0 && e1 >= 0 && e2 >= 0) || (e0 <= 0 && e1 <= 0 && e2 <= 0);
}

double blendChannel(Blend mode, double cb, double cs) {
    const auto multiply = [](double x, double y) { return x * y; };
    const auto screen = [](double x, double y) { return x + y - x * y; };
    const auto hardLight = [&](double below, double above) {
        return above <= 0.5 ? multiply(below, 2 * above) : screen(below, 2 * above - 1);
    };
    switch (mode) {
    case Blend::Multiply: return multiply(cb, cs);
    case Blend::Screen: return screen(cb, cs);
    case Blend::Overlay: return hardLight(cs, cb);
    case Blend::Darken: return std::min(cb, cs);
    case Blend::Lighten: return std::max(cb, cs);
    case Blend::ColorDodge: return cb == 0 ? 0 : cs >= 1 ? 1 : std::min(1.0, cb / (1 - cs));
    case Blend::ColorBurn: return cb >= 1 ? 1 : cs <= 0 ? 0 : 1 - std::min(1.0, (1 - cb) / cs);
    case Blend::HardLight: return hardLight(cb, cs);
    case Blend::SoftLight: {
        if (cs <= 0.5) return cb - (1 - 2 * cs) * cb * (1 - cb);
        const double d = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : std::sqrt(cb);
        return cb + (2 * cs - 1) * (d - cb);
    }
    case Blend::Difference: return std::abs(cb - cs);
    case Blend::Exclusion: return cb + cs - 2 * cb * cs;
    case Blend::Normal:
    case Blend::Add: break;
    }
    return cs;
}

struct Paint {
    double alpha = 1;
    Blend blend = Blend::Normal;
    // Only pixels whose centre is in `clip`, and not in `except`, are drawn.
    const Triangle* clip = nullptr;
    const Triangle* except = nullptr;
};

// drawImage of a canvas: `source` under `matrix`, which maps the pixels of
// the source to the pixels of `target`. The source is sampled bilinearly. The
// coverage of a pixel is that of its centre against the edges of the image.
void draw(Surface& target, const Surface& source, const Affine& matrix, const Paint& paint) {
    const double det = matrix.a * matrix.d - matrix.b * matrix.c;
    if (source.width < 1 || source.height < 1 || !std::isfinite(det) || std::abs(det) < 1e-12) return;
    const double sw = source.width;
    const double sh = source.height;
    // The inverse matrix: a pixel of the target to a point of the source.
    const double ia = matrix.d / det;
    const double ib = -matrix.b / det;
    const double ic = -matrix.c / det;
    const double id = matrix.a / det;
    const double ie = (matrix.c * matrix.f - matrix.d * matrix.e) / det;
    const double jf = (matrix.b * matrix.e - matrix.a * matrix.f) / det;
    // How far one pixel of the target moves along each axis of the source.
    const double stepU = std::hypot(ia, ic);
    const double stepV = std::hypot(ib, id);
    if (!(stepU > 0) || !(stepV > 0) || !std::isfinite(stepU) || !std::isfinite(stepV)) return;

    double minX = 0;
    double maxX = 0;
    double minY = 0;
    double maxY = 0;
    bool first = true;
    for (const Point corner : {matrix.at(0, 0), matrix.at(sw, 0), matrix.at(sw, sh), matrix.at(0, sh)}) {
        if (!std::isfinite(corner.x) || !std::isfinite(corner.y)) return;
        minX = first ? corner.x : std::min(minX, corner.x);
        maxX = first ? corner.x : std::max(maxX, corner.x);
        minY = first ? corner.y : std::min(minY, corner.y);
        maxY = first ? corner.y : std::max(maxY, corner.y);
        first = false;
    }
    const int x0 = static_cast<int>(std::clamp(std::floor(minX) - 1, 0.0, static_cast<double>(target.width)));
    const int x1 = static_cast<int>(std::clamp(std::ceil(maxX) + 1, 0.0, static_cast<double>(target.width)));
    const int y0 = static_cast<int>(std::clamp(std::floor(minY) - 1, 0.0, static_cast<double>(target.height)));
    const int y1 = static_cast<int>(std::clamp(std::ceil(maxY) + 1, 0.0, static_cast<double>(target.height)));
    const auto texel = [&](int x, int y) -> const std::uint8_t* {
        return &source.px[(static_cast<std::size_t>(y) * static_cast<std::size_t>(source.width) + static_cast<std::size_t>(x)) * 4];
    };
    for (int y = y0; y < y1; ++y) {
        const double py = y + 0.5;
        std::uint8_t* out = &target.px[(static_cast<std::size_t>(y) * static_cast<std::size_t>(target.width) + static_cast<std::size_t>(x0)) * 4];
        for (int x = x0; x < x1; ++x, out += 4) {  // NOLINT(cppcoreguidelines-pro-bounds-pointer-arithmetic)
            const double px = x + 0.5;
            const double u = ia * px + ic * py + ie;
            const double v = ib * px + id * py + jf;
            const double coverage = std::clamp(u / stepU + 0.5, 0.0, 1.0) * std::clamp((sw - u) / stepU + 0.5, 0.0, 1.0) *
                                    std::clamp(v / stepV + 0.5, 0.0, 1.0) * std::clamp((sh - v) / stepV + 0.5, 0.0, 1.0);
            if (coverage <= 0) continue;
            if (paint.clip != nullptr && !inside(*paint.clip, px, py)) continue;
            if (paint.except != nullptr && inside(*paint.except, px, py)) continue;
            const double tu = std::clamp(u - 0.5, 0.0, sw - 1);
            const double tv = std::clamp(v - 0.5, 0.0, sh - 1);
            const int ux = static_cast<int>(tu);
            const int vy = static_cast<int>(tv);
            const int ux1 = std::min(ux + 1, source.width - 1);
            const int vy1 = std::min(vy + 1, source.height - 1);
            const double fx = tu - ux;
            const double fy = tv - vy;
            const std::uint8_t* p00 = texel(ux, vy);
            const std::uint8_t* p10 = texel(ux1, vy);
            const std::uint8_t* p01 = texel(ux, vy1);
            const std::uint8_t* p11 = texel(ux1, vy1);
            const double weight = coverage * paint.alpha / 255.0;
            std::array<double, 4> s{};
            for (std::size_t c = 0; c < 4; ++c) {
                // NOLINTBEGIN(cppcoreguidelines-pro-bounds-pointer-arithmetic): four bytes of one pixel
                const double top = p00[c] + (p10[c] - p00[c]) * fx;
                const double bottom = p01[c] + (p11[c] - p01[c]) * fx;
                // NOLINTEND(cppcoreguidelines-pro-bounds-pointer-arithmetic)
                s.at(c) = (top + (bottom - top) * fy) * weight;
            }
            const double sa = s[3];
            if (sa <= 0) continue;
            // NOLINTBEGIN(cppcoreguidelines-pro-bounds-pointer-arithmetic): four bytes of one pixel
            const std::array<double, 4> d{out[0] / 255.0, out[1] / 255.0, out[2] / 255.0, out[3] / 255.0};
            const double da = d[3];
            if (paint.blend == Blend::Add) {
                for (std::size_t c = 0; c < 4; ++c) out[c] = toByte(std::min(1.0, s.at(c) + d.at(c)));
            } else if (paint.blend == Blend::Normal || da <= 0) {
                for (std::size_t c = 0; c < 4; ++c) out[c] = toByte(s.at(c) + d.at(c) * (1 - sa));
            } else {
                for (std::size_t c = 0; c < 3; ++c) {
                    const double cs = std::min(1.0, s.at(c) / sa);
                    const double cb = std::min(1.0, d.at(c) / da);
                    out[c] = toByte(sa * (1 - da) * cs + sa * da * blendChannel(paint.blend, cb, cs) + (1 - sa) * da * cb);
                }
                out[3] = toByte(sa + da - sa * da);
            }
            // NOLINTEND(cppcoreguidelines-pro-bounds-pointer-arithmetic)
        }
    }
}

// `source` at another size: the area average of the pixels each output pixel covers.
Surface resized(const Surface& source, int width, int height) {
    Surface out = surfaceOf(width, height);
    // The weights of the source pixels along one axis for each output pixel.
    struct Span {
        int from = 0;
        std::vector<double> weights;
    };
    const auto spans = [](int from, int to) {
        std::vector<Span> list(static_cast<std::size_t>(to));
        const double ratio = static_cast<double>(from) / to;
        for (int i = 0; i < to; ++i) {
            const double start = i * ratio;
            const double end = std::min<double>(from, (i + 1) * ratio);
            Span& span = list[static_cast<std::size_t>(i)];
            span.from = std::min(from - 1, static_cast<int>(start));
            double total = 0;
            for (int at = span.from; at < from && at < end; ++at) {
                const double weight = std::max(0.0, std::min<double>(at + 1, end) - std::max<double>(at, start));
                span.weights.push_back(weight);
                total += weight;
            }
            if (total <= 0) {
                span.weights.assign(1, 1.0);
                total = 1;
            }
            for (double& weight : span.weights) weight /= total;
        }
        return list;
    };
    const std::vector<Span> columns = spans(source.width, width);
    const std::vector<Span> rows = spans(source.height, height);
    std::vector<double> row(static_cast<std::size_t>(source.width) * 4);
    for (int y = 0; y < height; ++y) {
        const Span& rowSpan = rows[static_cast<std::size_t>(y)];
        std::fill(row.begin(), row.end(), 0.0);
        for (std::size_t k = 0; k < rowSpan.weights.size(); ++k) {
            const std::size_t line = (static_cast<std::size_t>(rowSpan.from) + k) * static_cast<std::size_t>(source.width) * 4;
            for (std::size_t i = 0; i < row.size(); ++i) row[i] += source.px[line + i] * rowSpan.weights[k];
        }
        for (int x = 0; x < width; ++x) {
            const Span& columnSpan = columns[static_cast<std::size_t>(x)];
            std::array<double, 4> sum{};
            for (std::size_t k = 0; k < columnSpan.weights.size(); ++k) {
                const std::size_t at = (static_cast<std::size_t>(columnSpan.from) + k) * 4;
                for (std::size_t c = 0; c < 4; ++c) sum.at(c) += row[at + c] * columnSpan.weights[k];
            }
            const std::size_t at = (static_cast<std::size_t>(y) * static_cast<std::size_t>(width) + static_cast<std::size_t>(x)) * 4;
            for (std::size_t c = 0; c < 4; ++c) out.px[at + c] = static_cast<std::uint8_t>(std::clamp(sum.at(c) + 0.5, 0.0, 255.0));
        }
    }
    return out;
}

// The CSS filter functions of a layer's effects, on straight colour.
Surface filtered(const Surface& source, const std::vector<Filter>& filters) {
    Surface out = source;
    for (std::size_t i = 0; i + 3 < out.px.size(); i += 4) {
        const double alpha = out.px[i + 3] / 255.0;
        if (alpha <= 0) continue;
        std::array<double, 3> c{out.px[i] / 255.0 / alpha, out.px[i + 1] / 255.0 / alpha, out.px[i + 2] / 255.0 / alpha};
        for (const Filter& filter : filters) {
            const double amount = filter.kind == FilterKind::HueRotate ? filter.amount : std::max(0.0, filter.amount);
            std::array<double, 3> next = c;
            switch (filter.kind) {
            case FilterKind::Brightness:
                for (std::size_t k = 0; k < 3; ++k) next.at(k) = c.at(k) * amount;
                break;
            case FilterKind::Contrast:
                for (std::size_t k = 0; k < 3; ++k) next.at(k) = c.at(k) * amount + 0.5 - 0.5 * amount;
                break;
            case FilterKind::Saturate:
                next[0] = (0.213 + 0.787 * amount) * c[0] + (0.715 - 0.715 * amount) * c[1] + (0.072 - 0.072 * amount) * c[2];
                next[1] = (0.213 - 0.213 * amount) * c[0] + (0.715 + 0.285 * amount) * c[1] + (0.072 - 0.072 * amount) * c[2];
                next[2] = (0.213 - 0.213 * amount) * c[0] + (0.715 - 0.715 * amount) * c[1] + (0.072 + 0.928 * amount) * c[2];
                break;
            case FilterKind::HueRotate: {
                const double angle = amount * std::numbers::pi / 180.0;
                const double cosA = std::cos(angle);
                const double sinA = std::sin(angle);
                next[0] = (0.213 + cosA * 0.787 - sinA * 0.213) * c[0] + (0.715 - cosA * 0.715 - sinA * 0.715) * c[1] +
                          (0.072 - cosA * 0.072 + sinA * 0.928) * c[2];
                next[1] = (0.213 - cosA * 0.213 + sinA * 0.143) * c[0] + (0.715 + cosA * 0.285 + sinA * 0.140) * c[1] +
                          (0.072 - cosA * 0.072 - sinA * 0.283) * c[2];
                next[2] = (0.213 - cosA * 0.213 - sinA * 0.787) * c[0] + (0.715 - cosA * 0.715 + sinA * 0.715) * c[1] +
                          (0.072 + cosA * 0.928 + sinA * 0.072) * c[2];
                break;
            }
            }
            for (std::size_t k = 0; k < 3; ++k) c.at(k) = std::clamp(next.at(k), 0.0, 1.0);
        }
        for (std::size_t k = 0; k < 3; ++k) out.px[i + k] = toByte(c.at(k) * alpha);
    }
    return out;
}

// ── The document ────────────────────────────────────────────────────────────

constexpr int kMaxLayerDepth = 20;
constexpr double kMaxVectorScale = 8;

using LayerMap = std::map<std::string, const Layer*, std::less<>>;

const Layer* parentOf(const LayerMap& layers, const Layer& layer) {
    if (layer.parentId.empty()) return nullptr;
    const auto it = layers.find(layer.parentId);
    return it == layers.end() ? nullptr : it->second;
}

// isLayerCompositeVisible.
bool compositeVisible(const LayerMap& layers, const Layer& layer) {
    if (!layer.visible) return false;
    const Layer* current = &layer;
    int depth = 0;
    while (!current->parentId.empty()) {
        if (depth++ > kMaxLayerDepth) break;
        const Layer* parent = parentOf(layers, *current);
        if (parent == nullptr || !parent->visible) return false;
        current = parent;
    }
    return true;
}

// getAncestorGroupOpacityProduct.
double ancestorOpacity(const LayerMap& layers, const Layer& layer) {
    double product = 1;
    const Layer* current = &layer;
    int depth = 0;
    while (!current->parentId.empty() && depth++ <= kMaxLayerDepth) {
        const Layer* parent = parentOf(layers, *current);
        if (parent == nullptr) break;
        if (parent->type == LayerType::Group) product *= parent->opacity;
        current = parent;
    }
    return product;
}

Bounds roundBounds(const Bounds& bounds) {
    return {jsRound(bounds.x), jsRound(bounds.y), std::max(1.0, jsRound(bounds.width)), std::max(1.0, jsRound(bounds.height))};
}

// A layer decoded into a surface of its stored bounds. A value.
struct Hydrated {
    Surface surface;
    Bounds bounds;
    // The decoded SVG of a vector layer, drawn in place of the surface when it is scaled.
    std::optional<Surface> vector;
};

// decodeSketchLayerData of the protocol.
struct LayerData {
    std::string image;  // empty: none
    Bounds bounds;
};
LayerData layerDataOf(const std::string& data, double fallbackWidth, double fallbackHeight) {
    LayerData out{data, {0, 0, fallbackWidth, fallbackHeight}};
    constexpr std::string_view kPrefix = "ntlayer:";
    if (!data.starts_with(kPrefix)) return out;
    const auto json = fromBase64(std::string_view(data).substr(kPrefix.size()), true);
    if (!json) return out;
    const Ordered decoded = Ordered::parse(*json, nullptr, false);
    if (decoded.is_discarded()) return out;
    out.image = stringOf(memberOf(decoded, "image")).value_or("");
    if (const Ordered* bounds = memberOf(decoded, "bounds")) {
        out.bounds = {numberOr(memberOf(*bounds, "x"), 0), numberOr(memberOf(*bounds, "y"), 0), numberOr(memberOf(*bounds, "width"), fallbackWidth),
                      numberOr(memberOf(*bounds, "height"), fallbackHeight)};
    }
    return out;
}

// hydrateLayer. An image that does not load leaves the surface empty.
Hydrated hydrate(const Layer& layer) {
    const Bounds fallback = roundBounds({layer.contentBounds.x, layer.contentBounds.y, std::max(1.0, layer.contentBounds.width),
                                         std::max(1.0, layer.contentBounds.height)});
    const std::string& source = !layer.data.empty() ? layer.data : layer.referenceUri;
    const Fit fit = !layer.data.empty() ? Fit::None : layer.referenceFit;
    const LayerData decoded = layerDataOf(source, fallback.width, fallback.height);
    const Bounds bounds = roundBounds(source.starts_with("ntlayer:") ? decoded.bounds : fallback);
    Hydrated out{surfaceOf(bounds.width, bounds.height), bounds, std::nullopt};
    if (decoded.image.empty()) return out;
    std::string bytes;
    std::string error;
    std::optional<Image> image;
    try {
        // Only an inline image is read: nothing here loads an asset or a URL.
        if (!decoded.image.starts_with("data:")) return out;
        bytes = dataUrlBytes(decoded.image);
        image = decodeAt(bytes, 1, error);
    } catch (const Failure&) {
        return out;
    }
    if (!image) return out;
    Surface drawn = premultiplied(*image);
    // fitImageRect.
    const double iw = drawn.width;
    const double ih = drawn.height;
    Bounds rect{0, 0, iw, ih};
    if (fit == Fit::Fill) {
        rect = {0, 0, bounds.width, bounds.height};
    } else if (fit != Fit::None) {
        const double sx = bounds.width / iw;
        const double sy = bounds.height / ih;
        const double scale = fit == Fit::Contain ? std::min(sx, sy) : std::max(sx, sy);
        rect = {(bounds.width - iw * scale) / 2, (bounds.height - ih * scale) / 2, iw * scale, ih * scale};
    }
    draw(out.surface, drawn, translation(rect.x, rect.y).then(scaling(rect.width / iw, rect.height / ih)), {});
    if (layer.type != LayerType::Vector || !decoded.image.starts_with("data:image/svg+xml")) return out;
    // vectorScale: how much the transform magnifies the layer, capped.
    double scale = layer.quad ? 1 : std::max(std::abs(layer.scaleX), std::abs(layer.scaleY));
    scale = std::isfinite(scale) ? std::min(scale, kMaxVectorScale) : 1;
    if (scale > 1) {
        // The SVG drawn again at the size it is shown, so it stays sharp.
        const double wanted = std::max(std::ceil(bounds.width * scale) / iw, std::ceil(bounds.height * scale) / ih);
        if (auto sharp = decodeAt(bytes, wanted, error)) {
            out.vector = premultiplied(*sharp);
            return out;
        }
    }
    out.vector = std::move(drawn);
    return out;
}

// drawLayer and drawWithTransform.
void drawLayer(Surface& target, const LayerMap& layers, const Layer& layer, const Hydrated& hydrated, bool withOpacity) {
    std::optional<Surface> effects;
    if (!layer.filters.empty()) effects = filtered(hydrated.surface, layer.filters);
    const Surface& surface = effects ? *effects : hydrated.surface;
    Paint paint;
    if (withOpacity) {
        // A canvas keeps its alpha of 1 when it is given a value outside 0 to 1.
        const double alpha = layer.opacity * ancestorOpacity(layers, layer);
        paint.alpha = alpha >= 0 && alpha <= 1 ? alpha : 1;
        paint.blend = layer.blend;
    }
    const double w = surface.width;
    const double h = surface.height;
    if (layer.quad) {
        // drawImageToQuad: two triangles, each with the affine matrix of its three corners.
        const std::array<Point, 4>& q = layer.corners;
        const std::array<Point, 4> from{{{0, 0}, {w, 0}, {w, h}, {0, h}}};
        const auto triangle = [&](std::size_t i0, std::size_t i1, std::size_t i2, const Triangle* except) -> std::optional<Triangle> {
            const Point s0 = from.at(i0);
            const Point s1 = from.at(i1);
            const Point s2 = from.at(i2);
            const Triangle to{q.at(i0), q.at(i1), q.at(i2)};
            const double det = (s1.x - s0.x) * (s2.y - s0.y) - (s2.x - s0.x) * (s1.y - s0.y);
            if (std::abs(det) <= 1e-6) return std::nullopt;
            Affine m;
            m.a = ((to[1].x - to[0].x) * (s2.y - s0.y) - (to[2].x - to[0].x) * (s1.y - s0.y)) / det;
            m.b = ((to[1].y - to[0].y) * (s2.y - s0.y) - (to[2].y - to[0].y) * (s1.y - s0.y)) / det;
            m.c = ((to[2].x - to[0].x) * (s1.x - s0.x) - (to[1].x - to[0].x) * (s2.x - s0.x)) / det;
            m.d = ((to[2].y - to[0].y) * (s1.x - s0.x) - (to[1].y - to[0].y) * (s2.x - s0.x)) / det;
            m.e = to[0].x - m.a * s0.x - m.c * s0.y;
            m.f = to[0].y - m.b * s0.x - m.d * s0.y;
            Paint clipped = paint;
            clipped.clip = &to;
            clipped.except = except;
            draw(target, surface, m, clipped);
            return to;
        };
        const auto firstTriangle = triangle(0, 1, 2, nullptr);
        // A pixel on the shared edge is drawn once.
        (void)triangle(0, 2, 3, firstTriangle ? &*firstTriangle : nullptr);
        return;
    }
    // computeCompositeOffset.
    const double offsetX = layer.x + hydrated.bounds.x;
    const double offsetY = layer.y + hydrated.bounds.y;
    const Surface* drawable = layer.type == LayerType::Vector && !effects && hydrated.vector ? &*hydrated.vector : &surface;
    Affine matrix;
    if (layer.scaleX != 1 || layer.scaleY != 1 || layer.rotation != 0) {
        matrix = translation(offsetX + w / 2, offsetY + h / 2).then(rotationOf(layer.rotation)).then(scaling(layer.scaleX, layer.scaleY)).then(translation(-w / 2, -h / 2));
    } else {
        matrix = translation(offsetX, offsetY);
    }
    // The decoded SVG is drawn into the rectangle of the layer's surface.
    if (drawable != &surface) matrix = matrix.then(scaling(w / drawable->width, h / drawable->height));
    draw(target, *drawable, matrix, paint);
}

Surface renderSurface(const Ordered& raw, const Options& options) {
    const Document doc = documentOf(raw);
    const double canvasWidth = std::max(1.0, jsRound(doc.width));
    const double canvasHeight = std::max(1.0, jsRound(doc.height));
    LayerMap layers;
    // The last layer of an id counts, as in the Map of the server.
    for (const Layer& layer : doc.layers) layers[layer.id] = &layer;
    if (options.layerId && !layers.contains(*options.layerId)) throw Failure{"The sketch has no layer " + *options.layerId + "."};

    Surface flat = surfaceOf(canvasWidth, canvasHeight);
    for (const Layer& layer : doc.layers) {
        const bool included = options.layerId ? layer.id == *options.layerId && layer.type != LayerType::Group
                                              : layer.type != LayerType::Group && layer.type != LayerType::Mask && compositeVisible(layers, layer);
        if (!included) continue;
        const Hydrated hydrated = hydrate(layer);
        drawLayer(flat, layers, layer, hydrated, !options.layerId);
    }

    // outputSize.
    const double w = options.width && *options.width > 0 ? *options.width : 0;
    const double h = options.height && *options.height > 0 ? *options.height : 0;
    double width = canvasWidth;
    double height = canvasHeight;
    if (w > 0 && h > 0) {
        width = w;
        height = h;
    } else if (w > 0) {
        width = w;
        height = std::max(1.0, jsRound(w * canvasHeight / canvasWidth));
    } else if (h > 0) {
        width = std::max(1.0, jsRound(h * canvasWidth / canvasHeight));
        height = h;
    }
    if (width == canvasWidth && height == canvasHeight) return flat;
    if (width < canvasWidth || height < canvasHeight) {
        if (width > kMaxDimension || height > kMaxDimension) (void)surfaceOf(width, height);  // throws: over the limit
        return resized(flat, static_cast<int>(width), static_cast<int>(height));
    }
    Surface out = surfaceOf(width, height);
    draw(out, flat, scaling(width / canvasWidth, height / canvasHeight), {});
    return out;
}

} // namespace

std::optional<Image> render(const Ordered& document, const Options& options, std::string& error) {
    if (!vipsReady(error)) return std::nullopt;
    try {
        return straight(renderSurface(document, options));
    } catch (const Failure& failure) {
        error = failure.what();
    } catch (const std::bad_alloc&) {
        error = "the sketch needs more memory than there is";
    }
    return std::nullopt;
}

std::optional<std::string> encodePng(const Image& image, std::string& error) {
    if (!vipsReady(error)) return std::nullopt;
    const std::size_t size = static_cast<std::size_t>(image.width) * static_cast<std::size_t>(image.height) * 4;
    if (image.width < 1 || image.height < 1 || image.rgba.size() != size) {
        error = "the image has no pixels";
        return std::nullopt;
    }
    // The libvips image reads the pixels of `image`, which outlives it here.
    VImage memory(vips_image_new_from_memory(image.rgba.data(), size, image.width, image.height, 4, VIPS_FORMAT_UCHAR));
    if (!memory || !apply(memory, [](VipsImage* in, VipsImage** out) { return vips_copy(in, out, "interpretation", VIPS_INTERPRETATION_sRGB, nullptr); })) {
        error = vipsError();
        return std::nullopt;
    }
    void* raw = nullptr;
    std::size_t length = 0;
    const int rc = vips_pngsave_buffer(memory.get(), &raw, &length, "compression", 6, nullptr);
    const VMemory buffer(raw);
    if (rc != 0 || !buffer) {
        error = vipsError();
        return std::nullopt;
    }
    return std::string(static_cast<const char*>(buffer.get()), length);
}

std::optional<Image> decode(std::string_view bytes, std::string& error) {
    return decodeAt(bytes, 1, error);
}

std::optional<std::string> fromBase64(std::string_view text, bool strict) {
    std::string symbols;
    symbols.reserve(text.size());
    for (const char c : text) {
        if (strict) {
            if (c == ' ' || c == '\t' || c == '\n' || c == '\f' || c == '\r') continue;
            symbols.push_back(c);
        } else {
            if (c == '=') break;
            if (base64Value(c) >= 0) symbols.push_back(c);
        }
    }
    if (strict) {
        if (symbols.size() % 4 == 0 && symbols.ends_with("==")) symbols.resize(symbols.size() - 2);
        else if (symbols.size() % 4 == 0 && symbols.ends_with("=")) symbols.pop_back();
        if (symbols.size() % 4 == 1) return std::nullopt;
        for (const char c : symbols) {
            if (base64Value(c) < 0 || c == '-' || c == '_') return std::nullopt;
        }
    }
    std::string out;
    out.reserve(symbols.size() / 4 * 3 + 3);
    unsigned buffer = 0;
    int bits = 0;
    for (const char c : symbols) {
        buffer = (buffer << 6U) | static_cast<unsigned>(base64Value(c));
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out.push_back(static_cast<char>((buffer >> static_cast<unsigned>(bits)) & 0xFFU));
        }
    }
    return out;
}

std::string toBase64(std::string_view bytes) {
    static constexpr std::string_view kAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    out.reserve((bytes.size() + 2) / 3 * 4);
    for (std::size_t i = 0; i < bytes.size(); i += 3) {
        const unsigned b0 = static_cast<unsigned char>(bytes[i]);
        const unsigned b1 = i + 1 < bytes.size() ? static_cast<unsigned char>(bytes[i + 1]) : 0;
        const unsigned b2 = i + 2 < bytes.size() ? static_cast<unsigned char>(bytes[i + 2]) : 0;
        out.push_back(kAlphabet[b0 >> 2U]);
        out.push_back(kAlphabet[((b0 & 0x3U) << 4U) | (b1 >> 4U)]);
        out.push_back(i + 1 < bytes.size() ? kAlphabet[((b1 & 0xFU) << 2U) | (b2 >> 6U)] : '=');
        out.push_back(i + 2 < bytes.size() ? kAlphabet[b2 & 0x3FU] : '=');
    }
    return out;
}

} // namespace nodetool::documents::sketchrender
