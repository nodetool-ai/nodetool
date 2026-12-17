// The shared project folder components over plain properties and signals.
#include <QQuickItem>
#include <QQuickView>
#include <QSignalSpy>
#include <QtQml/qqmlextensionplugin.h>
#include <QtTest>

Q_IMPORT_QML_PLUGIN(NodeTool_ProjectFolderPlugin)

class ProjectFolderTest final : public QObject {
  Q_OBJECT
  static void polish(QQuickItem *item) {
    item->ensurePolished();
    for (auto *child : item->childItems()) { polish(child); }
  }
  static QQuickItem *named(QQuickItem *root, const QString &name) {
    if (root->objectName() == name) { return root; }
    for (auto *child : root->childItems()) {
      if (auto *match = named(child, name)) { return match; }
    }
    return nullptr;
  }
  static bool shown(QQuickItem *root, const QString &name) {
    auto *item = named(root, name);
    return item && item->isVisible();
  }
  static void click(QQuickView &view, QQuickItem *item) {
    QCoreApplication::processEvents();
    polish(view.contentItem());
    QVERIFY(item && item->isVisible());
    const auto point = item->mapToScene(QPointF(item->width() / 2, item->height() / 2)).toPoint();
    QTest::mouseClick(&view, Qt::LeftButton, Qt::NoModifier, point);
  }
  static void open(QQuickView &view, const QString &file, const QVariantMap &properties) {
    view.setInitialProperties(properties);
    view.setResizeMode(QQuickView::SizeRootObjectToView);
    view.setSource(QUrl("qrc:/qt/qml/NodeTool/ProjectFolder/" + file));
    QCOMPARE(view.status(), QQuickView::Ready);
    view.resize(600, 300);
    view.show();
    QVERIFY(QTest::qWaitForWindowExposed(&view));
  }

private slots:
  void noticeFollowsTheFolderState() {
    QQuickView view;
    open(view, "ProjectFolderNotice.qml", {{"folderState", ""}, {"revealLabel", "Reveal"}});
    auto *root = view.rootObject();
    QVERIFY(!root->property("shown").toBool());

    root->setProperty("folderState", "ok");
    root->setProperty("folderPath", "/srv/film");
    root->setProperty("revealable", true);
    QTRY_VERIFY(shown(root, "project-folder-path"));
    QCOMPARE(named(root, "project-folder-path")->property("text").toString(), QString("/srv/film"));
    QSignalSpy reveal(root, SIGNAL(revealRequested()));
    click(view, named(root, "project-folder-reveal"));
    QCOMPARE(reveal.size(), 1);
    root->setProperty("showRevealButton", false);
    QVERIFY(!shown(root, "project-folder-reveal"));

    // The project name is no markup.
    root->setProperty("folderState", "missing");
    root->setProperty("projectName", "Poster <Spring>");
    QTRY_VERIFY(shown(root, "project-folder-missing"));
    QVERIFY(!shown(root, "project-folder-path"));
    QCOMPARE(named(root, "project-folder-missing")->property("message").toString(),
             QString("<b>Folder not found</b><br>The folder of Poster &lt;Spring&gt; was moved, renamed, or is on a drive that is not connected. Runs cannot start until you locate it."));
    QCOMPARE(named(root, "project-folder-missing")->property("actionText").toString(), QString("Locate"));
    root->setProperty("busy", true);
    QCOMPARE(named(root, "project-folder-missing")->property("actionText").toString(), QString());
    root->setProperty("locateError", "Could not locate the folder");
    QTRY_VERIFY(shown(root, "project-folder-locate-error"));

    root->setProperty("locateError", "");
    root->setProperty("folderState", "none");
    QTRY_VERIFY(shown(root, "project-folder-none"));
    root->setProperty("showNoFolder", false);
    QVERIFY(!root->property("shown").toBool());
  }

  void bannerOffersRestore() {
    QQuickView view;
    open(view, "DocumentFileBanner.qml", {{"fileState", "invalid"}, {"filePath", "a.json"}, {"fileError", "Bad <token>"}});
    auto *root = view.rootObject();
    QTRY_VERIFY(shown(root, "document-file-invalid"));
    QCOMPARE(named(root, "document-file-invalid")->property("message").toString(),
             QString("<b>This file has an error</b><br>a.json was not loaded: Bad &lt;token&gt;. The last valid version stays open and still runs."));

    root->setProperty("fileState", "missing");
    root->setProperty("filePath", "");
    QTRY_VERIFY(shown(root, "document-file-missing"));
    QVERIFY(named(root, "document-file-missing")->property("message").toString().contains("The file is no longer"));
    QSignalSpy restore(root, SIGNAL(restoreRequested()));
    click(view, named(named(root, "document-file-missing"), "bannerActionButton"));
    QCOMPARE(restore.size(), 1);
    root->setProperty("restoreError", "The file was not restored");
    QTRY_VERIFY(shown(root, "document-file-restore-error"));

    root->setProperty("restoreError", "");
    root->setProperty("fileState", "ok");
    QTRY_VERIFY(!root->isVisible());
  }
};

QTEST_MAIN(ProjectFolderTest)
#include "tst_project_folder.moc"
