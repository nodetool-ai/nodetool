#include "edit/OpCli.h"

#include "edit/ClipOps.h"
#include "edit/EditActions.h"
#include "edit/Keymap.h"

#include <QByteArray>
#include <QCoreApplication>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonParseError>

#include <array>
#include <charconv>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <exception>
#include <limits>
#include <new>
#include <string>
#include <string_view>
#include <vector>

namespace nt::edit {

namespace {

constexpr std::size_t kDefaultMaxInputBytes = std::size_t{64} * 1024 * 1024;
constexpr std::size_t kHardMaxInputBytes = std::size_t{512} * 1024 * 1024;

// Thread affinity: caller-thread value type (local to runOpCli).
struct CliOptions {
    bool jsonl = false;
    std::size_t maxInputBytes = kDefaultMaxInputBytes;
};

[[noreturn]] void throwArgError(const char* fn, int idx, const char* expected) {
    throw OpError(std::string(fn) + ": argument " + std::to_string(idx) + " must be " + expected);
}

void requireArity(const QJsonArray& a, qsizetype minArgs, qsizetype maxArgs, const char* fn) {
    if (a.size() < minArgs || a.size() > maxArgs) {
        if (minArgs == maxArgs) {
            throw OpError(std::string(fn) + ": expected " + std::to_string(minArgs) + " arguments, got " +
                          std::to_string(a.size()));
        }
        throw OpError(std::string(fn) + ": expected " + std::to_string(minArgs) + ".." + std::to_string(maxArgs) +
                      " arguments, got " + std::to_string(a.size()));
    }
}

QJsonArray requireArray(const QJsonArray& a, int idx, const char* fn) {
    const QJsonValue v = a.at(idx);
    if (!v.isArray()) throwArgError(fn, idx, "an array");
    return v.toArray();
}

QJsonArray requireOptionalArray(const QJsonArray& a, int idx, const char* fn) {
    if (idx >= a.size()) return {};
    const QJsonValue v = a.at(idx);
    if (v.isNull() || v.isUndefined()) return {};
    if (!v.isArray()) throwArgError(fn, idx, "an array or null");
    return v.toArray();
}

QJsonObject requireObject(const QJsonArray& a, int idx, const char* fn) {
    const QJsonValue v = a.at(idx);
    if (!v.isObject()) throwArgError(fn, idx, "an object");
    return v.toObject();
}

QJsonObject requireOptionalObject(const QJsonArray& a, int idx, const char* fn) {
    if (idx >= a.size()) return {};
    const QJsonValue v = a.at(idx);
    if (v.isNull() || v.isUndefined()) return {};
    if (!v.isObject()) throwArgError(fn, idx, "an object or null");
    return v.toObject();
}

QString requireString(const QJsonArray& a, int idx, const char* fn) {
    const QJsonValue v = a.at(idx);
    if (!v.isString()) throwArgError(fn, idx, "a string");
    return v.toString();
}

QString requireOptionalString(const QJsonArray& a, int idx, const char* fn) {
    if (idx >= a.size()) return {};
    const QJsonValue v = a.at(idx);
    if (v.isNull() || v.isUndefined()) return {};
    if (!v.isString()) throwArgError(fn, idx, "a string or null");
    return v.toString();
}

double requireNumber(const QJsonArray& a, int idx, const char* fn) {
    const QJsonValue v = a.at(idx);
    if (!v.isDouble()) throwArgError(fn, idx, "a number");
    return v.toDouble();
}

// A number, or the string form native-ops.ts sends for NaN and the infinities.
double requireNumberArg(const QJsonArray& a, int idx, const char* fn) {
    const QJsonValue v = a.at(idx);
    if (v.isDouble()) return v.toDouble();
    if (v.isString()) {
        const QString s = v.toString();
        if (s == u"Infinity") return std::numeric_limits<double>::infinity();
        if (s == u"-Infinity") return -std::numeric_limits<double>::infinity();
        if (s == u"NaN") return std::numeric_limits<double>::quiet_NaN();
    }
    throwArgError(fn, idx, "a number");
}

std::optional<double> requireOptionalNumber(const QJsonArray& a, int idx, const char* fn) {
    if (idx >= a.size()) return std::nullopt;
    const QJsonValue v = a.at(idx);
    if (v.isNull() || v.isUndefined()) return std::nullopt;
    if (!v.isDouble()) throwArgError(fn, idx, "a number or null");
    return v.toDouble();
}

std::optional<double> optionalNumber(const QJsonValue& v) {
    return v.isDouble() ? std::optional<double>(v.toDouble()) : std::nullopt;
}

ClipList clipsFromArray(const QJsonArray& arr, const char* fn, int idx) {
    ClipList out;
    out.reserve(static_cast<std::size_t>(arr.size()));
    for (const QJsonValue& c : arr) {
        if (!c.isObject()) throwArgError(fn, idx, "an array of clip objects");
        out.push_back(c.toObject());
    }
    return out;
}

ClipList clipsFrom(const QJsonValue& v) {
    ClipList out;
    const QJsonArray arr = v.toArray();
    out.reserve(static_cast<std::size_t>(arr.size()));
    for (const QJsonValue& c : arr) out.push_back(c.toObject());
    return out;
}

QJsonArray clipsJson(const ClipList& clips) {
    QJsonArray out;
    for (const auto& c : clips) out.append(c);
    return out;
}

QStringList stringsFromArray(const QJsonArray& arr, const char* fn, int idx) {
    QStringList out;
    out.reserve(arr.size());
    for (const QJsonValue& id : arr) {
        if (!id.isString()) throwArgError(fn, idx, "an array of strings");
        out.append(id.toString());
    }
    return out;
}

IdSet idsFromArray(const QJsonArray& arr, const char* fn, int idx) {
    IdSet out;
    for (const QJsonValue& id : arr) {
        if (!id.isString()) throwArgError(fn, idx, "an array of string ids");
        out.insert(id.toString());
    }
    return out;
}

IdSet idsFrom(const QJsonValue& v) {
    IdSet out;
    for (const QJsonValue& id : v.toArray()) out.insert(id.toString());
    return out;
}

RippleOptions optionsFrom(const QJsonObject& o) {
    RippleOptions options;
    options.lockedTrackIds = idsFrom(o.value(u"lockedTrackIds"));
    options.lockedClipIds = idsFrom(o.value(u"lockedClipIds"));
    options.followLinks = o.value(u"followLinks").toBool(true);
    return options;
}

std::vector<double> numbersFromArray(const QJsonArray& arr, const char* fn, int idx) {
    std::vector<double> out;
    out.reserve(static_cast<std::size_t>(arr.size()));
    for (const QJsonValue& n : arr) {
        if (!n.isDouble()) throwArgError(fn, idx, "an array of numbers");
        out.push_back(n.toDouble());
    }
    return out;
}

// A source-duration callback from a {clipId: durationMs} map.
SourceDurationFor sourceMapFrom(const QJsonObject& map) {
    return [map](const QJsonObject& clip) -> std::optional<double> {
        const QJsonValue d = map.value(clipId(clip));
        return d.isDouble() ? std::optional<double>(d.toDouble()) : std::nullopt;
    };
}

QJsonValue call(const QString& fn, const QJsonArray& a) {
    if (fn == u"rateStretchClips") {
        requireArity(a, 5, 5, "rateStretchClips");
        return clipsJson(rateStretchClips(
            clipsFromArray(requireArray(a, 0, "rateStretchClips"), "rateStretchClips", 0),
            idsFromArray(requireArray(a, 1, "rateStretchClips"), "rateStretchClips", 1),
            requireString(a, 2, "rateStretchClips"), requireString(a, 3, "rateStretchClips"),
            requireNumber(a, 4, "rateStretchClips")));
    }
    if (fn == u"slideDeltaLimit") {
        requireArity(a, 3, 4, "slideDeltaLimit");
        return slideDeltaLimit(
            clipsFromArray(requireArray(a, 0, "slideDeltaLimit"), "slideDeltaLimit", 0),
            idsFromArray(requireArray(a, 1, "slideDeltaLimit"), "slideDeltaLimit", 1),
            requireNumber(a, 2, "slideDeltaLimit"),
            sourceMapFrom(requireOptionalObject(a, 3, "slideDeltaLimit")));
    }
    if (fn == u"slideClips") {
        requireArity(a, 3, 4, "slideClips");
        return clipsJson(slideClips(
            clipsFromArray(requireArray(a, 0, "slideClips"), "slideClips", 0),
            idsFromArray(requireArray(a, 1, "slideClips"), "slideClips", 1),
            requireNumber(a, 2, "slideClips"),
            sourceMapFrom(requireOptionalObject(a, 3, "slideClips"))));
    }
    if (fn == u"slipSourceWindow") {
        requireArity(a, 2, 3, "slipSourceWindow");
        return slipSourceWindow(requireObject(a, 0, "slipSourceWindow"),
                                requireNumberArg(a, 1, "slipSourceWindow"),
                                requireOptionalNumber(a, 2, "slipSourceWindow"));
    }
    if (fn == u"trackSelectIds") {
        requireArity(a, 3, 4, "trackSelectIds");
        return QJsonArray::fromStringList(trackSelectIds(
            clipsFromArray(requireArray(a, 0, "trackSelectIds"), "trackSelectIds", 0),
            requireNumber(a, 1, "trackSelectIds"), requireString(a, 2, "trackSelectIds"),
            requireOptionalString(a, 3, "trackSelectIds")));
    }
    if (fn == u"trimClip") {
        requireArity(a, 3, 4, "trimClip");
        return trimClip(requireObject(a, 0, "trimClip"), requireString(a, 1, "trimClip"),
                        requireNumberArg(a, 2, "trimClip"), requireOptionalNumber(a, 3, "trimClip"));
    }
    if (fn == u"splitClip") {
        requireArity(a, 2, 2, "splitClip");
        const auto [l, r] = splitClip(requireObject(a, 0, "splitClip"), requireNumberArg(a, 1, "splitClip"));
        return QJsonArray{l, r};
    }
    if (fn == u"planShift") {
        requireArity(a, 3, 5, "planShift");
        const auto out = planShift(
            clipsFromArray(requireArray(a, 0, "planShift"), "planShift", 0),
            requireNumberArg(a, 1, "planShift"), requireNumberArg(a, 2, "planShift"),
            idsFromArray(requireOptionalArray(a, 3, "planShift"), "planShift", 3),
            optionsFrom(requireOptionalObject(a, 4, "planShift")));
        return out ? QJsonValue(clipsJson(*out)) : QJsonValue(QJsonValue::Null);
    }
    if (fn == u"shiftClipsFrom") {
        requireArity(a, 3, 5, "shiftClipsFrom");
        return clipsJson(shiftClipsFrom(
            clipsFromArray(requireArray(a, 0, "shiftClipsFrom"), "shiftClipsFrom", 0),
            requireNumberArg(a, 1, "shiftClipsFrom"), requireNumberArg(a, 2, "shiftClipsFrom"),
            idsFromArray(requireOptionalArray(a, 3, "shiftClipsFrom"), "shiftClipsFrom", 3),
            optionsFrom(requireOptionalObject(a, 4, "shiftClipsFrom"))));
    }
    if (fn == u"rippleTrim") {
        requireArity(a, 4, 5, "rippleTrim");
        const QJsonObject optObj = requireOptionalObject(a, 4, "rippleTrim");
        return clipsJson(rippleTrim(
            clipsFromArray(requireArray(a, 0, "rippleTrim"), "rippleTrim", 0),
            requireString(a, 1, "rippleTrim"), requireString(a, 2, "rippleTrim"),
            requireNumberArg(a, 3, "rippleTrim"), optionsFrom(optObj),
            optionalNumber(optObj.value(u"maxSourceDurationMs"))));
    }
    if (fn == u"findRollNeighbour") {
        requireArity(a, 3, 3, "findRollNeighbour");
        const ClipList clips = clipsFromArray(requireArray(a, 0, "findRollNeighbour"), "findRollNeighbour", 0);
        const int i = findRollNeighbour(clips, requireObject(a, 1, "findRollNeighbour"),
                                        requireString(a, 2, "findRollNeighbour"));
        return i < 0 ? QJsonValue(QJsonValue::Null) : QJsonValue(clips[static_cast<std::size_t>(i)]);
    }
    if (fn == u"rollEdit") {
        requireArity(a, 4, 5, "rollEdit");
        const QJsonObject optObj = requireOptionalObject(a, 4, "rollEdit");
        return clipsJson(rollEdit(
            clipsFromArray(requireArray(a, 0, "rollEdit"), "rollEdit", 0),
            requireString(a, 1, "rollEdit"), requireString(a, 2, "rollEdit"),
            requireNumberArg(a, 3, "rollEdit"), optObj.value(u"followLinks").toBool(true)));
    }
    if (fn == u"rippleDelete") {
        requireArity(a, 2, 3, "rippleDelete");
        return clipsJson(rippleDelete(
            clipsFromArray(requireArray(a, 0, "rippleDelete"), "rippleDelete", 0),
            idsFromArray(requireArray(a, 1, "rippleDelete"), "rippleDelete", 1),
            optionsFrom(requireOptionalObject(a, 2, "rippleDelete"))));
    }
    if (fn == u"findGap") {
        requireArity(a, 3, 3, "findGap");
        const auto gap = findGap(
            clipsFromArray(requireArray(a, 0, "findGap"), "findGap", 0),
            requireString(a, 1, "findGap"), requireNumber(a, 2, "findGap"));
        return gap ? QJsonValue(QJsonObject{{QStringLiteral("startMs"), gap->startMs},
                                            {QStringLiteral("endMs"), gap->endMs}})
                   : QJsonValue(QJsonValue::Null);
    }
    if (fn == u"closeGap") {
        requireArity(a, 3, 4, "closeGap");
        return clipsJson(closeGap(
            clipsFromArray(requireArray(a, 0, "closeGap"), "closeGap", 0),
            requireString(a, 1, "closeGap"), requireNumber(a, 2, "closeGap"),
            optionsFrom(requireOptionalObject(a, 3, "closeGap"))));
    }
    if (fn == u"resolveOverwrite") {
        requireArity(a, 2, 3, "resolveOverwrite");
        return clipsJson(resolveOverwrite(
            clipsFromArray(requireArray(a, 0, "resolveOverwrite"), "resolveOverwrite", 0),
            idsFromArray(requireArray(a, 1, "resolveOverwrite"), "resolveOverwrite", 1),
            optionsFrom(requireOptionalObject(a, 2, "resolveOverwrite"))));
    }
    if (fn == u"resolveInsert") {
        requireArity(a, 2, 3, "resolveInsert");
        return clipsJson(resolveInsert(
            clipsFromArray(requireArray(a, 0, "resolveInsert"), "resolveInsert", 0),
            idsFromArray(requireArray(a, 1, "resolveInsert"), "resolveInsert", 1),
            optionsFrom(requireOptionalObject(a, 2, "resolveInsert"))));
    }
    if (fn == u"resolveDrop") {
        requireArity(a, 3, 4, "resolveDrop");
        return clipsJson(resolveDrop(
            clipsFromArray(requireArray(a, 0, "resolveDrop"), "resolveDrop", 0),
            idsFromArray(requireArray(a, 1, "resolveDrop"), "resolveDrop", 1),
            requireString(a, 2, "resolveDrop"),
            optionsFrom(requireOptionalObject(a, 3, "resolveDrop"))));
    }
    if (fn == u"snap") {
        requireArity(a, 4, 4, "snap");
        return snap(requireNumber(a, 0, "snap"),
                    numbersFromArray(requireArray(a, 1, "snap"), "snap", 1),
                    requireNumber(a, 2, "snap"), requireNumber(a, 3, "snap"));
    }
    if (fn == u"resolveSnap") {
        requireArity(a, 4, 4, "resolveSnap");
        const SnapResolution r = resolveSnap(
            requireNumber(a, 0, "resolveSnap"),
            numbersFromArray(requireArray(a, 1, "resolveSnap"), "resolveSnap", 1),
            requireNumber(a, 2, "resolveSnap"), requireNumber(a, 3, "resolveSnap"));
        return QJsonObject{{QStringLiteral("value"), r.value},
                           {QStringLiteral("snapped"), r.snapped},
                           {QStringLiteral("distanceMs"), r.distanceMs},
                           {QStringLiteral("distancePx"), r.distancePx}};
    }
    if (fn == u"buildSnapPoints") {
        requireArity(a, 1, 1, "buildSnapPoints");
        const QJsonObject s = requireObject(a, 0, "buildSnapPoints");
        const ClipList clips = clipsFrom(s.value(u"clips"));
        SnapPointSource source;
        if (s.contains(u"clips")) source.clips = &clips;
        for (const QJsonValue& m : s.value(u"markers").toArray()) {
            source.markers.push_back(m.toObject().value(u"timeMs").toDouble());
        }
        source.playheadMs = optionalNumber(s.value(u"playheadMs"));
        source.tickIntervalMs = s.value(u"tickIntervalMs").toDouble(0);
        source.maxTimeMs = s.value(u"maxTimeMs").toDouble(0);
        source.excludeClipIds = idsFrom(s.value(u"excludeClipIds"));
        QJsonArray out;
        for (double t : buildSnapPoints(source)) out.append(t);
        return out;
    }
    if (fn == u"storeAction") {
        // args: [{clips, tracks:[{id,type,locked}], linkedSelection}, action, ...params]
        requireArity(a, 2, 6, "storeAction");
        const QJsonObject state = requireObject(a, 0, "storeAction");
        const QString action = requireString(a, 1, "storeAction");
        EditDoc doc;
        if (state.contains(u"clips") && !state.value(u"clips").isArray()) {
            throw OpError("storeAction: state.clips must be an array");
        }
        doc.clips = clipsFrom(state.value(u"clips"));
        if (state.contains(u"tracks") && !state.value(u"tracks").isArray()) {
            throw OpError("storeAction: state.tracks must be an array");
        }
        for (const QJsonValue& t : state.value(u"tracks").toArray()) {
            const QJsonObject o = t.toObject();
            doc.tracks.push_back({o.value(u"id").toString(), o.value(u"type").toString(), o.value(u"locked").toBool()});
        }
        const bool linked = state.value(u"linkedSelection").toBool(true);
        if (action == u"moveClip") {
            requireArity(a, 4, 5, "storeAction:moveClip");
            return clipsJson(moveClip(doc, requireString(a, 2, "storeAction:moveClip"),
                                      requireNumber(a, 3, "storeAction:moveClip"),
                                      requireOptionalString(a, 4, "storeAction:moveClip"), linked));
        }
        if (action == u"moveSelectedClips") {
            requireArity(a, 5, 6, "storeAction:moveSelectedClips");
            return clipsJson(moveSelectedClips(
                doc, requireString(a, 2, "storeAction:moveSelectedClips"),
                stringsFromArray(requireArray(a, 3, "storeAction:moveSelectedClips"), "storeAction:moveSelectedClips", 3),
                requireNumber(a, 4, "storeAction:moveSelectedClips"),
                requireOptionalString(a, 5, "storeAction:moveSelectedClips"), linked));
        }
        if (action == u"trimClipStart") {
            requireArity(a, 4, 4, "storeAction:trimClipStart");
            return clipsJson(trimClipStart(doc, requireString(a, 2, "storeAction:trimClipStart"),
                                           requireNumber(a, 3, "storeAction:trimClipStart"), linked));
        }
        if (action == u"trimClipEnd") {
            requireArity(a, 4, 5, "storeAction:trimClipEnd");
            return clipsJson(trimClipEnd(doc, requireString(a, 2, "storeAction:trimClipEnd"),
                                         requireNumber(a, 3, "storeAction:trimClipEnd"),
                                         requireOptionalNumber(a, 4, "storeAction:trimClipEnd"), linked));
        }
        if (action == u"rippleTrimClipStart") {
            requireArity(a, 4, 4, "storeAction:rippleTrimClipStart");
            return clipsJson(rippleTrimClipStart(doc, requireString(a, 2, "storeAction:rippleTrimClipStart"),
                                                 requireNumber(a, 3, "storeAction:rippleTrimClipStart"), linked));
        }
        if (action == u"rippleTrimClipEnd") {
            requireArity(a, 4, 5, "storeAction:rippleTrimClipEnd");
            return clipsJson(rippleTrimClipEnd(doc, requireString(a, 2, "storeAction:rippleTrimClipEnd"),
                                               requireNumber(a, 3, "storeAction:rippleTrimClipEnd"),
                                               requireOptionalNumber(a, 4, "storeAction:rippleTrimClipEnd"), linked));
        }
        if (action == u"rollClipEdge") {
            requireArity(a, 5, 6, "storeAction:rollClipEdge");
            return clipsJson(rollClipEdge(doc, requireString(a, 2, "storeAction:rollClipEdge"),
                                          requireString(a, 3, "storeAction:rollClipEdge"),
                                          requireNumber(a, 4, "storeAction:rollClipEdge"),
                                          requireOptionalNumber(a, 5, "storeAction:rollClipEdge"), linked));
        }
        if (action == u"deleteSelected") {
            requireArity(a, 3, 3, "storeAction:deleteSelected");
            return clipsJson(deleteSelected(
                doc, idsFromArray(requireArray(a, 2, "storeAction:deleteSelected"), "storeAction:deleteSelected", 2)));
        }
        if (action == u"rippleDeleteSelected") {
            requireArity(a, 3, 3, "storeAction:rippleDeleteSelected");
            return clipsJson(rippleDeleteSelected(
                doc, idsFromArray(requireArray(a, 2, "storeAction:rippleDeleteSelected"),
                                  "storeAction:rippleDeleteSelected", 2)));
        }
        if (action == u"splitClipAtTime") {
            requireArity(a, 4, 4, "storeAction:splitClipAtTime");
            return clipsJson(splitClipAtTime(doc, requireString(a, 2, "storeAction:splitClipAtTime"),
                                             requireNumber(a, 3, "storeAction:splitClipAtTime")));
        }
        if (action == u"splitSelectedAtPlayhead") {
            requireArity(a, 4, 4, "storeAction:splitSelectedAtPlayhead");
            const SplitResult r = splitSelectedAtPlayhead(
                doc, requireNumber(a, 2, "storeAction:splitSelectedAtPlayhead"),
                stringsFromArray(requireArray(a, 3, "storeAction:splitSelectedAtPlayhead"),
                                 "storeAction:splitSelectedAtPlayhead", 3));
            return QJsonObject{{QStringLiteral("clips"), clipsJson(r.clips)},
                               {QStringLiteral("rightHalfIds"), QJsonArray::fromStringList(r.rightHalfIds)}};
        }
        if (action == u"resolveDrop") {
            requireArity(a, 4, 4, "storeAction:resolveDrop");
            return clipsJson(resolveDropAction(
                doc, idsFromArray(requireArray(a, 2, "storeAction:resolveDrop"), "storeAction:resolveDrop", 2),
                requireString(a, 3, "storeAction:resolveDrop")));
        }
        if (action == u"rateStretchClip") {
            requireArity(a, 5, 5, "storeAction:rateStretchClip");
            return clipsJson(rateStretchClip(doc, requireString(a, 2, "storeAction:rateStretchClip"),
                                             requireString(a, 3, "storeAction:rateStretchClip"),
                                             requireNumber(a, 4, "storeAction:rateStretchClip"), linked));
        }
        if (action == u"slideClip") {
            requireArity(a, 4, 5, "storeAction:slideClip");
            return clipsJson(slideClip(doc, requireString(a, 2, "storeAction:slideClip"),
                                       requireNumber(a, 3, "storeAction:slideClip"), linked,
                                       sourceMapFrom(requireOptionalObject(a, 4, "storeAction:slideClip"))));
        }
        if (action == u"planSlip") {
            requireArity(a, 4, 5, "storeAction:planSlip");
            const QString targetId = requireString(a, 2, "storeAction:planSlip");
            QJsonObject clip;
            for (const auto& c : doc.clips) {
                if (clipId(c) == targetId) clip = c;
            }
            const auto patches = planSlip(doc, clip, requireNumber(a, 3, "storeAction:planSlip"),
                                          requireOptionalNumber(a, 4, "storeAction:planSlip"), linked);
            if (!patches) return QJsonValue(QJsonValue::Null);
            QJsonArray out;
            for (const auto& p : *patches) {
                out.append(QJsonObject{{QStringLiteral("id"), p.id}, {QStringLiteral("patch"), p.patch}});
            }
            return out;
        }
        throw OpError(("unknown store action: " + action).toStdString());
    }
    if (fn == u"resolveTimelineActions") {
        // args: [[event, ...], preset] -> [action or null, ...]
        requireArity(a, 2, 2, "resolveTimelineActions");
        const QJsonArray events = requireArray(a, 0, "resolveTimelineActions");
        const QString preset = requireString(a, 1, "resolveTimelineActions");
        QJsonArray out;
        for (const QJsonValue& v : events) {
            if (!v.isObject()) throwArgError("resolveTimelineActions", 0, "an array of event objects");
            const QJsonObject e = v.toObject();
            KeyEventLike ev;
            ev.key = e.value(u"key").toString();
            ev.code = e.value(u"code").toString();
            ev.ctrlKey = e.value(u"ctrlKey").toBool();
            ev.metaKey = e.value(u"metaKey").toBool();
            ev.shiftKey = e.value(u"shiftKey").toBool();
            ev.altKey = e.value(u"altKey").toBool();
            const QString action = resolveWebTimelineAction(ev, preset);
            out.append(action.isEmpty() ? QJsonValue(QJsonValue::Null) : QJsonValue(action));
        }
        return out;
    }
    throw OpError(("unknown op function: " + fn).toStdString());
}

bool parseSizeValue(std::string_view text, std::size_t& out) {
    if (text.empty()) return false;
    std::uint64_t parsed = 0;
    const auto [ptr, ec] = std::from_chars(text.data(), text.data() + text.size(), parsed);
    if (ec != std::errc{} || ptr != text.data() + text.size() || parsed == 0 || parsed > kHardMaxInputBytes) {
        return false;
    }
    out = static_cast<std::size_t>(parsed);
    return true;
}

bool parseCliOptions(int argc, char** argv, CliOptions& opts) {
    if (const char* envLimit = std::getenv("NT_TIMELINE_OPS_MAX_INPUT_BYTES"); envLimit && *envLimit != '\0') {
        if (!parseSizeValue(envLimit, opts.maxInputBytes)) {
            std::fprintf(stderr, "error: invalid NT_TIMELINE_OPS_MAX_INPUT_BYTES value\n");
            return false;
        }
    }
    for (int i = 1; i < argc; ++i) {
        const std::string_view arg = argv[i] ? std::string_view(argv[i]) : std::string_view();
        if (arg == "--jsonl") {
            opts.jsonl = true;
        } else if (arg == "--max-input-bytes") {
            if (i + 1 >= argc || !argv[i + 1] || !parseSizeValue(argv[i + 1], opts.maxInputBytes)) {
                std::fprintf(stderr, "error: --max-input-bytes requires an integer in 1..%zu\n", kHardMaxInputBytes);
                return false;
            }
            ++i;
        } else {
            std::fprintf(stderr, "error: unexpected argument: %.*s\nusage: timeline-ops [--jsonl] [--max-input-bytes N]\n",
                         static_cast<int>(arg.size()), arg.data());
            return false;
        }
    }
    return true;
}

bool writeJsonLine(const QJsonObject& response) {
    const QByteArray out = QJsonDocument(response).toJson(QJsonDocument::Compact);
    const auto size = static_cast<std::size_t>(out.size());
    if (size > 0 && std::fwrite(out.constData(), 1, size, stdout) != size) {
        return false;
    }
    if (std::fputc('\n', stdout) == EOF) {
        return false;
    }
    if (std::fflush(stdout) != 0 || std::ferror(stdout) != 0) {
        return false;
    }
    return true;
}

int dispatchRequestBytes(QByteArray& raw) {
    QJsonParseError parseError{};
    const QJsonDocument doc = QJsonDocument::fromJson(raw, &parseError);
    // Release raw input bytes immediately after parsing to reduce peak RSS.
    raw.clear();
    raw.squeeze();
    if (parseError.error != QJsonParseError::NoError) {
        std::fprintf(stderr, "error: invalid JSON input: %s\n", qPrintable(parseError.errorString()));
        return 2;
    }
    if (!doc.isObject()) {
        std::fprintf(stderr, "error: request JSON must be an object\n");
        return 2;
    }
    const QJsonObject request = doc.object();
    const bool isBatch = request.contains(u"calls");
    if (isBatch) {
        if (!request.value(u"calls").isArray()) {
            std::fprintf(stderr, "error: request field 'calls' must be an array\n");
            return 2;
        }
        const QJsonArray calls = request.value(u"calls").toArray();
        for (const QJsonValue& item : calls) {
            if (!item.isObject()) {
                std::fprintf(stderr, "error: each entry in 'calls' must be an object\n");
                return 2;
            }
            const QJsonObject entry = item.toObject();
            if (!entry.value(u"fn").isString() || !entry.value(u"args").isArray()) {
                std::fprintf(stderr, "error: each entry in 'calls' requires string 'fn' and array 'args'\n");
                return 2;
            }
        }
        QJsonObject response;
        try {
            QJsonArray results;
            for (const QJsonValue& item : calls) {
                const QJsonObject entry = item.toObject();
                results.append(call(entry.value(u"fn").toString(), entry.value(u"args").toArray()));
            }
            response.insert(QStringLiteral("result"), results);
        } catch (const std::exception& e) {
            response.insert(QStringLiteral("error"), QString::fromUtf8(e.what()));
        }
        if (!writeJsonLine(response)) {
            std::fprintf(stderr, "error: failed writing stdout\n");
            return 3;
        }
        return 0;
    }

    if (!request.value(u"fn").isString() || !request.value(u"args").isArray()) {
        std::fprintf(stderr, "error: request requires string 'fn' and array 'args' (or array 'calls')\n");
        return 2;
    }

    QJsonObject response;
    try {
        response.insert(QStringLiteral("result"),
                        call(request.value(u"fn").toString(), request.value(u"args").toArray()));
    } catch (const std::exception& e) {
        response.insert(QStringLiteral("error"), QString::fromUtf8(e.what()));
    }
    if (!writeJsonLine(response)) {
        std::fprintf(stderr, "error: failed writing stdout\n");
        return 3;
    }
    return 0;
}

int runSingleRequest(std::size_t maxInputBytes) {
    QByteArray raw;
    std::array<char, 65536> chunk{};
    for (;;) {
        const std::size_t n = std::fread(chunk.data(), 1, chunk.size(), stdin);
        if (n > 0) {
            if (static_cast<std::size_t>(raw.size()) + n > maxInputBytes) {
                std::fprintf(stderr, "error: stdin exceeds maximum input size (%zu bytes)\n", maxInputBytes);
                return 2;
            }
            raw.append(chunk.data(), static_cast<qsizetype>(n));
        }
        if (n < chunk.size()) {
            if (std::ferror(stdin) != 0) {
                std::fprintf(stderr, "error: failed reading stdin\n");
                return 2;
            }
            break;
        }
    }
    if (raw.trimmed().isEmpty()) {
        std::fprintf(stderr, "error: empty stdin\n");
        return 2;
    }
    return dispatchRequestBytes(raw);
}

int runJsonlLoop(std::size_t maxInputBytes) {
    QByteArray line;
    for (;;) {
        const int ch = std::fgetc(stdin);
        if (ch == EOF) {
            if (std::ferror(stdin) != 0) {
                std::fprintf(stderr, "error: failed reading stdin\n");
                return 2;
            }
            break;
        }
        if (ch == '\n') {
            if (!line.trimmed().isEmpty()) {
                const int rc = dispatchRequestBytes(line);
                if (rc != 0) return rc;
            } else {
                line.clear();
            }
            continue;
        }
        if (static_cast<std::size_t>(line.size()) >= maxInputBytes) {
            std::fprintf(stderr, "error: input line exceeds maximum size (%zu bytes)\n", maxInputBytes);
            return 2;
        }
        line.append(static_cast<char>(ch));
    }
    if (!line.trimmed().isEmpty()) {
        return dispatchRequestBytes(line);
    }
    return 0;
}

}  // namespace

int runOpCli(int argc, char** argv) {
    try {
        CliOptions opts;
        if (!parseCliOptions(argc, argv, opts)) {
            return 2;
        }
        return opts.jsonl ? runJsonlLoop(opts.maxInputBytes) : runSingleRequest(opts.maxInputBytes);
    } catch (const std::bad_alloc&) {
        std::fprintf(stderr, "error: out of memory\n");
        return 2;
    } catch (const std::exception& e) {
        std::fprintf(stderr, "error: unhandled exception: %s\n", e.what());
        return 2;
    }
}

}  // namespace nt::edit

int main(int argc, char** argv) {
    int qtArgc = argc > 0 ? 1 : 0;
    std::array<char*, 2> qtArgv{argc > 0 ? argv[0] : nullptr, nullptr};
    QCoreApplication app(qtArgc, qtArgv.data());
    return nt::edit::runOpCli(argc, argv);
}
