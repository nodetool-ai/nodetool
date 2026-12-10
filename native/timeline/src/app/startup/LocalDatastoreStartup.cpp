#include "app/startup/LocalDatastoreStartup.h"

#include <nodetool/datastore/writer_lock.h>

#include <QDir>
#include <QFile>

#include <cstdio>
#include <cstring>
#include <filesystem>
#include <utility>

namespace nt::app {
namespace {

std::filesystem::path toFsPath(const QString& path) {
    if (path.isEmpty()) { return {}; }
    const QByteArray utf8 = path.toUtf8();
    return std::filesystem::path(
        std::u8string_view(reinterpret_cast<const char8_t*>(utf8.constData()), static_cast<std::size_t>(utf8.size())));
}

// The data folder of the server, the CLI and Electron (getNodetoolDataDir in
// packages/config/src/paths.ts), so a local timeline opens the same library.
// Windows: %APPDATA%\\nodetool. macOS and Linux: $XDG_DATA_HOME/nodetool when
// it is an absolute path, otherwise ~/.local/share/nodetool.
QString nodetoolDataDir() {
#ifdef Q_OS_WIN
    QString base = qEnvironmentVariable("APPDATA").trimmed();
    if (base.isEmpty()) { base = QDir::home().filePath(QStringLiteral("AppData/Roaming")); }
#else
    QString base = qEnvironmentVariable("XDG_DATA_HOME").trimmed();
    if (base.isEmpty() || QDir::isRelativePath(base)) { base = QDir::home().filePath(QStringLiteral(".local/share")); }
#endif
    return QDir(base).filePath(QStringLiteral("nodetool"));
}

constexpr char kLocalTimelinePrefix[] = "local://timeline/";
// Room for the server label that continueOnOwningServer writes in place.
constexpr std::size_t kLabelCapacity = 4096;

bool namesServer(int argc, char** argv) {
    for (int i = 1; i < argc; ++i) {
        for (const char* flag : {"--server", "--cloud-server", "--cloud-timeline", "--list-timelines"}) {
            if (std::strcmp(argv[i], flag) == 0) { return true; }
        }
    }
    return false;
}

}  // namespace

QString localOpenErrorCode(const nodetool::Error& error) {
    using nodetool::Errc;
    switch (error.code) {
    case Errc::Busy: return QStringLiteral("busy");
    case Errc::ServerOwnsFolder: return QStringLiteral("server_owns_folder");
    case Errc::SchemaMismatch: return QStringLiteral("schema_mismatch");
    case Errc::Unsupported: return QStringLiteral("unsupported");
    case Errc::Offline: return QStringLiteral("offline");
    case Errc::Timeout: return QStringLiteral("timeout");
    case Errc::Invalid: return QStringLiteral("invalid");
    case Errc::NotFound: return QStringLiteral("not_found");
    case Errc::NotGranted: return QStringLiteral("not_granted");
    case Errc::Corrupt: return QStringLiteral("corrupt");
    default: return QStringLiteral("internal");
    }
}

int takeLocalDatastoreArgs(int& argc, char** argv, LocalDatastoreConfig& out) {
    out = LocalDatastoreConfig{};
    const bool server = namesServer(argc, argv);
    const bool explicitServerEnv = !qEnvironmentVariable("NODETOOL_SERVER_URL").trimmed().isEmpty();
    const bool daemonDisabled = qEnvironmentVariable("NODETOOL_DAEMON") == QStringLiteral("0");
    out.defaultToDaemon = !server && !explicitServerEnv && !daemonDisabled;
    if (qEnvironmentVariableIntValue("NODETOOL_LOCAL_DATASTORE") != 0) {
        out.enabled = true;
    }
    // The daemon owns the local database, so the app runs in local mode (daemon.md, section 3).
    if (!server && qEnvironmentVariable("NODETOOL_DAEMON") == QStringLiteral("1")) {
        out.enabled = true;
    }
    out.dataDir = qEnvironmentVariable("NODETOOL_DATA_DIR");
    out.writeModuleDir = qEnvironmentVariable("NODETOOL_WRITE_MODULE_DIR");
    out.readModuleDir = qEnvironmentVariable("NODETOOL_READ_MODULE_DIR");
    out.userId = qEnvironmentVariable("NODETOOL_LOCAL_USER_ID");

    int kept = 1;
    for (int i = 1; i < argc; ++i) {
        const char* arg = argv[i];
        auto takeValue = [&](QString& dest) -> bool {
            if (i + 1 >= argc) {
                std::fprintf(stderr, "error: %s needs a value\n", arg);
                return false;
            }
            dest = QString::fromLocal8Bit(argv[++i]);
            return true;
        };
        if (std::strcmp(arg, "--local-datastore") == 0) {
            out.enabled = true;
        } else if (std::strcmp(arg, "--data-dir") == 0) {
            if (!takeValue(out.dataDir)) { return 2; }
            out.enabled = true;
        } else if (std::strcmp(arg, "--local-db") == 0) {
            if (!takeValue(out.database)) { return 2; }
            out.enabled = true;
        } else if (std::strcmp(arg, "--write-module-dir") == 0) {
            if (!takeValue(out.writeModuleDir)) { return 2; }
        } else if (std::strcmp(arg, "--read-module-dir") == 0) {
            if (!takeValue(out.readModuleDir)) { return 2; }
        } else if (!server && std::strcmp(arg, "--timeline") == 0) {
            if (!takeValue(out.timelineId)) { return 2; }
        } else {
            argv[kept++] = argv[i];
        }
    }
    if (!out.timelineId.isEmpty()) {
        if (!out.enabled && out.defaultToDaemon) {
            out.enabled = true;
        }
        if (!out.enabled) {
            std::fprintf(stderr, "usage: nodetool-timeline --server URL --timeline ID [mode options]\n"
                                 "       nodetool-timeline --data-dir DIR --timeline ID [mode options]\n");
            return 2;
        }
        out.timelineLabel.reserve(kLabelCapacity);
        out.timelineLabel = kLocalTimelinePrefix + out.timelineId.toStdString();
        // The removed option took two slots, so the label fits.
        argv[kept++] = out.timelineLabel.data();
    }
    argc = kept;
    argv[argc] = nullptr;
    return 0;
}

LocalDatastoreOpenResult openLocalDatastoreHost(const LocalDatastoreConfig& config) {
    nt::server::LocalHostOptions options;
    QString dataDir = config.dataDir;
    if (dataDir.isEmpty() && config.database.isEmpty()) {
        dataDir = nodetoolDataDir();
        QDir().mkpath(dataDir);
    }
    options.dataDir = toFsPath(dataDir);
    options.database = toFsPath(config.database);
    options.writeModuleDir = toFsPath(config.writeModuleDir);
    options.readModuleDir = toFsPath(config.readModuleDir);
    if (!config.userId.isEmpty()) {
        options.userId = config.userId.toStdString();
    }
    options.appName = "nodetool-timeline";

    const std::filesystem::path lockDir = !options.database.empty() ? options.database.parent_path() : options.dataDir;
    auto opened = nt::server::TimelineHost::openLocal(std::move(options));
    if (!opened) {
        const auto& err = opened.error();
        LocalDatastoreOpenResult result;
        result.writerLocked = err.code == nodetool::Errc::Busy;
        // A Busy that names another database keeps its own text (D2).
        result.error = err.code == nodetool::Errc::Busy && err.subject != "writer_locked" && !err.message.empty()
                           ? QString::fromStdString(err.message)
                           : nt::server::formatWriterLockError(err, lockDir);
        result.failure = err;
        if (err.code == nodetool::Errc::ServerOwnsFolder && !err.subject.empty()) {
            result.serverUrl = QUrl(QString::fromStdString(err.subject));
            // The record can be newer than the launch result. The server's
            // identity check refuses a mismatch when the app connects.
            if (const auto holder = nodetool::datastore::WriterLock::readHolder(lockDir)) {
                result.serverInstance = QString::fromStdString(holder.value().instanceId);
            }
        }
        return result;
    }
    LocalDatastoreOpenResult result;
    result.host = std::move(opened).value();
    return result;
}

bool continueOnOwningServer(LocalDatastoreConfig& config, const LocalDatastoreOpenResult& result) {
    if (result.host || !result.serverUrl.isValid() || result.serverUrl.host().isEmpty() ||
        result.serverInstance.isEmpty()) {
        return false;
    }
    if (!config.timelineId.isEmpty()) {
        QUrl label = result.serverUrl;
        label.setFragment(QStringLiteral("timeline=") + config.timelineId);
        const std::string text = label.toString().toStdString();
        if (text.size() >= config.timelineLabel.capacity()) { return false; }
        // In place: argv keeps its pointer into this buffer.
        config.timelineLabel.assign(text);
    } else {
        qputenv("NODETOOL_SERVER_URL", result.serverUrl.toString().toUtf8());
    }
    qputenv("NODETOOL_TIMELINE_EXPECT_INSTANCE", result.serverInstance.toUtf8());
    config.enabled = false;
    return true;
}

}  // namespace nt::app
