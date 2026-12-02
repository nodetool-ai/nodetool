#pragma once
#include "model/generated/NodeEditorSchema.h"
#include <QHash>
#include <QJsonObject> // json-boundary: legacy moveNodes command bridge
#include <QPointF>
#include <QRectF>
#include <QStringList>

namespace nodetool::node_editor::layout {
enum class SelectionAction {
    AlignLeft, AlignCenter, AlignRight, AlignTop, AlignMiddle, AlignBottom,
    DistributeHorizontal, DistributeVertical, Stack, Grid
};
struct SelectionLayoutResult {
    bool ok = false;
    QString error;
    QHash<QString, QPointF> positions;
    QJsonObject command; // json-boundary: legacy moveNodes command bridge
    QStringList roots;
};
// Ports useSelectionActions.ts formulas. Geometry is the host's measured card
// rectangle in absolute canvas coordinates, including expanded groups/previews.
// Selected descendants move with their selected ancestors, never a second time.
[[nodiscard]] SelectionLayoutResult selectionLayout(const schema::Graph& graph,
    const QStringList& selection, const QHash<QString, QRectF>& absoluteGeometry,
    SelectionAction action);

// Legacy JSON wrapper returning an absolute moveNodes command.
[[nodiscard]] SelectionLayoutResult selectionLayoutCommand(const QJsonObject& graph, // json-boundary: legacy JSON graph input
    const QStringList& selection, const QHash<QString, QRectF>& absoluteGeometry,
    SelectionAction action);
}
