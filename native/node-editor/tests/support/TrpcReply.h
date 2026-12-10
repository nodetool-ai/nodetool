#pragma once
// tRPC reply bodies for the loopback servers of the workflow persistence tests.
// Documents reads result.data, and maps error.data.code to Errc.
#include <QByteArray>
#include <QJsonDocument>
#include <QJsonObject>

namespace nodetool::node_editor::testtrpc {
inline QJsonObject data(const QJsonValue &value) { return QJsonObject{{"result", QJsonObject{{"data", value}}}}; }
inline QJsonObject error(int status) {
  const char *code = status == 409 ? "CONFLICT" : status == 404 ? "NOT_FOUND" : "INTERNAL_SERVER_ERROR";
  return QJsonObject{{"error", QJsonObject{{"message", QStringLiteral("HTTP %1").arg(status)},
                                           {"data", QJsonObject{{"code", code}, {"httpStatus", status}}}}}};
}
// The document id of a workflows.get query: /trpc/workflows.get?input={"id":"..."}.
inline bool isGet(const QByteArray &path) { return path.startsWith("/trpc/workflows.get?"); }
inline bool isWrite(const QByteArray &path) {
  return path == "/trpc/workflows.update" || path == "/trpc/workflows.autosave";
}
} // namespace nodetool::node_editor::testtrpc
