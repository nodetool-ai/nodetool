#pragma once
// Helpers the document backends and DocumentEditorHost share. Internal to
// nodetool_document_editor_host. Stateless functions, safe on any thread,
// and TaskSet, which is UI thread only.

#include "model/DocumentAuxiliaryModels.h"

#include <nodetool/core/result.h>

#include <QByteArray>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonValue>
#include <QString>

#include <algorithm>
#include <cstring>
#include <initializer_list>
#include <utility>
#include <vector>

namespace nt::document_editor::host::detail {

inline QByteArray bytesToQByteArray(const nodetool::Bytes &bytes) {
    const auto view = bytes.view();
    if (view.empty()) {
        return {};
    }
    return QByteArray(
        reinterpret_cast<const char *>(view.data()),  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
        static_cast<qsizetype>(view.size()));
}

inline nodetool::Bytes qByteArrayToBytes(const QByteArray &data) {
    std::vector<std::byte> out(static_cast<std::size_t>(data.size()));
    if (!out.empty()) {
        std::memcpy(out.data(), data.constData(), out.size());
    }
    return nodetool::Bytes(std::move(out));
}

inline QString firstNonEmptyString(const QJsonObject &obj, std::initializer_list<const char *> keys) {
    for (const char *key : keys) {
        const QJsonValue value = obj.value(QLatin1String(key));
        if (value.isString()) {
            const QString str = value.toString();
            if (!str.isEmpty()) {
                return str;
            }
        }
    }
    return {};
}

// A version list as the server, the read module and the daemon answer it.
inline std::vector<DocumentSnapshotEntry> parseSnapshotsJson(const QByteArray &jsonBytes) {
    std::vector<DocumentSnapshotEntry> entries;
    const QJsonDocument doc = QJsonDocument::fromJson(jsonBytes);
    QJsonArray array;
    if (doc.isArray()) {
        array = doc.array();
    } else if (doc.isObject()) {
        const QJsonObject obj = doc.object();
        if (obj.value(QStringLiteral("versions")).isArray()) {
            array = obj.value(QStringLiteral("versions")).toArray();
        } else if (obj.value(QStringLiteral("snapshots")).isArray()) {
            array = obj.value(QStringLiteral("snapshots")).toArray();
        } else if (obj.value(QStringLiteral("items")).isArray()) {
            array = obj.value(QStringLiteral("items")).toArray();
        }
    }
    entries.reserve(static_cast<std::size_t>(array.size()));
    for (const QJsonValue &val : array) {
        if (!val.isObject()) {
            continue;
        }
        const QJsonObject item = val.toObject();
        DocumentSnapshotEntry entry;
        entry.version = item.value(QStringLiteral("version")).toInt(
            item.value(QStringLiteral("version_number")).toInt(0));
        entry.name = firstNonEmptyString(item, {"name", "description", "label"});
        entry.saveType = firstNonEmptyString(item, {"saveType", "save_type"});
        entry.createdAt = firstNonEmptyString(item, {"createdAt", "created_at"});
        entry.content = firstNonEmptyString(item, {"content", "markdown"});
        entries.push_back(std::move(entry));
    }
    return entries;
}

// The operations one object started. The destructor cancels the pending ones,
// so no continuation runs after the owner is gone. UI thread only.
class TaskSet {
public:
    TaskSet() = default;
    ~TaskSet() { cancelAll(); }
    TaskSet(const TaskSet &) = delete;
    TaskSet &operator=(const TaskSet &) = delete;

    void track(nodetool::Task task) {
        m_tasks.erase(
            std::remove_if(
                m_tasks.begin(), m_tasks.end(), [](const nodetool::Task &existing) { return !existing.pending(); }),
            m_tasks.end());
        if (task.pending()) {
            m_tasks.push_back(std::move(task));
        }
    }

    void cancelAll() {
        for (auto &task : m_tasks) {
            task.cancel();
        }
        m_tasks.clear();
    }

private:
    std::vector<nodetool::Task> m_tasks;
};

}  // namespace nt::document_editor::host::detail
