#include "StoryboardMarkdownBridge.h"

#include <QJsonArray>
#include <QJsonObject>
#include <QSignalSpy>
#include <QtTest>

namespace {

// Minimal StoryWorkspace stand-in for testing applyToWorkspace without a document service.
// Thread affinity: UI thread only.
class FakeStoryWorkspace : public QObject {
    Q_OBJECT
    Q_PROPERTY(QVariantMap resource READ resource NOTIFY resourceChanged)
    Q_PROPERTY(bool serviceMode READ serviceMode CONSTANT)
public:
    explicit FakeStoryWorkspace(QVariantMap initialResource, bool service = false, QObject* parent = nullptr)
        : QObject(parent), m_resource(std::move(initialResource)), m_serviceMode(service) {}

    QVariantMap resource() const { return m_resource; }
    bool serviceMode() const { return m_serviceMode; }
    int replaceCount = 0;
    int saveCount = 0;
    bool rejectReplace = false;
    bool rejectSave = false;
    QJsonObject lastReplaced;

    Q_INVOKABLE bool replaceResource(const QJsonObject& edited) {
        ++replaceCount;
        if (rejectReplace) {
            return false;
        }
        lastReplaced = edited;
        m_resource = edited.toVariantMap();
        emit resourceChanged();
        return true;
    }

    Q_INVOKABLE bool save() {
        ++saveCount;
        return !rejectSave;
    }

signals:
    void resourceChanged();

private:
    QVariantMap m_resource;
    bool m_serviceMode = false;
};

QVariantMap makeSampleDocument() {
    QVariantMap shot1;
    shot1.insert(QStringLiteral("id"), QStringLiteral("s1"));
    shot1.insert(QStringLiteral("index"), 0);
    shot1.insert(QStringLiteral("scene_id"), QStringLiteral("sc1"));
    shot1.insert(QStringLiteral("slug"), QStringLiteral("Opening wide"));
    shot1.insert(QStringLiteral("action"), QStringLiteral("Nova steps onto the rain-slick terrace."));
    shot1.insert(QStringLiteral("duration_seconds"), 3.5);
    shot1.insert(QStringLiteral("status"), QStringLiteral("planned"));

    QVariantMap scene1;
    scene1.insert(QStringLiteral("id"), QStringLiteral("sc1"));
    scene1.insert(QStringLiteral("slugline"), QStringLiteral("EXT. ROOFTOP - NIGHT"));

    QVariantMap screenplay;
    screenplay.insert(QStringLiteral("id"), QStringLiteral("sp1"));
    screenplay.insert(QStringLiteral("title"), QStringLiteral("Night Signal"));
    screenplay.insert(QStringLiteral("scenes"), QVariantList{scene1});
    screenplay.insert(QStringLiteral("shots"), QVariantList{shot1});

    QVariantMap doc;
    doc.insert(QStringLiteral("aspectRatio"), QStringLiteral("16:9"));
    doc.insert(QStringLiteral("style"), QStringLiteral("Neo-noir 35mm"));
    doc.insert(QStringLiteral("shots"), QVariantList{shot1});
    doc.insert(QStringLiteral("screenplay"), screenplay);
    return doc;
}

}  // namespace

class TestStoryboardMarkdownBridge : public QObject {
    Q_OBJECT
private slots:
    void serializesAndLoadsCleanly() {
        StoryboardMarkdownBridge bridge;
        const QVariantMap doc = makeSampleDocument();

        const QString serialized = bridge.serialize(doc);
        QVERIFY(serialized.contains(QStringLiteral("# Night Signal {#sp1}")));
        QVERIFY(serialized.contains(QStringLiteral("## EXT. ROOFTOP - NIGHT {#sc1}")));
        QVERIFY(serialized.contains(QStringLiteral("### Opening wide {#s1}")));
        QVERIFY(serialized.contains(QStringLiteral("- **Duration:** 3.5s")));

        bridge.loadDocument(doc);
        QCOMPARE(bridge.markdown(), serialized);
        QVERIFY(!bridge.dirty());
        QVERIFY(!bridge.hasWarnings());
        QCOMPARE(bridge.warningCount(), 0);
        QCOMPARE(bridge.shotCount(), 1);
        QCOMPARE(bridge.sceneCount(), 1);
        QCOMPARE(bridge.shotOrder(), QStringList{QStringLiteral("s1")});
        QCOMPARE(bridge.outlineModel()->rowCount(), 3);  // title, scene, shot
    }

    void tracksDirtyAndDiagnosticsOnParse() {
        StoryboardMarkdownBridge bridge;
        const QVariantMap doc = makeSampleDocument();
        bridge.loadDocument(doc);

        const QString broken = QStringLiteral(
            "# Night Signal {#sp1}\n\n"
            "## EXT. ROOFTOP - NIGHT {#sc1}\n"
            "Stray prose inside scene.\n\n"
            "### Empty shot {#s1}\n"
            "- **Duration:** not-a-number\n");
        const bool clean = bridge.parse(broken, doc);
        QVERIFY(!clean);
        QVERIFY(bridge.dirty());
        QVERIFY(bridge.hasWarnings());
        QVERIFY(bridge.warningCount() >= 2);
        QVERIFY(!bridge.firstDiagnostic().isEmpty());
        QCOMPARE(bridge.diagnosticsModel()->rowCount(), bridge.warningCount());

        const QVariantMap firstDiag = bridge.diagnosticAt(0).toMap();
        QCOMPARE(firstDiag.value(QStringLiteral("code")).toString(), QStringLiteral("text_in_scene"));
        QCOMPARE(firstDiag.value(QStringLiteral("displayLine")).toInt(), firstDiag.value(QStringLiteral("line")).toInt() + 1);

        bridge.reset();
        QVERIFY(!bridge.dirty());
        QCOMPARE(bridge.warningCount(), 0);
        QCOMPARE(bridge.shotCount(), 1);
    }

    void computesLineOffsetsAccurately() {
        StoryboardMarkdownBridge bridge;
        bridge.setMarkdown(QStringLiteral("line0\nline1\nline2"));
        QCOMPARE(bridge.lineOffsetForLine(0), 0);
        QCOMPARE(bridge.lineOffsetForLine(1), 6);
        QCOMPARE(bridge.lineOffsetForLine(2), 12);
        QCOMPARE(bridge.lineOffsetForLine(99), bridge.markdown().size());
    }

    void appliesToWorkspaceAndEmitsSignal() {
        StoryboardMarkdownBridge bridge;
        const QVariantMap doc = makeSampleDocument();
        bridge.loadDocument(doc);

        QVariantMap initialResource;
        initialResource.insert(QStringLiteral("id"), QStringLiteral("board-123"));
        initialResource.insert(QStringLiteral("name"), QStringLiteral("Night Signal"));
        initialResource.insert(QStringLiteral("document"), doc);
        FakeStoryWorkspace workspace(initialResource, false);

        QSignalSpy appliedSpy(&bridge, &StoryboardMarkdownBridge::documentApplied);

        const QString edited = bridge.markdown() + QStringLiteral("\n### Close-up {#s2}\nHands grip the railing.\n\n- **Duration:** 2s\n");
        QVERIFY(bridge.parse(edited, doc));
        QVERIFY(bridge.dirty());
        QCOMPARE(bridge.shotCount(), 2);

        QVERIFY(bridge.applyToWorkspace(&workspace));
        QVERIFY(!bridge.dirty());
        QCOMPARE(workspace.replaceCount, 1);
        QCOMPARE(workspace.saveCount, 1);
        QCOMPARE(appliedSpy.count(), 1);

        const QJsonArray savedShots = workspace.lastReplaced.value(QStringLiteral("document")).toObject().value(QStringLiteral("shots")).toArray();
        QCOMPARE(savedShots.size(), 2);
        QCOMPARE(savedShots.at(1).toObject().value(QStringLiteral("id")).toString(), QStringLiteral("s2"));
        QCOMPARE(savedShots.at(1).toObject().value(QStringLiteral("duration_seconds")).toDouble(), 2.0);
    }

    void skipsSaveInServiceModeAndHandlesRejection() {
        StoryboardMarkdownBridge bridge;
        const QVariantMap doc = makeSampleDocument();
        bridge.loadDocument(doc);

        QVariantMap initialResource;
        initialResource.insert(QStringLiteral("id"), QStringLiteral("board-456"));
        initialResource.insert(QStringLiteral("document"), doc);

        FakeStoryWorkspace serviceWorkspace(initialResource, true);
        bridge.parse(bridge.markdown() + QStringLiteral("\n### Second {#s2}\nDoor opens.\n"), doc);
        QVERIFY(bridge.applyToWorkspace(&serviceWorkspace));
        QCOMPARE(serviceWorkspace.replaceCount, 1);
        QCOMPARE(serviceWorkspace.saveCount, 0);

        FakeStoryWorkspace rejectingWorkspace(initialResource, false);
        rejectingWorkspace.rejectReplace = true;
        bridge.parse(bridge.markdown() + QStringLiteral("\n### Third {#s3}\nCut to black.\n"), doc);
        QVERIFY(!bridge.applyToWorkspace(&rejectingWorkspace));
        QVERIFY(bridge.dirty());

        // Rejected save must not mark the bridge clean or emit documentApplied.
        FakeStoryWorkspace failingSaveWorkspace(initialResource, false);
        failingSaveWorkspace.rejectSave = true;
        QSignalSpy failedSpy(&bridge, &StoryboardMarkdownBridge::documentApplied);
        QVERIFY(!bridge.applyToWorkspace(&failingSaveWorkspace));
        QCOMPARE(failingSaveWorkspace.saveCount, 1);
        QVERIFY(bridge.dirty());
        QCOMPARE(failedSpy.count(), 0);
    }
};

QTEST_GUILESS_MAIN(TestStoryboardMarkdownBridge)
#include "tst_storyboard_markdown_bridge.moc"
