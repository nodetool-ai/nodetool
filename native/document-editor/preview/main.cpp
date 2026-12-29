// Standalone preview executable for NodeTool.DocumentEditor.
// Thread affinity: UI thread only.

#include "model/DocumentController.h"
#include "PreviewHistory.h"
#include "PreviewSession.h"

#if defined(NODETOOL_DOCUMENT_EDITOR_PREVIEW_HOST)
#include "host/DocumentEditorHost.h"
#include "model/DocumentSyncController.h"
#endif

#include <QCommandLineParser>
#include <QDateTime>
#include <QDir>
#include <QElapsedTimer>
#include <QEventLoop>
#include <QFile>
#include <QJsonDocument>
#include <QJsonObject>
#include <QSaveFile>
#include <QThread>
#include <QTimer>
#include <QFileInfo>
#include <QGuiApplication>
#include <QPointer>
#include <QQmlApplicationEngine>
#include <QQuickWindow>
#include <QUrl>
#include <QVariantMap>

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <memory>
#include <string_view>
#include <vector>

namespace {

using nt::document_editor::DocumentController;
#if defined(NODETOOL_DOCUMENT_EDITOR_PREVIEW_HOST)
using nt::document_editor::host::DocumentEditorHost;
using nt::document_editor::host::DocumentHostServices;
using nt::document_editor::host::LocalDocumentHostOptions;
using nt::document_editor::host::openLocalDocumentServices;
#endif

QString sampleMarkdown() {
    return QStringLiteral(
        "---\n"
        "title: Product Launch Brief\n"
        "owner: Studio Team\n"
        "---\n\n"
        "# Product Launch Brief\n\n"
        "This document demonstrates **bold**, *italic*, ~~strikethrough~~, `inline code`, "
        "and a [NodeTool link](https://nodetool.ai).\n\n"
        "## Milestones\n\n"
        "- [x] Finalize native Markdown block engine\n"
        "- [x] Wire live outline and proposal reconciliation\n"
        "- [ ] Publish release notes\n\n"
        "### Architecture Notes\n\n"
        "> Every untouched block and whitespace gap round-trips byte-for-byte.\n\n"
        "1. Parse Markdown into stable block IDs.\n"
        "2. Render virtualized block delegates.\n"
        "3. Reconcile staged edits without losing draft work.\n\n"
        "```cpp\n"
        "int main() {\n"
        "    return 0;\n"
        "}\n"
        "```\n\n"
        "| Surface | Status | Owner |\n"
        "| --- | --- | --- |\n"
        "| Block Engine | Ready | Core |\n"
        "| QML Suite | Ready | Native UI |\n\n"
        "---\n\n"
        "![Hero Shot](storyboard://sb-demo#shot=s1 \"Opening frame\")\n");
}

void populateDemoState(DocumentController &controller) {
    const QString body = sampleMarkdown();
    controller.loadDocument(
        QStringLiteral("preview-doc-1"),
        QStringLiteral("Launch Brief.md"),
        body,
        QStringLiteral("2026-12-03T10:00:00Z"));

    controller.addOrUpdateSnapshot(
        1,
        QStringLiteral("Initial draft"),
        QStringLiteral("manual"),
        QStringLiteral("2026-12-01 09:15"),
        QStringLiteral("# Product Launch Brief\n\nInitial outline for the native release.\n"));
    controller.addOrUpdateSnapshot(
        2,
        QStringLiteral("Pre-review checkpoint"),
        QStringLiteral("auto"),
        QStringLiteral("2026-12-02 16:40"),
        body);

    const QString proposed = QString(body).replace(
        QStringLiteral("- [ ] Publish release notes"),
        QStringLiteral("- [ ] Publish release notes and showcase video"));
    controller.receiveProposal(
        QStringLiteral("prop-demo-1"),
        QStringLiteral("preview-doc-1"),
        QStringLiteral("thread-demo"),
        QStringLiteral("turn-1"),
        body,
        proposed);
}

// The standalone preview: in-memory snapshots and saves to the open file.
// `controller`, `session` and `previewState` are borrowed and outlive the
// connections, which end with `controller`.
void wireStandalonePreview(
    DocumentController &controller, PreviewSession &session, PreviewHistory &previewState,
    const QString &activeLocalPath) {
    // Wire interactive in-memory snapshot management and local file saves for hands-on testing.
    if (activeLocalPath.isEmpty()) {
        previewState.snapshots.push_back(nt::document_editor::DocumentSnapshotEntry{
            1,
            QStringLiteral("Initial draft"),
            QStringLiteral("manual"),
            QStringLiteral("2026-12-01 09:15"),
            QStringLiteral("# Product Launch Brief\n\nInitial outline for the native release.\n"),
        });
        previewState.snapshots.push_back(nt::document_editor::DocumentSnapshotEntry{
            2,
            QStringLiteral("Pre-review checkpoint"),
            QStringLiteral("auto"),
            QStringLiteral("2026-12-02 16:40"),
            controller.sourceMarkdown(),
        });
        previewState.nextVersion = 3;
    }
    const auto syncSnapshots = [&controller, &previewState]() {
        controller.setSnapshotsList(previewState.snapshots);
    };
    // Snapshots belong to one document. The demo's seeded snapshots must never be
    // restorable into a real file, so a newly opened file starts with none.
    resetHistoryOnFileChange(session, controller, previewState);
    const auto addManualSnapshot = [&controller, &previewState, &session, syncSnapshots]() {
        if (!session.currentFile().isEmpty()) {
            controller.saveLocalFile(session.currentFile());
        }
        const int ver = previewState.nextVersion++;
        previewState.snapshots.push_back(nt::document_editor::DocumentSnapshotEntry{
            ver,
            QStringLiteral("Snapshot %1").arg(ver),
            QStringLiteral("manual"),
            QDateTime::currentDateTime().toString(QStringLiteral("yyyy-MM-dd HH:mm")),
            controller.sourceMarkdown(),
        });
        syncSnapshots();
        controller.selectSnapshot(ver, controller.sourceMarkdown());
    };

    QObject::connect(&controller, &DocumentController::manualSnapshotRequested, &controller, addManualSnapshot);
    QObject::connect(&controller, &DocumentController::createSnapshotRequested, &controller, addManualSnapshot);
    QObject::connect(
        &controller,
        &DocumentController::renameSnapshotRequested,
        &controller,
        [&previewState, syncSnapshots](int version, const QString &name) {
            for (auto &entry : previewState.snapshots) {
                if (entry.version == version) {
                    entry.name = name;
                    break;
                }
            }
            syncSnapshots();
        });
    QObject::connect(
        &controller,
        &DocumentController::deleteSnapshotRequested,
        &controller,
        [&previewState, syncSnapshots](int version) {
            previewState.snapshots.erase(
                std::remove_if(
                    previewState.snapshots.begin(),
                    previewState.snapshots.end(),
                    [version](const auto &e) { return e.version == version; }),
                previewState.snapshots.end());
            syncSnapshots();
        });
    QObject::connect(
        &controller,
        &DocumentController::restoreSnapshotRequested,
        &controller,
        [&controller, &previewState](int version) {
            for (const auto &entry : previewState.snapshots) {
                if (entry.version == version) {
                    controller.expectOwnWrite();
                    controller.setSourceMarkdown(entry.content);
                    controller.cancelOwnWrite();
                    break;
                }
            }
        });
    controller.setSupportedSaveAsFormats({QStringLiteral("md"), QStringLiteral("txt")});
    controller.setSaveAsManaged(true);
    QObject::connect(
        &controller,
        &DocumentController::saveAsRequested,
        &controller,
        [&controller, &session](const QString &format, const QString &directory, const QString &name) {
            bool overwriteRequired = false;
            QString targetPath;
            const bool ok = session.saveAs(
                format,
                directory,
                name,
                controller.saveAsAllowOverwrite(),
                &overwriteRequired,
                &targetPath);
            if (ok) {
                qInfo("Saved local file: %s", qPrintable(targetPath));
            }
            controller.reportSaveAsFinished(ok, ok ? QString() : session.error(), overwriteRequired, targetPath);
        });
    // Saves go to whichever file the session has open. An untargeted document
    // requires Save As and stays dirty until written to a chosen destination.
    controller.setSaveCallback(
        [ctrl = QPointer<DocumentController>(&controller), sess = QPointer<PreviewSession>(&session)](
            const nt::document_editor::DocumentSaveRequest & /*request*/,
            nt::document_editor::SaveCompletion done) {
            nt::document_editor::DocumentSaveResult res;
            const QString path = sess ? sess->currentFile() : QString();
            if (path.isEmpty()) {
                res.ok = false;
                res.retryable = false;
                res.error = QStringLiteral("No file destination is selected. Use Save As to save your changes.");
                done(res);
                return;
            }
            res.ok = ctrl && ctrl->saveLocalFile(path);
            if (!res.ok) {
                const QString detail = ctrl ? ctrl->lastLocalSaveError() : QString();
                res.error = detail.isEmpty()
                                ? QStringLiteral("Failed to write %1").arg(path)
                                : QStringLiteral("Failed to write %1: %2").arg(path, detail);
            }
            if (res.ok) {
                res.updatedAt = QDateTime::currentDateTimeUtc().toString(Qt::ISODate);
            }
            done(res);
        });
}

// Hosted Save As exports a local copy without altering the document's server/daemon binding.
void wireHostedSaveAs(DocumentController &controller) {
    controller.setSupportedSaveAsFormats({QStringLiteral("md"), QStringLiteral("txt")});
    controller.setSaveAsManaged(true);
    QObject::connect(
        &controller,
        &DocumentController::saveAsRequested,
        &controller,
        [&controller](const QString &format, const QString &directory, const QString &name) {
            if (format != QLatin1StringView("md") && format != QLatin1StringView("txt")) {
                controller.reportSaveAsFinished(
                    false,
                    QStringLiteral("Format '%1' is not supported for local export.").arg(format),
                    false,
                    {});
                return;
            }
            const QString trimmedName = name.trimmed();
            if (trimmedName.isEmpty()) {
                controller.reportSaveAsFinished(false, QStringLiteral("Enter a file name to export."), false, {});
                return;
            }
            const QString ext = QLatin1Char('.') + format;
            const QString fileName =
                trimmedName.endsWith(ext, Qt::CaseInsensitive) ? trimmedName : (trimmedName + ext);
            const QString dir = directory.trimmed().isEmpty() ? QDir::currentPath() : directory.trimmed();
            const QString target = QDir::cleanPath(QFileInfo(QDir(dir).filePath(fileName)).absoluteFilePath());
            if (QFileInfo::exists(target) && !controller.saveAsAllowOverwrite()) {
                controller.reportSaveAsFinished(
                    false,
                    QStringLiteral("%1 already exists. Confirm to replace it.").arg(QFileInfo(target).fileName()),
                    true,
                    target);
                return;
            }
            if (!controller.exportLocalFile(target)) {
                const QString detail = controller.lastLocalSaveError();
                controller.reportSaveAsFinished(
                    false,
                    detail.isEmpty() ? QStringLiteral("Failed to export %1").arg(target) : detail,
                    false,
                    target);
                return;
            }
            qInfo("Exported hosted document to: %s", qPrintable(target));
            controller.reportSaveAsFinished(true, {}, false, target);
        });
}

#if defined(NODETOOL_DOCUMENT_EDITOR_PREVIEW_HOST)

std::filesystem::path toFsPath(const QString &path) {
    const QByteArray utf8 = path.toUtf8();
    return std::filesystem::path(std::u8string_view(
        reinterpret_cast<const char8_t *>(utf8.constData()),  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
        static_cast<std::size_t>(utf8.size())));
}

// What `--document` names. A value.
struct DocumentTarget {
    QString id;
    // True: a Markdown asset (`asset:<id>`). False: a script (`script:<id>`).
    bool markdownAsset = false;
};

// `script:<id>`, the one document kind the editor saves (daemon.md, F8), or
// `asset:<id>`, a Markdown document (daemon.md 7.8).
bool documentTargetOf(const QString &document, DocumentTarget *target) {
    static const QLatin1StringView script("script:");
    static const QLatin1StringView asset("asset:");
    if (document.startsWith(script) && document.size() > script.size()) {
        *target = DocumentTarget{document.sliced(script.size()), false};
        return true;
    }
    if (document.startsWith(asset) && document.size() > asset.size()) {
        *target = DocumentTarget{document.sliced(asset.size()), true};
        return true;
    }
    return false;
}

void openTarget(DocumentEditorHost &host, const DocumentTarget &target) {
    if (target.markdownAsset) {
        host.openMarkdownAsset(target.id);
    } else {
        host.openDocument(target.id, nodetool::documents::DocumentKind::Script);
    }
}

void addLocalOptions(QCommandLineParser &parser) {
    parser.addOption({QStringLiteral("data-dir"), QStringLiteral("Data folder of the local database"), QStringLiteral("DIR")});
    parser.addOption({QStringLiteral("local-db"), QStringLiteral("Local database file"), QStringLiteral("FILE")});
    parser.addOption({QStringLiteral("document"), QStringLiteral("Document to open: script:<id> or asset:<id>"), QStringLiteral("KIND:ID")});
    parser.addOption({QStringLiteral("project-folder"),
                      QStringLiteral("Folder of a project, where the file of asset:<id> is. Repeat for more folders"),
                      QStringLiteral("DIR")});
}

nodetool::Result<DocumentHostServices> openLocalServices(const QCommandLineParser &parser) {
    LocalDocumentHostOptions options;
    options.dataDir = toFsPath(parser.value(QStringLiteral("data-dir")));
    options.database = toFsPath(parser.value(QStringLiteral("local-db")));
    // The document names its own project.
    options.projectId.clear();
    // The file of a Markdown asset is read from these folders.
    for (const QString &folder : parser.values(QStringLiteral("project-folder"))) {
        options.projectFolders.push_back(toFsPath(folder));
    }
    return openLocalDocumentServices(std::move(options));
}

QString errorCodeOf(const nodetool::Error &error) {
    using nodetool::Errc;
    switch (error.code) {
    case Errc::Busy: return QStringLiteral("busy");
    case Errc::ServerOwnsFolder: return QStringLiteral("server_owns_folder");
    case Errc::SchemaMismatch: return QStringLiteral("schema_mismatch");
    case Errc::Unsupported: return QStringLiteral("unsupported");
    case Errc::Offline: return QStringLiteral("offline");
    case Errc::Invalid: return QStringLiteral("invalid");
    case Errc::NotFound: return QStringLiteral("not_found");
    default: return QStringLiteral("internal");
    }
}

// The headless save (daemon.md, section 3):
//
//   nodetool-document-editor-preview --data-dir DIR --document script:ID --save-markdown FILE
//       [--wait-before-save FILE] [--save-report FILE]
//   nodetool-document-editor-preview --data-dir DIR --document asset:ID --project-folder DIR
//       --save-markdown FILE
//
// Loads the document, replaces its Markdown with the content of FILE and saves
// once through DocumentSyncController. --wait-before-save prints
// `{"loaded":...}` and waits until its file exists. Prints one JSON line: ok,
// updatedAt, baseUpdatedAt, instance, dirtyAfter and the error with its code.
// Exit 0 on a save, 1 on a failure, 2 on a usage error. Main thread only.
int saveMarkdownCli(int argc, char **argv) {
    QCoreApplication app(argc, argv);
    QCoreApplication::setApplicationName(QStringLiteral("nodetool-document-editor-preview"));
    QCoreApplication::setOrganizationName(QStringLiteral("NodeTool"));
    QCommandLineParser parser;
    parser.addHelpOption();
    addLocalOptions(parser);
    parser.addOption({QStringLiteral("save-markdown"), QStringLiteral("Save the Markdown of FILE and exit"), QStringLiteral("FILE")});
    parser.addOption({QStringLiteral("wait-before-save"), QStringLiteral("Print the load and wait until FILE exists"), QStringLiteral("FILE")});
    parser.addOption({QStringLiteral("save-report"), QStringLiteral("Also write the JSON to FILE"), QStringLiteral("FILE")});
    parser.process(app);
    DocumentTarget target;
    if (!documentTargetOf(parser.value(QStringLiteral("document")), &target) ||
        (!parser.isSet(QStringLiteral("data-dir")) && !parser.isSet(QStringLiteral("local-db")))) {
        std::fprintf(stderr, "usage: nodetool-document-editor-preview --data-dir DIR --document script:ID|asset:ID "
                             "[--project-folder DIR] --save-markdown FILE [--wait-before-save FILE] [--save-report FILE]\n"
                             "Only a script and a Markdown asset are accepted.\n");
        return 2;
    }
    const QString scriptId = target.id;

    QJsonObject out;
    const auto finish = [&](int code) {
        const QByteArray line = QJsonDocument(out).toJson(QJsonDocument::Compact);
        std::printf("%s\n", line.constData());
        std::fflush(stdout);
        if (parser.isSet(QStringLiteral("save-report"))) {
            QSaveFile file(parser.value(QStringLiteral("save-report")));
            if (file.open(QIODevice::WriteOnly)) {
                file.write(line);
                file.commit();
            }
        }
        return code;
    };
    const auto fail = [&](const QString &error, const QString &code = {}) {
        out.insert(QStringLiteral("ok"), false);
        out.insert(QStringLiteral("error"), error);
        if (!code.isEmpty()) {
            out.insert(QStringLiteral("code"), code);
        }
        return finish(1);
    };

    QFile markdownFile(parser.value(QStringLiteral("save-markdown")));
    if (!markdownFile.open(QIODevice::ReadOnly)) {
        return fail(QStringLiteral("cannot read %1").arg(markdownFile.fileName()));
    }
    const QString markdown = QString::fromUtf8(markdownFile.readAll());

    auto opened = openLocalServices(parser);
    if (!opened) {
        return fail(QString::fromStdString(opened.error().message), errorCodeOf(opened.error()));
    }
    out.insert(QStringLiteral("daemon"), opened.value().daemon != nullptr);

    DocumentController controller;
    // The host retires the services on a helper thread that the application joins.
    DocumentEditorHost host(&controller);
    host.attachServices(std::move(opened).value());

    QEventLoop loop;
    QString openError;
    QString baseUpdatedAt;
    bool openedDocument = false;
    QObject::connect(&host, &DocumentEditorHost::documentOpened, &loop, [&](const QString &, const QString &updatedAt) {
        openedDocument = true;
        baseUpdatedAt = updatedAt;
        loop.quit();
    });
    QObject::connect(&host, &DocumentEditorHost::documentOpenFailed, &loop, [&](const QString &, const QString &error) {
        openError = error;
        loop.quit();
    });
    QTimer::singleShot(30000, &loop, &QEventLoop::quit);
    openTarget(host, target);
    // A refusal can arrive inside the call.
    if (!openedDocument && openError.isEmpty()) {
        loop.exec();
    }
    if (!openedDocument) {
        return fail(openError.isEmpty() ? QStringLiteral("timed out loading document %1").arg(scriptId) : openError);
    }
    const QString instance = controller.syncController()->writerInstance();
    out.insert(QStringLiteral("baseUpdatedAt"), baseUpdatedAt);
    out.insert(QStringLiteral("instance"), instance);

    if (parser.isSet(QStringLiteral("wait-before-save"))) {
        const QJsonObject loaded{{QStringLiteral("loaded"), baseUpdatedAt}, {QStringLiteral("instance"), instance}};
        std::printf("%s\n", QJsonDocument(loaded).toJson(QJsonDocument::Compact).constData());
        std::fflush(stdout);
        QElapsedTimer waited;
        waited.start();
        while (!QFileInfo::exists(parser.value(QStringLiteral("wait-before-save")))) {
            if (waited.elapsed() > 120000) {
                return fail(QStringLiteral("timed out waiting for %1").arg(parser.value(QStringLiteral("wait-before-save"))));
            }
            // Queued completions and watch events keep arriving during the wait.
            QCoreApplication::processEvents(QEventLoop::AllEvents, 20);
            QThread::msleep(20);
        }
    }

    controller.setSourceMarkdown(markdown);
    out.insert(QStringLiteral("dirtyBefore"), controller.syncController()->isDirty());
    bool flushed = false;
    bool saved = false;
    QString saveError;
    controller.flushAsync([&](bool ok, const QString &error) {
        flushed = true;
        saved = ok;
        saveError = error;
        loop.quit();
    });
    if (!flushed) {
        QTimer::singleShot(90000, &loop, &QEventLoop::quit);
        loop.exec();
    }
    out.insert(QStringLiteral("ok"), saved);
    out.insert(QStringLiteral("updatedAt"), controller.syncController()->revision());
    out.insert(QStringLiteral("dirtyAfter"), controller.syncController()->isDirty());
    if (!saved) {
        out.insert(QStringLiteral("error"), flushed ? saveError : QStringLiteral("timed out saving document %1").arg(scriptId));
    }
    host.closeDocument();
    return finish(saved ? 0 : 1);
}

#endif  // NODETOOL_DOCUMENT_EDITOR_PREVIEW_HOST

}  // namespace

int main(int argc, char **argv) {
    try {
#if defined(NODETOOL_DOCUMENT_EDITOR_PREVIEW_HOST)
        // Headless: no QGuiApplication and no window.
        for (int i = 1; i < argc; ++i) {
            if (std::strcmp(argv[i], "--save-markdown") == 0 || std::strncmp(argv[i], "--save-markdown=", 16) == 0) {
                return saveMarkdownCli(argc, argv);
            }
        }
#endif
        QGuiApplication app(argc, argv);
        app.setApplicationName(QStringLiteral("nodetool-document-editor-preview"));
        app.setOrganizationName(QStringLiteral("NodeTool"));

        QCommandLineParser parser;
        parser.setApplicationDescription(QStringLiteral("Standalone preview for NodeTool.DocumentEditor"));
        parser.addHelpOption();
        parser.addPositionalArgument(QStringLiteral("file"), QStringLiteral("Optional Markdown (.md) file to open"));
#if defined(NODETOOL_DOCUMENT_EDITOR_PREVIEW_HOST)
        addLocalOptions(parser);
#endif
        parser.process(app);

        PreviewHistory previewState;

        DocumentController controller;
        PreviewSession session(controller);
        bool openedFile = false;
        bool hosted = false;
#if defined(NODETOOL_DOCUMENT_EDITOR_PREVIEW_HOST)
        // `--data-dir DIR --document script:ID`, or `asset:ID` with `--project-folder DIR`:
        // the document of a local database, loaded and saved through the host
        // adapter. Destroyed before `controller`.
        std::unique_ptr<DocumentEditorHost> documentHost;
        if (parser.isSet(QStringLiteral("document"))) {
            DocumentTarget target;
            if (!documentTargetOf(parser.value(QStringLiteral("document")), &target)) {
                qCritical("--document wants script:<id> or asset:<id>.");
                return 2;
            }
            auto opened = openLocalServices(parser);
            if (!opened) {
                qCritical("error: %s: %s", qPrintable(errorCodeOf(opened.error())), opened.error().message.c_str());
                return 1;
            }
            documentHost = std::make_unique<DocumentEditorHost>(&controller);
            documentHost->attachServices(std::move(opened).value());
            QObject::connect(documentHost.get(), &DocumentEditorHost::documentOpenFailed, &app,
                             [](const QString &, const QString &error) {
                                 qCritical("error: %s", qPrintable(error));
                                 // Queued: a refusal can arrive before the event loop runs.
                                 QMetaObject::invokeMethod(
                                     QCoreApplication::instance(), []() { QCoreApplication::exit(1); }, Qt::QueuedConnection);
                             });
            openTarget(*documentHost, target);
            hosted = true;
        }
#endif
        const QStringList args = parser.positionalArguments();
        if (hosted) {
            // The host loads the document.
        } else if (!args.isEmpty()) {
            const QFileInfo fileInfo(args.constFirst());
            session.openProject(fileInfo.absolutePath());
            openedFile = session.openFile(fileInfo.absoluteFilePath());
            if (!openedFile) {
                qWarning("Failed to open Markdown file: %s", qPrintable(args.constFirst()));
            }
        } else {
            session.restoreLastProject();
        }
        if (!openedFile && !hosted) {
            populateDemoState(controller);
        }
        const QString activeLocalPath = session.currentFile();

        if (!hosted) {
            wireStandalonePreview(controller, session, previewState, activeLocalPath);
        } else {
            wireHostedSaveAs(controller);
        }

        QQmlApplicationEngine engine;
        engine.setInitialProperties(QVariantMap{
            {QStringLiteral("controller"), QVariant::fromValue(&controller)},
            {QStringLiteral("session"), QVariant::fromValue(&session)},
            {QStringLiteral("hosted"), hosted},
        });
        engine.load(QUrl(QStringLiteral("qrc:/preview/PreviewWindow.qml")));
        if (engine.rootObjects().isEmpty()) {
            return 1;
        }
        return app.exec();
    } catch (...) {
        return 1;
    }
}
