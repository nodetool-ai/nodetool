#include "StoryDrafts.h"
#include "StoryWorkspace.h"
#include "StoryboardTextDraft.h"
#include <QJsonArray>
#include <QJsonDocument>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QtQml/qqmlextensionplugin.h>
#include <QtTest>
#include <limits>

Q_IMPORT_QML_PLUGIN(NodeTool_StoryboardPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_MediaPlugin)
Q_IMPORT_QML_PLUGIN(NodeTool_ModelPickerPlugin)

using namespace nt::storyworkspace;
namespace {
const QString shotId = "123456789abc123456789abc12345678";
const QString entityId = "abcdef123456abcdef123456abcdef12";
QJsonObject board() {
    return {{"id", "board"}, {"updatedAt", "revision"}, {"document", QJsonObject{
        {"entityIds", QJsonArray{entityId}},
        {"screenplay", QJsonObject{{"shots", QJsonArray{QJsonObject{{"id", shotId}, {"action", "Original direction"}}}}}},
        {"shots", QJsonArray{QJsonObject{{"id", shotId}, {"action", "A person walks"}, {"entity_ids", QJsonArray{entityId}},
            {"camera", QJsonObject{{"angle", "low"}, {"future", true}}},
            {"clip_versions", QJsonArray{QJsonObject{{"asset_id", "take"}}}}, {"future", "retained"}}}}}}};
}
QJsonObject shot(const QJsonObject& resource) { return resource.value("document").toObject().value("shots").toArray().first().toObject(); }

class FakeStoryController : public QObject {
    Q_OBJECT
    Q_PROPERTY(QVariantMap result READ result NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(QString error READ error NOTIFY changed)
public:
    explicit FakeStoryController(const QJsonObject& initial, QObject* parent = nullptr)
        : QObject(parent), m_result(initial.toVariantMap()) {}
    QVariantMap result() const { return m_result; }
    bool busy() const { return false; }
    QString error() const { return {}; }
    Q_INVOKABLE bool saveStoryboard(const QJsonObject& edited, const QByteArray&) {
        ++saveCount;
        m_result = edited.toVariantMap();
        emit changed();
        return true;
    }
    int saveCount = 0;
signals:
    void changed();
private:
    QVariantMap m_result;
};

class ExactIntStoryController : public QObject {
    Q_OBJECT
    Q_PROPERTY(QVariantMap result READ result NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(QString error READ error NOTIFY changed)
public:
    ExactIntStoryController(QJsonObject initial, QByteArray bytes, QObject* parent = nullptr)
        : QObject(parent), m_result(std::move(initial)), m_documentBytes(std::move(bytes)) {}
    QVariantMap result() const { return m_result.toVariantMap(); }
    bool busy() const { return false; }
    QString error() const { return {}; }
    Q_INVOKABLE QByteArray documentBytes() const { return m_documentBytes; }
    Q_INVOKABLE bool saveStoryboard(const QJsonObject& edited, const QByteArray& payload) {
        ++saveCount;
        m_documentBytes = payload;
        m_result = edited;
        m_result.insert(QStringLiteral("document"), QJsonDocument::fromJson(payload).object());
        m_result.insert(QStringLiteral("updatedAt"), QStringLiteral("rev%1").arg(++m_rev));
        emit changed();
        return true;
    }
    int saveCount = 0;
    QByteArray m_documentBytes;
signals:
    void changed();
private:
    QJsonObject m_result;
    int m_rev = 1;
};

class AsyncStoryController : public QObject {
    Q_OBJECT
    Q_PROPERTY(QVariantMap result READ result NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(QString error READ error NOTIFY changed)
public:
    explicit AsyncStoryController(QJsonObject initial, QObject* parent = nullptr)
        : QObject(parent), m_result(std::move(initial)) {}
    QVariantMap result() const { return m_result.toVariantMap(); }
    bool busy() const { return m_busy; }
    QString error() const { return m_error; }
    int saveStarts = 0;
    bool failStart = false;
    bool deferCompletion = false;
    QJsonObject pendingSaved;

    Q_INVOKABLE bool saveStoryboard(const QJsonObject& edited, const QByteArray&) {
        ++saveStarts;
        if (failStart) {
            m_error = QStringLiteral("Disk full");
            emit changed();
            return false;
        }
        m_error.clear();
        if (deferCompletion) {
            pendingSaved = edited;
            m_busy = true;
            emit changed();
            return true;
        }
        m_result = edited;
        emit changed();
        return true;
    }
    void finishDeferred(bool ok) {
        m_busy = false;
        if (ok) {
            m_result = pendingSaved;
            m_error.clear();
        } else {
            m_error = QStringLiteral("Network timeout");
        }
        emit changed();
    }
    void applyExternal(const QJsonObject& external) {
        m_result = external;
        emit changed();
    }
signals:
    void changed();
private:
    QJsonObject m_result;
    bool m_busy = false;
    QString m_error;
};

class FakeStoryMediaBrowser : public QObject {
    Q_OBJECT
    Q_PROPERTY(QVariantMap details READ details CONSTANT)
    Q_PROPERTY(QVariantMap thumbnails READ thumbnails CONSTANT)
public:
    QVariantMap details() const { return {}; }
    QVariantMap thumbnails() const { return {}; }
    Q_INVOKABLE void requestThumbnail(const QString& assetId) { requested.append(assetId); }
    QStringList requested;
};

class FakeStoryRenders : public QObject {
    Q_OBJECT
    Q_PROPERTY(bool busy READ busy NOTIFY stateChanged)
    Q_PROPERTY(QString state READ state NOTIFY stateChanged)
    Q_PROPERTY(QString activeShotId READ activeShotId NOTIFY stateChanged)
    Q_PROPERTY(QString activeKind READ activeKind NOTIFY stateChanged)
public:
    bool busy() const { return false; }
    QString state() const { return {}; }
    QString activeShotId() const { return {}; }
    QString activeKind() const { return {}; }
signals:
    void stateChanged();
};

class FakeEntitySourceObj : public QObject {
    Q_OBJECT
    Q_PROPERTY(bool configured READ configured CONSTANT)
    Q_PROPERTY(QVariantList entities READ entities NOTIFY entitiesChanged)
    Q_PROPERTY(QVariantMap imageUrls READ imageUrls CONSTANT)
    Q_PROPERTY(QVariantList images READ images CONSTANT)
    Q_PROPERTY(bool loading READ loading CONSTANT)
    Q_PROPERTY(bool imagesLoading READ imagesLoading CONSTANT)
    Q_PROPERTY(bool saving READ saving CONSTANT)
    Q_PROPERTY(QString error READ error CONSTANT)
    Q_PROPERTY(QString saveError READ saveError CONSTANT)
public:
    QVariantList rows{
        QVariantMap{{QStringLiteral("id"), QStringLiteral("ent-elena")},
                    {QStringLiteral("name"), QStringLiteral("Elena")},
                    {QStringLiteral("kind"), QStringLiteral("character")},
                    {QStringLiteral("descriptor"), QStringLiteral("Botanist in spacesuit")}},
        QVariantMap{{QStringLiteral("id"), QStringLiteral("ent-dome")},
                    {QStringLiteral("name"), QStringLiteral("Mars Dome")},
                    {QStringLiteral("kind"), QStringLiteral("location")},
                    {QStringLiteral("descriptor"), QStringLiteral("Glass greenhouse")}},
    };
    bool configured() const { return true; }
    QVariantList entities() const { return rows; }
    QVariantMap imageUrls() const { return {}; }
    QVariantList images() const { return {}; }
    bool loading() const { return false; }
    bool imagesLoading() const { return false; }
    bool saving() const { return false; }
    QString error() const { return {}; }
    QString saveError() const { return {}; }
    Q_INVOKABLE void ensureLoaded() {}
    Q_INVOKABLE void reload() {}
    Q_INVOKABLE void loadImages() {}
    Q_INVOKABLE void save(const QVariantMap&) {}
signals:
    void entitiesChanged();
    void imagesChanged();
    void imageUrlsChanged();
    void saved(const QVariantMap& entity);
};
}
class StoryDraftTest : public QObject {
    Q_OBJECT
private slots:
    void largeBoardEditsKeepOrderAndRemoveAssociations() {
        QJsonArray ids, shots;
        for (int i = 0; i < 10000; ++i) {
            const auto id = QString("%1").arg(i + 1, 32, 16, QChar('0'));
            ids.append(id); shots.append(QJsonObject{{"id", id}, {"action", "Original"}, {"entity_ids", QJsonArray{id}}});
        }
        const QJsonObject source{{"id", "large-board"}, {"updatedAt", "base"}, {"document", QJsonObject{{"shots", shots}, {"entityIds", ids}}}};
        const auto edited = patchShot(source, ids.last().toString(), "action", "Last shot");
        QVERIFY(edited.ok());
        const auto updatedShots = edited.resource.value("document").toObject().value("shots").toArray();
        QCOMPARE(updatedShots.size(), 10000); QCOMPARE(updatedShots.first(), shots.first());
        QCOMPARE(updatedShots.last().toObject().value("action").toString(), QString("Last shot"));
        const auto removed = patchDocument(edited.resource, "entityIds", QJsonArray{});
        QVERIFY(removed.ok());
        for (const auto& shot : removed.resource.value("document").toObject().value("shots").toArray()) { QVERIFY(shot.toObject().value("entity_ids").toArray().isEmpty()); }
    }
    void shotEditsRetainMediaAndOriginalScreenplay() {
        const auto source = board();
        const auto updated = patchShot(source, shotId.left(12), "camera.framing", "wide");
        QVERIFY2(updated.ok(), qPrintable(updated.error));
        auto expected = source;
        auto document = expected.value("document").toObject(); auto shots = document.value("shots").toArray();
        auto first = shots.first().toObject(); auto camera = first.value("camera").toObject(); camera.insert("framing", "wide");
        first.insert("camera", camera); shots[0] = first; document.insert("shots", shots); expected.insert("document", document);
        QCOMPARE(updated.resource, expected);
        const auto timed = patchShot(updated.resource, shotId, "duration_seconds", 3.25);
        QVERIFY(timed.ok()); QCOMPARE(shot(timed.resource).value("duration_source").toString(), QString("manual"));
    }
    void rejectsUnsupportedInvalidAndAmbiguousEdits() {
        for (const auto& field : {"id", "clip", "clip_versions", "status", "future"}) { QVERIFY(!patchShot(board(), shotId, field, "overwrite").ok()); }
        for (const auto& value : {QJsonValue(0), QJsonValue(-1), QJsonValue("4"), QJsonValue(QJsonValue::Null)}) { QVERIFY(!patchShot(board(), shotId, "duration_seconds", value).ok()); }
        QVERIFY(!patchShot(board(), "missing", "action", "text").ok());
        auto source = board(); auto document = source.value("document").toObject(); auto shots = document.value("shots").toArray();
        shots.append(QJsonObject{{"id", "123456789abcffffffffffffffffffff"}}); document.insert("shots", shots); source.insert("document", document);
        QVERIFY(!patchShot(source, shotId.left(12), "action", "text").ok());
        QVERIFY(!patchShot(board(), shotId, "entity_ids", QJsonArray{entityId.left(12)}).ok());
        QVERIFY(!patchShot(board(), shotId, "entity_ids", QJsonArray{entityId, entityId}).ok());
    }
    void referenceShapesAreValidatedWithoutDroppingUnknownFields() {
        const QJsonArray refs{QJsonObject{{"uri", "asset://" + entityId}, {"name", "Costume"}, {"revision", "v2"}, {"future", true}}};
        const auto result = patchShot(board(), shotId, "production.references", refs);
        QVERIFY(result.ok()); QCOMPARE(shot(result.resource).value("production").toObject().value("references").toArray(), refs);
        const auto production = shot(result.resource).value("production").toObject();
        QCOMPARE(production.value("schema_version").toInt(), 1);
        QCOMPARE(production.value("speech_mode").toString(), QString("none"));
        QCOMPARE(production.value("requested_take_count").toInt(), 1);
        QVERIFY(!patchShot(board(), shotId, "production.references", QJsonArray{QJsonObject{{"uri", " "}}}).ok());
        QVERIFY(!patchShot(board(), shotId, "production.references", QJsonArray{QJsonObject{{"uri", "asset://" + entityId.left(12)}}}).ok());
        QVERIFY(!patchShot(board(), shotId, "production.references", QJsonArray{QJsonObject{{"uri", "asset://a"}, {"revision", 7}}}).ok());
        QVERIFY(!patchShot(board(), shotId, "production.reference_bindings", QJsonArray{QJsonObject{{"asset_id", entityId}, {"kind", "prop"}}}).ok());
        const QJsonArray bindings{QJsonObject{{"asset_id", entityId}, {"kind", "character"}, {"entity_id", entityId}}};
        QVERIFY(patchShot(board(), shotId, "production.reference_bindings", bindings).ok());
    }
    void speakerLinksPreserveVoiceAndLines() {
        const QJsonObject source{{"id", "script"}, {"updatedAt", "rev"}, {"document", QJsonObject{{"cast", QJsonArray{QJsonObject{
            {"id", "speaker"}, {"name", "Alice"}, {"voice", QJsonObject{{"voice", "alloy"}}}, {"future", true}}}}, {"sections", QJsonArray{}}}}};
        auto result = patchSpeaker(source, "speaker", "entityId", entityId);
        QVERIFY(result.ok());
        auto speaker = result.resource.value("document").toObject().value("cast").toArray().first().toObject();
        QCOMPARE(speaker.value("entityId").toString(), entityId); QVERIFY(speaker.value("future").toBool()); QVERIFY(speaker.value("voice").isObject());
        QVERIFY(!patchSpeaker(source, "speaker", "entityId", entityId.left(12)).ok());
        QVERIFY(!patchSpeaker(source, "speaker", "voice", "replace").ok());
        const QJsonObject binding{{"provider", "openai"}, {"model", "tts-1"}, {"voice", "alloy"}};
        auto voiced = patchSpeaker(source, "speaker", "voice", binding);
        QVERIFY(voiced.ok());
        QCOMPARE(voiced.resource.value("document").toObject().value("cast").toArray().first().toObject().value("voice").toObject(), binding);
        QVERIFY(!patchSpeaker(source, "speaker", "voice", QJsonObject{{"provider", "openai"}, {"voice", "alloy"}}).ok());
    }
    void entityEditPreservesAssetIdentityAndMetadata() {
        const QJsonObject source{{"id", entityId}, {"metadata", QJsonObject{{"other", true}, {"nodetool_entity", QJsonObject{
            {"kind", "character"}, {"descriptor", "Old"}, {"future", true}, {"reference_asset_id", "reference"}}}}}};
        const auto result = patchEntity(source, "descriptor", "New");
        QVERIFY(result.ok()); QCOMPARE(result.resource.value("id").toString(), entityId);
        const auto metadata = result.resource.value("metadata").toObject(); QVERIFY(metadata.value("other").toBool());
        const auto marker = metadata.value("nodetool_entity").toObject(); QVERIFY(marker.value("future").toBool()); QCOMPARE(marker.value("reference_asset_id").toString(), QString("reference"));
        QVERIFY(!patchEntity(source, "kind", "style").ok());
        QVERIFY(!patchEntity({}, "name", "Alice").ok());
        const auto reset = patchEntity(source, "reference_asset_id", QJsonValue::Null);
        QVERIFY(reset.ok()); QVERIFY(!reset.resource.value("metadata").toObject().value("nodetool_entity").toObject().contains("reference_asset_id"));
    }
    void removingBoardEntityAlsoRemovesShotAssociation() {
        const auto result = patchDocument(board(), "entityIds", QJsonArray{});
        QVERIFY(result.ok()); QCOMPARE(shot(result.resource).value("entity_ids").toArray(), QJsonArray{});
        QCOMPARE(result.resource.value("document").toObject().value("screenplay"), board().value("document").toObject().value("screenplay"));
        QVERIFY(!patchDocument(board(), "entityIds", QJsonArray{entityId.left(12)}).ok());
    }
    void shotDraftSetsAndClearsFieldsInOneEdit() {
        const auto result = applyShotDraft(board(), shotId, QJsonObject{{"action", "A person runs"}, {"slug", "Run"}, {"duration_seconds", 4.5},
            {"duration_source", "manual"}, {"camera", QJsonObject{{"framing", "wide"}}}, {"render_mode", "direct"}, {"notes", QJsonValue::Null}});
        QVERIFY2(result.ok(), qPrintable(result.error));
        const auto edited = shot(result.resource);
        QCOMPARE(edited.value("action").toString(), QString("A person runs")); QCOMPARE(edited.value("slug").toString(), QString("Run"));
        QCOMPARE(edited.value("camera").toObject(), (QJsonObject{{"framing", "wide"}})); QCOMPARE(edited.value("render_mode").toString(), QString("direct"));
        QCOMPARE(edited.value("future").toString(), QString("retained")); QVERIFY(!edited.contains("notes"));
        const auto cleared = applyShotDraft(result.resource, shotId, QJsonObject{{"camera", QJsonValue::Null}, {"slug", QJsonValue::Null}});
        QVERIFY(cleared.ok()); QVERIFY(!shot(cleared.resource).contains("camera")); QVERIFY(!shot(cleared.resource).contains("slug"));
        QVERIFY(!applyShotDraft(board(), shotId, QJsonObject{{"status", "rendered"}}).ok());
        QVERIFY(!applyShotDraft(board(), shotId, QJsonObject{{"duration_seconds", -1}}).ok());
        QVERIFY(!applyShotDraft(board(), shotId, QJsonObject{{"render_mode", "other"}}).ok());
    }
    void nudgeSwapsWithinSceneAndRenumbers() {
        QJsonArray shots;
        for (const auto& [id, scene] : {std::pair{"a", "one"}, {"b", "one"}, {"c", "two"}}) { shots.append(QJsonObject{{"id", id}, {"scene_id", scene}, {"index", int(shots.size())}}); }
        const QJsonObject source{{"id", "board"}, {"document", QJsonObject{{"shots", shots}}}};
        const auto order = [](const QJsonObject& resource) { QStringList ids; for (const auto& value : resource.value("document").toObject().value("shots").toArray()) { ids.append(value.toObject().value("id").toString() + QString::number(value.toObject().value("index").toInt())); } return ids; };
        const auto later = nudgeShot(source, "a", 1);
        QVERIFY(later.ok()); QCOMPARE(order(later.resource), (QStringList{"b0", "a1", "c2"}));
        QVERIFY(!nudgeShot(later.resource, "a", 1).ok());
        QVERIFY(!nudgeShot(source, "c", -1).ok());
    }
    void removingSelectedTakePromotesTheNextOne() {
        const QJsonObject source{{"id", "board"}, {"document", QJsonObject{{"shots", QJsonArray{QJsonObject{{"id", "s"}, {"status", "keyframe_ready"},
            {"keyframe", QJsonObject{{"asset_id", "one"}}}, {"keyframe_versions", QJsonArray{QJsonObject{{"asset_id", "one"}}, QJsonObject{{"asset_id", "two"}}}}}}}}}};
        const auto promoted = removeShotVersion(source, "s", "image", 0);
        QVERIFY(promoted.ok());
        QCOMPARE(shot(promoted.resource).value("keyframe").toObject().value("asset_id").toString(), QString("two"));
        const auto empty = removeShotVersion(promoted.resource, "s", "image", 0);
        QVERIFY(empty.ok()); QVERIFY(shot(empty.resource).value("keyframe").isNull());
        QCOMPARE(shot(empty.resource).value("status").toString(), QString("planned"));
        QVERIFY(!removeShotVersion(empty.resource, "s", "image", 0).ok());
        const QJsonObject clips{{"id", "board"}, {"document", QJsonObject{{"shots", QJsonArray{QJsonObject{{"id", "s"}, {"status", "rendered"}, {"keyframe", QJsonObject{{"asset_id", "k"}}},
            {"clip", QJsonObject{{"asset_id", "v"}}}}}}}}};
        const auto noClip = removeShotVersion(clips, "s", "video", 0);
        QVERIFY(noClip.ok()); QCOMPARE(shot(noClip.resource).value("status").toString(), QString("keyframe_ready"));
        QCOMPARE(shot(noClip.resource).value("clip_versions").toArray(), QJsonArray{});
    }
    void boardEditsInsertDuplicateRemoveAndMoveShots() {
        QJsonArray shots;
        for (const auto& [id, scene] : {std::pair{"a", "one"}, {"b", "one"}, {"c", "two"}}) { shots.append(QJsonObject{{"id", id}, {"scene_id", scene}, {"index", int(shots.size())}, {"action", QString(id).toUpper()}}); }
        const QJsonObject source{{"id", "board"}, {"name", "Film"}, {"document", QJsonObject{{"shots", shots}}}};
        const auto order = [](const QJsonObject& resource) { QStringList ids; for (const auto& value : resource.value("document").toObject().value("shots").toArray()) { const auto shot = value.toObject(); ids.append(shot.value("id").toString() + ":" + shot.value("scene_id").toString() + QString::number(shot.value("index").toInt())); } return ids; };
        const auto inserted = insertShot(source, "a", "n");
        QVERIFY(inserted.ok()); QCOMPARE(order(inserted.resource), (QStringList{"a:one0", "n:one1", "b:one2", "c:two3"}));
        QCOMPARE(insertShot(source, "", "z").resource.value("document").toObject().value("shots").toArray().last().toObject().value("scene_id").toString(), QString("two"));
        auto annotated = source; auto document = annotated.value("document").toObject(); auto list = document.value("shots").toArray();
        auto first = list.first().toObject(); first.insert("script_line_ids", QJsonArray{"line"}); first.insert("covered_by", QJsonObject{{"shot_id", "x"}}); list[0] = first;
        document.insert("shots", list); annotated.insert("document", document);
        const auto copied = duplicateShot(annotated, "a", "copy");
        QVERIFY(copied.ok()); QCOMPARE(order(copied.resource), (QStringList{"a:one0", "copy:one1", "b:one2", "c:two3"}));
        const auto copy = copied.resource.value("document").toObject().value("shots").toArray().at(1).toObject();
        QCOMPARE(copy.value("action").toString(), QString("A")); QVERIFY(!copy.contains("script_line_ids")); QVERIFY(!copy.contains("covered_by"));
        QCOMPARE(copy.value("duration_source").toString(), QString("manual"));
        const auto removed = removeShot(copied.resource, "a");
        QVERIFY(removed.ok()); QCOMPARE(order(removed.resource), (QStringList{"copy:one0", "b:one1", "c:two2"}));
        const auto moved = moveShot(source, "a", "two", 1);
        QVERIFY(moved.ok()); QCOMPARE(order(moved.resource), (QStringList{"b:one0", "c:two1", "a:two2"}));
        QVERIFY(!removeShot(source, "missing").ok());
    }
    void boardSettingsChangeNameAndDocumentFields() {
        const QJsonObject source{{"id", "board"}, {"name", "Film"}, {"document", QJsonObject{{"shots", QJsonArray{}}, {"brief", ""}}}};
        const auto named = patchBoard(source, "name", "New film");
        QVERIFY(named.ok()); QCOMPARE(named.resource.value("name").toString(), QString("New film"));
        QVERIFY(!patchBoard(source, "name", "  ").ok());
        const auto styled = patchBoard(source, "style", "noir");
        QVERIFY(styled.ok()); QCOMPARE(styled.resource.value("document").toObject().value("style").toString(), QString("noir"));
        QVERIFY(patchBoard(source, "aspectRatio", "9:16").ok());
        QVERIFY(!patchBoard(source, "aspectRatio", "wide").ok());
        QVERIFY(!patchBoard(source, "shots", QJsonArray{}).ok());
    }
    void assignShotMediaSetsKeyframeOrClipAndDeduplicatesVersions() {
        const QJsonObject source{{"id", "board"}, {"document", QJsonObject{{"shots", QJsonArray{QJsonObject{
            {"id", "s"}, {"status", "planned"}}}}}}};
        const auto withStill = assignShotMedia(source, "s", "image", "img-1", "asset://img-1");
        QVERIFY2(withStill.ok(), qPrintable(withStill.error));
        auto s = shot(withStill.resource);
        QCOMPARE(s.value("status").toString(), QString("keyframe_ready"));
        QCOMPARE(s.value("keyframe").toObject().value("asset_id").toString(), QString("img-1"));
        QCOMPARE(s.value("keyframe").toObject().value("uri").toString(), QString("asset://img-1"));
        QCOMPARE(s.value("keyframe_versions").toArray().size(), 1);
        // Dropping a second still appends it; dropping the first again does not duplicate versions.
        const auto withStill2 = assignShotMedia(withStill.resource, "s", "image", "img-2", "asset://img-2");
        QVERIFY(withStill2.ok());
        QCOMPARE(shot(withStill2.resource).value("keyframe").toObject().value("asset_id").toString(), QString("img-2"));
        QCOMPARE(shot(withStill2.resource).value("keyframe_versions").toArray().size(), 2);
        const auto withStill1Again = assignShotMedia(withStill2.resource, "s", "image", "img-1", "asset://img-1");
        QVERIFY(withStill1Again.ok());
        QCOMPARE(shot(withStill1Again.resource).value("keyframe").toObject().value("asset_id").toString(), QString("img-1"));
        QCOMPARE(shot(withStill1Again.resource).value("keyframe_versions").toArray().size(), 2);
        // Dropping a video sets clip and advances status to rendered; a later still keeps rendered.
        const auto withClip = assignShotMedia(withStill1Again.resource, "s", "video", "vid-1", "asset://vid-1");
        QVERIFY(withClip.ok());
        QCOMPARE(shot(withClip.resource).value("status").toString(), QString("rendered"));
        QCOMPARE(shot(withClip.resource).value("clip").toObject().value("asset_id").toString(), QString("vid-1"));
        QCOMPARE(shot(withClip.resource).value("clip_versions").toArray().size(), 1);
        const auto stillAfterClip = assignShotMedia(withClip.resource, "s", "image", "img-3", "asset://img-3");
        QVERIFY(stillAfterClip.ok());
        QCOMPARE(shot(stillAfterClip.resource).value("status").toString(), QString("rendered"));
        QVERIFY(!assignShotMedia(source, "s", "audio", "aud-1", "asset://aud-1").ok());
        QVERIFY(!assignShotMedia(source, "s", "image", "", "").ok());
        QVERIFY(!assignShotMedia(source, "missing", "image", "img-1", "asset://img-1").ok());
    }
    void storyboardQmlComponentsLoadWithoutTimeline() {
        QQmlEngine engine;
        for (const char* type : {"StoryboardBoard", "StoryboardDocumentEditor", "ShotCard", "ShotMediaViewer", "ShotEditor", "LinkDocumentDialog"}) {
            QQmlComponent component(&engine);
            component.setData(QByteArray("import QtQuick\nimport NodeTool.Storyboard\nComponent { ") + type + " {} }\n", QUrl());
            QVERIFY2(component.isReady(), qPrintable(component.errorString()));
        }
        for (const char* type : {"ShotMediaViewer", "LinkDocumentDialog"}) {
            QQmlComponent component(&engine);
            component.setData(QByteArray("import QtQuick\nimport NodeTool.Storyboard\n") + type + " {}\n", QUrl());
            QScopedPointer<QObject> instance(component.create());
            QVERIFY2(instance != nullptr, qPrintable(component.errorString()));
        }
    }
    void retainEmitsResourceChangedAndBoardDropRequestsThumbnail() {
        // F37: StoryWorkspace::retain() emits resourceChanged() on draft edits.
        FakeStoryController controller(board());
        StoryWorkspace workspace;
        workspace.setController(&controller);
        QSignalSpy resourceSpy(&workspace, &StoryWorkspace::resourceChanged);
        QSignalSpy changedSpy(&workspace, &StoryWorkspace::changed);
        QVERIFY(workspace.patchShot(shotId, "action", "Updated direction"));
        QCOMPARE(resourceSpy.size(), 1);
        QCOMPARE(changedSpy.size(), 1);
        QCOMPARE(shot(workspace.activeResourceJson()).value("action").toString(),
                 QString("Updated direction"));

        // F63: StoryboardBoard.commit() returns changed so drop refreshes thumbnail.
        QQmlEngine engine;
        FakeStoryController dropController(board());
        StoryWorkspace dropWorkspace;
        dropWorkspace.setController(&dropController);
        FakeStoryRenders dropRenders;
        FakeStoryMediaBrowser browser;
        QQmlComponent component(&engine);
        component.setData(R"(
            import QtQuick
            import NodeTool.Storyboard
            StoryboardBoard { width: 800; height: 600 }
        )", QUrl());
        QVERIFY2(component.isReady(), qPrintable(component.errorString()));
        QScopedPointer<QObject> instance(component.createWithInitialProperties({
            {QStringLiteral("workspace"), QVariant::fromValue(&dropWorkspace)},
            {QStringLiteral("controller"), QVariant::fromValue(&dropController)},
            {QStringLiteral("renders"), QVariant::fromValue(&dropRenders)},
            {QStringLiteral("mediaBrowser"), QVariant::fromValue(&browser)},
        }));
        QVERIFY2(instance != nullptr, qPrintable(component.errorString()));
        const QString droppedAsset = "11111111111111111111111111111111";
        QVERIFY(QMetaObject::invokeMethod(
            instance.get(), "handleCardMediaDrop",
            Q_ARG(QVariant, shotId),
            Q_ARG(QVariant, QStringLiteral("image")),
            Q_ARG(QVariant, droppedAsset),
            Q_ARG(QVariant, QStringLiteral("asset://") + droppedAsset),
            Q_ARG(QVariant, QString{}),
            Q_ARG(QVariant, QVariantList{})));
        QVERIFY(browser.requested.contains(droppedAsset));
        QCOMPARE(dropController.saveCount, 1);
    }
    void preservesExactInt64ExtensionFieldsAcrossEdits() {
        constexpr qint64 exact = 9007199254740993LL;
        QJsonObject source = board();
        auto doc = source.value("document").toObject();
        doc.insert("extensionId", exact);
        source.insert("document", doc);
        const auto edited = patchShot(source, shotId, "action", "Updated");
        QVERIFY2(edited.ok(), qPrintable(edited.error));
        QCOMPARE(edited.resource.value("document").toObject().value("extensionId").toInteger(), exact);
    }
    void storyboardBoardLocalUndoRedoAndReadOnlyGating() {
        QQmlEngine engine;
        FakeStoryController controller(board());
        StoryWorkspace workspace;
        workspace.setController(&controller);
        FakeStoryRenders renders;
        FakeStoryMediaBrowser browser;

        QQmlComponent component(&engine);
        component.setData(R"(
            import QtQuick
            import NodeTool.Storyboard
            StoryboardBoard { width: 900; height: 700 }
        )", QUrl());
        QVERIFY2(component.isReady(), qPrintable(component.errorString()));
        QScopedPointer<QObject> instance(component.createWithInitialProperties({
            {QStringLiteral("workspace"), QVariant::fromValue(&workspace)},
            {QStringLiteral("controller"), QVariant::fromValue(&controller)},
            {QStringLiteral("renders"), QVariant::fromValue(&renders)},
            {QStringLiteral("mediaBrowser"), QVariant::fromValue(&browser)},
        }));
        QVERIFY2(instance != nullptr, qPrintable(component.errorString()));

        // Undo/Redo buttons are visible in standard local/server mode (gated only by !readOnly).
        auto* undoBtn = instance->findChild<QQuickItem*>(QStringLiteral("storyboardUndo"));
        auto* redoBtn = instance->findChild<QQuickItem*>(QStringLiteral("storyboardRedo"));
        auto* addBtn = instance->findChild<QQuickItem*>(QStringLiteral("storyboardAddShot"));
        QVERIFY(undoBtn != nullptr);
        QVERIFY(redoBtn != nullptr);
        QVERIFY(addBtn != nullptr);
        QVERIFY(undoBtn->isVisible());
        QVERIFY(redoBtn->isVisible());
        QVERIFY(addBtn->isVisible());
        QVERIFY(!undoBtn->isEnabled());
        QVERIFY(!redoBtn->isEnabled());

        // Add shot -> saves immediately and enables local undo.
        QVERIFY(QMetaObject::invokeMethod(instance.get(), "addShot", Q_ARG(QVariant, QString{})));
        QCOMPARE(controller.saveCount, 1);
        QCOMPARE(workspace.activeResourceJson().value(u"document").toObject().value(u"shots").toArray().size(), 2);
        QVERIFY(workspace.canUndo());
        QVERIFY(!workspace.canRedo());
        QVERIFY(undoBtn->isEnabled());
        QVERIFY(!redoBtn->isEnabled());

        // Undo via StoryboardBoard.undoEdit() restores 1 shot and saves.
        QVERIFY(QMetaObject::invokeMethod(instance.get(), "undoEdit"));
        QCOMPARE(controller.saveCount, 2);
        QCOMPARE(workspace.activeResourceJson().value(u"document").toObject().value(u"shots").toArray().size(), 1);
        QVERIFY(!workspace.canUndo());
        QVERIFY(workspace.canRedo());
        QVERIFY(!undoBtn->isEnabled());
        QVERIFY(redoBtn->isEnabled());

        // Redo via StoryboardBoard.redoEdit() restores 2 shots and saves.
        QVERIFY(QMetaObject::invokeMethod(instance.get(), "redoEdit"));
        QCOMPARE(controller.saveCount, 3);
        QCOMPARE(workspace.activeResourceJson().value(u"document").toObject().value(u"shots").toArray().size(), 2);
        QVERIFY(workspace.canUndo());
        QVERIFY(!workspace.canRedo());

        // readOnly: true hides local editing and undo/redo buttons.
        instance->setProperty("readOnly", true);
        QVERIFY(!undoBtn->isVisible());
        QVERIFY(!redoBtn->isVisible());
        QVERIFY(!addBtn->isVisible());
    }
    void storyboardBoardViewModeSwitcher() {
        QQmlEngine engine;
        FakeStoryController controller(board());
        StoryWorkspace workspace;
        workspace.setController(&controller);
        FakeStoryRenders renders;
        FakeStoryMediaBrowser browser;

        QQmlComponent component(&engine);
        component.setData(R"(
            import QtQuick
            import NodeTool.Storyboard
            StoryboardBoard { width: 960; height: 720 }
        )", QUrl());
        QVERIFY2(component.isReady(), qPrintable(component.errorString()));
        QScopedPointer<QObject> instance(component.createWithInitialProperties({
            {QStringLiteral("workspace"), QVariant::fromValue(&workspace)},
            {QStringLiteral("controller"), QVariant::fromValue(&controller)},
            {QStringLiteral("renders"), QVariant::fromValue(&renders)},
            {QStringLiteral("mediaBrowser"), QVariant::fromValue(&browser)},
        }));
        QVERIFY2(instance != nullptr, qPrintable(component.errorString()));

        auto* viewSwitcher = instance->findChild<QQuickItem*>(QStringLiteral("storyboardViewMode"));
        QVERIFY(viewSwitcher != nullptr);
        QCOMPARE(instance->property("viewMode").toString(), QStringLiteral("board"));

        for (const auto& pair : QList<QPair<QString, QString>>{
                 {QStringLiteral("beats"), QStringLiteral("storyboardBeatSheetLoader")},
                 {QStringLiteral("text"), QStringLiteral("storyboardTextViewLoader")},
                 {QStringLiteral("preview"), QStringLiteral("storyboardCutPreviewLoader")},
             }) {
            instance->setProperty("viewMode", pair.first);
            QCoreApplication::processEvents();
            auto* loader = instance->findChild<QObject*>(pair.second);
            QVERIFY2(loader != nullptr, qPrintable(pair.second));
            QVERIFY2(loader->property("active").toBool(), qPrintable(pair.second));
            QVERIFY2(loader->property("item").value<QObject*>() != nullptr, qPrintable(pair.second));
        }

        instance->setProperty("viewMode", QStringLiteral("board"));
        QCoreApplication::processEvents();
        auto* scroll = instance->findChild<QQuickItem*>(QStringLiteral("storyboardScroll"));
        QVERIFY(scroll != nullptr);
        QVERIFY(scroll->isVisible());
    }
    void boardCastManagementAndShotEntityAutoJoin() {
        QQmlEngine engine;
        FakeStoryController controller(board());
        StoryWorkspace workspace;
        workspace.setController(&controller);
        FakeStoryRenders renders;
        FakeStoryMediaBrowser browser;
        FakeEntitySourceObj entitySource;

        // 1. Board cast toggle attaches & removes entityIds via StoryboardBoard.
        QQmlComponent boardComp(&engine);
        boardComp.setData(R"(
            import QtQuick
            import NodeTool.Storyboard
            StoryboardBoard { width: 960; height: 720 }
        )", QUrl());
        QVERIFY2(boardComp.isReady(), qPrintable(boardComp.errorString()));
        QScopedPointer<QObject> boardInst(boardComp.createWithInitialProperties({
            {QStringLiteral("workspace"), QVariant::fromValue(&workspace)},
            {QStringLiteral("controller"), QVariant::fromValue(&controller)},
            {QStringLiteral("renders"), QVariant::fromValue(&renders)},
            {QStringLiteral("mediaBrowser"), QVariant::fromValue(&browser)},
            {QStringLiteral("entitySource"), QVariant::fromValue(&entitySource)},
        }));
        QVERIFY2(boardInst != nullptr, qPrintable(boardComp.errorString()));
        QVERIFY(boardInst->findChild<QQuickItem*>(QStringLiteral("storyboardManageCast")) != nullptr);

        const int initialBoardCount = workspace.activeResourceJson().value(u"document").toObject().value(u"entityIds").toArray().size();
        QVERIFY(QMetaObject::invokeMethod(boardInst.get(), "toggleBoardEntity", Q_ARG(QVariant, QStringLiteral("ent-elena"))));
        auto boardIds = workspace.activeResourceJson().value(u"document").toObject().value(u"entityIds").toArray();
        QCOMPARE(boardIds.size(), initialBoardCount + 1);
        QVERIFY(boardIds.contains(QStringLiteral("ent-elena")));

        // 2. ShotEditor picking a non-board entity automatically joins it to board.entityIds AND shot.entity_ids.
        QQmlComponent shotComp(&engine);
        shotComp.setData(R"(
            import QtQuick
            import NodeTool.Storyboard
            ShotEditor { width: 960; height: 720 }
        )", QUrl());
        QVERIFY2(shotComp.isReady(), qPrintable(shotComp.errorString()));
        QScopedPointer<QObject> shotInst(shotComp.createWithInitialProperties({
            {QStringLiteral("workspace"), QVariant::fromValue(&workspace)},
            {QStringLiteral("controller"), QVariant::fromValue(&controller)},
            {QStringLiteral("renders"), QVariant::fromValue(&renders)},
            {QStringLiteral("mediaBrowser"), QVariant::fromValue(&browser)},
            {QStringLiteral("entitySource"), QVariant::fromValue(&entitySource)},
            {QStringLiteral("shotId"), shotId},
        }));
        QVERIFY2(shotInst != nullptr, qPrintable(shotComp.errorString()));
        auto* chooseBtn = shotInst->findChild<QQuickItem*>(QStringLiteral("shotChooseEntities"));
        QVERIFY(chooseBtn != nullptr);
        QVERIFY(chooseBtn->isEnabled());

        QVERIFY(QMetaObject::invokeMethod(shotInst.get(), "attachEntity", Q_ARG(QVariant, QStringLiteral("ent-dome"))));
        const auto doc = workspace.activeResourceJson().value(u"document").toObject();
        const auto updatedBoardIds = doc.value(u"entityIds").toArray();
        QCOMPARE(updatedBoardIds.size(), initialBoardCount + 2);
        QVERIFY(updatedBoardIds.contains(QStringLiteral("ent-dome")));
        const auto shotEntityIds = doc.value(u"shots").toArray().at(0).toObject().value(u"entity_ids").toArray();
        QVERIFY(shotEntityIds.contains(QStringLiteral("ent-dome")));
    }
    void entityMentionPopupFiltersAndInserts() {
        QQmlEngine engine;
        QQmlComponent comp(&engine);
        comp.setData(R"(
            import QtQuick
            import NodeTool.UiPrimitives as Ui
            import NodeTool.Storyboard
            Item {
                width: 600; height: 400
                property string pickedId: ""
                property string pickedText: ""
                Ui.TextArea {
                    id: area
                    width: 400; height: 100
                    value: "Close-up of @el"
                }
                EntityMentionPopup {
                    id: pop
                    objectName: "testMentionPopup"
                    targetArea: area
                    entitiesJson: JSON.stringify([
                        { id: "ent-elena", name: "Elena", kind: "character", descriptor: "Botanist" },
                        { id: "ent-dome", name: "Mars Dome", kind: "location", descriptor: "Greenhouse" }
                    ])
                    onMentionSelected: (entityId, entityName, updatedText, newCursorPosition) => {
                        pickedId = entityId
                        pickedText = updatedText
                    }
                }
                function triggerAndAccept() {
                    area.text = "Close-up of @el"
                    area.cursorPosition = area.text.length
                    pop.triggerStart = 12
                    pop.triggerEnd = 15
                    pop.rebuildMatches("el")
                    return pop.matchCount === 1 && pop.acceptIndex(0)
                }
            }
        )", QUrl());
        QVERIFY2(comp.isReady(), qPrintable(comp.errorString()));
        QScopedPointer<QObject> inst(comp.create());
        QVERIFY2(inst != nullptr, qPrintable(comp.errorString()));
        QVariant ok;
        QVERIFY(QMetaObject::invokeMethod(inst.get(), "triggerAndAccept", Q_RETURN_ARG(QVariant, ok)));
        QVERIFY(ok.toBool());
        QCOMPARE(inst->property("pickedId").toString(), QStringLiteral("ent-elena"));
        QCOMPARE(inst->property("pickedText").toString(), QStringLiteral("Close-up of @Elena "));
    }
    void jsonNullAndLegacyCameraPatching() {
        QJsonObject legacy = board();
        auto doc = legacy.value(QStringLiteral("document")).toObject();
        auto shots = doc.value(QStringLiteral("shots")).toArray();
        auto firstShot = shots.at(0).toObject();
        firstShot.insert(QStringLiteral("camera"), QStringLiteral("Extreme wide, low at the waterline"));
        shots[0] = firstShot;
        doc.insert(QStringLiteral("shots"), shots);
        legacy.insert(QStringLiteral("document"), doc);

        FakeStoryController controller(legacy);
        StoryWorkspace workspace;
        workspace.setController(&controller);

        // Explicit JSON null serializes as "null"; Undefined remains "[]".
        QCOMPARE(workspace.json(QJsonValue::Null), QStringLiteral("null"));
        QCOMPARE(workspace.json(QJsonValue::Undefined), QStringLiteral("[]"));

        // Editing a legacy string-camera board via editStoryboard succeeds and preserves movement.
        QVERIFY(workspace.editStoryboard(
            QStringLiteral("patchShotField"),
            QJsonObject{{QStringLiteral("shotId"), shotId},
                        {QStringLiteral("field"), QStringLiteral("camera.lens")},
                        {QStringLiteral("value"), QStringLiteral("35mm")}}));
        const auto updatedCam = workspace.activeResourceJson()
            .value(QStringLiteral("document")).toObject()
            .value(QStringLiteral("shots")).toArray().at(0).toObject()
            .value(QStringLiteral("camera")).toObject();
        QCOMPARE(updatedCam.value(QStringLiteral("movement")).toString(),
                 QStringLiteral("Extreme wide, low at the waterline"));
        QCOMPARE(updatedCam.value(QStringLiteral("lens")).toString(), QStringLiteral("35mm"));

        // patchJson preserves scalar null explicitly (e.g. clearing location_id).
        QVERIFY(workspace.patchJson(shotId, QStringLiteral("location_id"), QStringLiteral("null")));
        const auto nullLoc = workspace.activeResourceJson()
            .value(QStringLiteral("document")).toObject()
            .value(QStringLiteral("shots")).toArray().at(0).toObject()
            .value(QStringLiteral("location_id"));
        QVERIFY(nullLoc.isNull());
    }
    void textDraftSurvivesViewSwitchAndGuardedSaveLifecycle() {
        QQmlEngine engine;
        AsyncStoryController controller(board());
        StoryWorkspace workspace;
        workspace.setController(&controller);
        FakeStoryRenders renders;
        FakeStoryMediaBrowser browser;

        QQmlComponent component(&engine);
        component.setData(R"(
            import QtQuick
            import NodeTool.Storyboard
            StoryboardBoard { width: 960; height: 720 }
        )", QUrl());
        QVERIFY2(component.isReady(), qPrintable(component.errorString()));
        QScopedPointer<QObject> instance(component.createWithInitialProperties({
            {QStringLiteral("workspace"), QVariant::fromValue(&workspace)},
            {QStringLiteral("controller"), QVariant::fromValue(&controller)},
            {QStringLiteral("renders"), QVariant::fromValue(&renders)},
            {QStringLiteral("mediaBrowser"), QVariant::fromValue(&browser)},
        }));
        QVERIFY2(instance != nullptr, qPrintable(component.errorString()));

        // 1. Switch to text view, edit via textDraft, switch away (destroying Loader item) and back.
        instance->setProperty("viewMode", QStringLiteral("text"));
        QCoreApplication::processEvents();
        auto* textLoader = instance->findChild<QObject*>(QStringLiteral("storyboardTextViewLoader"));
        QVERIFY(textLoader != nullptr);
        auto* textView = textLoader->property("item").value<QObject*>();
        QVERIFY(textView != nullptr);

        auto* draft = workspace.textDraft();
        QVERIFY(draft != nullptr);
        const QString originalMd = draft->markdown();
        const QString editedMd = originalMd + QStringLiteral("\n### Second shot {#s2}\nRain falls.\n");
        draft->setMarkdown(editedMd);
        QVERIFY(draft->parseNow());
        QVERIFY(draft->dirty());
        QCOMPARE(draft->stateName(), QStringLiteral("dirty"));

        // Destroy text view by switching to board view, then return to text view.
        instance->setProperty("viewMode", QStringLiteral("board"));
        QCoreApplication::processEvents();
        QVERIFY(textLoader->property("item").value<QObject*>() == nullptr);
        QCOMPARE(draft->markdown(), editedMd);
        QVERIFY(draft->dirty());

        instance->setProperty("viewMode", QStringLiteral("text"));
        QCoreApplication::processEvents();
        textView = textLoader->property("item").value<QObject*>();
        QVERIFY(textView != nullptr);
        QCOMPARE(textView->property("markdownText").toString(), editedMd);
        QVERIFY(textView->property("dirty").toBool());

        // 2. Concurrent external update flags Conflict and blocks stale Apply without overwriting.
        QJsonObject concurrent = board();
        auto concDoc = concurrent.value(QStringLiteral("document")).toObject();
        concDoc.insert(QStringLiteral("brief"), QStringLiteral("External edit"));
        concurrent.insert(QStringLiteral("document"), concDoc);
        controller.applyExternal(concurrent);
        QCOMPARE(draft->stateName(), QStringLiteral("conflict"));
        QVERIFY(draft->conflict());
        QVERIFY(!draft->canApply());
        QVERIFY(!draft->apply());
        QCOMPARE(workspace.activeResourceJson()
                     .value(QStringLiteral("document")).toObject().value(QStringLiteral("brief")).toString(),
                 QStringLiteral("External edit"));

        // Reload clears conflict and picks up external brief.
        draft->reloadFromWorkspace();
        QCOMPARE(draft->stateName(), QStringLiteral("clean"));
        QVERIFY(!draft->conflict());

        // 3. Rejected save enters SaveFailed, keeps mutation in workspace, and retrySave succeeds
        //    without pushing a duplicate undo entry.
        const QString v2Md = draft->markdown() + QStringLiteral("\n### Third shot {#s3}\nDoor closes.\n");
        draft->setMarkdown(v2Md);
        QVERIFY(draft->parseNow());
        controller.failStart = true;
        QVERIFY(!draft->apply());
        QCOMPARE(draft->stateName(), QStringLiteral("saveFailed"));
        QVERIFY(draft->canRetrySave());
        QVERIFY(workspace.canUndo());
        const int startsBeforeRetry = controller.saveStarts;

        controller.failStart = false;
        QVERIFY(draft->retrySave());
        QCOMPARE(controller.saveStarts, startsBeforeRetry + 1);
        QCOMPARE(draft->stateName(), QStringLiteral("clean"));
        // Only ONE undo entry was recorded across apply + retrySave.
        QVERIFY(workspace.undo());
        QVERIFY(!workspace.canUndo());
        QVERIFY(workspace.redo());
        QVERIFY(!workspace.dirty());
        draft->reloadFromWorkspace();

        // 4. Delayed save stays Saving; typing during save keeps newer text Dirty after completion.
        controller.deferCompletion = true;
        const QString v3Md = draft->markdown() + QStringLiteral("\n### Fourth shot {#s4}\nFog lifts.\n");
        draft->setMarkdown(v3Md);
        QVERIFY(draft->parseNow());
        QVERIFY(draft->apply());
        QCOMPARE(draft->stateName(), QStringLiteral("saving"));

        const QString v4Md = v3Md + QStringLiteral("\n### Fifth shot {#s5}\nSun rises.\n");
        draft->setMarkdown(v4Md);
        QCOMPARE(draft->stateName(), QStringLiteral("saving"));

        controller.finishDeferred(true);
        QCOMPARE(draft->stateName(), QStringLiteral("dirty"));
        QVERIFY(draft->dirty());
        QCOMPARE(draft->markdown(), v4Md);

        // F14: Discarding after an older in-flight save completed must restore B
        // (not C) in both the draft and the Markdown bridge/outline.
        draft->discard();
        QCOMPARE(draft->stateName(), QStringLiteral("clean"));
        QVERIFY(!draft->dirty());
        QCOMPARE(draft->markdown(), v3Md);
        QCOMPARE(draft->bridge()->markdown(), v3Md);
        QVERIFY(!draft->bridge()->dirty());
        QVERIFY(!draft->shotOrder().contains(QStringLiteral("s5")));
        QVERIFY(draft->shotOrder().contains(QStringLiteral("s4")));
    }
    void rejectsUndefinedAndNonFiniteConversionsWithoutClearingNullableFields() {
        QJsonObject source = board();
        auto doc = source.value(u"document").toObject();
        auto shots = doc.value(u"shots").toArray();
        auto first = shots.at(0).toObject();
        first.insert(QStringLiteral("location_id"), entityId);
        shots[0] = first;
        doc.insert(QStringLiteral("shots"), shots);
        source.insert(QStringLiteral("document"), doc);

        // F6: Undefined and non-finite numbers must fail cleanly instead of becoming JSON null.
        const auto undefPatch = patchShot(source, shotId, QStringLiteral("location_id"), QJsonValue::Undefined);
        QVERIFY(!undefPatch.ok());
        QVERIFY(!undefPatch.error.isEmpty());

        const auto nanPatch = patchShot(source, shotId, QStringLiteral("location_id"),
                                        QJsonValue(std::numeric_limits<double>::quiet_NaN()));
        QVERIFY(!nanPatch.ok());

        const auto infPatch = patchShot(source, shotId, QStringLiteral("duration_seconds"),
                                        QJsonValue(std::numeric_limits<double>::infinity()));
        QVERIFY(!infPatch.ok());

        // Explicit JSON null still clears a nullable field.
        const auto nullPatch = patchShot(source, shotId, QStringLiteral("location_id"), QJsonValue::Null);
        QVERIFY2(nullPatch.ok(), qPrintable(nullPatch.error));
        QVERIFY(shot(nullPatch.resource).value(u"location_id").isNull());

        // StoryWorkspace::patchShot and editStoryboard also reject Undefined and non-finite values cleanly.
        FakeStoryController controller(source);
        StoryWorkspace workspace;
        workspace.setController(&controller);
        QVERIFY(!workspace.patchShot(shotId, QStringLiteral("location_id"), QJsonValue::Undefined));
        QCOMPARE(shot(workspace.activeResourceJson()).value(u"location_id").toString(), entityId);
        QVERIFY(!workspace.patchShot(shotId, QStringLiteral("duration_seconds"),
                                     QJsonValue(std::numeric_limits<double>::quiet_NaN())));
        QCOMPARE(shot(workspace.activeResourceJson()).value(u"location_id").toString(), entityId);
        QVERIFY(!workspace.editStoryboard(
            QStringLiteral("patchShotField"),
            QJsonObject{{QStringLiteral("shotId"), shotId},
                        {QStringLiteral("field"), QStringLiteral("duration_seconds")},
                        {QStringLiteral("value"), std::numeric_limits<double>::quiet_NaN()}}));
        QCOMPARE(shot(workspace.activeResourceJson()).value(u"location_id").toString(), entityId);
    }
    void documentEditorCloseProtectionTracksPendingMarkdownStates() {
        QQmlEngine engine;
        AsyncStoryController controller(board());
        QQmlComponent component(&engine);
        component.setData(R"(
            import QtQuick
            import NodeTool.Storyboard
            StoryboardDocumentEditor { width: 960; height: 720 }
        )", QUrl());
        QVERIFY2(component.isReady(), qPrintable(component.errorString()));
        QScopedPointer<QObject> editor(component.createWithInitialProperties({
            {QStringLiteral("controller"), QVariant::fromValue(&controller)},
        }));
        QVERIFY2(editor != nullptr, qPrintable(component.errorString()));

        auto* workspace = editor->property("workspace").value<StoryWorkspace*>();
        QVERIFY(workspace != nullptr);
        auto* draft = workspace->textDraft();
        QVERIFY(draft != nullptr);

        // Clean initially.
        QVERIFY(!editor->property("hasPendingEdits").toBool());
        QVERIFY(!workspace->hasUnsavedChanges());
        QVERIFY(!workspace->dirty());

        // Dirty Markdown sets hasPendingEdits / hasUnsavedChanges while preserving workspace.dirty() == false.
        const QString dirtyMd = draft->markdown() + QStringLiteral("\n### Unapplied shot {#u1}\nWind blows.\n");
        draft->setMarkdown(dirtyMd);
        QVERIFY(draft->parseNow());
        QCOMPARE(draft->stateName(), QStringLiteral("dirty"));
        QVERIFY(editor->property("hasPendingEdits").toBool());
        QVERIFY(workspace->hasUnsavedChanges());
        QVERIFY(!workspace->dirty());

        // Invalid Markdown keeps close protection active and savePendingEdits refuses to apply.
        draft->setMarkdown(dirtyMd + QStringLiteral("- **Duration:** invalid\n"));
        QVERIFY(!draft->parseNow());
        QCOMPARE(draft->stateName(), QStringLiteral("invalid"));
        QVERIFY(editor->property("hasPendingEdits").toBool());
        QVERIFY(workspace->hasUnsavedChanges());
        bool saved = true;
        QVERIFY(QMetaObject::invokeMethod(editor.get(), "savePendingEdits", Qt::DirectConnection, Q_RETURN_ARG(bool, saved)));
        QVERIFY(!saved);
        QCOMPARE(controller.saveStarts, 0);

        // Conflict keeps close protection active and savePendingEdits refuses to overwrite.
        draft->setMarkdown(dirtyMd);
        QVERIFY(draft->parseNow());
        QJsonObject concurrent = board();
        auto concDoc = concurrent.value(u"document").toObject();
        concDoc.insert(QStringLiteral("brief"), QStringLiteral("External change"));
        concurrent.insert(QStringLiteral("document"), concDoc);
        controller.applyExternal(concurrent);
        QCOMPARE(draft->stateName(), QStringLiteral("conflict"));
        QVERIFY(editor->property("hasPendingEdits").toBool());
        QVERIFY(workspace->hasUnsavedChanges());
        QVERIFY(QMetaObject::invokeMethod(editor.get(), "savePendingEdits", Qt::DirectConnection, Q_RETURN_ARG(bool, saved)));
        QVERIFY(!saved);
        QCOMPARE(controller.saveStarts, 0);

        // Reload, edit, fail save -> SaveFailed keeps close protection active; retry via savePendingEdits succeeds.
        draft->reloadFromWorkspace();
        QVERIFY(!editor->property("hasPendingEdits").toBool());
        const QString validMd = draft->markdown() + QStringLiteral("\n### Saved shot {#u2}\nLights dim.\n");
        draft->setMarkdown(validMd);
        QVERIFY(draft->parseNow());
        controller.failStart = true;
        QVERIFY(QMetaObject::invokeMethod(editor.get(), "savePendingEdits", Qt::DirectConnection, Q_RETURN_ARG(bool, saved)));
        QVERIFY(!saved);
        QCOMPARE(draft->stateName(), QStringLiteral("saveFailed"));
        QVERIFY(editor->property("hasPendingEdits").toBool());
        QVERIFY(workspace->hasUnsavedChanges());
        QVERIFY(workspace->dirty());

        controller.failStart = false;
        QVERIFY(QMetaObject::invokeMethod(editor.get(), "savePendingEdits", Qt::DirectConnection, Q_RETURN_ARG(bool, saved)));
        QVERIFY(saved);
        QCOMPARE(draft->stateName(), QStringLiteral("clean"));
        QVERIFY(!editor->property("hasPendingEdits").toBool());
        QVERIFY(!workspace->hasUnsavedChanges());
        QVERIFY(!workspace->dirty());
    }
    void textDraftPreservesDirtyMarkdownAcrossDocumentSwitches() {
        QJsonObject boardA = board();
        boardA.insert(QStringLiteral("id"), QStringLiteral("board-a"));
        QJsonObject boardB = board();
        boardB.insert(QStringLiteral("id"), QStringLiteral("board-b"));
        auto docB = boardB.value(u"document").toObject();
        auto shotsB = docB.value(u"shots").toArray();
        auto shotB0 = shotsB.at(0).toObject();
        shotB0.insert(QStringLiteral("action"), QStringLiteral("Board B action"));
        shotsB[0] = shotB0;
        docB.insert(QStringLiteral("shots"), shotsB);
        boardB.insert(QStringLiteral("document"), docB);

        AsyncStoryController controller(boardA);
        StoryWorkspace workspace;
        workspace.setController(&controller);
        auto* draft = workspace.textDraft();
        QVERIFY(draft != nullptr);

        // Edit A without applying.
        const QString dirtyA = draft->markdown() + QStringLiteral("\n### Draft on A {#a2}\nKeep me.\n");
        draft->setMarkdown(dirtyA);
        QVERIFY(draft->parseNow());
        QCOMPARE(draft->stateName(), QStringLiteral("dirty"));

        // Switch to B: B loads clean, while A's draft stays parked and close-protected.
        controller.applyExternal(boardB);
        QCOMPARE(draft->stateName(), QStringLiteral("clean"));
        QVERIFY(draft->markdown().contains(QStringLiteral("Board B action")));
        QVERIFY(workspace.hasPendingTextDraft());

        // Return to unchanged A: A's dirty Markdown is restored and can still apply cleanly.
        controller.applyExternal(boardA);
        QCOMPARE(draft->markdown(), dirtyA);
        QCOMPARE(draft->stateName(), QStringLiteral("dirty"));
        QVERIFY(draft->canApply());

        // Switch to B, then return to an externally modified A -> restored in Conflict state.
        controller.applyExternal(boardB);
        QJsonObject modifiedA = boardA;
        auto modDocA = modifiedA.value(u"document").toObject();
        modDocA.insert(QStringLiteral("brief"), QStringLiteral("Remote A update"));
        modifiedA.insert(QStringLiteral("document"), modDocA);
        controller.applyExternal(modifiedA);
        QCOMPARE(draft->markdown(), dirtyA);
        QCOMPARE(draft->stateName(), QStringLiteral("conflict"));
        QVERIFY(!draft->apply());

        // Reload clears the conflict and parked draft.
        draft->reloadFromWorkspace();
        QCOMPARE(draft->stateName(), QStringLiteral("clean"));
        QVERIFY(!workspace.hasPendingTextDraft());
    }
    void saveFailedEditBackToConfirmedDoesNotDesyncWorkspace() {
        AsyncStoryController controller(board());
        StoryWorkspace workspace;
        workspace.setController(&controller);
        auto* draft = workspace.textDraft();
        QVERIFY(draft != nullptr);

        const QString confirmedA = draft->markdown();
        const QString editedB = confirmedA + QStringLiteral("\n### Unsaved B {#b1}\nWorkspace accepted B.\n");
        draft->setMarkdown(editedB);
        QVERIFY(draft->parseNow());

        // Workspace accepts B, persistence fails -> SaveFailed.
        controller.failStart = true;
        QVERIFY(!draft->apply());
        QCOMPARE(draft->stateName(), QStringLiteral("saveFailed"));
        QVERIFY(draft->canRetrySave());
        QCOMPARE(workspace.activeResourceJson().value(u"document").toObject().value(u"shots").toArray().size(), 2);

        // Editing text back to A must NOT clear m_mutationAccepted or transition to Clean.
        draft->setMarkdown(confirmedA);
        QCOMPARE(draft->stateName(), QStringLiteral("dirty"));
        QVERIFY(draft->dirty());
        QVERIFY(draft->canApply());
        QVERIFY(!draft->canRetrySave());
        QCOMPARE(workspace.activeResourceJson().value(u"document").toObject().value(u"shots").toArray().size(), 2);

        // Applying A restores workspace to A and returns to Clean without desync.
        controller.failStart = false;
        QVERIFY(draft->apply());
        QCOMPARE(draft->stateName(), QStringLiteral("clean"));
        QVERIFY(!draft->dirty());
        QVERIFY(!workspace.dirty());
        QCOMPARE(workspace.activeResourceJson().value(u"document").toObject().value(u"shots").toArray().size(), 1);
    }
    void roundedJsInt64EditRestoresExactProjectionAndConfirmsSave() {
        const QByteArray originalBytes =
            R"({"shots":[{"id":"123456789abc123456789abc12345678","action":"Open"}],"style":"Old","extension":{"seed":9007199254740993}})";
        const QJsonObject initial{
            {QStringLiteral("id"), QStringLiteral("board")},
            {QStringLiteral("name"), QStringLiteral("Board")},
            {QStringLiteral("updatedAt"), QStringLiteral("rev1")},
            {QStringLiteral("document"), QJsonDocument::fromJson(originalBytes).object()},
        };
        QCOMPARE(initial.value(u"document").toObject().value(u"extension").toObject().value(u"seed").toInteger(),
                 qint64(9007199254740993LL));

        ExactIntStoryController controller(initial, originalBytes);
        StoryWorkspace workspace;
        workspace.setController(&controller);

        // Simulate QML JS rounding 9007199254740993 -> 9007199254740992.0 on edit.
        auto makeJsRounded = [&](const QString& style) {
            QJsonObject edited = initial;
            QJsonObject doc = initial.value(u"document").toObject();
            doc.insert(QStringLiteral("style"), style);
            doc.insert(QStringLiteral("extension"), QJsonObject{{QStringLiteral("seed"), 9007199254740992.0}});
            edited.insert(QStringLiteral("document"), doc);
            return edited;
        };

        QVERIFY(workspace.replaceResource(makeJsRounded(QStringLiteral("New"))));
        QVERIFY(workspace.dirty());
        QCOMPARE(workspace.activeResourceJson()
                     .value(u"document").toObject()
                     .value(u"extension").toObject()
                     .value(u"seed").toInteger(),
                 qint64(9007199254740993LL));

        // Reverting in JS (still carrying the rounded double) must clear dirty().
        QVERIFY(workspace.replaceResource(makeJsRounded(QStringLiteral("Old"))));
        QVERIFY(!workspace.dirty());

        // Re-applying the rounded JS edit and saving must confirm cleanly in observe().
        QVERIFY(workspace.replaceResource(makeJsRounded(QStringLiteral("New"))));
        QVERIFY(workspace.dirty());
        QSignalSpy saveSpy(&workspace, &StoryWorkspace::saveFinished);
        QVERIFY(workspace.save());
        QCOMPARE(controller.saveCount, 1);
        QCOMPARE(saveSpy.count(), 1);
        QCOMPARE(saveSpy.first().at(0).toBool(), true);
        QCOMPARE(saveSpy.first().at(1).toString(), QString());
        QVERIFY(workspace.error().isEmpty());
        QVERIFY(!workspace.dirty());
        QCOMPARE(controller.m_documentBytes, QByteArray(originalBytes).replace("Old", "New"));
    }
};
QTEST_MAIN(StoryDraftTest)
#include "tst_storydrafts.moc"
