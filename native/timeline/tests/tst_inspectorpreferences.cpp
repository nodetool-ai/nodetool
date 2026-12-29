#include "edit/clipeffects/InspectorPreferences.h"

#include <QSettings>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QtTest>

class TestInspectorPreferences final : public QObject {
    Q_OBJECT
private slots:
    void persistsTypedPreferencesAndRecoversCorruptedLegacyBooleans() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const QString iniPath = dir.filePath(QStringLiteral("prefs.ini"));

        // Seed corrupted legacy QSettings where scopes/display were stored as booleans (F1).
        {
            QSettings seed(iniPath, QSettings::IniFormat);
            QVariantMap corrupted;
            corrupted.insert(QStringLiteral("reference.display"), false);
            corrupted.insert(QStringLiteral("reference.scopes"), true);
            corrupted.insert(QStringLiteral("scopes.shown"), false);
            corrupted.insert(QStringLiteral("color.exposure"), true);
            seed.setValue(QStringLiteral("inspector/folds"), corrupted);
            seed.sync();
        }

        // Loading falls back to defaults for corrupted entries while keeping valid folds intact.
        {
            InspectorPreferences prefs(std::make_unique<QSettings>(iniPath, QSettings::IniFormat));
            QCOMPARE(prefs.referenceDisplay(), QStringLiteral("picture"));
            QCOMPARE(prefs.referenceScopes(), (QStringList{QStringLiteral("waveform"), QStringLiteral("vectorscope")}));
            QCOMPARE(prefs.visibleScopes(),
                     (QStringList{QStringLiteral("waveform"), QStringLiteral("parade"),
                                  QStringLiteral("vectorscope"), QStringLiteral("histogram")}));
            QCOMPARE(prefs.folded(QStringLiteral("color.exposure")), true);
            QCOMPARE(prefs.folded(QStringLiteral("missing.section"), false), false);

            QSignalSpy spy(&prefs, &InspectorPreferences::changed);
            prefs.setReferenceDisplay(QStringLiteral("scopes"));
            prefs.setReferenceScopes({QStringLiteral("histogram"), QStringLiteral("parade")});
            prefs.setVisibleScopes({QStringLiteral("waveform")});
            prefs.setActiveInspectorSection(QStringLiteral("color"));
            prefs.setFolded(QStringLiteral("transform"), true);
            QCOMPARE(spy.count(), 5);

            // Empty/invalid scope lists are ignored rather than wiping visible scopes.
            prefs.setVisibleScopes({});
            QCOMPARE(prefs.visibleScopes(), QStringList{QStringLiteral("waveform")});
        }

        // Reopen and verify all typed preferences round-tripped cleanly.
        {
            InspectorPreferences reloaded(std::make_unique<QSettings>(iniPath, QSettings::IniFormat));
            QCOMPARE(reloaded.referenceDisplay(), QStringLiteral("scopes"));
            QCOMPARE(reloaded.referenceScopes(), (QStringList{QStringLiteral("parade"), QStringLiteral("histogram")}));
            QCOMPARE(reloaded.visibleScopes(), QStringList{QStringLiteral("waveform")});
            QCOMPARE(reloaded.activeInspectorSection(), QStringLiteral("color"));
            QCOMPARE(reloaded.folded(QStringLiteral("transform")), true);
            QCOMPARE(reloaded.folded(QStringLiteral("color.exposure")), true);
        }
    }

    void stringFalseIsNotABooleanFold() {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        auto settings = std::make_unique<QSettings>(dir.filePath("legacy.ini"), QSettings::IniFormat);
        settings->setValue("inspector/folds", QVariantMap{{"colorPanel.basic", QStringLiteral("false")}});
        InspectorPreferences prefs(std::move(settings));
        QVERIFY(!prefs.folded("colorPanel.basic", false));
        QVERIFY(prefs.folded("colorPanel.basic", true));
        QSignalSpy spy(&prefs, &InspectorPreferences::foldsChanged);
        prefs.setFolded("colorPanel.basic", false);
        prefs.setFolded("colorPanel.basic", false);
        prefs.setFolded("scopes.shown", true);
        QCOMPARE(spy.count(), 1);
        QCOMPARE(prefs.foldRevision(), 1U);
        QVERIFY(!prefs.folded("colorPanel.basic", true));
    }
};

QTEST_GUILESS_MAIN(TestInspectorPreferences)
#include "tst_inspectorpreferences.moc"
