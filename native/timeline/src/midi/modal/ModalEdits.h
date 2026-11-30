// Ported from RipplerX (https://github.com/tiagolr/ripplerx) at commit 11683a6.
// Copyright (C) 2025 tiagolr (tilr) — GNU General Public License v3.0 (GPL-3.0).
// Compatible with NodeTool's AGPL-3.0; see native/timeline/licenses/GPL-3.0.txt.
#pragma once

#include <QJsonObject>

namespace nt::midi {

// Registers `modal.setPreset` and `modal.setParams` in `nt::app::registerEdit`.
void registerModalEdits();

}  // namespace nt::midi
