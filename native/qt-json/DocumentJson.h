#pragma once

// Thread-safe document codecs. Empty output means the input could not be encoded.
#include <QByteArray>
#include <QByteArrayView>
#include <QJsonObject>

#include <initializer_list>
#include <string_view>

namespace nt::qtjson {

// Apply edits to a document in its writer's key order. Rows with IDs keep
// their own order when a neighboring row moves, appears or disappears.
QByteArray exactJson(const QJsonValue& value, QByteArrayView original = {});
// Optionally return a checked Qt projection of the same value. Reject integers
// outside Qt's signed 64-bit range rather than silently rounding them.
QByteArray jsonAt(QByteArrayView bytes, std::initializer_list<std::string_view> path,
                  QJsonValue* projection = nullptr);
// The supplied document replaces the UI projection in the outgoing fields.
QByteArray withDocument(const QJsonObject& fields, QByteArrayView document);

} // namespace nt::qtjson
