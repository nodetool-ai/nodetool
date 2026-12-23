// Behaviour ported from FilmCraft (https://github.com/storytold/filmcraft), MIT OR Apache-2.0.
#pragma once
#include "model/DocumentEdit.h"

#include <QJsonObject>
#include <QStringList>

#include <optional>

namespace nt::framehold {
struct OptionsRequest {
    QStringList clipIds;
    bool enabled = true;
    QString holdOn = "in";
    double playheadMs = 0;
    double timeMs = 0;
};
bool isHold(const QJsonObject& clip);
double sourceMsAt(const QJsonObject& clip, double timelineMs);
// The frame hold edits on the typed rows. `root` is null when the document does not change.
struct TypedResult {
    nt::schema::Root root;
    QStringList clipIds;
    QString error;
    bool unchanged = false;  // the document already says this, which is not a failure to report
    bool ok() const { return error.isEmpty(); }
};
TypedResult addFrameHoldTyped(const nt::schema::Root& root, const QStringList& clipIds, double atMs);
TypedResult insertFrameHoldSegmentTyped(const nt::schema::Root& root, const QString& clipId, double atMs, double durationMs,
                                        const std::optional<QStringList>& syncLockOffTrackIds = std::nullopt);
TypedResult setFrameHoldOptionsTyped(const nt::schema::Root& root, const OptionsRequest& request);
}
