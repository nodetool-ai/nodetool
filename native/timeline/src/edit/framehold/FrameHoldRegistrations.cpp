// Behaviour ported from FilmCraft (https://github.com/storytold/filmcraft), MIT OR Apache-2.0.
#include "FrameHold.h"
#include "app/EditRegistry.h"
#include <QJsonArray>

namespace {
QStringList ids(const QJsonArray& values) {
    QStringList result;
    for (const auto& value : values) { result.append(value.toString()); }
    return result;
}
QStringList clipIds(const QJsonObject& payload) {
    return ids(payload.value("clipIds").toArray());
}
nt::app::EditResult done(const nt::framehold::TypedResult& result) {
    if (!result.ok()) { return {}; }
    return {result.root, {}};
}
const bool add = nt::app::registerEdit("frameHold.add", [](const nt::schema::Root& root, const QJsonObject& p) {
    return done(nt::framehold::addFrameHoldTyped(root, clipIds(p), p.value("atMs").toDouble()));
});
const bool insert = nt::app::registerEdit("frameHold.insertSegment", [](const nt::schema::Root& root, const QJsonObject& p) {
    const auto syncOff = p.value("syncLockOffTrackIds");
    const auto tracks = syncOff.isArray() ? std::optional{ids(syncOff.toArray())} : std::nullopt;
    return done(nt::framehold::insertFrameHoldSegmentTyped(root, p.value("clipId").toString(),
        p.value("atMs").toDouble(), p.value("durationMs").toDouble(), tracks));
});
const bool options = nt::app::registerEdit("frameHold.options", [](const nt::schema::Root& root, const QJsonObject& p) {
    return done(nt::framehold::setFrameHoldOptionsTyped(root, {clipIds(p), p.value("enabled").toBool(true),
        p.value("holdOn").toString("in"), p.value("playheadMs").toDouble(), p.value("timeMs").toDouble()}));
});
}
