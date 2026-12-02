#pragma once
#include "model/generated/NodeEditorSchema.h"
#include <QJsonArray> // json-boundary: legacy JSON overload
#include <QString>
#include <QVector>

namespace nodetool {
// Ranks node metadata as web computeSearchResults does for ui_search_nodes:
// no selected path, every provider kind and no recent node types. See
// web/src/utils/nodeSearch.ts.
QVector<node_editor::schema::NodeMetadata> computeNodeSearchResultsTyped(
    const QVector<node_editor::schema::NodeMetadata> &metadata, const QString &term,
    const QString &inputType, const QString &outputType, bool strictMatch);

QJsonArray computeNodeSearchResults(const QJsonArray &metadata, const QString &term, // json-boundary: legacy JSON overload
                                    const QString &inputType, const QString &outputType,
                                    bool strictMatch);
} // namespace nodetool
