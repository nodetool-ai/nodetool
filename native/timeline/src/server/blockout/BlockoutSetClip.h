#pragma once

// The clip and placement rules of a blockout set (web model3dSet.ts and
// addModelToSet.ts), without the server calls. Pure functions, any thread.

#include <QJsonObject>
#include <QList>
#include <QString>

namespace nt::server {

// The lens a new set's camera starts on, millimetres.
inline constexpr double kBlockoutSetLensMm = 35.0;
// What a set's clip clears the frame to: scene content, darker than the lit
// grey ground, so the horizon reads in the first frame.
inline constexpr const char* kBlockoutSetBackground = "#7d828a";

// The clip that films a new set: the asset's model3d clip with a free camera at
// eye height looking at the origin, over an opaque background. `name` names the
// clip; empty keeps the asset's name without its extension.
QJsonObject blockoutSetClip(const QJsonObject& asset, const QString& trackId, double startMs, const QString& name);

// Where a new model stands: on the ground under the point a free camera looks
// at, so it lands in the shot. No target (an orbit or scene camera) is the origin.
QList<double> groundPointUnder(const QList<double>& cameraTarget);

}  // namespace nt::server
