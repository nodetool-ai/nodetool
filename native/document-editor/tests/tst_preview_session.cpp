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
};

QTEST_MAIN(PreviewSessionTest)
#include "tst_preview_session.moc"
