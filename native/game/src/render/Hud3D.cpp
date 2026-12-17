#include "Hud3D.h"
#include <QCoreApplication>
#include <QFontDatabase>
#include <QFontMetricsF>
#include <QGuiApplication>
#include <QPainter>
#include <QRawFont>
#include <QThread>
#include <algorithm>
#include <bit>
#include <cmath>
#include <cstdint>
#include <functional>
#include <set>
#include <type_traits>
#include <variant>

namespace nodetool::game {
namespace {
struct HudNodeCommon {
  const std::string &id;
  const std::optional<std::string> &parent;
  const std::optional<schema::NativeGameUiTreeNodesItemPanelAnchor> &anchor;
  const std::optional<schema::NativeGameUiTreeNodesItemPanelAnchor> &pivot;
  const std::optional<schema::NativeGameUiTreeNodesItemPanelOffset> &offset;
  const std::optional<double> &width;
  const std::optional<double> &height;
  const std::optional<bool> &visible;
  const std::optional<double> &opacity;
};

struct ResolvedHudUi {
  std::span<const schema::NativeGameUiTreeNodesItem> nodes;
  bool safeArea = false;
  schema::NativeGameUiFrameInsets insets{};
};

struct PlacedHudNode3D {
  const schema::NativeGameUiTreeNodesItem *node = nullptr;
  double x = 0.0;
  double y = 0.0;
  double width = 0.0;
  double height = 0.0;
  double opacity = 1.0;
};

struct PlacedHudLayout3D {
  double width = 1280.0;
  double height = 720.0;
  std::vector<PlacedHudNode3D> placed;
};

HudNodeCommon hudNodeCommon(const schema::NativeGameUiTreeNodesItem &item) {
  return std::visit(
      [](const auto &node) -> HudNodeCommon {
        using T = std::decay_t<decltype(node)>;
        if constexpr (std::is_same_v<T, schema::OpaqueJson>) {
          throw Error("unsupported", "Unsupported native 3D HUD widget");
        } else {
          return HudNodeCommon{node.id,      node.parent, node.anchor,
                               node.pivot,   node.offset, node.width,
                               node.height,  node.visible, node.opacity};
        }
      },
      item);
}

QFont hudFont(const schema::NativeGameUiTreeNodesItemText &node,
              const std::shared_ptr<const RenderFonts> &fonts) {
  QFont result(QStringLiteral("sans-serif"));
  const std::string id = node.fontId.value_or(std::string{});
  if (!id.empty()) {
    if (!fonts || !fonts->families.contains(id)) {
      throw Error("asset", "HUD font not prepared: " + id);
    }
    result.setFamily(fonts->families.at(id));
    if (fonts->styles.contains(id)) {
      result.setStyleName(fonts->styles.at(id));
    }
  }
  result.setPixelSize(
      std::max(1, static_cast<int>(std::lround(node.size.value_or(16.0)))));
  result.setWeight(QFont::DemiBold);
  result.setHintingPreference(QFont::PreferFullHinting);
  if (fonts && !id.empty() && fonts->weights.contains(id) &&
      fonts->weights.at(id) < 600) {
    const double regularAdvance =
        QFontMetricsF(result).horizontalAdvance(QStringLiteral("H"));
    result.setWeight(QFont::Bold);
    // Qt adds synthetic-bold advance while Canvas preserves the face's advance.
    const double syntheticAdvance =
        QFontMetricsF(result).horizontalAdvance(QStringLiteral("H"));
    result.setLetterSpacing(QFont::AbsoluteSpacing,
                            regularAdvance - syntheticAdvance);
  }
  return result;
}

QColor hudColor(const std::optional<std::string> &value, const char *fallback) {
  if (!value.has_value()) {
    return QColor(fallback);
  }
  QColor result(QString::fromStdString(*value));
  return result.isValid() ? result : QColor(fallback);
}

ResolvedHudUi resolveHudUi(const schema::NativeGame3dDocument &document,
                           const schema::NativeFrame3D &frame) {
  ResolvedHudUi resolved;
  if (frame.ui.has_value()) {
    resolved.nodes = frame.ui->nodes;
    resolved.safeArea = frame.ui->safeArea;
    if (resolved.safeArea && frame.ui->insets.has_value()) {
      resolved.insets = *frame.ui->insets;
    }
    return resolved;
  }
  if (document.ui.has_value()) {
    resolved.nodes = document.ui->nodes;
    resolved.safeArea = document.ui->safeArea.value_or(false);
  }
  return resolved;
}

std::pair<double, double>
hudCanvasSize(const schema::NativeGame3dDocument &document) {
  double width = 1280.0;
  double height = 720.0;
  if (document.presentation.has_value()) {
    const auto &presentation = *document.presentation;
    if (!presentation.omittedFields_.test(1)) {
      width = presentation.hudWidth;
    }
    if (!presentation.omittedFields_.test(2)) {
      height = presentation.hudHeight;
    }
  }
  return {width, height};
}

bool hudCanvasValid(double width, double height) {
  return std::isfinite(width) && std::isfinite(height) && width > 0.0 &&
         height > 0.0 && width <= 8192.0 && height <= 8192.0 &&
         width * height <= 16777216.0;
}

// 64-bit FNV-1a over the exact bytes of every value, with presence tags and
// lengths so adjacent fields cannot alias.
class HudHasher {
public:
  void bytes(const void *data, std::size_t size) {
    const auto *p = static_cast<const unsigned char *>(data);
    for (std::size_t i = 0; i < size; ++i) {
      hash_ = (hash_ ^ p[i]) * 0x100000001b3ULL;
    }
  }
  void u64(std::uint64_t value) { bytes(&value, sizeof(value)); }
  void f64(double value) { u64(std::bit_cast<std::uint64_t>(value)); }
  void str(const std::string &value) {
    u64(value.size());
    bytes(value.data(), value.size());
  }
  void str(const QString &value) {
    u64(static_cast<std::uint64_t>(value.size()));
    bytes(value.constData(),
          static_cast<std::size_t>(value.size()) * sizeof(QChar));
  }
  void optF64(const std::optional<double> &value) {
    u64(value.has_value() ? 1 : 0);
    if (value) {
      f64(*value);
    }
  }
  void optStr(const std::optional<std::string> &value) {
    u64(value.has_value() ? 1 : 0);
    if (value) {
      str(*value);
    }
  }
  void optBool(const std::optional<bool> &value) {
    u64(value.has_value() ? (*value ? 2 : 1) : 0);
  }
  template <typename E> void optEnum(const std::optional<E> &value) {
    u64(value.has_value() ? 1 : 0);
    if (value) {
      u64(static_cast<std::uint64_t>(*value));
    }
  }
  template <typename P> void optPoint(const std::optional<P> &value) {
    u64(value.has_value() ? 1 : 0);
    if (value) {
      f64(value->x);
      f64(value->y);
    }
  }
  [[nodiscard]] std::uint64_t value() const { return hash_; }

private:
  std::uint64_t hash_ = 0xcbf29ce484222325ULL;
};

void hashHudNode(HudHasher &hasher,
                 const schema::NativeGameUiTreeNodesItem &item) {
  hasher.u64(item.index());
  std::visit(
      [&](const auto &node) {
        using T = std::decay_t<decltype(node)>;
        if constexpr (!std::is_same_v<T, schema::OpaqueJson>) {
          hasher.str(node.kind);
          hasher.str(node.id);
          hasher.optStr(node.parent);
          hasher.optPoint(node.anchor);
          hasher.optPoint(node.pivot);
          hasher.optPoint(node.offset);
          hasher.optF64(node.width);
          hasher.optF64(node.height);
          hasher.optBool(node.visible);
          hasher.optF64(node.opacity);
          hasher.optStr(node.color);
        }
        if constexpr (std::is_same_v<T,
                                     schema::NativeGameUiTreeNodesItemPanel>) {
          hasher.optF64(node.cornerRadius);
        } else if constexpr (std::is_same_v<
                                 T, schema::NativeGameUiTreeNodesItemText>) {
          hasher.optF64(node.size);
          hasher.optStr(node.fontId);
          hasher.str(node.text);
          hasher.optEnum(node.align);
        } else if constexpr (std::is_same_v<
                                 T, schema::NativeGameUiTreeNodesItemBar>) {
          hasher.optF64(node.value);
          hasher.optF64(node.max);
          hasher.optStr(node.background);
          hasher.optEnum(node.direction);
        }
      },
      item);
}

void hashHudFonts(HudHasher &hasher,
                  const std::shared_ptr<const RenderFonts> &fonts) {
  hasher.u64(reinterpret_cast<std::uintptr_t>(fonts.get()));
  if (!fonts) {
    return;
  }
  // Contents too, so a new font set at a freed address still differs.
  hasher.u64(fonts->families.size());
  for (const auto &[id, family] : fonts->families) {
    hasher.str(id);
    hasher.str(family);
  }
  hasher.u64(fonts->styles.size());
  for (const auto &[id, style] : fonts->styles) {
    hasher.str(id);
    hasher.str(style);
  }
  hasher.u64(fonts->weights.size());
  for (const auto &[id, weight] : fonts->weights) {
    hasher.str(id);
    hasher.u64(static_cast<std::uint64_t>(static_cast<std::int64_t>(weight)));
  }
  hasher.u64(fonts->baselineRatios.size());
  for (const auto &[id, ratio] : fonts->baselineRatios) {
    hasher.str(id);
    hasher.f64(ratio);
  }
}

PlacedHudLayout3D
computeHudLayout3DTyped(const schema::NativeGame3dDocument &document,
                        const schema::NativeFrame3D &frame,
                        const std::shared_ptr<const RenderFonts> &fonts) {
  const auto [width, height] = hudCanvasSize(document);
  if (!hudCanvasValid(width, height)) {
    throw Error("resource_limit", "3D HUD canvas budget exceeded");
  }

  const auto ui = resolveHudUi(document, frame);
  if (ui.nodes.size() > 256) {
    throw Error("resource_limit", "3D HUD node budget exceeded");
  }

  std::map<std::string, std::vector<const schema::NativeGameUiTreeNodesItem *>>
      children;
  for (const auto &node : ui.nodes) {
    if (std::holds_alternative<schema::OpaqueJson>(node)) {
      throw Error("unsupported", "Unsupported native 3D HUD widget");
    }
    const auto common = hudNodeCommon(node);
    if (!common.visible.value_or(true)) {
      continue;
    }
    children[common.parent.value_or(std::string())].push_back(&node);
  }

  std::map<std::string, QSizeF> sizes;
  std::set<std::string> placed;
  const auto sizeOf = [&](const schema::NativeGameUiTreeNodesItem &item) {
    const auto common = hudNodeCommon(item);
    const auto known = sizes.find(common.id);
    if (known != sizes.end()) {
      return known->second;
    }
    QSizeF size(common.width.value_or(0.0), common.height.value_or(0.0));
    if (const auto *textNode =
            std::get_if<schema::NativeGameUiTreeNodesItemText>(&item)) {
      const auto text = QString::fromStdString(textNode->text);
      const auto textFont = hudFont(*textNode, fonts);
      const QFontMetricsF metrics(textFont);
      if (!textNode->width.has_value()) {
        size.setWidth(metrics.horizontalAdvance(text));
      }
      if (!textNode->height.has_value()) {
        size.setHeight(textNode->size.value_or(16.0) * 1.25);
      }
    }
    sizes.emplace(common.id, size);
    return size;
  };

  PlacedHudLayout3D result;
  result.width = width;
  result.height = height;
  result.placed.reserve(ui.nodes.size());

  std::function<void(const schema::NativeGameUiTreeNodesItem &, QRectF, double)>
      place;
  place = [&](const schema::NativeGameUiTreeNodesItem &item, QRectF parent,
              double inherited) {
    const auto common = hudNodeCommon(item);
    if (!placed.insert(common.id).second) {
      return;
    }
    const auto size = sizeOf(item);
    const auto anchor = common.anchor.value_or(
        schema::NativeGameUiTreeNodesItemPanelAnchor{});
    const auto pivot = common.pivot.value_or(anchor);
    const auto offset = common.offset.value_or(
        schema::NativeGameUiTreeNodesItemPanelOffset{});
    const double x = parent.x() + anchor.x * parent.width() -
                     pivot.x * size.width() + offset.x;
    const double y = parent.y() + anchor.y * parent.height() -
                     pivot.y * size.height() + offset.y;
    const double opacity = inherited * common.opacity.value_or(1.0);
    result.placed.push_back(
        PlacedHudNode3D{&item, x, y, size.width(), size.height(), opacity});
    if (const auto childIt = children.find(common.id);
        childIt != children.end()) {
      for (const auto *child : childIt->second) {
        place(*child, QRectF(x, y, size.width(), size.height()), opacity);
      }
    }
  };

  const double left = ui.safeArea ? ui.insets.left : 0.0;
  const double right = ui.safeArea ? ui.insets.right : 0.0;
  const double top = ui.safeArea ? ui.insets.top : 0.0;
  const double bottom = ui.safeArea ? ui.insets.bottom : 0.0;
  if (const auto rootIt = children.find(std::string());
      rootIt != children.end()) {
    for (const auto *node : rootIt->second) {
      place(*node,
            QRectF(left, top, std::max(0.0, width - left - right),
                   std::max(0.0, height - top - bottom)),
            1.0);
    }
  }
  return result;
}
} // namespace

RenderFonts::~RenderFonts() {
  auto handlesToRemove = std::move(handles);
  auto *app = QCoreApplication::instance();
  if (!app) {
    return;
  }
  const auto remove = [ids = std::move(handlesToRemove)] {
    for (const auto id : ids) {
      QFontDatabase::removeApplicationFont(id);
    }
  };
  if (QThread::currentThread() == app->thread()) {
    remove();
  } else {
    QMetaObject::invokeMethod(app, remove, Qt::QueuedConnection);
  }
}

HudFontBytes readHudFonts3DTyped(PreparedAssets &assets,
                                 std::span<const schema::NativeGameAsset> manifest) {
  HudFontBytes result;
  std::size_t total = 0;
  for (const auto &asset : manifest) {
    if (asset.kind != schema::NativeGameAssetKind::Font) {
      continue;
    }
    const auto bytes = assets.bytes(asset.id);
    if (result.fonts.size() >= 32 || bytes->empty() || bytes->size() > 16 * 1024 * 1024 ||
        total + bytes->size() > 64 * 1024 * 1024) {
      throw Error("resource_limit", "HUD font byte budget exceeded");
    }
    total += bytes->size();
    result.fonts.emplace_back(asset.id,
                              QByteArray(reinterpret_cast<const char *>(bytes->data()),
                                         static_cast<qsizetype>(bytes->size())));
  }
  return result;
}

std::shared_ptr<const RenderFonts> buildHudFonts3D(const HudFontBytes &bytes) {
  auto *app = QGuiApplication::instance();
  if (!app || QThread::currentThread() != app->thread()) {
    throw Error("render", "HUD fonts must be prepared on the GUI thread");
  }
  auto result = std::make_shared<RenderFonts>();
  for (const auto &[id, data] : bytes.fonts) {
    const auto handle = QFontDatabase::addApplicationFontFromData(data);
    if (handle < 0) {
      throw Error("asset", "Cannot decode HUD font: " + id);
    }
    result->handles.push_back(handle);
    const auto families = QFontDatabase::applicationFontFamilies(handle);
    if (families.empty()) {
      throw Error("asset", "HUD font has no family: " + id);
    }
    result->families.emplace(id, families.front());
    const QRawFont raw(data, 16, QFont::PreferDefaultHinting);
    if (!raw.isValid()) {
      throw Error("asset", "HUD font face unavailable: " + id);
    }
    result->styles.emplace(id, raw.styleName());
    result->weights.emplace(id, raw.weight());
    QRawFont metricFace = raw;
    metricFace.setPixelSize(1024);
    result->baselineRatios.emplace(
        id, metricFace.ascent() / (metricFace.ascent() + metricFace.descent()));
  }
  return result;
}

std::shared_ptr<const RenderFonts>
prepareHudFonts3DTyped(PreparedAssets &assets,
                       std::span<const schema::NativeGameAsset> manifest) {
  auto *app = QGuiApplication::instance();
  if (!app || QThread::currentThread() != app->thread()) {
    throw Error("render", "HUD fonts must be prepared on the GUI thread");
  }
  return buildHudFonts3D(readHudFonts3DTyped(assets, manifest));
}

HudLayout3D layoutHud3DTyped(const schema::NativeGame3dDocument &document,
                             const schema::NativeFrame3D &frame,
                             const std::shared_ptr<const RenderFonts> &fonts) {
  const auto computed = computeHudLayout3DTyped(document, frame, fonts);
  HudLayout3D layout;
  layout.width = computed.width;
  layout.height = computed.height;
  layout.nodes.reserve(computed.placed.size());
  for (const auto &entry : computed.placed) {
    HudLayoutBox3D box;
    box.x = entry.x;
    box.y = entry.y;
    box.width = entry.width;
    box.height = entry.height;
    box.visible = true;
    std::visit(
        [&](const auto &node) {
          using T = std::decay_t<decltype(node)>;
          if constexpr (std::is_same_v<T,
                                       schema::NativeGameUiTreeNodesItemPanel>) {
            box.id = node.id;
            box.kind = node.kind.empty() ? std::string("panel") : node.kind;
          } else if constexpr (std::is_same_v<
                                   T, schema::NativeGameUiTreeNodesItemText>) {
            box.id = node.id;
            box.kind = node.kind.empty() ? std::string("text") : node.kind;
            box.text = node.text;
          } else if constexpr (std::is_same_v<
                                   T, schema::NativeGameUiTreeNodesItemBar>) {
            box.id = node.id;
            box.kind = node.kind.empty() ? std::string("bar") : node.kind;
            box.value = node.value.value_or(0.0);
            box.max = node.max.value_or(1.0);
          }
        },
        *entry.node);
    layout.nodes.push_back(std::move(box));
  }
  return layout;
}

QImage paintHud3DTyped(const schema::NativeGame3dDocument &document,
                       const schema::NativeFrame3D &frame, QSize size,
                       const std::shared_ptr<const RenderFonts> &fonts) {
  const auto computed = computeHudLayout3DTyped(document, frame, fonts);
  const int width = static_cast<int>(std::lround(computed.width));
  const int height = static_cast<int>(std::lround(computed.height));
  QImage image(QSize(width, height), QImage::Format_RGBA8888_Premultiplied);
  image.fill(Qt::transparent);
  QPainter painter(&image);
  painter.setRenderHint(QPainter::Antialiasing);
  painter.setRenderHint(QPainter::TextAntialiasing);
  for (const auto &box : computed.placed) {
    const double x = box.x;
    const double y = box.y;
    const double w = box.width;
    const double h = box.height;
    painter.setOpacity(box.opacity);
    painter.setPen(Qt::NoPen);
    std::visit(
        [&](const auto &node) {
          using T = std::decay_t<decltype(node)>;
          if constexpr (std::is_same_v<T,
                                       schema::NativeGameUiTreeNodesItemPanel>) {
            painter.setBrush(hudColor(node.color, "#1b1f2a"));
            const double radius =
                std::min({node.cornerRadius.value_or(0.0), w / 2.0, h / 2.0});
            if (radius > 0.0) {
              painter.drawRoundedRect(QRectF(x, y, w, h), radius, radius);
            } else {
              painter.drawRect(QRectF(x, y, w, h));
            }
          } else if constexpr (std::is_same_v<
                                   T, schema::NativeGameUiTreeNodesItemBar>) {
            painter.fillRect(QRectF(x, y, w, h),
                             hudColor(node.background, "#1b1f2a"));
            const double maxValue = node.max.value_or(1.0);
            const double rawFraction =
                maxValue > 0.0 ? node.value.value_or(0.0) / maxValue : 0.0;
            const double fraction = std::clamp(rawFraction, 0.0, 1.0);
            const auto direction = node.direction.value_or(
                schema::NativeGameUiTreeNodesItemBarDirection::LeftToRight);
            QRectF fill(x, y, w * fraction, h);
            if (direction ==
                schema::NativeGameUiTreeNodesItemBarDirection::RightToLeft) {
              fill.moveLeft(x + w * (1.0 - fraction));
            } else if (direction ==
                       schema::NativeGameUiTreeNodesItemBarDirection::
                           BottomToTop) {
              fill = QRectF(x, y + h * (1.0 - fraction), w, h * fraction);
            } else if (direction ==
                       schema::NativeGameUiTreeNodesItemBarDirection::
                           TopToBottom) {
              fill = QRectF(x, y, w, h * fraction);
            }
            painter.fillRect(fill, hudColor(node.color, "#4caf50"));
          } else if constexpr (std::is_same_v<
                                   T, schema::NativeGameUiTreeNodesItemText>) {
            const auto text = QString::fromStdString(node.text);
            const auto textFont = hudFont(node, fonts);
            painter.setFont(textFont);
            painter.setPen(hudColor(node.color, "#ffffff"));
            const QFontMetricsF metrics(textFont);
            const auto align = node.align.value_or(
                schema::NativeGameUiTreeNodesItemTextAlign::Left);
            const double advance = metrics.horizontalAdvance(text);
            const double tx =
                align == schema::NativeGameUiTreeNodesItemTextAlign::Right
                    ? x + w - advance
                : align == schema::NativeGameUiTreeNodesItemTextAlign::Center
                    ? x + (w - advance) / 2.0
                    : x;
            const std::string fontId = node.fontId.value_or(std::string{});
            const double baselineRatio =
                fonts && !fontId.empty() &&
                        fonts->baselineRatios.contains(fontId)
                    ? fonts->baselineRatios.at(fontId)
                    : metrics.ascent() / (metrics.ascent() + metrics.descent());
            const double emAscent = textFont.pixelSize() * baselineRatio;
            painter.drawText(QPointF(tx, y + emAscent), text);
          }
        },
        *box.node);
  }
  painter.end();
  return image.size() == size ? image
                              : image.scaled(size, Qt::IgnoreAspectRatio,
                                             Qt::SmoothTransformation);
}

Hud3DFingerprint
fingerprintHud3DTyped(const schema::NativeGame3dDocument &document,
                      const schema::NativeFrame3D &frame, QSize size,
                      const std::shared_ptr<const RenderFonts> &fonts) {
  HudHasher hasher;
  const auto [width, height] = hudCanvasSize(document);
  hasher.f64(width);
  hasher.f64(height);
  hasher.u64(static_cast<std::uint32_t>(size.width()));
  hasher.u64(static_cast<std::uint32_t>(size.height()));
  const auto ui = resolveHudUi(document, frame);
  hasher.u64(ui.safeArea ? 1 : 0);
  hasher.f64(ui.insets.top);
  hasher.f64(ui.insets.right);
  hasher.f64(ui.insets.bottom);
  hasher.f64(ui.insets.left);
  hasher.u64(ui.nodes.size());
  bool anyVisible = false;
  bool failing = !hudCanvasValid(width, height) || ui.nodes.size() > 256;
  for (const auto &node : ui.nodes) {
    hashHudNode(hasher, node);
    if (std::holds_alternative<schema::OpaqueJson>(node)) {
      failing = true;
    } else if (hudNodeCommon(node).visible.value_or(true)) {
      anyVisible = true;
    }
  }
  hashHudFonts(hasher, fonts);
  return Hud3DFingerprint{hasher.value(), anyVisible || failing};
}
} // namespace nodetool::game
