#pragma once
#include "NativeGameTypes.h"
#include "assets/PreparedAssets.h"
#include "core/RuntimeTypes.h"
#include "document/Schema.h"
#include <QImage>
#include <QSize>
#include <QString>
#include <map>
#include <memory>
#include <span>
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

std::shared_ptr<const RenderFonts>
prepareHudFonts3DTyped(PreparedAssets &assets,
                       std::span<const schema::NativeGameAsset> manifest);
HudLayout3D layoutHud3DTyped(const schema::NativeGame3dDocument &document,
                             const schema::NativeFrame3D &frame,
                             const std::shared_ptr<const RenderFonts> &fonts);
QImage paintHud3DTyped(const schema::NativeGame3dDocument &document,
                       const schema::NativeFrame3D &frame, QSize size,
                       const std::shared_ptr<const RenderFonts> &fonts);

// Legacy JSON boundary wrappers (retained for Wave 3 callers).
std::shared_ptr<const RenderFonts> prepareHudFonts3D(PreparedAssets &assets,
                                                     const Json &manifest);
Json layoutHud3D(const Json &document, const Json &frame,
                 const std::shared_ptr<const RenderFonts> &fonts);
QImage paintHud3D(const Json &document, const Json &frame, QSize size,
                  const std::shared_ptr<const RenderFonts> &fonts);
} // namespace nodetool::game
