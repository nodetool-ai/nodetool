#include <QJsonDocument>
#include <utility>
#include "audio/automation/Automation.h"
#include <QStringList>
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <memory>
#include <vector>
namespace nt::automation {
namespace {
QJsonObject cleanPoint(const QJsonObject& point) {
    QJsonObject clean{{"timeMs", std::max(0., point["timeMs"].toDouble())}, {"value",point["value"]}};
    if (point.contains("easing") && point["easing"] != "linear") { clean["easing"] = point["easing"]; }
    return clean;
}

// Thread affinity: caller-thread value type.
struct SamplePoint {
    double timeMs = 0.0;
    double value = 0.0;
};

constexpr std::size_t kNoSampleIndex = std::numeric_limits<std::size_t>::max();
constexpr std::size_t kHullBlockSize = 16;
constexpr std::size_t kLinearRangeThreshold = 64;

// Thread affinity: caller-thread only; immutable after construction.
// Iterative block-16 upper/lower convex-hull segment tree for exact O(N log^2 N)
// Ramer-Douglas-Peucker thinning on finite, non-decreasing timeMs sequences.
class HullSegmentTree final {
public:
    explicit HullSegmentTree(const std::vector<SamplePoint>& pts)
        : m_pts(pts),
          m_blockCount((pts.size() + kHullBlockSize - 1) / kHullBlockSize) {
        m_leafBase = 1;
        while (m_leafBase < m_blockCount) { m_leafBase <<= 1U; }
        m_upper.resize(m_leafBase * 2);
        m_lower.resize(m_leafBase * 2);

        std::vector<std::size_t> scratch;
        scratch.reserve(kHullBlockSize * 2);
        for (std::size_t b = 0; b < m_blockCount; ++b) {
            const std::size_t begin = b * kHullBlockSize;
            const std::size_t end = std::min(begin + kHullBlockSize, m_pts.size());
            const std::size_t node = m_leafBase + b;
            m_upper[node] = buildUpperFromRange(begin, end, scratch);
            m_lower[node] = buildLowerFromRange(begin, end, scratch);
        }
        for (std::size_t node = m_leafBase - 1; node >= 1; --node) {
            const std::size_t left = node * 2;
            const std::size_t right = left + 1;
            m_upper[node] = mergeUpper(m_upper[left], m_upper[right], scratch);
            m_lower[node] = mergeLower(m_lower[left], m_lower[right], scratch);
        }
    }

    template <typename ConsiderFn>
    void queryFullBlocks(std::size_t firstBlock, std::size_t lastBlock, double slope, ConsiderFn&& consider) const {
        if (firstBlock >= lastBlock) { return; }
        std::size_t l = m_leafBase + firstBlock;
        std::size_t r = m_leafBase + lastBlock;
        while (l < r) {
            if ((l & 1U) != 0U) {
                queryNode(l++, slope, consider);
            }
            if ((r & 1U) != 0U) {
                queryNode(--r, slope, consider);
            }
            l >>= 1U;
            r >>= 1U;
        }
    }

private:
    struct Span {
        std::uint32_t offset = 0;
        std::uint32_t count = 0;
    };

    double cross(std::size_t a, std::size_t b, std::size_t c) const {
        return (m_pts[b].timeMs - m_pts[a].timeMs) * (m_pts[c].value - m_pts[a].value)
             - (m_pts[b].value - m_pts[a].value) * (m_pts[c].timeMs - m_pts[a].timeMs);
    }

    void pushUpper(std::vector<std::size_t>& hull, std::size_t idx) const {
        if (!hull.empty() && m_pts[idx].timeMs == m_pts[hull.back()].timeMs) {
            if (m_pts[idx].value > m_pts[hull.back()].value) {
                hull.pop_back();
            } else {
                return;
            }
        }
        while (hull.size() >= 2 && cross(hull[hull.size() - 2], hull.back(), idx) >= 0.0) {
            hull.pop_back();
        }
        hull.push_back(idx);
    }

    void pushLower(std::vector<std::size_t>& hull, std::size_t idx) const {
        if (!hull.empty() && m_pts[idx].timeMs == m_pts[hull.back()].timeMs) {
            if (m_pts[idx].value < m_pts[hull.back()].value) {
                hull.pop_back();
            } else {
                return;
            }
        }
        while (hull.size() >= 2 && cross(hull[hull.size() - 2], hull.back(), idx) <= 0.0) {
            hull.pop_back();
        }
        hull.push_back(idx);
    }

    Span commitPool(std::vector<std::size_t>& pool, const std::vector<std::size_t>& hull) const {
        const auto offset = static_cast<std::uint32_t>(pool.size());
        pool.insert(pool.end(), hull.begin(), hull.end());
        return {offset, static_cast<std::uint32_t>(hull.size())};
    }

    Span buildUpperFromRange(std::size_t begin, std::size_t end, std::vector<std::size_t>& hull) {
        hull.clear();
        for (std::size_t i = begin; i < end; ++i) { pushUpper(hull, i); }
        return commitPool(m_upperPool, hull);
    }

    Span buildLowerFromRange(std::size_t begin, std::size_t end, std::vector<std::size_t>& hull) {
        hull.clear();
        for (std::size_t i = begin; i < end; ++i) { pushLower(hull, i); }
        return commitPool(m_lowerPool, hull);
    }

    Span mergeUpper(Span left, Span right, std::vector<std::size_t>& hull) {
        if (left.count == 0) { return right; }
        if (right.count == 0) { return left; }
        hull.clear();
        for (std::uint32_t i = 0; i < left.count; ++i) { pushUpper(hull, m_upperPool[left.offset + i]); }
        for (std::uint32_t i = 0; i < right.count; ++i) { pushUpper(hull, m_upperPool[right.offset + i]); }
        return commitPool(m_upperPool, hull);
    }

    Span mergeLower(Span left, Span right, std::vector<std::size_t>& hull) {
        if (left.count == 0) { return right; }
        if (right.count == 0) { return left; }
        hull.clear();
        for (std::uint32_t i = 0; i < left.count; ++i) { pushLower(hull, m_lowerPool[left.offset + i]); }
        for (std::uint32_t i = 0; i < right.count; ++i) { pushLower(hull, m_lowerPool[right.offset + i]); }
        return commitPool(m_lowerPool, hull);
    }

    template <typename ConsiderFn>
    void queryNode(std::size_t node, double slope, ConsiderFn&& consider) const {
        const Span up = m_upper[node];
        if (up.count > 0) {
            const std::size_t* hull = m_upperPool.data() + up.offset;
            std::size_t l = 0;
            std::size_t r = up.count - 1;
            while (l < r) {
                const std::size_t mid = l + (r - l) / 2;
                const auto& p0 = m_pts[hull[mid]];
                const auto& p1 = m_pts[hull[mid + 1]];
                if ((p1.value - p0.value) > slope * (p1.timeMs - p0.timeMs)) {
                    l = mid + 1;
                } else {
                    r = mid;
                }
            }
            if (l > 0) { consider(hull[l - 1]); }
            consider(hull[l]);
            if (l + 1 < up.count) { consider(hull[l + 1]); }
        }
        const Span dn = m_lower[node];
        if (dn.count > 0) {
            const std::size_t* hull = m_lowerPool.data() + dn.offset;
            std::size_t l = 0;
            std::size_t r = dn.count - 1;
            while (l < r) {
                const std::size_t mid = l + (r - l) / 2;
                const auto& p0 = m_pts[hull[mid]];
                const auto& p1 = m_pts[hull[mid + 1]];
                if ((p1.value - p0.value) < slope * (p1.timeMs - p0.timeMs)) {
                    l = mid + 1;
                } else {
                    r = mid;
                }
            }
            if (l > 0) { consider(hull[l - 1]); }
            consider(hull[l]);
            if (l + 1 < dn.count) { consider(hull[l + 1]); }
        }
    }

    const std::vector<SamplePoint>& m_pts;
    std::size_t m_blockCount = 0;
    std::size_t m_leafBase = 1;
    std::vector<std::size_t> m_upperPool;
    std::vector<std::size_t> m_lowerPool;
    std::vector<Span> m_upper;
    std::vector<Span> m_lower;
};
}
QString automationModeOf(const QJsonObject& track) { return track["automationMode"].toString("read"); }
bool automationModePlays(const QString& mode) { return mode != "off"; }
QJsonArray thinAutomationSamples(const QJsonArray& samples, double tolerance) {
    if (!std::isfinite(tolerance) || tolerance < 0.0) { tolerance = 0.0; }
    if (samples.size() < 3) { return samples; }
    const auto n = static_cast<std::size_t>(samples.size());
    std::vector<SamplePoint> pts(n);
    bool monotonicFinite = true;
    for (std::size_t i = 0; i < n; ++i) {
        const auto obj = samples[static_cast<qsizetype>(i)].toObject();
        const double t = obj.value(u"timeMs").toDouble();
        const double v = obj.value(u"value").toDouble();
        pts[i] = {t, v};
        if (!std::isfinite(t) || !std::isfinite(v) || (i > 0 && t < pts[i - 1].timeMs)) {
            monotonicFinite = false;
        }
    }

    const auto pointDistance = [&](std::size_t lo, std::size_t hi, std::size_t i) -> double {
        const auto& a = pts[lo];
        const auto& b = pts[hi];
        const auto& p = pts[i];
        const double span = b.timeMs - a.timeMs;
        const double line = a.value + (span == 0.0 ? 0.0 : (b.value - a.value) * (p.timeMs - a.timeMs) / span);
        return std::abs(p.value - line);
    };

    std::vector<bool> keep(n, false);
    keep.front() = true;
    keep.back() = true;
    std::vector<std::pair<std::size_t, std::size_t>> stack{{0, n - 1}};
    std::unique_ptr<HullSegmentTree> hullTree;
    std::size_t linearScanned = 0;
    const std::size_t treeBuildThreshold = n * 2;
    const std::size_t nonMonotonicBudget = n * 32;

    while (!stack.empty()) {
        const auto [lo, hi] = stack.back();
        stack.pop_back();
        if (hi <= lo + 1) { continue; }

        const std::size_t interior = hi - lo - 1;
        const auto& a = pts[lo];
        const auto& b = pts[hi];
        const double span = b.timeMs - a.timeMs;
        const double slope = span == 0.0 ? 0.0 : (b.value - a.value) / span;

        std::size_t worst = kNoSampleIndex;
        double bestDist = tolerance;
        const auto consider = [&](std::size_t idx) {
            const double d = pointDistance(lo, hi, idx);
            if (d > bestDist || (d == bestDist && d > tolerance && (worst == kNoSampleIndex || idx < worst))) {
                bestDist = d;
                worst = idx;
            }
        };

        if (monotonicFinite && interior > kLinearRangeThreshold) {
            if (!hullTree && linearScanned + interior > treeBuildThreshold) {
                hullTree = std::make_unique<HullSegmentTree>(pts);
            }
            if (hullTree) {
                const std::size_t firstIdx = lo + 1;
                const std::size_t endIdx = hi;
                const std::size_t firstBlock = (firstIdx + kHullBlockSize - 1) / kHullBlockSize;
                const std::size_t lastBlock = endIdx / kHullBlockSize;
                if (firstBlock < lastBlock) {
                    const std::size_t prefixEnd = firstBlock * kHullBlockSize;
                    for (std::size_t i = firstIdx; i < prefixEnd; ++i) { consider(i); }
                    hullTree->queryFullBlocks(firstBlock, lastBlock, slope, consider);
                    for (std::size_t i = lastBlock * kHullBlockSize; i < endIdx; ++i) { consider(i); }
                } else {
                    for (std::size_t i = firstIdx; i < endIdx; ++i) { consider(i); }
                }
            } else {
                linearScanned += interior;
                for (std::size_t i = lo + 1; i < hi; ++i) { consider(i); }
            }
        } else {
            if (!monotonicFinite && interior > kLinearRangeThreshold && linearScanned > nonMonotonicBudget) {
                // Guard adversarial non-monotonic inputs against quadratic blow-up without
                // ever violating the requested tolerance: retain every unresolved point.
                for (std::size_t i = lo + 1; i < hi; ++i) { keep[i] = true; }
                continue;
            }
            linearScanned += interior;
            for (std::size_t i = lo + 1; i < hi; ++i) { consider(i); }
        }

        if (worst != kNoSampleIndex) {
            keep[worst] = true;
            stack.emplace_back(lo, worst);
            stack.emplace_back(worst, hi);
        }
    }

    QJsonArray result;
    for (std::size_t i = 0; i < n; ++i) {
        if (keep[i]) { result.append(samples[static_cast<qsizetype>(i)]); }
    }
    return result;
}
QJsonArray writeAutomationPass(const QJsonArray& points, const QJsonObject& pass, double baseValue, double returnMs, double tolerance) {
    const double start = pass["startMs"].toDouble(), end = pass["endMs"].toDouble()+returnMs;
    const double after = automationValueAt(points,end,baseValue);
    std::vector<QJsonObject> next;
    for (const auto& p : points) { const auto point=p.toObject(); const double time=point["timeMs"].toDouble(); if (time<start || time>end) { next.push_back(point); } }
    for (const auto& p : thinAutomationSamples(pass["samples"].toArray(),tolerance)) {
        const auto point=p.toObject(); next.push_back({{"timeMs",point["timeMs"]},{"value",point["value"]}});
    }
    next.push_back({{"timeMs",end},{"value",after}});
    std::stable_sort(next.begin(),next.end(),[](const auto& a,const auto& b) { return a["timeMs"].toDouble()<b["timeMs"].toDouble(); });
    QJsonArray result; for (const auto& p : next) { result.append(p); } return result;
}
QString automationParamColorRole(int index, const QJsonObject& target) {
    if (target["kind"]=="mixer") { return target["param"]=="volumeDb" ? "warning" : "success"; }
    const QStringList roles{"info","secondary","primary","error"}; return roles[((index%4)+4)%4];
}
QString automationTargetKey(const QJsonObject& t) {
    const auto kind = t["kind"].toString();
    if (kind == "clip") { return kind + ':' + t["property"].toString(); }
    return kind + ':' + (kind == "device" ? t["deviceId"].toString() + ':' : QString()) + t["param"].toString();
}
QJsonObject addAutomationPoint(const QJsonArray& points, const QJsonObject& point) {
    auto clean=cleanPoint(point);
    std::vector<QJsonObject> next;
    bool replaced=false;
    for (const auto& p : points) {
        const auto old=p.toObject();
        if (!replaced && std::abs(old["timeMs"].toDouble()-clean["timeMs"].toDouble()) < .5) {
            replaced=true;
            if (old.contains("easing") && !point.contains("easing")) { clean["easing"]=old["easing"]; }
        } else { next.push_back(old); }
    }
    // Stable insertion after equal times mirrors stable Array.sort.
    const auto it=std::upper_bound(next.begin(),next.end(),clean["timeMs"].toDouble(),[](double time,const QJsonObject& p){return time<p["timeMs"].toDouble();});
    const auto index=std::distance(next.begin(),it);
    next.insert(it,clean);
    QJsonArray result; for (const auto& p : next) { result.append(p); }
    return {{"points",result},{"index",static_cast<int>(index)}};
}
QJsonArray moveAutomationPoint(QJsonArray points,int index,double time,double value) {
    if (index<0 || index>=points.size()) { return points; }
    auto p=points[index].toObject();
    const double lo=index>0?points[index-1].toObject()["timeMs"].toDouble():0;
    const double hi=index+1<points.size()?points[index+1].toObject()["timeMs"].toDouble():std::numeric_limits<double>::infinity();
    p["timeMs"]=std::min(hi,std::max(lo,time)); p["value"]=value; points[index]=p; return points;
}
QJsonArray removeAutomationPoints(const QJsonArray& points,const QJsonArray& indices) {
    const qsizetype count = points.size();
    if (count == 0 || indices.isEmpty()) { return points; }
    std::vector<std::uint8_t> removed(static_cast<std::size_t>(count), 0);
    for (const auto& entry : indices) {
        if (!entry.isDouble()) { continue; }
        const double raw = entry.toDouble();
        if (!std::isfinite(raw) || raw < 0.0 || raw >= static_cast<double>(count)) { continue; }
        const auto idx = static_cast<qsizetype>(raw);
        if (static_cast<double>(idx) == raw) { removed[static_cast<std::size_t>(idx)] = 1; }
    }
    QJsonArray out;
    for (qsizetype i = 0; i < count; ++i) {
        if (removed[static_cast<std::size_t>(i)] == 0) { out.append(points[i]); }
    }
    return out;
}
QJsonArray setAutomationPointEasing(QJsonArray points,int index,const QString& easing) {
    if (index>=0 && index<points.size()) { auto p=points[index].toObject(); p["easing"]=easing; points[index]=cleanPoint(p); }
    return points;
}
QJsonArray automationPointsInRange(const QJsonArray& points,double from,double to) {
    QJsonArray out;
    for (qsizetype i=0;i<points.size();++i) { const double time=points[i].toObject()["timeMs"].toDouble(); if (time>=from && time<=to) { out.append(static_cast<int>(i)); } }
    return out;
}
bool trackAcceptsAutomationTarget(const QJsonObject& track,const QJsonObject& target) {
    const auto kind=target["kind"].toString(),type=track["type"].toString();
    if (kind=="clip") { return type=="video" || type=="overlay"; }
    if (kind=="mixer") { return type=="audio" || type=="midi"; }
    if (target["deviceId"]=="instrument") { return type=="midi"; }
    for (const auto& effect : track["effects"].toArray()) { if (effect.toObject()["id"]==target["deviceId"]) { return true; } }
    return false;
}
QJsonValue call(const QString& name, const QJsonArray& a) {
    if (name == "automationModeOf") { return automationModeOf(a[0].toObject()); }
    if (name == "automationModePlays") { return automationModePlays(a[0].toString()); }
    if (name == "thinAutomationSamples") { return thinAutomationSamples(a[0].toArray(),a[1].toDouble()); }
    if (name == "writeAutomationPass") { return writeAutomationPass(a[0].toArray(),a[1].toObject(),a[2].toDouble(),a[3].toDouble(),a[4].toDouble()); }
    if (name == "automationParamColorRole") { return automationParamColorRole(a[0].toInt(),a[1].toObject()); }
    if (name == "automationTargetKey") { return automationTargetKey(a[0].toObject()); }
    if (name == "automationValueAt") { return automationValueAt(a[0].toArray(), a[1].toDouble(), a.size()>2?a[2].toDouble():0); }
    if (name == "addAutomationPoint") { return addAutomationPoint(a[0].toArray(), a[1].toObject()); }
    if (name == "moveAutomationPoint") { return moveAutomationPoint(a[0].toArray(), a[1].toInt(), a[2].toDouble(), a[3].toDouble()); }
    if (name == "removeAutomationPoints") { return removeAutomationPoints(a[0].toArray(), a[1].toArray()); }
    if (name == "setAutomationPointEasing") { return setAutomationPointEasing(a[0].toArray(), a[1].toInt(), a[2].toString()); }
    if (name == "automationPointsInRange") { return automationPointsInRange(a[0].toArray(), a[1].toDouble(), a[2].toDouble()); }
    if (name == "automationBreakpoints") { return automationBreakpoints(a[0].toArray(), a[1].toDouble(), a.size()>2?a[2].toObject():QJsonObject{}); }
    if (name == "trackAcceptsAutomationTarget") { return trackAcceptsAutomationTarget(a[0].toObject(), a[1].toObject()); }
    return QJsonValue::Undefined;
}
}

namespace nt::automation {
QJsonArray instrumentAutomationSpecs(const QJsonObject& instrument) {
    static const auto definitions=QJsonDocument::fromJson(
#include "InstrumentParameters.inc"
    ).object();
    const auto type=instrument["type"].toString();
    auto parameters=definitions[type].toArray();
    if (parameters.empty()) { return {}; }
    const auto pads=instrument["pads"].toArray();
    if (type=="drum") {
        QJsonArray all;
        for (int i=0;i<16;++i) {
            for (const auto& item:definitions["drumPad"].toArray()) {
                auto definition=item.toArray(); definition[0]="pad"+QString::number(i)+"."+definition[0].toString(); all.append(definition);
            }
        }
        for (const auto& item:parameters) { all.append(item); }
        parameters=all;
    }
    QJsonObject values;
    const auto copy=[&](const QString& param,const QJsonObject& source,const QString& field,double multiplier=1.) {
        if (source[field].isDouble()) { values[param]=source[field].toDouble()*multiplier; }
    };
    const auto envelope=[&](const QString& prefix,const QJsonObject& source,bool shortNames) {
        copy(prefix+(shortNames?".a":".att"),source,"attackMs",.001);
        copy(prefix+(shortNames?".d":".dec"),source,"decayMs",.001);
        copy(prefix+(shortNames?".s":".sus"),source,"sustain");
        copy(prefix+(shortNames?".r":".rel"),source,"releaseMs",.001);
    };
    if (type!="bass") { values=instrument["fableParams"].toObject(); }
    if (type=="bass") {
        copy("osc.pos",instrument,"position"); copy("sub.level",instrument,"subLevel");
        copy("flt.cut",instrument,"cutoffHz"); copy("flt.res",instrument,"resonance");
        copy("flt.drive",instrument,"drive"); copy("flt.env",instrument,"filterEnvAmount",.25);
        copy("flt.track",instrument,"keyTrack"); copy("fenv.att",instrument,"filterAttackMs",.001);
        copy("fenv.dec",instrument,"filterDecayMs",.001); envelope("aenv",instrument["ampEnv"].toObject(),false);
        copy("acc.amt",instrument,"accentAmount"); copy("slide.time",instrument,"slideMs",.001);
        if (instrument["gainDb"].isDouble()) { values["master.volume"]=.78*std::pow(10.,(instrument["gainDb"].toDouble()+6)/40.); }
        const auto extras=instrument["fableParams"].toObject();
        for (auto i=extras.begin();i!=extras.end();++i) { if (i.value().isDouble()) { values[i.key()]=i.value(); } }
    } else if (type=="wavetable") {
        for (const auto* name:{"oscA","oscB"}) {
            const auto osc=instrument[name].toObject(); const auto prefix=QString::fromLatin1(name);
            copy(prefix+".pos",osc,"position"); copy(prefix+".detune",osc,"detune");
            if (osc["level"].toDouble()>0) { copy(prefix+".level",osc,"level"); }
        }
        if (instrument["subLevel"].toDouble()>0) { copy("sub.level",instrument,"subLevel"); }
        if (instrument["noiseLevel"].toDouble()>0) { copy("noise.level",instrument,"noiseLevel"); }
        if (instrument["filterType"]!="none") {
            copy("filter.cutoff",instrument,"cutoffHz"); copy("filter.res",instrument,"resonance");
            copy("filter.drive",instrument,"drive"); copy("filter.env",instrument,"filterEnvAmount",.25);
            copy("filter.key",instrument,"keyTrack");
        }
        envelope("env1",instrument["ampEnv"].toObject(),true); envelope("env2",instrument["modEnv"].toObject(),true);
        if (instrument["gainDb"].isDouble()) { values["master.volume"]=.75*std::pow(10.,(instrument["gainDb"].toDouble()+8)/40.); }
    } else if (type=="drum") {
        for (qsizetype i=0;i<pads.size() && i<16;++i) {
            const auto pad=pads[i].toObject(); const auto prefix="pad"+QString::number(i)+".";
            for (const auto& mapping:std::initializer_list<std::pair<const char*,const char*>>{
                {"oscA.pos","position"},{"noise.level","noiseLevel"},{"noise.color","noiseColor"},{"ring.freq","ringHz"},
                {"ring.mix","ringMix"},{"aenv.curve","curve"},{"lvl","level"},{"v2l","velocityToLevel"}}) {
                copy(prefix+mapping.first,pad,QLatin1String(mapping.second));
            }
            copy(prefix+"penv.dec",pad,"pitchEnvDecayMs",.001);
            copy(prefix+"aenv.att",pad,"attackMs",.001); copy(prefix+"aenv.hold",pad,"holdMs",.001); copy(prefix+"aenv.dec",pad,"decayMs",.001);
            const auto filter=pad["filter"].toObject(); copy(prefix+"flt.cut",filter,"cutoffHz"); copy(prefix+"flt.res",filter,"resonance");
        }
        if (instrument["gainDb"].isDouble()) { values["master.volume"]=std::sqrt(std::pow(10.,instrument["gainDb"].toDouble()/20.)/1.6); }
    }
    const auto name=type=="wavetable" ? QStringLiteral("WT-1") : type=="bass" ? QStringLiteral("BL-1") : QStringLiteral("DR-1");
    QJsonArray result;
    for (const auto& item:parameters) {
        const auto definition=item.toArray(); const auto id=definition[0].toString();
        const auto section=id.section('.',0,0);
        QString group=name+" · "+section.toUpper();
        if (type=="drum" && section.startsWith("pad")) {
            const int index=section.mid(3).toInt();
            group=name+" · "+(index<pads.size() ? pads[index].toObject()["name"].toString("PAD "+QString::number(index+1)) : "PAD "+QString::number(index+1));
        }
        const double minimum=definition[1].toDouble(), maximum=definition[2].toDouble();
        const double value=values[id].isDouble() ? values[id].toDouble() : definition[3].toDouble();
        auto label=(section.startsWith("pad") ? id.section('.',1) : id).toUpper(); label.replace('.', ' ');
        result.append(QJsonObject{{"target",QJsonObject{{"kind","device"},{"deviceId","instrument"},{"param",id}}},
            {"key","device:instrument:"+id},{"label",label},{"group",group},
            {"min",minimum},{"max",maximum},{"value",std::clamp(value,minimum,maximum)},
            {"curve",definition[4].toBool()?"log":"lin"}});
    }
    return result;
}
}
