#include "remix/clip/RemixEdit.h"

#include "app/EditRegistry.h"
#include "edit/TypedEdits.h"

#include <QCryptographicHash>
#include <QStringList>

#include <cmath>
#include <limits>
#include <optional>

namespace nt::remix {
namespace {
constexpr double slackMs = 0.5;

int findClip(const QJsonArray& clips, const QString& id) {
    for (int i = 0; i < clips.size(); ++i) {
        if (clips.at(i).toObject().value("id").toString() == id) { return i; }
    }
    return -1;
}
QJsonObject findTrack(const QJsonObject& raw, const QString& id) {
    for (const auto& value : raw.value("tracks").toArray()) {
        if (value.toObject().value("id").toString() == id) { return value.toObject(); }
    }
    return {};
}
bool hasSpeedChange(const QJsonObject& clip) {
    const bool baked = clip.value("speedBaked").toBool();
    if (!baked && clip.contains("speedMultiplier") && std::abs(clip.value("speedMultiplier").toDouble(1.0) - 1.0) > 1e-9) { return true; }
    return !clip.value("timeRemap").toObject().value("keyframes").toArray().isEmpty();
}
QString seconds(double ms) { return QString::number(ms / 1000.0, 'f', 2) + QStringLiteral(" s"); }

// Why a clip of `durationMs` cannot take the place of `clip` on its track, or "".
QString roomRefusal(const QJsonObject& raw, const QJsonObject& clip, double durationMs, const QString& subject) {
    if (durationMs <= clip.value("durationMs").toDouble() + slackMs) { return {}; }
    const auto clips = raw.value("clips").toArray();
    const double start = clip.value("startMs").toDouble();
    const auto trackId = clip.value("trackId").toString();
    double next = std::numeric_limits<double>::infinity();
    for (const auto& value : clips) {
        const auto other = value.toObject();
        if (other.value("id") == clip.value("id") || other.value("trackId").toString() != trackId) { continue; }
        if (other.value("startMs").toDouble() >= start) { next = std::min(next, other.value("startMs").toDouble()); }
    }
    if (start + durationMs <= next + slackMs) { return {}; }
    const auto track = findTrack(raw, trackId);
    const auto name = track.value("name").toString(trackId);
    return QStringLiteral("Not enough room: %1 would be %2 long and would overlap the next clip on %3. Shorten it or move the next clip.")
        .arg(subject, seconds(durationMs), name);
}
QString lockRefusal(const QJsonObject& raw, const QJsonObject& clip) {
    if (clip.value("locked").toBool() || findTrack(raw, clip.value("trackId").toString()).value("locked").toBool()) {
        return QStringLiteral("Unlock the clip to remix it.");
    }
    return {};
}
QJsonObject versionNamed(const QJsonArray& versions, const QString& id) {
    for (const auto& value : versions) {
        if (value.toObject().value("id").toString() == id) { return value.toObject(); }
    }
    return {};
}
QString baselineId(const QString& clipId, const QString& assetId) {
    return QString::fromLatin1(QCryptographicHash::hash((clipId + QStringLiteral(":baseline:") + assetId).toUtf8(), QCryptographicHash::Sha256).toHex().left(32));
}
QString sourceKind(const QJsonObject& clip) {
    static const QStringList known{"imported", "generated", "extended", "inpainted", "object_replace", "video_to_video"};
    const auto kind = clip.value("sourceType").toString();
    return known.contains(kind) ? kind : QStringLiteral("imported");
}
}  // namespace

QJsonObject activeRemix(const QJsonObject& clip) {
    const auto active = clip.value("activeTakeId").toString();
    if (active.isEmpty()) { return {}; }
    const auto take = versionNamed(clip.value("versions").toArray(), active);
    if (take.isEmpty() || take.value("assetId").toString() != clip.value("currentAssetId").toString()) { return {}; }
    return take.value("paramOverridesSnapshot").toObject().value("remix").toObject();
}

std::optional<SourceWindow> sourceWindow(const QJsonObject& clip) {
    const auto meta = activeRemix(clip);
    if (!meta.isEmpty()) {
        const auto asset = meta.value("sourceAssetId").toString();
        const double duration = meta.value("originalDurationMs").toDouble();
        if (asset.isEmpty() || !(duration > 0)) { return std::nullopt; }
        return SourceWindow{asset, meta.value("sourceTakeId").toString(), meta.value("originalInPointMs").toDouble(0), duration};
    }
    const auto asset = clip.value("currentAssetId").toString();
    const double duration = clip.value("durationMs").toDouble();
    if (asset.isEmpty() || !(duration > 0)) { return std::nullopt; }
    const auto versions = clip.value("versions").toArray();
    QString take;
    const auto active = versionNamed(versions, clip.value("activeTakeId").toString());
    if (!active.isEmpty() && active.value("assetId").toString() == asset) {
        take = active.value("id").toString();
    } else {
        for (const auto& value : versions) {
            if (value.toObject().value("assetId").toString() == asset) { take = value.toObject().value("id").toString(); break; }
        }
    }
    return SourceWindow{asset, take, clip.value("inPointMs").toDouble(0), duration};
}

QString takeLabel(double durationMs) {
    const long long total = std::llround(durationMs / 1000.0);
    return QStringLiteral("Remix %1:%2").arg(total / 60).arg(total % 60, 2, 10, QLatin1Char('0'));
}

QString refusal(const QJsonObject& raw, const QString& clipId, double durationMs) {
    const auto clips = raw.value("clips").toArray();
    const int index = findClip(clips, clipId);
    if (index < 0) { return QStringLiteral("The clip no longer exists."); }
    const auto clip = clips.at(index).toObject();
    if (clip.value("mediaType").toString() != QStringLiteral("audio")) { return QStringLiteral("Remix works on audio clips."); }
    if (const auto locked = lockRefusal(raw, clip); !locked.isEmpty()) { return locked; }
    if (clip.value("currentAssetId").toString().isEmpty()) { return QStringLiteral("This clip has no audio to remix."); }
    if (hasSpeedChange(clip)) { return QStringLiteral("Remix does not work on clips with a speed change. Reset the speed first."); }
    if (durationMs > 0) { return roomRefusal(raw, clip, durationMs, QStringLiteral("the remix")); }
    return {};
}

QString revertRefusal(const QJsonObject& raw, const QString& clipId) {
    const auto clips = raw.value("clips").toArray();
    const int index = findClip(clips, clipId);
    if (index < 0) { return QStringLiteral("The clip no longer exists."); }
    const auto clip = clips.at(index).toObject();
    const auto meta = activeRemix(clip);
    if (meta.isEmpty()) { return QStringLiteral("This clip is not a remix."); }
    if (const auto locked = lockRefusal(raw, clip); !locked.isEmpty()) { return QStringLiteral("Unlock the clip to revert it."); }
    return roomRefusal(raw, clip, meta.value("originalDurationMs").toDouble(), QStringLiteral("the original"));
}

QJsonObject applyRemix(QJsonObject raw, const QJsonObject& payload) {
    const auto result = typed::applyRemix(std::make_shared<const schema::Document>(app::parseAndNormalizeDocument(raw)), payload);
    return result.root ? result.root->toJson() : raw;
}
QJsonObject revertRemix(QJsonObject raw, const QJsonObject& payload) {
    const auto result = typed::revertRemix(std::make_shared<const schema::Document>(app::parseAndNormalizeDocument(raw)), payload);
    return result.root ? result.root->toJson() : raw;
}
}  // namespace nt::remix

namespace nt::remix::typed {
namespace {
using schema::ClipVersion;
using schema::TimelineClip;
constexpr double kSlackMs = 0.5;

bool hasSpeedChange(const TimelineClip& clip) {
    if (!clip.speedBakedOr() && (clip.speedMultiplier().has_value() || clip.extras.contains(u"speedMultiplier")) &&
        std::abs(clip.speedMultiplierOr(1.0) - 1.0) > 1e-9) { return true; }
    return nt::edit::hasTimeRemap(clip);
}
bool roomRefused(const edit::DocIndex& index, const TimelineClip& clip, double durationMs) {
    if (durationMs <= clip.durationMsOr() + kSlackMs) { return false; }
    const double start = clip.startMsOr();
    double next = std::numeric_limits<double>::infinity();
    for (std::size_t i = 0; i < index.clipCount(); ++i) {
        const auto& other = index.clipAt(i);
        if (other.idOr() == clip.idOr() || other.trackIdOr() != clip.trackIdOr()) { continue; }
        if (other.startMsOr() >= start) { next = std::min(next, other.startMsOr()); }
    }
    return start + durationMs > next + kSlackMs;
}
bool lockRefused(const edit::DocIndex& index, const TimelineClip& clip) {
    const auto* track = index.track(clip.trackIdOr());
    return clip.lockedOr() || (track && track->lockedOr());
}
const ClipVersion* versionNamed(const TimelineClip& clip, const QString& id) {
    for (const auto& version : clip.versions()) {
        if (version.idOr() == id) { return &version; }
    }
    return nullptr;
}
QJsonObject remixOf(const ClipVersion& take) { return take.paramOverridesSnapshot.toObject().value("remix").toObject(); }
QJsonObject activeMeta(const TimelineClip& clip) {
    const auto active = clip.activeTakeIdOr();
    if (active.isEmpty()) { return {}; }
    const auto* take = versionNamed(clip, active);
    if (!take || take->assetIdOr() != clip.currentAssetIdOr()) { return {}; }
    return remixOf(*take);
}
std::optional<SourceWindow> windowOf(const TimelineClip& clip) {
    const auto meta = activeMeta(clip);
    if (!meta.isEmpty()) {
        const auto asset = meta.value("sourceAssetId").toString();
        const double duration = meta.value("originalDurationMs").toDouble();
        if (asset.isEmpty() || !(duration > 0)) { return std::nullopt; }
        return SourceWindow{asset, meta.value("sourceTakeId").toString(), meta.value("originalInPointMs").toDouble(0), duration};
    }
    const auto asset = clip.currentAssetIdOr();
    const double duration = clip.durationMsOr();
    if (asset.isEmpty() || !(duration > 0)) { return std::nullopt; }
    QString take;
    const auto* active = versionNamed(clip, clip.activeTakeIdOr());
    if (active && active->assetIdOr() == asset) {
        take = active->idOr();
    } else {
        for (const auto& version : clip.versions()) {
            if (version.assetIdOr() == asset) { take = version.idOr(); break; }
        }
    }
    return SourceWindow{asset, take, clip.inPointMsOr(0), duration};
}
QString baselineId(const QString& clipId, const QString& assetId) {
    return QString::fromLatin1(QCryptographicHash::hash((clipId + QStringLiteral(":baseline:") + assetId).toUtf8(), QCryptographicHash::Sha256).toHex().left(32));
}
// Where the source plays when a take switch puts it back: the web only applies a take's window
// when its span is the clip's length, so the span follows the remix.
schema::ClipVersionSourceMapping remixedMapping(schema::ClipVersionSourceMapping mapping, double startMs, double duration) {
    const double rate = mapping.speedBaked.value_or(false) ? 1.0 : mapping.speedMultiplier.value_or(1.0);
    mapping.inPointMs = startMs;
    mapping.outPointMs = startMs + duration * (rate > 0 ? rate : 1.0);
    return mapping;
}
}  // namespace

app::EditResult applyRemix(const schema::Root& root, const QJsonObject& payload) {
    const auto clipId = payload.value("clipId").toString();
    const auto assetId = payload.value("assetId").toString();
    const auto takeId = payload.value("takeId").toString();
    const double duration = payload.value("durationMs").toDouble();
    if (assetId.isEmpty() || takeId.isEmpty() || !std::isfinite(duration) || !(duration > 0)) { return {}; }
    edit::DocIndex index(root);
    const auto at = index.clipIndex(clipId);
    if (!at) { return {}; }
    const auto& source = index.clipAt(*at);
    if (source.mediaTypeOr() != u"audio" || lockRefused(index, source) || source.currentAssetIdOr().isEmpty() || hasSpeedChange(source) ||
        roomRefused(index, source, duration)) { return {}; }
    if (versionNamed(source, takeId)) { return {}; }
    const auto window = windowOf(source);
    if (!window) { return {}; }

    const auto previous = activeMeta(source);
    const auto createdAt = payload.value("createdAt").toString();
    const bool hasCreatedAt = payload.value("createdAt").isString();
    const QString dependencyHash = source.dependencyHash().value_or(QString());
    QString sourceTake = window->takeId;
    auto versions = source.versions();
    if (sourceTake.isEmpty()) {
        sourceTake = baselineId(clipId, window->assetId);
        schema::ClipVersionSourceMapping mapping;
        mapping.inPointMs = source.inPointMs;
        mapping.outPointMs = source.outPointMs;
        mapping.speedMultiplier = source.speedMultiplier();
        mapping.speedBaked = source.speedBaked();
        const bool imported = source.sourceTypeOr() != u"generated";
        ClipVersion baseline;
        baseline = baseline.withId(sourceTake).withAssetId(window->assetId).withStatus(schema::ClipVersionStatus::Success)
                       .withJobId(QString()).withDependencyHash(dependencyHash)
                       .withParamOverridesSnapshot(source.paramOverrides().value_or(QJsonObject{}));
        if (hasCreatedAt) { baseline = baseline.withCreatedAt(createdAt).withWorkflowUpdatedAt(createdAt); }
        else { baseline.setOmitted(ClipVersion::Field::CreatedAt, true); baseline.setOmitted(ClipVersion::Field::WorkflowUpdatedAt, true); }
        baseline.source = imported ? schema::ClipVersionSource::Imported : schema::ClipVersionSource::Generated;
        baseline.sourceMapping = schema::Box<schema::ClipVersionSourceMapping>(remixedMapping(std::move(mapping), window->startMs, duration));
        const double sourceDuration = payload.value("sourceDurationMs").toDouble();
        if (std::isfinite(sourceDuration) && sourceDuration > 0) { baseline.durationMs = sourceDuration; }
        versions = versions.push_back(std::move(baseline));
    } else {
        for (std::size_t i = 0; i < versions.size(); ++i) {
            if (versions[i].idOr() != sourceTake) { continue; }
            auto version = versions[i];
            version.sourceMapping = schema::Box<schema::ClipVersionSourceMapping>(
                remixedMapping(version.sourceMapping ? version.sourceMapping->get() : schema::ClipVersionSourceMapping{}, window->startMs, duration));
            versions = versions.set(i, std::move(version));
            break;
        }
    }

    auto meta = payload.value("remix").toObject();
    meta.insert("version", 1);
    meta.insert("sourceAssetId", window->assetId);
    meta.insert("sourceTakeId", sourceTake);
    meta.insert("originalDurationMs", window->durationMs);
    const bool fromRemix = !previous.isEmpty();
    if (fromRemix) {
        for (const auto* key : {"originalInPointMs", "originalOutPointMs"}) {
            if (previous.contains(key)) { meta.insert(key, previous.value(key)); }
        }
    } else {
        if (source.inPointMs.has_value()) { meta.insert("originalInPointMs", *source.inPointMs); }
        if (source.outPointMs.has_value()) { meta.insert("originalOutPointMs", *source.outPointMs); }
    }
    // The web copies a take's snapshot onto the clip when the take is chosen, so it keeps the clip's own overrides.
    auto snapshot = source.paramOverrides().value_or(QJsonObject{}).toObject();
    snapshot.insert("remix", meta);
    ClipVersion take;
    take = take.withId(takeId).withAssetId(assetId).withStatus(schema::ClipVersionStatus::Success)
               .withJobId(QString()).withDependencyHash(dependencyHash).withParamOverridesSnapshot(snapshot);
    if (hasCreatedAt) { take = take.withCreatedAt(createdAt).withWorkflowUpdatedAt(createdAt); }
    else { take.setOmitted(ClipVersion::Field::CreatedAt, true); take.setOmitted(ClipVersion::Field::WorkflowUpdatedAt, true); }
    take.durationMs = duration;
    take.source = schema::ClipVersionSource::Imported;
    take.label = takeLabel(duration);
    take.parentTakeId = sourceTake;
    schema::ClipVersionSourceMapping whole;
    whole.inPointMs = 0;
    whole.outPointMs = duration;
    take.sourceMapping = schema::Box<schema::ClipVersionSourceMapping>(std::move(whole));
    versions = versions.push_back(std::move(take));

    TimelineClip clip = source.withVersions(std::move(versions)).withDurationMs(duration);
    clip.editCold([&](auto& cold) {
        cold.currentAssetId = assetId;
        cold.activeTakeId = takeId;
    });
    clip.inPointMs = 0;
    clip.outPointMs = duration;
    for (const auto* key : {"currentAssetId", "activeTakeId", "inPointMs", "outPointMs"}) { schema::dropExtrasKey(clip.extras, QString::fromLatin1(key)); }
    edit::ClipChanges changes(index);
    changes.set(*at, std::move(clip));
    return {changes.commit(), {}};
}

app::EditResult revertRemix(const schema::Root& root, const QJsonObject& payload) {
    edit::DocIndex index(root);
    const auto at = index.clipIndex(payload.value("clipId").toString());
    if (!at) { return {}; }
    const auto& source = index.clipAt(*at);
    const auto meta = activeMeta(source);
    if (meta.isEmpty() || lockRefused(index, source) || roomRefused(index, source, meta.value("originalDurationMs").toDouble())) { return {}; }
    TimelineClip clip = source.withDurationMs(meta.value("originalDurationMs").toDouble());
    const auto sourceTake = meta.value("sourceTakeId").toString();
    clip.editCold([&](auto& cold) {
        cold.currentAssetId = meta.value("sourceAssetId").toString();
        if (sourceTake.isEmpty()) { cold.activeTakeId.reset(); } else { cold.activeTakeId = sourceTake; }
        if (cold.paramOverrides && cold.paramOverrides->isObject()) {
            auto overrides = cold.paramOverrides->toObject();
            if (overrides.contains("remix")) { overrides.remove("remix"); cold.paramOverrides = overrides; }
        }
    });
    for (const auto* key : {"currentAssetId", "activeTakeId", "inPointMs", "outPointMs"}) { schema::dropExtrasKey(clip.extras, QString::fromLatin1(key)); }
    if (meta.contains("originalInPointMs")) { clip.inPointMs = meta.value("originalInPointMs").toDouble(); } else { clip.inPointMs.reset(); }
    if (meta.contains("originalOutPointMs")) { clip.outPointMs = meta.value("originalOutPointMs").toDouble(); } else { clip.outPointMs.reset(); }
    edit::ClipChanges changes(index);
    changes.set(*at, std::move(clip));
    return {changes.commit(), {}};
}
}  // namespace nt::remix::typed
