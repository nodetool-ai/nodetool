#include "app/EditRegistry.h"
#include "app/MenuRegistry.h"
#include "assets/AssetDrop.h"
#include "edit/ClipGestureController.h"
#include "edit/clipboard/RawDocument.h"
#include "edit/targeting/TargetingEdits.h"
#include "edit/transitions/TransitionEdits.h"
#include "server/blockout/BlockoutSets.h"
#include "wiring/KeyActions.h"
#include "wiring/SourceDurations.h"
#include <QHash>
#include <QJsonDocument>
#include <algorithm>
#include <cmath>

namespace {
using namespace nt::edit;
QStringList targets(const ClipGestureController& gestures, const QVariantMap& context) {
    return context.contains("clipIds") ? context.value("clipIds").toStringList() : gestures.selection();
}
bool disabled(const QJsonObject& clip) {
    const auto type = clip.value("mediaType").toString();
    return clip.value(type == "audio" || type == "midi" ? "muted" : "hidden").toBool();
}
bool editClips(ClipGestureController& gestures, const QVariantMap& context, const QString& action, const QString& label) {
    const auto ids = targets(gestures, context);
    if (ids.isEmpty()) { return false; }
    const IdSet requested(ids.begin(), ids.end());
    auto raw = gestures.timeline()->documentObject();  // json-boundary: the JSON edit functions (structure/transitions/clipboard) take and return a JSON document
    const auto doc = structure::editDocument(raw);
    const auto editable = editableUserTargets(doc, requested, false, false);
    const auto before = raw.value("clips").toArray();
    auto clips = before;
    if (action == "applyDefaultTransition" || action == "removeTransition") {
        QJsonObject caps;
        if (action == "applyDefaultTransition") {
            for (const auto& c : gestures.timeline()->timeline().clips) {
                if (c.mediaType != nt::MediaType::Video && c.mediaType != nt::MediaType::Audio) { continue; }
                const auto& path = c.mediaType == nt::MediaType::Audio && !c.audioPath.empty() ? c.audioPath : c.mediaPath;
                if (const auto cap = nt::wiring::knownSourceDuration(QString::fromStdString(path))) {
                    caps.insert(QString::fromStdString(c.id), *cap);
                }
            }
        }
        QStringList editableIds;
        for (const auto& id : ids) {
            if (editable.contains(id)) { editableIds.append(id); }
        }
        const bool remove = action == "removeTransition";
        // One undo step for every selected cut.
        gestures.timeline()->applyEdit(label, {}, nt::app::Edit(
            [editableIds, caps, remove](const nt::schema::Root& root, const QJsonObject&) -> nt::app::EditResult {
                auto next = root;
                for (const auto& id : editableIds) {
                    const auto result = remove ? transitions::removeTransitionTyped(next, {{"clipId", id}})
                        : transitions::setTransitionDurationTyped(next, {{"clipId", id}, {"durationMs", 500}, {"sourceCaps", caps}});
                    if (result.root) { next = result.root; }
                }
                return {next == root ? nt::schema::Root{} : next, {}};
            }));
        return true;
    } else if (action == "linkClips") {
        QString onlyLink;
        bool sameLink = true;
        bool first = true;
        for (const auto& c : doc.clips) {
            if (!requested.contains(clipId(c))) { continue; }
            if (first) { onlyLink = clipLinkId(c); first = false; }
            else if (clipLinkId(c) != onlyLink) { sameLink = false; }
        }
        if (sameLink && !onlyLink.isEmpty()) {
            const auto lockedTracks = lockedTrackIds(doc);
            for (const auto& c : doc.clips) {
                if (clipLinkId(c) == onlyLink && (c.value("locked").toBool() || lockedTracks.contains(clipTrackId(c)))) { return true; }
            }
            for (qsizetype i = 0; i < clips.size(); ++i) {
                auto c = clips[i].toObject();
                if (clipLinkId(c) == onlyLink) { c.remove("linkId"); clips[i] = c; }
            }
        } else {
            IdSet linkable;
            for (const auto& c : doc.clips) {
                if (editable.contains(clipId(c)) && !isGroupClip(c)) { linkable.insert(clipId(c)); }
            }
            if (linkable.size() < 2) { return true; }
            const auto link = newId();
            QHash<QString, int> counts;
            for (qsizetype i = 0; i < clips.size(); ++i) {
                auto c = clips[i].toObject();
                if (linkable.contains(clipId(c))) { c.insert("linkId", link); clips[i] = c; }
                if (!clipLinkId(c).isEmpty()) { ++counts[clipLinkId(c)]; }
            }
            for (qsizetype i = 0; i < clips.size(); ++i) {
                auto c = clips[i].toObject();
                if (!clipLinkId(c).isEmpty() && counts.value(clipLinkId(c)) == 1) { c.remove("linkId"); clips[i] = c; }
            }
        }
    } else {
        bool enable = true;
        for (const auto& c : doc.clips) {
            if (requested.contains(clipId(c)) && !disabled(c)) { enable = false; }
        }
        for (qsizetype i = 0; i < clips.size(); ++i) {
            auto c = clips[i].toObject();
            if (!requested.contains(clipId(c))) { continue; }
            if (action == "toggleClipLock") { c.insert("locked", !c.value("locked").toBool()); }
            else if (action == "toggleClipEnabled") {
                if (c.value("locked").toBool()) { continue; }
                const auto type = c.value("mediaType").toString();
                c.insert("muted", !enable);
                if (type != "audio" && type != "midi") { c.insert("hidden", !enable); }
            } else {
                if (!editable.contains(clipId(c))) { continue; }
                double span = 0;
                if (action == "applyFades") {
                    const auto type = c.value("mediaType").toString();
                    if (type != "audio" && type != "video" && type != "midi") { continue; }
                    span = std::floor(std::min(500.0, clipDurationMs(c) / 2));
                    if (span <= 0) { continue; }
                } else if (c.value("fadeInMs").toDouble() == 0 && c.value("fadeOutMs").toDouble() == 0) { continue; }
                c.insert("fadeInMs", span); c.insert("fadeOutMs", span);
            }
            clips[i] = c;
        }
    }
    gestures.timeline()->commitEdit(label, before, clips);
    return true;
}
const bool registered = [] {
    struct Action { QString name; QString label; QString key; };
    for (const auto& action : {Action{"applyDefaultTransition", "Cross-fade in", "Ctrl+T"},
            Action{"applyFades", "Fade in and out", "Alt+T"}, Action{"toggleClipEnabled", "Enable / disable clip", "Ctrl+Shift+E"},
            Action{"linkClips", "Link / unlink clips", "Ctrl+L"}, Action{"toggleClipLock", "Lock / unlock clip", {}},
            Action{"removeFades", "Remove fades", {}}, Action{"removeTransition", "Remove transition", {}}}) {
        nt::wiring::registerKeyAction({action.name, action.label, action.key.isEmpty() ? QList<QKeySequence>{} : QList<QKeySequence>{QKeySequence(action.key)},
            [action](ClipGestureController& gestures, const QVariantMap& context) { return editClips(gestures, context, action.name, action.label); }});
    }
    nt::wiring::registerKeyAction({"extractClipAudio", "Extract audio", {}, [](ClipGestureController& gestures, const QVariantMap& context) {
        if (!gestures.timeline()) { return false; }
        const auto ids = targets(gestures, context);
        if (ids.isEmpty()) { return false; }
        const IdSet requested(ids.begin(), ids.end());
        const auto raw = gestures.timeline()->documentObject();  // json-boundary: extractClipAudioEdit takes and returns a JSON document
        const auto doc = structure::editDocument(raw);
        const auto editable = editableUserTargets(doc, requested, false, false);
        QStringList editableIds;
        for (const auto& id : ids) {
            if (editable.contains(id)) { editableIds.append(id); }
        }
        if (editableIds.isEmpty()) { return false; }
        return gestures.timeline()->applyEdit("Extract audio", {}, nt::app::Edit(
            [editableIds](const nt::schema::Root& root, const QJsonObject&) -> nt::app::EditResult {
                return nt::assets::extractLinkedAudioEdit(root, editableIds, false);
            })) != 0;
    }});
    nt::app::registerMenuItem({
        .kind = QStringLiteral("clip"),
        .action = QStringLiteral("extractClipAudio"),
        .label = QStringLiteral("Extract audio"),
        .shortcut = {},
        .enabled = [](const QVariantMap& context) { return context.value("editable", true).toBool(); },
        .group = QStringLiteral("audio"),
        .order = 25,
        .disabledReason = QStringLiteral("Unlock the clip first."),
        .applies = [](const QVariantMap& context) {
            const auto clip = context.value("clip").toMap();
            if (clip.value("mediaType").toString() != u"video") { return false; }
            auto* gestures = qobject_cast<ClipGestureController*>(context.value("gestures").value<QObject*>());
            if (!gestures || !gestures->timeline()) { return false; }
            const auto clipId = clip.value("id").toString();
            const auto& timeline = gestures->timeline()->timeline();
            QString assetId;
            QString linkId;
            for (const auto& c : timeline.clips) {
                if (c.node.get().idOr() == clipId) {
                    assetId = c.node.get().currentAssetIdOr();
                    linkId = c.node.get().linkIdOr();
                    break;
                }
            }
            if (assetId.isEmpty()) { return false; }
            if (linkId.isEmpty()) { return true; }
            for (const auto& c : timeline.clips) {
                if (c.node.get().linkIdOr() == linkId && c.node.get().mediaTypeOr() == u"audio") {
                    const auto* t = timeline.findTrack(c.trackId);
                    if (t && t->type == nt::TrackType::Audio) { return false; }
                }
            }
            return true;
        },
    });
    nt::wiring::registerKeyAction({"closeGapAt", "Close gap", {}, [](ClipGestureController& gestures, const QVariantMap& context) {
        const auto trackId = context.value("trackId").toString();
        if (trackId.isEmpty()) { return false; }
        const auto before = gestures.timeline()->clipsJson();  // json-boundary: commitEdit takes JSON clip arrays
        const auto next = nt::targeting::closeGapAt(gestures.editDoc(), nt::targeting::TrackTargeting::current().state(),
                                                   trackId, context.value("timeMs").toDouble());
        gestures.timeline()->commitEdit("Close gap", before, structure::clipsToJson(next));
        return true;
    }});
    nt::wiring::registerKeyAction({"addText", "Add text", {}, [](ClipGestureController& gestures, const QVariantMap& context) {
        const auto trackId = context.value("trackId").toString();
        bool allowed = false;
        for (const auto& t : gestures.editDoc().tracks) {
            if (t.id == trackId) { allowed = !t.locked && (t.type == "video" || t.type == "overlay"); break; }
        }
        const double at = context.value("timeMs").toDouble();
        if (!allowed || !std::isfinite(at) || at < 0) { return false; }
        const auto id = newId();
        const auto before = gestures.timeline()->clipsJson();  // json-boundary: commitEdit takes JSON clip arrays
        auto clips = before;
        clips.append(QJsonObject{{"id", id}, {"trackId", trackId}, {"name", "Text"}, {"startMs", at}, {"durationMs", 3000},
            {"mediaType", "text"}, {"sourceType", "imported"}, {"status", "generated"}, {"locked", false}, {"versions", QJsonArray{}},
            {"textStyle", QJsonObject{{"text", "Text"}, {"fontSizePx", 96}, {"color", "#FFFFFF"}}}});
        gestures.timeline()->commitEdit("Add text", before, clips);
        gestures.setSelection({id});
        return true;
    }});
    // A new blockout set on a picture track, filmed by a free camera (web useAddBlockoutSet).
    nt::wiring::registerKeyAction({"addBlockoutSet", "Add blockout set", {}, [](ClipGestureController& gestures, const QVariantMap& context) {
        auto* sets = nt::server::BlockoutSets::forTimeline(gestures.timeline());
        return sets && sets->addSet(context.value("trackId").toString(), context.value("timeMs").toDouble(), &gestures);
    }});
    // The toolbar's Add text: a title at the playhead, over every picture.
    nt::wiring::registerKeyAction({"addTextAtPlayhead", "Add text", {}, [](ClipGestureController& gestures, const QVariantMap&) {
        if (!gestures.timeline()) { return false; }
        const auto id = newId();
        if (gestures.timeline()->applyEdit("addTextOnTop", {{"atMs", gestures.clock() ? gestures.clock()->time() : 0.0}, {"clipId", id}}) == 0) { return false; }
        gestures.setSelection({id});
        return true;
    }});
    return true;
}();
}
