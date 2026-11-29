#include "preview/ClipFieldJson.h"
#include "preview/effects/ClipEffects.h"
#include "preview/effects/ClipAnalysis.h"
#include "preview/effects/EffectMasks.h"
#include "preview/effects/Stabilization.h"
#include "preview/effects/BlurBounds.h"
#include "preview/layers/SceneHooks.h"
#include "render2d/Paint.h"
#include "scene/ClipScene.h"
#include <QRegularExpression>
#include <algorithm>
#include <bit>
#include <cmath>
#include <limits>
#include <map>
#include <numbers>
#include <span>
#include <unordered_map>

namespace nt::effects {
namespace {
double number(const QJsonObject &e, const char *key, double fallback = 0) {
    return e.value(QLatin1String(key)).toDouble(fallback);
}
float f(const QJsonObject &e, const char *key, double fallback = 0) {
    return static_cast<float>(number(e, key, fallback));
}
std::array<float, 3> color(const QJsonObject &e, const char *key = "color", const char *fallback = "") {
    auto c = render2d::cssColor(e.value(QLatin1String(key)).toString(QLatin1String(fallback)));
    if (!c.isValid()) {
        c = Qt::black;
    }
    return {float(c.redF()), float(c.greenF()), float(c.blueF())};
}
struct Point {
    double x, y;
};
std::vector<Point> readPoints(const QJsonArray &points) {
    std::vector<Point> result;
    for (const auto &value : points) {
        const auto p = value.toObject();
        if (p.value("x").isDouble() && p.value("y").isDouble() && std::isfinite(number(p, "x")) &&
            std::isfinite(number(p, "y"))) {
            result.push_back({number(p, "x"), number(p, "y")});
        }
    }
    return result;
}
double sample(const std::vector<Point> &points, double x) {
    if (points.empty()) {
        return x;
    }
    if (x <= points.front().x) {
        return points.front().y;
    }
    if (x >= points.back().x) {
        return points.back().y;
    }
    for (size_t i = 1; i < points.size(); ++i) {
        const auto a = points[i - 1], b = points[i];
        if (x > b.x) {
            continue;
        }
        return b.x <= a.x ? b.y : a.y + (x - a.x) / (b.x - a.x) * (b.y - a.y);
    }
    return points.back().y;
}
double midtone(double y) { return std::clamp(std::log(0.5) / std::log(std::clamp(y, 0.001, 0.999)) - 1, -0.9, 9.0); }
} // namespace
std::uint16_t cubeHalfBits(float value) {
    const auto bits = std::bit_cast<std::uint32_t>(value);
    const auto sign = (bits >> 16) & 0x8000;
    const int exponent = int((bits >> 23) & 0xff) - 112;
    const auto fraction = bits & 0x7fffff;
    if (exponent <= 0) {
        if (exponent < -10) {
            return std::uint16_t(sign);
        }
        const auto subnormal = (fraction | 0x800000) >> (1 - exponent);
        return std::uint16_t(sign | ((subnormal + 0x1000) >> 13));
    }
    if (exponent >= 31) {
        return std::uint16_t(sign | 0x7bff);
    }
    return std::uint16_t(sign | ((std::uint32_t(exponent) << 10) + ((fraction + 0x1000) >> 13)));
}
std::optional<Cube> parseCube(const QString &text) {
    Cube cube;
    for (const auto &raw : text.split('\n')) {
        const auto line = raw.section('#', 0, 0).trimmed();
        if (line.isEmpty()) {
            continue;
        }
        const auto parts = line.split(QRegularExpression("\\s+"), Qt::SkipEmptyParts);
        const auto head = parts[0].toUpper();
        if (head == "TITLE") {
            continue;
        }
        if (head == "LUT_1D_SIZE") {
            return {};
        }
        if (head == "LUT_3D_SIZE") {
            bool ok = false;
            const double size = parts.value(1).toDouble(&ok);
            if (!ok || parts.size() != 2 || size < 2 || size > 64 || std::floor(size) != size) {
                return {};
            }
            cube.size = int(size);
            continue;
        }
        const bool minimum = head == "DOMAIN_MIN", maximum = head == "DOMAIN_MAX";
        const int offset = minimum || maximum ? 1 : 0;
        if (parts.size() != offset + 3 || (!offset && cube.size == 0)) {
            return {};
        }
        std::array<float, 3> triplet{};
        for (int c = 0; c < 3; ++c) {
            bool ok = false;
            const double value = parts[c + offset].toDouble(&ok);
            if (!ok || !std::isfinite(value) || !std::isfinite(float(value))) {
                return {};
            }
            triplet[c] = float(value);
        }
        if (minimum) {
            cube.minimum = triplet;
        } else if (maximum) {
            cube.maximum = triplet;
        } else {
            cube.rgb.insert(cube.rgb.end(), triplet.begin(), triplet.end());
            if (cube.rgb.size() > size_t(cube.size * cube.size * cube.size * 3)) {
                return {};
            }
        }
    }
    if (!cube.size || cube.rgb.size() != size_t(cube.size * cube.size * cube.size * 3)) {
        return {};
    }
    for (int c = 0; c < 3; ++c) {
        if (cube.maximum[c] <= cube.minimum[c]) {
            return {};
        }
    }
    return cube;
}
std::array<float, 1024> curveTransfer(const QJsonObject &effect) {
    std::array<std::vector<Point>, 4> curves;
    constexpr std::array keys{"master", "r", "g", "b"};
    for (size_t c=0;c<keys.size();++c) {
        curves[c]=readPoints(effect.value(keys[c]).toArray());
        std::stable_sort(curves[c].begin(),curves[c].end(),[](auto a,auto b) { return a.x<b.x; });
    }
    std::array<float,1024> table{};
    for (size_t i=0;i<256;++i) {
        const auto value=std::clamp(sample(curves[0],double(i)/255),0.,1.);
        for (size_t c=0;c<3;++c) { table[i*4+c]=float(std::clamp(sample(curves[c+1],value),0.,1.)); }
        table[i*4+3]=1;
    }
    return table;
}
std::array<float, 1024> secondaryCurveTransfer(const QJsonObject &effect) {
    std::array<float, 1024> table{};
    constexpr std::array keys{"hueCurve", "saturationCurve"};
    for (size_t c=0; c<keys.size(); ++c) {
        std::map<double, double> knots;
        for (const auto point : readPoints(effect.value(keys[c]).toArray())) {
            if (point.x == 1 && knots.contains(0)) { continue; }
            const auto x=std::clamp(point.x,0.,1.);
            knots[x-std::floor(x)]=std::clamp(point.y,0.,1.);
        }
        for (size_t i=0; i<256; ++i) {
            const double x=i==255 ? 0. : double(i)/255.;
            double y=0.5;
            if (!knots.empty()) {
                auto right=knots.upper_bound(x);
                const bool before=right==knots.begin(), after=right==knots.end();
                const auto a=before ? *knots.rbegin() : *std::prev(right);
                const auto b=after ? *knots.begin() : *right;
                const double ax=a.first-(before ? 1. : 0.), bx=b.first+(after ? 1. : 0.);
                y=a.second+(b.second-a.second)*(x-ax)/(bx-ax);
            }
            table[i*4+c]=static_cast<float>(y);
            table[i*4+3]=1;
        }
    }
    return table;
}
namespace {
// One 256-entry column of a periodic hue curve, as secondaryCurveTransfer builds it.
std::array<double, 256> cyclicColumn(const QJsonArray &values) {
    std::map<double, double> knots;
    for (const auto point : readPoints(values)) {
        if (point.x == 1 && knots.contains(0)) { continue; }
        const auto x=std::clamp(point.x,0.,1.);
        knots[x-std::floor(x)]=std::clamp(point.y,0.,1.);
    }
    std::array<double, 256> column{};
    for (size_t i=0; i<256; ++i) {
        const double x=i==255 ? 0. : double(i)/255.;
        double y=0.5;
        if (!knots.empty()) {
            auto right=knots.upper_bound(x);
            const bool before=right==knots.begin(), after=right==knots.end();
            const auto a=before ? *knots.rbegin() : *std::prev(right);
            const auto b=after ? *knots.begin() : *right;
            const double ax=a.first-(before ? 1. : 0.), bx=b.first+(after ? 1. : 0.);
            y=a.second+(b.second-a.second)*(x-ax)/(bx-ax);
        }
        column[i]=y;
    }
    return column;
}
// A curve held flat past its end points. No points is the neutral 0.5.
std::array<double, 256> linearColumn(const QJsonArray &values) {
    auto points=readPoints(values);
    for (auto& point : points) { point.x=std::clamp(point.x,0.,1.); point.y=std::clamp(point.y,0.,1.); }
    std::stable_sort(points.begin(),points.end(),[](auto a,auto b) { return a.x<b.x; });
    std::array<double, 256> column{};
    for (size_t i=0; i<256; ++i) {
        const double x=double(i)/255.;
        if (points.empty()) { column[i]=0.5; continue; }
        if (x<=points.front().x) { column[i]=points.front().y; continue; }
        if (x>=points.back().x) { column[i]=points.back().y; continue; }
        for (size_t k=1; k<points.size(); ++k) {
            const auto a=points[k-1], b=points[k];
            if (x<=b.x) { column[i]=b.x>a.x ? a.y+(b.y-a.y)*(x-a.x)/(b.x-a.x) : b.y; break; }
        }
    }
    return column;
}
constexpr std::array hueSatKeys{"hueVsHue", "hueVsSat", "hueVsLuma", "lumaVsSat", "satVsSat"};
}
std::array<float, 2048> hueSatCurvesTransfer(const QJsonObject &effect) {
    std::array<float, 2048> table{};
    std::array<std::array<double, 256>, 5> columns;
    for (size_t c=0; c<hueSatKeys.size(); ++c) {
        const auto values=effect.value(hueSatKeys[c]).toArray();
        columns[c]=c<3 ? cyclicColumn(values) : linearColumn(values);
    }
    for (size_t i=0; i<256; ++i) {
        table[i*4]=float(columns[0][i]); table[i*4+1]=float(columns[1][i]); table[i*4+2]=float(columns[2][i]); table[i*4+3]=1;
        table[(256+i)*4]=float(columns[3][i]); table[(256+i)*4+1]=float(columns[4][i]); table[(256+i)*4+3]=1;
    }
    return table;
}
bool hueSatCurvesNeutral(const QJsonObject &effect) {
    return std::ranges::all_of(hueSatKeys,[&](const char* key) {
        return std::ranges::all_of(effect.value(key).toArray(),[](const QJsonValue& point) { return point.toObject().value("y").toDouble(0.5)==0.5; });
    });
}
CurveKnobs fitCurve(const QJsonArray &values) {
    auto points = readPoints(values);
    std::stable_sort(points.begin(), points.end(), [](auto a, auto b) { return a.x < b.x; });
    if (points.size() < 2) {
        return {};
    }
    CurveKnobs knobs;
    for (const auto p : points) {
        if (p.y <= 0.001) {
            knobs.black = std::clamp(p.x, 0.0, 1.0);
        }
    }
    for (auto p = points.rbegin(); p != points.rend(); ++p) {
        if (p->y >= 0.999) {
            knobs.white = std::clamp(p->x, 0.0, 1.0);
        }
    }
    if (knobs.white - knobs.black < 0.01) {
        return {};
    }
    const auto at = [&](double u) {
        return std::clamp(sample(points, knobs.black + u * (knobs.white - knobs.black)), 0.0, 1.0);
    };
    knobs.midtones = midtone(at(0.5));
    const double gamma = 1 / (1 + knobs.midtones);
    knobs.shadows = std::clamp((std::pow(at(0.25), 1 / gamma) - 0.25) / 0.1875, -1.0, 1.0);
    const double bent = std::pow(std::clamp(0.75 + knobs.shadows * 0.75 * 0.25, 0.0, 1.0), gamma);
    const double room = bent * (1 - bent);
    knobs.highlights = room > 0.001 ? std::clamp((at(0.75) - bent) / room, -1.0, 1.0) : 0;
    return knobs;
}
double channelMidtones(const QJsonArray &values) {
    const auto points = readPoints(values);
    return points.size() < 2 ? 0 : midtone(std::clamp(sample(points, 0.5), 0.0, 1.0));
}
bool maskableEffect(const QString &type) {
    static const QStringList types{"color", "exposure", "liftGammaGain", "curves", "hueSatCurves",
                                   "secondaryColor", "vignette", "sharpen", "blur"};
    return types.contains(type);
}
std::vector<Pass> planChain(const QJsonArray &effects, const QJsonArray &trackEffects) {
    std::vector<Pass> result;
    QJsonArray combined;
    for (const auto& value : effects) {
        const auto e=value.toObject();if (e.value("type")!="denoise" || !e.value("enabled").toBool()) { continue; }
        Pass pass;pass.params={std::clamp(f(e,"lumaStrength"),0.f,1.f),std::clamp(f(e,"chromaStrength"),0.f,1.f),
            std::clamp(f(e,"temporalStrength"),0.f,1.f),std::clamp(std::round(f(e,"radius",2)),1.f,4.f)};
        if (pass.params[2]>0) { pass.op=Op::DenoiseTemporal;result.push_back(pass); }
        if (pass.params[0]>0 || pass.params[1]>0) { pass.op=Op::DenoiseSpatial;result.push_back(pass); }
    }
    for (const auto& value : effects) {
        const auto e=value.toObject();
        if (e.value("type")=="denoise") { continue; }
        if (e.value("type")!="stabilize") { combined.append(e); continue; }
        if (!e.value("enabled").toBool()) { continue; }
        const auto matrix=e.value("_matrix").toArray();
        if (matrix.size()!=6) { continue; }
        Pass pass; pass.op=Op::Stabilize; bool changed=false,valid=true;
        for (int i=0;i<6;++i) {
            const double v=matrix[i].toDouble(); valid=valid && matrix[i].isDouble() && std::isfinite(v);
            pass.params[i]=float(v); changed=changed || std::abs(v-stabilizationIdentity[i])>=1e-8;
        }
        if (valid && changed) { result.push_back(pass); }
    }
    QJsonObject sharpen, vignette, chromaKey;
    for (const auto &value : trackEffects) {
        const auto e = value.toObject();
        if (!e.value("enabled").toBool()) { continue; }
        const auto type = e.value("type").toString();
        if (type == "color" || type == "blur" || type == "exposure") { combined.append(e); }
        else if (type == "sharpen" && sharpen.isEmpty()) { sharpen = e; }
        else if (type == "vignette" && vignette.isEmpty()) { vignette = e; }
        else if (type == "chromaKey" && chromaKey.isEmpty()) { chromaKey = e; }
    }
    if (number(chromaKey, "tolerance") > 0.001) { const auto key=planChain({chromaKey}); result.insert(result.end(),key.begin(),key.end()); }
    std::array<double, 8> grade{0, 1, 1, 0, 0, 0, 0, 0};
    double radius = 0;
    for (const auto &value : combined) {
        const auto e = value.toObject();
        if (!e.value("enabled").toBool()) {
            continue;
        }
        const auto type = e.value("type").toString();
        if (const auto masks = activeEffectMasks(e.value("masks").toArray()); !masks.isEmpty() && maskableEffect(type)) {
            auto unmasked = e;
            unmasked.remove("masks");
            auto passes = planChain({unmasked});
            if (!passes.empty()) {
                passes.front().maskStart = true;
                passes.back().masks = masks;
                result.insert(result.end(), passes.begin(), passes.end());
            }
            continue;
        }
        Pass p;
        auto &v = p.params;
        if (type == "color") {
            constexpr std::array keys{"brightness",  "contrast", "saturation", "hue",
                                      "temperature", "tint",     "shadows",    "highlights"};
            for (size_t i = 0; i < keys.size(); ++i) {
                if (i == 1 || i == 2) {
                    grade[i] *= number(e, keys[i], 1);
                } else {
                    grade[i] += number(e, keys[i]);
                }
            }
            continue;
        }
        if (type == "blur") {
            radius += number(e, "radius");
            continue;
        }
        if (type == "stylize" || type == "generator") {
            constexpr std::array stylize{"rgbSplit", "radialBlur", "zoomBlur", "turbulence", "glitch", "halftone",
                                         "dither", "lightRays", "lensFlare", "innerShadow", "innerGlow", "edgeHighlight",
                                         "displacement", "gradientWipe", "lightLeakOverlay"};
            constexpr std::array generator{"noise", "fractal", "conicGradient", "meshGradient", "gradientField",
                                           "particles", "lightLeak", "gridPattern"};
            const bool generated = type == "generator";
            const auto modes = generated ? std::span<const char *const>(generator) : std::span<const char *const>(stylize);
            const auto found = std::ranges::find_if(modes, [&](const char *mode) { return e.value("mode") == mode; });
            if (found == modes.end()) {
                continue;
            }
            p.op = Op::VisualFx;
            v = {float(std::distance(modes.begin(), found) + (generated ? 15 : 0)),
                 f(e, "amount", generated ? 1 : 0.5), f(e, "scale", 8),
                 float(number(e, "angle") * std::numbers::pi / 180), f(e, "time"), f(e, "seed"),
                 generated ? 0.1f : f(e, "softness", 0.1)};
            const auto a = generated ? color(e, "colorA", "#101a33") : std::array<float, 3>{};
            const auto b = generated ? color(e, "colorB", "#ffb45e") : color(e, "color", "#ffffff");
            std::ranges::copy(a, v.begin() + 8);
            std::ranges::copy(b, v.begin() + 12);
            v[11] = v[15] = 1;
        } else if (type == "exposure") {
            if (number(e,"exposure") == 0 && number(e,"rolloff") == 0 && number(e,"whites") == 0 && number(e,"blacks") == 0) { continue; }
            p.op = Op::Exposure;
            v = {f(e, "exposure"), f(e, "rolloff"), f(e, "whites"), f(e, "blacks")};
        } else if (type == "hueSatCurves") {
            if (hueSatCurvesNeutral(e)) { continue; }
            p.op = Op::HueSatCurves;
            p.curve = e;
        } else if (type == "pixelate") {
            p.op = Op::Pixelate;
            v[0] = f(e, "cellSize", 8);
        } else if (type == "posterize") {
            p.op = Op::Posterize;
            v[0] = f(e, "levels", 4);
        } else if (type == "directionalBlur") {
            p.op = Op::Gaussian;
            v[0] = static_cast<float>(boundedBlurRadius(number(e, "radius")));
            v[1] = std::max(0.001f, v[0] / 3);
            const double angle = number(e, "angle") * std::numbers::pi / 180;
            v[2] = float(std::cos(angle));
            v[3] = float(std::sin(angle));
        } else if (type == "lensDistortion") {
            p.op = Op::Spherize;
            v[0] = f(e, "amount");
        } else if (type == "vignette") {
            p.op = Op::Vignette;
            v[0] = f(e, "amount");
            v[1] = f(e, "radius", 0.9);
            v[2] = f(e, "softness", 0.5);
            v[3] = f(e, "centerX", 0.5);
            v[4] = f(e, "centerY", 0.5);
            v[5] = f(e, "roundness", 0);
        } else if (type == "sharpen") {
            const auto radius = boundedBlurRadius(number(e, "radius", 1));
            if (radius > 1) {
                Pass low;
                low.op = Op::Gaussian;
                low.params = {float(radius), 0, 1, 0};
                low.rememberSource = true;
                result.push_back(low);
                low.params[2] = 0; low.params[3] = 1;
                low.rememberSource = false;
                result.push_back(low);
            }
            p.op = Op::Sharpen;
            if (radius > 1) { p.op = Op::SharpenCombine; }
            v[0] = f(e, "amount") * float(std::min(1., radius));
            v[1] = f(e, "threshold");
        } else if (type == "chromaKey") {
            p.op = Op::ChromaKey;
            const auto rgb = color(e);
            std::copy(rgb.begin(), rgb.end(), v.begin());
            v[3] = f(e, "tolerance");
            v[4] = f(e, "softness", 0.1);
            v[5] = f(e, "spill", 0.5);
        } else if (type == "deband") {
            if (number(e,"strength")<=0) { continue; }
            p.op=Op::Deband;
            v={std::clamp(f(e,"strength"),0.f,1.f),std::clamp(f(e,"range",16),1.f,64.f),
               std::clamp(f(e,"threshold",0.02),0.f,0.1f),std::clamp(f(e,"dither",0.5),0.f,1.f)};
        } else if (type == "secondaryColor") {
            const auto flat=[](const QJsonArray& points) { return std::ranges::all_of(points,[](const QJsonValue& point) { return point.toObject().value("y").toDouble(0.5)==0.5; }); };
            if (!e.value("_matte").toBool() && number(e,"hueShift")==0 && number(e,"lightness")==0 && number(e,"saturation",1)==1
                && flat(e.value("hueCurve").toArray()) && flat(e.value("saturationCurve").toArray())) { continue; }
            p.op = Op::SecondaryColor;
            p.curve = e;
            v = {f(e,"hueCenter"), f(e,"hueWidth",180), f(e,"hueSoftness",15), f(e,"rangeSoftness",0.1),
                 f(e,"saturationMin"), f(e,"saturationMax",1), f(e,"lightnessMin"), f(e,"lightnessMax",1),
                 f(e,"hueShift"), f(e,"saturation",1), f(e,"lightness"), e.value("_matte").toBool() ? 1.f : 0.f};
        } else if (type == "curves") {
            p.op = Op::Curves;
            p.curve = e;
        } else if (type == "levels") {
            p.op = Op::Levels;
            v[0] = f(e, "inBlack");
            v[1] = f(e, "gamma", 1);
            v[2] = f(e, "inWhite", 1);
            result.push_back(p);
            const float slope = f(e, "outWhite", 1) - f(e, "outBlack");
            if (std::abs(slope - 1) > 0.001 || std::abs(f(e, "outBlack")) > 0.001) {
                p.op = Op::Cdl;
                p.params = {slope, f(e, "outBlack")};
                result.push_back(p);
            }
            continue;
        } else if (type == "liftGammaGain") {
            p.op = Op::LiftGammaGain;
            constexpr std::array keys{"lift", "gamma", "gain"};
            for (size_t i = 0; i < keys.size(); ++i) {
                const auto triple = e.value(QLatin1String(keys[i])).toArray();
                for (int c = 0; c < 3; ++c) {
                    v[i * 4 + c] = float(triple.at(c).toDouble(i == 0 ? 0 : 1));
                }
            }
        } else if (type == "grain") {
            p.op = Op::Grain;
            v = {f(e, "amount"), f(e, "size", 1),        f(e, "colorAmount"),
                 f(e, "seed"),   f(e, "roughness", 0.5), f(e, "softness", 0.25)};
        } else if (type == "lut") {
            p.op = Op::Lut;
            p.cube = e.value("cube").toString();
            v[0] = f(e, "intensity", 1);
        } else if (type == "glow" || type == "dropShadow") {
            const bool glow = type == "glow";
            p.op = glow ? Op::Threshold : Op::AlphaMask;
            v = {0.7f, 0.1f};
            result.push_back(p);
            p.op = Op::Gaussian;
            p.params = {static_cast<float>(boundedBlurRadius(number(e, glow ? "radius" : "blur"))), 0, 1, 0};
            result.push_back(p);
            p.params[2] = 0;
            p.params[3] = 1;
            result.push_back(p);
            p.params = {};
            p.op = glow ? Op::Add : Op::Shadow;
            if (glow) {
                v[0] = f(e, "intensity", 1);
                const auto tint = color(e, "color", "#ffffff");
                std::copy(tint.begin(), tint.end(), v.begin() + 1);
            } else {
                const auto rgb = color(e);
                std::copy(rgb.begin(), rgb.end(), v.begin());
                v[3] = f(e, "opacity", 1);
                v[4] = f(e, "offsetX");
                v[5] = f(e, "offsetY");
            }
            result.push_back(p);
            continue;
        } else {
            continue;
        }
        result.push_back(p);
    }
    bool active = false;
    for (size_t i = 0; i < grade.size(); ++i) {
        if (i == 3) {
            grade[i] = std::fmod(std::fmod(grade[i], 360) + 540, 360) - 180;
        } else {
            grade[i] = std::clamp(grade[i], i == 1 || i == 2 ? 0.0 : -1.0, i == 1 || i == 2 ? 4.0 : 1.0);
        }
        active = active || std::abs(grade[i] - (i == 1 || i == 2 ? 1 : 0)) > 0.001;
    }
    if (active) {
        Pass p;
        p.op = Op::Grade;
        std::transform(grade.begin(), grade.end(), p.params.begin(), [](double x) { return float(x); });
        result.push_back(p);
    }
    radius = std::isinf(radius) && radius > 0 ? 256 : boundedBlurRadius(radius);
    if (radius >= 0.5) {
        Pass p;
        p.op = Op::Gaussian;
        p.params = {float(radius), float(radius / 3), 1, 0};
        result.push_back(p);
        p.params[2] = 0;
        p.params[3] = 1;
        result.push_back(p);
    }
    for (const auto &e : {sharpen, vignette}) {
        if (number(e, "amount") > 0.001) {
            const auto passes = planChain({e});
            result.insert(result.end(), passes.begin(), passes.end());
        }
    }
    return result;
}
QMargins chainOutset(const QJsonArray &effects) {
    double margin = 0;
    for (const auto &value : effects) {
        const auto e = value.toObject();
        if (!e.value("enabled").toBool()) {
            continue;
        }
        if (e.value("type") == "glow") {
            margin += boundedBlurRadius(number(e, "radius")) * 3;
        } else if (e.value("type") == "dropShadow") {
            margin += std::max(std::abs(number(e, "offsetX")), std::abs(number(e, "offsetY"))) +
                      boundedBlurRadius(number(e, "blur")) * 3;
        }
    }
    // Keep malformed documents from overflowing QSize before the compositor validates it.
    const int px = int(std::min(std::ceil(margin), double(std::numeric_limits<int>::max() / 4)));
    return {px, px, px, px};
}
QRect cropPixels(const QJsonObject &ext, QSize size) {
    const auto rect = ext.value("effectSourceRect").toArray();
    if (rect.size() != 4) {
        return {{0, 0}, size};
    }
    std::array<float, 4> uv{};
    for (int i = 0; i < 4; ++i) {
        uv[i] = float(rect[i].toDouble());
    }
    const auto [w, h] = croppedSourceSize(uv, size.width(), size.height());
    const auto originPixel = [](float origin, int extent) {
        const double pixel = double(origin) * extent;
        const double nearest = std::round(pixel);
        // Integral crop pixels were normalized into floats by the layer decorator.
        const double tolerance = std::numeric_limits<float>::epsilon() * std::max(1., std::abs(pixel));
        return int(std::abs(pixel - nearest) <= tolerance ? nearest : std::floor(pixel));
    };
    return {originPixel(uv[0], size.width()), originPixel(uv[1], size.height()), w, h};
}
void decorateEffects(QJsonObject &ext, const Clip &clip, double timeMs) {
    QJsonArray enabled;
    for (const auto &effect : nt::preview::effectsJson(clip.node.get())) {  // json-boundary: the effect pipeline works on JSON effects and ext (see requests/5.md)
        auto e = effect.toObject();
        if (e.value("enabled").toBool()) {
            if (e.value("type")=="denoise" && clip.mediaType!=MediaType::Video) { e.insert("temporalStrength",0); }
            if (e.value("type")=="stabilize") {
                QJsonArray matrix; for (double value : stabilizationMatrix(clip,e,timeMs)) { matrix.append(value); }
                e=QJsonObject{{"id",e.value("id")},{"type","stabilize"},{"enabled",true},{"_matrix",matrix}};
            }
            if (e.value("type")=="deflicker") {
                e=QJsonObject{{"id",e.value("id")},{"type","exposure"},{"enabled",true},
                              {"exposure",deflickerStops(clip,e,timeMs)}};
            }
            if ((e.value("type") == "stylize" || e.value("type") == "generator") && e.value("animate").toBool()) {
                e.insert("time", timeMs / 1000);
            }
            enabled.append(e);
        }
    }
    ext.insert("clipEffects", enabled);
}
namespace {
QJsonValue interpolateStyle(const QJsonValue &from, const QJsonValue &to, double t, bool path) {
    if (from.isDouble() && to.isDouble()) { return from.toDouble() + (to.toDouble() - from.toDouble()) * t; }
    if (from.isString() && to.isString()) {
        if (path) {
            static const QRegularExpression token("[a-zA-Z]|[-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][-+]?\\d+)?");
            const auto tokens = [&](const QString &value) {
                QStringList result;
                auto matches = token.globalMatch(value);
                while (matches.hasNext()) { result.push_back(matches.next().captured()); }
                return result;
            };
            const auto left = tokens(from.toString()), right = tokens(to.toString());
            if (!left.isEmpty() && left.size() == right.size()) {
                QStringList result;
                for (qsizetype i = 0; i < left.size(); ++i) {
                    if (left[i].size() == 1 && left[i][0].isLetter()) {
                        if (left[i] != right[i] || left[i].toLower() == "a") { return t < 1 ? from : to; }
                        result.push_back(left[i]);
                    } else {
                        bool validFrom = false, validTo = false;
                        const double a = left[i].toDouble(&validFrom), b = right[i].toDouble(&validTo);
                        if (!validFrom || !validTo || !std::isfinite(a + b)) { return t < 1 ? from : to; }
                        result.push_back(QString::number(a + (b - a) * t, 'g', 17));
                    }
                }
                return result.join(' ');
            }
        } else {
            const auto a = render2d::cssColor(from.toString()), b = render2d::cssColor(to.toString());
            if (a.isValid() && b.isValid()) {
                QString result = "#";
                for (const auto &[start, end] : {std::pair{a.redF(), b.redF()}, {a.greenF(), b.greenF()},
                                                {a.blueF(), b.blueF()}, {a.alphaF(), b.alphaF()}}) {
                    const int channel = std::clamp(int(std::floor((start + (end - start) * t) * 255 + 0.5)), 0, 255);
                    result += QString::number(channel, 16).rightJustified(2, '0');
                }
                return result;
            }
        }
    }
    return t < 1 ? from : to;
}

// `effects` with their keyed parameters at this frame.
QJsonArray keyedEffects(const Clip &clip, QJsonArray effects, double timeMs) {
    const auto curves = clip.scene ? clip.scene->paramCurves : nullptr;
    if (!curves || clip.durationMs <= 0) { return effects; }
    return curves->keyedEffects(std::move(effects), std::clamp((timeMs - clip.startMs) / clip.durationMs, 0., 1.));
}
Clip resolveAnimatedTreatments(const Clip &clip, const SceneDecorationContext &context) {
    Clip animated = clip;
    auto effects = nt::preview::effectsJson(clip.node.get());  // json-boundary: the effect pipeline works on JSON effects and ext (see requests/5.md)
    auto mask = nt::preview::maskJson(clip.node.get());  // json-boundary: the effect pipeline works on JSON effects and ext (see requests/5.md)
    const auto definitions = scene::parseAnimations(nt::preview::animationsJson(clip.node.get()));  // json-boundary: the effect pipeline works on JSON effects and ext (see requests/5.md)
    const auto compiled = scene::compileAnimations(definitions, clip.durationMs,
        {double(context.timeline.width), double(context.timeline.height)});
    const double localMs = context.timeMs - clip.startMs;
    std::unordered_map<std::string, const scene::CompiledAnimation *> byId;
    for (const auto &animation : compiled) { byId[animation.id] = &animation; }
    std::unordered_map<std::string, qsizetype> effectById;
    for (qsizetype i = 0; i < effects.size(); ++i) {
        effectById.emplace(effects[i].toObject().value("id").toString().toStdString(), i);
    }
    // Style tracks replace authored knobs before the additive animation channels.
    for (const auto &value : nt::preview::animationsJson(clip.node.get())) {  // json-boundary: the effect pipeline works on JSON effects and ext (see requests/5.md)
        const auto animation = value.toObject();
        if (!animation.value("enabled").toBool(true)) { continue; }
        const auto id = animation.value("id").toString().toStdString();
        const auto found = byId.find(id);
        if (found == byId.end()) { continue; }
        const auto &window = *found->second;
        auto progress = scene::animationProgressAt(window, localMs);
        if (!progress && !window.loop && localMs > window.windowEndMs) { progress = 1; }
        if (!progress) { continue; }
        for (const auto &trackValue : animation.value("styleTracks").toArray()) {
            const auto track = trackValue.toObject();
            const auto parts = track.value("target").toString().split('.');
            const auto frames = track.value("keyframes").toArray();
            if (frames.isEmpty()) { continue; }
            QJsonValue sampled = frames.last().toObject().value("value");
            if (*progress <= frames.first().toObject().value("t").toDouble()) {
                sampled = frames.first().toObject().value("value");
            } else {
                for (qsizetype i = 1; i < frames.size(); ++i) {
                    const auto end = frames[i].toObject(), start = frames[i - 1].toObject();
                    const double b = end.value("t").toDouble(), a = start.value("t").toDouble();
                    if (*progress > b) { continue; }
                    const double t = scene::ease(end.value("easing").toString("linear").toStdString(),
                        b == a ? 1 : std::clamp((*progress - a) / (b - a), 0., 1.));
                    const auto from = start.value("value"), to = end.value("value");
                    sampled = interpolateStyle(from, to, t, track.value("target").toString().endsWith(".d"));
                    break;
                }
            }
            if (parts.size() == 2 && parts[0] == "mask" && !mask.isEmpty()) {
                mask.insert(parts[1], sampled);
            } else if (parts.size() == 3 && parts[0] == "effect") {
                const auto foundEffect = effectById.find(parts[1].toStdString());
                if (foundEffect == effectById.end()) { continue; }
                auto effect = effects[foundEffect->second].toObject();
                if (!effect.contains(parts[2])) { continue; }
                effect.insert(parts[2], sampled);
                effects[foundEffect->second] = effect;
            }
        }
    }
    effects = keyedEffects(clip, std::move(effects), context.timeMs);
    const auto sample = scene::sampleAnimations(compiled, localMs, clipSourceMsAt(clip, context.timeMs));
    if (sample.brightness != 0 || sample.saturation != 1 || sample.contrast != 1 || sample.hue != 0 ||
        sample.temperature != 0 || sample.tint != 0) {
        effects.append(QJsonObject{{"id", "anim-color"}, {"type", "color"}, {"enabled", true},
            {"brightness", sample.brightness}, {"saturation", sample.saturation}, {"contrast", sample.contrast},
            {"hue", sample.hue}, {"temperature", sample.temperature}, {"tint", sample.tint}});
    }
    if (sample.blur > 0) {
        effects.append(QJsonObject{{"id", "anim-blur"}, {"type", "blur"}, {"enabled", true}, {"radius", sample.blur}});
    }
    nt::preview::setEffectsJson(animated, effects);  // json-boundary: the effect pipeline works on JSON effects and ext (see requests/5.md)
    if (!mask.isEmpty()) { nt::preview::setMaskJson(animated, mask); }  // json-boundary: the effect pipeline works on JSON effects and ext (see requests/5.md)
    return animated;
}
} // namespace

void decorateEffects(QJsonObject &ext, const Clip &clip, const SceneDecorationContext &context) {
    const bool group = clip.mediaType == MediaType::Group || ext.value("effectGroupSurface").toBool();
    auto animated = clip;
    if (group) {
        nt::preview::setEffectsJson(animated, keyedEffects(clip, nt::preview::effectsJson(clip.node.get()), context.timeMs));  // json-boundary: the effect pipeline works on JSON effects and ext (see requests/5.md)
    } else {
        animated = resolveAnimatedTreatments(clip, context);
    }
    decorateEffects(ext, animated, context.timeMs);
    if (group) {
        ext.remove("shapeMask");
    } else if (nt::preview::fieldIsObject(animated.node.get().mask, animated.node.get().extras, u"mask")) {
        ext.insert("shapeMask", nt::preview::maskJson(animated.node.get()));  // json-boundary: the effect pipeline works on JSON effects and ext (see requests/5.md)
    }
    auto enabled = ext.value("clipEffects").toArray();
    for (auto value = enabled.begin(); value != enabled.end(); ++value) {
        auto e = value->toObject();
        if (e.value("type") == "grain" && e.value("animate").toBool()) {
            e.insert("seed", static_cast<double>(context.frameIndex));
            *value = e;
        }
    }
    if (context.timeline.matteClipId==clip.id && !context.timeline.matteEffectId.empty()) {
        QJsonArray before;
        for (const auto& value : enabled) { const auto type=value.toObject().value("type"); if (type=="stabilize" || type=="denoise") { before.append(value); } }
        bool found=false;
        for (const auto& value : enabled) {
            auto effect=value.toObject();
            if (effect.value("type")=="color" || effect.value("type")=="blur" || effect.value("type")=="stabilize" || effect.value("type")=="denoise") { continue; }
            if (effect.value("id").toString().toStdString()==context.timeline.matteEffectId && effect.value("type")=="secondaryColor") {
                effect.insert("_matte",true);
                before.append(effect);
                found=true;
                break;
            }
            before.append(effect);
        }
        if (found) { enabled=before; ext.insert("qualifierMatte",true); }
    }
    ext.insert("clipEffects", enabled);
}
bool decorateAdjustment(SceneAdjustment &adjustment, const Clip &clip, const SceneDecorationContext &context) {
    decorateEffects(adjustment.ext, clip, context);
    if (adjustment.ext.value("clipEffects").toArray().isEmpty()) { return false; }
    adjustment.ext.insert("adjustmentTreatment", true);
    return true;
}

QJsonArray convertTrackEffects(const QJsonArray &effects) {
    QJsonArray converted;
    for (const auto &value : effects) {
        const auto raw = value.toObject();
        if (!raw.value("enabled").toBool()) { continue; }
        const auto type = raw.value("type").toString();
        QJsonObject e{{"id", raw.value("id")}, {"enabled", true}};
        const auto copy = [&](std::initializer_list<const char *> keys) {
            for (const auto *key : keys) {
                if (raw.contains(QLatin1String(key))) { e.insert(QLatin1String(key), raw.value(QLatin1String(key))); }
            }
        };
        if (type == "colorCorrection") {
            if (number(raw,"exposure") != 0 || number(raw,"rolloff") != 0 || number(raw,"whites") != 0) {
                auto exposure=e;
                exposure.insert("type","exposure");
                for (const auto* key : {"exposure","rolloff","whites"}) { exposure.insert(key,raw.value(key)); }
                converted.append(exposure);
            }
            e.insert("type", "color");
            copy({"brightness", "contrast", "saturation", "hue", "temperature", "tint", "shadows", "highlights"});
        } else if (type == "videoBlur") {
            e.insert("type", "blur");
            copy({"radius"});
        } else if (type == "sharpen") {
            e.insert("type", type);
            copy({"amount", "threshold"});
        } else if (type == "vignette") {
            e.insert("type", type);
            e.insert("amount", raw.value("intensity"));
            copy({"radius", "softness", "centerX", "centerY", "roundness"});
        } else if (type == "chromaKey") {
            e.insert("type", type);
            e.insert("color", raw.value("keyColor"));
            copy({"tolerance", "softness", "spill"});
        } else {
            continue;
        }
        converted.append(e);
    }
    return converted;
}
void decorateTrackEffects(QJsonObject &ext, const Track *track) {
    if (ext.value("qualifierMatte").toBool()) { ext.remove("trackEffects"); return; }
    if (ext.value("generatedMatteSource").toBool()) { return; }
    ext.insert("trackEffects", track ? convertTrackEffects(nt::preview::trackEffectsJson(track->node.get())) : QJsonArray{});  // json-boundary: the effect pipeline works on JSON effects and ext (see requests/5.md)
}
} // namespace nt::effects
