#pragma once

// Explicit conversions between Qt-free savejson::Ordered and Qt QJsonValue,
// plus scalar-preserving JSON text parse/serialize helpers.
//
// Thread affinity: pure functions with no mutable state; safe on any thread.

#include "common/save_json.h"

#include <QByteArray>
#include <QByteArrayView>
#include <QJsonValue>
#include <QString>

#include <utility>

namespace nt::qtjson {

template <typename T>
struct JsonResult {
    T value{};
    QString error;

    bool ok() const noexcept { return error.isEmpty(); }
    explicit operator bool() const noexcept { return ok(); }

    static JsonResult success(T v) { return {std::move(v), {}}; }
    static JsonResult failure(QString err) { return {{}, std::move(err)}; }
};

// Converts savejson::Ordered to QJsonValue.
// Preserves null, empty arrays/objects, booleans, strings, exact signed int64,
// and finite doubles. Rejects unsigned integers > INT64_MAX, non-finite floats,
// binary/discarded values, and nesting exceeding savejson::kMaxJsonDepth.
JsonResult<QJsonValue> toQJson(const nodetool::document_cores::savejson::Ordered& value);

// Converts QJsonValue to savejson::Ordered.
// Preserves exact signed int64 integers stored in QJsonValue, finite doubles,
// null, empty arrays/objects, and strings. Rejects Undefined, non-finite
// doubles, and nesting exceeding savejson::kMaxJsonDepth.
JsonResult<nodetool::document_cores::savejson::Ordered> toOrdered(const QJsonValue& value);

// Apply an edited projection to the writer's tree. Both inputs must already
// have passed the depth check in parseStrict or toOrdered.
nodetool::document_cores::savejson::Ordered applyProjection(
    nodetool::document_cores::savejson::Ordered edited,
    const nodetool::document_cores::savejson::Ordered& original);

// Parses any single RFC 8259 JSON value (including top-level null, booleans,
// numbers, strings, arrays, and objects). Rejects empty input, trailing tokens,
// invalid syntax, and nesting exceeding savejson::kMaxJsonDepth.
JsonResult<QJsonValue> parseJsonValue(QByteArrayView bytes);

// Serializes any QJsonValue (including top-level null, booleans, numbers,
// strings, arrays, and objects). Returns empty bytes for Undefined.
QByteArray serializeJsonValue(const QJsonValue& value, bool indented = false);

} // namespace nt::qtjson
