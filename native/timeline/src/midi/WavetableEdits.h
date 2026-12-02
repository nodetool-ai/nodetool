// Document edits for the native WT-1 wavetable synth.
#pragma once

#include <QJsonObject>

namespace nt::midi {

// Registers `wavetable.setPreset` and `wavetable.setParams` in `nt::app::registerEdit`.
void registerWavetableEdits();

}  // namespace nt::midi
