#include "CardControls.h"
#include "CardBodies.h"
#include <QPainter>
#include <QPainterPath>
#include <QSvgRenderer>
#include <QTextDocument>
#include <cmath>

namespace nodetool {
namespace nm = node_metrics;

CanvasIconCache::CanvasIconCache() = default;
CanvasIconCache::~CanvasIconCache() = default;

QSvgRenderer *CanvasIconCache::material(const QString &name, const QColor &color) {
    const std::pair<QString, QRgb> key{name, color.rgba()};
    if (const auto found = material_.find(key); found != material_.end()) {
        return found->second.get();
    }
    const auto path = iconPath(name);
    if (path.isEmpty()) {
        return nullptr;
    }
    if (material_.size() >= 256) {
        material_.clear();
    }
    const auto svg = QStringLiteral("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><path fill=\"%1\" fill-opacity=\"%2\" d=\"%3\"/></svg>")
                         .arg(color.name()).arg(color.alphaF()).arg(path);
    auto renderer = std::make_unique<QSvgRenderer>(svg.toUtf8());
    auto *raw = renderer.get();
    material_.emplace(key, std::move(renderer));
    return raw;
}

QSvgRenderer *CanvasIconCache::typeIcon(const QString &key, const QColor &color) {
    if (key.isEmpty()) {
        return nullptr;
    }
    const std::pair<QString, QRgb> cacheKey{key, color.rgb()};
    if (const auto found = type_.find(cacheKey); found != type_.end()) {
        return found->second.get();
    }
    const auto svg = webTypeIconSvg(key, color);
    if (svg.isEmpty()) {
        return nullptr;
    }
    if (type_.size() >= 256) {
        type_.clear();
    }
    auto renderer = std::make_unique<QSvgRenderer>(svg);
    auto *raw = renderer.get();
    type_.emplace(cacheKey, std::move(renderer));
    return raw;
}

QTextDocument *CanvasIconCache::textDocument(const QString &key, const std::function<void(QTextDocument &)> &populate) {
    if (const auto found = textDocs_.find(key); found != textDocs_.end()) {
        return found->second.get();
    }
    if (textDocs_.size() >= 64) {
        textDocs_.clear();
    }
    auto doc = std::make_unique<QTextDocument>();
    populate(*doc);
    auto *raw = doc.get();
    textDocs_.emplace(key, std::move(doc));
    return raw;
}

void paintMaterialIcon(QPainter *painter, const QString &name, const QRectF &rect, const QColor &color, CanvasIconCache *icons) {
    if (icons) {
        if (auto *renderer = icons->material(name, color)) {
            renderer->render(painter, rect);
        }
        return;
    }
    const auto path = iconPath(name);
    if (path.isEmpty()) {
        return;
    }
    const auto svg = QStringLiteral("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><path fill=\"%1\" fill-opacity=\"%2\" d=\"%3\"/></svg>")
                         .arg(color.name()).arg(color.alphaF()).arg(path);
    QSvgRenderer(svg.toUtf8()).render(painter, rect);
}

void paintCardIcon(QPainter *painter, const QString &typeIcon, const QString &fallback, const QRectF &rect, const QColor &color, CanvasIconCache *icons) {
    auto renderSvg = [&](QSvgRenderer &renderer) {
        // The web scales each icon into its box and keeps its aspect ratio.
        const auto view = renderer.viewBoxF().size();
        auto target = rect;
        if (view.width() > 0 && view.height() > 0) {
            const auto size = view.scaled(rect.size(), Qt::KeepAspectRatio);
            target = QRectF(QPointF(), size);
            target.moveCenter(rect.center());
        }
        painter->save();
        painter->setOpacity(painter->opacity() * color.alphaF());
        renderer.render(painter, target);
        painter->restore();
    };
    if (icons) {
        if (auto *renderer = icons->typeIcon(typeIcon, color)) {
            renderSvg(*renderer);
            return;
        }
        paintMaterialIcon(painter, fallback, rect, color, icons);
        return;
    }
    const auto svg = typeIcon.isEmpty() ? QByteArray{} : webTypeIconSvg(typeIcon, color);
    if (svg.isEmpty()) {
        paintMaterialIcon(painter, fallback, rect, color);
        return;
    }
    QSvgRenderer renderer(svg);
    renderSvg(renderer);
}

namespace card_controls {

QFont sans(const CanvasTheme &theme, int pixels, QFont::Weight weight) {
    QFont font(theme.sansFamily);
    font.setPixelSize(pixels);
    font.setWeight(weight);
    font.setHintingPreference(QFont::PreferNoHinting);
    return font;
}

QFont mono(const CanvasTheme &theme, int pixels) {
    QFont font(theme.monoFamily);
    font.setPixelSize(pixels);
    font.setHintingPreference(QFont::PreferNoHinting);
    return font;
}

namespace {
// A 1 px outline is stroked on the pixel centers inside the rect.
QRectF outlined(const QRectF &rect) {
    return rect.adjusted(nm::outlineInset, nm::outlineInset, -nm::outlineInset, -nm::outlineInset);
}
} // namespace

QColor faded(QColor color, double alpha) {
    color.setAlphaF(color.alphaF() * alpha);
    return color;
}

void fillField(QPainter *painter, const CanvasTheme &theme, const QRectF &rect) {
    painter->setPen(Qt::NoPen);
    painter->setBrush(theme.field);
    painter->drawRoundedRect(rect, nm::fieldRadius, nm::fieldRadius);
}

// Calm recessed empty-state surface with a subtle 1px dashed inner frame, reserving
// the checkerboard strictly for rendered transparent images.
void paintPlaceholder(QPainter *painter, const CanvasTheme &theme, const QRectF &rect, const QString &icon, const QString &message,
                      CanvasIconCache *icons) {
    painter->save();
    painter->setPen(Qt::NoPen);
    painter->setBrush(theme.recessed.isValid() ? theme.recessed : theme.field);
    painter->drawRoundedRect(rect, nm::fieldRadius, nm::fieldRadius);
    QPen dashed(theme.recessedBorder.isValid() ? theme.recessedBorder : theme.divider, nm::borderWidth, Qt::CustomDashLine);
    dashed.setDashPattern({4.0, 4.0});
    painter->setPen(dashed);
    painter->setBrush(Qt::NoBrush);
    painter->drawRoundedRect(outlined(rect), nm::fieldRadius, nm::fieldRadius);
    painter->restore();
    const auto ink = faded(theme.textSecondary, nm::placeholderIconOpacity);
    const auto top = rect.center().y() - nm::iconSize;
    paintMaterialIcon(painter, icon, QRectF(rect.center().x() - nm::iconSize / 2.0, top, nm::iconSize, nm::iconSize), ink, icons);
    painter->setPen(theme.textSecondary);
    painter->setFont(sans(theme, nm::fontValue));
    painter->drawText(QRectF(rect.x() + nm::padding, top + nm::iconSize + nm::micro, std::max(0.0, rect.width() - 2 * nm::padding), nm::rowHeight),
                      Qt::AlignHCenter | Qt::AlignTop,
                      painter->fontMetrics().elidedText(message, Qt::ElideRight, int(std::max(0.0, rect.width() - 2 * nm::padding))));
}

void paintChevron(QPainter *painter, const CanvasTheme &theme, const QRectF &field) {
    QPainterPath chevron;
    const auto c = QPointF(field.right() - nm::chevronInset, field.center().y());
    chevron.moveTo(c + QPointF(-nm::chevronHalfWidth, -nm::chevronHalfHeight));
    chevron.lineTo(c + QPointF(0, nm::chevronHalfHeight));
    chevron.lineTo(c + QPointF(nm::chevronHalfWidth, -nm::chevronHalfHeight));
    painter->setBrush(Qt::NoBrush);
    painter->setPen(QPen(theme.textSecondary, nm::chevronStroke));
    painter->drawPath(chevron);
}

// Variables and asset/entity mentions draw as chips within the composer.
void paintComposer(QPainter *painter, const CanvasTheme &theme, const NodeRow &row) {
    painter->setPen(Qt::NoPen);
    painter->setBrush(theme.field);
    painter->drawRoundedRect(row.rect, nm::chipRadius, nm::chipRadius);
    const auto text = sans(theme, nm::fontLabel);
    const auto chipFont = mono(theme, nm::fontValue);
    const QFontMetricsF textMetrics(text);
    const QFontMetricsF chipMetrics(chipFont);
    const auto area = row.rect.adjusted(nm::composerPadding, nm::composerPadding, -nm::composerPadding, -nm::composerPadding);
    painter->save();
    painter->setClipRect(area);
    if (row.placeholder) {
        painter->setFont(text);
        painter->setPen(faded(theme.textSecondary, nm::mutedOpacity));
        // PromptComposerBody's placeholder, i18n promptComposer.placeholder.
        painter->drawText(QRectF(area.topLeft(), QSizeF(area.width(), nm::composerLineHeight)), Qt::AlignLeft | Qt::AlignVCenter,
                          painter->fontMetrics().elidedText(QObject::tr("Write a prompt\u2026 @ to mention an asset"), Qt::ElideRight, int(area.width())));
        painter->restore();
        return;
    }
    const auto ink = theme.textPrimary;
    auto x = area.x();
    auto y = area.y();
    const auto newline = [&] {
        x = area.x();
        y += nm::composerLineHeight;
    };
    for (const auto &line : row.value.split(QLatin1Char('\n'))) {
        for (const auto &token : promptTokens(line)) {
            if (token.variable || !token.mentionScheme.isEmpty()) {
                const auto name = token.text.section(QLatin1Char('|'), 0, 0).trimmed();
                const bool known = row.options.contains(name);
                const auto width = chipMetrics.horizontalAdvance(token.text) + 2 * nm::chipPadding;
                if (x > area.x() && x + width > area.right()) {
                    newline();
                }
                const QRectF chip(x + nm::chipGap, y + (nm::composerLineHeight - nm::chipHeight) / 2.0, width, nm::chipHeight);
                const auto tone = !token.mentionScheme.isEmpty() ? theme.primary : known ? theme.success : theme.warning;
                painter->setPen(QPen(tone, nm::borderWidth));
                painter->setBrush(faded(tone, nm::chipFillOpacity));
                painter->drawRoundedRect(outlined(chip), nm::chipRadius, nm::chipRadius);
                painter->setPen(ink);
                painter->setFont(chipFont);
                painter->drawText(chip, Qt::AlignCenter, token.text);
                x = chip.right() + nm::chipGap;
                continue;
            }
            painter->setFont(text);
            painter->setPen(ink);
            // Words wrap as whole runs, like the web's pre-wrap composer.
            const auto words = token.text.split(QLatin1Char(' '));
            for (int i = 0; i < words.size(); ++i) {
                const auto word = words[i] + (i + 1 < words.size() ? QStringLiteral(" ") : QString{});
                const auto width = textMetrics.horizontalAdvance(word);
                if (x > area.x() && x + textMetrics.horizontalAdvance(words[i]) > area.right()) {
                    newline();
                }
                painter->drawText(QRectF(x, y, width + 1, nm::composerLineHeight), Qt::AlignLeft | Qt::AlignVCenter, word);
                x += width;
            }
        }
        newline();
    }
    painter->restore();
}

// A small icon button. An active toggle tints its icon and a round fill with
// the primary color, as StateIconButton's isActive.
void paintIconButton(QPainter *painter, const CanvasTheme &theme, const NodeRow &row, CanvasIconCache *icons) {
    // A placeholder button is disabled, as the Painter's Undo with no history.
    const auto ink = row.checked ? theme.primary : row.placeholder ? faded(theme.textSecondary, 0.4) : theme.textSecondary;
    if (row.checked) {
        painter->setPen(Qt::NoPen);
        painter->setBrush(faded(theme.primary, nm::activeFillOpacity));
        painter->drawEllipse(row.rect);
    }
    const double icon = row.rect.height() >= nm::iconButtonSize ? nm::iconButtonIcon : nm::headerButtonIcon;
    painter->save();
    painter->translate(row.rect.center());
    painter->rotate(row.number);
    paintMaterialIcon(painter, row.icon, QRectF(-icon / 2, -icon / 2, icon, icon), ink, icons);
    painter->restore();
}

void paintAction(QPainter *painter, const CanvasTheme &theme, const NodeRow &row, CanvasIconCache *icons) {
    if (row.warning) {
        // The Connect provider button: dark ink on the warning fill.
        painter->setPen(Qt::NoPen);
        painter->setBrush(theme.warning);
        painter->drawRoundedRect(row.rect, nm::actionRadius, nm::actionRadius);
        painter->setPen(theme.canvas);
        painter->setFont(sans(theme, nm::fontValue));
        painter->drawText(row.rect, Qt::AlignCenter, row.label);
        return;
    }
    if (!row.icon.isEmpty() && row.bare && !row.label.isEmpty()) {
        // An outlined EditorButton with a start icon, such as Edit layout.
        painter->setPen(QPen(theme.divider, nm::borderWidth));
        painter->setBrush(Qt::NoBrush);
        painter->drawRoundedRect(row.rect.adjusted(0.5, 0.5, -0.5, -0.5), nm::chipRadius, nm::chipRadius);
        painter->setFont(sans(theme, nm::fontLabel));
        const auto labelWidth = painter->fontMetrics().horizontalAdvance(row.label);
        const auto left = row.rect.center().x() - (labelWidth + nm::iconSize) / 2.0;
        paintMaterialIcon(painter, row.icon, QRectF(left, row.rect.center().y() - nm::iconSize / 2.0, nm::iconSize, nm::iconSize), theme.textSecondary, icons);
        painter->setPen(theme.textPrimary);
        painter->drawText(QRectF(left + nm::iconSize, row.rect.y(), labelWidth + nm::micro, row.rect.height()), Qt::AlignLeft | Qt::AlignVCenter, row.label);
        return;
    }
    if (!row.icon.isEmpty()) {
        paintIconButton(painter, theme, row, icons);
        return;
    }
    if (row.bare) {
        painter->setPen(QPen(row.checked ? theme.primary : theme.divider, nm::borderWidth));
        painter->setBrush(Qt::NoBrush);
        painter->drawRoundedRect(outlined(row.rect), nm::chipRadius, nm::chipRadius);
        painter->setPen(row.checked ? theme.primary : theme.textPrimary);
        painter->setFont(mono(theme, nm::fontValue));
        painter->drawText(row.rect, Qt::AlignCenter, row.label);
        return;
    }
    // DynamicInputButton: a dashed outline around a plus and its label.
    painter->setPen(QPen(theme.divider, nm::borderWidth, Qt::DashLine));
    painter->setBrush(Qt::NoBrush);
    painter->drawRoundedRect(outlined(row.rect), nm::chipRadius, nm::chipRadius);
    painter->setFont(sans(theme, nm::fontLabel));
    const auto labelWidth = painter->fontMetrics().horizontalAdvance(row.label);
    const auto left = row.rect.center().x() - (labelWidth + nm::iconSize) / 2.0;
    paintMaterialIcon(painter, QStringLiteral("add"), QRectF(left, row.rect.center().y() - nm::iconSize / 2.0, nm::iconSize, nm::iconSize), theme.textSecondary, icons);
    painter->setPen(theme.textSecondary);
    painter->drawText(QRectF(left + nm::iconSize, row.rect.y(), labelWidth + nm::micro, row.rect.height()), Qt::AlignLeft | Qt::AlignVCenter, row.label);
}

void paintSegmented(QPainter *painter, const CanvasTheme &theme, const NodeRow &row) {
    // A bare toggle uses the mono face, as the preview tabs' fontFamily2.
    painter->setFont(row.bare ? mono(theme, nm::fontValue) : sans(theme, nm::fontValue));
    for (int i = 0; i < row.parts.size() && i < row.options.size(); ++i) {
        const auto active = i == row.selected;
        if (active) {
            painter->setPen(Qt::NoPen);
            painter->setBrush(theme.field);
            painter->drawRoundedRect(row.parts[i], nm::chipRadius, nm::chipRadius);
        }
        painter->setPen(active ? theme.textPrimary : theme.textSecondary);
        painter->drawText(row.parts[i], Qt::AlignCenter, row.options[i]);
    }
}

void paintSlider(QPainter *painter, const CanvasTheme &theme, const NodeRow &row, double value) {
    painter->setPen(theme.textSecondary);
    // AdjustmentSlider labels use the medium face and wrap within their column.
    painter->setFont(sans(theme, nm::fontValue, row.tracksDefault ? QFont::Medium : QFont::Normal));
    const auto labelWidth = row.labelWidth > 0 ? row.labelWidth : double(nm::controlLabelWidth);
    painter->drawText(QRectF(row.rect.x(), row.rect.y(), labelWidth, row.rect.height()),
                      Qt::AlignLeft | Qt::AlignVCenter | (row.wrap ? Qt::TextWordWrap : 0), row.label);
    const auto track = sliderTrack(row);
    const auto span = row.maximum - row.minimum;
    const auto position = [&](double number) {
        return track.x() + track.width() * (span > 0 ? std::clamp((number - row.minimum) / span, 0.0, 1.0) : 0.0);
    };
    painter->setPen(Qt::NoPen);
    painter->setBrush(theme.divider);
    painter->drawRoundedRect(track, track.height() / 2, track.height() / 2);
    // Snap marks, as a Material Slider's marks: 2 px dots on the track.
    painter->setBrush(theme.textSecondary);
    for (const auto &mark : row.optionValues) {
        painter->drawEllipse(QPointF(position(mark.toDouble()), track.center().y()), nm::micro / 2.0, nm::micro / 2.0);
    }
    // A bipolar slider fills outward from zero, as the Slider primitive's origin.
    const auto origin = row.bipolar ? position(0) : track.x();
    const auto thumb = position(value);
    painter->setBrush(theme.primary);
    painter->drawRoundedRect(QRectF(QPointF(std::min(origin, thumb), track.y()), QPointF(std::max(origin, thumb), track.bottom())),
                             track.height() / 2, track.height() / 2);
    // A 12 px thumb with a 2 px ring in the card color. It is neutral until the
    // value leaves its default, and a bare NodeSlider always passes changed=false.
    const auto changed = row.tracksDefault && !qFuzzyCompare(1 + value, 1 + row.defaultNumber);
    painter->setBrush(theme.node);
    painter->drawEllipse(QPointF(thumb, track.center().y()), nm::sliderThumb / 2, nm::sliderThumb / 2);
    painter->setBrush(changed ? theme.primary : theme.textSecondary);
    painter->drawEllipse(QPointF(thumb, track.center().y()), nm::sliderThumb / 2 - nm::micro, nm::sliderThumb / 2 - nm::micro);
    painter->setPen(theme.textPrimary);
    painter->setFont(mono(theme, nm::fontValue));
    const auto valueWidth = row.valueWidth > 0 ? row.valueWidth : double(nm::sliderValueWidth);
    // AdjustmentSlider's value cell pads its text 4 px from the right.
    const auto valueInset = row.tracksDefault ? double(nm::chipGap) : 0.0;
    painter->drawText(QRectF(row.rect.right() - valueWidth, row.rect.y(), valueWidth - valueInset, row.rect.height()),
                      Qt::AlignRight | Qt::AlignVCenter, sliderText(row, value));
}

// A ColorPicker button: the property color over a checker for transparency, with its label.
void paintSwatch(QPainter *painter, const CanvasTheme &theme, const NodeRow &row) {
    if (!row.parts.isEmpty()) {
        painter->setPen(theme.textSecondary);
        painter->setFont(sans(theme, nm::fontValue, QFont::Medium));
        painter->drawText(row.parts.first(), Qt::AlignLeft | Qt::AlignVCenter,
                          painter->fontMetrics().elidedText(row.label, Qt::ElideRight, int(row.parts.first().width())));
    }
    const auto box = outlined(row.rect);
    painter->save();
    QPainterPath clip;
    clip.addRoundedRect(box, nm::chipRadius, nm::chipRadius);
    painter->setClipPath(clip, Qt::IntersectClip);
    painter->fillRect(box, theme.field);
    const auto half = box.width() / 2;
    painter->fillRect(QRectF(box.topLeft(), QSizeF(half, half)), theme.checker);
    painter->fillRect(QRectF(box.center(), QSizeF(half, half)), theme.checker);
    const QColor color(row.value);
    if (color.isValid()) {
        painter->fillRect(box, color);
    }
    painter->restore();
    painter->setPen(QPen(theme.divider, nm::borderWidth));
    painter->setBrush(Qt::NoBrush);
    painter->drawRoundedRect(box, nm::chipRadius, nm::chipRadius);
}

void paintField(QPainter *painter, const CanvasTheme &theme, const NodeLayout &layout, const NodeRow &row) {
    if (!row.bare && !row.label.isEmpty()) {
        painter->setPen(theme.textSecondary);
        painter->setFont(sans(theme, nm::fontValue));
        const auto inset = nm::borderWidth + nm::padding + nm::micro;
        painter->drawText(QRectF(inset, row.rect.y(), row.rect.x() - inset, row.rect.height()), Qt::AlignLeft | Qt::AlignVCenter, row.label);
    }
    fillField(painter, theme, row.rect);
    painter->setPen(row.placeholder ? theme.textSecondary : theme.textPrimary);
    painter->setFont(sans(theme, nm::fontValue));
    const auto text = row.rect.adjusted(nm::padding, 0, row.choice ? -nm::choiceInset : -nm::padding, 0);
    painter->drawText(text, Qt::AlignLeft | Qt::AlignVCenter, painter->fontMetrics().elidedText(row.value, Qt::ElideRight, int(text.width())));
    if (row.choice) {
        paintChevron(painter, theme, row.rect);
    }
    Q_UNUSED(layout);
}

void paintModelChip(QPainter *painter, const CanvasTheme &theme, const NodeRow &row) {
    if (!row.bare) {
        painter->setPen(row.error ? theme.error : theme.textSecondary);
        painter->setFont(sans(theme, nm::fontLabel));
        painter->drawText(QRectF(row.rect.x(), row.rect.y() - nm::rowHeight, row.rect.width(), nm::rowHeight), Qt::AlignLeft | Qt::AlignVCenter, row.label);
    }
    const QColor borderColor = row.error ? theme.error : row.warning ? theme.warning : (theme.fieldBorder.isValid() ? theme.fieldBorder : theme.divider);
    const double borderWidth = row.error ? 1.5 * nm::borderWidth : nm::borderWidth;
    painter->setPen(QPen(borderColor, borderWidth));
    painter->setBrush(theme.field);
    painter->drawRoundedRect(outlined(row.rect), nm::fieldRadius, nm::fieldRadius);
    if (row.error || row.warning) {
        QColor tint = row.error ? theme.error : theme.warning;
        tint.setAlphaF(row.error ? 0.12 : 0.07);
        painter->setPen(Qt::NoPen);
        painter->setBrush(tint);
        painter->drawRoundedRect(outlined(row.rect), nm::fieldRadius, nm::fieldRadius);
    }
    auto text = row.rect.adjusted(nm::padding, 0, -nm::choiceInset, 0);
    if (row.error || row.warning) {
        constexpr double dot = 6.0;
        const QRectF indicator(text.left(), row.rect.center().y() - dot / 2.0, dot, dot);
        painter->setPen(Qt::NoPen);
        painter->setBrush(row.error ? theme.error : theme.warning);
        painter->drawEllipse(indicator);
        text.adjust(dot + nm::chipGap + 2.0, 0, 0, 0);
    }
    if (!row.typeName.isEmpty() && text.width() > 48.0) {
        const auto badgeFont = sans(theme, nm::fontCaption + 1, QFont::Medium);
        const QFontMetricsF badgeMetrics(badgeFont);
        constexpr double badgePadX = 5.0;
        constexpr double badgeHeight = 18.0;
        const double maxBadgeW = text.width() * 0.40;
        const double badgeW = std::min(maxBadgeW, badgeMetrics.horizontalAdvance(row.typeName) + 2.0 * badgePadX);
        const QRectF pill(text.left(), row.rect.center().y() - badgeHeight / 2.0, badgeW, badgeHeight);
        const bool dark = theme.node.lightnessF() < 0.5;
        painter->setPen(QPen(borderColor, nm::borderWidth));
        painter->setBrush(dark ? QColor(255, 255, 255, 15) : QColor(24, 24, 27, 13));
        painter->drawRoundedRect(outlined(pill), nm::chipRadius, nm::chipRadius);
        painter->setFont(badgeFont);
        painter->setPen(theme.textSecondary);
        painter->drawText(pill.adjusted(badgePadX, 0, -badgePadX, 0), Qt::AlignCenter,
                          badgeMetrics.elidedText(row.typeName, Qt::ElideRight, int(std::max(0.0, badgeW - 2.0 * badgePadX))));
        text.adjust(badgeW + 6.0, 0, 0, 0);
    }
    painter->setFont(sans(theme, nm::fontValue));
    painter->setPen(row.error ? theme.error : row.warning ? theme.warning : row.placeholder ? theme.textSecondary : theme.textPrimary);
    const auto name = painter->fontMetrics().elidedText(row.value, Qt::ElideRight, int(std::max(0.0, text.width())));
    painter->drawText(text, Qt::AlignLeft | Qt::AlignVCenter, name);
    paintChevron(painter, theme, row.rect);
}

// ConstantStringNode's text preview: 11 px text on 1.2 em lines in a subtle
// field, padded 6 px and clipped where the card is shorter than its text.
void paintTextArea(QPainter *painter, const CanvasTheme &theme, const NodeRow &row) {
    painter->setPen(Qt::NoPen);
    painter->setBrush(theme.field);
    painter->drawRoundedRect(row.rect, nm::chipRadius, nm::chipRadius);
    const auto area = row.rect.adjusted(nm::stringTextPadding, nm::stringTextPadding, -nm::stringTextPadding, -nm::stringTextPadding);
    painter->save();
    painter->setClipRect(area);
    // A connected value is read-only and drawn at 0.7.
    painter->setOpacity(painter->opacity() * (row.checked ? nm::mutedOpacity : 1.0));
    painter->setPen(theme.textPrimary);
    for (const auto &paragraph : textAreaLayouts(row.value, sans(theme, nm::fontValue), area.width(), nm::fontValue * nm::stringLineHeight)) {
        paragraph->draw(painter, area.topLeft());
    }
    painter->restore();
}

void paintDropZone(QPainter *painter, const CanvasTheme &theme, const NodeRow &row, CanvasIconCache *icons) {
    painter->setPen(theme.textSecondary);
    painter->setFont(sans(theme, nm::fontLabel));
    painter->drawText(QRectF(row.rect.x(), row.y, row.rect.width(), nm::rowHeight), Qt::AlignLeft | Qt::AlignVCenter, row.label);
    painter->setPen(QPen(theme.divider, nm::borderWidth, Qt::DashLine));
    painter->setBrush(theme.field);
    painter->drawRoundedRect(outlined(row.rect), nm::fieldRadius, nm::fieldRadius);
    auto font = mono(theme, nm::fontCaption);
    font.setLetterSpacing(QFont::AbsoluteSpacing, nm::micro);
    painter->setFont(font);
    painter->setPen(row.placeholder ? theme.textSecondary : theme.textPrimary);
    if (!row.options.isEmpty()) {
        // A drop zone with a hint, as the dataframe's: icon, text, then the supported files.
        constexpr double line = nm::dropZoneLine;
        const double icon = nm::iconSize;
        const auto top = row.rect.top() + (row.rect.height() - (icon + 2 * line + 2 * nm::micro)) / 2.0;
        paintMaterialIcon(painter, row.icon, QRectF(row.rect.center().x() - icon / 2.0, top, icon, icon), theme.textSecondary, icons);
        const auto width = int(row.rect.width() - 2 * nm::padding);
        painter->drawText(QRectF(row.rect.x(), top + icon + nm::micro, row.rect.width(), line), Qt::AlignCenter,
                          painter->fontMetrics().elidedText(row.value, Qt::ElideMiddle, width));
        painter->setPen(theme.textSecondary);
        painter->setFont(sans(theme, nm::fontCaption));
        painter->drawText(QRectF(row.rect.x(), top + icon + line + 2 * nm::micro, row.rect.width(), line), Qt::AlignCenter,
                          painter->fontMetrics().elidedText(row.options.first(), Qt::ElideRight, width));
        return;
    }
    painter->drawText(row.rect, Qt::AlignCenter, painter->fontMetrics().elidedText(row.value, Qt::ElideMiddle, int(row.rect.width() - 2 * nm::padding)));
}

// ImageSizeProperty.tsx: 70 px W and H boxes, then the swap, lock and presets
// buttons at the right, and the matched preset's name under the boxes.
void paintImageSize(QPainter *painter, const CanvasTheme &theme, const NodeRow &row, CanvasIconCache *icons) {
    painter->setPen(theme.textSecondary);
    painter->setFont(sans(theme, nm::fontLabel));
    painter->drawText(QRectF(row.rect.x(), row.y, row.rect.width(), nm::rowHeight), Qt::AlignLeft | Qt::AlignVCenter, row.label);
    for (int i = 0; i < row.parts.size() && i < row.optionValues.size(); ++i) {
        const auto box = row.parts[i];
        painter->setPen(Qt::NoPen);
        painter->setBrush(theme.field);
        painter->drawRoundedRect(box, nm::fieldRadius, nm::fieldRadius);
        const auto inner = box.adjusted(nm::padding, 0, -nm::padding, 0);
        painter->setFont(sans(theme, nm::fontValue));
        painter->setPen(theme.textSecondary);
        painter->drawText(inner, Qt::AlignLeft | Qt::AlignVCenter, row.options.value(i));
        painter->setPen(theme.textPrimary);
        painter->drawText(inner, Qt::AlignRight | Qt::AlignVCenter, row.optionValues[i].toString());
    }
    const double icon = nm::iconSize;
    auto x = row.rect.right() - icon;
    for (const auto name : {"moreVert", "lockOpen", "swapHoriz"}) {
        paintMaterialIcon(painter, QString::fromLatin1(name), QRectF(x, row.rect.center().y() - icon / 2.0, icon, icon), theme.textSecondary, icons);
        x -= icon + nm::micro;
    }
    if (!row.value.isEmpty()) {
        painter->setPen(theme.textSecondary);
        painter->setFont(sans(theme, nm::fontCaption));
        painter->drawText(QRectF(row.rect.x(), row.rect.bottom(), row.rect.width(), nm::imageSizeCaptionHeight), Qt::AlignLeft | Qt::AlignVCenter, row.value);
    }
}
} // namespace card_controls
} // namespace nodetool
