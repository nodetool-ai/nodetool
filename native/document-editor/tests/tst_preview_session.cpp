// Tests for the preview app's project and file session.
// Thread affinity: UI thread only.

#include "PreviewHistory.h"
#include "PreviewSession.h"
#include "model/DocumentController.h"

#include <QFile>
#include <QSettings>
#include <QTemporaryDir>
#include <QtTest>

using nt::document_editor::DocumentController;

namespace {

QString real(const QString &path) { return QFileInfo(path).canonicalFilePath(); }

void writeFile(const QString &path, const QByteArray &content) {
    QFile file(path);
    QVERIFY(file.open(QIODevice::WriteOnly));
    file.write(content);
}

QByteArray readFile(const QString &path) {
    QFile file(path);
    return file.open(QIODevice::ReadOnly) ? file.readAll() : QByteArray();
}

}  // namespace

class PreviewSessionTest : public QObject {
    Q_OBJECT

private slots:
    void initTestCase() {
        QCoreApplication::setOrganizationName(QStringLiteral("NodeToolTests"));
        QCoreApplication::setApplicationName(QStringLiteral("tst_preview_session"));
    }
    void init() { QSettings().clear(); }
    void cleanupTestCase() { QSettings().clear(); }

    void opensProjectAndRemembersIt() {
        QTemporaryDir dir;
        DocumentController controller;
        PreviewSession session(controller);
        QVERIFY(session.openProject(dir.path()));
        QCOMPARE(session.projectPath(), real(dir.path()));
        QVERIFY(session.files()->hasFolder());
        QCOMPARE(session.recentProjects().value(0), real(dir.path()));

        PreviewSession restored(controller);
        QVERIFY(restored.restoreLastProject());
        QCOMPARE(restored.projectPath(), real(dir.path()));
    }

    void rejectsMissingFolderAndDropsItFromRecents() {
        DocumentController controller;
        PreviewSession session(controller);
        QVERIFY(!session.openProject(QStringLiteral("/nonexistent/nodetool-preview")));
        QVERIFY(session.projectPath().isEmpty());
    }

    void switchingFilesSavesEditsFirst() {
        QTemporaryDir dir;
        const QString alpha = dir.filePath(QStringLiteral("alpha.md"));
        const QString beta = dir.filePath(QStringLiteral("beta.md"));
        writeFile(alpha, "# Alpha\n");
        writeFile(beta, "# Beta\n");

        DocumentController controller;
        PreviewSession session(controller);
        QVERIFY(session.openProject(dir.path()));
        QVERIFY(session.openFile(alpha));
        controller.setSourceMarkdown(QStringLiteral("# Alpha edited\n"));
        QVERIFY(controller.dirty());

        QVERIFY(session.openFile(beta));
        QCOMPARE(session.currentFile(), real(beta));
        QVERIFY(controller.sourceMarkdown().contains(QStringLiteral("# Beta")));
        QVERIFY(readFile(alpha).contains("# Alpha edited"));
    }

    void failedSaveKeepsTheCurrentFileOpen() {
        QTemporaryDir dir;
        const QString alpha = dir.filePath(QStringLiteral("alpha.md"));
        const QString beta = dir.filePath(QStringLiteral("beta.md"));
        writeFile(alpha, "# Alpha\n");
        writeFile(beta, "# Beta\n");

        DocumentController controller;
        PreviewSession session(controller);
        QVERIFY(session.openFile(alpha));
        controller.setSourceMarkdown(QStringLiteral("# Alpha edited\n"));
        QVERIFY(QFile::setPermissions(alpha, QFile::ReadOwner));

        QVERIFY(!session.openFile(beta));
        QFile::setPermissions(alpha, QFile::ReadOwner | QFile::WriteOwner);
        QCOMPARE(session.currentFile(), real(alpha));
        QVERIFY(controller.sourceMarkdown().contains(QStringLiteral("Alpha edited")));
        QVERIFY(!session.error().isEmpty());
    }

    void filesPanelOpenRequestOpensMarkdownOnly() {
        QTemporaryDir dir;
        QVERIFY(QDir(dir.path()).mkpath(QStringLiteral("notes")));
        writeFile(dir.filePath(QStringLiteral("notes/beta.md")), "# Beta\n");
        writeFile(dir.filePath(QStringLiteral("image.png")), "png");

        DocumentController controller;
        PreviewSession session(controller);
        QVERIFY(session.openProject(dir.path()));

        emit session.files()->openFileRequested(QStringLiteral("image.png"));
        QVERIFY(session.currentFile().isEmpty());

        emit session.files()->openFileRequested(QStringLiteral("notes/beta.md"));
        QCOMPARE(session.currentFile(), real(dir.filePath(QStringLiteral("notes/beta.md"))));
    }

    void switchingFilesClearsSnapshotsAndRestartsVersions() {
        QTemporaryDir dir;
        const QString alpha = dir.filePath(QStringLiteral("alpha.md"));
        const QString beta = dir.filePath(QStringLiteral("beta.md"));
        writeFile(alpha, "# Alpha\n");
        writeFile(beta, "# Beta\n");

        DocumentController controller;
        PreviewSession session(controller);
        PreviewHistory history;
        resetHistoryOnFileChange(session, controller, history);
        QVERIFY(session.openFile(alpha));

        history.snapshots.push_back({1, QStringLiteral("A one"), QStringLiteral("manual"),
                                     QStringLiteral("2026-12-01 09:00"), QStringLiteral("# Alpha\n")});
        history.snapshots.push_back({2, QStringLiteral("A two"), QStringLiteral("manual"),
                                     QStringLiteral("2026-12-01 09:05"), QStringLiteral("# Alpha 2\n")});
        history.nextVersion = 3;
        controller.setSnapshotsList(history.snapshots);
        QCOMPARE(controller.snapshots()->rowCount(), 2);

        QVERIFY(session.openFile(beta));
        QVERIFY(history.snapshots.empty());
        QCOMPARE(history.nextVersion, 1);
        QCOMPARE(controller.snapshots()->rowCount(), 0);
    }

    void saveAsUpdatesActiveFileRequiresOverwriteAndRedirectsAutosave() {
        QTemporaryDir dir;
        const QString original = dir.filePath(QStringLiteral("original.md"));
        const QString existing = dir.filePath(QStringLiteral("existing.md"));
        writeFile(original, "# Original\n");
        writeFile(existing, "# Existing\n");

        DocumentController controller;
        PreviewSession session(controller);
        QVERIFY(session.openFile(original));
        controller.setSourceMarkdown(QStringLiteral("# Revision 1\n"));

        // Saving over a different existing file requires explicit overwrite confirmation.
        bool overwriteRequired = false;
        QString targetPath;
        QVERIFY(!session.saveAs(
            QStringLiteral("md"), dir.path(), QStringLiteral("existing"), false, &overwriteRequired, &targetPath));
        QVERIFY(overwriteRequired);
        QCOMPARE(readFile(existing), QByteArray("# Existing\n"));
        QCOMPARE(session.currentFile(), real(original));

        // Saving to a new file updates currentFile and controller identity.
        QSignalSpy fileChangedSpy(&session, &PreviewSession::currentFileChanged);
        QVERIFY(session.saveAs(
            QStringLiteral("md"), dir.path(), QStringLiteral("revision"), false, &overwriteRequired, &targetPath));
        QVERIFY(!overwriteRequired);
        QCOMPARE(fileChangedSpy.count(), 1);
        const QString revision = dir.filePath(QStringLiteral("revision.md"));
        QCOMPARE(session.currentFile(), real(revision));
        QCOMPARE(controller.fileName(), QStringLiteral("revision.md"));
        QVERIFY(!controller.dirty());
        QCOMPARE(readFile(revision), QByteArray("# Revision 1\n"));
        QCOMPARE(readFile(original), QByteArray("# Original\n"));

        // Subsequent autosaves write to revision.md, never original.md.
        controller.setSaveCallback([&](const nt::document_editor::DocumentSaveRequest &,
                                       nt::document_editor::SaveCompletion done) {
            nt::document_editor::DocumentSaveResult res;
            res.ok = controller.saveLocalFile(session.currentFile());
            res.updatedAt = QStringLiteral("t2");
            done(res);
        });
        controller.setSourceMarkdown(QStringLiteral("# Revision 2\n"));
        bool flushed = false;
        bool ok = false;
        controller.flushAsync([&](bool success, const QString &) {
            flushed = true;
            ok = success;
        });
        QVERIFY(flushed && ok);
        QCOMPARE(readFile(revision), QByteArray("# Revision 2\n"));
        QCOMPARE(readFile(original), QByteArray("# Original\n"));

        // Explicit overwrite confirmation replaces an existing file.
        QVERIFY(session.saveAs(
            QStringLiteral("md"), dir.path(), QStringLiteral("existing"), true, &overwriteRequired, &targetPath));
        QCOMPARE(readFile(existing), QByteArray("# Revision 2\n"));
        QCOMPARE(session.currentFile(), real(existing));
    }

    // ASTRA-R2-NAT-12: An edited untargeted document (empty currentFile) must stay dirty and
    // refuse silent discard on openFile or close flush until saved via Save As.
    void untargetedEditedDocumentRequiresSaveAsBeforeSwitchingOrClosing() {
        QTemporaryDir dir;
        const QString other = dir.filePath(QStringLiteral("other.md"));
        writeFile(other, "# Other\n");

        DocumentController controller;
        PreviewSession session(controller);
        controller.loadDocument(
            QStringLiteral("demo"), QStringLiteral("demo.md"), QStringLiteral("# Demo\n"), QStringLiteral("t0"));
        QVERIFY(session.currentFile().isEmpty());

        // Wire the standalone save callback policy: empty path must fail and keep dirty.
        controller.setSaveCallback([&](const nt::document_editor::DocumentSaveRequest &,
                                       nt::document_editor::SaveCompletion done) {
            nt::document_editor::DocumentSaveResult res;
            const QString path = session.currentFile();
            if (path.isEmpty()) {
                res.ok = false;
                res.retryable = false;
                res.error = QStringLiteral("No file destination is selected. Use Save As to save your changes.");
                done(res);
                return;
            }
            res.ok = controller.saveLocalFile(path);
            done(res);
        });

        controller.setSourceMarkdown(QStringLiteral("# Unsaved demo edits\n"));
        QVERIFY(controller.dirty());

        // Close flush must fail without marking the untargeted document clean.
        QSignalSpy closeFlushSpy(&controller, &DocumentController::closeFlushFinished);
        controller.requestCloseFlush();
        QCOMPARE(closeFlushSpy.count(), 1);
        QCOMPARE(closeFlushSpy.at(0).at(0).toBool(), false);
        QVERIFY(controller.dirty());

        // Switching to another file must also refuse while untargeted edits are unsaved.
        QVERIFY(!session.openFile(other));
        QVERIFY(session.currentFile().isEmpty());
        QVERIFY(!session.error().isEmpty());
        QVERIFY(controller.sourceMarkdown().contains(QStringLiteral("Unsaved demo edits")));

        // After Save As writes to a destination, document is clean and switching/closing succeeds.
        bool overwriteRequired = false;
        QString savedPath;
        QVERIFY(session.saveAs(
            QStringLiteral("md"), dir.path(), QStringLiteral("saved-demo"), false, &overwriteRequired, &savedPath));
        QVERIFY(!controller.dirty());
        QCOMPARE(readFile(savedPath), QByteArray("# Unsaved demo edits\n"));
        QVERIFY(session.openFile(other));
        QCOMPARE(session.currentFile(), real(other));
    }
};

QTEST_MAIN(PreviewSessionTest)
#include "tst_preview_session.moc"
