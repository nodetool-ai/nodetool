// Behaviour ported from FilmCraft (https://github.com/storytold/filmcraft), MIT OR Apache-2.0.
#include "FrameHold.h"
#include "app/EditRegistry.h"
#include <QJsonArray>

namespace {
QStringList clipIds(const QJsonObject& payload) {
    QStringList result;
    for (const auto& id : payload.value("clipIds").toArray()) { result.append(id.toString()); }
    return result;
}
nt::app::EditResult done(const nt::framehold::TypedResult& result) {
    if (!result.ok()) { return {}; }
    return {result.root, {}};
}
const bool add = nt::app::registerEdit("frameHold.add", [](const nt::schema::Root& root, const QJsonObject& p) {
    return done(nt::framehold::addFrameHoldTyped(root, clipIds(p), p.value("atMs").toDouble()));
});
const bool insert = nt::app::registerEdit("frameHold.insertSegment", [](const nt::schema::Root& root, const QJsonObject& p) {
    return done(nt::framehold::insertFrameHoldSegmentTyped(root, p.value("clipId").toString(),
        p.value("atMs").toDouble(), p.value("durationMs").toDouble()));
});
const bool options = nt::app::registerEdit("frameHold.options", [](const nt::schema::Root& root, const QJsonObject& p) {
    return done(nt::framehold::setFrameHoldOptionsTyped(root, {clipIds(p), p.value("enabled").toBool(true),
        p.value("holdOn").toString("in"), p.value("playheadMs").toDouble(), p.value("timeMs").toDouble()}));
});
}
