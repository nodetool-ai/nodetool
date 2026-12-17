// Tests for CommandRegistry: contexts, ranking, rebinding, conflicts, persistence.
// Thread affinity: UI thread only.

#include "CommandRegistry.h"
#include "CommandScore.h"

#include <QCoreApplication>
#include <QSettings>
#include <QSignalSpy>
#include <QTest>

using nodetool::commands::CommandRegistry;
using nodetool::commands::CommandSpec;

namespace {

constexpr auto kGroup = "nodetool.commands-test.v1";

std::vector<CommandSpec> sampleCommands() {
  return {
      {.commandId = "file.save", .label = "Save file", .category = "File", .defaultShortcut = "Ctrl+S"},
      {.commandId = "tool.move", .label = "Move tool", .category = "Tools", .defaultShortcut = "W",
       .whenNot = {"playing"}},
      {.commandId = "tool.rotate", .label = "Rotate tool", .category = "Tools", .defaultShortcut = "E",
       .whenNot = {"playing"}},
      {.commandId = "view.front", .label = "Front view", .category = "View", .defaultShortcut = "Num+1",
       .when = {"3d"}, .whenNot = {"playing"}},
      {.commandId = "flat.only", .label = "Flat only", .category = "View", .defaultShortcut = "Q",
       .whenNot = {"3d"}},
      {.commandId = "deep.only", .label = "Deep only", .category = "View", .defaultShortcut = "",
       .when = {"3d"}},
  };
}

QStringList visibleIds(const CommandRegistry &registry) {
  QStringList ids;
  for (int i = 0; i < registry.rowCount(); ++i) {
    ids << registry.commandIdAt(i);
  }
  return ids;
}

} // namespace

class CommandRegistryTest : public QObject {
  Q_OBJECT

private slots:
  void initTestCase() {
    QCoreApplication::setOrganizationName(QStringLiteral("NodeToolTests"));
    QCoreApplication::setApplicationName(QStringLiteral("tst_command_registry"));
    QSettings settings;
    settings.remove(QLatin1String(kGroup));
  }

  void cleanupTestCase() {
    QSettings settings;
    settings.remove(QLatin1String(kGroup));
  }

  void contextsFilterRowsAndMatches() {
    CommandRegistry registry;
    registry.registerCommands(sampleCommands());
    QCOMPARE(visibleIds(registry), (QStringList{"file.save", "tool.move", "tool.rotate", "flat.only"}));

    QSignalSpy countSpy(&registry, &CommandRegistry::countChanged);
    registry.setActiveContexts({"3d"});
    QCOMPARE(visibleIds(registry),
             (QStringList{"file.save", "tool.move", "tool.rotate", "view.front", "deep.only"}));
    QCOMPARE(countSpy.count(), 1);

    registry.setActiveContexts({"3d", "playing"});
    QCOMPARE(visibleIds(registry), (QStringList{"file.save", "deep.only"}));

    QCOMPARE(registry.matchShortcutIn("W", {}), QStringLiteral("tool.move"));
    QCOMPARE(registry.matchShortcutIn("W", {"playing"}), QString());
    QCOMPARE(registry.matchShortcutIn("Num+1", {"3d"}), QStringLiteral("view.front"));
    QCOMPARE(registry.matchShortcutIn("Num+1", {}), QString());
    QCOMPARE(registry.matchShortcut("Ctrl+S"), QStringLiteral("file.save"));
    QCOMPARE(registry.matchShortcut("W"), QString());
  }

  void filterRanksByCommandScore() {
    CommandRegistry registry;
    registry.registerCommands(sampleCommands());
    registry.setActiveContexts({"3d"});
    registry.setFilterText(QStringLiteral("rot"));
    QCOMPARE(visibleIds(registry).value(0), QStringLiteral("tool.rotate"));
    QVERIFY(!visibleIds(registry).contains(QStringLiteral("file.save")));

    // Category and shortcut are keywords.
    registry.setFilterText(QStringLiteral("Tools"));
    QVERIFY(visibleIds(registry).contains(QStringLiteral("tool.move")));
    registry.setFilterText(QStringLiteral("Ctrl+S"));
    QCOMPARE(visibleIds(registry).value(0), QStringLiteral("file.save"));

    // The label match outranks a scattered one.
    QVERIFY(nodetool::commands::commandScore("Front view", "front") >
            nodetool::commands::commandScore("Flat only", "front"));
    registry.setFilterText(QStringLiteral("zzzz"));
    QCOMPARE(registry.count(), 0);
    registry.setFilterText(QString());
    QCOMPARE(registry.count(), 5);
  }

  void conflictsRespectExclusiveContexts() {
    CommandRegistry registry;
    registry.registerCommands(sampleCommands());
    QCOMPARE(registry.shortcutConflict("tool.rotate", "W"), QStringLiteral("tool.move"));
    QCOMPARE(registry.shortcutConflict("tool.rotate", "Ctrl+S"), QStringLiteral("file.save"));
    // flat.only excludes "3d"; deep.only and view.front require it.
    QCOMPARE(registry.shortcutConflict("deep.only", "Q"), QString());
    QCOMPARE(registry.shortcutConflict("tool.rotate", "Q"), QStringLiteral("flat.only"));
    QCOMPARE(registry.shortcutConflict("tool.rotate", ""), QString());
    QCOMPARE(registry.shortcutConflict("missing", "W"), QString());
  }

  void rebindResetAndPersist() {
    {
      CommandRegistry registry(QString::fromLatin1(kGroup));
      registry.registerCommands(sampleCommands());
      QSignalSpy changed(&registry, &CommandRegistry::shortcutsChanged);
      QVERIFY(registry.setShortcut("tool.move", "F5"));
      QVERIFY(!registry.setShortcut("missing", "F6"));
      QCOMPARE(changed.count(), 1);
      QCOMPARE(registry.shortcutForCommand("tool.move"), QStringLiteral("F5"));
      QCOMPARE(registry.matchShortcutIn("F5", {}), QStringLiteral("tool.move"));
      QCOMPARE(registry.matchShortcutIn("W", {}), QString());
      const int row = int(visibleIds(registry).indexOf("tool.move"));
      QVERIFY(registry.data(registry.index(row), CommandRegistry::IsCustomizedRole).toBool());
    }
    {
      // A new registry on the same group loads the override before registration.
      CommandRegistry registry(QString::fromLatin1(kGroup));
      registry.registerCommands(sampleCommands());
      QCOMPARE(registry.shortcutForCommand("tool.move"), QStringLiteral("F5"));
      registry.resetShortcut("tool.move");
      QCOMPARE(registry.shortcutForCommand("tool.move"), QStringLiteral("W"));
      QVERIFY(registry.setShortcut("tool.rotate", "F7"));
      registry.resetAllShortcuts();
      QCOMPARE(registry.shortcutForCommand("tool.rotate"), QStringLiteral("E"));
    }
    QSettings settings;
    settings.beginGroup(QLatin1String(kGroup));
    QVERIFY(settings.childKeys().isEmpty());
  }

  void emptyGroupDoesNotPersist() {
    {
      CommandRegistry registry;
      registry.registerCommands(sampleCommands());
      QVERIFY(registry.setShortcut("tool.move", "F9"));
    }
    CommandRegistry registry;
    registry.registerCommands(sampleCommands());
    QCOMPARE(registry.shortcutForCommand("tool.move"), QStringLiteral("W"));
  }

  void addCommandFromVariantMap() {
    CommandRegistry registry;
    QVERIFY(registry.addCommand({{"commandId", "a.b"}, {"label", "A B"}, {"defaultShortcut", "ctrl+k"},
                                 {"when", QStringList{"x"}}}));
    QVERIFY(!registry.addCommand({{"label", "no id"}}));
    QCOMPARE(registry.count(), 0);
    registry.setActiveContexts({"x"});
    QCOMPARE(registry.count(), 1);
    QCOMPARE(registry.shortcutForCommand("a.b"), QStringLiteral("Ctrl+K"));
    QCOMPARE(registry.labelForCommand("a.b"), QStringLiteral("A B"));
    QCOMPARE(registry.commandIdAt(5), QString());
  }
};

QTEST_GUILESS_MAIN(CommandRegistryTest)
#include "tst_command_registry.moc"
