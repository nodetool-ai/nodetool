// Standalone preview executable for NodeTool.DocumentEditor.
// Thread affinity: UI thread only.

#include "model/DocumentController.h"
#include "PreviewHistory.h"
#include "PreviewSession.h"

#include <QCommandLineParser>
#include <QDateTime>
#include <QDir>
#include <QFileInfo>
#include <QGuiApplication>
#include <QPointer>
#include <QQmlApplicationEngine>
#include <QQuickWindow>
#include <QUrl>
#include <QVariantMap>

#include <algorithm>
#include <vector>

namespace {

using nt::document_editor::DocumentController;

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

}  // namespace

int main(int argc, char **argv) {
    try {
        QGuiApplication app(argc, argv);
        app.setApplicationName(QStringLiteral("nodetool-document-editor-preview"));
        app.setOrganizationName(QStringLiteral("NodeTool"));

        QCommandLineParser parser;
        parser.setApplicationDescription(QStringLiteral("Standalone preview for NodeTool.DocumentEditor"));
        parser.addHelpOption();
        parser.addPositionalArgument(QStringLiteral("file"), QStringLiteral("Optional Markdown (.md) file to open"));
        parser.process(app);

        PreviewHistory previewState;

        DocumentController controller;
        PreviewSession session(controller);
        bool openedFile = false;
        const QStringList args = parser.positionalArguments();
        if (!args.isEmpty()) {
            const QFileInfo fileInfo(args.constFirst());
            session.openProject(fileInfo.absolutePath());
            openedFile = session.openFile(fileInfo.absoluteFilePath());
            if (!openedFile) {
                qWarning("Failed to open Markdown file: %s", qPrintable(args.constFirst()));
            }
        } else {
            session.restoreLastProject();
        }
        if (!openedFile) {
            populateDemoState(controller);
        }
        const QString activeLocalPath = session.currentFile();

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
        QObject::connect(
            &controller,
            &DocumentController::saveAsRequested,
            &controller,
            [&controller](const QString &format, const QString &directory, const QString &name) {
                if (format != QStringLiteral("md") && format != QStringLiteral("txt")) {
                    qInfo("Preview Save As (%s) requires server backend; target=%s/%s",
                          qPrintable(format),
                          qPrintable(directory),
                          qPrintable(name));
                    return;
                }
                const QString dir = directory.isEmpty() ? QDir::currentPath() : directory;
                const QString target = QDir(dir).filePath(name);
                if (controller.saveLocalFile(target)) {
                    qInfo("Saved local file: %s", qPrintable(target));
                }
            });
        // Saves go to whichever file the session has open. The in-memory demo has no file.
        controller.setSaveCallback(
            [ctrl = QPointer<DocumentController>(&controller), sess = QPointer<PreviewSession>(&session)](
                const nt::document_editor::DocumentSaveRequest & /*request*/,
                nt::document_editor::SaveCompletion done) {
                nt::document_editor::DocumentSaveResult res;
                const QString path = sess ? sess->currentFile() : QString();
                if (path.isEmpty()) {
                    res.ok = true;
                } else if (ctrl && ctrl->saveLocalFile(path)) {
                    res.ok = true;
                } else {
                    res.ok = false;
                    res.error = QStringLiteral("Failed to write %1").arg(path);
                }
                if (res.ok) {
                    res.updatedAt = QDateTime::currentDateTimeUtc().toString(Qt::ISODate);
                }
                done(res);
            });

        QQmlApplicationEngine engine;
        engine.setInitialProperties(QVariantMap{
            {QStringLiteral("controller"), QVariant::fromValue(&controller)},
            {QStringLiteral("session"), QVariant::fromValue(&session)},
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
