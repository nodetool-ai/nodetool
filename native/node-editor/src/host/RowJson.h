#pragma once
// Bridges typed rows (nodetool_rows typed.h) to the Qt JSON objects the
// editor's controllers decode today. Each controller keeps its decoder while
// its reads move from QNetworkAccessManager to Rows (A2 of
// docs/plans/native-apps/node-editor-migration.md).

#include <nodetool/core/result.h>
#include <nodetool/rows/rows.h>

#include <QJsonArray>  // json-boundary: controller row decoders
#include <QJsonObject> // json-boundary: controller row decoders

namespace nodetool::node_editor::rowjson {

// Stateless and thread-safe. Each decodes a Rows reply (any backend shape)
// through the generated protocol codecs and re-encodes it in the server's
// wire field names. A malformed reply fails with Errc::Corrupt.
nodetool::Result<QJsonArray> assets(const nodetool::rows::RowPage &page);
nodetool::Result<QJsonObject> asset(const nodetool::Bytes &row); // "null" fails with Errc::NotFound
nodetool::Result<QJsonArray> workflows(const nodetool::rows::RowPage &page);
nodetool::Result<QJsonArray> jobs(const nodetool::rows::RowPage &page);
nodetool::Result<QJsonArray> projects(const nodetool::rows::RowPage &page);
// A list body that is a bare array or an object holding `key` (documents and
// other kinds without a typed decoder).
nodetool::Result<QJsonArray> items(const nodetool::Bytes &body, const char *key);

// Copies UTF-8 JSON into owned Bytes for a Rows or Documents request.
nodetool::Bytes bytesOf(const QByteArray &json);

// An operation that has already failed with `error`. For injected query
// functions whose host is gone.
template<class T> nodetool::Op<T> failedOp(nodetool::Error error) {
    nodetool::Completion<T> completion;
    auto op = completion.operation();
    completion.complete(std::move(error));
    return op;
}

} // namespace nodetool::node_editor::rowjson
