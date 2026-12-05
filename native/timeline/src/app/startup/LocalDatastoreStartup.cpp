#include "app/startup/LocalDatastoreStartup.h"

#include <QFile>
#include <QStandardPaths>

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

}  // namespace

int takeLocalDatastoreArgs(int& argc, char** argv, LocalDatastoreConfig& out) {
    out = LocalDatastoreConfig{};
    if (qEnvironmentVariableIntValue("NODETOOL_LOCAL_DATASTORE") != 0) {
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
        } else {
            argv[kept++] = argv[i];
        }
    }
    argc = kept;
    argv[argc] = nullptr;
    return 0;
}

LocalDatastoreOpenResult openLocalDatastoreHost(const LocalDatastoreConfig& config) {
    nt::server::LocalHostOptions options;
    QString dataDir = config.dataDir;
    if (dataDir.isEmpty() && config.database.isEmpty()) {
        dataDir = QStandardPaths::writableLocation(QStandardPaths::AppLocalDataLocation);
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
        return {
            .host = {},
            .writerLocked = (err.code == nodetool::Errc::Busy),
            .error = nt::server::formatWriterLockError(err, lockDir),
        };
    }
    return {
        .host = std::move(opened).value(),
        .writerLocked = false,
        .error = {},
    };
}

}  // namespace nt::app
