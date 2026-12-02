#pragma once

// Document edits for the native multisample sampler instrument (`type: "sampler"`).

#include <QJsonObject>

namespace nt::midi {

// Registers all `sampler.*` edits in `nt::app::registerEdit`.
void registerSamplerEdits();

}  // namespace nt::midi
