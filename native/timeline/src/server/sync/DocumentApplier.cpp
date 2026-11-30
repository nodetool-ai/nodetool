#include "DocumentApplier.h"
#include "TimelineMerge.h"
#include "edit/StructureEdits.h"
#include "edit/tracks/TrackEdits.h"
#include <QJsonArray>
#include <QHash>

namespace nt::server::sync {
namespace {
DocumentApplier& applier() {
    // native-rules #14: function-local static mutable DocumentApplier
    static DocumentApplier value;
    return value;
}
MediaRegistrar& mediaRegistrar() {
    // native-rules #14: function-local static mutable MediaRegistrar
    static MediaRegistrar value;
    return value;
}
}
void setMediaRegistrar(MediaRegistrar value) { mediaRegistrar() = std::move(value); }
void registerMedia(QObject* timeline, const nt::Clip& media) {
    if (mediaRegistrar()) {
        mediaRegistrar()(timeline, media);
    }
}
void setDocumentApplier(DocumentApplier value) { applier() = std::move(value); }
bool applyDocument(QUndoStack* undo, const QJsonObject& raw, const nt::Timeline& resolved) {
    return applier() && applier()(undo, raw, resolved);
}

namespace {
namespace st = nt::edit::structural;
using nt::schema::Document;
using DocField = Document::Field;

template <typename T>
const T& unitOf(const nt::schema::Box<T>& box) { return box.get(); }
template <typename T>
const T& unitOf(const T& unit) { return unit; }

// The changed root, or null when `next` equals `root`.
nt::schema::Root changedDocument(const nt::schema::Root& root, Document next) {
    if (next == *root) { return {}; }
    return std::make_shared<const Document>(std::move(next));
}

// `dst[key] = src[key]` of a JSON object, for any top-level key: the typed field, its
// presence and a value that the schema kept in `extras`.
void copyDocField(Document& dst, const Document& src, const QString& key) {
    const auto required = [&](DocField field) { dst.setOmitted(field, !src.has(field)); };
    if (key == u"tracks") { dst.tracks = src.tracks; required(DocField::Tracks); }
    else if (key == u"clips") { dst.clips = src.clips; required(DocField::Clips); }
    else if (key == u"markers") { dst.markers = src.markers; required(DocField::Markers); }
    else if (key == u"master") { dst.master = src.master; }
    else {
        static const QHash<QString, DocField> requiredCold{{"id", DocField::Id}, {"projectId", DocField::ProjectId},
            {"name", DocField::Name}, {"fps", DocField::Fps}, {"width", DocField::Width}, {"height", DocField::Height},
            {"durationMs", DocField::DurationMs}, {"createdAt", DocField::CreatedAt}, {"updatedAt", DocField::UpdatedAt}};
        dst.editCold([&](auto& cold) {
            const auto& from = src.cold();
#define NT_COPY_COLD(name) if (key == QLatin1StringView(#name)) { cold.name = from.name; return; }
            NT_COPY_COLD(workingColorSpaceVersion) NT_COPY_COLD(dropFrame) NT_COPY_COLD(id) NT_COPY_COLD(projectId)
            NT_COPY_COLD(workflowId) NT_COPY_COLD(name) NT_COPY_COLD(fps) NT_COPY_COLD(width) NT_COPY_COLD(height)
            NT_COPY_COLD(durationMs) NT_COPY_COLD(trackFolders) NT_COPY_COLD(storyboardMaterializations)
            NT_COPY_COLD(transcript) NT_COPY_COLD(scriptEnabled) NT_COPY_COLD(tempo) NT_COPY_COLD(music)
            NT_COPY_COLD(setup) NT_COPY_COLD(templateId) NT_COPY_COLD(source) NT_COPY_COLD(mediaTracks)
            NT_COPY_COLD(camera2d) NT_COPY_COLD(createdAt) NT_COPY_COLD(updatedAt) NT_COPY_COLD(schemaVersion)
#undef NT_COPY_COLD
        });
        if (const auto field = requiredCold.constFind(key); field != requiredCold.cend()) { required(*field); }
    }
    nt::schema::dropExtrasKey(dst.extras, key);
    if (src.extras.contains(key)) { dst.extras.insert(key, src.extras.value(key)); }
}

// The unit list of `field` with the unit `id` replaced, kept or removed, as the JSON merge does it.
template <typename Unit, typename List>
List mergeUnits(const List& units, const QString& id, const QJsonValue& external, bool deleted, bool& found) {
    List out;
    for (const auto& unit : units) {
        if (unitOf(unit).id != id) {
            out = std::move(out).push_back(unit);
            continue;
        }
        found = true;
        if (!external.isNull() && !external.isUndefined()) {
            // Persisted units are complete snapshots. Resolved media paths are restored
            // separately by SyncRegistration's media registrar.
            out = std::move(out).push_back(typename List::value_type(Unit::fromJson(external.toObject())));
        } else if (!deleted) {
            out = std::move(out).push_back(unit);
        }
    }
    if (!found && external.isObject()) { out = std::move(out).push_back(typename List::value_type(Unit::fromJson(external.toObject()))); }
    return out;
}
}  // namespace

nt::app::EditResult acceptExternalUnit(const nt::schema::Root& root, const QJsonObject& conflict) {
    if (!root) { return {}; }
    const auto reason = conflict.value("reason").toString();
    if (reason == u"dangling") { return {}; }
    const auto external = conflict.value("external");
    Document next = *root;
    if (reason == u"replaced" && external.isObject()) {
        // applyMergeDocument: the collections and the scalars come from the merged document.
        const auto merged = Document::fromJson(external.toObject());
        for (const auto* key : {"tracks", "trackFolders", "clips", "markers", "mediaTracks", "transcript",
                                "storyboardMaterializations", "camera2d", "tempo", "master", "setup", "fps", "width", "height",
                                "scriptEnabled"}) {
            copyDocField(next, merged, QLatin1String(key));
        }
        if (!next.setup() && (next.extras.value(u"setup").isNull() || next.extras.value(u"setup").isUndefined())) {
            nt::schema::dropExtrasKey(next.extras, QStringLiteral("setup"));
        }
        st::keepEqualClipBoxes(next, *root);
        return {changedDocument(root, std::move(next)), {}};
    }
    const auto kind = conflict.value("kind").toString();
    const auto id = conflict.value("id").toString();
    if (reason == u"deleted" && external.isNull()) {
        if (kind == u"track") { return nt::tracks::removeTrackEdit(root, {{"trackId", id}}); }
        if (kind == u"clip") {
            const nt::edit::DocIndex index(root);
            if (!index.editable(id, true, true)) { return {}; }
            // A deleted group releases its children (groups::ungroup), then the clip leaves its link group.
            return {st::rootOf(root, st::removeReleasingGroups(st::workOf(root), {id})), {}};
        }
    }
    if (kind == u"field") {
        // Accepted setup absence follows the same payload rule as a merge. The value is a boundary: decode it once.
        const auto value = id == u"setup" && external.isNull() ? QJsonValue(QJsonValue::Undefined) : external;
        QJsonObject one;
        if (!value.isUndefined()) { one.insert(id, value); }
        const auto decoded = Document::fromJson(one);
        copyDocField(next, decoded, id);
        if (!one.contains(id)) { nt::schema::dropExtrasKey(next.extras, id); }
        return {changedDocument(root, std::move(next)), {}};
    }
    const bool deleted = reason == u"deleted";
    bool found = false;
    if (kind == u"clip") {
        next = next.withClips(mergeUnits<nt::schema::TimelineClip>(root->clips, id, external, deleted, found));
    } else if (kind == u"track") {
        next = next.withTracks(mergeUnits<nt::schema::TimelineTrack>(root->tracks, id, external, deleted, found));
    } else if (kind == u"marker") {
        next = next.withMarkers(mergeUnits<nt::schema::TimelineMarker>(root->markers, id, external, deleted, found));
    } else if (kind == u"trackFolder" || kind == u"mediaTrack" || kind == u"transcript") {
        next.editCold([&](auto& cold) {
            if (kind == u"trackFolder") {
                cold.trackFolders = mergeUnits<nt::schema::TimelineTrackFolder>(cold.trackFolders.value_or(nt::schema::List<nt::schema::TimelineTrackFolder>{}), id, external, deleted, found);
            } else if (kind == u"mediaTrack") {
                cold.mediaTracks = mergeUnits<nt::schema::MediaTrack>(cold.mediaTracks.value_or(nt::schema::List<nt::schema::MediaTrack>{}), id, external, deleted, found);
            } else {
                cold.transcript = mergeUnits<nt::schema::TranscriptLine>(cold.transcript.value_or(nt::schema::List<nt::schema::TranscriptLine>{}), id, external, deleted, found);
            }
        });
        const QString field = kind == u"trackFolder" ? QStringLiteral("trackFolders") : kind == u"mediaTrack" ? QStringLiteral("mediaTracks") : QStringLiteral("transcript");
        nt::schema::dropExtrasKey(next.extras, field);
        if (kind == u"trackFolder" && deleted && external.isNull()) {
            nt::schema::Rows<nt::schema::TimelineTrack> tracks;
            for (const auto& box : next.tracks) {
                if (box->folderId && *box->folderId == id) {
                    auto track = box.get();
                    track.folderId.reset();
                    tracks = std::move(tracks).push_back(nt::schema::Box<nt::schema::TimelineTrack>(std::move(track)));
                } else {
                    tracks = std::move(tracks).push_back(box);
                }
            }
            next.tracks = std::move(tracks);
        }
    } else {
        return {};
    }
    return {changedDocument(root, std::move(next)), {}};
}
} // namespace nt::server::sync
