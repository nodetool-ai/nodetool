#include "AudioRoleJson.h"

#include "app/EditRegistry.h"
#include "edit/ChannelEdits.h"
#include "audio/automation/Automation.h"
#include "model/TimelineTypes.h"

#include <QPair>
#include <QSet>
#include <QUuid>

#include <algorithm>
#include <cmath>
#include <optional>

namespace nt::audioroles {

QString roleLabel(const QString& role) {
    if (role == u"dialogue") return QStringLiteral("Dialogue");
    if (role == u"music") return QStringLiteral("Music");
    if (role == u"sfx") return QStringLiteral("SFX");
    if (role == u"ambience") return QStringLiteral("Ambience");
    return {};
}
bool isRole(const QString& role) { return roles().contains(role); }
QString effectiveRole(const QJsonObject& clip) {
    const auto role = clip.value("audioRole").toString();
    if (isRole(role)) return role;
    const auto kind = clip.value("bindingKind").toString();
    if (kind == u"text-to-audio") return QStringLiteral("dialogue");
    if (kind == u"text-to-music") return QStringLiteral("music");
    return {};
}
QString effectiveClipRole(const schema::TimelineClip& clip) {
    const auto role = clip.audioRoleOr();
    if (isRole(role)) return role;
    const auto kind = clip.bindingKindOr();
    if (kind == u"text-to-audio") return QStringLiteral("dialogue");
    if (kind == u"text-to-music") return QStringLiteral("music");
    return {};
}
double defaultTargetLufs(const QString& role) {
    if (role == u"music") return -25;
    if (role == u"sfx") return -21;
    if (role == u"ambience") return -30;
    return -23;
}
bool soundingType(const QString& mediaType) { return mediaType == u"audio" || mediaType == u"video"; }

QJsonObject duckPayload(const QList<DuckEntry>& entries) {
    QJsonArray list;
    for (const auto& e : entries) {
        list.append(QJsonObject{{"trackId", e.trackId}, {"fromMs", e.fromMs}, {"toMs", e.toMs}, {"points", e.points},
                                {"baseDb", e.baseDb}});
    }
    return {{"entries", list}};
}

namespace {

[[maybe_unused]] const bool registeredRole = nt::app::registerEdit("setClipsAudioRole", nt::edit::channel::setClipsAudioRole);
[[maybe_unused]] const bool registeredVolumes = nt::app::registerEdit("setClipsVolumeDb", nt::edit::channel::setClipsVolumeDb);
[[maybe_unused]] const bool registeredDucking = nt::app::registerEdit("applyDucking", nt::edit::channel::applyDucking);

}  // namespace
}  // namespace nt::audioroles
