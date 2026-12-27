#pragma once

#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLockFile>
#include <QSaveFile>

#include <filesystem>
#include <stdexcept>
#include <utility>

namespace nt::documentservice {

class Checkpoint {
public:
    Checkpoint(const QString& path, const QString& seedPath, QString kind, QString seedDigest)
        : m_path(absolutePath(path)),
          m_kind(std::move(kind)),
          m_seedDigest(std::move(seedDigest)),
          m_owner(m_path + QStringLiteral(".lock")) {
        const QFileInfo target(m_path);
        const auto source = QFileInfo(seedPath).filesystemAbsoluteFilePath();
        const auto isSeed = [&](const QFileInfo& candidate) {
            std::error_code error;
            return std::filesystem::equivalent(candidate.filesystemAbsoluteFilePath(), source, error);
        };
        if (target.isSymLink() || isSeed(target) || isSeed(QFileInfo(m_owner.fileName()))) {
            throw std::runtime_error("Checkpoint must be separate from the seed document");
        }
        // Keep ownership for the entire server lifetime. Dead processes can be recovered
        // immediately while a live process retains its lock regardless of its age.
        m_owner.setStaleLockTime(0);
        if (!m_owner.tryLock()) { throw std::runtime_error("Cannot acquire checkpoint ownership"); }
    }

    QJsonObject read() const {
        QFile file(m_path);
        if (!QFileInfo::exists(m_path)) { return {}; }
        if (!file.open(QIODevice::ReadOnly) || file.size() > maxBytes) {
            throw std::runtime_error("Cannot read checkpoint");
        }
        const auto state = QJsonDocument::fromJson(file.readAll()).object();
        if (state.value(u"version").toInt() != 1 || state.value(u"kind") != m_kind ||
            state.value(u"seedDigest") != m_seedDigest || !state.value(u"session").isObject()) {
            throw std::runtime_error("Invalid checkpoint or seed document mismatch");
        }
        return state;
    }

    bool write(QJsonObject state) const {
        state.insert("version", 1);
        state.insert("kind", m_kind);
        state.insert("seedDigest", m_seedDigest);
        const auto bytes = QJsonDocument(state).toJson(QJsonDocument::Compact);
        QSaveFile file(m_path);
        // No direct-write fallback. A crash leaves either the previous snapshot
        // or the complete replacement, including the mutation receipts.
        return bytes.size() <= maxBytes && file.open(QIODevice::WriteOnly) &&
               file.setPermissions(QFileDevice::ReadOwner | QFileDevice::WriteOwner) &&
               file.write(bytes) == bytes.size() && file.commit();
    }

private:
    static QString absolutePath(const QString& path) {
        const QFileInfo target(path);
        const auto parent = QFileInfo(target.absolutePath()).canonicalFilePath();
        if (parent.isEmpty() || target.fileName().isEmpty()) {
            throw std::runtime_error("Checkpoint directory must exist");
        }
        return parent + u'/' + target.fileName();
    }

    static constexpr qint64 maxBytes = 128 * 1024 * 1024;
    QString m_path;
    QString m_kind;
    QString m_seedDigest;
    QLockFile m_owner;
};

} // namespace nt::documentservice
