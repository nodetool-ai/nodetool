#pragma once
#include "NativeGameTypes.h"
#include "assets/PreparedAssets.h"
#include "core/Error.h"
#include "core/RuntimeTypes.h"
#include <QByteArray>
#include <QImage>
#include <QSize>
#include <QString>
#include <cstdint>
#include <map>
#include <memory>
#include <span>
#include <utility>
#include <vector>

namespace nodetool::game {
// Prepared on the GUI thread; immutable after construction and shared across
// GUI and render threads via std::shared_ptr<const RenderFonts>. Destructor
// dispatches Qt font-handle removal back to the GUI thread.
struct RenderFonts {
  std::map<std::string, QString> families;
  std::map<std::string, QString> styles;
  std::map<std::string, int> weights;
  std::map<std::string, double> baselineRatios;
  std::vector<int> handles;
  ~RenderFonts();
  RenderFonts() = default;
  RenderFonts(const RenderFonts &) = delete;
  RenderFonts &operator=(const RenderFonts &) = delete;
};

// The verified bytes of a document's HUD fonts, within the HUD font budget.
// A value type: it crosses threads by move.
struct HudFontBytes {
  std::vector<std::pair<std::string, QByteArray>> fonts;
};

// Any thread. Reads and budgets the font assets of `manifest`.
HudFontBytes readHudFonts3DTyped(PreparedAssets &assets,
                                 std::span<const schema::NativeGameAsset> manifest);
// GUI thread only: registers the fonts with QFontDatabase.
std::shared_ptr<const RenderFonts> buildHudFonts3D(const HudFontBytes &bytes);
// GUI thread only. readHudFonts3DTyped, then buildHudFonts3D.
std::shared_ptr<const RenderFonts>
prepareHudFonts3DTyped(PreparedAssets &assets,
                       std::span<const schema::NativeGameAsset> manifest);
HudLayout3D layoutHud3DTyped(const schema::NativeGame3dDocument &document,
                             const schema::NativeFrame3D &frame,
                             const std::shared_ptr<const RenderFonts> &fonts);
QImage paintHud3DTyped(const schema::NativeGame3dDocument &document,
                       const schema::NativeFrame3D &frame, QSize size,
                       const std::shared_ptr<const RenderFonts> &fonts);

// Any thread. A cheap key over every input paintHud3DTyped reads: the HUD
// canvas size, the resolved UI nodes (frame UI or document UI), safe-area
// insets, the output size and the font set. Equal fingerprints paint equal
// images. `visible` is false only when the painted image is fully transparent,
// so skipping its premultiplied-alpha draw is exact. It is true whenever
// painting would throw (bad canvas, node budget, unsupported widget), so the
// caller still reaches the paint and reports the same error.
struct Hud3DFingerprint {
  std::uint64_t hash = 0;
  bool visible = false;
  bool operator==(const Hud3DFingerprint &) const = default;
};
Hud3DFingerprint
fingerprintHud3DTyped(const schema::NativeGame3dDocument &document,
                      const schema::NativeFrame3D &frame, QSize size,
                      const std::shared_ptr<const RenderFonts> &fonts);
} // namespace nodetool::game
