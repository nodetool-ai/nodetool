#include "model/DocumentDiff.h"

#include <immer/algorithm.hpp>

#include <algorithm>
#include <vector>

namespace nt::app {
namespace {

void diffExtras(const QJsonObject& a, const QJsonObject& b, QSet<QString>& out) {
    if (a == b) { return; }
    for (auto it = a.constBegin(); it != a.constEnd(); ++it) {
        if (b.value(it.key()) != it.value()) { out.insert(it.key()); }
    }
    for (auto it = b.constBegin(); it != b.constEnd(); ++it) {
        if (!a.contains(it.key())) { out.insert(it.key()); }
    }
}

template <typename T>
bool optionalListEqual(const std::optional<schema::List<T>>& a, const std::optional<schema::List<T>>& b) {
    if (a.has_value() != b.has_value()) { return false; }
    if (!a.has_value()) { return true; }
    if (a->identity() == b->identity()) { return true; }
    return *a == *b;
}

template <typename T>
bool listEqual(const schema::List<T>& a, const schema::List<T>& b) {
    if (a.identity() == b.identity()) { return true; }
    return a == b;
}

template <typename Row, typename Value>
bool requiredFieldDiffers(const Row& rowA, const Row& rowB, typename Row::Field field, const Value& a, const Value& b) {
    const bool omA = !rowA.has(field);
    const bool omB = !rowB.has(field);
    if (omA != omB) { return true; }
    if (omA) { return false; }
    return a != b;
}

template <typename Row, typename T>
bool requiredListDiffers(const Row& rowA, const Row& rowB, typename Row::Field field,
                         const schema::List<T>& a, const schema::List<T>& b) {
    const bool omA = !rowA.has(field);
    const bool omB = !rowB.has(field);
    if (omA != omB) { return true; }
    if (omA) { return false; }
    return !listEqual(a, b);
}

template <typename T>
struct ChunkSpan {
    const T* first;
    const T* last;
    std::size_t offset;
};

template <typename FlexVec>
std::vector<ChunkSpan<typename FlexVec::value_type>> collectChunks(const FlexVec& vec) {
    using T = typename FlexVec::value_type;
    std::vector<ChunkSpan<T>> chunks;
    std::size_t offset = 0;
    immer::for_each_chunk(vec, [&](const T* first, const T* last) {
        const auto len = static_cast<std::size_t>(last - first);
        if (len > 0) {
            chunks.push_back({first, last, offset});
            offset += len;
        }
    });
    return chunks;
}

void appendRange(QList<QPair<qsizetype, qsizetype>>& ranges, qsizetype first, qsizetype last) {
    if (first > last) { return; }
    if (!ranges.isEmpty() && first <= ranges.last().second + 1) {
        ranges.last().second = std::max(ranges.last().second, last);
    } else {
        ranges.append({first, last});
    }
}

QSet<QString> allClipFieldNames(const schema::TimelineClip& c) {
    QSet<QString> out;
    if (c.has(schema::TimelineClip::Field::Id)) out.insert(QStringLiteral("id"));
    if (c.has(schema::TimelineClip::Field::TrackId)) out.insert(QStringLiteral("trackId"));
    if (c.has(schema::TimelineClip::Field::Name)) out.insert(QStringLiteral("name"));
    if (c.has(schema::TimelineClip::Field::StartMs)) out.insert(QStringLiteral("startMs"));
    if (c.has(schema::TimelineClip::Field::DurationMs)) out.insert(QStringLiteral("durationMs"));
    if (c.has(schema::TimelineClip::Field::MediaType)) out.insert(QStringLiteral("mediaType"));
    if (c.has(schema::TimelineClip::Field::SourceType)) out.insert(QStringLiteral("sourceType"));
    if (c.has(schema::TimelineClip::Field::Status)) out.insert(QStringLiteral("status"));
    if (c.has(schema::TimelineClip::Field::Locked)) out.insert(QStringLiteral("locked"));
    if (c.has(schema::TimelineClip::Field::Versions)) out.insert(QStringLiteral("versions"));
    if (c.inPointMs) out.insert(QStringLiteral("inPointMs"));
    if (c.outPointMs) out.insert(QStringLiteral("outPointMs"));
    if (c.loopLengthMs()) out.insert(QStringLiteral("loopLengthMs"));
    if (c.transpose()) out.insert(QStringLiteral("transpose"));
    if (c.velocityOffset()) out.insert(QStringLiteral("velocityOffset"));
    if (c.quantize()) out.insert(QStringLiteral("quantize"));
    if (c.bindingKind()) out.insert(QStringLiteral("bindingKind"));
    if (c.workflowId()) out.insert(QStringLiteral("workflowId"));
    if (c.selectedOutputNodeId()) out.insert(QStringLiteral("selectedOutputNodeId"));
    if (c.paramOverrides()) out.insert(QStringLiteral("paramOverrides"));
    if (c.prompt()) out.insert(QStringLiteral("prompt"));
    if (c.negativePrompt()) out.insert(QStringLiteral("negativePrompt"));
    if (c.provider()) out.insert(QStringLiteral("provider"));
    if (c.model()) out.insert(QStringLiteral("model"));
    if (c.voice()) out.insert(QStringLiteral("voice"));
    if (c.sourceClipId()) out.insert(QStringLiteral("sourceClipId"));
    if (c.linkId()) out.insert(QStringLiteral("linkId"));
    if (c.width()) out.insert(QStringLiteral("width"));
    if (c.height()) out.insert(QStringLiteral("height"));
    if (c.aspectRatio()) out.insert(QStringLiteral("aspectRatio"));
    if (c.resolution()) out.insert(QStringLiteral("resolution"));
    if (c.referenceImageIds()) out.insert(QStringLiteral("referenceImageIds"));
    if (c.referenceEntityIds()) out.insert(QStringLiteral("referenceEntityIds"));
    if (c.strength()) out.insert(QStringLiteral("strength"));
    if (c.numInferenceSteps()) out.insert(QStringLiteral("numInferenceSteps"));
    if (c.seed()) out.insert(QStringLiteral("seed"));
    if (c.dependencyHash()) out.insert(QStringLiteral("dependencyHash"));
    if (c.lastGeneratedHash()) out.insert(QStringLiteral("lastGeneratedHash"));
    if (c.currentAssetId()) out.insert(QStringLiteral("currentAssetId"));
    if (c.activeTakeId()) out.insert(QStringLiteral("activeTakeId"));
    if (c.thumbnailAssetId()) out.insert(QStringLiteral("thumbnailAssetId"));
    if (c.waveformAssetId()) out.insert(QStringLiteral("waveformAssetId"));
    if (c.storyboardBoardId()) out.insert(QStringLiteral("storyboardBoardId"));
    if (c.storyboardShotId()) out.insert(QStringLiteral("storyboardShotId"));
    if (c.storyboardElementId()) out.insert(QStringLiteral("storyboardElementId"));
    if (c.storyboardElementRole()) out.insert(QStringLiteral("storyboardElementRole"));
    if (c.storyboardMaterializationBaseline()) out.insert(QStringLiteral("storyboardMaterializationBaseline"));
    if (c.scriptId()) out.insert(QStringLiteral("scriptId"));
    if (c.scriptLineId()) out.insert(QStringLiteral("scriptLineId"));
    if (c.beatId()) out.insert(QStringLiteral("beatId"));
    if (c.muted()) out.insert(QStringLiteral("muted"));
    if (c.hidden()) out.insert(QStringLiteral("hidden"));
    if (c.opacity) out.insert(QStringLiteral("opacity"));
    if (c.blendMode()) out.insert(QStringLiteral("blendMode"));
    if (c.speedMultiplier()) out.insert(QStringLiteral("speedMultiplier"));
    if (c.speedBaked()) out.insert(QStringLiteral("speedBaked"));
    if (c.volumeDb) out.insert(QStringLiteral("volumeDb"));
    if (c.fadeInMs) out.insert(QStringLiteral("fadeInMs"));
    if (c.fadeOutMs) out.insert(QStringLiteral("fadeOutMs"));
    if (c.fadeInShape()) out.insert(QStringLiteral("fadeInShape"));
    if (c.fadeOutShape()) out.insert(QStringLiteral("fadeOutShape"));
    if (c.audioEffects) out.insert(QStringLiteral("audioEffects"));
    if (c.audioRole()) out.insert(QStringLiteral("audioRole"));
    if (c.bypassedFixedEffects()) out.insert(QStringLiteral("bypassedFixedEffects"));
    if (c.transform) out.insert(QStringLiteral("transform"));
    if (c.layout()) out.insert(QStringLiteral("layout"));
    if (c.flexItem()) out.insert(QStringLiteral("flexItem"));
    if (c.repeater()) out.insert(QStringLiteral("repeater"));
    if (c.motionBlur()) out.insert(QStringLiteral("motionBlur"));
    if (c.steppedTime()) out.insert(QStringLiteral("steppedTime"));
    if (c.temporalEcho()) out.insert(QStringLiteral("temporalEcho"));
    if (c.borderRadius()) out.insert(QStringLiteral("borderRadius"));
    if (c.crop()) out.insert(QStringLiteral("crop"));
    if (c.effects) out.insert(QStringLiteral("effects"));
    if (c.transitionIn()) out.insert(QStringLiteral("transitionIn"));
    if (c.textStyle()) out.insert(QStringLiteral("textStyle"));
    if (c.shapeStyle()) out.insert(QStringLiteral("shapeStyle"));
    if (c.model3dStyle()) out.insert(QStringLiteral("model3dStyle"));
    if (c.caption()) out.insert(QStringLiteral("caption"));
    if (c.speaker()) out.insert(QStringLiteral("speaker"));
    if (c.paragraphId()) out.insert(QStringLiteral("paragraphId"));
    if (c.labelColor()) out.insert(QStringLiteral("labelColor"));
    if (c.animations) out.insert(QStringLiteral("animations"));
    if (c.paramCurves) out.insert(QStringLiteral("paramCurves"));
    if (c.animationLinks()) out.insert(QStringLiteral("animationLinks"));
    if (c.parentId()) out.insert(QStringLiteral("parentId"));
    if (c.sourceScene()) out.insert(QStringLiteral("sourceScene"));
    if (c.mask()) out.insert(QStringLiteral("mask"));
    if (c.matte()) out.insert(QStringLiteral("matte"));
    if (c.generatedMatte()) out.insert(QStringLiteral("generatedMatte"));
    if (c.trackBinding()) out.insert(QStringLiteral("trackBinding"));
    if (c.reframe()) out.insert(QStringLiteral("reframe"));
    if (c.timeRemap()) out.insert(QStringLiteral("timeRemap"));
    if (c.compositionId()) out.insert(QStringLiteral("compositionId"));
    if (c.compositionParams()) out.insert(QStringLiteral("compositionParams"));
    if (c.notes) out.insert(QStringLiteral("notes"));
    if (c.controllers) out.insert(QStringLiteral("controllers"));
    if (c.harmony()) out.insert(QStringLiteral("harmony"));
    if (c.pattern()) out.insert(QStringLiteral("pattern"));
    if (c.patternPhaseTicks()) out.insert(QStringLiteral("patternPhaseTicks"));
    if (c.patternRowCycles()) out.insert(QStringLiteral("patternRowCycles"));
    for (auto it = c.extras.constBegin(); it != c.extras.constEnd(); ++it) {
        out.insert(it.key());
    }
    return out;
}

QSet<QString> allTrackFieldNames(const schema::TimelineTrack& t) {
    QSet<QString> out;
    if (t.has(schema::TimelineTrack::Field::Id)) out.insert(QStringLiteral("id"));
    if (t.has(schema::TimelineTrack::Field::Name)) out.insert(QStringLiteral("name"));
    if (t.has(schema::TimelineTrack::Field::Type)) out.insert(QStringLiteral("type"));
    if (t.has(schema::TimelineTrack::Field::Index)) out.insert(QStringLiteral("index"));
    if (t.has(schema::TimelineTrack::Field::Visible)) out.insert(QStringLiteral("visible"));
    if (t.has(schema::TimelineTrack::Field::Locked)) out.insert(QStringLiteral("locked"));
    if (t.folderId) out.insert(QStringLiteral("folderId"));
    if (t.muted) out.insert(QStringLiteral("muted"));
    if (t.solo) out.insert(QStringLiteral("solo"));
    if (t.heightPx) out.insert(QStringLiteral("heightPx"));
    if (t.effects) out.insert(QStringLiteral("effects"));
    if (t.instrument) out.insert(QStringLiteral("instrument"));
    if (t.volumeDb) out.insert(QStringLiteral("volumeDb"));
    if (t.pan) out.insert(QStringLiteral("pan"));
    if (t.chords) out.insert(QStringLiteral("chords"));
    if (t.automation) out.insert(QStringLiteral("automation"));
    if (t.automationMode) out.insert(QStringLiteral("automationMode"));
    if (t.musicRole) out.insert(QStringLiteral("musicRole"));
    if (t.stepTemplate) out.insert(QStringLiteral("stepTemplate"));
    for (auto it = t.extras.constBegin(); it != t.extras.constEnd(); ++it) {
        out.insert(it.key());
    }
    return out;
}

QSet<QString> allMarkerFieldNames(const schema::TimelineMarker& m) {
    QSet<QString> out;
    if (m.has(schema::TimelineMarker::Field::Id)) out.insert(QStringLiteral("id"));
    if (m.has(schema::TimelineMarker::Field::TimeMs)) out.insert(QStringLiteral("timeMs"));
    if (m.has(schema::TimelineMarker::Field::Label)) out.insert(QStringLiteral("label"));
    if (m.color) out.insert(QStringLiteral("color"));
    if (m.note) out.insert(QStringLiteral("note"));
    if (m.durationMs) out.insert(QStringLiteral("durationMs"));
    if (m.author) out.insert(QStringLiteral("author"));
    for (auto it = m.extras.constBegin(); it != m.extras.constEnd(); ++it) {
        out.insert(it.key());
    }
    return out;
}

void diffDocumentFields(const schema::Document& a, const schema::Document& b, QSet<QString>& out) {
    if (a.workingColorSpaceVersion() != b.workingColorSpaceVersion()) out.insert(QStringLiteral("workingColorSpaceVersion"));
    if (a.dropFrame() != b.dropFrame()) out.insert(QStringLiteral("dropFrame"));
    if (requiredFieldDiffers(a, b, schema::Document::Field::Id, a.id(), b.id())) out.insert(QStringLiteral("id"));
    if (requiredFieldDiffers(a, b, schema::Document::Field::ProjectId, a.projectId(), b.projectId())) out.insert(QStringLiteral("projectId"));
    if (a.workflowId() != b.workflowId()) out.insert(QStringLiteral("workflowId"));
    if (requiredFieldDiffers(a, b, schema::Document::Field::Name, a.name(), b.name())) out.insert(QStringLiteral("name"));
    if (requiredFieldDiffers(a, b, schema::Document::Field::Fps, a.fps(), b.fps())) out.insert(QStringLiteral("fps"));
    if (requiredFieldDiffers(a, b, schema::Document::Field::Width, a.width(), b.width())) out.insert(QStringLiteral("width"));
    if (requiredFieldDiffers(a, b, schema::Document::Field::Height, a.height(), b.height())) out.insert(QStringLiteral("height"));
    if (requiredFieldDiffers(a, b, schema::Document::Field::DurationMs, a.durationMs(), b.durationMs())) out.insert(QStringLiteral("durationMs"));
    if (a.has(schema::Document::Field::Tracks) != b.has(schema::Document::Field::Tracks)) out.insert(QStringLiteral("tracks"));
    if (!optionalListEqual(a.trackFolders(), b.trackFolders())) out.insert(QStringLiteral("trackFolders"));
    if (a.has(schema::Document::Field::Clips) != b.has(schema::Document::Field::Clips)) out.insert(QStringLiteral("clips"));
    if (a.has(schema::Document::Field::Markers) != b.has(schema::Document::Field::Markers)) out.insert(QStringLiteral("markers"));
    if (!optionalListEqual(a.storyboardMaterializations(), b.storyboardMaterializations())) out.insert(QStringLiteral("storyboardMaterializations"));
    if (!optionalListEqual(a.transcript(), b.transcript())) out.insert(QStringLiteral("transcript"));
    if (a.scriptEnabled() != b.scriptEnabled()) out.insert(QStringLiteral("scriptEnabled"));
    if (a.tempo() != b.tempo()) out.insert(QStringLiteral("tempo"));
    if (a.master != b.master) out.insert(QStringLiteral("master"));
    if (a.music() != b.music()) out.insert(QStringLiteral("music"));
    if (a.setup() != b.setup()) out.insert(QStringLiteral("setup"));
    if (a.templateId() != b.templateId()) out.insert(QStringLiteral("templateId"));
    if (a.source() != b.source()) out.insert(QStringLiteral("source"));
    if (!optionalListEqual(a.mediaTracks(), b.mediaTracks())) out.insert(QStringLiteral("mediaTracks"));
    if (a.camera2d() != b.camera2d()) out.insert(QStringLiteral("camera2d"));
    if (requiredFieldDiffers(a, b, schema::Document::Field::CreatedAt, a.createdAt(), b.createdAt())) out.insert(QStringLiteral("createdAt"));
    if (requiredFieldDiffers(a, b, schema::Document::Field::UpdatedAt, a.updatedAt(), b.updatedAt())) out.insert(QStringLiteral("updatedAt"));
    if (a.schemaVersion() != b.schemaVersion()) out.insert(QStringLiteral("schemaVersion"));
    diffExtras(a.extras, b.extras, out);
}

void recordClipNoteDiff(const QString& clipId,
                        const std::optional<schema::List<schema::MidiNote>>& beforeNotes,
                        const std::optional<schema::List<schema::MidiNote>>& afterNotes,
                        ChangeSet& out,
                        DiffStats* stats) {
    out.noteClipIds.insert(clipId);
    static const schema::List<schema::MidiNote> empty;
    const auto& a = beforeNotes ? *beforeNotes : empty;
    const auto& b = afterNotes ? *afterNotes : empty;
    auto ranges = diffNoteRanges(a, b, stats);
    if (!ranges.isEmpty()) {
        out.noteRanges.insert(clipId, std::move(ranges));
    }
}

void diffTracksStructural(const schema::Rows<schema::TimelineTrack>& a,
                          const schema::Rows<schema::TimelineTrack>& b,
                          ChangeSet& out,
                          DiffStats* stats) {
    QHash<QString, const schema::TimelineTrack*> prev;
    QStringList oldIds;
    oldIds.reserve(static_cast<qsizetype>(a.size()));
    immer::for_each_chunk(a, [&](const schema::Box<schema::TimelineTrack>* first,
                                 const schema::Box<schema::TimelineTrack>* last) {
        for (auto it = first; it != last; ++it) {
            const auto& track = it->get();
            prev.insert(track.id, &track);
            oldIds.append(track.id);
        }
    });

    QStringList newIds;
    newIds.reserve(static_cast<qsizetype>(b.size()));
    immer::for_each_chunk(b, [&](const schema::Box<schema::TimelineTrack>* first,
                                 const schema::Box<schema::TimelineTrack>* last) {
        for (auto it = first; it != last; ++it) {
            const auto& track = it->get();
            newIds.append(track.id);
            const auto* oldTrack = prev.take(track.id);
            if (oldTrack == &track) { continue; }
            if (stats) { ++stats->rowsCompared; }
            if (!oldTrack) {
                auto fields = allTrackFieldNames(track);
                if (!fields.isEmpty()) { out.tracks.insert(track.id, std::move(fields)); }
            } else {
                auto fields = diffTrackFields(*oldTrack, track);
                if (!fields.isEmpty()) { out.tracks.insert(track.id, std::move(fields)); }
            }
        }
    });

    for (auto it = prev.constBegin(); it != prev.constEnd(); ++it) {
        if (stats) { ++stats->rowsCompared; }
        auto fields = allTrackFieldNames(*it.value());
        if (!fields.isEmpty()) { out.tracks.insert(it.key(), std::move(fields)); }
    }
    out.tracksStructural = (oldIds != newIds);
    if (!out.tracks.isEmpty() || out.tracksStructural) {
        out.documentFields.insert(QStringLiteral("tracks"));
    }
}

void diffTracks(const schema::Rows<schema::TimelineTrack>& a,
                const schema::Rows<schema::TimelineTrack>& b,
                ChangeSet& out,
                DiffStats* stats) {
    if (a.identity() == b.identity()) { return; }
    if (a.size() != b.size()) {
        diffTracksStructural(a, b, out, stats);
        return;
    }

    bool structural = false;
    detail::walkEqualSizeFlexVectorDiff(a, b, [&](std::size_t,
                                const schema::Box<schema::TimelineTrack>* ptrA,
                                const schema::Box<schema::TimelineTrack>* ptrB,
                                std::size_t count) {
        if (structural) { return; }
        for (std::size_t i = 0; i < count; ++i) {
            const auto& trackA = ptrA[i].get();
            const auto& trackB = ptrB[i].get();
            if (&trackA == &trackB) { continue; }
            if (stats) { ++stats->rowsCompared; }
            if (trackA.id != trackB.id) {
                structural = true;
                return;
            }
            auto fields = diffTrackFields(trackA, trackB);
            if (!fields.isEmpty()) { out.tracks.insert(trackB.id, std::move(fields)); }
        }
    }, stats);

    if (structural) {
        out.tracks.clear();
        diffTracksStructural(a, b, out, stats);
        return;
    }
    if (!out.tracks.isEmpty()) {
        out.documentFields.insert(QStringLiteral("tracks"));
    }
}

void diffClipsStructural(const schema::Rows<schema::TimelineClip>& a,
                         const schema::Rows<schema::TimelineClip>& b,
                         ChangeSet& out,
                         DiffStats* stats) {
    QHash<QString, const schema::TimelineClip*> prev;
    QStringList oldIds;
    oldIds.reserve(static_cast<qsizetype>(a.size()));
    immer::for_each_chunk(a, [&](const schema::Box<schema::TimelineClip>* first,
                                 const schema::Box<schema::TimelineClip>* last) {
        for (auto it = first; it != last; ++it) {
            const auto& clip = it->get();
            prev.insert(clip.id, &clip);
            oldIds.append(clip.id);
        }
    });

    QStringList newIds;
    newIds.reserve(static_cast<qsizetype>(b.size()));
    immer::for_each_chunk(b, [&](const schema::Box<schema::TimelineClip>* first,
                                 const schema::Box<schema::TimelineClip>* last) {
        for (auto it = first; it != last; ++it) {
            const auto& clip = it->get();
            newIds.append(clip.id);
            const auto* oldClip = prev.take(clip.id);
            if (oldClip == &clip) { continue; }
            if (stats) { ++stats->rowsCompared; }
            if (!oldClip) {
                auto fields = allClipFieldNames(clip);
                if (fields.contains(QStringLiteral("notes"))) {
                    recordClipNoteDiff(clip.id, std::nullopt, clip.notes, out, stats);
                }
                if (!fields.isEmpty()) { out.clips.insert(clip.id, std::move(fields)); }
            } else {
                auto fields = diffClipFields(*oldClip, clip);
                if (fields.contains(QStringLiteral("notes"))) {
                    recordClipNoteDiff(clip.id, oldClip->notes, clip.notes, out, stats);
                }
                if (!fields.isEmpty()) { out.clips.insert(clip.id, std::move(fields)); }
            }
        }
    });

    for (auto it = prev.constBegin(); it != prev.constEnd(); ++it) {
        if (stats) { ++stats->rowsCompared; }
        auto fields = allClipFieldNames(*it.value());
        if (fields.contains(QStringLiteral("notes"))) {
            recordClipNoteDiff(it.key(), it.value()->notes, std::nullopt, out, stats);
        }
        if (!fields.isEmpty()) { out.clips.insert(it.key(), std::move(fields)); }
    }
    out.clipsStructural = (oldIds != newIds);
    if (!out.clips.isEmpty() || out.clipsStructural) {
        out.documentFields.insert(QStringLiteral("clips"));
    }
}

void diffClips(const schema::Rows<schema::TimelineClip>& a,
               const schema::Rows<schema::TimelineClip>& b,
               ChangeSet& out,
               DiffStats* stats) {
    if (a.identity() == b.identity()) { return; }
    if (a.size() != b.size()) {
        diffClipsStructural(a, b, out, stats);
        return;
    }

    bool structural = false;
    detail::walkEqualSizeFlexVectorDiff(a, b, [&](std::size_t,
                                const schema::Box<schema::TimelineClip>* ptrA,
                                const schema::Box<schema::TimelineClip>* ptrB,
                                std::size_t count) {
        if (structural) { return; }
        for (std::size_t i = 0; i < count; ++i) {
            const auto& clipA = ptrA[i].get();
            const auto& clipB = ptrB[i].get();
            if (&clipA == &clipB) { continue; }
            if (stats) { ++stats->rowsCompared; }
            if (clipA.id != clipB.id) {
                structural = true;
                return;
            }
            auto fields = diffClipFields(clipA, clipB);
            if (fields.contains(QStringLiteral("notes"))) {
                recordClipNoteDiff(clipB.id, clipA.notes, clipB.notes, out, stats);
            }
            if (!fields.isEmpty()) { out.clips.insert(clipB.id, std::move(fields)); }
        }
    }, stats);

    if (structural) {
        out.clips.clear();
        out.noteClipIds.clear();
        out.noteRanges.clear();
        diffClipsStructural(a, b, out, stats);
        return;
    }
    if (!out.clips.isEmpty()) {
        out.documentFields.insert(QStringLiteral("clips"));
    }
}

void diffMarkersStructural(const schema::List<schema::TimelineMarker>& a,
                           const schema::List<schema::TimelineMarker>& b,
                           ChangeSet& out,
                           DiffStats* stats) {
    QHash<QString, const schema::TimelineMarker*> prev;
    QStringList oldIds;
    oldIds.reserve(static_cast<qsizetype>(a.size()));
    immer::for_each_chunk(a, [&](const schema::TimelineMarker* first, const schema::TimelineMarker* last) {
        for (auto it = first; it != last; ++it) {
            prev.insert(it->id, it);
            oldIds.append(it->id);
        }
    });

    QStringList newIds;
    newIds.reserve(static_cast<qsizetype>(b.size()));
    immer::for_each_chunk(b, [&](const schema::TimelineMarker* first, const schema::TimelineMarker* last) {
        for (auto it = first; it != last; ++it) {
            newIds.append(it->id);
            const auto* oldMarker = prev.take(it->id);
            if (oldMarker == it) { continue; }
            if (stats) { ++stats->rowsCompared; }
            if (!oldMarker) {
                auto fields = allMarkerFieldNames(*it);
                if (!fields.isEmpty()) { out.markers.insert(it->id, std::move(fields)); }
            } else {
                auto fields = diffMarkerFields(*oldMarker, *it);
                if (!fields.isEmpty()) { out.markers.insert(it->id, std::move(fields)); }
            }
        }
    });

    for (auto it = prev.constBegin(); it != prev.constEnd(); ++it) {
        if (stats) { ++stats->rowsCompared; }
        auto fields = allMarkerFieldNames(*it.value());
        if (!fields.isEmpty()) { out.markers.insert(it.key(), std::move(fields)); }
    }
    out.markersStructural = (oldIds != newIds);
    if (!out.markers.isEmpty() || out.markersStructural) {
        out.documentFields.insert(QStringLiteral("markers"));
    }
}

void diffMarkers(const schema::List<schema::TimelineMarker>& a,
                 const schema::List<schema::TimelineMarker>& b,
                 ChangeSet& out,
                 DiffStats* stats) {
    if (a.identity() == b.identity()) { return; }
    if (a.size() != b.size()) {
        diffMarkersStructural(a, b, out, stats);
        return;
    }

    bool structural = false;
    detail::walkEqualSizeFlexVectorDiff(a, b, [&](std::size_t,
                                const schema::TimelineMarker* ptrA,
                                const schema::TimelineMarker* ptrB,
                                std::size_t count) {
        if (structural) { return; }
        for (std::size_t i = 0; i < count; ++i) {
            if (ptrA[i] == ptrB[i]) { continue; }
            if (stats) { ++stats->rowsCompared; }
            if (ptrA[i].id != ptrB[i].id) {
                structural = true;
                return;
            }
            auto fields = diffMarkerFields(ptrA[i], ptrB[i]);
            if (!fields.isEmpty()) { out.markers.insert(ptrB[i].id, std::move(fields)); }
        }
    }, stats);

    if (structural) {
        out.markers.clear();
        diffMarkersStructural(a, b, out, stats);
        return;
    }
    if (!out.markers.isEmpty()) {
        out.documentFields.insert(QStringLiteral("markers"));
    }
}

}  // namespace

QSet<QString> diffMarkerFields(const schema::TimelineMarker& a, const schema::TimelineMarker& b) {
    QSet<QString> out;
    if (requiredFieldDiffers(a, b, schema::TimelineMarker::Field::Id, a.id, b.id)) out.insert(QStringLiteral("id"));
    if (requiredFieldDiffers(a, b, schema::TimelineMarker::Field::TimeMs, a.timeMs, b.timeMs)) out.insert(QStringLiteral("timeMs"));
    if (requiredFieldDiffers(a, b, schema::TimelineMarker::Field::Label, a.label, b.label)) out.insert(QStringLiteral("label"));
    if (a.color != b.color) out.insert(QStringLiteral("color"));
    if (a.note != b.note) out.insert(QStringLiteral("note"));
    if (a.durationMs != b.durationMs) out.insert(QStringLiteral("durationMs"));
    if (a.author != b.author) out.insert(QStringLiteral("author"));
    diffExtras(a.extras, b.extras, out);
    return out;
}

QSet<QString> diffTrackFields(const schema::TimelineTrack& a, const schema::TimelineTrack& b) {
    QSet<QString> out;
    if (requiredFieldDiffers(a, b, schema::TimelineTrack::Field::Id, a.id, b.id)) out.insert(QStringLiteral("id"));
    if (requiredFieldDiffers(a, b, schema::TimelineTrack::Field::Name, a.name, b.name)) out.insert(QStringLiteral("name"));
    if (requiredFieldDiffers(a, b, schema::TimelineTrack::Field::Type, a.type, b.type)) out.insert(QStringLiteral("type"));
    if (requiredFieldDiffers(a, b, schema::TimelineTrack::Field::Index, a.index, b.index)) out.insert(QStringLiteral("index"));
    if (a.folderId != b.folderId) out.insert(QStringLiteral("folderId"));
    if (requiredFieldDiffers(a, b, schema::TimelineTrack::Field::Visible, a.visible, b.visible)) out.insert(QStringLiteral("visible"));
    if (requiredFieldDiffers(a, b, schema::TimelineTrack::Field::Locked, a.locked, b.locked)) out.insert(QStringLiteral("locked"));
    if (a.muted != b.muted) out.insert(QStringLiteral("muted"));
    if (a.solo != b.solo) out.insert(QStringLiteral("solo"));
    if (a.heightPx != b.heightPx) out.insert(QStringLiteral("heightPx"));
    if (!optionalListEqual(a.effects, b.effects)) out.insert(QStringLiteral("effects"));
    if (a.instrument != b.instrument) out.insert(QStringLiteral("instrument"));
    if (a.volumeDb != b.volumeDb) out.insert(QStringLiteral("volumeDb"));
    if (a.pan != b.pan) out.insert(QStringLiteral("pan"));
    if (!optionalListEqual(a.chords, b.chords)) out.insert(QStringLiteral("chords"));
    if (!optionalListEqual(a.automation, b.automation)) out.insert(QStringLiteral("automation"));
    if (a.automationMode != b.automationMode) out.insert(QStringLiteral("automationMode"));
    if (a.musicRole != b.musicRole) out.insert(QStringLiteral("musicRole"));
    if (a.stepTemplate != b.stepTemplate) out.insert(QStringLiteral("stepTemplate"));
    diffExtras(a.extras, b.extras, out);
    return out;
}

QSet<QString> diffClipFields(const schema::TimelineClip& a, const schema::TimelineClip& b) {
    QSet<QString> out;
    if (requiredFieldDiffers(a, b, schema::TimelineClip::Field::Id, a.id, b.id)) out.insert(QStringLiteral("id"));
    if (requiredFieldDiffers(a, b, schema::TimelineClip::Field::TrackId, a.trackId, b.trackId)) out.insert(QStringLiteral("trackId"));
    if (requiredFieldDiffers(a, b, schema::TimelineClip::Field::StartMs, a.startMs, b.startMs)) out.insert(QStringLiteral("startMs"));
    if (requiredFieldDiffers(a, b, schema::TimelineClip::Field::DurationMs, a.durationMs, b.durationMs)) out.insert(QStringLiteral("durationMs"));
    if (a.inPointMs != b.inPointMs) out.insert(QStringLiteral("inPointMs"));
    if (a.outPointMs != b.outPointMs) out.insert(QStringLiteral("outPointMs"));
    if (requiredFieldDiffers(a, b, schema::TimelineClip::Field::MediaType, a.mediaType, b.mediaType)) out.insert(QStringLiteral("mediaType"));
    if (requiredFieldDiffers(a, b, schema::TimelineClip::Field::SourceType, a.sourceType, b.sourceType)) out.insert(QStringLiteral("sourceType"));
    if (requiredFieldDiffers(a, b, schema::TimelineClip::Field::Status, a.status, b.status)) out.insert(QStringLiteral("status"));
    if (requiredFieldDiffers(a, b, schema::TimelineClip::Field::Locked, a.locked, b.locked)) out.insert(QStringLiteral("locked"));
    if (requiredListDiffers(a, b, schema::TimelineClip::Field::Versions, a.versions(), b.versions())) out.insert(QStringLiteral("versions"));
    if (a.opacity != b.opacity) out.insert(QStringLiteral("opacity"));
    if (a.volumeDb != b.volumeDb) out.insert(QStringLiteral("volumeDb"));
    if (a.fadeInMs != b.fadeInMs) out.insert(QStringLiteral("fadeInMs"));
    if (a.fadeOutMs != b.fadeOutMs) out.insert(QStringLiteral("fadeOutMs"));
    if (a.transform != b.transform) out.insert(QStringLiteral("transform"));
    if (!optionalListEqual(a.notes, b.notes)) out.insert(QStringLiteral("notes"));
    if (!optionalListEqual(a.controllers, b.controllers)) out.insert(QStringLiteral("controllers"));
    if (requiredFieldDiffers(a, b, schema::TimelineClip::Field::Name, a.name(), b.name())) out.insert(QStringLiteral("name"));
    if (!optionalListEqual(a.effects, b.effects)) out.insert(QStringLiteral("effects"));
    if (!optionalListEqual(a.animations, b.animations)) out.insert(QStringLiteral("animations"));
    if (!optionalListEqual(a.audioEffects, b.audioEffects)) out.insert(QStringLiteral("audioEffects"));
    if (!optionalListEqual(a.paramCurves, b.paramCurves)) out.insert(QStringLiteral("paramCurves"));
    // A shared cold part has no changed optional field (D26). A required field
    // also compares its omitted bit, which stays inline.
    if (&a.cold() != &b.cold()) {
        if (a.transitionIn() != b.transitionIn()) out.insert(QStringLiteral("transitionIn"));
        if (a.trackBinding() != b.trackBinding()) out.insert(QStringLiteral("trackBinding"));
        if (a.reframe() != b.reframe()) out.insert(QStringLiteral("reframe"));
        if (a.timeRemap() != b.timeRemap()) out.insert(QStringLiteral("timeRemap"));
        if (a.loopLengthMs() != b.loopLengthMs()) out.insert(QStringLiteral("loopLengthMs"));
        if (a.transpose() != b.transpose()) out.insert(QStringLiteral("transpose"));
        if (a.velocityOffset() != b.velocityOffset()) out.insert(QStringLiteral("velocityOffset"));
        if (a.quantize() != b.quantize()) out.insert(QStringLiteral("quantize"));
        if (a.bindingKind() != b.bindingKind()) out.insert(QStringLiteral("bindingKind"));
        if (a.workflowId() != b.workflowId()) out.insert(QStringLiteral("workflowId"));
        if (a.selectedOutputNodeId() != b.selectedOutputNodeId()) out.insert(QStringLiteral("selectedOutputNodeId"));
        if (a.paramOverrides() != b.paramOverrides()) out.insert(QStringLiteral("paramOverrides"));
        if (a.prompt() != b.prompt()) out.insert(QStringLiteral("prompt"));
        if (a.negativePrompt() != b.negativePrompt()) out.insert(QStringLiteral("negativePrompt"));
        if (a.provider() != b.provider()) out.insert(QStringLiteral("provider"));
        if (a.model() != b.model()) out.insert(QStringLiteral("model"));
        if (a.voice() != b.voice()) out.insert(QStringLiteral("voice"));
        if (a.sourceClipId() != b.sourceClipId()) out.insert(QStringLiteral("sourceClipId"));
        if (a.linkId() != b.linkId()) out.insert(QStringLiteral("linkId"));
        if (a.width() != b.width()) out.insert(QStringLiteral("width"));
        if (a.height() != b.height()) out.insert(QStringLiteral("height"));
        if (a.aspectRatio() != b.aspectRatio()) out.insert(QStringLiteral("aspectRatio"));
        if (a.resolution() != b.resolution()) out.insert(QStringLiteral("resolution"));
        if (a.referenceImageIds() != b.referenceImageIds()) out.insert(QStringLiteral("referenceImageIds"));
        if (a.referenceEntityIds() != b.referenceEntityIds()) out.insert(QStringLiteral("referenceEntityIds"));
        if (a.strength() != b.strength()) out.insert(QStringLiteral("strength"));
        if (a.numInferenceSteps() != b.numInferenceSteps()) out.insert(QStringLiteral("numInferenceSteps"));
        if (a.seed() != b.seed()) out.insert(QStringLiteral("seed"));
        if (a.dependencyHash() != b.dependencyHash()) out.insert(QStringLiteral("dependencyHash"));
        if (a.lastGeneratedHash() != b.lastGeneratedHash()) out.insert(QStringLiteral("lastGeneratedHash"));
        if (a.currentAssetId() != b.currentAssetId()) out.insert(QStringLiteral("currentAssetId"));
        if (a.activeTakeId() != b.activeTakeId()) out.insert(QStringLiteral("activeTakeId"));
        if (a.thumbnailAssetId() != b.thumbnailAssetId()) out.insert(QStringLiteral("thumbnailAssetId"));
        if (a.waveformAssetId() != b.waveformAssetId()) out.insert(QStringLiteral("waveformAssetId"));
        if (a.storyboardBoardId() != b.storyboardBoardId()) out.insert(QStringLiteral("storyboardBoardId"));
        if (a.storyboardShotId() != b.storyboardShotId()) out.insert(QStringLiteral("storyboardShotId"));
        if (a.storyboardElementId() != b.storyboardElementId()) out.insert(QStringLiteral("storyboardElementId"));
        if (a.storyboardElementRole() != b.storyboardElementRole()) out.insert(QStringLiteral("storyboardElementRole"));
        if (a.storyboardMaterializationBaseline() != b.storyboardMaterializationBaseline()) out.insert(QStringLiteral("storyboardMaterializationBaseline"));
        if (a.scriptId() != b.scriptId()) out.insert(QStringLiteral("scriptId"));
        if (a.scriptLineId() != b.scriptLineId()) out.insert(QStringLiteral("scriptLineId"));
        if (a.beatId() != b.beatId()) out.insert(QStringLiteral("beatId"));
        if (a.muted() != b.muted()) out.insert(QStringLiteral("muted"));
        if (a.hidden() != b.hidden()) out.insert(QStringLiteral("hidden"));
        if (a.blendMode() != b.blendMode()) out.insert(QStringLiteral("blendMode"));
        if (a.speedMultiplier() != b.speedMultiplier()) out.insert(QStringLiteral("speedMultiplier"));
        if (a.speedBaked() != b.speedBaked()) out.insert(QStringLiteral("speedBaked"));
        if (a.fadeInShape() != b.fadeInShape()) out.insert(QStringLiteral("fadeInShape"));
        if (a.fadeOutShape() != b.fadeOutShape()) out.insert(QStringLiteral("fadeOutShape"));
        if (a.audioRole() != b.audioRole()) out.insert(QStringLiteral("audioRole"));
        if (a.bypassedFixedEffects() != b.bypassedFixedEffects()) out.insert(QStringLiteral("bypassedFixedEffects"));
        if (a.layout() != b.layout()) out.insert(QStringLiteral("layout"));
        if (a.flexItem() != b.flexItem()) out.insert(QStringLiteral("flexItem"));
        if (a.repeater() != b.repeater()) out.insert(QStringLiteral("repeater"));
        if (a.motionBlur() != b.motionBlur()) out.insert(QStringLiteral("motionBlur"));
        if (a.steppedTime() != b.steppedTime()) out.insert(QStringLiteral("steppedTime"));
        if (a.temporalEcho() != b.temporalEcho()) out.insert(QStringLiteral("temporalEcho"));
        if (a.borderRadius() != b.borderRadius()) out.insert(QStringLiteral("borderRadius"));
        if (a.crop() != b.crop()) out.insert(QStringLiteral("crop"));
        if (a.textStyle() != b.textStyle()) out.insert(QStringLiteral("textStyle"));
        if (a.shapeStyle() != b.shapeStyle()) out.insert(QStringLiteral("shapeStyle"));
        if (a.model3dStyle() != b.model3dStyle()) out.insert(QStringLiteral("model3dStyle"));
        if (a.caption() != b.caption()) out.insert(QStringLiteral("caption"));
        if (a.speaker() != b.speaker()) out.insert(QStringLiteral("speaker"));
        if (a.paragraphId() != b.paragraphId()) out.insert(QStringLiteral("paragraphId"));
        if (a.labelColor() != b.labelColor()) out.insert(QStringLiteral("labelColor"));
        if (!optionalListEqual(a.animationLinks(), b.animationLinks())) out.insert(QStringLiteral("animationLinks"));
        if (a.parentId() != b.parentId()) out.insert(QStringLiteral("parentId"));
        if (a.sourceScene() != b.sourceScene()) out.insert(QStringLiteral("sourceScene"));
        if (a.mask() != b.mask()) out.insert(QStringLiteral("mask"));
        if (a.matte() != b.matte()) out.insert(QStringLiteral("matte"));
        if (a.generatedMatte() != b.generatedMatte()) out.insert(QStringLiteral("generatedMatte"));
        if (a.compositionId() != b.compositionId()) out.insert(QStringLiteral("compositionId"));
        if (a.compositionParams() != b.compositionParams()) out.insert(QStringLiteral("compositionParams"));
        if (a.harmony() != b.harmony()) out.insert(QStringLiteral("harmony"));
        if (a.pattern() != b.pattern()) out.insert(QStringLiteral("pattern"));
        if (a.patternPhaseTicks() != b.patternPhaseTicks()) out.insert(QStringLiteral("patternPhaseTicks"));
        if (a.patternRowCycles() != b.patternRowCycles()) out.insert(QStringLiteral("patternRowCycles"));
    }
    diffExtras(a.extras, b.extras, out);
    return out;
}

QList<QPair<qsizetype, qsizetype>> diffNoteRanges(const schema::List<schema::MidiNote>& before,
                                                  const schema::List<schema::MidiNote>& after,
                                                  DiffStats* stats) {
    QList<QPair<qsizetype, qsizetype>> ranges;
    if (before.identity() == after.identity()) { return ranges; }

    if (before.size() == after.size()) {
        detail::walkEqualSizeFlexVectorDiff(before, after, [&](std::size_t offset,
                                             const schema::MidiNote* ptrA,
                                             const schema::MidiNote* ptrB,
                                             std::size_t count) {
            qsizetype first = -1;
            for (std::size_t i = 0; i < count; ++i) {
                if (stats) { ++stats->notesCompared; }
                const bool different = ptrA[i] != ptrB[i];
                if (different && first < 0) {
                    first = static_cast<qsizetype>(offset + i);
                } else if (!different && first >= 0) {
                    appendRange(ranges, first, static_cast<qsizetype>(offset + i - 1));
                    first = -1;
                }
            }
            if (first >= 0) {
                appendRange(ranges, first, static_cast<qsizetype>(offset + count - 1));
            }
        }, stats);
        return ranges;
    }

    // Different lengths (insert / append / erase): skip shared prefix chunks via immer::for_each_chunk.
    const auto chunksA = collectChunks(before);
    const auto chunksB = collectChunks(after);
    std::size_t ia = 0, ib = 0;
    std::size_t posA = 0, posB = 0;
    qsizetype first = -1;
    std::size_t index = 0;

    while (ia < chunksA.size() && ib < chunksB.size()) {
        const auto& ca = chunksA[ia];
        const auto& cb = chunksB[ib];
        const std::size_t lenA = static_cast<std::size_t>(ca.last - ca.first);
        const std::size_t lenB = static_cast<std::size_t>(cb.last - cb.first);
        if (posA == 0 && posB == 0 && ca.first == cb.first && lenA == lenB) {
            if (stats) { ++stats->chunksVisited; }
            if (first >= 0) {
                appendRange(ranges, first, static_cast<qsizetype>(index - 1));
                first = -1;
            }
            index += lenA;
            ++ia;
            ++ib;
            continue;
        }
        const std::size_t step = std::min(lenA - posA, lenB - posB);
        if (stats) { ++stats->chunksVisited; ++stats->leavesCompared; }
        for (std::size_t k = 0; k < step; ++k) {
            if (stats) { ++stats->notesCompared; }
            const bool different = ca.first[posA + k] != cb.first[posB + k];
            if (different && first < 0) {
                first = static_cast<qsizetype>(index + k);
            } else if (!different && first >= 0) {
                appendRange(ranges, first, static_cast<qsizetype>(index + k - 1));
                first = -1;
            }
        }
        index += step;
        posA += step;
        posB += step;
        if (posA == lenA) { ++ia; posA = 0; }
        if (posB == lenB) { ++ib; posB = 0; }
    }

    const std::size_t maxSize = std::max(before.size(), after.size());
    if (index < maxSize) {
        if (first < 0) { first = static_cast<qsizetype>(index); }
        appendRange(ranges, first, static_cast<qsizetype>(maxSize - 1));
    } else if (first >= 0) {
        appendRange(ranges, first, static_cast<qsizetype>(index - 1));
    }
    return ranges;
}

ChangeSet diff(const schema::Root& before, const schema::Root& after, DiffStats* stats) {
    ChangeSet out;
    if (before == after) { return out; }
    if (!before || !after) {
        out.fullReplacement = true;
        return out;
    }
    diffDocumentFields(*before, *after, out.documentFields);
    diffTracks(before->tracks, after->tracks, out, stats);
    diffClips(before->clips, after->clips, out, stats);
    diffMarkers(before->markers, after->markers, out, stats);
    return out;
}

}  // namespace nt::app
