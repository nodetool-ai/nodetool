// tst_daemon_sketch_file (daemon-native-store.md, the sketch project file):
// the OpenRaster zip of sketch_file.h, its renderer and its zip container,
// the file in the save, create and remove of the C++ store, and the interop
// with sketch-file.ts of project-services. No daemon process runs here: the
// stores run in this process. Run under ASan+UBSan and under TSan.
#include "daemon_test.h"

#include "lifecycle_store.h"
#include "save_files.h"
#include "save_json.h"
#include "save_store.h"
#include "sketch_file.h"
#include "sketch_render.h"
#include "sketch_zip.h"

#include <array>
#include <cmath>
#include <cstdlib>

using namespace dt;
using nodetool::daemon::server::savejson::Ordered;
namespace savejson = nodetool::daemon::server::savejson;
namespace sketchfile = nodetool::daemon::server::sketchfile;
namespace sketchrender = nodetool::daemon::server::sketchrender;
namespace sketchzip = nodetool::daemon::server::sketchzip;

namespace {

using Color = std::array<int, 4>;

std::string png(int width, int height, const Color& color) {
    sketchrender::Image image{width, height, {}};
    image.rgba.reserve(static_cast<std::size_t>(width) * static_cast<std::size_t>(height) * 4);
    for (int i = 0; i < width * height; ++i) {
        for (const int channel : color) image.rgba.push_back(static_cast<std::uint8_t>(channel));
    }
    std::string error;
    return need(sketchrender::encodePng(image, error), "a PNG is encoded: " + error);
}

std::string dataUrl(const std::string& bytes, const std::string& type = "image/png") {
    return "data:" + type + ";base64," + sketchrender::toBase64(bytes);
}

// encodeSketchLayerData of the protocol.
std::string envelope(const std::string& image, int x, int y, int width, int height) {
    Ordered payload = Ordered::object();
    payload["version"] = 1;
    payload["image"] = image;
    payload["bounds"] = Ordered{{"x", x}, {"y", y}, {"width", width}, {"height", height}};
    return "ntlayer:" + sketchrender::toBase64(savejson::stringify(payload));
}

Ordered layer(const std::string& id, const std::string& type, const Ordered& data) {
    Ordered out = Ordered::object();
    out["id"] = id;
    out["name"] = "Layer " + id;
    out["type"] = type;
    out["visible"] = true;
    out["opacity"] = 1;
    out["locked"] = false;
    out["alphaLock"] = false;
    out["blendMode"] = "normal";
    out["data"] = data;
    out["transform"] = Ordered{{"x", 0}, {"y", 0}};
    out["contentBounds"] = Ordered{{"x", 0}, {"y", 0}, {"width", 8}, {"height", 8}};
    out["effects"] = Ordered::array();
    return out;
}

// The document text of a sketch file with these layers, the bottom one first.
std::string fileText(int width, int height, const Ordered& layers, const Ordered& history = Ordered::array()) {
    Ordered sketch = Ordered::object();
    sketch["version"] = 3;
    sketch["canvas"] = Ordered{{"width", width}, {"height", height}, {"backgroundColor", "#ffffff"}};
    sketch["layers"] = layers;
    sketch["activeLayerId"] = layers.empty() ? Ordered("") : layers.back()["id"];
    sketch["maskLayerId"] = nullptr;
    sketch["history"] = history;
    Ordered file = Ordered::object();
    file["format"] = "nodetool.sketch";
    file["version"] = 1;
    file["id"] = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
    file["width"] = width;
    file["height"] = height;
    file["background_color"] = "#ffffff";
    file["workflow_id"] = nullptr;
    file["document"] = Ordered{{"sketch", sketch}, {"layerBindings", Ordered::array()}};
    return savejson::stringify(file, 2) + "\n";
}

std::string encoded(const std::string& text) {
    std::string error;
    return need(sketchfile::encode(text, error), "the sketch file is encoded: " + error);
}

sketchzip::Archive unzip(const std::string& zip) {
    std::string error;
    return need(sketchzip::read(zip, {}, error), "the sketch file is a zip: " + error);
}

const std::string& entry(const sketchzip::Archive& archive, const std::string& name) {
    const std::string* bytes = archive.find(name);
    require(bytes != nullptr, "the zip has " + name);
    return *bytes;
}

sketchrender::Image pixels(const std::string& bytes) {
    std::string error;
    return need(sketchrender::decode(bytes, error), "the image decodes: " + error);
}

Color at(const sketchrender::Image& image, int x, int y) {
    const std::size_t i = (static_cast<std::size_t>(y) * static_cast<std::size_t>(image.width) + static_cast<std::size_t>(x)) * 4;
    return {image.rgba[i], image.rgba[i + 1], image.rgba[i + 2], image.rgba[i + 3]};
}

std::string show(const Color& color) {
    return "(" + std::to_string(color[0]) + "," + std::to_string(color[1]) + "," + std::to_string(color[2]) + "," + std::to_string(color[3]) + ")";
}

bool colorNear(const Color& got, const Color& want, int tolerance = 1) {
    for (std::size_t i = 0; i < 4; ++i) {
        if (std::abs(got.at(i) - want.at(i)) > tolerance) return false;
    }
    return true;
}

void requireColor(const sketchrender::Image& image, int x, int y, const Color& want, const std::string& what, int tolerance = 1) {
    const Color got = at(image, x, y);
    require(colorNear(got, want, tolerance), what + ": pixel " + std::to_string(x) + "," + std::to_string(y) + " is " + show(got) + ", not " + show(want));
}

bool contains(const std::string& text, const std::string& part) {
    return text.find(part) != std::string::npos;
}

// Write then read gives the same document, and the zip has the entries of sketch-file.ts.
void roundTrip() {
    const std::string red = png(8, 8, {255, 0, 0, 255});
    const std::string blue = png(2, 2, {0, 0, 255, 128});
    const std::string old = png(2, 2, {9, 9, 9, 255});
    Ordered layers = Ordered::array();
    layers.push_back(layer("base", "raster", dataUrl(red)));
    layers.push_back(layer("top", "raster", envelope(dataUrl(blue), 3, 4, 2, 2)));
    // An id that is no safe file name gets a numbered stem.
    layers.push_back(layer("not/safe", "raster", dataUrl(blue)));
    layers.push_back(layer("empty", "raster", nullptr));
    layers.push_back(layer("asset", "raster", "asset://0123456789ab"));
    Ordered history = Ordered::array();
    history.push_back(Ordered{{"label", "stroke"}, {"layerSnapshots", Ordered{{"top", envelope(dataUrl(old), 0, 0, 2, 2)}, {"base", dataUrl(old)}, {"gone", nullptr}}}});
    const std::string text = fileText(8, 8, layers, history);

    const std::string zip = encoded(text);
    require(encoded(text) == zip, "equal text gives equal bytes");
    // OpenRaster: `mimetype` is the first entry and is stored, so its text is at a fixed place.
    require(zip.substr(0, 4) == std::string("PK\x03\x04", 4) && zip.substr(30, 8) == "mimetype" && zip.substr(38, 16) == "image/openraster",
            "mimetype is the first entry and is stored");
    require(static_cast<unsigned char>(zip[8]) == 0 && static_cast<unsigned char>(zip[9]) == 0, "mimetype has the stored method");

    const sketchzip::Archive archive = unzip(zip);
    std::vector<std::string> names;
    for (const auto& [name, bytes] : archive.entries) names.push_back(name);
    const std::vector<std::string> want{"mimetype",          "stack.xml",         "mergedimage.png",   "Thumbnails/thumbnail.png",
                                        "data/base.png",     "data/top.png",      "data/layer-3.png",  "data/asset.composite.png",
                                        "nodetool/history/0/top.png", "nodetool/history/0/base.png", "nodetool/sketch.json"};
    require(names == want, "the zip has the entries of a sketch file in their order: " + Json(names).dump());
    require(entry(archive, "data/base.png") == red && entry(archive, "data/top.png") == blue && entry(archive, "nodetool/history/0/base.png") == old,
            "a raster is stored as the bytes of its data URL");

    // No base64 stays in nodetool/sketch.json: an image is its path, an envelope is an object.
    const Ordered json = Ordered::parse(entry(archive, "nodetool/sketch.json"));
    const Ordered& stored = json["document"]["sketch"]["layers"];
    require(stored[0]["data"] == "data/base.png", "a bare image becomes its path: " + stored[0]["data"].dump());
    require(stored[1]["data"] == Ordered::parse(R"({"ntlayer":{"version":1,"image":"data/top.png","bounds":{"x":3,"y":4,"width":2,"height":2}}})"),
            "an envelope becomes an object with the path: " + stored[1]["data"].dump());
    require(stored[3]["data"].is_null() && stored[4]["data"] == "asset://0123456789ab", "a layer with no raster keeps its data");
    require(!contains(entry(archive, "nodetool/sketch.json"), "base64"), "no base64 stays in the JSON");
    require(json["document"]["sketch"]["history"][0]["layerSnapshots"]["top"]["ntlayer"]["image"] == "nodetool/history/0/top.png",
            "a history snapshot is a path in nodetool/history");

    std::string error;
    const auto back = sketchfile::decode(zip, error);
    require(back.has_value() && *back == text, "decode gives the document text that was encoded: " + error);
}

// stack.xml: the top of the stack first, groups as nested stacks, and the attributes of each layer.
void stackOrder() {
    const std::string red = png(8, 8, {255, 0, 0, 255});
    const std::string small = png(2, 2, {0, 255, 0, 255});
    Ordered layers = Ordered::array();
    layers.push_back(layer("bottom", "raster", dataUrl(red)));
    Ordered group = layer("folder", "group", nullptr);
    group["name"] = "A <group> & \"more\"";
    group["opacity"] = 0.5;
    layers.push_back(group);
    Ordered inner = layer("inner", "raster", envelope(dataUrl(small), 3, 4, 2, 2));
    inner["parentId"] = "folder";
    inner["blendMode"] = "multiply";
    inner["transform"] = Ordered{{"kind", "affine"}, {"x", 1.4}, {"y", -6}, {"scaleX", 1}, {"scaleY", 1}, {"rotation", 0}};
    layers.push_back(inner);
    Ordered innerTop = layer("inner-top", "raster", dataUrl(red));
    innerTop["parentId"] = "folder";
    innerTop["visible"] = false;
    innerTop["blendMode"] = "add";
    layers.push_back(innerTop);
    Ordered top = layer("top", "raster", dataUrl(red));
    top["opacity"] = 0.25;
    top["blendMode"] = "no-such-mode";
    layers.push_back(top);
    // A layer with no raster is not in stack.xml.
    layers.push_back(layer("empty", "raster", nullptr));

    const std::string xml = entry(unzip(encoded(fileText(8, 8, layers))), "stack.xml");
    const std::string want =
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
        "<image version=\"0.0.5\" w=\"8\" h=\"8\">\n"
        "  <stack>\n"
        "    <layer name=\"Layer top\" opacity=\"0.25\" visibility=\"visible\" composite-op=\"svg:src-over\" src=\"data/top.png\" x=\"0\" y=\"0\"/>\n"
        "    <stack name=\"A &lt;group&gt; &amp; &quot;more&quot;\" opacity=\"0.5\" visibility=\"visible\" composite-op=\"svg:src-over\">\n"
        "      <layer name=\"Layer inner-top\" opacity=\"1\" visibility=\"hidden\" composite-op=\"svg:plus\" src=\"data/inner-top.png\" x=\"0\" y=\"0\"/>\n"
        "      <layer name=\"Layer inner\" opacity=\"1\" visibility=\"visible\" composite-op=\"svg:multiply\" src=\"data/inner.png\" x=\"4\" y=\"-2\"/>\n"
        "    </stack>\n"
        "    <layer name=\"Layer bottom\" opacity=\"1\" visibility=\"visible\" composite-op=\"svg:src-over\" src=\"data/bottom.png\" x=\"0\" y=\"0\"/>\n"
        "  </stack>\n"
        "</image>\n";
    require(xml == want, "stack.xml lists the top first, with groups as stacks:\n" + xml);
}

// The blend formulas of compositing: B(cb, cs) of each mode on straight colour.
double blendOf(const std::string& mode, double cb, double cs) {
    const auto hard = [](double below, double above) { return above <= 0.5 ? below * 2 * above : below + (2 * above - 1) - below * (2 * above - 1); };
    if (mode == "multiply") return cb * cs;
    if (mode == "screen") return cb + cs - cb * cs;
    if (mode == "overlay") return hard(cs, cb);
    if (mode == "darken") return std::min(cb, cs);
    if (mode == "lighten") return std::max(cb, cs);
    if (mode == "color-dodge") return cb == 0 ? 0 : cs >= 1 ? 1 : std::min(1.0, cb / (1 - cs));
    if (mode == "color-burn") return cb >= 1 ? 1 : cs <= 0 ? 0 : 1 - std::min(1.0, (1 - cb) / cs);
    if (mode == "hard-light") return hard(cb, cs);
    if (mode == "soft-light") {
        if (cs <= 0.5) return cb - (1 - 2 * cs) * cb * (1 - cb);
        const double d = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : std::sqrt(cb);
        return cb + (2 * cs - 1) * (d - cb);
    }
    if (mode == "difference") return std::abs(cb - cs);
    if (mode == "exclusion") return cb + cs - 2 * cb * cs;
    if (mode == "add") return std::min(1.0, cb + cs);
    return cs;
}

void blendModes() {
    const Color below{100, 200, 30, 255};
    const Color above{200, 60, 250, 255};
    const std::string bottom = png(4, 4, below);
    const std::string topPng = png(4, 4, above);
    for (const std::string mode : {"normal", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn", "hard-light",
                                   "soft-light", "difference", "exclusion", "add"}) {
        Ordered layers = Ordered::array();
        layers.push_back(layer("b", "raster", dataUrl(bottom)));
        Ordered top = layer("t", "raster", dataUrl(topPng));
        top["blendMode"] = mode;
        layers.push_back(top);
        const sketchzip::Archive archive = unzip(encoded(fileText(4, 4, layers)));
        Color want{0, 0, 0, 255};
        for (std::size_t c = 0; c < 3; ++c) want.at(c) = static_cast<int>(std::lround(blendOf(mode, below.at(c) / 255.0, above.at(c) / 255.0) * 255));
        requireColor(pixels(entry(archive, "mergedimage.png")), 2, 2, want, "the merged image blends with " + mode);
    }
    // Known values, apart from the formulas above.
    const auto merged = [&](const std::string& mode) {
        Ordered layers = Ordered::array();
        layers.push_back(layer("b", "raster", dataUrl(bottom)));
        Ordered top = layer("t", "raster", dataUrl(topPng));
        top["blendMode"] = mode;
        layers.push_back(top);
        return pixels(entry(unzip(encoded(fileText(4, 4, layers))), "mergedimage.png"));
    };
    requireColor(merged("multiply"), 0, 0, {78, 47, 29, 255}, "multiply is the product");
    requireColor(merged("screen"), 0, 0, {222, 213, 251, 255}, "screen is the inverse product");
    requireColor(merged("add"), 0, 0, {255, 255, 255, 255}, "add is the clamped sum");
    requireColor(merged("difference"), 0, 0, {100, 140, 220, 255}, "difference is the distance");
    requireColor(merged("normal"), 0, 0, above, "normal is the top layer", 0);
}

// Opacity of a layer and of its groups, and the layers that are not drawn.
void opacityAndGroups() {
    const std::string red = png(4, 4, {255, 0, 0, 255});
    const std::string green = png(4, 4, {0, 255, 0, 255});
    const auto merged = [](const Ordered& layers) { return pixels(entry(unzip(encoded(fileText(4, 4, layers))), "mergedimage.png")); };

    Ordered half = layer("half", "raster", dataUrl(red));
    half["opacity"] = 0.5;
    requireColor(merged(Ordered::array({half})), 1, 1, {255, 0, 0, 128}, "a layer at half opacity over nothing is half transparent");

    // Half red over green, straight colour.
    Ordered base = layer("base", "raster", dataUrl(green));
    requireColor(merged(Ordered::array({base, half})), 1, 1, {128, 128, 0, 255}, "a layer at half opacity mixes with the layer below");

    // The opacity of every group above a layer multiplies into it.
    Ordered outer = layer("outer", "group", nullptr);
    outer["opacity"] = 0.5;
    Ordered folder = layer("folder", "group", nullptr);
    folder["opacity"] = 0.5;
    folder["parentId"] = "outer";
    Ordered child = layer("child", "raster", dataUrl(red));
    child["parentId"] = "folder";
    requireColor(merged(Ordered::array({outer, folder, child})), 1, 1, {255, 0, 0, 64}, "the opacity of two groups multiplies into the layer");

    // A hidden group hides its layers. A hidden layer is not drawn.
    folder["visible"] = false;
    requireColor(merged(Ordered::array({base, outer, folder, child})), 1, 1, {0, 255, 0, 255}, "a hidden group hides its layers", 0);
    Ordered hidden = layer("hidden", "raster", dataUrl(red));
    hidden["visible"] = false;
    requireColor(merged(Ordered::array({base, hidden})), 1, 1, {0, 255, 0, 255}, "a hidden layer is not drawn", 0);
}

// A mask layer keeps its raster in the zip and is not in the merged image.
void maskLayers() {
    const std::string green = png(4, 4, {0, 255, 0, 255});
    const std::string white = png(4, 4, {255, 255, 255, 255});
    Ordered layers = Ordered::array();
    layers.push_back(layer("base", "raster", dataUrl(green)));
    layers.push_back(layer("mask", "mask", dataUrl(white)));
    const std::string text = fileText(4, 4, layers);
    const std::string zip = encoded(text);
    const sketchzip::Archive archive = unzip(zip);
    require(entry(archive, "data/mask.png") == white, "the raster of a mask layer is stored");
    require(contains(entry(archive, "stack.xml"), "src=\"data/mask.png\""), "stack.xml names the mask layer");
    requireColor(pixels(entry(archive, "mergedimage.png")), 1, 1, {0, 255, 0, 255}, "the mask layer is not in the merged image", 0);
    std::string error;
    require(sketchfile::decode(zip, error) == std::optional<std::string>(text), "a sketch with a mask layer round trips: " + error);
}

// The bounds of an envelope place the raster on the canvas and in stack.xml.
void envelopeBounds() {
    const std::string blue = png(2, 3, {0, 0, 255, 255});
    Ordered placed = layer("placed", "raster", envelope(dataUrl(blue), 3, 4, 2, 3));
    // The content bounds of the layer do not count when the envelope has bounds.
    placed["contentBounds"] = Ordered{{"x", 0}, {"y", 0}, {"width", 8}, {"height", 8}};
    placed["transform"] = Ordered{{"x", 1}, {"y", -1}};
    const sketchzip::Archive archive = unzip(encoded(fileText(8, 8, Ordered::array({placed}))));
    require(contains(entry(archive, "stack.xml"), "src=\"data/placed.png\" x=\"4\" y=\"3\""), "stack.xml places the raster: " + entry(archive, "stack.xml"));
    const sketchrender::Image merged = pixels(entry(archive, "mergedimage.png"));
    require(merged.width == 8 && merged.height == 8, "the merged image has the size of the canvas");
    for (int y = 0; y < 8; ++y) {
        for (int x = 0; x < 8; ++x) {
            const bool inside = x >= 4 && x < 6 && y >= 3 && y < 6;
            requireColor(merged, x, y, inside ? Color{0, 0, 255, 255} : Color{0, 0, 0, 0}, "the raster is at its bounds and nowhere else", 0);
        }
    }
    // A raster that hangs over the edge of the canvas is cut there.
    Ordered over = layer("over", "raster", envelope(dataUrl(blue), -1, 6, 2, 3));
    const sketchrender::Image cut = pixels(entry(unzip(encoded(fileText(8, 8, Ordered::array({over})))), "mergedimage.png"));
    requireColor(cut, 0, 7, {0, 0, 255, 255}, "the part on the canvas is drawn", 0);
    requireColor(cut, 1, 7, {0, 0, 0, 0}, "the rest of the canvas is empty", 0);
}

// A vector layer, and a raster with a scale, a rotation or a warp, is drawn alone at canvas size.
void composites() {
    const std::string svg = R"(<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect x="0" y="12" width="6" height="4" fill="#ff0000"/></svg>)";
    const std::string svgUrl = "data:image/svg+xml;base64," + sketchrender::toBase64(svg);
    Ordered vector = layer("shape", "vector", svgUrl);
    vector["contentBounds"] = Ordered{{"x", 0}, {"y", 0}, {"width", 16}, {"height", 16}};
    vector["opacity"] = 0.5;

    const std::string blue = png(4, 4, {0, 0, 255, 255});
    Ordered scaled = layer("scaled", "raster", envelope(dataUrl(blue), 6, 6, 4, 4));
    scaled["transform"] = Ordered{{"kind", "affine"}, {"x", 0}, {"y", 0}, {"scaleX", 2}, {"scaleY", 2}, {"rotation", 0}};
    Ordered turned = layer("turned", "raster", envelope(dataUrl(png(8, 2, {0, 255, 0, 255})), 4, 7, 8, 2));
    turned["transform"] = Ordered{{"kind", "affine"}, {"x", 0}, {"y", 0}, {"scaleX", 1}, {"scaleY", 1}, {"rotation", std::acos(-1.0) / 2}};
    Ordered warped = layer("warped", "raster", dataUrl(blue));
    warped["contentBounds"] = Ordered{{"x", 0}, {"y", 0}, {"width", 4}, {"height", 4}};
    warped["transform"] = Ordered{{"kind", "quad"},
                                  {"mode", "distort"},
                                  {"quad", Ordered::array({Ordered{{"x", 8}, {"y", 0}}, Ordered{{"x", 16}, {"y", 0}}, Ordered{{"x", 16}, {"y", 8}}, Ordered{{"x", 8}, {"y", 8}}})}};

    const std::string text = fileText(16, 16, Ordered::array({vector, scaled, turned, warped}));
    const std::string zip = encoded(text);
    const sketchzip::Archive archive = unzip(zip);
    const std::string xml = entry(archive, "stack.xml");

    // The vector layer keeps its SVG in the JSON and gets a composite for other readers.
    const Ordered json = Ordered::parse(entry(archive, "nodetool/sketch.json"));
    require(json["document"]["sketch"]["layers"][0]["data"] == svgUrl, "a vector layer keeps its SVG data URL");
    require(contains(xml, "opacity=\"0.5\" visibility=\"visible\" composite-op=\"svg:src-over\" src=\"data/shape.composite.png\" x=\"0\" y=\"0\""),
            "stack.xml names the composite of the vector layer at the origin: " + xml);
    const sketchrender::Image shape = pixels(entry(archive, "data/shape.composite.png"));
    require(shape.width == 16 && shape.height == 16, "a composite has the size of the canvas");
    // The composite is the layer alone, without its opacity.
    // Windows vcpkg libvips is built without librsvg; verify SVG pixels whenever the SVG loader is available.
    std::string svgProbeError;
    const bool svgSupported = sketchrender::decode(svg, svgProbeError).has_value();
    if (svgSupported) {
        requireColor(shape, 2, 14, {255, 0, 0, 255}, "the rectangle of the SVG is drawn");
    }
#if !defined(_WIN32)
    else {
        require(false, "libvips SVG loader must be present on POSIX: " + svgProbeError);
    }
#endif
    requireColor(shape, 8, 8, {0, 0, 0, 0}, "outside the rectangle the composite is empty");

    // A raster of 4 px at 6,6 with a scale of 2 covers 4,4 to 12,12.
    require(archive.find("data/scaled.png") != nullptr && contains(xml, "src=\"data/scaled.composite.png\" x=\"0\" y=\"0\""),
            "a scaled raster keeps its raster and gets a composite");
    const sketchrender::Image big = pixels(entry(archive, "data/scaled.composite.png"));
    requireColor(big, 4, 4, {0, 0, 255, 255}, "the scaled raster starts at 4,4");
    requireColor(big, 11, 11, {0, 0, 255, 255}, "the scaled raster ends at 12,12");
    requireColor(big, 3, 8, {0, 0, 0, 0}, "left of the scaled raster is empty");
    requireColor(big, 12, 8, {0, 0, 0, 0}, "right of the scaled raster is empty");

    // 8 by 2 px around 8,8, turned a quarter: 2 by 8 px.
    const sketchrender::Image quarter = pixels(entry(archive, "data/turned.composite.png"));
    requireColor(quarter, 7, 4, {0, 255, 0, 255}, "the turned raster is upright");
    requireColor(quarter, 8, 11, {0, 255, 0, 255}, "the turned raster is 8 px high");
    requireColor(quarter, 5, 8, {0, 0, 0, 0}, "the turned raster is 2 px wide");
    requireColor(quarter, 10, 8, {0, 0, 0, 0}, "the turned raster is 2 px wide");

    // The warp puts the 4 px raster on the square 8,0 to 16,8.
    const sketchrender::Image warp = pixels(entry(archive, "data/warped.composite.png"));
    requireColor(warp, 9, 1, {0, 0, 255, 255}, "the warped raster covers its quad");
    requireColor(warp, 14, 6, {0, 0, 255, 255}, "the warped raster covers its quad");
    requireColor(warp, 12, 4, {0, 0, 255, 255}, "the diagonal of the quad is drawn once");
    requireColor(warp, 6, 4, {0, 0, 0, 0}, "outside the quad is empty");

    // The merged image has every layer, the vector layer at half opacity.
    const sketchrender::Image merged = pixels(entry(archive, "mergedimage.png"));
    requireColor(merged, 14, 14, {0, 0, 0, 0}, "nothing is drawn where no layer is");
    if (svgSupported) {
        requireColor(merged, 2, 14, {255, 0, 0, 128}, "the vector layer is in the merged image at its opacity");
    }
    requireColor(merged, 13, 2, {0, 0, 255, 255}, "the warped raster is in the merged image");

    std::string error;
    require(sketchfile::decode(zip, error) == std::optional<std::string>(text), "a sketch with composites round trips: " + error);

    // A layer over the render limit fails the file, as it does on the server.
    Ordered huge = layer("huge", "vector", svgUrl);
    huge["contentBounds"] = Ordered{{"x", 0}, {"y", 0}, {"width", 20000}, {"height", 4}};
    require(!sketchfile::encode(fileText(16, 16, Ordered::array({huge})), error) && contains(error, "over the render limit"),
            "a layer over the render limit is refused: " + error);
}

// The thumbnail is the merged image, at most 256 px on a side.
void thumbnail() {
    const auto sizes = [](int width, int height) {
        Ordered layers = Ordered::array();
        Ordered base = layer("base", "raster", dataUrl(png(width, height, {10, 200, 30, 255})));
        base["contentBounds"] = Ordered{{"x", 0}, {"y", 0}, {"width", width}, {"height", height}};
        layers.push_back(base);
        const sketchzip::Archive archive = unzip(encoded(fileText(width, height, layers)));
        const sketchrender::Image merged = pixels(entry(archive, "mergedimage.png"));
        require(merged.width == width && merged.height == height, "the merged image has the size of the canvas");
        const sketchrender::Image small = pixels(entry(archive, "Thumbnails/thumbnail.png"));
        requireColor(small, small.width / 2, small.height / 2, {10, 200, 30, 255}, "the thumbnail shows the sketch");
        requireColor(small, small.width - 1, small.height - 1, {10, 200, 30, 255}, "the thumbnail shows the sketch to its edge");
        return std::pair(small.width, small.height);
    };
    require(sizes(1024, 512) == std::pair(256, 128), "a wide sketch has a thumbnail of 256 by 128");
    require(sizes(300, 900) == std::pair(85, 256), "a tall sketch has a thumbnail 256 high");
    require(sizes(256, 256) == std::pair(256, 256), "a sketch of 256 px keeps its size");
    require(sizes(8, 6) == std::pair(8, 6), "a small sketch is not enlarged");
}

// An OpenRaster zip another app saved: no nodetool/sketch.json, layers from stack.xml.
void foreignZip() {
    const std::string paper = png(8, 8, {255, 255, 255, 255});
    const std::string ink = png(3, 2, {0, 0, 0, 255});
    const std::string xml =
        "<?xml version='1.0' encoding='UTF-8'?>\n"
        "<image version=\"0.0.3\" w=\"8\" h=\"8\" xres=\"72\" yres=\"72\">\n"
        " <stack>\n"
        "  <layer name=\"Ink &amp; &quot;wash&quot;\" visibility=\"hidden\" opacity=\"0.5\" composite-op=\"svg:multiply\" src=\"data/layer1.png\" x=\"2\" y=\"-1\" />\n"
        "  <stack name=\"Folder\" opacity=\"1.0\">\n"
        "   <layer opacity=\"oops\" composite-op=\"krita:unknown\" src=\"data/layer1.png\"/>\n"
        "  </stack>\n"
        "  <layer name=\"Paper\" visibility=\"visible\" opacity=\"1.0\" composite-op=\"svg:src-over\" src=\"data/layer0.png\" x=\"0\" y=\"0\"/>\n"
        " </stack>\n"
        "</image>\n";
    // Krita deflates stack.xml and stores the rest.
    const auto zipOf = [&](const std::string& stack, bool withInk) {
        std::vector<sketchzip::Entry> entries{{"mimetype", "image/openraster", true}, {"stack.xml", stack, false}, {"data/layer0.png", paper, true}};
        if (withInk) entries.push_back({"data/layer1.png", ink, true});
        entries.push_back({"mergedimage.png", paper, true});
        return need(sketchzip::write(entries), "the zip is written");
    };
    std::string error;
    const auto decoded = sketchfile::decode(zipOf(xml, true), error);
    require(decoded.has_value(), "an OpenRaster zip with no nodetool/sketch.json is read: " + error);
    const std::string text = decoded.value_or(std::string());
    const Ordered file = Ordered::parse(text);
    require(file["format"] == "nodetool.sketch" && file["version"] == 1 && !file.contains("id") && file["width"] == 8 && file["height"] == 8 &&
                file["background_color"] == "#ffffff" && file["workflow_id"].is_null(),
            "the file has the fields of a sketch file and no id: " + text);
    const Ordered& sketch = file["document"]["sketch"];
    require(sketch["version"] == 3 && sketch["canvas"] == Ordered{{"width", 8}, {"height", 8}, {"backgroundColor", "#ffffff"}} &&
                sketch["maskLayerId"].is_null() && file["document"]["layerBindings"] == Ordered::array(),
            "the sketch has the canvas of stack.xml");
    // The bottom of the stack first, groups flattened.
    const Ordered& layers = sketch["layers"];
    require(layers.size() == 3 && sketch["activeLayerId"] == "layer-1", "each layer of stack.xml is a layer, the top one active: " + layers.dump());
    require(layers[0]["id"] == "layer-3" && layers[0]["name"] == "Paper" && layers[0]["type"] == "raster" && layers[0]["visible"] == true &&
                layers[0]["opacity"] == 1 && layers[0]["blendMode"] == "normal" && layers[0]["data"] == dataUrl(paper) &&
                layers[0]["transform"] == Ordered{{"x", 0}, {"y", 0}} &&
                layers[0]["contentBounds"] == Ordered{{"x", 0}, {"y", 0}, {"width", 8}, {"height", 8}} && layers[0]["effects"] == Ordered::array() &&
                layers[0]["locked"] == false && layers[0]["alphaLock"] == false,
            "the bottom layer is first: " + layers[0].dump());
    require(layers[1]["id"] == "layer-2" && layers[1]["name"] == "Layer 2" && layers[1]["opacity"] == 1 && layers[1]["blendMode"] == "normal" &&
                layers[1]["visible"] == true && layers[1]["contentBounds"] == Ordered{{"x", 0}, {"y", 0}, {"width", 3}, {"height", 2}},
            "a layer in a group, with no name and values that do not parse, gets the defaults: " + layers[1].dump());
    require(layers[2]["id"] == "layer-1" && layers[2]["name"] == "Ink & \"wash\"" && layers[2]["visible"] == false && layers[2]["opacity"] == 0.5 &&
                layers[2]["blendMode"] == "multiply" && layers[2]["transform"] == Ordered{{"x", 2}, {"y", -1}} && layers[2]["data"] == dataUrl(ink),
            "the top layer is last, with its position, opacity, visibility and blend mode: " + layers[2].dump());

    // The imported file is a valid edit of a sketch row, and it can be written again.
    Ordered body = file;
    body.erase("format");
    body.erase("version");
    const nodetool::daemon::server::savesql::Row row{{"id", std::string("s1")}, {"width", std::int64_t{4}}, {"height", std::int64_t{4}}};
    const auto edited = sketchfile::rowOfFileEdit(row, body);
    require(std::holds_alternative<nodetool::daemon::server::savesql::Row>(edited), "the imported file is a valid sketch");
    const auto& fields = std::get<nodetool::daemon::server::savesql::Row>(edited);
    require(fields.at("width") == nodetool::daemon::server::savesql::Cell(std::int64_t{8}) &&
                fields.at("background_color") == nodetool::daemon::server::savesql::Cell(std::string("#ffffff")) &&
                std::holds_alternative<std::nullptr_t>(fields.at("workflow_id")) &&
                std::get<std::string>(fields.at("document")) == savejson::stringify(file["document"]),
            "the row takes the size, the background and the document of the file");
    const sketchzip::Archive again = unzip(encoded(text));
    require(contains(entry(again, "stack.xml"), "name=\"Ink &amp; &quot;wash&quot;\" opacity=\"0.5\" visibility=\"hidden\" composite-op=\"svg:multiply\" "
                                                 "src=\"data/layer-1.png\" x=\"2\" y=\"-1\""),
            "the imported sketch is written with the same stack: " + entry(again, "stack.xml"));

    // What is refused, with the reason of the server.
    require(!sketchfile::decode(zipOf(xml, false), error) && error == "The image of layer \"Ink & \"wash\"\" is missing: data/layer1.png",
            "a layer with no image is refused: " + error);
    require(!sketchfile::decode(zipOf("<image w=\"0\" h=\"8\"><stack/></image>", true), error) && error == "The stack.xml of the file has no valid image size",
            "a stack with no size is refused: " + error);
    require(!sketchfile::decode(need(sketchzip::write({{"mimetype", "image/openraster", true}}), "zip"), error) &&
                error == "The file is no sketch: it has neither nodetool/sketch.json nor stack.xml",
            "a zip with no stack is refused: " + error);
    require(!sketchfile::decode(need(sketchzip::write({{"mimetype", "application/zip", true}, {"stack.xml", xml, false}}), "zip"), error) &&
                error == "The file's mimetype must be \"image/openraster\"",
            "another mimetype is refused: " + error);
    require(!sketchfile::decode("this is no zip at all, only some text", error) && error.starts_with("The file is not a zip: "),
            "bytes that are no zip are refused: " + error);
    require(!sketchfile::decode(need(sketchzip::write({{"nodetool/sketch.json", "{not json", false}}), "zip"), error) &&
                error.starts_with("The nodetool/sketch.json of the file is not valid JSON"),
            "a sketch.json that is no JSON is refused: " + error);
}

// A layer whose image is not in the zip is refused by the check of the edit.
void missingImages() {
    const std::string red = png(4, 4, {255, 0, 0, 255});
    Ordered layers = Ordered::array();
    layers.push_back(layer("base", "raster", dataUrl(red)));
    layers.push_back(layer("top", "raster", envelope(dataUrl(red), 0, 0, 4, 4)));
    Ordered history = Ordered::array();
    history.push_back(Ordered{{"layerSnapshots", Ordered{{"base", dataUrl(red)}}}});
    const sketchzip::Archive archive = unzip(encoded(fileText(4, 4, layers, history)));
    const nodetool::daemon::server::savesql::Row row{{"id", std::string("s1")}};
    const auto reasonWithout = [&](const std::string& dropped) {
        std::vector<sketchzip::Entry> entries;
        for (const auto& [name, bytes] : archive.entries) {
            if (name != dropped) entries.push_back({name, bytes, name != "stack.xml" && name != "nodetool/sketch.json"});
        }
        std::string error;
        const auto text = sketchfile::decode(need(sketchzip::write(entries), "zip"), error);
        require(text.has_value(), "the zip without " + dropped + " still decodes: " + error);
        Ordered body = Ordered::parse(*text);
        const auto edited = sketchfile::rowOfFileEdit(row, body);
        return std::holds_alternative<std::string>(edited) ? std::get<std::string>(edited) : std::string("accepted");
    };
    require(reasonWithout("mergedimage.png") == "accepted", "the merged image is not needed to read a sketch");
    require(reasonWithout("data/base.png") == "The image of layer \"base\" is missing: data/base.png", reasonWithout("data/base.png"));
    require(reasonWithout("data/top.png") == "The image of layer \"top\" is missing: data/top.png", reasonWithout("data/top.png"));
    require(reasonWithout("nodetool/history/0/base.png") == "The history image of layer \"base\" is missing: nodetool/history/0/base.png",
            reasonWithout("nodetool/history/0/base.png"));

    // The other checks of parseSketchFile.
    const auto reasonOf = [&](const char* json) {
        const auto edited = sketchfile::rowOfFileEdit(row, Ordered::parse(json));
        return std::holds_alternative<std::string>(edited) ? std::get<std::string>(edited) : std::string("accepted");
    };
    require(reasonOf(R"({"width":4,"height":4,"background_color":"#fff"})") == "\"document\" must be an object", "a file needs a document");
    require(reasonOf(R"({"document":{"sketch":{}}})") == "\"document\" must contain \"sketch\" and \"layerBindings\"", "a document needs its two parts");
    require(reasonOf(R"({"width":4.5,"height":4,"background_color":"#fff","document":{"sketch":{},"layerBindings":[]}})") ==
                "\"width\" must be a positive integer",
            "the width is a positive integer");
    require(reasonOf(R"({"width":4,"height":0,"background_color":"#fff","document":{"sketch":{},"layerBindings":[]}})") ==
                "\"height\" must be a positive integer",
            "the height is a positive integer");
    require(reasonOf(R"({"width":4,"height":4,"document":{"sketch":{},"layerBindings":[]}})") == "\"background_color\" must be a string",
            "the background is a string");
    require(reasonOf(R"({"width":4,"height":4,"background_color":"#fff","workflow_id":7,"document":{"sketch":{},"layerBindings":[]}})") ==
                "\"workflow_id\" must be a string or null",
            "the workflow is a string or null");
    require(reasonOf(R"({"width":4,"height":4,"background_color":"#fff","workflow_id":"w1","document":{"sketch":{},"layerBindings":[]}})") == "accepted",
            "a valid file is accepted");
}

// The zip container: stored and deflated entries, and the bounds of the reader.
void zipContainer() {
    const std::string big(100000, 'a');
    const std::string zip = need(sketchzip::write({{"stored.txt", "plain", true}, {"deflated.txt", big, false}, {"empty", "", false}}), "zip");
    require(zip.size() < 2000, "a deflated entry is smaller than its content");
    std::string error;
    const auto archive = sketchzip::read(zip, {}, error);
    require(archive && archive->entries.size() == 3 && entry(*archive, "stored.txt") == "plain" && entry(*archive, "deflated.txt") == big &&
                entry(*archive, "empty").empty(),
            "the entries are read back: " + error);
    require(!sketchzip::read(zip, {1000, 10}, error) && error == "Bundle rejected: decompressed size exceeds 1000 bytes",
            "a zip over the size limit is refused before it is inflated: " + error);
    require(!sketchzip::read(zip, {1000000, 2}, error) && error == "Bundle rejected: too many entries (limit 2)", "a zip with too many entries is refused: " + error);
    // A damaged zip is refused and reads no byte outside it.
    for (std::size_t cut = 0; cut < zip.size(); cut += 7) (void)sketchzip::read(std::string_view(zip).substr(0, cut), {}, error);
    std::string damaged = zip;
    for (std::size_t at = 0; at < damaged.size(); at += 11) {
        damaged[at] = static_cast<char>(static_cast<unsigned char>(damaged[at]) ^ 0x5AU);
        (void)sketchzip::read(damaged, {}, error);
        damaged[at] = zip[at];
    }
    // The size the directory declares is the size the entry must inflate to.
    std::string lying = zip;
    const std::size_t directory = lying.rfind(std::string("PK\x01\x02", 4), lying.rfind("deflated.txt"));
    lying[directory + 24] = static_cast<char>(lying[directory + 24] + 1);
    require(!sketchzip::read(lying, {}, error), "an entry that inflates to another size is refused");
}

// Base64 as atob and as Buffer.from read it.
void base64() {
    using sketchrender::fromBase64;
    using sketchrender::toBase64;
    for (const std::string& text : std::vector<std::string>{"", "a", "ab", "abc", "abcd", std::string("\x00\xff\x10", 3)}) {
        require(fromBase64(toBase64(text), true) == std::optional<std::string>(text), "base64 round trips");
    }
    require(toBase64("ab") == "YWI=" && fromBase64("YW I=\n", true) == std::optional<std::string>("ab"), "atob skips white space");
    require(!fromBase64("YWI*", true) && !fromBase64("YWIab", true) && !fromBase64("YW-_", true), "atob refuses what is not base64");
    require(fromBase64("YW*I=YWI", false) == std::optional<std::string>("ab"), "Buffer.from skips other characters and stops at the padding");
    require(fromBase64("-_-_", false) == fromBase64("+/+/", false), "Buffer.from reads the URL-safe alphabet");
}

// ── The file in the store, and the interop with the server ──────────────────

namespace server = nodetool::daemon::server;

// A sketch with every kind of layer: rasters at whole pixels with blend modes
// and opacity, a group, a mask, a vector layer, a scaled raster and a history.
std::string richDocumentText(const std::string& id, bool withTransforms) {
    sketchrender::Image gradient{16, 16, {}};
    for (int y = 0; y < 16; ++y) {
        for (int x = 0; x < 16; ++x) {
            for (const int channel : {x * 16, y * 16, 255 - x * 8, 255}) gradient.rgba.push_back(static_cast<std::uint8_t>(channel));
        }
    }
    std::string error;
    const std::string base = need(sketchrender::encodePng(gradient, error), "png");
    Ordered layers = Ordered::array();
    Ordered bottom = layer("base", "raster", dataUrl(base));
    bottom["contentBounds"] = Ordered{{"x", 0}, {"y", 0}, {"width", 16}, {"height", 16}};
    layers.push_back(bottom);
    Ordered folder = layer("folder", "group", nullptr);
    folder["opacity"] = 0.75;
    layers.push_back(folder);
    Ordered glaze = layer("glaze", "raster", envelope(dataUrl(png(8, 6, {200, 40, 90, 180})), 2, 3, 8, 6));
    glaze["parentId"] = "folder";
    glaze["blendMode"] = "multiply";
    layers.push_back(glaze);
    Ordered light = layer("light", "raster", envelope(dataUrl(png(6, 6, {250, 240, 60, 255})), 9, 9, 6, 6));
    light["blendMode"] = "soft-light";
    light["opacity"] = 0.6;
    layers.push_back(light);
    layers.push_back(layer("mask", "mask", envelope(dataUrl(png(4, 4, {255, 255, 255, 255})), 0, 0, 4, 4)));
    if (withTransforms) {
        const std::string svg = R"(<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="5" fill="#00a0ff"/></svg>)";
        Ordered shape = layer("shape", "vector", "data:image/svg+xml;base64," + sketchrender::toBase64(svg));
        shape["contentBounds"] = Ordered{{"x", 0}, {"y", 0}, {"width", 16}, {"height", 16}};
        shape["opacity"] = 0.5;
        layers.push_back(shape);
        Ordered scaled = layer("scaled", "raster", envelope(dataUrl(png(4, 4, {20, 220, 120, 255})), 1, 10, 4, 4));
        scaled["transform"] = Ordered{{"kind", "affine"}, {"x", 0}, {"y", 0}, {"scaleX", 1.5}, {"scaleY", 1.5}, {"rotation", 0.3}};
        layers.push_back(scaled);
    }
    Ordered history = Ordered::array();
    // An entry as the schema of a save wants it.
    Ordered step = Ordered::object();
    step["layerSnapshots"] = Ordered{{"glaze", envelope(dataUrl(png(2, 2, {1, 2, 3, 255})), 0, 0, 2, 2)}};
    step["layerStructure"] = Ordered::array();
    step["documentCanvas"] = Ordered{{"width", 16}, {"height", 16}};
    step["activeLayerId"] = "glaze";
    step["maskLayerId"] = nullptr;
    step["restoreMode"] = "full";
    step["action"] = "stroke";
    step["timestamp"] = 1700000000000;
    history.push_back(step);
    Ordered file = Ordered::parse(fileText(16, 16, layers, history));
    file["id"] = id;
    return savejson::stringify(file, 2) + "\n";
}

// The largest difference of a channel between two images of one size, and how many pixels differ.
struct Difference {
    int largest = 0;
    int pixels = 0;
    int total = 0;
};
Difference differenceOf(const sketchrender::Image& a, const sketchrender::Image& b, const std::string& what) {
    require(a.width == b.width && a.height == b.height, what + ": the sizes are equal: " + std::to_string(a.width) + "x" + std::to_string(a.height) + " and " +
                                                            std::to_string(b.width) + "x" + std::to_string(b.height));
    Difference out;
    out.total = a.width * a.height;
    for (std::size_t i = 0; i + 3 < a.rgba.size(); i += 4) {
        // The colour counts as much as the pixel shows it: each channel times the alpha.
        const auto shown = [&](const sketchrender::Image& image, std::size_t c) {
            return c == 3 ? static_cast<int>(image.rgba[i + 3]) : static_cast<int>(image.rgba[i + c]) * image.rgba[i + 3] / 255;
        };
        int most = 0;
        for (std::size_t c = 0; c < 4; ++c) most = std::max(most, std::abs(shown(a, c) - shown(b, c)));
        out.largest = std::max(out.largest, most);
        if (most > 0) ++out.pixels;
    }
    return out;
}

Json runSketchScript(const std::string& mode, const fs::path& from, const fs::path& to) {
    const fs::path out = to.parent_path() / (to.filename().string() + ".result.json");
    const int rc = runProcess({NODETOOL_DAEMON_NODE, NODETOOL_SKETCH_INTEROP_SCRIPT, "--sketch", mode, from.string(), to.string()}, out);
    require(rc == 0, "the interop script failed with " + std::to_string(rc));
    return Json::parse(readFile(out));
}

void writeBytes(const fs::path& path, const std::string& bytes) {
    std::ofstream out(path, std::ios::binary | std::ios::trunc);
    out.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
    require(out.good(), "the file " + path.string() + " is written");
}

// sketch-file.ts reads a file the daemon wrote, and the daemon reads one that sketch-file.ts wrote.
void interop() {
    const fs::path dir = freshDir("sketch-file-interop");
    for (const bool withTransforms : {false, true}) {
        const std::string tag = withTransforms ? "transforms" : "placed";
        const std::string text = richDocumentText("a1b2c3d4e5f60718293a4b5c6d7e8f90", withTransforms);
        const std::string native = encoded(text);

        // The daemon writes, the server reads.
        writeBytes(dir / (tag + ".native.ora"), native);
        const Json read = runSketchScript("decode", dir / (tag + ".native.ora"), dir / (tag + ".native.json"));
        require(read.at("ok") == true, tag + ": sketch-file.ts reads the file of the daemon: " + read.dump());
        require(readFile(dir / (tag + ".native.json")) == text, tag + ": sketch-file.ts reads the document text the daemon wrote");
        require(read.at("thumbnail").get<int>() > 0, tag + ": sketch-file.ts finds the thumbnail");

        // The server writes, the daemon reads.
        writeBytes(dir / (tag + ".json"), text);
        const Json wrote = runSketchScript("encode", dir / (tag + ".json"), dir / (tag + ".node.ora"));
        require(wrote.at("ok") == true, tag + ": sketch-file.ts writes the file: " + wrote.dump());
        const std::string node = readFile(dir / (tag + ".node.ora"));
        std::string error;
        require(sketchfile::decode(node, error) == std::optional<std::string>(text), tag + ": the daemon reads the document text sketch-file.ts wrote: " + error);

        // Both files hold the same entries. The text entries and the rasters are equal bytes.
        const sketchzip::Archive ours = unzip(native);
        const sketchzip::Archive theirs = unzip(node);
        std::vector<std::string> ourNames;
        std::vector<std::string> theirNames;
        for (const auto& [name, bytes] : ours.entries) ourNames.push_back(name);
        for (const auto& [name, bytes] : theirs.entries) theirNames.push_back(name);
        require(ourNames == theirNames, tag + ": both files have the same entries in the same order: " + Json(ourNames).dump() + " and " + Json(theirNames).dump());
        for (const auto& [name, bytes] : ours.entries) {
            const bool rendered = name == "mergedimage.png" || name == "Thumbnails/thumbnail.png" || name.ends_with(".composite.png");
            if (!rendered) {
                require(bytes == entry(theirs, name), tag + ": the entry " + name + " is the same in both files");
                continue;
            }
            // The rendered images: the pixels of the two renderers.
            const Difference d = differenceOf(pixels(bytes), pixels(entry(theirs, name)), tag + " " + name);
            std::cout << "interop " << tag << " " << name << ": largest difference of a shown channel " << d.largest << ", " << d.pixels << " of " << d.total
                      << " pixels differ\n";
            // Rasters at whole pixels composite to the same pixels, within 1 of 255.
            if (!withTransforms && name == "mergedimage.png") require(d.largest <= 1, tag + ": the merged image differs by at most 1 of 255");
        }
    }
    std::error_code ec;
    fs::remove_all(dir, ec);
}

struct Store {
    fs::path dir;
    fs::path work;
    fs::path database;
    Json seeded;
    server::store::Db db;

    std::string id(const std::string& name) const { return seeded.at("cases").at(name).at("id").get<std::string>(); }
    fs::path folder(const std::string& key) const { return seeded.at("projects").at(key).at("folder").get<std::string>(); }
    std::string project(const std::string& key) const { return seeded.at("projects").at(key).at("id").get<std::string>(); }
    server::savesql::Row row(const std::string& sketch) const {
        server::savesql::Statement query(db.get(), "SELECT * FROM image_documents WHERE id = ?");
        require(query.text(sketch).row(), "the sketch row " + sketch + " is stored");
        return query.all();
    }
    std::string column(const std::string& sketch, const std::string& name) const { return server::savesql::textOf(row(sketch), name); }
    // One save of the sketch through the C++ save path.
    server::SaveOutcome save(const std::string& sketch, const Json& body) const {
        server::saves::Context context;
        context.database = database;
        context.roots = {work};
        server::SaveRequest request;
        request.userId = "1";
        request.kind = "sketch";
        request.id = sketch;
        request.baseUpdatedAt = column(sketch, "updated_at");
        request.mutationId = hex32();
        request.editingInstance = std::string(32, 'a');
        request.payload = body.dump();
        const server::SaveOutcome outcome = server::saves::run(db.get(), context, request);
        require(!outcome.error.has_value(), "the save of the sketch is accepted: " + (outcome.error ? outcome.error->message : std::string()));
        return outcome;
    }
};

Store seed(const std::string& tag) {
    Store s;
    s.dir = freshDir(tag);
    s.work = freshDir(tag + "-work");
    s.database = s.dir / "nodetool.sqlite3";
    const fs::path out = s.dir / "seed.json";
    require(runProcess({NODETOOL_DAEMON_NODE, NODETOOL_NATIVE_STORE_SCRIPT, "--seed", s.database.string(), s.work.string()}, out) == 0, "the seed script ran");
    s.seeded = Json::parse(readFile(out));
    std::string error;
    s.db = server::store::openDb(s.database, false, &error);
    require(s.db != nullptr, "open: " + error);
    return s;
}

std::string failuresOf(const server::SaveOutcome& outcome) {
    std::string out;
    for (const auto& report : outcome.afterCommit) out += report.step + ": " + report.message + "; ";
    return out;
}

// The sketch file in the C++ store: save, rename, an edit of the file, create and remove.
void projectFile() {
    Store s = seed("sketch-file-store");
    const std::string sketch = s.id("sketch-save");
    const Ordered file = Ordered::parse(richDocumentText(sketch, true));
    const Json document = Json::parse(savejson::stringify(file["document"]));
    const auto versions = [&](const std::string& name) {
        server::savesql::Statement query(s.db.get(), "SELECT COUNT(*) AS n FROM image_document_versions WHERE image_document_id = ? AND name = ?");
        require(query.text(sketch).text(name).row(), "the versions are counted");
        return server::savesql::integerOf(query.all(), "n");
    };
    const auto documentTextOf = [&](const fs::path& path) {
        return server::savefiles::documentText(*server::savekinds::findKind("sketch"), readFile(path));
    };

    // A save writes the zip, and the row records its path and the hash of its bytes.
    server::SaveOutcome last = s.save(sketch, {{"name", "Harbour"}, {"width", 16}, {"height", 16}, {"backgroundColor", "#ffffff"}, {"document", document}});
    const fs::path first = s.folder("a") / "Sketches" / "Harbour.sketch.ora";
    require(last.afterCommit.empty() && s.column(sketch, "file_path") == "Sketches/Harbour.sketch.ora" && fs::is_regular_file(first),
            "the save writes the sketch file: " + failuresOf(last) + s.column(sketch, "file_path"));
    require(wire::sha256Hex(readFile(first)) == s.column(sketch, "file_hash") && s.column(sketch, "file_error").empty(), "the row records the hash of the zip");
    // The file holds the text of the row, and that is the document that was saved.
    const auto rowText = [&] { return need(server::savekinds::fileText(*server::savekinds::findKind("sketch"), s.row(sketch)), "the text of the row"); };
    require(documentTextOf(first) == rowText(), "the file holds the document text of the row");
    require(Json::parse(documentTextOf(first)).at("document") == document && Json::parse(documentTextOf(first)).at("id") == sketch,
            "the file holds the document that was saved, with its images inline");
    const sketchzip::Archive archive = unzip(readFile(first));
    require(archive.entries.front().first == "mimetype" && archive.find("data/base.png") != nullptr && archive.find("data/shape.composite.png") != nullptr &&
                archive.find("mergedimage.png") != nullptr && archive.find("Thumbnails/thumbnail.png") != nullptr,
            "the file is a sketch zip");

    // A save with the same content leaves the file as it is.
    const std::string hash = s.column(sketch, "file_hash");
    const auto written = fs::last_write_time(first);
    last = s.save(sketch, {{"document", document}});
    require(last.afterCommit.empty() && s.column(sketch, "file_hash") == hash && fs::last_write_time(first) == written, "a save of the same content writes no file");

    // A rename moves the file.
    last = s.save(sketch, {{"name", "Harbour at night"}});
    const fs::path renamed = s.folder("a") / "Sketches" / "Harbour at night.sketch.ora";
    require(last.afterCommit.empty() && s.column(sketch, "file_path") == "Sketches/Harbour at night.sketch.ora" && fs::is_regular_file(renamed) && !fs::exists(first),
            "a rename moves the sketch file: " + failuresOf(last));
    require(wire::sha256Hex(readFile(renamed)) == s.column(sketch, "file_hash"), "the row records the hash of the moved file");

    // A valid edit of the file, written by sketch-file.ts, is kept as a version before a save replaces the file.
    Ordered edit = file;
    edit["background_color"] = "#123456";
    edit["document"]["sketch"]["layers"][3]["opacity"] = 0.25;
    writeBytes(s.dir / "edit.json", savejson::stringify(edit, 2) + "\n");
    const Json wrote = runSketchScript("encode", s.dir / "edit.json", renamed);
    require(wrote.at("ok") == true, "sketch-file.ts writes the edited file: " + wrote.dump());
    require(versions("File edit replaced by a save") == 0, "no edit is kept before the save");
    last = s.save(sketch, {{"name", "Harbour at night"}, {"document", document}});
    require(last.afterCommit.empty() && s.column(sketch, "file_error").empty(), "the save over a valid edit has no failure: " + failuresOf(last));
    {
        server::savesql::Statement kept(s.db.get(), "SELECT background_color, document, save_type FROM image_document_versions WHERE image_document_id = ? AND name = ?");
        require(kept.text(sketch).text("File edit replaced by a save").row(), "the edit of the file is a version");
        const auto version = kept.all();
        require(server::savesql::textOf(version, "background_color") == "#123456" && server::savesql::textOf(version, "save_type") == "manual" &&
                    Json::parse(server::savesql::textOf(version, "document")) == Json::parse(savejson::stringify(edit["document"])),
                "the version holds the content of the edited file, with its images inline");
    }
    require(documentTextOf(renamed) == rowText() && Json::parse(documentTextOf(renamed)).at("document") == document &&
                wire::sha256Hex(readFile(renamed)) == s.column(sketch, "file_hash"),
            "the file is then replaced by the document of the row");

    // A file that is no sketch stays, and the row names the reason.
    writeBytes(renamed, "this is no zip at all, only some text");
    last = s.save(sketch, {{"backgroundColor", "#000000"}});
    require(readFile(renamed) == "this is no zip at all, only some text" && s.column(sketch, "file_error").starts_with("The file is not a zip"),
            "a file that is no sketch stays: " + s.column(sketch, "file_error"));
    // A sketch zip whose layer image is missing stays too.
    std::vector<sketchzip::Entry> broken;
    for (const auto& [name, bytes] : archive.entries) {
        if (name != "data/base.png") broken.push_back({name, bytes, true});
    }
    writeBytes(renamed, need(sketchzip::write(broken), "zip"));
    last = s.save(sketch, {{"backgroundColor", "#111111"}});
    require(s.column(sketch, "file_error") == "The image of layer \"base\" is missing: data/base.png", "a sketch with a missing image stays: " + s.column(sketch, "file_error"));
    // The owner removes the broken file, and the next save writes the file again.
    fs::remove(renamed);
    last = s.save(sketch, {{"backgroundColor", "#222222"}});
    require(last.afterCommit.empty() && s.column(sketch, "file_error").empty() && fs::is_regular_file(renamed), "the next save writes the file again: " + failuresOf(last));
    require(Ordered::parse(documentTextOf(renamed))["background_color"] == "#222222", "the file has the new background");

    // An OpenRaster file another app saved over the sketch is an edit like any other: it is kept as a version.
    const std::string paper = png(16, 16, {250, 250, 240, 255});
    writeBytes(renamed, need(sketchzip::write({{"mimetype", "image/openraster", true},
                                               {"stack.xml", "<image w=\"16\" h=\"16\"><stack><layer name=\"Paper\" src=\"data/p.png\"/></stack></image>", false},
                                               {"data/p.png", paper, true}}),
                             "zip"));
    const auto before = versions("File edit replaced by a save");
    last = s.save(sketch, {{"backgroundColor", "#333333"}});
    require(last.afterCommit.empty() && versions("File edit replaced by a save") == before + 1 && s.column(sketch, "file_error").empty(),
            "the file of another app is kept as a version: " + failuresOf(last) + s.column(sketch, "file_error"));

    // documents.create writes the file of a new sketch, and documents.remove deletes it.
    const std::string made = hex32();
    const auto created = server::lifecycle::run(s.db.get(), s.database, {true, "1", "image_document", Json{{"id", made}, {"name", "New sketch"}, {"projectId", s.project("a")}}.dump()});
    require(!created.error.has_value() && created.fileFailure.empty(), "the create is accepted: " + (created.error ? created.error->message : created.fileFailure));
    const fs::path fresh = s.folder("a") / "Sketches" / "New sketch.sketch.ora";
    require(s.column(made, "file_path") == "Sketches/New sketch.sketch.ora" && fs::is_regular_file(fresh) && wire::sha256Hex(readFile(fresh)) == s.column(made, "file_hash"),
            "the create writes the sketch file");
    require(Ordered::parse(documentTextOf(fresh))["id"] == made, "the new file names the new sketch");
    const sketchrender::Image empty = pixels(entry(unzip(readFile(fresh)), "mergedimage.png"));
    // The new document names no canvas size, so the renderer takes its default of 512, as the server does.
    require(empty.width == 512 && empty.height == 512 && at(empty, 0, 0)[3] == 0, "an empty sketch has an empty merged image");
    // The file of another sketch at the path is not this sketch's to delete.
    const auto removed = server::lifecycle::run(s.db.get(), s.database, {false, "1", "image_document", Json{{"id", made}}.dump()});
    require(!removed.error.has_value() && removed.fileFailure.empty() && !fs::exists(fresh), "the remove deletes the sketch file: " + removed.fileFailure);
    require(fs::is_regular_file(renamed), "the file of the other sketch stays");

    s.db.reset();
    std::error_code ec;
    fs::remove_all(s.dir, ec);
    fs::remove_all(s.work, ec);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {
        {"round-trip", roundTrip},
        {"stack-order", stackOrder},
        {"blend-modes", blendModes},
        {"opacity-and-groups", opacityAndGroups},
        {"mask-layers", maskLayers},
        {"envelope-bounds", envelopeBounds},
        {"composites", composites},
        {"thumbnail", thumbnail},
        {"foreign-zip", foreignZip},
        {"missing-images", missingImages},
        {"zip-container", zipContainer},
        {"base64", base64},
        {"interop", interop},
        {"project-file", projectFile},
    });
} catch (...) {
    return EXIT_FAILURE;
}
