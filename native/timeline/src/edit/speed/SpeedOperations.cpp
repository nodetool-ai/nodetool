#include "SpeedOperations.h"
#include "edit/EditActions.h"
#include "edit/ClipChromeEdits.h"
#include "edit/TypedEdits.h"
#include <QHash>
#include <QJsonArray>
#include <algorithm>
#include <cmath>
#include <limits>

namespace nt::speed {
namespace {
using namespace nt::edit;
EditDoc editDoc(const QJsonObject& raw) {
    EditDoc doc;
    for (const auto& c : raw.value("clips").toArray()) {
        doc.clips.push_back(c.toObject());
    }
    for (const auto& t : raw.value("tracks").toArray()) {
        const auto track = t.toObject();
        doc.tracks.push_back(
            {track.value("id").toString(), track.value("type").toString(), track.value("locked").toBool()});
    }
    return doc;
}
struct HelperDoc {
    EditDoc document;
    QString emptyLink;
};
HelperDoc forHelpers(const EditDoc& doc) {
    HelperDoc result{doc, {}};
    const bool hasEmptyLink = std::any_of(doc.clips.begin(), doc.clips.end(), [](const auto& c) {
        return c.value("linkId").isString() && c.value("linkId").toString().isEmpty();
    });
    if (!hasEmptyLink) {
        return result;
    }
    // ClipOps uses an empty QString for "no link". Give a defined empty link
    // a distinct internal name, then restore it before writing the document.
    IdSet usedLinks;
    for (const auto& c : doc.clips) {
        usedLinks.insert(clipLinkId(c));
    }
    result.emptyLink = "__nt_speed_empty_link__";
    while (usedLinks.count(result.emptyLink)) {
        result.emptyLink += '_';
    }
    for (auto& c : result.document.clips) {
        if (c.value("linkId").isString() && c.value("linkId").toString().isEmpty()) {
            c.insert("linkId", result.emptyLink);
        }
    }
    return result;
}
QJsonObject withClips(QJsonObject raw, const ClipList& clips) {
    QJsonArray result;
    for (const auto& c : clips) {
        result.append(c);
    }
    raw.insert("clips", result);
    return raw;
}
bool remapped(const QJsonObject& clip) {
    return !clip.value("timeRemap").toObject().value("keyframes").toArray().isEmpty();
}
double numberOr(const QJsonObject& object, const QString& key, double fallback) {
    return object.value(key).isDouble() ? object.value(key).toDouble() : fallback;
}
ClipList retime(const ClipList& base, const ClipList& members, const IdSet& ids, double speed) {
    struct Planned {
        QJsonObject clip;
        double rate;
        double target;
    };
    std::vector<Planned> planned;
    double overflow = 0;
    // One index of track starts avoids rescanning a long timeline for each selected clip.
    QHash<QString, std::vector<double>> starts;
    for (const auto& c : base) {
        if (!ids.count(clipId(c))) {
            starts[clipTrackId(c)].push_back(clipStartMs(c));
        }
    }
    for (auto it = starts.begin(); it != starts.end(); ++it) {
        std::sort(it->begin(), it->end());
    }
    for (const auto& m : members) {
        auto probe = m;
        probe.insert("speedMultiplier", speed);
        const double rate = sourceRate(probe);
        const double target = clipDurationMs(m) * sourceRate(m) / rate;
        double nextStart = std::numeric_limits<double>::infinity();
        const auto track = starts.constFind(clipTrackId(m));
        if (track != starts.cend()) {
            const auto next = std::upper_bound(track->begin(), track->end(), clipStartMs(m));
            if (next != track->end()) {
                nextStart = *next;
            }
        }
        const double allowed = std::max(clipDurationMs(m), nextStart - clipStartMs(m));
        overflow = std::max(overflow, target - allowed);
        planned.push_back({m, rate, target});
    }
    QHash<QString, QJsonObject> next;
    for (const auto& p : planned) {
        auto clip = p.clip;
        const double duration = std::max(1.0, p.target - overflow);
        clip.insert("speedMultiplier", speed);
        clip.insert("durationMs", duration);
        if (overflow > 0 && clip.contains("outPointMs")) {
            clip.insert("outPointMs", numberOr(clip, "inPointMs", 0) + duration * p.rate);
        }
        if (clip.value("caption").isObject()) {
            clip.insert("caption", retimeCaption(clip.value("caption").toObject(), 0, sourceRate(p.clip) / p.rate));
        }
        next.insert(clipId(clip), clip);
    }
    auto result = base;
    for (auto& c : result) {
        const auto found = next.constFind(clipId(c));
        if (found != next.cend()) {
            c = *found;
        }
    }
    return result;
}
IdSet idSet(const QJsonArray& array) {
    IdSet ids;
    for (const auto& id : array) {
        ids.insert(id.toString());
    }
    return ids;
}
} // namespace
QJsonObject retimeClipSpeed(QJsonObject raw, const QJsonObject& payload) {
    const double speed = payload.value("speedMultiplier").toDouble();
    if (!std::isfinite(speed) || speed <= 0) {
        return raw;
    }
    const auto doc = editDoc(raw);
    const auto ids = idSet(payload.value("clipIds").toArray());
    ClipList members;
    for (const auto& c : doc.clips) {
        if (!ids.count(clipId(c))) {
            continue;
        }
        if (isGroupClip(c) || remapped(c)) {
            return raw;
        }
        members.push_back(c);
    }
    return withClips(raw, retime(doc.clips, members, ids, speed));
}
QJsonObject setClipSpeed(QJsonObject raw, const QJsonObject& payload) {
    const double speed = payload.value("speedMultiplier").toDouble();
    if (!std::isfinite(speed) || speed <= 0) {
        return raw;
    }
    const auto doc = editDoc(raw);
    const auto helpers = forHelpers(doc);
    const auto id = payload.value("clipId").toString();
    const auto primary =
        std::find_if(doc.clips.begin(), doc.clips.end(), [&](const auto& c) { return clipId(c) == id; });
    const bool linked = payload.value("linked").toBool(raw.value("linkedSelection").toBool(true));
    if (primary == doc.clips.end() || isGroupClip(*primary) ||
        !editableUserTargets(helpers.document, {id}, linked, false).count(id)) {
        return raw;
    }
    ClipList members;
    IdSet ids;
    for (const auto& c : doc.clips) {
        if (clipId(c) == id || (linked && primary->contains("linkId") && c.contains("linkId") &&
                                c.value("linkId") == primary->value("linkId"))) {
            if (remapped(c)) {
                return raw;
            }
            members.push_back(c);
            ids.insert(clipId(c));
        }
    }
    auto base = doc.clips;
    if (payload.value("ripple").toBool()) {
        double growth = -std::numeric_limits<double>::infinity();
        double from = -std::numeric_limits<double>::infinity();
        IdSet editedTracks;
        for (const auto& m : members) {
            auto probe = m;
            probe.insert("speedMultiplier", speed);
            growth = std::max(growth, clipDurationMs(m) * sourceRate(m) / sourceRate(probe) - clipDurationMs(m));
            from = std::max(from, clipEndMs(m));
            editedTracks.insert(clipTrackId(m));
        }
        RippleOptions options;
        options.lockedTrackIds = lockedTrackIds(helpers.document);
        const auto off =
            idSet(payload.value("syncLockOffTrackIds").isArray() ? payload.value("syncLockOffTrackIds").toArray()
                                                                 : raw.value("syncLockOffTrackIds").toArray());
        for (const auto& track : off) {
            if (!editedTracks.count(track)) {
                options.lockedTrackIds.insert(track);
            }
        }
        options.lockedClipIds = lockedUserTargetIds(helpers.document);
        const auto shifted = planShift(helpers.document.clips, from, growth, ids, options);
        if (!shifted) {
            return raw;
        }
        base = *shifted;
        if (!helpers.emptyLink.isEmpty()) {
            for (auto& c : base) {
                if (clipLinkId(c) == helpers.emptyLink) {
                    c.insert("linkId", "");
                }
            }
        }
    }
    return withClips(raw, retime(base, members, ids, speed));
}
// The Speed inspector's time remap: enable, disable, clear, add, remove and patch one keyframe.
// A refusal returns no root, as the JSON edit returned its input.
nt::app::EditResult setClipTimeRemap(const nt::schema::Root& root, const QJsonObject& payload) {
    using nt::schema::ClipTimeRemap;
    using nt::schema::ClipTimeRemapKeyframesItem;
    const auto id = payload.value("clipId").toString();
    const auto at = nt::edit::chrome::findClipRow(root, id);
    if (!at) { return {}; }
    nt::edit::DocIndex index(root);
    if (!index.editable(id, false, false)) { return {}; }
    const auto& original = root->clips[*at].get();
    auto clip = original;
    const auto writeRemap = [&clip](std::optional<ClipTimeRemap> remap) {
        if (remap) {
            clip.editCold([&](auto& cold) { cold.timeRemap = nt::schema::Box<ClipTimeRemap>(std::move(*remap)); });
        } else if (clip.timeRemap()) {
            clip.editCold([](auto& cold) { cold.timeRemap.reset(); });
        }
        nt::schema::dropExtrasKey(clip.extras, QStringLiteral("timeRemap"));
    };
    const auto keyframe = [](double t, double sourceMs) {
        ClipTimeRemapKeyframesItem item;
        item.t = t;
        item.sourceMs = sourceMs;
        return item;
    };
    const auto operation = payload.value("operation").toString();
    if (operation == "clear" || operation == "disable") {
        writeRemap(std::nullopt);
    } else if (operation == "enable") {
        // An object under `timeRemap` that did not decode (in extras) also counts as present.
        if (!clip.timeRemap() && !clip.extras.value("timeRemap").isObject()) {
            const double in = clip.inPointMsOr(0);
            nt::schema::List<ClipTimeRemapKeyframesItem> frames;
            frames = frames.push_back(keyframe(0, in));
            frames = frames.push_back(keyframe(1, clip.outPointMsOr(in + clip.durationMsOr(0) * nt::edit::sourceRate(clip))));
            ClipTimeRemap remap;
            remap.keyframes = std::move(frames);
            writeRemap(std::move(remap));
        }
    } else {
        std::vector<ClipTimeRemapKeyframesItem> frames;
        if (clip.timeRemap()) {
            const auto& list = clip.timeRemap()->get().keyframes;
            frames.assign(list.begin(), list.end());
        }
        const int at2 = payload.value("index").toInt(-1);
        if (operation == "add") {
            const ClipTimeRemapKeyframesItem last = frames.empty() ? ClipTimeRemapKeyframesItem{} : frames.back();
            const bool hasLast = !frames.empty();
            const auto taken = [&](double t) {
                return std::any_of(frames.begin(), frames.end(), [&](const auto& f) { return f.tOr() == t; });
            };
            const double lastT = hasLast ? last.tOr() : 0;
            const double candidate = std::min(1.0, lastT + 0.1);
            const double previous = frames.size() < 2 ? 0 : frames[frames.size() - 2].tOr();
            // numberOr(last, "t", 1): an empty `last` has no number, so 1.
            const double t = taken(candidate) ? (previous + (hasLast ? lastT : 1)) / 2 : candidate;
            if (taken(t)) { return {}; }
            frames.push_back(keyframe(t, hasLast ? last.sourceMsOr() : 0));
        } else if (operation == "remove") {
            if (at2 < 0 || static_cast<std::size_t>(at2) >= frames.size()) { return {}; }
            frames.erase(frames.begin() + at2);
        } else if (operation == "patch") {
            if (at2 < 0 || static_cast<std::size_t>(at2) >= frames.size()) { return {}; }
            auto frame = frames[static_cast<std::size_t>(at2)];
            const auto patch = payload.value("patch").toObject();
            for (const auto& key : {QString("t"), QString("sourceMs")}) {
                if (!patch.contains(key)) { continue; }
                const auto value = patch.value(key);
                bool ok = value.isDouble();
                const double number = ok ? value.toDouble() : value.toString().trimmed().toDouble(&ok);
                if (!ok || !std::isfinite(number)) { return {}; }
                const double clamped = key == "t" ? std::clamp(number, 0.0, 1.0) : std::max(0.0, number);
                if (key == "t") {
                    for (std::size_t i = 0; i < frames.size(); ++i) {
                        if (static_cast<int>(i) != at2 && frames[i].tOr() == clamped) { return {}; }
                    }
                    frame = frame.withT(clamped);
                } else {
                    frame = frame.withSourceMs(clamped);
                }
            }
            if (patch.contains("easing")) {
                const auto easing = patch.value("easing").toString().trimmed();
                if (easing.isEmpty()) {
                    frame.easing.reset();
                    nt::schema::dropExtrasKey(frame.extras, QStringLiteral("easing"));
                } else {
                    frame.easing = easing;
                    nt::schema::dropExtrasKey(frame.extras, QStringLiteral("easing"));
                }
            }
            frames[static_cast<std::size_t>(at2)] = std::move(frame);
        } else {
            return {};
        }
        std::stable_sort(frames.begin(), frames.end(), [](const auto& a, const auto& b) { return a.tOr() < b.tOr(); });
        ClipTimeRemap remap;
        remap.keyframes = nt::schema::List<ClipTimeRemapKeyframesItem>(frames.begin(), frames.end());
        writeRemap(std::move(remap));
    }
    return {nt::edit::chrome::replaceClipRow(root, *at, std::move(clip)), {}};
}
} // namespace nt::speed
