#pragma once

#include <QCoreApplication>
#include <QCryptographicHash>
#include <QDir>
#include <QFileInfo>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLockFile>
#include <QSaveFile>
#include <QThread>
#include <stdexcept>

namespace nt::documentservice {

// Same-user discovery for persistent sessions. The checkpoint lock still
// protects against older clients that start a standalone service.
class SharedEndpoint {
public:
    SharedEndpoint(const QString& input, const QString& state, const QString& kind, const QString& digest)
        : m_path(pathFor(input)), m_owner(m_path + QStringLiteral(".lock")),
          m_identity{{"kind", kind}, {"seed", digest}, {"protocol", 2},
                     {"checkpoint", QFileInfo(state).absoluteFilePath()}} {
        m_owner.setStaleLockTime(0);
    }

    QJsonObject acquire() {
        for (int attempt = 0; attempt < 200; ++attempt) {
            if (m_owner.tryLock()) {
                QFile::remove(m_path);
                return {};
            }
            if (m_owner.error() != QLockFile::LockFailedError) { break; }
            qint64 pid = 0;
            QFile file(m_path);
            if (m_owner.getLockInfo(&pid, nullptr, nullptr) && file.open(QIODevice::ReadOnly)) {
                const auto row = QJsonDocument::fromJson(file.read(8192)).object();
                if (row.value(u"pid").toInteger() == pid) {
                    const auto ep = row.value(u"endpoint").toObject();
                    if (row.value(u"identity").toObject() != m_identity ||
                        ep.value(u"protocolVersion").toInt() != 2) {
                        throw std::runtime_error("Incompatible active session");
                    }
                    return ep;
                }
            }
            QThread::msleep(25);
        }
        throw std::runtime_error("Shared document unavailable");
    }

    void publish(const QJsonObject& endpoint) {
        QSaveFile file(m_path);
        const auto data = QJsonDocument(QJsonObject{{"identity", m_identity}, {"endpoint", endpoint},
                                                    {"pid", QCoreApplication::applicationPid()}})
                              .toJson(QJsonDocument::Compact);
        if (!file.open(QIODevice::WriteOnly) ||
            !file.setPermissions(QFile::ReadOwner | QFile::WriteOwner) ||
            file.write(data) != data.size() || !file.commit()) {
            throw std::runtime_error("Cannot publish private endpoint");
        }
    }

    ~SharedEndpoint() {
        if (m_owner.isLocked()) { QFile::remove(m_path); }
    }

private:
    static QString pathFor(const QString& input) {
        const auto directory = QDir::home().filePath(QStringLiteral(".nodetool-document-sessions"));
        const QFileInfo info(directory);
        if (info.isSymLink() || (!info.exists() && !QDir().mkdir(directory, QFile::ReadOwner |
                QFile::WriteOwner | QFile::ExeOwner) && !QFileInfo(directory).isDir())) {
            throw std::runtime_error("Cannot create session directory");
        }
#ifdef Q_OS_UNIX
        const QFileInfo actual(directory);
        if (actual.ownerId() != QFileInfo(QDir::homePath()).ownerId() ||
            (actual.permissions() & (QFile::ReadGroup | QFile::WriteGroup | QFile::ExeGroup |
                                     QFile::ReadOther | QFile::WriteOther | QFile::ExeOther))) {
            throw std::runtime_error("Private session directory required");
        }
#endif
        const auto key = QFileInfo(input).canonicalFilePath().toUtf8();
        return QDir(directory).filePath(QString::fromLatin1(
            QCryptographicHash::hash(key, QCryptographicHash::Sha256).toHex()));
    }
    QString m_path;
    QLockFile m_owner;
    QJsonObject m_identity;
};
} // namespace nt::documentservice
