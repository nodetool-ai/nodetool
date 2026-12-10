// NodeMenu.qml on its own: a fixture NodeCatalog and a PackSetup, no
// EditorWindow, graph runner, QtNodes or media. The executable links only the
// interface library and the QML module.
#include "interfaces/NodeCatalog.h"
#include "server/PackSetup.h"

#include <QDir>
#include <QJsonArray>
#include <QJsonObject>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickView>
#include <QSettings>
#include <QSignalSpy>
#include <QtTest>
#include <QtQml/QQmlExtensionPlugin>

Q_IMPORT_QML_PLUGIN(NodeTool_NodeEditorPlugin)

using nodetool::node_editor::NodeCatalog;
using nodetool::node_editor::PackSetup;

namespace {

QVariantMap fixtureNode(const QString &type, const QString &label, const QString &ns, const QString &description) {
    return {{"type", type}, {"label", label}, {"namespace", ns}, {"categories", QStringList{}},
            {"description", description}, {"deprecated", false}, {"inputTypes", QStringList{}},
            {"outputTypes", QStringList{"str"}}, {"provider", ""}, {"providerName", ""}, {"keyGate", ""},
            {"icon", "str"}, {"color", "#888888"}};
}

QJsonObject richMeta(const QString &type, const QString &title, const QString &description,
                     const QJsonArray &properties, const QJsonArray &outputs) {
    return QJsonObject{
        {"node_type", type},
        {"title", title},
        {"namespace", type.section('.', 0, -2)},
        {"description", description},
        {"properties", properties},
        {"outputs", outputs},
    };
}

QJsonObject propSlot(const QString &name, const QString &type, const QString &desc = {}) {
    return QJsonObject{{"name", name}, {"type", QJsonObject{{"type", type}}}, {"description", desc}};
}

QJsonObject outSlot(const QString &name, const QString &type) {
    return QJsonObject{{"name", name}, {"type", QJsonObject{{"type", type}}}};
}

QQuickItem *findVisual(QQuickItem *root, const QString &name) {
    if (!root) {
        return nullptr;
    }
    if (root->objectName() == name) {
        return root;
    }
    for (auto *child : root->childItems()) {
        if (auto *found = findVisual(child, name)) {
            return found;
        }
    }
    return nullptr;
}

void clickItem(QQuickView &view, QQuickItem *item) {
    QVERIFY(item);
    QTest::qWait(40);
    const auto center = item->mapToScene(QPointF(item->width() / 2.0, item->height() / 2.0)).toPoint();
    QTest::mouseClick(&view, Qt::LeftButton, Qt::NoModifier, center);
}

void captureMenu(QQuickView &view, const QString &name) {
    const auto dir = qEnvironmentVariable("NODETOOL_NODE_MENU_CAPTURE_DIR");
    if (dir.isEmpty()) {
        return;
    }
    QDir().mkpath(dir);
    auto *theme = view.engine()->singletonInstance<QObject *>("NodeTool.UiPrimitives", "Theme");
    QVERIFY(theme);
    theme->setProperty("preference", 2);  // Theme.Dark
    QTest::qWait(120);
    QVERIFY(view.grabWindow().save(QDir(dir).filePath(name + "-dark.png")));
    theme->setProperty("preference", 3);  // Theme.Light
    QTest::qWait(120);
    QVERIFY(view.grabWindow().save(QDir(dir).filePath(name + "-light.png")));
    theme->setProperty("preference", 2);
}

QStringList visibleTypes(QQuickItem *menu) {
    QStringList types;
    for (const auto &value : menu->property("visibleNodes").toList()) {
        types.append(value.toMap().value("type").toString());
    }
    return types;
}

}  // namespace

class NodeMenuComponentTest : public QObject {
    Q_OBJECT
private slots:
    void initTestCase() {
        QCoreApplication::setOrganizationName("NodeToolTests");
        QCoreApplication::setApplicationName("node-menu-component");
        QSettings().clear();
    }

    void searchMovesHighlightAndAdds() {
        NodeCatalog catalog;
        catalog.setNodes({fixtureNode("text.Concat", "Concat Text", "nodetool.text", "Joins two strings."),
                          fixtureNode("text.Split", "Split Text", "nodetool.text", "Splits a string."),
                          fixtureNode("image.Resize", "Resize Image", "nodetool.image", "Scales an image.")});
        PackSetup packSetup;
        QSignalSpy added(&catalog, &NodeCatalog::addRequested);
        QSignalSpy closed(&catalog, &NodeCatalog::closeMenuRequested);

        QQuickView view;
        view.setInitialProperties({{"catalog", QVariant::fromValue(&catalog)},
                                   {"packSetup", QVariant::fromValue(&packSetup)}});
        view.setResizeMode(QQuickView::SizeRootObjectToView);
        view.setSource(QUrl("qrc:/qt/qml/NodeTool/NodeEditor/NodeMenu.qml"));
        QCOMPARE(view.status(), QQuickView::Ready);
        view.resize(980, 620);
        view.show();
        QVERIFY(QTest::qWaitForWindowExposed(&view));
        auto *menu = view.rootObject();
        QVERIFY(menu);
        QMetaObject::invokeMethod(menu, "reset");
        QMetaObject::invokeMethod(menu, "focusSearch");
        auto *search = menu->findChild<QQuickItem *>("nodeSearch");
        QVERIFY(search);
        QTRY_VERIFY(view.activeFocusItem());

        for (const char key : QByteArray("text")) {
            QTest::keyClick(&view, key);
        }
        QTRY_COMPARE(menu->property("query").toString(), QString("text"));
        const auto found = visibleTypes(menu);
        QCOMPARE(found.size(), 2);
        QVERIFY(found.contains("text.Concat"));
        QVERIFY(found.contains("text.Split"));

        QTest::keyClick(&view, Qt::Key_Down);
        QCOMPARE(menu->property("highlighted").toInt(), 0);
        QTest::keyClick(&view, Qt::Key_Down);
        QCOMPARE(menu->property("highlighted").toInt(), 1);
        QTest::keyClick(&view, Qt::Key_Return);
        QCOMPARE(added.size(), 1);
        QCOMPARE(added.first().first().toString(), found.at(1));

        // A read-only document takes no new nodes.
        catalog.setReadOnly(true);
        QTest::keyClick(&view, Qt::Key_Return);
        QCOMPARE(added.size(), 1);

        QTest::keyClick(&view, Qt::Key_Escape);
        QCOMPARE(closed.size(), 1);
    }

    void filterChipsAndRichInspectorWorkWithRealMetadata() {
        const QJsonArray metadata{
            richMeta("nodetool.image.TextToImage", "Text to Image",
                     "Generate an image from a text prompt.\nimage, generation, diffusion\nUse cases:\n- Create concept art and product stills\n- Prototype visual scenes from prompts",
                     {propSlot("prompt", "str"), propSlot("width", "int"), propSlot("height", "int"), propSlot("seed", "int")},
                     {outSlot("image", "image")}),
            richMeta("nodetool.image.Upscale", "Upscale",
                     "Increase image resolution with super-resolution models.\nimage, upscale, enhance\nUse cases:\n- Sharpen generated frames for print",
                     {propSlot("image", "image"), propSlot("scale", "float")},
                     {outSlot("image", "image")}),
            richMeta("nodetool.video.TextToVideo", "Text to Video",
                     "Generate a short video clip from a prompt.\nvideo, generation, motion",
                     {propSlot("prompt", "str"), propSlot("duration", "float")},
                     {outSlot("video", "video")}),
            richMeta("nodetool.audio.TextToSpeech", "Text to Speech",
                     "Synthesize natural voice audio from text.\naudio, speech, voice",
                     {propSlot("text", "str"), propSlot("voice", "str")},
                     {outSlot("audio", "audio")}),
            richMeta("nodetool.agents.Agent", "Agent",
                     "Run an autonomous tool-using agent.\nagent, llm, reasoning",
                     {propSlot("prompt", "str"), propSlot("system", "str")},
                     {outSlot("text", "str")}),
            richMeta("nodetool.code.Code", "Code",
                     "Execute JavaScript inside the sandbox.\ncode, script, javascript",
                     {propSlot("code", "str")},
                     {outSlot("output", "any")}),
            richMeta("fal.image.FluxPro", "Flux Pro",
                     "High-fidelity image generation on FAL.\nflux, photorealism, generation\nUse cases:\n- Studio product photography\n- Editorial illustrations",
                     {propSlot("prompt", "str"), propSlot("aspect_ratio", "str"), propSlot("guidance_scale", "float")},
                     {outSlot("image", "image"), outSlot("seed", "int")}),
            richMeta("openai.text.Chat", "OpenAI Chat",
                     "Generate a response using GPT models.\nllm, chat, openai",
                     {propSlot("prompt", "str"), propSlot("temperature", "float")},
                     {outSlot("text", "str")}),
            richMeta("anthropic.text.Claude", "Claude",
                     "Reason and write with Anthropic Claude models.\nllm, claude, reasoning",
                     {propSlot("prompt", "str")},
                     {outSlot("text", "str")}),
            richMeta("elevenlabs.audio.Voice", "ElevenLabs Voice",
                     "Expressive neural speech synthesis.\nvoice, tts, audio",
                     {propSlot("text", "str")},
                     {outSlot("audio", "audio")}),
            richMeta("nodetool.constant.String", "String", "A static text value.", {}, {outSlot("output", "str")}),
            richMeta("nodetool.constant.Image", "Image", "A static image value.", {}, {outSlot("output", "image")}),
            richMeta("nodetool.constant.Bool", "Bool", "A boolean value.", {}, {outSlot("output", "bool")}),
        };

        NodeCatalog catalog;
        catalog.setNodes(NodeCatalog::entriesFromMetadata(metadata));
        catalog.setFavorites({"fal.image.FluxPro", "openai.text.Chat"});
        catalog.setRecent({"anthropic.text.Claude", "elevenlabs.audio.Voice"});
        PackSetup packSetup;
        packSetup.setAllCategories(true);

        QQuickView view;
        view.setInitialProperties({{"catalog", QVariant::fromValue(&catalog)},
                                   {"packSetup", QVariant::fromValue(&packSetup)}});
        view.setResizeMode(QQuickView::SizeRootObjectToView);
        view.setSource(QUrl("qrc:/qt/qml/NodeTool/NodeEditor/NodeMenu.qml"));
        QCOMPARE(view.status(), QQuickView::Ready);
        view.resize(980, 620);
        view.show();
        QVERIFY(QTest::qWaitForWindowExposed(&view));
        auto *menu = view.rootObject();
        QVERIFY(menu);
        QMetaObject::invokeMethod(menu, "reset");
        QTRY_VERIFY(menu->property("homeLayout").toBool());
        captureMenu(view, "rich-home");

        // API quick filter leaves Home and keeps only API provider nodes.
        clickItem(view, menu->findChild<QQuickItem *>("node-menu-filter-api"));
        QTRY_VERIFY(!menu->property("homeLayout").toBool());
        const auto apiNodes = visibleTypes(menu);
        QCOMPARE(apiNodes.size(), 4);
        QVERIFY(apiNodes.contains("fal.image.FluxPro"));
        QVERIFY(apiNodes.contains("openai.text.Chat"));
        QVERIFY(apiNodes.contains("anthropic.text.Claude"));
        QVERIFY(apiNodes.contains("elevenlabs.audio.Voice"));

        // Combining API + Image output chip narrows down to FluxPro and populates rich inspector.
        clickItem(view, menu->findChild<QQuickItem *>("node-menu-filter-type-image"));
        QTRY_COMPARE(visibleTypes(menu), QStringList{"fal.image.FluxPro"});
        auto *desc = menu->findChild<QQuickItem *>("node-menu-info-description");
        QVERIFY(desc);
        QCOMPARE(desc->property("text").toString(), QString("High-fidelity image generation on FAL."));
        QVERIFY(menu->findChild<QQuickItem *>("node-menu-info-inputs")->isVisible());
        QVERIFY(menu->findChild<QQuickItem *>("node-menu-info-outputs")->isVisible());
        captureMenu(view, "rich-filtered-inspector");

        // Clicking a tag pill in the inspector searches for that tag.
        clickItem(view, findVisual(menu, "node-menu-filter-api"));
        clickItem(view, findVisual(menu, "node-menu-filter-type-image"));
        QTRY_VERIFY(findVisual(menu, "node-menu-namespace-fal") != nullptr);
        clickItem(view, findVisual(menu, "node-menu-namespace-fal"));
        QTRY_COMPARE(visibleTypes(menu), QStringList{"fal.image.FluxPro"});
        QTRY_VERIFY(findVisual(menu, "node-menu-info-tag-generation") != nullptr);
        clickItem(view, findVisual(menu, "node-menu-info-tag-generation"));
        QTRY_COMPARE(menu->property("query").toString(), QString("generation"));
        // Clear search button resets query.
        clickItem(view, findVisual(menu, "node-menu-search-clear"));
        QTRY_COMPARE(menu->property("query").toString(), QString(""));
    }
};

QTEST_MAIN(NodeMenuComponentTest)
#include "NodeMenuComponentTest.moc"
