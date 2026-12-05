// Thread affinity: UI thread only.
#include "LogModel.h"

#include <QSignalSpy>
#include <QTest>

using nodetool::logpanel::LogModel;

class TstLogModel final : public QObject {
  Q_OBJECT

private:
  static QVariant at(const LogModel &model, int row, int role) {
    return model.data(model.index(row, 0), role);
  }

private slots:
  void groupsConsecutiveRepeats() {
    LogModel model;
    model.appendEntry("warning", "script", "Low ammo", "t1", "Cube", 10);
    model.appendEntry("warning", "script", "Low ammo", "t1", "Cube", 11);
    model.appendEntry("warning", "script", "Low ammo", "t2", "Cone", 12);
    QCOMPARE(model.rowCount(), 2);
    QCOMPARE(at(model, 0, LogModel::RepeatCountRole).toInt(), 2);
    QCOMPARE(at(model, 0, LogModel::FirstSequenceRole).toLongLong(), 10);
    QCOMPARE(at(model, 0, LogModel::LastSequenceRole).toLongLong(), 11);
    QCOMPARE(at(model, 1, LogModel::TargetIdRole).toString(), QStringLiteral("t2"));
    QCOMPARE(at(model, 1, LogModel::TargetLabelRole).toString(), QStringLiteral("Cone"));
    QCOMPARE(model.warningCount(), 3);
  }

  void filtersByLevelAndSearch() {
    LogModel model;
    model.appendEntry("err", "runtime", "Crash", "id-9", "Boss");
    model.appendEntry("warn", "runtime", "Slow frame");
    model.appendEntry("info", "runtime", "Spawned");
    QCOMPARE(model.errorCount(), 1);
    QCOMPARE(model.warningCount(), 1);
    QCOMPARE(model.logCount(), 1);
    model.setShowLogs(false);
    QCOMPARE(model.rowCount(), 2);
    model.setShowLogs(true);
    model.setSearchText("boss");
    QCOMPARE(model.rowCount(), 1);
    model.setSearchText("id-9");
    QCOMPARE(model.rowCount(), 1);
    model.setSearchText("");
    QCOMPARE(model.rowCount(), 3);
  }

  void pinsDiagnosticsAboveStoredEntries() {
    LogModel model;
    model.appendEntry("log", "runtime", "Started");
    model.setPinnedDiagnostics({{QStringLiteral("Missing mesh"), QStringLiteral("t1"),
                                 QStringLiteral("Cube"), QStringLiteral("error")}});
    QCOMPARE(model.rowCount(), 2);
    QVERIFY(at(model, 0, LogModel::IsValidationRole).toBool());
    QCOMPARE(at(model, 0, LogModel::SourceRole).toString(), QStringLiteral("pinned"));
    model.setPinnedSource(QStringLiteral("Validation"));
    QCOMPARE(at(model, 0, LogModel::SourceRole).toString(), QStringLiteral("validation"));
    const int pinnedId = at(model, 0, LogModel::EntryIdRole).toInt();
    model.setPinnedDiagnostics({{QStringLiteral("Missing mesh"), QStringLiteral("t1"),
                                 QStringLiteral("Cube"), QStringLiteral("error")}});
    QCOMPARE(at(model, 0, LogModel::EntryIdRole).toInt(), pinnedId);
    model.clearStored();
    QCOMPARE(model.rowCount(), 1);
    QCOMPARE(model.errorCount(), 1);
    model.clearAll();
    QCOMPARE(model.totalCount(), 0);
  }

  void normalizesSources() {
    LogModel model;
    model.appendEntry("log", " Custom ", "a");
    QCOMPARE(at(model, 0, LogModel::SourceRole).toString(), QStringLiteral("custom"));
    model.setKnownSources({QStringLiteral("Runtime")});
    model.setFallbackSource(QStringLiteral("editor"));
    model.appendEntry("log", "custom", "b");
    model.appendEntry("log", "RUNTIME", "c");
    QCOMPARE(at(model, 1, LogModel::SourceRole).toString(), QStringLiteral("editor"));
    QCOMPARE(at(model, 2, LogModel::SourceRole).toString(), QStringLiteral("runtime"));
  }

  void evictsOldestStoredGroup() {
    LogModel model;
    for (std::size_t i = 0; i < LogModel::kMaxStoredGroups + 3; ++i) {
      model.appendEntry("log", "runtime", QString::number(i));
    }
    QCOMPARE(static_cast<std::size_t>(model.rowCount()), LogModel::kMaxStoredGroups);
    QCOMPARE(at(model, 0, LogModel::MessageRole).toString(), QStringLiteral("3"));
  }

  void repeatWithNameUpgradesLabel() {
    LogModel model;
    model.appendEntry("log", "runtime", "Hit", "t1", "e1", 1);
    QSignalSpy changed(&model, &QAbstractItemModel::dataChanged);
    model.appendEntry("log", "runtime", "Hit", "t1", "Hero", 2, "Hero");
    QCOMPARE(model.rowCount(), 1);
    QCOMPARE(at(model, 0, LogModel::TargetLabelRole).toString(), QStringLiteral("Hero"));
    QCOMPARE(at(model, 0, LogModel::TargetNameRole).toString(), QStringLiteral("Hero"));
    QCOMPARE(changed.count(), 1);
    const auto roles = changed.at(0).at(2).value<QList<int>>();
    QVERIFY(roles.contains(LogModel::TargetLabelRole));
    QVERIFY(roles.contains(LogModel::TargetNameRole));
    // A later repeat with another name keeps the first name.
    model.appendEntry("log", "runtime", "Hit", "t1", "Other", 3, "Other");
    QCOMPARE(at(model, 0, LogModel::TargetLabelRole).toString(), QStringLiteral("Hero"));
  }

  void searchMatchesTargetName() {
    LogModel model;
    model.appendEntry("log", "assistant", "Note", {}, {}, -1, "Narrator");
    model.setSearchText("narr");
    QCOMPARE(model.rowCount(), 1);
    QCOMPARE(at(model, 0, LogModel::TargetNameRole).toString(), QStringLiteral("Narrator"));
  }

  void updatesRepeatInPlace() {
    LogModel model;
    model.appendEntry("log", "runtime", "Tick", {}, {}, 1);
    QSignalSpy inserted(&model, &QAbstractItemModel::rowsInserted);
    QSignalSpy changed(&model, &QAbstractItemModel::dataChanged);
    model.appendEntry("log", "runtime", "Tick", {}, {}, 2);
    QCOMPARE(inserted.count(), 0);
    QCOMPARE(changed.count(), 1);
  }
};

QTEST_GUILESS_MAIN(TstLogModel)
#include "tst_log_model.moc"
