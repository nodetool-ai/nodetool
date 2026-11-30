// Derived from georgi/fablesynth (https://github.com/georgi/fablesynth) at
// commit af55d51 / ae9fca7.
// FableSynth is published under PolyForm Noncommercial 1.0.0. Its author, who
// also maintains NodeTool, contributes this code to NodeTool under NodeTool's
// licence (AGPL-3.0).
#pragma once

#include <QJsonObject>

namespace nt::midi {

// Registers `bass.setPreset` and `bass.setParams` in `nt::app::registerEdit`.
void registerBassEdits();

}  // namespace nt::midi
