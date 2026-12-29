#pragma once

// Explicit conversions for QML / QJSValue / QVariant boundaries.
// Unwraps QJSValue on the caller's QJSEngine thread, rejects non-finite
// numbers, cyclic JS objects, unsupported QObject pointers, and integers that
// cannot be represented losslessly in JSON.
//
// Thread affinity: must be called on the owning QJSEngine thread whenever the
// input contains a QJSValue. Returned QVariant / QJsonValue are detached and
// safe to move to worker threads.

#include "OrderedJson.h"

#include <QJsonValue>
#include <QVariant>

namespace nt::qtjson {

// Recursively unwraps QJSValue wrappers into detached QVariant values
// (nullptr, bool, int/qint64/double, QString, QVariantList, QVariantMap).
// Rejects non-finite numbers, cyclic JS references, QObject* values,
// callable/error JS values, and nesting beyond kMaxJsonDepth.
JsonResult<QVariant> unwrapQmlVariant(const QVariant& value);

// Converts a QML-originated QVariant (including nested QJSValue values) into
// a validated QJsonValue. Preserves null, empty arrays/objects, and scalars.
// Rejects Undefined, non-finite numbers, cycles, QObjects, and uint64 > INT64_MAX.
JsonResult<QJsonValue> qmlVariantToJson(const QVariant& value);

} // namespace nt::qtjson
