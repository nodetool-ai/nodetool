// ProjectFolder over nodetool_rows_fake and an injected call.
#include "ProjectFolder.h"

#include <nodetool/account/project_lock.h>
#include <nodetool/core/lane.h>
#include <nodetool/rows/fake.h>

#include <QDir>
#include <QFileInfo>
#include <QJsonArray>
#include <QTemporaryDir>
#include <QtTest>

using nodetool::project_folder::ProjectFolder;
namespace rows = nodetool::rows;

class ProjectFolderRowsTest final : public QObject {
  Q_OBJECT
  std::shared_ptr<rows::fake::RowServer> server_;
  std::shared_ptr<rows::Rows> rows_;
  QList<QPair<QByteArray, QString>> calls_;
  QHash<QString, nodetool::Result<QJsonValue>> replies_;

  ProjectFolder::Call call() {
    return [this](const QByteArray &method, const QString &procedure, const QJsonObject &) {
      calls_.append({method, procedure});
      nodetool::Completion<QJsonValue> completion;
      auto op = completion.operation();
      completion.complete(replies_.value(procedure, nodetool::Error{nodetool::Errc::NotFound, "no reply", {}}));
      return op;
    };
  }

private slots:
  void init() {
    calls_.clear();
    replies_.clear();
    server_ = std::make_shared<rows::fake::RowServer>();
    rows::RowGrants grants;
    grants.ownerId = "u1";
    grants.readRows = {rows::Kind::Project};
    rows_ = rows::fake::make({std::make_shared<nodetool::Lane>(1), "fake", server_}, grants);
    server_->put(rows::Kind::Project, "personal:u1",
                 R"({"id":"personal:u1","name":"Personal","kind":"personal","isPersonal":true,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z","folder":{"path":"/srv/personal","workspace_id":"w1","is_accessible":false}})");
    server_->put(rows::Kind::Project, "p2",
                 R"({"id":"p2","name":"Spot","kind":"spot","isPersonal":false,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"})");
  }
  void cleanup() {
    (void)rows_->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
    rows_.reset();
  }

  void personalProjectAndFileStateLoad() {
    replies_.insert("projects.documents", QJsonValue(QJsonArray{QJsonObject{{"type", "workflow"}, {"ref", "wf1"}, {"file", QJsonObject{{"state", "missing"}, {"path", "wf1.json"}}}}}));
    ProjectFolder folder;
    folder.setDocument("wf1");
    folder.setRows(rows_, call(), "u1");
    QTRY_COMPARE(folder.projectName(), QString("Personal"));
    QCOMPARE(folder.folderState(), QString("missing"));
    QCOMPARE(folder.folderPath(), QString("/srv/personal"));
    QTRY_COMPARE(folder.fileState(), QString("missing"));
    QCOMPARE(calls_.first(), (QPair<QByteArray, QString>{"GET", "projects.documents"}));
  }

  // After A, B, A only the newest reply for A applies.
  void staleDocumentsReplyIsDropped() {
    QList<nodetool::Completion<QJsonValue>> held;
    ProjectFolder folder;
    folder.setDocument("wfA");
    folder.setRows(rows_, [&held](const QByteArray &, const QString &, const QJsonObject &) {
      nodetool::Completion<QJsonValue> completion;
      auto op = completion.operation();
      held.append(completion);
      return op;
    }, "u1");
    QTRY_COMPARE(held.size(), 1);
    folder.setDocument("wfB");
    folder.setDocument("wfA");
    QCOMPARE(held.size(), 3);
    const auto reply = [](const char *state) {
      return QJsonValue(QJsonArray{QJsonObject{{"type", "workflow"}, {"ref", "wfA"}, {"file", QJsonObject{{"state", state}}}}});
    };
    held[2].complete(reply("in_sync"));
    QTRY_COMPARE(folder.fileState(), QString("in_sync"));
    held[0].complete(reply("missing"));
    QTest::qWait(20);
    QCOMPARE(folder.fileState(), QString("in_sync"));
  }

  void namedProjectWithoutFolder() {
    ProjectFolder folder;
    folder.setProject("p2");
    folder.setRows(rows_, call(), "u1");
    QTRY_COMPARE(folder.projectName(), QString("Spot"));
    QCOMPARE(folder.folderState(), QString("none"));
  }

  void restoreUsesTheInjectedWrite() {
    replies_.insert("projects.documents", QJsonValue(QJsonArray{QJsonObject{{"type", "workflow"}, {"ref", "wf1"}, {"file", QJsonObject{{"state", "missing"}}}}}));
    replies_.insert("projects.restoreDocumentFile", QJsonValue(QJsonObject{{"file", QJsonObject{{"state", "ok"}, {"path", "wf1.json"}}}}));
    ProjectFolder folder;
    folder.setDocument("wf1");
    folder.setRows(rows_, call(), "u1");
    QTRY_COMPARE(folder.fileState(), QString("missing"));
    folder.restoreFile();
    QTRY_COMPARE(folder.fileState(), QString("ok"));
    QVERIFY(!folder.busy());
    QCOMPARE(calls_.last(), (QPair<QByteArray, QString>{"POST", "projects.restoreDocumentFile"}));
  }

  void locateErrorIsShown() {
    replies_.insert("projects.relocate", nodetool::Error{nodetool::Errc::Invalid, "not a local server", {}});
    ProjectFolder folder;
    folder.setRows(rows_, call(), "u1");
    QTRY_COMPARE(folder.projectName(), QString("Personal"));
    folder.locate(QUrl::fromLocalFile("/tmp/elsewhere"));
    QTRY_VERIFY(!folder.locateError().isEmpty());
    QVERIFY(folder.locateError().contains("not a local server"));
  }

  void projectChangeDropsAStaleList() {
    server_->hold(true);
    ProjectFolder folder;
    folder.setRows(rows_, call(), "u1");
    QTRY_VERIFY(server_->reading());
    folder.setProject("p2");
    server_->hold(false);
    QTRY_COMPARE(folder.projectName(), QString("Spot"));
  }

  // ASTRA-NAT-RT-8: Successful project relocation must update ProjectLockState to the new folder.
  void relocateUpdatesProjectLockTarget() {
    QTemporaryDir oldDir;
    QTemporaryDir newDir;
    QVERIFY(oldDir.isValid() && newDir.isValid());
    server_->put(rows::Kind::Project, "p-move",
                 QStringLiteral(R"({"id":"p-move","name":"MoveMe","kind":"standard","isPersonal":false,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z","folder":{"path":"%1","workspace_id":"w-move","is_accessible":true}})")
                     .arg(oldDir.path())
                     .toStdString());
    replies_.insert("projects.relocate",
                    QJsonValue(QJsonObject{
                        {"id", "p-move"},
                        {"name", "MoveMe"},
                        {"folder",
                         QJsonObject{{"path", newDir.path()}, {"workspace_id", "w-move"}, {"is_accessible", true}}},
                    }));
    nodetool::account::ProjectLocks locks("test-app");
    ProjectFolder folder;
    folder.setLocks(&locks);
    folder.setProject("p-move");
    folder.setRows(rows_, call(), "u1");
    QTRY_COMPARE(folder.folderPath(), oldDir.path());
    QCOMPARE(folder.lock()->state(), QString("writing"));
    QVERIFY(QFileInfo::exists(QDir(oldDir.path()).filePath(".nodetool/open.lock")));

    folder.locate(QUrl::fromLocalFile(newDir.path()));
    QTRY_COMPARE(folder.folderPath(), newDir.path());
    QCOMPARE(folder.lock()->state(), QString("writing"));
    QVERIFY(QFileInfo::exists(QDir(newDir.path()).filePath(".nodetool/open.lock")));
    QVERIFY(!QFileInfo::exists(QDir(oldDir.path()).filePath(".nodetool/open.lock")));
  }

  // ASTRA-NAT-RT-9: Direct lookup resolves projects beyond 100 entries without list truncation.
  void refreshResolvesProjectBeyondFirstPage() {
    for (int i = 0; i < 120; ++i) {
      const QString pid = QStringLiteral("proj-%1").arg(i, 3, 10, QLatin1Char('0'));
      server_->put(rows::Kind::Project, pid.toStdString(),
                   QStringLiteral(R"({"id":"%1","name":"Project %2","kind":"standard","isPersonal":false,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"})")
                       .arg(pid)
                       .arg(i)
                       .toStdString());
    }
    ProjectFolder folder;
    folder.setProject("proj-115");
    folder.setRows(rows_, call(), "u1");
    QTRY_COMPARE(folder.projectName(), QString("Project 115"));
    QCOMPARE(folder.folderState(), QString("none"));
  }
};

QTEST_GUILESS_MAIN(ProjectFolderRowsTest)
#include "tst_project_folder_rows.moc"
