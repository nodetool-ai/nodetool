#include "LiveMusicWidgets.h"
#include "CardBodies.h"
#include "CardBodyPainter.h"
#include "CardControls.h"
#include "canvas/CanvasStyle.h"
#include <QFontMetricsF>
#include <QPainter>
#include <QPainterPath>
#include <Qt>
#include <algorithm>
#include <array>
#include <cmath>

namespace nodetool {
namespace {
namespace nm = node_metrics;
namespace lm = live_music;
using namespace card_controls;

constexpr double kTopBarHeight = 24.0;
constexpr double kSectionGap = 6.0;
constexpr double kKeysHeight = 88.0;
constexpr double kOutputRowStep = 20.0;
constexpr double kFooterTopGap = 10.0;
constexpr double kSeqGridHeight = 124.0;
constexpr double kSeqHeaderHeight = 16.0;
constexpr double kSeqGatePadHeight = 26.0;
constexpr double kSeqInnerGap = 4.0;

QVariant fieldValue(const QVariantMap &field) {
    const auto value = field.value(QStringLiteral("value"));
    return value.isValid() && !value.isNull() ? value : field.value(QStringLiteral("defaultValue"));
}

double numberField(const CardBodyInput &input, const QString &name, double fallback) {
    bool ok = false;
    const auto value = fieldValue(input.fields.value(name)).toDouble(&ok);
    return ok && std::isfinite(value) ? value : fallback;
}

int intField(const CardBodyInput &input, const QString &name, int fallback) {
    bool ok = false;
    const auto value = fieldValue(input.fields.value(name)).toDouble(&ok);
    return ok && std::isfinite(value) ? int(std::lround(value)) : fallback;
}

bool boolField(const CardBodyInput &input, const QString &name, bool fallback) {
    const auto value = fieldValue(input.fields.value(name));
    return value.isValid() && !value.isNull() ? value.toBool() : fallback;
}

QColor blendColors(const QColor &a, const QColor &b, double aWeight) {
    const double t = std::clamp(aWeight, 0.0, 1.0);
    QColor out;
    out.setRgbF(a.redF() * t + b.redF() * (1.0 - t),
                a.greenF() * t + b.greenF() * (1.0 - t),
                a.blueF() * t + b.blueF() * (1.0 - t),
                a.alphaF() * t + b.alphaF() * (1.0 - t));
    return out;
}

void drawPillButton(QPainter *painter, const CanvasTheme &theme, const QRectF &rect, const QString &text,
                    bool active, const QColor &accentColor, bool useMono = true) {
    const QColor fill = active ? faded(accentColor, 0.24) : theme.field;
    const QColor border = active ? accentColor : theme.divider;
    const QColor ink = active ? theme.textPrimary : theme.textSecondary;
    painter->setPen(QPen(border, nm::borderWidth));
    painter->setBrush(fill);
    painter->drawRoundedRect(rect.adjusted(0.5, 0.5, -0.5, -0.5), nm::chipRadius, nm::chipRadius);
    painter->setFont(useMono ? mono(theme, nm::fontValue) : sans(theme, nm::fontValue, QFont::Medium));
    painter->setPen(ink);
    painter->drawText(rect, Qt::AlignCenter,
                      painter->fontMetrics().elidedText(text, Qt::ElideRight, std::max(0, int(rect.width()) - 4)));
}

void placeFooterOutputs(NodeLayout &layout, int outputCount, double bodyBottom) {
    const int count = std::max(outputCount, int(layout.outputY.size()));
    layout.outputY.resize(count);
    const double firstY = bodyBottom + kFooterTopGap + kOutputRowStep / 2.0;
    for (int i = 0; i < count; ++i) {
        layout.outputY[i] = firstY + i * kOutputRowStep;
    }
}

void paintMiniKeyboard(QPainter *painter, const CanvasTheme &theme, const NodeRow &row,
                       const CardBodyPaintState &state) {
    const int octave = std::clamp(row.optionValues.value(lm::kKbdOptOctave, lm::miniKeyboardDefaultOctave).toInt(),
                                  lm::miniKeyboardOctaveMin, lm::miniKeyboardOctaveMax);
    const bool latch = row.optionValues.value(lm::kKbdOptLatch, false).toBool();
    const int storedNote = std::clamp(int(std::lround(row.optionValues.value(lm::kKbdOptNote, 60.0).toDouble())), 0, 127);
    const double storedGate = row.optionValues.value(lm::kKbdOptGate, 0.0).toDouble();
    const double storedFreq = row.optionValues.value(lm::kKbdOptFrequency, midiNoteToFrequency(storedNote)).toDouble();

    const int effectiveNote = std::clamp(state.activeMidiNote.value_or(storedNote), 0, 127);
    const double effectiveGate = state.activeGate.value_or(storedGate);
    const bool gateOn = effectiveGate >= 0.5;
    const double effectiveFreq = state.activeMidiNote.has_value()
                                     ? midiNoteToFrequency(effectiveNote)
                                     : (storedFreq > 0.0 ? storedFreq : midiNoteToFrequency(effectiveNote));

    const auto geom = miniKeyboardGeometry(row.rect, octave);
    const bool dark = theme.canvas.lightnessF() < 0.5;

    painter->save();
    painter->setRenderHint(QPainter::Antialiasing, true);

    // Top control strip: [-][C4–B5][+]  [Hold]   [A4 · 440 Hz]
    drawPillButton(painter, theme, geom.octaveDownRect, QStringLiteral("-"), false, theme.primary, true);
    drawPillButton(painter, theme, geom.octaveUpRect, QStringLiteral("+"), false, theme.primary, true);

    const QString rangeLabel = QStringLiteral("C%1–B%2").arg(octave).arg(octave + 1);
    painter->setFont(mono(theme, nm::fontValue));
    painter->setPen(theme.textSecondary);
    painter->drawText(geom.octaveLabelRect, Qt::AlignCenter, rangeLabel);

    drawPillButton(painter, theme, geom.holdButtonRect, QObject::tr("Hold"), latch,
                   latch ? theme.progress : theme.primary, false);

    // Pressed note readout badge.
    const QString readout = QStringLiteral("%1 · %2").arg(midiNoteName(effectiveNote), formatFrequencyHz(effectiveFreq));
    painter->setPen(QPen(gateOn ? theme.primary : theme.divider, nm::borderWidth));
    painter->setBrush(gateOn ? faded(theme.primary, 0.16) : theme.recessed);
    painter->drawRoundedRect(geom.readoutRect.adjusted(0.5, 0.5, -0.5, -0.5), nm::chipRadius, nm::chipRadius);
    painter->setFont(mono(theme, nm::fontValue));
    painter->setPen(gateOn ? theme.textPrimary : theme.textSecondary);
    painter->drawText(geom.readoutRect.adjusted(4, 0, -4, 0), Qt::AlignRight | Qt::AlignVCenter,
                      painter->fontMetrics().elidedText(readout, Qt::ElideLeft,
                                                        std::max(0, int(geom.readoutRect.width()) - 8)));

    // Piano bed recessed frame.
    const QColor bedFill = theme.canvas;
    painter->setPen(QPen(theme.divider, nm::borderWidth));
    painter->setBrush(bedFill);
    painter->drawRoundedRect(geom.keysFrameRect.adjusted(0.5, 0.5, -0.5, -0.5), nm::fieldRadius, nm::fieldRadius);

    painter->save();
    QPainterPath clipPath;
    clipPath.addRoundedRect(geom.keysFrameRect.adjusted(1.0, 1.0, -1.0, -1.0), nm::fieldRadius - 1.0,
                            nm::fieldRadius - 1.0);
    painter->setClipPath(clipPath, Qt::IntersectClip);

    const QColor whiteKeyFill = dark ? blendColors(theme.textPrimary, theme.node, 0.88) : theme.node;
    const QColor whiteKeyBorder = theme.divider;
    const QColor blackKeyFill = dark ? blendColors(theme.canvas, theme.node, 0.72) : theme.textPrimary;
    const QColor blackKeyBorder = dark ? theme.divider : theme.textSecondary;
    const QColor activeFill = latch ? theme.progress : theme.primary;
    const QColor activeWhiteFill = blendColors(activeFill, whiteKeyFill, 0.85);
    const QColor activeBlackFill = blendColors(activeFill, theme.textPrimary, 0.82);

    // Draw white keys first.
    const QFont keyLabelFont = mono(theme, nm::fontCaption);
    for (const auto &key : geom.whiteKeys) {
        const bool pressed = gateOn && key.midiNote == effectiveNote;
        painter->setPen(QPen(pressed ? activeFill : whiteKeyBorder, nm::borderWidth));
        painter->setBrush(pressed ? activeWhiteFill : whiteKeyFill);
        painter->drawRoundedRect(key.rect.adjusted(0.5, 0.0, -0.5, -0.5), 2.5, 2.5);

        // Subtle octave C marker at bottom of C keys.
        if (key.midiNote % 12 == 0) {
            painter->setFont(keyLabelFont);
            painter->setPen(pressed ? QColor(Qt::white) : theme.textSecondary);
            const QRectF labelBox(key.rect.left(), key.rect.bottom() - 14.0, key.rect.width(), 12.0);
            painter->drawText(labelBox, Qt::AlignCenter, midiNoteName(key.midiNote));
        }
    }

    // Draw black keys on top.
    for (const auto &key : geom.blackKeys) {
        const bool pressed = gateOn && key.midiNote == effectiveNote;
        painter->setPen(QPen(pressed ? theme.textPrimary : blackKeyBorder, nm::borderWidth));
        painter->setBrush(pressed ? activeBlackFill : blackKeyFill);
        painter->drawRoundedRect(key.rect.adjusted(0.5, 0.0, -0.5, -0.5), 2.5, 2.5);
        if (!pressed) {
            // Subtle bottom bevel highlight on black keys.
            painter->setPen(Qt::NoPen);
            painter->setBrush(faded(theme.textPrimary, dark ? 0.08 : 0.14));
            painter->drawRect(QRectF(key.rect.left() + 2.0, key.rect.bottom() - 4.0,
                                     std::max(0.0, key.rect.width() - 4.0), 2.0));
        }
    }

    painter->restore(); // unclip keys frame

    // Subtle divider below keyboard before output ports footer.
    const double ruleY = row.rect.bottom() + kFooterTopGap / 2.0;
    painter->setPen(QPen(theme.divider, nm::borderWidth));
    painter->drawLine(QPointF(row.rect.left(), ruleY), QPointF(row.rect.right(), ruleY));

    painter->restore();
}

void paintStepSequencer(QPainter *painter, const CanvasTheme &theme, const NodeRow &row,
                        const CardBodyPaintState &state) {
    auto propValue = [&](const QString &name, int optIdx, double fallback) {
        if (state.draftProperty == name) {
            return state.draftValue;
        }
        return row.optionValues.value(optIdx, fallback).toDouble();
    };

    const double bpm = std::clamp(propValue(QStringLiteral("bpm"), lm::kSeqOptBpm, lm::stepSequencerDefaultBpm),
                                  lm::stepSequencerMinBpm, lm::stepSequencerMaxBpm);
    const int steps = std::clamp(
        int(std::lround(propValue(QStringLiteral("steps"), lm::kSeqOptSteps, lm::stepSequencerDefaultSteps))),
        1, lm::stepSequencerMaxSteps);
    const double subdiv = std::clamp(
        propValue(QStringLiteral("subdivision"), lm::kSeqOptSubdivision, lm::stepSequencerDefaultSubdiv),
        0.25, 16.0);
    const double gateLen = std::clamp(
        propValue(QStringLiteral("gate_length"), lm::kSeqOptGateLength, lm::stepSequencerDefaultGateLen),
        lm::stepSequencerMinGateLen, lm::stepSequencerMaxGateLen);
    const int rootNote = std::clamp(
        int(std::lround(propValue(QStringLiteral("root_note"), lm::kSeqOptRootNote, lm::stepSequencerDefaultRootNote))),
        lm::stepSequencerMinRootNote, lm::stepSequencerMaxRootNote);

    const int playhead = state.livePlaying
                             ? stepSequencerPlayheadStep(state.liveStreamSeconds, bpm, subdiv, steps)
                             : -1;

    const auto geom = stepSequencerGeometry(row.rect, steps);

    painter->save();
    painter->setRenderHint(QPainter::Antialiasing, true);

    // Top bar pills: [120 BPM] [8|16] [1/16] [G 65%] [C3]
    drawPillButton(painter, theme, geom.bpmRect,
                   QStringLiteral("%1 BPM").arg(int(std::lround(bpm))),
                   state.draftProperty == QLatin1String("bpm"), theme.primary, true);

    // 8 / 16 segmented steps toggle.
    painter->setPen(QPen(theme.divider, nm::borderWidth));
    painter->setBrush(theme.field);
    painter->drawRoundedRect(geom.stepsToggleRect.adjusted(0.5, 0.5, -0.5, -0.5), nm::chipRadius, nm::chipRadius);
    auto paintStepSegment = [&](const QRectF &segRect, const QString &label, bool active) {
        if (active) {
            painter->setPen(QPen(theme.primary, nm::borderWidth));
            painter->setBrush(faded(theme.primary, 0.24));
            painter->drawRoundedRect(segRect.adjusted(0.5, 0.5, -0.5, -0.5), nm::chipRadius, nm::chipRadius);
        }
        painter->setFont(mono(theme, nm::fontValue));
        painter->setPen(active ? theme.textPrimary : theme.textSecondary);
        painter->drawText(segRect, Qt::AlignCenter, label);
    };
    paintStepSegment(geom.steps8Rect, QStringLiteral("8"), steps <= 8);
    paintStepSegment(geom.steps16Rect, QStringLiteral("16"), steps > 8);

    drawPillButton(painter, theme, geom.subdivRect, stepSequencerSubdivisionLabel(subdiv), false, theme.primary, true);
    drawPillButton(painter, theme, geom.gateLenRect,
                   QStringLiteral("G %1%").arg(int(std::lround(gateLen * 100.0))),
                   state.draftProperty == QLatin1String("gate_length"), theme.primary, true);
    drawPillButton(painter, theme, geom.rootNoteRect,
                   QStringLiteral("R %1").arg(midiNoteName(rootNote)),
                   state.draftProperty == QLatin1String("root_note"), theme.primary, true);

    // Step grid container.
    painter->setPen(QPen(theme.divider, nm::borderWidth));
    painter->setBrush(theme.recessed);
    painter->drawRoundedRect(geom.gridRect.adjusted(0.5, 0.5, -0.5, -0.5), nm::fieldRadius, nm::fieldRadius);

    const QFont stepNumFont = mono(theme, nm::fontCaption);
    const QFont noteFont = mono(theme, steps > 10 ? nm::fontCaption : nm::fontValue - 1);
    const double zeroRatio = double(-lm::stepSequencerMinOffset) /
                             double(lm::stepSequencerMaxOffset - lm::stepSequencerMinOffset);

    for (const auto &col : geom.columns) {
        const int i = col.stepIndex;
        const int baseIdx = lm::kSeqOptStepBase + i * lm::kSeqStepStride;
        const QString gateName = QStringLiteral("step_%1_gate").arg(i);
        const QString offsetName = QStringLiteral("step_%1_offset").arg(i);

        const double stepGate = propValue(gateName, baseIdx + 0, 1.0);
        const int stepOffset = std::clamp(
            int(std::lround(propValue(offsetName, baseIdx + 1, lm::stepSequencerDefaultOffsets[std::size_t(i)]))),
            lm::stepSequencerMinOffset, lm::stepSequencerMaxOffset);
        const bool gateOn = stepGate >= 0.5;
        const bool isPlayhead = (i == playhead);
        const bool isDraggingPitch = (state.draftProperty == offsetName);
        const bool beatAccent = (i % 4 == 0);

        // Playhead column wash (magenta secondary accent per MUSIC_EDITOR_UI D62).
        if (isPlayhead) {
            painter->setPen(Qt::NoPen);
            painter->setBrush(faded(theme.progress, 0.14));
            painter->drawRoundedRect(col.columnRect.adjusted(-1.0, -1.0, 1.0, 1.0), nm::chipRadius, nm::chipRadius);
        }

        // Step number + playhead LED strip at top of column.
        const QRectF ledRect(col.headerRect.left() + 1.0, col.headerRect.top(),
                             std::max(0.0, col.headerRect.width() - 2.0), 3.0);
        painter->setPen(Qt::NoPen);
        painter->setBrush(isPlayhead ? theme.progress : faded(theme.divider, beatAccent ? 1.0 : 0.55));
        painter->drawRoundedRect(ledRect, 1.5, 1.5);

        painter->setFont(stepNumFont);
        painter->setPen(isPlayhead ? theme.progress : (beatAccent ? theme.textPrimary : theme.textSecondary));
        painter->drawText(QRectF(col.headerRect.left(), col.headerRect.top() + 3.0,
                                 col.headerRect.width(), col.headerRect.height() - 3.0),
                          Qt::AlignCenter, QString::number(i + 1));

        // Draggable pitch bar track.
        const QRectF pitchBox = col.pitchBarRect;
        const QColor pitchBorder = isDraggingPitch ? theme.primary
                                 : isPlayhead      ? theme.progress
                                                   : theme.divider;
        painter->setPen(QPen(pitchBorder, nm::borderWidth));
        painter->setBrush(theme.canvas);
        painter->drawRoundedRect(pitchBox.adjusted(0.5, 0.5, -0.5, -0.5), nm::chipRadius, nm::chipRadius);

        // Zero-semitone reference tick line.
        const double zeroY = pitchBox.bottom() - 2.0 - zeroRatio * std::max(0.0, pitchBox.height() - 4.0);
        painter->setPen(QPen(faded(theme.divider, 0.9), nm::borderWidth));
        painter->drawLine(QPointF(pitchBox.left() + 2.0, zeroY), QPointF(pitchBox.right() - 2.0, zeroY));

        // Pitch bar fill proportional to offset in [-12, +24].
        const double norm = double(stepOffset - lm::stepSequencerMinOffset) /
                            double(lm::stepSequencerMaxOffset - lm::stepSequencerMinOffset);
        const double innerH = std::max(0.0, pitchBox.height() - 16.0);
        const double barH = std::max(3.0, norm * innerH);
        const QRectF barRect(pitchBox.left() + 2.0, pitchBox.bottom() - 14.0 - barH,
                             std::max(0.0, pitchBox.width() - 4.0), barH);
        const QColor barColor = isPlayhead && gateOn ? theme.progress : theme.primary;
        painter->setPen(Qt::NoPen);
        painter->setBrush(faded(barColor, gateOn ? (isDraggingPitch ? 0.95 : 0.78) : 0.22));
        painter->drawRoundedRect(barRect, 2.0, 2.0);

        // Note name label at bottom of pitch bar (e.g. C3, D#3, G3, C4).
        const int stepMidi = std::clamp(rootNote + stepOffset, 0, 127);
        const QString noteText = midiNoteName(stepMidi);
        painter->setFont(noteFont);
        painter->setPen(gateOn ? theme.textPrimary : faded(theme.textSecondary, 0.55));
        const QRectF noteRect(pitchBox.left(), pitchBox.bottom() - 13.0, pitchBox.width(), 12.0);
        painter->drawText(noteRect, Qt::AlignCenter,
                          painter->fontMetrics().elidedText(noteText, Qt::ElideRight, int(noteRect.width())));

        // Clickable gate pad at bottom of column.
        const QRectF pad = col.gatePadRect;
        const QColor padFill = gateOn ? (isPlayhead ? theme.progress : theme.primary) : theme.field;
        const QColor padBorder = isPlayhead ? theme.progress
                               : gateOn     ? theme.primary
                                            : theme.divider;
        painter->setPen(QPen(padBorder, nm::borderWidth));
        painter->setBrush(gateOn ? faded(padFill, isPlayhead ? 0.92 : 0.80) : padFill);
        painter->drawRoundedRect(pad.adjusted(0.5, 0.5, -0.5, -0.5), nm::chipRadius, nm::chipRadius);

        // Crisp center indicator bar inside pad.
        const double indW = std::min(12.0, std::max(4.0, pad.width() * 0.45));
        const QRectF indRect(pad.center().x() - indW / 2.0, pad.center().y() - 1.5, indW, 3.0);
        painter->setPen(Qt::NoPen);
        painter->setBrush(gateOn ? QColor(Qt::white) : faded(theme.textSecondary, 0.35));
        painter->drawRoundedRect(indRect, 1.5, 1.5);
    }

    // Subtle divider below sequencer grid before output ports footer.
    const double ruleY = row.rect.bottom() + kFooterTopGap / 2.0;
    painter->setPen(QPen(theme.divider, nm::borderWidth));
    painter->drawLine(QPointF(row.rect.left(), ruleY), QPointF(row.rect.right(), ruleY));

    painter->restore();
}
} // namespace

double midiNoteToFrequency(int midiNote) {
    const int clamped = std::clamp(midiNote, 0, 127);
    return 440.0 * std::pow(2.0, (double(clamped) - 69.0) / 12.0);
}

QString midiNoteName(int midiNote) {
    static constexpr std::array<const char *, 12> kNames{
        "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"};
    const int clamped = std::clamp(midiNote, 0, 127);
    const int pc = clamped % 12;
    const int oct = (clamped / 12) - 1;
    return QStringLiteral("%1%2").arg(QLatin1String(kNames[std::size_t(pc)])).arg(oct);
}

QString formatFrequencyHz(double hz) {
    if (!std::isfinite(hz) || hz < 0.0) {
        return QStringLiteral("0 Hz");
    }
    if (hz >= 1000.0) {
        return QString::number(hz / 1000.0, 'f', 2) + QStringLiteral(" kHz");
    }
    if (std::abs(hz - std::round(hz)) < 0.05) {
        return QString::number(int(std::lround(hz))) + QStringLiteral(" Hz");
    }
    return QString::number(hz, 'f', 1) + QStringLiteral(" Hz");
}

int qwertyKeyToSemitone(int qtKey) {
    switch (qtKey) {
    case Qt::Key_A: return 0;  // C
    case Qt::Key_W: return 1;  // C#
    case Qt::Key_S: return 2;  // D
    case Qt::Key_E: return 3;  // D#
    case Qt::Key_D: return 4;  // E
    case Qt::Key_F: return 5;  // F
    case Qt::Key_T: return 6;  // F#
    case Qt::Key_G: return 7;  // G
    case Qt::Key_Y: return 8;  // G#
    case Qt::Key_H: return 9;  // A
    case Qt::Key_U: return 10; // A#
    case Qt::Key_J: return 11; // B
    case Qt::Key_K: return 12; // C+1
    default: return -1;
    }
}

int stepSequencerPlayheadStep(double streamSeconds, double bpm, double subdivision, int steps) {
    if (!std::isfinite(streamSeconds) || streamSeconds < 0.0 ||
        !std::isfinite(bpm) || bpm <= 0.0 ||
        !std::isfinite(subdivision) || subdivision <= 0.0 ||
        steps <= 0) {
        return -1;
    }
    const double stepsPerSecond = (bpm / 60.0) * subdivision;
    const double rawSteps = std::floor(streamSeconds * stepsPerSecond);
    if (!std::isfinite(rawSteps) || rawSteps < 0.0 || rawSteps >= 0x1p52) {
        return -1;
    }
    const auto totalSteps = static_cast<long long>(rawSteps);
    return int(totalSteps % steps);
}

double nextStepSequencerSubdivision(double current) {
    if (current < 1.5) { return 2.0; }
    if (current < 3.0) { return 4.0; }
    if (current < 6.0) { return 8.0; }
    return 1.0;
}

QString stepSequencerSubdivisionLabel(double subdivision) {
    if (std::abs(subdivision - 0.5) < 0.05) { return QStringLiteral("1/2"); }
    if (std::abs(subdivision - 1.0) < 0.05) { return QStringLiteral("1/4"); }
    if (std::abs(subdivision - 2.0) < 0.05) { return QStringLiteral("1/8"); }
    if (std::abs(subdivision - 4.0) < 0.05) { return QStringLiteral("1/16"); }
    if (std::abs(subdivision - 8.0) < 0.05) { return QStringLiteral("1/32"); }
    if (std::abs(subdivision - 3.0) < 0.05) { return QStringLiteral("1/8T"); }
    if (std::abs(subdivision - 6.0) < 0.05) { return QStringLiteral("1/16T"); }
    return QStringLiteral("%1×").arg(QString::number(subdivision, 'g', 3));
}

MiniKeyboardGeometry miniKeyboardGeometry(const QRectF &bodyRect, int octave) {
    MiniKeyboardGeometry g;
    const int clampedOct = std::clamp(octave, lm::miniKeyboardOctaveMin, lm::miniKeyboardOctaveMax);
    const int baseMidi = (clampedOct + 1) * 12;

    g.headerRect = QRectF(bodyRect.left(), bodyRect.top(), bodyRect.width(), kTopBarHeight);
    double x = g.headerRect.left();
    const double btnH = 22.0;
    const double btnY = g.headerRect.top() + (kTopBarHeight - btnH) / 2.0;

    g.octaveDownRect = QRectF(x, btnY, 22.0, btnH);
    x = g.octaveDownRect.right() + 2.0;
    g.octaveLabelRect = QRectF(x, btnY, 44.0, btnH);
    x = g.octaveLabelRect.right() + 2.0;
    g.octaveUpRect = QRectF(x, btnY, 22.0, btnH);
    x = g.octaveUpRect.right() + 8.0;
    g.holdButtonRect = QRectF(x, btnY, 44.0, btnH);
    x = g.holdButtonRect.right() + 8.0;
    const double readoutW = std::max(72.0, g.headerRect.right() - x);
    g.readoutRect = QRectF(g.headerRect.right() - readoutW, btnY, readoutW, btnH);

    const double keysTop = g.headerRect.bottom() + kSectionGap;
    const double keysH = std::max(44.0, bodyRect.bottom() - keysTop);
    g.keysFrameRect = QRectF(bodyRect.left(), keysTop, bodyRect.width(), keysH);

    const QRectF inner = g.keysFrameRect.adjusted(2.0, 2.0, -2.0, -2.0);
    constexpr int kWhiteCount = 14;
    static constexpr std::array<int, 7> kWhiteOffsets{0, 2, 4, 5, 7, 9, 11};
    // Black keys sit on the right edge of white key indices 0(C#), 1(D#), 3(F#), 4(G#), 5(A#).
    static constexpr std::array<std::pair<int, int>, 5> kBlackSpecs{{{0, 1}, {1, 3}, {3, 6}, {4, 8}, {5, 10}}};

    const double whiteW = inner.width() / double(kWhiteCount);
    g.whiteKeys.reserve(kWhiteCount);
    for (int oct = 0; oct < 2; ++oct) {
        for (int w = 0; w < 7; ++w) {
            const int idx = oct * 7 + w;
            const int midi = std::clamp(baseMidi + oct * 12 + kWhiteOffsets[std::size_t(w)], 0, 127);
            g.whiteKeys.append({midi, false, QRectF(inner.left() + idx * whiteW, inner.top(), whiteW, inner.height())});
        }
    }

    const double blackW = whiteW * 0.62;
    const double blackH = inner.height() * 0.60;
    g.blackKeys.reserve(10);
    for (int oct = 0; oct < 2; ++oct) {
        for (const auto &[whiteLocal, semi] : kBlackSpecs) {
            const int boundaryIdx = oct * 7 + whiteLocal + 1;
            const double centerX = inner.left() + boundaryIdx * whiteW;
            const int midi = std::clamp(baseMidi + oct * 12 + semi, 0, 127);
            g.blackKeys.append({midi, true, QRectF(centerX - blackW / 2.0, inner.top(), blackW, blackH)});
        }
    }
    return g;
}

int miniKeyboardKeyAt(const MiniKeyboardGeometry &geom, const QPointF &local) {
    // Hit-test black keys BEFORE white keys so overlapping regions resolve to black keys.
    for (const auto &key : geom.blackKeys) {
        if (key.rect.contains(local)) {
            return key.midiNote;
        }
    }
    for (const auto &key : geom.whiteKeys) {
        if (key.rect.contains(local)) {
            return key.midiNote;
        }
    }
    return -1;
}

MiniKeyboardHit miniKeyboardHitAt(const MiniKeyboardGeometry &geom, const QPointF &local) {
    if (geom.octaveDownRect.contains(local)) { return {MiniKeyboardHitKind::OctaveDown, -1}; }
    if (geom.octaveUpRect.contains(local)) { return {MiniKeyboardHitKind::OctaveUp, -1}; }
    if (geom.holdButtonRect.contains(local)) { return {MiniKeyboardHitKind::HoldToggle, -1}; }
    if (const int midi = miniKeyboardKeyAt(geom, local); midi >= 0) {
        return {MiniKeyboardHitKind::Key, midi};
    }
    return {};
}

StepSequencerGeometry stepSequencerGeometry(const QRectF &bodyRect, int steps) {
    StepSequencerGeometry g;
    const int clampedSteps = std::clamp(steps, 1, lm::stepSequencerMaxSteps);

    g.topBarRect = QRectF(bodyRect.left(), bodyRect.top(), bodyRect.width(), kTopBarHeight);
    const double pillH = 22.0;
    const double pillY = g.topBarRect.top() + (kTopBarHeight - pillH) / 2.0;
    const double gap = 4.0;
    const double usableW = std::max(240.0, g.topBarRect.width() - 4.0 * gap);

    // Proportional widths for [BPM] [8|16] [Subdiv] [Gate] [Root].
    const double bpmW = std::floor(usableW * 0.24);
    const double stepsW = std::floor(usableW * 0.18);
    const double subdivW = std::floor(usableW * 0.16);
    const double gateW = std::floor(usableW * 0.22);
    const double rootW = std::max(42.0, usableW - bpmW - stepsW - subdivW - gateW);

    double x = g.topBarRect.left();
    g.bpmRect = QRectF(x, pillY, bpmW, pillH);
    x = g.bpmRect.right() + gap;
    g.stepsToggleRect = QRectF(x, pillY, stepsW, pillH);
    g.steps8Rect = QRectF(g.stepsToggleRect.left(), pillY, stepsW / 2.0, pillH);
    g.steps16Rect = QRectF(g.steps8Rect.right(), pillY, stepsW - stepsW / 2.0, pillH);
    x = g.stepsToggleRect.right() + gap;
    g.subdivRect = QRectF(x, pillY, subdivW, pillH);
    x = g.subdivRect.right() + gap;
    g.gateLenRect = QRectF(x, pillY, gateW, pillH);
    x = g.gateLenRect.right() + gap;
    g.rootNoteRect = QRectF(x, pillY, rootW, pillH);

    const double gridTop = g.topBarRect.bottom() + kSectionGap;
    const double gridH = std::max(72.0, bodyRect.bottom() - gridTop);
    g.gridRect = QRectF(bodyRect.left(), gridTop, bodyRect.width(), gridH);

    const QRectF inner = g.gridRect.adjusted(4.0, 4.0, -4.0, -4.0);
    const double colGap = clampedSteps > 10 ? 2.0 : 3.0;
    const double colW = std::max(10.0, (inner.width() - colGap * (clampedSteps - 1)) / double(clampedSteps));
    const double pitchTop = inner.top() + kSeqHeaderHeight + kSeqInnerGap;
    const double pitchH = std::max(24.0, inner.height() - kSeqHeaderHeight - kSeqGatePadHeight - 2.0 * kSeqInnerGap);
    const double padTop = pitchTop + pitchH + kSeqInnerGap;

    g.columns.reserve(clampedSteps);
    for (int i = 0; i < clampedSteps; ++i) {
        const double colX = inner.left() + i * (colW + colGap);
        StepColumnGeometry col;
        col.stepIndex = i;
        col.columnRect = QRectF(colX, inner.top(), colW, inner.height());
        col.headerRect = QRectF(colX, inner.top(), colW, kSeqHeaderHeight);
        col.pitchBarRect = QRectF(colX, pitchTop, colW, pitchH);
        col.gatePadRect = QRectF(colX, padTop, colW, kSeqGatePadHeight);
        g.columns.append(col);
    }
    return g;
}

StepSequencerHit stepSequencerHitAt(const StepSequencerGeometry &geom, const QPointF &local) {
    if (geom.bpmRect.contains(local)) { return {StepSequencerHitKind::Bpm, -1}; }
    if (geom.steps8Rect.contains(local)) { return {StepSequencerHitKind::Steps8, -1}; }
    if (geom.steps16Rect.contains(local)) { return {StepSequencerHitKind::Steps16, -1}; }
    if (geom.subdivRect.contains(local)) { return {StepSequencerHitKind::Subdiv, -1}; }
    if (geom.gateLenRect.contains(local)) { return {StepSequencerHitKind::GateLength, -1}; }
    if (geom.rootNoteRect.contains(local)) { return {StepSequencerHitKind::RootNote, -1}; }
    for (const auto &col : geom.columns) {
        if (col.gatePadRect.contains(local)) { return {StepSequencerHitKind::GatePad, col.stepIndex}; }
        if (col.pitchBarRect.contains(local)) { return {StepSequencerHitKind::PitchBar, col.stepIndex}; }
    }
    return {};
}

void layoutMiniKeyboard(NodeLayout &layout, const CardBodyInput &input) {
    const auto authoredWidth = (input.node.ui_properties.has_value() && input.node.ui_properties->value.has_value())
                                   ? input.node.ui_properties->value->get().widthOr()
                                   : 0.0;
    const int width = authoredWidth > 0 ? std::max(lm::miniKeyboardMinWidth, int(authoredWidth))
                                        : lm::miniKeyboardDefaultWidth;
    layout.size.setWidth(width);
    layout.minimumSize.setWidth(lm::miniKeyboardMinWidth);

    const double inset = double(nm::borderWidth + nm::padding);
    const double bodyTop = double(nm::bodyTop + 4);
    const double bodyH = kTopBarHeight + kSectionGap + kKeysHeight;
    const QRectF bodyRect(inset, bodyTop, double(width) - 2.0 * inset, bodyH);

    const int octave = std::clamp(intField(input, QStringLiteral("octave"), lm::miniKeyboardDefaultOctave),
                                  lm::miniKeyboardOctaveMin, lm::miniKeyboardOctaveMax);
    const bool latch = boolField(input, QStringLiteral("latch"), false);
    const double note = std::clamp(numberField(input, QStringLiteral("note"), 60.0), 0.0, 127.0);
    const double gate = std::clamp(numberField(input, QStringLiteral("gate"), 0.0), 0.0, 1.0);
    const double frequency = numberField(input, QStringLiteral("frequency"), midiNoteToFrequency(int(std::lround(note))));
    const double velocity = std::clamp(numberField(input, QStringLiteral("velocity"), lm::miniKeyboardDefaultVelocity),
                                       0.0, 1.0);

    NodeRow row;
    row.kind = NodeRowKind::MiniKeyboard;
    row.label = QObject::tr("Mini Keyboard");
    row.rect = bodyRect;
    row.y = bodyRect.y();
    row.height = bodyRect.height();
    row.fieldY = bodyRect.y();
    row.bare = true;
    row.optionValues = {octave, latch, note, gate, frequency, velocity};
    layout.rows.append(row);

    const int outputs = std::max(4, input.outputCount);
    placeFooterOutputs(layout, outputs, bodyRect.bottom());

    // Left-aligned compact QWERTY hint inside footer (narrower than 55% width so right output labels stay clear).
    const double footerTop = bodyRect.bottom() + kFooterTopGap;
    const double footerH = double(outputs) * kOutputRowStep;
    NodeRow hint;
    hint.kind = NodeRowKind::Label;
    hint.label = QObject::tr("Keys: A–K · Z/X Oct");
    hint.rect = QRectF(inset, footerTop + footerH - nm::rowHeight, (double(width) - 2.0 * inset) * 0.48, nm::rowHeight);
    hint.y = hint.rect.y();
    hint.height = hint.rect.height();
    hint.fieldY = hint.rect.y();
    hint.bare = true;
    hint.placeholder = true;
    hint.textSize = nm::fontCaption;
    layout.rows.append(hint);

    const int totalH = int(std::ceil(footerTop + footerH + inset));
    layout.size.setHeight(totalH);
    layout.minimumSize.setHeight(totalH);
}

void layoutStepSequencer(NodeLayout &layout, const CardBodyInput &input) {
    const auto authoredWidth = (input.node.ui_properties.has_value() && input.node.ui_properties->value.has_value())
                                   ? input.node.ui_properties->value->get().widthOr()
                                   : 0.0;
    const int width = authoredWidth > 0 ? std::max(lm::stepSequencerMinWidth, int(authoredWidth))
                                        : lm::stepSequencerDefaultWidth;
    layout.size.setWidth(width);
    layout.minimumSize.setWidth(lm::stepSequencerMinWidth);

    const double inset = double(nm::borderWidth + nm::padding);
    const double bodyTop = double(nm::bodyTop + 4);
    const double bodyH = kTopBarHeight + kSectionGap + kSeqGridHeight;
    const QRectF bodyRect(inset, bodyTop, double(width) - 2.0 * inset, bodyH);

    const double bpm = std::clamp(numberField(input, QStringLiteral("bpm"), lm::stepSequencerDefaultBpm),
                                  lm::stepSequencerMinBpm, lm::stepSequencerMaxBpm);
    const int steps = std::clamp(intField(input, QStringLiteral("steps"), lm::stepSequencerDefaultSteps),
                                 1, lm::stepSequencerMaxSteps);
    const double subdiv = std::clamp(numberField(input, QStringLiteral("subdivision"), lm::stepSequencerDefaultSubdiv),
                                     0.25, 16.0);
    const double gateLen = std::clamp(numberField(input, QStringLiteral("gate_length"), lm::stepSequencerDefaultGateLen),
                                      lm::stepSequencerMinGateLen, lm::stepSequencerMaxGateLen);
    const int rootNote = std::clamp(intField(input, QStringLiteral("root_note"), lm::stepSequencerDefaultRootNote),
                                    lm::stepSequencerMinRootNote, lm::stepSequencerMaxRootNote);

    NodeRow row;
    row.kind = NodeRowKind::StepSequencer;
    row.label = QObject::tr("Step Sequencer");
    row.rect = bodyRect;
    row.y = bodyRect.y();
    row.height = bodyRect.height();
    row.fieldY = bodyRect.y();
    row.bare = true;
    row.optionValues.reserve(lm::kSeqOptStepBase + lm::stepSequencerMaxSteps * lm::kSeqStepStride);
    row.optionValues = {bpm, steps, subdiv, gateLen, rootNote};
    for (int i = 0; i < lm::stepSequencerMaxSteps; ++i) {
        const double g = std::clamp(numberField(input, QStringLiteral("step_%1_gate").arg(i), 1.0), 0.0, 1.0);
        const int off = std::clamp(
            intField(input, QStringLiteral("step_%1_offset").arg(i), lm::stepSequencerDefaultOffsets[std::size_t(i)]),
            lm::stepSequencerMinOffset, lm::stepSequencerMaxOffset);
        const double vel = std::clamp(
            numberField(input, QStringLiteral("step_%1_velocity").arg(i), lm::stepSequencerDefaultVelocities[std::size_t(i)]),
            0.0, 1.0);
        row.optionValues.append(g);
        row.optionValues.append(off);
        row.optionValues.append(vel);
    }
    layout.rows.append(row);

    const int outputs = std::max(4, input.outputCount);
    placeFooterOutputs(layout, outputs, bodyRect.bottom());

    const double footerTop = bodyRect.bottom() + kFooterTopGap;
    const double footerH = double(outputs) * kOutputRowStep;
    NodeRow hint;
    hint.kind = NodeRowKind::Label;
    hint.label = QObject::tr("Drag pitch · Click pad");
    hint.rect = QRectF(inset, footerTop + footerH - nm::rowHeight, (double(width) - 2.0 * inset) * 0.48, nm::rowHeight);
    hint.y = hint.rect.y();
    hint.height = hint.rect.height();
    hint.fieldY = hint.rect.y();
    hint.bare = true;
    hint.placeholder = true;
    hint.textSize = nm::fontCaption;
    layout.rows.append(hint);

    const int totalH = int(std::ceil(footerTop + footerH + inset));
    layout.size.setHeight(totalH);
    layout.minimumSize.setHeight(totalH);
}

bool paintLiveMusicRow(QPainter *painter, const CanvasTheme &theme, const NodeLayout &, const NodeRow &row,
                       const CardBodyPaintState &state) {
    switch (row.kind) {
    case NodeRowKind::MiniKeyboard:
        paintMiniKeyboard(painter, theme, row, state);
        return true;
    case NodeRowKind::StepSequencer:
        paintStepSequencer(painter, theme, row, state);
        return true;
    default:
        return false;
    }
}
} // namespace nodetool
