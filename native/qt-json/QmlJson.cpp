#include "QmlJson.h"

#include <QJSValue>
#include <QJSValueIterator>
#include <QJsonArray>
#include <QJsonObject>
#include <QMetaType>
#include <QObject>
#include <QStringList>
#include <QUrl>
#include <QVariantList>
#include <QVariantMap>

#include <private/qjsvalue_p.h>
#include <private/qv4object_p.h>
#include <private/qv4variantassociationobject_p.h>

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <vector>

namespace nt::qtjson {
namespace {

using nodetool::document_cores::savejson::kMaxJsonDepth;

bool isExoticBuiltInConstructorName(const QString& name) {
    static const QStringList kExoticNames = {
        QStringLiteral("Date"),
        QStringLiteral("RegExp"),
        QStringLiteral("Error"),
        QStringLiteral("Map"),
        QStringLiteral("Set"),
        QStringLiteral("WeakMap"),
        QStringLiteral("WeakSet"),
        QStringLiteral("Promise"),
        QStringLiteral("ArrayBuffer"),
        QStringLiteral("SharedArrayBuffer"),
        QStringLiteral("DataView"),
        QStringLiteral("TypedArray"),
        QStringLiteral("Int8Array"),
        QStringLiteral("Uint8Array"),
        QStringLiteral("Uint8ClampedArray"),
        QStringLiteral("Int16Array"),
        QStringLiteral("Uint16Array"),
        QStringLiteral("Int32Array"),
        QStringLiteral("Uint32Array"),
        QStringLiteral("Float32Array"),
        QStringLiteral("Float64Array"),
        QStringLiteral("BigInt64Array"),
        QStringLiteral("BigUint64Array"),
        QStringLiteral("Number"),
        QStringLiteral("String"),
        QStringLiteral("Boolean"),
        QStringLiteral("BigInt"),
        QStringLiteral("Symbol"),
        QStringLiteral("URL"),
        QStringLiteral("URLSearchParams"),
    };
    return kExoticNames.contains(name);
}

// Inspects the prototype chain (never own properties) to detect non-JSON
// exotic built-in JS objects such as typed arrays, ArrayBuffer, Map, Set,
// boxed primitives, or Promise.
QString exoticJsConstructorName(const QJSValue& js) {
    QJSValue proto = js.prototype();
    for (int hop = 0; hop < 8 && proto.isObject() && !proto.isNull(); ++hop) {
        const QJSValue ctor = proto.property(QStringLiteral("constructor"));
        if (ctor.isCallable() || ctor.isObject()) {
            const QJSValue nameVal = ctor.property(QStringLiteral("name"));
            if (nameVal.isString()) {
                const QString name = nameVal.toString();
                if (name == QStringLiteral("Object")) {
                    return {};
                }
                if (isExoticBuiltInConstructorName(name)) {
                    return name;
                }
            }
        }
        proto = proto.prototype();
    }
    return {};
}

// Validates the engine-side QV4 VTable brand of a JS object (immune to
// Object.setPrototypeOf(obj, null) and iterators whose constructor is Object)
// while keeping ordinary JS objects, null-prototype dictionaries, and Qt
// QVariantMap/QVariantHash association wrappers accepted.
QString exoticJsObjectName(const QJSValue& js) {
    const QString ctorExotic = exoticJsConstructorName(js);
    const QV4::Object* obj = QJSValuePrivate::asManagedType<QV4::Object>(&js);
    if (obj != nullptr) {
        const QV4::VTable* vt = obj->vtable();
        if (vt == QV4::VariantAssociationObject::staticVTable()) {
            return {};
        }
        if (vt != QV4::Object::staticVTable()) {
            if (!ctorExotic.isEmpty()) {
                return ctorExotic;
            }
            if (vt != nullptr && vt->className != nullptr && vt->className[0] != '\0') {
                return QString::fromLatin1(vt->className);
            }
            return QStringLiteral("ExoticObject");
        }
    }
    if (!ctorExotic.isEmpty()) {
        return ctorExotic;
    }
    QJSValue proto = js.prototype();
    for (int hop = 0; hop < 8 && proto.isObject() && !proto.isNull(); ++hop) {
        const QV4::Object* protoObj = QJSValuePrivate::asManagedType<QV4::Object>(&proto);
        if (protoObj != nullptr) {
            const QV4::VTable* pvt = protoObj->vtable();
            if (pvt != QV4::Object::staticVTable() &&
                pvt != QV4::VariantAssociationObject::staticVTable()) {
                if (pvt != nullptr && pvt->className != nullptr && pvt->className[0] != '\0') {
                    return QString::fromLatin1(pvt->className);
                }
                return QStringLiteral("ExoticObject");
            }
        }
        proto = proto.prototype();
    }
    return {};
}

bool isAncestor(const std::vector<QJSValue>& ancestors, const QJSValue& candidate) {
    for (const auto& seen : ancestors) {
        if (seen.strictlyEquals(candidate)) {
            return true;
        }
    }
    return false;
}

JsonResult<QVariant> unwrapJsValue(const QJSValue& js, std::size_t depth, std::vector<QJSValue>& ancestors);

JsonResult<QVariant> unwrapVariantDepth(const QVariant& value, std::size_t depth, std::vector<QJSValue>& ancestors) {
    if (depth > kMaxJsonDepth) {
        return JsonResult<QVariant>::failure(QStringLiteral("Value nesting depth exceeds maximum."));
    }
    if (!value.isValid()) {
        return JsonResult<QVariant>::success(QVariant{});
    }
    if (value.isNull() && value.metaType().id() == QMetaType::Nullptr) {
        return JsonResult<QVariant>::success(QVariant::fromValue(nullptr));
    }
    if (value.metaType() == QMetaType::fromType<QJSValue>()) {
        return unwrapJsValue(value.value<QJSValue>(), depth, ancestors);
    }

    const int typeId = value.metaType().id();
    if (typeId == QMetaType::QObjectStar || (value.canConvert<QObject*>() && value.value<QObject*>() != nullptr)) {
        return JsonResult<QVariant>::failure(QStringLiteral("Unsupported QObject value at QML boundary."));
    }
    if (typeId == QMetaType::Double || typeId == QMetaType::Float) {
        const double d = value.toDouble();
        if (!std::isfinite(d)) {
            return JsonResult<QVariant>::failure(QStringLiteral("Non-finite number at QML boundary."));
        }
        return JsonResult<QVariant>::success(QVariant(d));
    }
    if (typeId == QMetaType::Bool || typeId == QMetaType::Int || typeId == QMetaType::LongLong ||
        typeId == QMetaType::Short || typeId == QMetaType::SChar || typeId == QMetaType::UShort ||
        typeId == QMetaType::UChar || typeId == QMetaType::UInt || typeId == QMetaType::QString) {
        return JsonResult<QVariant>::success(value);
    }
    if (typeId == QMetaType::ULongLong) {
        const qulonglong u = value.toULongLong();
        if (u > static_cast<qulonglong>(std::numeric_limits<qint64>::max())) {
            return JsonResult<QVariant>::failure(QStringLiteral("Unsigned 64-bit integer exceeds signed 64-bit JSON range."));
        }
        return JsonResult<QVariant>::success(QVariant(static_cast<qint64>(u)));
    }
    if (typeId == QMetaType::QUrl) {
        return JsonResult<QVariant>::success(QVariant(value.toUrl().toString()));
    }
    if (typeId == QMetaType::QStringList) {
        QVariantList out;
        const QStringList list = value.toStringList();
        out.reserve(list.size());
        for (const QString& entry : list) {
            out.append(entry);
        }
        return JsonResult<QVariant>::success(out);
    }
    if (typeId == QMetaType::QVariantList) {
        if (depth >= kMaxJsonDepth) {
            return JsonResult<QVariant>::failure(QStringLiteral("Value nesting depth exceeds maximum."));
        }
        QVariantList out;
        const QVariantList list = value.toList();
        out.reserve(list.size());
        for (const QVariant& entry : list) {
            auto sub = unwrapVariantDepth(entry, depth + 1U, ancestors);
            if (!sub) {
                return sub;
            }
            out.append(std::move(sub.value));
        }
        return JsonResult<QVariant>::success(out);
    }
    if (typeId == QMetaType::QVariantMap) {
        if (depth >= kMaxJsonDepth) {
            return JsonResult<QVariant>::failure(QStringLiteral("Value nesting depth exceeds maximum."));
        }
        QVariantMap out;
        const QVariantMap map = value.toMap();
        for (auto it = map.cbegin(); it != map.cend(); ++it) {
            auto sub = unwrapVariantDepth(it.value(), depth + 1U, ancestors);
            if (!sub) {
                return sub;
            }
            if (sub.value.isValid()) {
                out.insert(it.key(), std::move(sub.value));
            }
        }
        return JsonResult<QVariant>::success(out);
    }
    if (typeId == QMetaType::QJsonValue) {
        const QJsonValue jv = value.toJsonValue();
        if (jv.isNull()) {
            return JsonResult<QVariant>::success(QVariant::fromValue(nullptr));
        }
        if (jv.isUndefined()) {
            return JsonResult<QVariant>::success(QVariant{});
        }
        return unwrapVariantDepth(jv.toVariant(), depth, ancestors);
    }
    if (typeId == QMetaType::QJsonObject) {
        return unwrapVariantDepth(value.toJsonObject().toVariantMap(), depth, ancestors);
    }
    if (typeId == QMetaType::QJsonArray) {
        return unwrapVariantDepth(value.toJsonArray().toVariantList(), depth, ancestors);
    }
    return JsonResult<QVariant>::failure(
        QStringLiteral("Unsupported variant type '%1' at QML boundary.")
            .arg(QString::fromLatin1(value.metaType().name())));
}

JsonResult<QVariant> unwrapJsValue(const QJSValue& js, std::size_t depth, std::vector<QJSValue>& ancestors) {
    if (depth > kMaxJsonDepth) {
        return JsonResult<QVariant>::failure(QStringLiteral("JS value nesting depth exceeds maximum."));
    }
    if (js.isUndefined()) {
        return JsonResult<QVariant>::success(QVariant{});
    }
    if (js.isNull()) {
        return JsonResult<QVariant>::success(QVariant::fromValue(nullptr));
    }
    if (js.isBool()) {
        return JsonResult<QVariant>::success(QVariant(js.toBool()));
    }
    if (js.isNumber()) {
        const double d = js.toNumber();
        if (!std::isfinite(d)) {
            return JsonResult<QVariant>::failure(QStringLiteral("Non-finite JS number at QML boundary."));
        }
        return JsonResult<QVariant>::success(QVariant(d));
    }
    if (js.isString()) {
        return JsonResult<QVariant>::success(QVariant(js.toString()));
    }
    if (js.isQObject()) {
        return JsonResult<QVariant>::failure(QStringLiteral("Unsupported QObject JSValue at QML boundary."));
    }
    if (js.isQMetaObject()) {
        return JsonResult<QVariant>::failure(QStringLiteral("Unsupported QMetaObject JSValue at QML boundary."));
    }
    if (js.isDate()) {
        return JsonResult<QVariant>::failure(QStringLiteral("Non-JSON JS Date value at QML boundary."));
    }
    if (js.isCallable() || js.isError() || js.isRegExp()) {
        return JsonResult<QVariant>::failure(QStringLiteral("Non-JSON JS value (function/error/regexp) at QML boundary."));
    }
    if (js.isVariant()) {
        const QVariant boxed = js.toVariant();
        if (boxed.metaType() == QMetaType::fromType<QJSValue>()) {
            return JsonResult<QVariant>::failure(QStringLiteral("Unsupported boxed QJSValue variant at QML boundary."));
        }
        return unwrapVariantDepth(boxed, depth, ancestors);
    }
    const QV4::Object* v4Obj = QJSValuePrivate::asManagedType<QV4::Object>(&js);
    if (js.isArray() || (v4Obj != nullptr && v4Obj->isV4SequenceType())) {
        if (depth >= kMaxJsonDepth) {
            return JsonResult<QVariant>::failure(QStringLiteral("JS array nesting depth exceeds maximum."));
        }
        if (isAncestor(ancestors, js)) {
            return JsonResult<QVariant>::failure(QStringLiteral("Cyclic JS array at QML boundary."));
        }
        ancestors.push_back(js);
        const quint32 len = js.property(QStringLiteral("length")).toUInt();
        QVariantList out;
        out.reserve(static_cast<qsizetype>(len));
        for (quint32 i = 0; i < len; ++i) {
            auto sub = unwrapJsValue(js.property(i), depth + 1U, ancestors);
            if (!sub) {
                ancestors.pop_back();
                return sub;
            }
            out.append(sub.value.isValid() ? std::move(sub.value) : QVariant::fromValue(nullptr));
        }
        ancestors.pop_back();
        return JsonResult<QVariant>::success(out);
    }
    if (js.isObject()) {
        const QString exoticName = exoticJsObjectName(js);
        if (!exoticName.isEmpty()) {
            return JsonResult<QVariant>::failure(
                QStringLiteral("Non-JSON JS object (%1) at QML boundary.").arg(exoticName));
        }
        if (depth >= kMaxJsonDepth) {
            return JsonResult<QVariant>::failure(QStringLiteral("JS object nesting depth exceeds maximum."));
        }
        if (isAncestor(ancestors, js)) {
            return JsonResult<QVariant>::failure(QStringLiteral("Cyclic JS object at QML boundary."));
        }
        ancestors.push_back(js);
        QVariantMap out;
        QJSValueIterator it(js);
        while (it.hasNext()) {
            it.next();
            const QJSValue propVal = it.value();
            if (propVal.isUndefined()) {
                continue;
            }
            auto sub = unwrapJsValue(propVal, depth + 1U, ancestors);
            if (!sub) {
                ancestors.pop_back();
                return sub;
            }
            if (sub.value.isValid()) {
                out.insert(it.name(), std::move(sub.value));
            }
        }
        ancestors.pop_back();
        return JsonResult<QVariant>::success(out);
    }
    return JsonResult<QVariant>::failure(QStringLiteral("Unsupported QJSValue at QML boundary."));
}

JsonResult<QJsonValue> variantToJsonDepth(const QVariant& value, std::size_t depth) {
    if (depth > kMaxJsonDepth) {
        return JsonResult<QJsonValue>::failure(QStringLiteral("JSON nesting depth exceeds maximum."));
    }
    if (!value.isValid()) {
        return JsonResult<QJsonValue>::failure(QStringLiteral("Undefined value cannot be converted to JSON."));
    }
    const int typeId = value.metaType().id();
    if (typeId == QMetaType::Nullptr) {
        return JsonResult<QJsonValue>::success(QJsonValue::Null);
    }
    if (typeId == QMetaType::Bool) {
        return JsonResult<QJsonValue>::success(QJsonValue(value.toBool()));
    }
    if (typeId == QMetaType::Int || typeId == QMetaType::LongLong ||
        typeId == QMetaType::Short || typeId == QMetaType::SChar ||
        typeId == QMetaType::UInt || typeId == QMetaType::UShort ||
        typeId == QMetaType::UChar) {
        return JsonResult<QJsonValue>::success(QJsonValue(value.toLongLong()));
    }
    if (typeId == QMetaType::Double || typeId == QMetaType::Float) {
        const double d = value.toDouble();
        if (!std::isfinite(d)) {
            return JsonResult<QJsonValue>::failure(QStringLiteral("Non-finite number cannot be converted to JSON."));
        }
        return JsonResult<QJsonValue>::success(QJsonValue(d));
    }
    if (typeId == QMetaType::QString) {
        return JsonResult<QJsonValue>::success(QJsonValue(value.toString()));
    }
    if (typeId == QMetaType::QVariantList) {
        if (depth >= kMaxJsonDepth) {
            return JsonResult<QJsonValue>::failure(QStringLiteral("JSON nesting depth exceeds maximum."));
        }
        QJsonArray arr;
        for (const QVariant& entry : value.toList()) {
            if (!entry.isValid()) {
                arr.append(QJsonValue::Null);
                continue;
            }
            auto sub = variantToJsonDepth(entry, depth + 1U);
            if (!sub) {
                return sub;
            }
            arr.append(std::move(sub.value));
        }
        return JsonResult<QJsonValue>::success(arr);
    }
    if (typeId == QMetaType::QVariantMap) {
        if (depth >= kMaxJsonDepth) {
            return JsonResult<QJsonValue>::failure(QStringLiteral("JSON nesting depth exceeds maximum."));
        }
        QJsonObject obj;
        const QVariantMap map = value.toMap();
        for (auto it = map.cbegin(); it != map.cend(); ++it) {
            if (!it.value().isValid()) {
                continue;
            }
            auto sub = variantToJsonDepth(it.value(), depth + 1U);
            if (!sub) {
                return sub;
            }
            obj.insert(it.key(), std::move(sub.value));
        }
        return JsonResult<QJsonValue>::success(obj);
    }
    return JsonResult<QJsonValue>::failure(
        QStringLiteral("Unsupported variant type '%1' for JSON conversion.")
            .arg(QString::fromLatin1(value.metaType().name())));
}

} // namespace

JsonResult<QVariant> unwrapQmlVariant(const QVariant& value) {
    std::vector<QJSValue> ancestors;
    return unwrapVariantDepth(value, 0U, ancestors);
}

JsonResult<QJsonValue> qmlVariantToJson(const QVariant& value) {
    auto unwrapped = unwrapQmlVariant(value);
    if (!unwrapped) {
        return JsonResult<QJsonValue>::failure(unwrapped.error);
    }
    return variantToJsonDepth(unwrapped.value, 0U);
}

} // namespace nt::qtjson
