#include "music/MusicEdits.h"

#include "ai/Take.h"
#include "app/EditRegistry.h"
#include "edit/ClipOps.h"
#include "edit/MusicMoveClip.h"
#include "edit/MusicClipEdits.h"
#include "edit/MusicSectionEdits.h"
#include "edit/TimingEdits.h"
#include "edit/TypedEdits.h"
#include "model/DocumentFields.h"
#include "music/MusicRange.h"
#include "music/MusicTime.h"

#include <QCryptographicHash>
#include <QJsonArray>
#include <QSet>
#include <QUuid>

#include <algorithm>
#include <cmath>

namespace nt::music {
namespace {

QString hashId(const QString& text) {
    return QString::fromLatin1(QCryptographicHash::hash(text.toUtf8(), QCryptographicHash::Sha256).toHex().left(32));
}

QJsonObject findTrack(const QJsonObject& raw, const QString& trackId) {
    for (const auto& value : raw.value(u"tracks").toArray()) {
        const auto track = value.toObject();
        if (track.value(u"id").toString() == trackId) {
            return track;
        }
    }
    return {};
}

int clipIndex(const QJsonArray& clips, const QString& clipId) {
    for (qsizetype i = 0; i < clips.size(); ++i) {
        if (clips[i].toObject().value(u"id").toString() == clipId) {
            return static_cast<int>(i);
        }
    }
    return -1;
}

// The placeholder rules: an unlocked audio track and an empty range on it.
bool canPlace(const QJsonObject& raw, const QJsonObject& clip) {
    const auto clipId = clip.value(u"id").toString();
    const auto trackId = clip.value(u"trackId").toString();
    const double start = clip.value(u"startMs").toDouble(std::nan(""));
    const double duration = clip.value(u"durationMs").toDouble(std::nan(""));
    if (clipId.isEmpty() || !std::isfinite(start) || start < 0 || !std::isfinite(duration) || duration <= 0) {
        return false;
    }
    const auto track = findTrack(raw, trackId);
    if (track.isEmpty() || track.value(u"type").toString() != u"audio" || track.value(u"locked").toBool()) {
        return false;
    }
    const auto clips = raw.value(u"clips").toArray();
    if (clipIndex(clips, clipId) >= 0) {
        return false;
    }
    // In frames, as the planner compares them: adjacent bar ranges whose
    // millisecond doubles round across each other still touch, not overlap.
    const auto startFrame = msToFrame(start);
    const auto endFrame = startFrame + msToFrame(duration);
    for (const auto& value : clips) {
        const auto other = value.toObject();
        if (other.value(u"trackId").toString() != trackId || other.value(u"mediaType").toString() != u"audio") {
            continue;
        }
        const auto otherStart = msToFrame(other.value(u"startMs").toDouble());
        const auto otherEnd = otherStart + msToFrame(other.value(u"durationMs").toDouble());
        if (otherStart < endFrame && otherEnd > startFrame) {
            return false;
        }
    }
    return true;
}

bool clipLocked(const QJsonObject& raw, const QJsonObject& clip) {
    if (clip.value(u"locked").toBool()) {
        return true;
    }
    const auto track = findTrack(raw, clip.value(u"trackId").toString());
    return track.isEmpty() || track.value(u"locked").toBool();
}

}  // namespace

QString musicTakeId(const QString& requestId, const QString& assetId) {
    return hashId(requestId + QStringLiteral(":music-take:") + assetId);
}

QJsonObject placeholderClip(const QString& clipId, const QString& trackId, std::int64_t startFrame, std::int64_t endFrame,
                            const QString& prompt, const QString& provider, const QString& model) {
    const double durationMs = frameToMs(endFrame - startFrame);
    return QJsonObject{{"id", clipId},
                       {"trackId", trackId},
                       {"name", prompt.trimmed().left(40)},
                       {"startMs", frameToMs(startFrame)},
                       {"durationMs", durationMs},
                       {"inPointMs", 0},
                       {"outPointMs", durationMs},
                       {"mediaType", "audio"},
                       {"sourceType", "generated"},
                       {"bindingKind", "text-to-music"},
                       {"prompt", prompt.trimmed()},
                       {"provider", provider},
                       {"model", model},
                       {"audioRole", "music"},
                       {"fadeInMs", kPlaceholderFadeMs},
                       {"fadeOutMs", kPlaceholderFadeMs},
                       {"status", "queued"},
                       {"locked", false},
                       {"versions", QJsonArray{}}};
}

QJsonObject insertPlaceholder(QJsonObject raw, const QJsonObject& payload) {
    const auto clip = payload.value(u"clip").toObject();
    if (clip.value(u"mediaType").toString() != u"audio" || !canPlace(raw, clip)) {
        return raw;
    }
    auto clips = raw.value(u"clips").toArray();
    clips.append(clip);
    raw.insert("clips", clips);
    return raw;
}

QJsonObject applyResult(QJsonObject raw, const QJsonObject& payload) {
    const auto task = payload.value(u"task").toString();
    const bool repaint = task == u"repaint";
    if (!repaint && task != u"text2music" && task != u"lego") {
        return raw;
    }
    const auto clipId = payload.value(u"clipId").toString();
    const auto takes = payload.value(u"takes").toArray();
    const auto requestId = payload.value(u"requestId").toString();
    if (clipId.isEmpty() || takes.isEmpty() || requestId.isEmpty()) {
        return raw;
    }
    auto clips = raw.value(u"clips").toArray();
    int index = clipIndex(clips, clipId);
    if (index < 0) {
        const auto insert = payload.value(u"insertClip").toObject();
        if (repaint || insert.value(u"id").toString() != clipId || insert.value(u"mediaType").toString() != u"audio" ||
            !canPlace(raw, insert)) {
            return raw;
        }
        clips.append(insert);
        index = static_cast<int>(clips.size() - 1);
    }
    auto clip = clips[index].toObject();
    if (clipLocked(raw, clip) || clip.value(u"mediaType").toString() != u"audio") {
        return raw;
    }
    const auto createdAt = payload.value(u"createdAt").toString();
    auto versions = clip.value(u"versions").toArray();
    QSet<QString> heldAssets;
    for (const auto& value : versions) {
        heldAssets.insert(value.toObject().value(u"assetId").toString());
    }

    QString parentTakeId;
    if (repaint) {
        // The take of `asset` on the clip; an asset no take holds becomes the
        // "Original" take, with no source mapping (MD14).
        const auto takeOf = [&](const QString& asset) {
            for (const auto& value : versions) {
                const auto version = value.toObject();
                if (version.value(u"assetId").toString() == asset) {
                    return version.value(u"id").toString();
                }
            }
            const auto id = hashId(clipId + QStringLiteral(":baseline:") + asset);
            versions.append(QJsonObject{{"id", id},
                                        {"assetId", asset},
                                        {"status", "success"},
                                        {"createdAt", createdAt},
                                        {"workflowUpdatedAt", createdAt},
                                        {"jobId", ""},
                                        {"dependencyHash", clip.value(u"dependencyHash").toString()},
                                        {"paramOverridesSnapshot", clip.value(u"paramOverrides").toObject()},
                                        {"label", "Original"},
                                        {"source", clip.value(u"sourceType").toString() == u"imported"
                                                       ? QStringLiteral("imported") : QStringLiteral("generated")}});
            heldAssets.insert(asset);
            return id;
        };
        // The audio the request spliced into (its record), which is not the
        // clip's audio when another take became active while the job ran.
        const auto current = clip.value(u"currentAssetId").toString();
        const auto parent = takes.first().toObject().value(u"record").toObject().value(u"splice").toObject()
                                .value(u"parentAssetId").toString(current);
        if (parent.isEmpty()) {
            return raw;
        }
        // The clip's audio stays a take when the result replaces it (TK-5).
        if (!current.isEmpty()) {
            (void)takeOf(current);
        }
        parentTakeId = takeOf(parent);
    }

    // Take labels: a letter per candidate, and a number per segment when the
    // window gave several ("Take A", "Take B2"); a repaint names its bars
    // ("Repaint A · bars 3–4").
    bool segmented = false;
    for (const auto& value : takes) {
        segmented = segmented || value.toObject().value(u"segment").toInt() > 0;
    }
    const auto tempo = sequenceTempo(raw);
    const auto takeLabel = [&](const QJsonObject& take) {
        const auto candidate = take.value(u"candidate").toInt();
        const QString letter = candidate >= 0 && candidate < 26 ? QString(QChar(u'A' + candidate)) : QString::number(candidate + 1);
        if (repaint) {
            const auto record = take.value(u"record").toObject();
            const FrameRange range{record.value(u"targetStartFrame").toInteger(), record.value(u"targetEndFrame").toInteger()};
            if (!tempo || range.endFrame <= range.startFrame) {
                return QStringLiteral("Repaint ") + letter;
            }
            auto bars = barRangeLabel(range, *tempo);
            bars[0] = bars[0].toLower();
            return QStringLiteral("Repaint %1 · %2").arg(letter, bars);
        }
        return QStringLiteral("Take ") + letter + (segmented ? QString::number(take.value(u"segment").toInt() + 1) : QString());
    };

    const auto provider = payload.value(u"provider").toString();
    const auto model = payload.value(u"model").toString();
    const auto prompt = payload.value(u"prompt").toString();
    const auto jobId = payload.value(u"jobId").toString(requestId);
    QString activeTakeId;
    QString activeAssetId;
    for (const auto& value : takes) {
        const auto take = value.toObject();
        const auto assetId = take.value(u"assetId").toString();
        if (assetId.isEmpty()) {
            return raw;
        }
        if (heldAssets.contains(assetId)) {
            continue;
        }
        const auto record = take.value(u"record").toObject();
        QJsonObject version{{"id", musicTakeId(requestId, assetId)},
                            {"assetId", assetId},
                            {"status", "success"},
                            {"createdAt", createdAt},
                            {"workflowUpdatedAt", createdAt},
                            {"jobId", requestId},
                            {"dependencyHash", ""},
                            {"paramOverridesSnapshot",
                             QJsonObject{{"prompt", prompt}, {"provider", provider}, {"model", model}}},
                            {"provider", provider},
                            {"model", model},
                            {"prompt", prompt},
                            {"requestId", requestId},
                            {"batchId", jobId},
                            {"source", "generated"},
                            {"label", takeLabel(take)},
                            {"musicGeneration", record}};
        if (!repaint) {
            const auto start = record.value(u"targetStartFrame");
            const auto end = record.value(u"targetEndFrame");
            if (start.isDouble() && end.isDouble() && end.toDouble() > start.toDouble()) {
                version.insert("durationMs", (end.toDouble() - start.toDouble()) / (static_cast<double>(kSampleRate) / 1000));
            }
        } else {
            version.insert("parentTakeId", parentTakeId);
        }
        versions.append(version);
        heldAssets.insert(assetId);
        if (activeTakeId.isEmpty()) {
            activeTakeId = version.value(u"id").toString();
            activeAssetId = assetId;
        }
    }
    if (activeTakeId.isEmpty()) {
        // Every take is already on the clip: a repeated placement.
        return raw;
    }
    clip.insert("versions", versions);
    clip.insert("currentAssetId", activeAssetId);
    clip.insert("activeTakeId", activeTakeId);
    if (!repaint) {
        clip.insert("status", "generated");
    }
    clips.replace(index, clip);
    raw.insert("clips", clips);
    return raw;
}

QJsonObject recordPrompt(QJsonObject raw, const QJsonObject& payload) {
    const auto prompt = payload.value(u"prompt").toString().trimmed();
    if (prompt.isEmpty() || !raw.value(u"music").isObject()) {
        return raw;
    }
    auto music = raw.value(u"music").toObject();
    const auto history = music.value(u"promptHistory").toArray();
    if (!history.isEmpty() && history.first().toString() == prompt) {
        return raw;
    }
    QJsonArray next{prompt};
    for (const auto& value : history) {
        if (next.size() >= kPromptHistoryCap) {
            break;
        }
        if (value.isString() && value.toString() != prompt) {
            next.append(value);
        }
    }
    music.insert("promptHistory", next);
    raw.insert("music", music);
    return raw;
}

namespace {

// Applies `change` to the unlocked clip `payload.clipId`; the document is unchanged on a refusal.
template <typename Change>
QJsonObject changeTake(QJsonObject raw, const QJsonObject& payload, Change change) {
    auto clips = raw.value(u"clips").toArray();
    const int index = clipIndex(clips, payload.value(u"clipId").toString());
    const auto takeId = payload.value(u"takeId").toString();
    if (index < 0 || takeId.isEmpty()) {
        return raw;
    }
    const auto clip = clips[index].toObject();
    if (clipLocked(raw, clip)) {
        return raw;
    }
    const auto result = change(clip, takeId);
    if (!result.error.isEmpty()) {
        return raw;
    }
    clips.replace(index, result.clip);
    raw.insert("clips", clips);
    return raw;
}

}  // namespace

QJsonObject selectTake(QJsonObject raw, const QJsonObject& payload) {
    return changeTake(std::move(raw), payload, [](const QJsonObject& clip, const QString& takeId) {
        auto result = nt::ai::applyTake(clip, takeId);
        if (result.error.isEmpty()) {
            if (clip.contains(u"status")) {
                result.clip.insert("status", clip.value(u"status"));
            } else {
                result.clip.remove(QStringLiteral("status"));
            }
        }
        return result;
    });
}

QJsonObject deleteTake(QJsonObject raw, const QJsonObject& payload) {
    return changeTake(std::move(raw), payload, nt::ai::deleteTake);
}

// ── The typed edits (edit/TypedEdits.h). The payload stays JSON. ──
namespace {
using schema::TimelineClip;

schema::Root withDocument(schema::Document next) { return std::make_shared<const schema::Document>(std::move(next)); }

const schema::TimelineTrack* trackById(const schema::Document& doc, const QString& id) {
    for (const auto& track : doc.tracks) {
        if (track->idOr() == id) { return &track.get(); }
    }
    return nullptr;
}

std::optional<std::size_t> clipPosition(const schema::Document& doc, const QString& id) {
    for (std::size_t i = 0; i < doc.clips.size(); ++i) {
        if (doc.clips[i]->idOr() == id) { return i; }
    }
    return std::nullopt;
}

// canPlace on typed rows. `clip` is the payload clip.
bool canPlaceTyped(const schema::Document& doc, const QJsonObject& clip) {
    const auto clipId = clip.value(u"id").toString();
    const auto trackId = clip.value(u"trackId").toString();
    const double start = clip.value(u"startMs").toDouble(std::nan(""));
    const double duration = clip.value(u"durationMs").toDouble(std::nan(""));
    if (clipId.isEmpty() || !std::isfinite(start) || start < 0 || !std::isfinite(duration) || duration <= 0) {
        return false;
    }
    const auto* track = trackById(doc, trackId);
    if (!track || track->typeOr() != u"audio" || track->lockedOr()) { return false; }
    if (clipPosition(doc, clipId)) { return false; }
    const auto startFrame = msToFrame(start);
    const auto endFrame = startFrame + msToFrame(duration);
    for (const auto& other : doc.clips) {
        if (other->trackIdOr() != trackId || other->mediaTypeOr() != u"audio") { continue; }
        const auto otherStart = msToFrame(other->startMsOr());
        const auto otherEnd = otherStart + msToFrame(other->durationMsOr());
        if (otherStart < endFrame && otherEnd > startFrame) { return false; }
    }
    return true;
}

// The clip is locked, or its track is missing or locked.
bool clipLockedTyped(const schema::Document& doc, bool locked, const QString& trackId) {
    if (locked) { return true; }
    const auto* track = trackById(doc, trackId);
    return !track || track->lockedOr();
}

app::EditResult appendClip(const schema::Root& root, const QJsonObject& clip) {
    return {withDocument(root->withClips(root->clips.push_back(schema::Box<TimelineClip>(TimelineClip::fromJson(clip))))), {}};  // json-boundary: the payload clip
}

app::EditResult replaceClipAt(const schema::Root& root, std::size_t index, TimelineClip next) {
    if (next == root->clips[index].get()) { return {}; }
    return {withDocument(root->withClips(root->clips.set(index, schema::Box<TimelineClip>(std::move(next))))), {}};
}
}  // namespace

app::EditResult insertPlaceholderEdit(const schema::Root& root, const QJsonObject& payload) {
    if (!root) { return {}; }
    const auto clip = payload.value(u"clip").toObject();
    if (clip.value(u"mediaType").toString() != u"audio" || !canPlaceTyped(*root, clip)) { return {}; }
    return appendClip(root, clip);
}

app::EditResult recordPromptEdit(const schema::Root& root, const QJsonObject& payload) {
    if (!root) { return {}; }
    const auto prompt = payload.value(u"prompt").toString().trimmed();
    if (prompt.isEmpty() || !root->music()) { return {}; }
    auto music = root->music()->get();
    const auto history = music.promptHistory.value_or(std::vector<QString>{});
    if (!history.empty() && history.front() == prompt) { return {}; }
    std::vector<QString> next{prompt};
    for (const auto& value : history) {
        if (static_cast<int>(next.size()) >= kPromptHistoryCap) { break; }
        if (value != prompt) { next.push_back(value); }
    }
    music.promptHistory = std::move(next);
    schema::dropExtrasKey(music.extras, QStringLiteral("promptHistory"));
    auto doc = *root;
    doc.editCold([&](auto& cold) { cold.music = schema::Box<schema::TimelineMusic>(std::move(music)); });
    return {withDocument(std::move(doc)), {}};
}

app::EditResult createMidiClipEdit(const schema::Root& root, const QJsonObject& payload) {
    if (!root) { return {}; }
    const auto& doc = *root;
    const auto trackId = payload.value(u"trackId").toString();
    const double startMs = payload.value(u"startMs").toDouble(std::nan(""));
    const double durationMs = payload.value(u"durationMs").toDouble(std::nan(""));
    if (trackId.isEmpty() || !std::isfinite(startMs) || startMs < 0 || !std::isfinite(durationMs) || durationMs <= 0) {
        return {};
    }
    const auto* track = trackById(doc, trackId);
    if (!track || track->typeOr() != u"midi" || track->lockedOr()) { return {}; }
    const auto startFrame = msToFrame(startMs);
    const auto endFrame = startFrame + msToFrame(durationMs);
    for (const auto& other : doc.clips) {
        if (other->trackIdOr() != trackId) { continue; }
        const auto otherStart = msToFrame(other->startMsOr());
        const auto otherEnd = otherStart + msToFrame(other->durationMsOr());
        if (otherStart < endFrame && otherEnd > startFrame) { return {}; }
    }
    const auto name = payload.value(u"name").toString().trimmed();
    auto clipId = payload.value(u"id").toString();
    if (clipId.isEmpty()) { clipId = QUuid::createUuid().toString(QUuid::Id128); }
    TimelineClip clip;
    clip.id = clipId;
    clip.trackId = trackId;
    clip.startMs = startMs;
    clip.durationMs = durationMs;
    clip.inPointMs = 0.0;
    clip.outPointMs = durationMs;
    clip.mediaType = schema::TimelineClipMediaType::Midi;
    clip.sourceType = schema::TimelineClipSourceType::Generated;
    clip.status = schema::TimelineClipStatus::Generated;
    clip.locked = false;
    clip.notes = schema::List<schema::MidiNote>{};
    clip.editCold([&](auto& cold) { cold.name = name.isEmpty() ? QStringLiteral("MIDI clip") : name; });
    auto next = doc.withClips(doc.clips.push_back(schema::Box<TimelineClip>(std::move(clip))));
    const double endMs = startMs + durationMs;
    if (endMs > doc.durationMsOr()) { next = next.withDurationMs(endMs); }
    return {withDocument(std::move(next)), {}};
}

namespace {
void setStatus(TimelineClip& clip, schema::TimelineClipStatus status) {
    clip.status = status;
    clip.setOmitted(TimelineClip::Field::Status, false);
    schema::dropExtrasKey(clip.extras, QStringLiteral("status"));
}

void setVersions(TimelineClip& clip, schema::List<schema::ClipVersion> versions) {
    clip.editCold([&](auto& cold) { cold.versions = std::move(versions); });
    clip.setOmitted(TimelineClip::Field::Versions, false);
    schema::dropExtrasKey(clip.extras, QStringLiteral("versions"));
}

// nt::ai::applyTake on a typed clip (src/ai/Take.cpp). Returns nothing on a refusal.
// The status that applyTake sets is left out: `music.selectTake` restores the old one.
std::optional<TimelineClip> applyTakeTyped(const TimelineClip& clip, const QString& takeId) {
    using schema::TimelineClipMediaType;
    if (clip.mediaTypeOr() == u"model3d") { return std::nullopt; }
    const schema::ClipVersion* take = nullptr;
    for (const auto& version : clip.versions()) {
        if (version.idOr() == takeId) { take = &version; break; }
    }
    if (!take) { return std::nullopt; }
    if (take->statusOr() != u"success" || take->assetIdOr().isEmpty()) { return std::nullopt; }
    const double duration = clip.durationMsOr();
    const bool video = clip.mediaTypeOr() == u"video";
    const auto takeDuration = take->durationMs;
    if (video && (!std::isfinite(duration) || duration <= 0 || !takeDuration || !std::isfinite(*takeDuration) || *takeDuration <= 0)) {
        return std::nullopt;
    }
    if (take->sourceOr() == u"extended") { return std::nullopt; }
    auto result = clip;
    result.editCold([&](auto& cold) {
        cold.currentAssetId = take->assetIdOr();
        cold.activeTakeId = take->idOr();
        cold.paramOverrides = take->paramOverridesSnapshot;
        cold.lastGeneratedHash = take->dependencyHashOr();
    });
    for (const auto* key : {"currentAssetId", "activeTakeId", "paramOverrides", "lastGeneratedHash"}) {
        schema::dropExtrasKey(result.extras, QLatin1String(key));
    }
    bool mappingApplied = false;
    const bool hasMapping = take->sourceMapping && !(take->sourceMapping->get() == schema::ClipVersionSourceMapping{});
    if (hasMapping) {
        const auto& mapping = take->sourceMapping->get();
        const double speed = mapping.speedBakedOr(false) ? 1.0 : std::max(0.0001, mapping.speedMultiplierOr(1.0));
        const auto copyMapping = [&] {
            result.inPointMs = mapping.inPointMs;
            result.outPointMs = mapping.outPointMs;
            result.editCold([&](auto& cold) {
                cold.speedMultiplier = mapping.speedMultiplier;
                cold.speedBaked = mapping.speedBaked;
            });
            for (const auto* key : {"inPointMs", "outPointMs", "speedMultiplier", "speedBaked"}) {
                schema::dropExtrasKey(result.extras, QLatin1String(key));
            }
        };
        const bool numbers = mapping.inPointMs && mapping.outPointMs;
        if (!mapping.inPointMs || !mapping.outPointMs ||
            std::abs(*mapping.outPointMs - *mapping.inPointMs - duration * speed) < 1.0) {
            mappingApplied = numbers;
            copyMapping();
        } else {
            // The playing take is the one whose asset is current, else the active one.
            const schema::ClipVersion* playing = nullptr;
            for (const auto& version : clip.versions()) {
                if (clip.currentAssetId() && version.assetIdOr() == *clip.currentAssetId()) { playing = &version; break; }
            }
            if (!playing) {
                for (const auto& version : clip.versions()) {
                    if (clip.activeTakeId() && version.idOr() == *clip.activeTakeId()) { playing = &version; break; }
                }
            }
            std::optional<double> offset;
            if (playing && playing->sourceMapping && playing->sourceMapping->get().inPointMs && clip.inPointMs) {
                const auto& playingMapping = playing->sourceMapping->get();
                const double rate = playingMapping.speedBakedOr(false) ? 1.0 : std::max(0.0001, playingMapping.speedMultiplierOr(1.0));
                offset = (*clip.inPointMs - *playingMapping.inPointMs) / rate;
            }
            if (offset && *offset >= -0.5) {
                const double start = *mapping.inPointMs + *offset * speed;
                const double limit = takeDuration ? *takeDuration : std::numeric_limits<double>::infinity();
                if (start + duration * speed <= limit + 0.5) {
                    mappingApplied = true;
                    copyMapping();
                    result.inPointMs = start;
                    result.outPointMs = start + duration * speed;
                }
            }
        }
    }
    if (take->mediaEdit) {
        result.inPointMs = 0;
        result.outPointMs = duration;
        result.editCold([&](auto& cold) {
            cold.speedMultiplier = 1.0;
            cold.speedBaked = true;
            cold.timeRemap.reset();
        });
        for (const auto* key : {"inPointMs", "outPointMs", "speedMultiplier", "speedBaked", "timeRemap"}) {
            schema::dropExtrasKey(result.extras, QLatin1String(key));
        }
    }
    if (video) {
        if (!mappingApplied && takeDuration.value_or(0.0) < duration) { return std::nullopt; }
        if (result.timeRemap() && !result.timeRemap()->get().keyframes.empty()) { return std::nullopt; }
        const double sourceIn = result.inPointMs.value_or(0.0);
        const double rate = result.speedBaked().value_or(false) ? 1.0 : result.speedMultiplier().value_or(1.0);
        const double sourceOut = result.outPointMs.value_or(sourceIn + duration * rate);
        if (!std::isfinite(sourceIn) || sourceIn < 0 || !std::isfinite(rate) || rate <= 0 || !std::isfinite(sourceOut) ||
            sourceOut < sourceIn + duration * rate - 1.0 || sourceOut > takeDuration.value_or(0.0) + 0.5) {
            return std::nullopt;
        }
    }
    return result;
}

// nt::ai::deleteTake on a typed clip. Returns nothing on a refusal.
std::optional<TimelineClip> deleteTakeTyped(const TimelineClip& clip, const QString& takeId) {
    const auto& versions = clip.versions();
    std::optional<std::size_t> index;
    QString active = clip.activeTakeId().value_or(QString());
    const auto asset = clip.currentAssetId().value_or(QString());
    bool matchedAsset = false;
    bool explicitMatchesAsset = false;
    QString assetMatch;
    for (std::size_t i = 0; i < versions.size(); ++i) {
        const auto& take = versions[i];
        if (take.idOr() == takeId) { index = i; }
        if (!matchedAsset && !asset.isEmpty() && take.assetIdOr() == asset) {
            assetMatch = take.idOr();
            matchedAsset = true;
        }
    }
    for (const auto& take : versions) {
        if (!active.isEmpty() && take.idOr() == active && !asset.isEmpty() && take.assetIdOr() == asset) {
            explicitMatchesAsset = true;
            break;
        }
    }
    if (matchedAsset && !explicitMatchesAsset) { active = assetMatch; }
    if (!index || active == takeId) { return std::nullopt; }
    auto result = clip;
    setVersions(result, versions.erase(*index));
    return result;
}

template <typename Change>
app::EditResult changeTakeTyped(const schema::Root& root, const QJsonObject& payload, Change change) {
    if (!root) { return {}; }
    const auto index = clipPosition(*root, payload.value(u"clipId").toString());
    const auto takeId = payload.value(u"takeId").toString();
    if (!index || takeId.isEmpty()) { return {}; }
    const auto& clip = root->clips[*index].get();
    if (clipLockedTyped(*root, clip.lockedOr(), clip.trackIdOr())) { return {}; }
    auto result = change(clip, takeId);
    if (!result) { return {}; }
    return replaceClipAt(root, *index, std::move(*result));
}
}  // namespace

app::EditResult selectTakeEdit(const schema::Root& root, const QJsonObject& payload) {
    return changeTakeTyped(root, payload, applyTakeTyped);
}

app::EditResult deleteTakeEdit(const schema::Root& root, const QJsonObject& payload) {
    return changeTakeTyped(root, payload, deleteTakeTyped);
}

app::EditResult applyResultEdit(const schema::Root& root, const QJsonObject& payload) {
    if (!root) { return {}; }
    const auto& doc = *root;
    const auto task = payload.value(u"task").toString();
    const bool repaint = task == u"repaint";
    if (!repaint && task != u"text2music" && task != u"lego") { return {}; }
    const auto clipId = payload.value(u"clipId").toString();
    const auto takes = payload.value(u"takes").toArray();
    const auto requestId = payload.value(u"requestId").toString();
    if (clipId.isEmpty() || takes.isEmpty() || requestId.isEmpty()) { return {}; }
    const auto position = clipPosition(doc, clipId);
    TimelineClip clip;
    if (!position) {
        const auto insert = payload.value(u"insertClip").toObject();
        if (repaint || insert.value(u"id").toString() != clipId || insert.value(u"mediaType").toString() != u"audio" ||
            !canPlaceTyped(doc, insert)) {
            return {};
        }
        clip = TimelineClip::fromJson(insert);  // json-boundary: the payload clip
    } else {
        clip = doc.clips[*position].get();
    }
    if (clipLockedTyped(doc, clip.lockedOr(), clip.trackIdOr()) || clip.mediaTypeOr() != u"audio") { return {}; }
    const auto createdAt = payload.value(u"createdAt").toString();
    auto versions = clip.versions();
    QSet<QString> heldAssets;
    for (const auto& version : versions) { heldAssets.insert(version.assetIdOr()); }

    QString parentTakeId;
    if (repaint) {
        // The take of `asset` on the clip, or a new "Original" take (MD14).
        const auto takeOf = [&](const QString& asset) {
            for (const auto& version : versions) {
                if (version.assetIdOr() == asset) { return version.idOr(); }
            }
            const auto id = hashId(clipId + QStringLiteral(":baseline:") + asset);
            // The row is built from its wire form.
            versions = versions.push_back(schema::ClipVersion::fromJson(QJsonObject{  // json-boundary: a version row from its wire form
                {"id", id},
                {"assetId", asset},
                {"status", "success"},
                {"createdAt", createdAt},
                {"workflowUpdatedAt", createdAt},
                {"jobId", ""},
                {"dependencyHash", clip.dependencyHash().value_or(QString())},
                {"paramOverridesSnapshot", clip.paramOverrides() ? clip.paramOverrides()->toObject() : QJsonObject{}},
                {"label", "Original"},
                {"source", clip.sourceTypeOr() == u"imported" ? QStringLiteral("imported") : QStringLiteral("generated")}}));
            heldAssets.insert(asset);
            return id;
        };
        const auto current = clip.currentAssetId().value_or(QString());
        const auto parent = takes.first().toObject().value(u"record").toObject().value(u"splice").toObject()
                                .value(u"parentAssetId").toString(current);
        if (parent.isEmpty()) { return {}; }
        if (!current.isEmpty()) { (void)takeOf(current); }
        parentTakeId = takeOf(parent);
    }

    bool segmented = false;
    for (const auto& value : takes) { segmented = segmented || value.toObject().value(u"segment").toInt() > 0; }
    // The tempo of the document, or DEFAULT_TEMPO when it has none (sequenceTempo). Nothing when it cannot be read.
    const auto tempo = [&]() -> std::optional<MusicTempo> {
        MusicTempo value;
        if (doc.tempo()) {
            const auto& t = doc.tempo()->get();
            const double nan = std::nan("");
            value = {t.bpmOr(nan), t.offsetMsOr(nan), double(t.timeSignature.beatsPerBarOr(0)), double(t.timeSignature.beatUnitOr(0))};
            if (!t.timeSignature.has(schema::TimelineTempoTimeSignature::Field::BeatsPerBar) && !t.timeSignature.extras.contains(u"beatsPerBar")) { value.beatsPerBar = nan; }
            if (!t.timeSignature.has(schema::TimelineTempoTimeSignature::Field::BeatUnit) && !t.timeSignature.extras.contains(u"beatUnit")) { value.beatUnit = nan; }
        }
        try {
            assertMusicTempo(value);
        } catch (const std::exception&) {
            return std::nullopt;
        }
        return value;
    }();
    const auto takeLabel = [&](const QJsonObject& take) {
        const auto candidate = take.value(u"candidate").toInt();
        const QString letter = candidate >= 0 && candidate < 26 ? QString(QChar(u'A' + candidate)) : QString::number(candidate + 1);
        if (repaint) {
            const auto record = take.value(u"record").toObject();
            const FrameRange range{record.value(u"targetStartFrame").toInteger(), record.value(u"targetEndFrame").toInteger()};
            if (!tempo || range.endFrame <= range.startFrame) { return QStringLiteral("Repaint ") + letter; }
            auto bars = barRangeLabel(range, *tempo);
            bars[0] = bars[0].toLower();
            return QStringLiteral("Repaint %1 · %2").arg(letter, bars);
        }
        return QStringLiteral("Take ") + letter + (segmented ? QString::number(take.value(u"segment").toInt() + 1) : QString());
    };

    const auto provider = payload.value(u"provider").toString();
    const auto model = payload.value(u"model").toString();
    const auto prompt = payload.value(u"prompt").toString();
    const auto jobId = payload.value(u"jobId").toString(requestId);
    QString activeTakeId;
    QString activeAssetId;
    for (const auto& value : takes) {
        const auto take = value.toObject();
        const auto assetId = take.value(u"assetId").toString();
        if (assetId.isEmpty()) { return {}; }
        if (heldAssets.contains(assetId)) { continue; }
        const auto record = take.value(u"record").toObject();
        QJsonObject version{{"id", musicTakeId(requestId, assetId)},
                            {"assetId", assetId},
                            {"status", "success"},
                            {"createdAt", createdAt},
                            {"workflowUpdatedAt", createdAt},
                            {"jobId", requestId},
                            {"dependencyHash", ""},
                            {"paramOverridesSnapshot", QJsonObject{{"prompt", prompt}, {"provider", provider}, {"model", model}}},
                            {"provider", provider},
                            {"model", model},
                            {"prompt", prompt},
                            {"requestId", requestId},
                            {"batchId", jobId},
                            {"source", "generated"},
                            {"label", takeLabel(take)},
                            {"musicGeneration", record}};
        if (!repaint) {
            const auto start = record.value(u"targetStartFrame");
            const auto end = record.value(u"targetEndFrame");
            if (start.isDouble() && end.isDouble() && end.toDouble() > start.toDouble()) {
                version.insert("durationMs", (end.toDouble() - start.toDouble()) / (static_cast<double>(kSampleRate) / 1000));
            }
        } else {
            version.insert("parentTakeId", parentTakeId);
        }
        // The row is built from its wire form: the generation record is payload data.
        versions = versions.push_back(schema::ClipVersion::fromJson(version));  // json-boundary: the payload generation record
        heldAssets.insert(assetId);
        if (activeTakeId.isEmpty()) {
            activeTakeId = version.value(u"id").toString();
            activeAssetId = assetId;
        }
    }
    if (activeTakeId.isEmpty()) { return {}; }
    setVersions(clip, std::move(versions));
    clip.editCold([&](auto& cold) {
        cold.currentAssetId = activeAssetId;
        cold.activeTakeId = activeTakeId;
    });
    schema::dropExtrasKey(clip.extras, QStringLiteral("currentAssetId"));
    schema::dropExtrasKey(clip.extras, QStringLiteral("activeTakeId"));
    if (!repaint) { setStatus(clip, schema::TimelineClipStatus::Generated); }
    if (!position) {
        return {withDocument(root->withClips(root->clips.push_back(schema::Box<TimelineClip>(std::move(clip))))), {}};
    }
    return replaceClipAt(root, *position, std::move(clip));
}

namespace {

const bool sectionEditsRegistered = [] {
    nt::app::registerEdit(QStringLiteral("insert_time"), nt::edit::section::insertTimeEdit);
    nt::app::registerEdit(QStringLiteral("delete_time"), nt::edit::section::deleteTimeEdit);
    nt::app::registerEdit(QStringLiteral("duplicate_range"), nt::edit::section::duplicateRangeEdit);
    nt::app::registerEdit(QStringLiteral("paste_range"), nt::edit::section::pasteRangeEdit);
    return true;
}();

const bool clipEditsRegistered = [] {
    nt::app::registerEdit(QStringLiteral("loop_clip"), nt::edit::loopClipEdit);
    nt::app::registerEdit(QStringLiteral("split_clip"), nt::edit::splitClipEdit);
    nt::app::registerEdit(QStringLiteral("set_tempo"), nt::edit::setTempoEdit);
    nt::app::registerEdit(QStringLiteral("music.setAutoCrossfade"), nt::edit::setAutoCrossfadeEdit);
    nt::app::registerEdit(QStringLiteral("duplicate_clip"), nt::edit::duplicateClipEdit);
    nt::app::registerEdit(QStringLiteral("join_clips"), nt::edit::joinClipsEdit);
    nt::app::registerEdit(QStringLiteral("set_clip_params"), nt::edit::setClipParamsEdit);
    // A trim moves one edge of a clip and its link group (TimingEdits.h).
    nt::app::registerEdit(QStringLiteral("trim_clip"), [](const nt::schema::Root& root, const QJsonObject& payload) {
        return nt::app::EditResult{nt::edit::timing::trimMusicClip(root, payload), {}};
    });
    // A move changes start times and one track id, so it edits the typed rows and parses no clip.
    nt::app::registerEdit(QStringLiteral("move_clip"), [](const nt::schema::Root& root, const QJsonObject& payload) {
        return nt::app::EditResult{nt::edit::applyMusicMoveClip(root, payload), {}};
    });
    return true;
}();

const bool placeholderRegistered = nt::app::registerEdit("music.insertPlaceholder", insertPlaceholderEdit);
const bool resultRegistered = nt::app::registerEdit("music.applyResult", applyResultEdit);
const bool promptRegistered = nt::app::registerEdit("music.recordPrompt", recordPromptEdit);
const bool selectRegistered = nt::app::registerEdit("music.selectTake", selectTakeEdit);
const bool deleteRegistered = nt::app::registerEdit("music.deleteTake", deleteTakeEdit);
const bool midiClipRegistered = nt::app::registerEdit("music.createMidiClip", createMidiClipEdit);
}  // namespace

}  // namespace nt::music
