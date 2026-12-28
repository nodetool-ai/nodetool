#pragma once

#include "model/ChangeSet.h"
#include "model/TimelineTypes.h"
#include "model/generated/TimelineSchema.h"

#include <QHash>
#include <QJsonObject>
#include <QString>

#include <cstddef>
#include <functional>
#include <optional>
#include <string>

namespace nt::app {

struct EditResult {
    schema::Root root;  // null: the edit does not apply or produced no change
    QString error;
};

using TypedEdit = std::function<EditResult(const schema::Root&, const QJsonObject& payload)>;

// Reject unchanged or invalid roots before a caller records history or publishes an edit.
schema::Root validatedEdit(const schema::Root& before, const EditResult& result);

// Entity lookups in a root.
std::optional<std::size_t> findClipIndex(const schema::Root& root, const QString& id);
const schema::TimelineClip* findClip(const schema::Root& root, const QString& id);
std::optional<std::size_t> findTrackIndex(const schema::Root& root, const QString& id);
const schema::TimelineTrack* findTrack(const schema::Root& root, const QString& id);

// Path-copy helpers: copy only the path from the root to the changed node.
schema::Root updateRoot(const schema::Root& root,
                        const std::function<schema::Document(schema::Document)>& fn);
schema::Root updateClipAt(const schema::Root& root,
                          std::size_t index,
                          const std::function<schema::TimelineClip(schema::TimelineClip)>& fn);
schema::Root updateClip(const schema::Root& root,
                        const QString& id,
                        const std::function<schema::TimelineClip(schema::TimelineClip)>& fn);
schema::Root updateTrackAt(const schema::Root& root,
                           std::size_t index,
                           const std::function<schema::TimelineTrack(schema::TimelineTrack)>& fn);
schema::Root updateTrack(const schema::Root& root,
                         const QString& id,
                         const std::function<schema::TimelineTrack(schema::TimelineTrack)>& fn);
schema::Root insertClip(const schema::Root& root,
                        schema::TimelineClip clip,
                        std::optional<std::size_t> index = std::nullopt);
schema::Root eraseClip(const schema::Root& root, const QString& id);

// Reconciles a freshly parsed tree against an existing root, reusing every equal
// row box, list, optional sub-object box, and blob Box<QString> (D18, R5).
// Returns `oldRoot` itself (same pointer) when the two documents are equal.
schema::Root reconcile(const schema::Root& oldRoot, const schema::Root& freshRoot);

// D13: primary media identity of a clip from typed fields (`mediaType`, `currentAssetId`)
// and runtime-only extras (`mediaPath`, `originalMediaPath`, `audioPath`).
QString mediaKey(const schema::TimelineClip& clip);

// D13: independent runtime matte identity key in the media map for a generatedMatte assetId.
QString matteMediaKey(const QString& matteAssetId);

// R1: load-time legacy normalization (instrument defaults, clip sourceType/status/versions).
// Preserves unknown keys and omits unnecessary work when fields are already canonical.
schema::Document parseAndNormalizeDocument(const QJsonObject& raw);
// The same normalization on a decoded document.
schema::Document normalizeDocument(schema::Document doc);

// Decode only the incoming wire row and retain equal subtrees from its previous box.
schema::Box<schema::TimelineClip> decodeClipRow(const QJsonObject& row,
                                                const schema::Box<schema::TimelineClip>* previous);
schema::Box<schema::TimelineTrack> decodeTrackRow(QJsonObject row,
                                                  const schema::Box<schema::TimelineTrack>* previous);

// Incremental JSON->Root reconciliation from a known previous (prevRoot, prevRaw).
// Reuses unchanged clips, tracks, markers and sub-objects without re-parsing them.
schema::Root parseAndReconcileFromRaw(const schema::Root& prevRoot,
                                      const QJsonObject& prevRaw,
                                      const QJsonObject& nextRaw);

// D11, R8: runtime media path lookup passed when projecting schema::Root -> nt::Timeline.
struct ResolvedMediaPaths {
    std::string picture;
    std::string originalPicture;
    std::string audio;
    std::string matte;
    nt::ClipMedia leases;
    nt::MediaLoadState pictureLoadState = nt::MediaLoadState::Unresolved;
    nt::MediaLoadState audioLoadState = nt::MediaLoadState::Unresolved;
    nt::MediaLoadState matteLoadState = nt::MediaLoadState::Unresolved;
    std::string pictureLoadError;
    std::string audioLoadError;
    std::string matteLoadError;
    std::uint64_t pictureRequestGeneration = 0;
    std::uint64_t audioRequestGeneration = 0;
    std::uint64_t matteRequestGeneration = 0;
};

// Projects `nextRoot` into an immutable `nt::Timeline` for the player and legacy readers,
// reusing unchanged tracks, clips, scenes and derived `raw` JSON by Box pointer identity.
std::shared_ptr<const nt::Timeline> projectTimeline(
    const schema::Root& nextRoot,
    const ChangeSet* changes,
    const schema::Root& prevRoot,
    const std::shared_ptr<const nt::Timeline>& prevTimeline,
    const QHash<QString, ResolvedMediaPaths>& media,
    const QHash<QString, std::string>& mattes);

// D16: typed semantic validation on load (changes == nullptr) or on changed paths
// in applyEdit (changes != nullptr). Empty string means valid.
QString validate(const schema::Document& doc, const ChangeSet* changes = nullptr);

// Validate helper for MIDI note lists, controller lanes, and sampler zones (D16).
QString validateMidiNotes(const schema::List<schema::MidiNote>& notes);
QString validateMidiControllers(const schema::List<schema::MidiControllerLane>& lanes);
QString validateSamplerZones(const schema::List<schema::SamplerZone>& zones);

}  // namespace nt::app
