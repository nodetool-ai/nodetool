#include "sketch_file.h"

#include "sketch_render.h"
#include "sketch_zip.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdlib>
#include <map>
#include <set>
#include <utility>
#include <vector>

namespace nodetool::daemon::server::sketchfile {
namespace {

using savesql::Row;

constexpr std::string_view kEnvelopePrefix = "ntlayer:";
// The deepest group nesting stack.xml is written for.
constexpr int kMaxStackDepth = 256;

// ── Values of JavaScript ────────────────────────────────────────────────────

Ordered* memberOf(Ordered& value, const char* key) {
    if (!value.is_object()) return nullptr;
    const auto it = value.find(key);
    return it == value.end() ? nullptr : &*it;
}
const Ordered* memberOf(const Ordered& value, const char* key) {
    if (!value.is_object()) return nullptr;
    const auto it = value.find(key);
    return it == value.end() ? nullptr : &*it;
}

// numberOf of sketch-file.ts: a finite number, else the fallback.
double numberOf(const Ordered* value, double fallback) {
    if (value == nullptr || !value->is_number()) return fallback;
    const double number = value->get<double>();
    return std::isfinite(number) ? number : fallback;
}

// A number in a template string. Zero has no sign there.
std::string numberText(double value) {
    return savejson::jsNumber(value == 0 ? 0.0 : value);
}

// String(value) of JavaScript, for the values JSON holds.
// NOLINTNEXTLINE(misc-no-recursion): the depth is the depth of the document, which the parser bounds
std::string jsString(const Ordered& value) {
    if (value.is_string()) return value.get<std::string>();
    if (value.is_boolean()) return value.get<bool>() ? "true" : "false";
    if (value.is_number()) return numberText(value.get<double>());
    if (value.is_null()) return "null";
    if (value.is_object()) return "[object Object]";
    std::string out;
    bool first = true;
    for (const Ordered& item : value) {
        if (!first) out.push_back(',');
        first = false;
        if (!item.is_null()) out += jsString(item);
    }
    return out;
}

bool wordChar(char c) {
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_';
}

// The keys of an object in the order of Object.keys: array index keys first,
// in numeric order, then the others as stored.
std::vector<std::string> keysOf(const Ordered& object) {
    std::vector<std::pair<std::uint64_t, std::string>> indexes;
    std::vector<std::string> names;
    for (const auto& [key, value] : object.items()) {
        const bool digits = !key.empty() && key.size() <= 10 && (key.size() == 1 || key.front() != '0') &&
                            std::all_of(key.begin(), key.end(), [](char c) { return c >= '0' && c <= '9'; });
        const std::uint64_t index = digits ? std::strtoull(key.c_str(), nullptr, 10) : 0;
        if (digits && index < 4294967295ULL) indexes.emplace_back(index, key);
        else names.push_back(key);
    }
    std::sort(indexes.begin(), indexes.end());
    std::vector<std::string> out;
    out.reserve(indexes.size() + names.size());
    for (auto& [index, key] : indexes) out.push_back(std::move(key));
    for (std::string& key : names) out.push_back(std::move(key));
    return out;
}

std::string lower(std::string text) {
    std::transform(text.begin(), text.end(), text.begin(), [](unsigned char c) { return static_cast<char>(c >= 'A' && c <= 'Z' ? c + 32 : c); });
    return text;
}

// ── The parts of the document ───────────────────────────────────────────────

template <typename Json>
Json* sketchOf(Json& file) {
    Json* document = memberOf(file, "document");
    if (document == nullptr || !document->is_object()) return nullptr;
    Json* sketch = memberOf(*document, "sketch");
    return sketch != nullptr && sketch->is_object() ? sketch : nullptr;
}

// The objects of the list `key` of the sketch.
template <typename Json>
std::vector<Json*> recordsOf(Json& file, const char* key) {
    std::vector<Json*> out;
    Json* sketch = sketchOf(file);
    Json* list = sketch != nullptr ? memberOf(*sketch, key) : nullptr;
    if (list == nullptr || !list->is_array()) return out;
    for (Json& item : *list) {
        if (item.is_object()) out.push_back(&item);
    }
    return out;
}

// stemsOf: the file name stem of each id, the id when it is safe, unique in the zip.
std::vector<std::string> stemsOf(const std::vector<const Ordered*>& ids) {
    std::set<std::string> used;
    std::vector<std::string> out;
    for (std::size_t index = 0; index < ids.size(); ++index) {
        const Ordered* id = ids[index];
        std::string stem;
        if (id != nullptr && id->is_string()) {
            const auto& text = id->get_ref<const std::string&>();
            const bool safe = !text.empty() && text.size() <= 100 && std::all_of(text.begin(), text.end(), [](char c) { return wordChar(c) || c == '-'; });
            if (safe) stem = text;
        }
        if (stem.empty()) stem = "layer-" + std::to_string(index + 1);
        while (used.contains(lower(stem))) stem += "-" + std::to_string(index + 1);
        used.insert(lower(stem));
        out.push_back(std::move(stem));
    }
    return out;
}

// ── Writing ─────────────────────────────────────────────────────────────────

struct Raster {
    std::string bytes;
    std::string ext;
};

// rasterOf: the bytes of a raster data URL.
std::optional<Raster> rasterOf(const Ordered* source) {
    if (source == nullptr || !source->is_string()) return std::nullopt;
    const auto& text = source->get_ref<const std::string&>();
    static constexpr std::array<std::pair<std::string_view, std::string_view>, 3> kTypes{
        {{"data:image/png;base64,", "png"}, {"data:image/jpeg;base64,", "jpg"}, {"data:image/webp;base64,", "webp"}}};
    for (const auto& [prefix, ext] : kTypes) {
        if (!text.starts_with(prefix)) continue;
        return Raster{sketchrender::fromBase64(std::string_view(text).substr(prefix.size()), false).value_or(std::string()), std::string(ext)};
    }
    return std::nullopt;
}

// envelopeOf: the envelope inside an `ntlayer:` layer data string.
std::optional<Ordered> envelopeOf(const Ordered* data) {
    if (data == nullptr || !data->is_string()) return std::nullopt;
    const auto& text = data->get_ref<const std::string&>();
    if (!text.starts_with(kEnvelopePrefix)) return std::nullopt;
    const auto json = sketchrender::fromBase64(std::string_view(text).substr(kEnvelopePrefix.size()), false);
    if (!json) return std::nullopt;
    Ordered value = Ordered::parse(*json, nullptr, false);
    if (!value.is_object()) return std::nullopt;
    return value;
}

// The images of the zip, in the order they were first named.
class Images {
public:
    void set(const std::string& path, std::string bytes) {
        const auto it = m_index.find(path);
        if (it != m_index.end()) {
            m_list[it->second].second = std::move(bytes);
            return;
        }
        m_index.emplace(path, m_list.size());
        m_list.emplace_back(path, std::move(bytes));
    }
    std::vector<std::pair<std::string, std::string>>& list() noexcept { return m_list; }

private:
    std::vector<std::pair<std::string, std::string>> m_list;
    std::map<std::string, std::size_t> m_index;
};

// externalize: takes the raster out of a layer `data` value. Returns the path
// of the raster, or nullopt when the value holds none and stays as it is.
std::optional<std::string> externalize(Ordered& data, const std::string& base, Images& images) {
    if (auto bare = rasterOf(&data)) {
        std::string path = base + "." + bare->ext;
        images.set(path, std::move(bare->bytes));
        data = path;
        return path;
    }
    auto envelope = envelopeOf(&data);
    auto inner = envelope ? rasterOf(memberOf(*envelope, "image")) : std::nullopt;
    if (!envelope || !inner) return std::nullopt;
    std::string path = base + "." + inner->ext;
    images.set(path, std::move(inner->bytes));
    (*envelope)["image"] = path;
    Ordered wrapped = Ordered::object();
    wrapped["ntlayer"] = std::move(*envelope);
    data = std::move(wrapped);
    return path;
}

std::string escapeXml(std::string_view text) {
    std::string out;
    for (const char c : text) {
        switch (c) {
        case '&': out += "&amp;"; break;
        case '<': out += "&lt;"; break;
        case '>': out += "&gt;"; break;
        case '"': out += "&quot;"; break;
        default: out.push_back(c);
        }
    }
    return out;
}

constexpr std::array<std::pair<std::string_view, std::string_view>, 13> kCompositeOps{{{"normal", "svg:src-over"},
                                                                                      {"multiply", "svg:multiply"},
                                                                                      {"screen", "svg:screen"},
                                                                                      {"overlay", "svg:overlay"},
                                                                                      {"darken", "svg:darken"},
                                                                                      {"lighten", "svg:lighten"},
                                                                                      {"color-dodge", "svg:color-dodge"},
                                                                                      {"color-burn", "svg:color-burn"},
                                                                                      {"hard-light", "svg:hard-light"},
                                                                                      {"soft-light", "svg:soft-light"},
                                                                                      {"difference", "svg:difference"},
                                                                                      {"exclusion", "svg:exclusion"},
                                                                                      {"add", "svg:plus"}}};

// isPlaced: whether a layer's raster sits on the canvas unscaled and unrotated.
bool isPlaced(const Ordered* transform) {
    if (transform == nullptr || !transform->is_object()) return true;
    const Ordered* kind = memberOf(*transform, "kind");
    if (kind != nullptr && kind->is_string() && kind->get_ref<const std::string&>() == "quad") return false;
    return numberOf(memberOf(*transform, "scaleX"), 1) == 1 && numberOf(memberOf(*transform, "scaleY"), 1) == 1 &&
           numberOf(memberOf(*transform, "rotation"), 0) == 0;
}

// What stack.xml names for one layer.
struct StackLayer {
    const Ordered* layer = nullptr;
    // The PNG and where its top left corner goes. Empty path: a group or an empty layer.
    std::string path;
    double x = 0;
    double y = 0;
};

std::string attributesOf(const Ordered& layer) {
    const Ordered* name = memberOf(layer, "name");
    if (name == nullptr || name->is_null()) name = memberOf(layer, "id");
    const Ordered* blend = memberOf(layer, "blendMode");
    const std::string mode = blend != nullptr && blend->is_string() ? blend->get<std::string>() : "normal";
    std::string_view op = "svg:src-over";
    for (const auto& [known, value] : kCompositeOps) {
        if (known == mode) op = value;
    }
    const Ordered* visible = memberOf(layer, "visible");
    const bool hidden = visible != nullptr && visible->is_boolean() && !visible->get<bool>();
    return "name=\"" + escapeXml(name != nullptr && !name->is_null() ? jsString(*name) : std::string()) + "\" opacity=\"" +
           numberText(numberOf(memberOf(layer, "opacity"), 1)) + "\" visibility=\"" + (hidden ? "hidden" : "visible") + "\" composite-op=\"" +
           std::string(op) + "\"";
}

using Children = std::map<std::string, std::vector<const StackLayer*>>;

// The lines of one stack, the top of it first. False: the groups nest too deep.
// NOLINTNEXTLINE(misc-no-recursion): the depth is checked against kMaxStackDepth
bool stackLines(const Children& children, const std::vector<const StackLayer*>& level, int depth, std::string& out) {
    if (depth > kMaxStackDepth) return false;
    const std::string indent(static_cast<std::size_t>(depth) * 2, ' ');
    for (auto it = level.rbegin(); it != level.rend(); ++it) {
        const Ordered& layer = *(*it)->layer;
        const Ordered* type = memberOf(layer, "type");
        if (type != nullptr && type->is_string() && type->get_ref<const std::string&>() == "group") {
            out += indent + "<stack " + attributesOf(layer) + ">\n";
            const Ordered* id = memberOf(layer, "id");
            const auto below = children.find(id != nullptr ? jsString(*id) : std::string("undefined"));
            if (below != children.end() && !stackLines(children, below->second, depth + 1, out)) return false;
            out += indent + "</stack>\n";
        } else if (!(*it)->path.empty()) {
            out += indent + "<layer " + attributesOf(layer) + " src=\"" + escapeXml((*it)->path) + "\" x=\"" + numberText((*it)->x) + "\" y=\"" +
                   numberText((*it)->y) + "\"/>\n";
        }
    }
    return true;
}

std::optional<std::string> stackXml(double width, double height, const std::vector<StackLayer>& stack) {
    // A layer is below the group its `parentId` names, when that is the id of a layer.
    std::set<std::string> ids;
    for (const StackLayer& entry : stack) {
        const Ordered* id = memberOf(*entry.layer, "id");
        if (id != nullptr && id->is_string()) ids.insert(id->get<std::string>());
    }
    Children children;
    std::vector<const StackLayer*> top;
    for (const StackLayer& entry : stack) {
        const Ordered* parent = memberOf(*entry.layer, "parentId");
        if (parent != nullptr && parent->is_string() && ids.contains(parent->get_ref<const std::string&>())) {
            children[parent->get<std::string>()].push_back(&entry);
        } else {
            top.push_back(&entry);
        }
    }
    std::string out = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<image version=\"0.0.5\" w=\"" + numberText(width) + "\" h=\"" + numberText(height) +
                      "\">\n  <stack>\n";
    if (!stackLines(children, top, 2, out)) return std::nullopt;
    out += "  </stack>\n</image>\n";
    return out;
}

std::optional<std::string> renderPng(const Ordered& document, const sketchrender::Options& options, std::string& error) {
    const auto image = sketchrender::render(document, options, error);
    return image ? sketchrender::encodePng(*image, error) : std::nullopt;
}

// A size of the thumbnail as an option of the renderer, which refuses a value over its limit.
int sizeOption(double value) {
    return static_cast<int>(std::clamp(std::max(1.0, std::floor(value + 0.5)), 1.0, static_cast<double>(sketchrender::kMaxDimension) + 1));
}

// ── Reading ─────────────────────────────────────────────────────────────────

// IMAGE_PATH: an image path in `nodetool/sketch.json`.
bool imagePath(std::string_view path) {
    std::string_view rest;
    if (path.starts_with("data/")) rest = path.substr(5);
    else if (path.starts_with("nodetool/history/")) rest = path.substr(17);
    else return false;
    const std::size_t slash = rest.find('/');
    std::string_view name = rest;
    if (slash != std::string_view::npos) {
        if (slash == 0) return false;
        name = rest.substr(slash + 1);
        if (name.find('/') != std::string_view::npos) return false;
    }
    for (const std::string_view ext : {".png", ".jpg", ".webp"}) {
        if (name.size() > ext.size() && name.ends_with(ext)) return true;
    }
    return false;
}

std::string dataUrlOf(std::string_view path, std::string_view bytes) {
    const std::string ext = lower(std::string(path.substr(path.rfind('.') + 1)));
    const std::string_view type = ext == "jpg" ? "image/jpeg" : ext == "webp" ? "image/webp" : "image/png";
    return "data:" + std::string(type) + ";base64," + sketchrender::toBase64(bytes);
}

// internalize: puts the raster back into a layer `data` value. A path whose
// image is not in the zip stays a path, which the import refuses.
void internalize(Ordered& data, const sketchzip::Archive& archive) {
    if (data.is_string()) {
        const auto& path = data.get_ref<const std::string&>();
        if (!imagePath(path)) return;
        if (const std::string* bytes = archive.find(path)) data = dataUrlOf(path, *bytes);
        return;
    }
    Ordered* envelope = memberOf(data, "ntlayer");
    if (envelope == nullptr || !envelope->is_object()) return;
    Ordered* image = memberOf(*envelope, "image");
    if (image != nullptr && image->is_string() && imagePath(image->get_ref<const std::string&>())) {
        const std::string path = image->get<std::string>();
        const std::string* bytes = archive.find(path);
        if (bytes == nullptr) return;
        *image = dataUrlOf(path, *bytes);
    }
    data = std::string(kEnvelopePrefix) + sketchrender::toBase64(savejson::stringify(*envelope));
}

void replaceAll(std::string& text, std::string_view from, std::string_view to) {
    for (std::size_t at = text.find(from); at != std::string::npos; at = text.find(from, at + to.size())) text.replace(at, from.size(), to);
}

// attributesOf of sketch-file.ts: every `name="value"` of a tag.
std::map<std::string, std::string, std::less<>> tagAttributes(std::string_view tag) {
    std::map<std::string, std::string, std::less<>> out;
    const auto nameChar = [](char c) { return wordChar(c) || c == ':' || c == '-'; };
    std::size_t at = 0;
    while (at < tag.size()) {
        if (!nameChar(tag[at])) {
            ++at;
            continue;
        }
        std::size_t end = at;
        while (end < tag.size() && nameChar(tag[end])) ++end;
        const std::size_t close = tag.substr(end).starts_with("=\"") ? tag.find('"', end + 2) : std::string_view::npos;
        if (close == std::string_view::npos) {
            at = end;
            continue;
        }
        std::string value(tag.substr(end + 2, close - end - 2));
        replaceAll(value, "&quot;", "\"");
        replaceAll(value, "&lt;", "<");
        replaceAll(value, "&gt;", ">");
        replaceAll(value, "&amp;", "&");
        out[std::string(tag.substr(at, end - at))] = std::move(value);
        at = close + 1;
    }
    return out;
}

// Every `<name ...>` tag of the text, as /<name\b[^>]*>/g finds them.
std::vector<std::string_view> tagsOf(std::string_view text, std::string_view name) {
    std::vector<std::string_view> out;
    const std::string open = "<" + std::string(name);
    for (std::size_t at = text.find(open); at != std::string_view::npos; at = text.find(open, at + 1)) {
        const std::size_t after = at + open.size();
        if (after < text.size() && wordChar(text[after])) continue;
        const std::size_t close = text.find('>', after);
        if (close == std::string_view::npos) break;
        out.push_back(text.substr(at, close - at + 1));
        at = close;
    }
    return out;
}

std::string_view trimStart(std::string_view text) {
    while (!text.empty() && (text.front() == ' ' || (text.front() >= '\t' && text.front() <= '\r'))) text.remove_prefix(1);
    return text;
}

// Number.parseInt(text, 10). NaN: no digits.
double jsParseInt(std::string_view text) {
    text = trimStart(text);
    bool negative = false;
    if (!text.empty() && (text.front() == '+' || text.front() == '-')) {
        negative = text.front() == '-';
        text.remove_prefix(1);
    }
    if (text.empty() || text.front() < '0' || text.front() > '9') return std::nan("");
    double value = 0;
    for (const char c : text) {
        if (c < '0' || c > '9') break;
        value = value * 10 + (c - '0');
    }
    return negative ? -value : value;
}

// Number.parseFloat(text). NaN: no number at the start.
double jsParseFloat(std::string_view text) {
    text = trimStart(text);
    std::size_t at = 0;
    const auto digits = [&] {
        const std::size_t from = at;
        while (at < text.size() && text[at] >= '0' && text[at] <= '9') ++at;
        return at - from;
    };
    if (at < text.size() && (text[at] == '+' || text[at] == '-')) ++at;
    if (text.substr(at).starts_with("Infinity")) return text.front() == '-' ? -HUGE_VAL : HUGE_VAL;
    std::size_t count = digits();
    if (at < text.size() && text[at] == '.') {
        ++at;
        count += digits();
    }
    if (count == 0) return std::nan("");
    if (at < text.size() && (text[at] == 'e' || text[at] == 'E')) {
        const std::size_t mark = at++;
        if (at < text.size() && (text[at] == '+' || text[at] == '-')) ++at;
        if (digits() == 0) at = mark;
    }
    const std::string number(text.substr(0, at));
    return std::strtod(number.c_str(), nullptr);
}

// importedSketchFile: the file's JSON for an OpenRaster zip another app saved.
// Each layer of stack.xml with a PNG becomes a raster layer, groups flattened.
std::optional<Ordered> importedFile(const sketchzip::Archive& archive, std::string& error) {
    const std::string* xml = archive.find("stack.xml");
    if (xml == nullptr) {
        error = "The file is no sketch: it has neither " + std::string(kDocumentEntry) + " nor stack.xml";
        return std::nullopt;
    }
    const auto imageTags = tagsOf(*xml, "image");
    const auto image = tagAttributes(imageTags.empty() ? std::string_view() : imageTags.front());
    const auto attribute = [](const auto& tag, std::string_view key) -> const std::string* {
        const auto it = tag.find(key);
        return it == tag.end() ? nullptr : &it->second;
    };
    const auto sizeOf = [&](std::string_view key) {
        const std::string* value = attribute(image, key);
        return jsParseInt(value != nullptr ? *value : std::string());
    };
    const double width = sizeOf("w");
    const double height = sizeOf("h");
    if (!(width > 0 && height > 0)) {
        error = "The stack.xml of the file has no valid image size";
        return std::nullopt;
    }
    Ordered layers = Ordered::array();
    std::size_t index = 0;
    for (const std::string_view text : tagsOf(*xml, "layer")) {
        const auto tag = tagAttributes(text);
        const std::size_t number = ++index;
        const std::string* name = attribute(tag, "name");
        const std::string* srcValue = attribute(tag, "src");
        const std::string src = srcValue != nullptr ? *srcValue : std::string();
        const std::string* bytes = archive.find(src);
        if (bytes == nullptr) {
            error = "The image of layer \"" + (name != nullptr ? *name : std::to_string(number)) + "\" is missing: " + src;
            return std::nullopt;
        }
        // pngSize: the width and height of a PNG, from its header.
        double layerWidth = width;
        double layerHeight = height;
        if (bytes->size() >= 24 && static_cast<unsigned char>((*bytes)[0]) == 0x89 && (*bytes)[1] == 0x50) {
            const auto big = [&](std::size_t at) {
                std::uint32_t value = 0;
                for (std::size_t i = 0; i < 4; ++i) value = (value << 8U) | static_cast<unsigned char>((*bytes)[at + i]);
                return static_cast<double>(value);
            };
            layerWidth = big(16);
            layerHeight = big(20);
        }
        const auto floatOf = [&](std::string_view key, const char* fallback) {
            const std::string* value = attribute(tag, key);
            return jsParseFloat(value != nullptr ? *value : std::string(fallback));
        };
        const double x = floatOf("x", "0");
        const double y = floatOf("y", "0");
        const double opacity = floatOf("opacity", "1");
        const std::string* visibility = attribute(tag, "visibility");
        const std::string* op = attribute(tag, "composite-op");
        std::string_view blend = "normal";
        for (const auto& [mode, value] : kCompositeOps) {
            if (op != nullptr && value == *op) blend = mode;
        }
        Ordered layer = Ordered::object();
        layer["id"] = "layer-" + std::to_string(number);
        layer["name"] = name != nullptr && !name->empty() ? *name : "Layer " + std::to_string(number);
        layer["type"] = "raster";
        layer["visible"] = visibility == nullptr || *visibility != "hidden";
        layer["opacity"] = std::isfinite(opacity) ? opacity : 1.0;
        layer["locked"] = false;
        layer["alphaLock"] = false;
        layer["blendMode"] = blend;
        layer["data"] = dataUrlOf(src, *bytes);
        // `value || 0` of JavaScript: zero for NaN.
        layer["transform"] = Ordered{{"x", std::isnan(x) || x == 0 ? 0.0 : x}, {"y", std::isnan(y) || y == 0 ? 0.0 : y}};
        layer["contentBounds"] = Ordered{{"x", 0}, {"y", 0}, {"width", layerWidth}, {"height", layerHeight}};
        layer["effects"] = Ordered::array();
        layers.push_back(std::move(layer));
    }
    // stack.xml lists the top of the stack first. The sketch lists the bottom first.
    std::reverse(layers.begin(), layers.end());
    Ordered sketch = Ordered::object();
    sketch["version"] = 3;
    sketch["canvas"] = Ordered{{"width", width}, {"height", height}, {"backgroundColor", "#ffffff"}};
    const Ordered active = layers.empty() ? Ordered("") : layers.back()["id"];
    sketch["layers"] = std::move(layers);
    sketch["activeLayerId"] = active;
    sketch["maskLayerId"] = nullptr;
    Ordered file = Ordered::object();
    file["format"] = kFormat;
    file["version"] = 1;
    file["width"] = width;
    file["height"] = height;
    file["background_color"] = "#ffffff";
    file["workflow_id"] = nullptr;
    file["document"] = Ordered{{"sketch", std::move(sketch)}, {"layerBindings", Ordered::array()}};
    return file;
}

std::string_view trimmed(std::string_view text) {
    text = trimStart(text);
    while (!text.empty() && (text.back() == ' ' || (text.back() >= '\t' && text.back() <= '\r'))) text.remove_suffix(1);
    return text;
}

// missingImage: a layer image a zip did not hold, named for the error.
std::optional<std::string> missingImage(const Ordered& data) {
    if (data.is_string()) {
        const auto& path = data.get_ref<const std::string&>();
        return imagePath(path) ? std::optional<std::string>(path) : std::nullopt;
    }
    if (!data.is_object()) return std::nullopt;
    const Ordered* envelope = memberOf(data, "ntlayer");
    const Ordered* image = envelope != nullptr ? memberOf(*envelope, "image") : nullptr;
    return image != nullptr && image->is_string() ? image->get<std::string>() : savejson::stringify(data);
}

} // namespace

std::optional<std::string> encode(std::string_view text, std::string& error) {
    Ordered file = Ordered::parse(text, nullptr, false);
    if (!file.is_object()) {
        error = "the document text of the sketch is not a JSON object";
        return std::nullopt;
    }
    // The document with its images inline, which the renderer reads.
    static const Ordered kNoDocument;
    const Ordered* inlineDocument = memberOf(file, "document");
    const Ordered rendered = inlineDocument != nullptr ? *inlineDocument : kNoDocument;
    const double width = numberOf(memberOf(file, "width"), 1);
    const double height = numberOf(memberOf(file, "height"), 1);
    Images images;

    const std::vector<Ordered*> layers = recordsOf(file, "layers");
    std::vector<const Ordered*> ids;
    ids.reserve(layers.size());
    for (const Ordered* layer : layers) ids.push_back(memberOf(*layer, "id"));
    const std::vector<std::string> stems = stemsOf(ids);
    std::vector<StackLayer> stack;
    stack.reserve(layers.size());
    for (std::size_t index = 0; index < layers.size(); ++index) {
        Ordered& layer = *layers[index];
        StackLayer entry{&layer, {}, 0, 0};
        Ordered* data = memberOf(layer, "data");
        const auto envelope = envelopeOf(data);
        const auto raster = data != nullptr ? externalize(*data, "data/" + stems[index], images) : std::nullopt;
        const Ordered* type = memberOf(layer, "type");
        const bool group = type != nullptr && type->is_string() && type->get_ref<const std::string&>() == "group";
        if (raster && raster->ends_with(".png") && isPlaced(memberOf(layer, "transform"))) {
            // originOf: where the top left corner of a placed raster is on the canvas.
            const Ordered* transform = memberOf(layer, "transform");
            const Ordered* bounds = envelope ? memberOf(*envelope, "bounds") : nullptr;
            if (bounds == nullptr || !bounds->is_object()) bounds = memberOf(layer, "contentBounds");
            const auto part = [](const Ordered* object, const char* key) {
                return numberOf(object != nullptr && object->is_object() ? memberOf(*object, key) : nullptr, 0);
            };
            entry.path = *raster;
            entry.x = std::floor(part(bounds, "x") + part(transform, "x") + 0.5);
            entry.y = std::floor(part(bounds, "y") + part(transform, "y") + 0.5);
        } else if (!group && data != nullptr && !data->is_null()) {
            // OpenRaster places a PNG by its corner, so a vector layer or a
            // scaled, rotated or warped raster is drawn alone at canvas size.
            const Ordered* id = memberOf(layer, "id");
            sketchrender::Options options;
            options.layerId = id != nullptr ? jsString(*id) : std::string("undefined");
            auto png = renderPng(rendered, options, error);
            if (!png) return std::nullopt;
            entry.path = "data/" + stems[index] + ".composite.png";
            images.set(entry.path, std::move(*png));
        }
        stack.push_back(std::move(entry));
    }

    const std::vector<Ordered*> history = recordsOf(file, "history");
    for (std::size_t entryIndex = 0; entryIndex < history.size(); ++entryIndex) {
        Ordered* snapshots = memberOf(*history[entryIndex], "layerSnapshots");
        if (snapshots == nullptr || !snapshots->is_object()) continue;
        const std::vector<std::string> keys = keysOf(*snapshots);
        std::vector<Ordered> keyValues(keys.begin(), keys.end());
        std::vector<const Ordered*> keyIds;
        keyIds.reserve(keyValues.size());
        for (const Ordered& key : keyValues) keyIds.push_back(&key);
        const std::vector<std::string> snapshotStems = stemsOf(keyIds);
        for (std::size_t index = 0; index < keys.size(); ++index) {
            (void)externalize((*snapshots)[keys[index]], "nodetool/history/" + std::to_string(entryIndex) + "/" + snapshotStems[index], images);
        }
    }

    auto merged = renderPng(rendered, {}, error);
    if (!merged) return std::nullopt;
    const double scale = std::min(1.0, kThumbnailSize / std::max(width, height));
    sketchrender::Options small;
    small.width = sizeOption(width * scale);
    small.height = sizeOption(height * scale);
    auto thumbnail = renderPng(rendered, small, error);
    if (!thumbnail) return std::nullopt;
    auto xml = stackXml(width, height, stack);
    if (!xml) {
        error = "the groups of the sketch nest too deep for stack.xml";
        return std::nullopt;
    }

    std::vector<sketchzip::Entry> entries;
    entries.reserve(images.list().size() + 5);
    entries.push_back({"mimetype", std::string(kContentType), true});
    entries.push_back({"stack.xml", std::move(*xml), false});
    entries.push_back({"mergedimage.png", std::move(*merged), true});
    entries.push_back({std::string(kThumbnailEntry), std::move(*thumbnail), true});
    for (auto& [path, bytes] : images.list()) entries.push_back({path, std::move(bytes), true});
    entries.push_back({std::string(kDocumentEntry), savejson::stringify(file, 2) + "\n", false});
    auto zip = sketchzip::write(entries);
    if (!zip) error = "the sketch is too large for a zip";
    return zip;
}

std::optional<std::string> decode(std::string_view bytes, std::string& error) {
    std::string reason;
    const auto archive = sketchzip::read(bytes, {kMaxArchiveBytes, 10000}, reason);
    if (!archive) {
        error = "The file is not a zip: " + reason;
        return std::nullopt;
    }
    const std::string* mimetype = archive->find("mimetype");
    if (mimetype != nullptr && trimmed(*mimetype) != kContentType) {
        error = "The file's mimetype must be \"" + std::string(kContentType) + "\"";
        return std::nullopt;
    }
    const std::string* json = archive->find(kDocumentEntry);
    if (json == nullptr) {
        const auto imported = importedFile(*archive, error);
        return imported ? std::optional<std::string>(savejson::stringify(*imported, 2) + "\n") : std::nullopt;
    }
    Ordered file = Ordered::parse(*json, nullptr, false);
    if (file.is_discarded()) {
        error = "The " + std::string(kDocumentEntry) + " of the file is not valid JSON";
        return std::nullopt;
    }
    if (!file.is_object()) {
        error = "The " + std::string(kDocumentEntry) + " of the file is not a JSON object";
        return std::nullopt;
    }
    for (Ordered* layer : recordsOf(file, "layers")) {
        if (Ordered* data = memberOf(*layer, "data")) internalize(*data, *archive);
    }
    for (Ordered* entry : recordsOf(file, "history")) {
        Ordered* snapshots = memberOf(*entry, "layerSnapshots");
        if (snapshots == nullptr || !snapshots->is_object()) continue;
        for (auto& [key, value] : snapshots->items()) internalize(value, *archive);
    }
    return savejson::stringify(file, 2) + "\n";
}

std::variant<Row, std::string> rowOfFileEdit(const Row& row, const Ordered& body) {
    const Ordered* document = memberOf(body, "document");
    if (document == nullptr || !document->is_object()) return std::string("\"document\" must be an object");
    const Ordered* sketch = memberOf(*document, "sketch");
    const Ordered* bindings = memberOf(*document, "layerBindings");
    if (sketch == nullptr || !sketch->is_object() || bindings == nullptr || !bindings->is_array()) {
        return std::string("\"document\" must contain \"sketch\" and \"layerBindings\"");
    }
    for (const Ordered* layer : recordsOf(body, "layers")) {
        const Ordered* data = memberOf(*layer, "data");
        const auto missing = data != nullptr ? missingImage(*data) : std::nullopt;
        if (!missing) continue;
        const Ordered* id = memberOf(*layer, "id");
        return "The image of layer \"" + (id != nullptr ? jsString(*id) : std::string("undefined")) + "\" is missing: " + *missing;
    }
    for (const Ordered* entry : recordsOf(body, "history")) {
        const Ordered* snapshots = memberOf(*entry, "layerSnapshots");
        if (snapshots == nullptr || !snapshots->is_object()) continue;
        for (const std::string& key : keysOf(*snapshots)) {
            if (const auto missing = missingImage((*snapshots)[key])) return "The history image of layer \"" + key + "\" is missing: " + *missing;
        }
    }
    Row edited = row;
    for (const char* key : {"width", "height"}) {
        const Ordered* value = memberOf(body, key);
        const double number = value != nullptr && value->is_number() ? value->get<double>() : 0;
        if (!(number > 0) || number != std::floor(number) || number > 9007199254740991.0) return "\"" + std::string(key) + "\" must be a positive integer";
        edited[key] = static_cast<std::int64_t>(number);
    }
    const Ordered* background = memberOf(body, "background_color");
    if (background == nullptr || !background->is_string()) return std::string("\"background_color\" must be a string");
    const Ordered* workflow = memberOf(body, "workflow_id");
    if (workflow != nullptr && !workflow->is_null() && !workflow->is_string()) return std::string("\"workflow_id\" must be a string or null");
    edited["background_color"] = background->get<std::string>();
    if (workflow != nullptr && workflow->is_string()) edited["workflow_id"] = workflow->get<std::string>();
    else edited["workflow_id"] = nullptr;
    edited["document"] = savejson::stringify(*document);
    return edited;
}

} // namespace nodetool::daemon::server::sketchfile
