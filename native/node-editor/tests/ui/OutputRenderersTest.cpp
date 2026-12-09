// The output renderers web cards show and the native card bodies now match:
// the agent status row, JSON colors and the Copy action in
// RichOutput.qml, and the image grid's hover actions, selection, comparison
// and batch download in MediaGallery.qml. Each QML file loads on its own with
// a MediaResolver, as MediaUiTest does.
#include "media/MediaResolver.h"
#include "media/Model3DView.h"
#include "media/VideoFrameView.h"
#include "properties/CodeHighlighter.h"
#include "run/RunOutputModel.h"
#include <QApplication>
#include <QBuffer>
#include <QClipboard>
#include <QDir>
#include <QFile>
#include <QImage>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickTextDocument>
#include <QTextBlock>
#include <QTextDocument>
#include <QTextLayout>
#include <QQuickWindow>
#include <QTemporaryDir>
#include <QtTest>
#include <array>
#include <cstring>
#include <memory>

using nodetool::node_editor::MediaResolver;
using nodetool::node_editor::RunOutputModel;

class OutputRenderersTest final : public QObject {
  Q_OBJECT
  static QQuickItem *findItem(QQuickItem *item, const QString &name, bool visibleOnly = true) {
    if (!item) { return nullptr; }
    if (item->objectName() == name && (!visibleOnly || item->isVisible())) { return item; }
    for (auto *child : item->childItems()) { if (auto *found = findItem(child, name, visibleOnly)) { return found; } }
    return nullptr;
  }
  static QVariantMap entry(const QJsonValue &value) {
    RunOutputModel model;
    model.beginRun("job");
    model.ingest("job", {{"type", "output_update"}, {"job_id", "job"}, {"node_id", "node"}, {"output_name", "output"}, {"value", value}});
    return model.entries().last().toMap();
  }
  static QString pngLocator(QColor color, QByteArray *bytes = nullptr) {
    QImage image(8, 8, QImage::Format_ARGB32);
    image.fill(color);
    QByteArray png;
    QBuffer buffer(&png);
    buffer.open(QIODevice::WriteOnly);
    image.save(&buffer, "PNG");
    if (bytes) { *bytes = png; }
    return "data:image/png;base64," + QString::fromLatin1(png.toBase64());
  }
  // NODETOOL_MEDIA_CAPTURE_DIR keeps a capture for review, as MediaUiTest does.
  static void capture(QQuickWindow &window, const QString &name) {
    const auto directory = qEnvironmentVariable("NODETOOL_MEDIA_CAPTURE_DIR");
    if (directory.isEmpty()) { return; }
    QTest::qWait(50);
    QVERIFY(QDir().mkpath(directory) && window.grabWindow().save(QDir(directory).filePath(name)));
  }
  static void click(QObject *button) { QVERIFY(button); QVERIFY(QMetaObject::invokeMethod(button, "clicked")); }
  static QByteArray makeCubeGlb() {
    const std::array<float, 24> positions = {
      -1.0f, -1.0f, -1.0f,  1.0f, -1.0f, -1.0f,  1.0f,  1.0f, -1.0f, -1.0f,  1.0f, -1.0f,
      -1.0f, -1.0f,  1.0f,  1.0f, -1.0f,  1.0f,  1.0f,  1.0f,  1.0f, -1.0f,  1.0f,  1.0f
    };
    const std::array<quint16, 36> indices = {
      4, 5, 6, 4, 6, 7,  1, 0, 3, 1, 3, 2,
      0, 4, 7, 0, 7, 3,  5, 1, 2, 5, 2, 6,
      3, 7, 6, 3, 6, 2,  0, 1, 5, 0, 5, 4
    };
    QByteArray bin;
    bin.append(reinterpret_cast<const char *>(positions.data()), static_cast<qsizetype>(sizeof(positions)));
    bin.append(reinterpret_cast<const char *>(indices.data()), static_cast<qsizetype>(sizeof(indices)));
    while (bin.size() % 4 != 0) { bin.append('\0'); }
    QByteArray json = QByteArray(
      R"({"asset":{"version":"2.0"},"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0}],"meshes":[{"primitives":[{"attributes":{"POSITION":0},"indices":1}]}],"buffers":[{"byteLength":168}],"bufferViews":[{"buffer":0,"byteOffset":0,"byteLength":96},{"buffer":0,"byteOffset":96,"byteLength":72}],"accessors":[{"bufferView":0,"componentType":5126,"count":8,"type":"VEC3"},{"bufferView":1,"componentType":5123,"count":36,"type":"SCALAR"}]})");
    while (json.size() % 4 != 0) { json.append(' '); }
    auto appendU32 = [](QByteArray &out, quint32 value) {
      out.append(reinterpret_cast<const char *>(&value), 4);
    };
    QByteArray glb;
    const quint32 total = 12 + 8 + static_cast<quint32>(json.size()) + 8 + static_cast<quint32>(bin.size());
    glb.append("glTF", 4);
    appendU32(glb, 2);
    appendU32(glb, total);
    appendU32(glb, static_cast<quint32>(json.size()));
    glb.append("JSON", 4);
    glb.append(json);
    appendU32(glb, static_cast<quint32>(bin.size()));
    glb.append("BIN\0", 4);
    glb.append(bin);
    return glb;
  }

private slots:
  void runOutputCarriesAgentStatus() {
    const auto status = entry(QJsonObject{{"type", "chunk"}, {"content_type", "agent_status"}, {"content", "Breaking the task down"},
                                          {"content_metadata", QJsonObject{{"kind", "planning"}, {"phase", "outline"}}}});
    QCOMPARE(status.value("renderer").toString(), QString("agent_status"));
    QCOMPARE(status.value("statusKind").toString(), QString("planning"));
    QCOMPARE(status.value("statusLabel").toString(), QString("outline"));
    QCOMPARE(status.value("statusSeverity").toString(), QString("info"));
    QCOMPARE(status.value("text").toString(), QString("Breaking the task down"));
    const auto warning = entry(QJsonObject{{"type", "chunk"}, {"content_type", "agent_status"}, {"content", "Slow tool"},
                                           {"content_metadata", QJsonObject{{"kind", "tool_call"}, {"severity", "warning"}}}});
    QCOMPARE(warning.value("statusLabel").toString(), QString("tool"));
    QCOMPARE(warning.value("statusSeverity").toString(), QString("warning"));
  }

  void richOutputDrawsStatusAndCopy() {
    MediaResolver resolver;
    QQmlEngine engine;
    QQuickWindow surface;
    surface.resize(480, 600);
    QQmlComponent component(&engine, QUrl("qrc:/qt/qml/NodeTool/NodeEditor/RichOutput.qml"));
    QVERIFY2(component.isReady(), qPrintable(component.errorString()));
    auto load = [&](const QVariantMap &model) {
      std::unique_ptr<QObject> output(component.createWithInitialProperties({{"modelData", model}, {"resolver", QVariant::fromValue<QObject *>(&resolver)}}));
      auto *item = qobject_cast<QQuickItem *>(output.get());
      if (item) { item->setParentItem(surface.contentItem()); item->setWidth(surface.width()); }
      return output;
    };
    surface.show();

    auto status = load(entry(QJsonObject{{"type", "chunk"}, {"content_type", "agent_status"}, {"content", "Running search"},
                                         {"content_metadata", QJsonObject{{"kind", "tool_call"}, {"name", "web_search"}}}}));
    auto *statusRoot = qobject_cast<QQuickItem *>(status.get());
    QVERIFY(findItem(statusRoot, "output-agent-status"));
    QCOMPARE(findItem(statusRoot, "output-agent-status-label")->property("text").toString(), QString("WEB_SEARCH"));
    QCOMPARE(findItem(statusRoot, "output-agent-status-text")->property("text").toString(), QString("Running search"));
    QCOMPARE(findItem(statusRoot, "output-agent-status-icon")->property("name").toString(), QString("wrench"));
    QVERIFY(!findItem(statusRoot, "run-output-text"));
    QVERIFY2(!findItem(statusRoot, "output-copy"), "Agent status has no Copy action, as on the web");

    auto json = load(entry(QJsonObject{{"type", "json"}, {"data", QJsonObject{{"answer", 42}}}}));
    auto *jsonRoot = qobject_cast<QQuickItem *>(json.get());
    QVERIFY(findItem(jsonRoot, "output-json-syntax", false));
    auto *jsonText = findItem(jsonRoot, "run-output-text");
    QVERIFY(jsonText);
    auto *document = jsonText->property("textDocument").value<QQuickTextDocument *>();
    QVERIFY(document);
    bool colored = false;
    for (auto block = document->textDocument()->begin(); block.isValid(); block = block.next()) {
      if (!block.layout()->formats().isEmpty()) { colored = true; }
    }
    QVERIFY2(colored, "JSON tokens are colored");
    auto *copy = findItem(jsonRoot, "output-copy", false);
    QVERIFY(copy);
    click(copy);
    QCOMPARE(QGuiApplication::clipboard()->text(), entry(QJsonObject{{"type", "json"}, {"data", QJsonObject{{"answer", 42}}}}).value("text").toString());
    QCOMPARE(json->property("copyStatus").toString(), QString("Copied!"));
    QVERIFY(QGuiApplication::clipboard()->text().contains("\"answer\": 42"));
  }

  void galleryHoverSelectionCompareAndBatchDownload() {
    QByteArray redBytes, greenBytes, blueBytes;
    const QVariantList items{
      QVariantMap{{"kind", "image"}, {"locator", pngLocator(Qt::red, &redBytes)}, {"itemKey", "red"}, {"filename", "red.png"}},
      QVariantMap{{"kind", "image"}, {"locator", pngLocator(Qt::green, &greenBytes)}, {"itemKey", "green"}, {"filename", "green.png"}},
      QVariantMap{{"kind", "image"}, {"locator", pngLocator(Qt::blue, &blueBytes)}, {"itemKey", "blue"}, {"filename", "blue.png"}}};
    MediaResolver resolver;
    QQmlEngine engine;
    QQmlComponent component(&engine, QUrl("qrc:/qt/qml/NodeTool/NodeEditor/MediaGallery.qml"));
    QVERIFY2(component.isReady(), qPrintable(component.errorString()));
    std::unique_ptr<QObject> gallery(component.createWithInitialProperties({{"resolver", QVariant::fromValue<QObject *>(&resolver)}, {"items", items}, {"scopeKey", "grid-test"}}));
    QVERIFY2(gallery, qPrintable(component.errorString()));
    QQuickWindow surface;
    surface.resize(600, 600);
    auto *root = qobject_cast<QQuickItem *>(gallery.get());
    root->setParentItem(surface.contentItem());
    root->setSize(surface.size());
    surface.show();

    // Hovering an image tile shows its Copy, Download and Open actions.
    QQuickItem *tile = nullptr;
    QTRY_VERIFY((tile = findItem(root, "gallery-tile-0")));
    QTRY_VERIFY(findItem(tile, "preview-image", false) && findItem(tile, "preview-image", false)->property("status").toInt() == 1);
    QVERIFY(!findItem(tile, "gallery-tile-actions"));
    QTest::mouseMove(&surface, tile->mapToScene(QPointF(tile->width() / 2, tile->height() / 2)).toPoint());
    QTRY_VERIFY(findItem(tile, "gallery-tile-actions"));
    capture(surface, "gallery-hover.png");
    QVERIFY(findItem(tile, "gallery-tile-copy"));
    click(findItem(tile, "gallery-tile-copy"));
    QTRY_VERIFY(!QGuiApplication::clipboard()->image().isNull());
    QCOMPARE(QGuiApplication::clipboard()->image().pixelColor(0, 0), QColor(Qt::red));

    // Select mode: checked tiles, the count, Compare for exactly two images.
    QVERIFY(!findItem(root, "gallery-compare"));
    click(findItem(root, "gallery-select"));
    QVERIFY(root->property("selectionMode").toBool());
    QTRY_VERIFY(!findItem(tile, "gallery-tile-actions"));
    QVERIFY(findItem(tile, "gallery-tile-check"));
    QVERIFY(QMetaObject::invokeMethod(tile, "press"));
    QVERIFY(findItem(root, "gallery-compare"));
    QVERIFY(!findItem(root, "gallery-compare")->isEnabled());
    QQuickItem *second = findItem(root, "gallery-tile-1");
    QVERIFY(second);
    second->forceActiveFocus();
    QTest::keyClick(&surface, Qt::Key_Space);
    QCOMPARE(root->property("selectedKeys").toStringList(), QStringList({"red", "green"}));
    QCOMPARE(findItem(root, "gallery-selected-count")->property("text").toString(), QString("2 selected"));
    capture(surface, "gallery-selection.png");
    QVERIFY(findItem(root, "gallery-compare")->isEnabled());
    click(findItem(root, "gallery-compare"));
    QTRY_VERIFY(findItem(root, "gallery-compare-view"));
    QVERIFY(findItem(root, "output-comparison"));
    QVERIFY(!findItem(root, "gallery-tile-0"));
    click(findItem(root, "gallery-close-compare"));
    QTRY_VERIFY(findItem(root, "gallery-tile-0"));

    // Download writes every selected output into the chosen folder.
    QTemporaryDir directory;
    QVERIFY(directory.isValid());
    QVERIFY(QMetaObject::invokeMethod(root, "downloadSelected", Q_ARG(QVariant, QUrl::fromLocalFile(directory.path()))));
    QTRY_COMPARE(findItem(root, "gallery-batch-status")->property("text").toString(), QString("Saved 2 files"));
    QFile red(directory.filePath("1-red.png")), green(directory.filePath("2-green.png"));
    QVERIFY(red.open(QIODevice::ReadOnly));
    QCOMPARE(red.readAll(), redBytes);
    QVERIFY(green.open(QIODevice::ReadOnly));
    QCOMPARE(green.readAll(), greenBytes);
    QCOMPARE(QDir(directory.path()).entryList(QDir::Files).size(), 2);

    click(findItem(root, "gallery-clear-selection"));
    QVERIFY(root->property("selectedKeys").toStringList().isEmpty());
    QVERIFY(!findItem(tile, "gallery-tile-check")->property("checked").toBool());
    // New items leave select mode, as the web grid does when the image count changes.
    QVERIFY(QMetaObject::invokeMethod(tile, "press"));
    QVERIFY(gallery->setProperty("items", items.mid(0, 2)));
    QVERIFY(!root->property("selectionMode").toBool());
    QVERIFY(root->property("selectedKeys").toStringList().isEmpty());
  }

  void missingOutputRenderersRenderAndInteract() {
    MediaResolver resolver;
    QQmlEngine engine;
    QQuickWindow surface;
    surface.resize(520, 420);
    surface.setColor(QColor("#121418"));
    QQmlComponent component(&engine, QUrl("qrc:/qt/qml/NodeTool/NodeEditor/RichOutput.qml"));
    QVERIFY2(component.isReady(), qPrintable(component.errorString()));
    auto load = [&](const QVariantMap &model) {
      std::unique_ptr<QObject> output(component.createWithInitialProperties({{"modelData", model}, {"resolver", QVariant::fromValue<QObject *>(&resolver)}}));
      auto *item = qobject_cast<QQuickItem *>(output.get());
      if (item) { item->setParentItem(surface.contentItem()); item->setWidth(surface.width() - 16); item->setX(8); item->setY(8); }
      return output;
    };
    surface.show();

    // 1. 3D model (binary GLB cube)
    {
      const QString glbUri = QStringLiteral("data:model/gltf-binary;base64,") + QString::fromLatin1(makeCubeGlb().toBase64());
      auto item = load(entry(QJsonObject{{"type", "model_3d"}, {"filename", "cube.glb"}, {"uri", glbUri}}));
      auto *root = qobject_cast<QQuickItem *>(item.get());
      QTRY_VERIFY(findItem(root, "output-model3d") != nullptr);
      auto *viewport = findItem(root, "output-model3d");
      QTRY_COMPARE(viewport->property("status").toString(), QString("ready"));
      QCOMPARE(viewport->property("triangleCount").toInt(), 12);
      QCOMPARE(viewport->property("vertexCount").toInt(), 8);
      const qreal initialYaw = viewport->property("yaw").toReal();
      QVERIFY(QMetaObject::invokeMethod(viewport, "orbit", Q_ARG(qreal, 40.0), Q_ARG(qreal, -20.0)));
      QVERIFY(viewport->property("yaw").toReal() != initialYaw);
      capture(surface, "model3d.png");
      click(findItem(root, "model3d-wireframe"));
      QCOMPARE(viewport->property("wireframe").toBool(), true);
      capture(surface, "model3d-wireframe.png");
    }

    // 2. Plotly chart (bar + line, then pie, plus Chart/Data toggle)
    {
      auto item = load(entry(QJsonObject{{"type", "plotly_config"},
        {"config", QJsonObject{
          {"data", QJsonArray{
            QJsonObject{{"type", "bar"}, {"name", "Actual"}, {"x", QJsonArray{"Q1", "Q2", "Q3", "Q4"}}, {"y", QJsonArray{12, 19, 15, 24}}},
            QJsonObject{{"type", "scatter"}, {"mode", "lines+markers"}, {"name", "Target"}, {"x", QJsonArray{"Q1", "Q2", "Q3", "Q4"}}, {"y", QJsonArray{14, 16, 18, 22}}}
          }},
          {"layout", QJsonObject{{"title", QJsonObject{{"text", "Quarterly Metrics"}}}}}
        }}}));
      auto *root = qobject_cast<QQuickItem *>(item.get());
      QTRY_VERIFY(findItem(root, "output-chart") != nullptr);
      auto *chart = findItem(root, "output-chart");
      QCOMPARE(chart->property("hasChart").toBool(), true);
      QCOMPARE(chart->property("chartTitle").toString(), QString("Quarterly Metrics"));
      capture(surface, "chart-bar-line.png");
      click(findItem(root, "chart-toggle-data"));
      QTRY_VERIFY(findItem(root, "chart-raw-data"));
    }
    {
      auto item = load(entry(QJsonObject{{"type", "plotly_config"},
        {"config", QJsonObject{
          {"data", QJsonArray{QJsonObject{{"type", "pie"}, {"labels", QJsonArray{"GPU", "CPU", "IO"}}, {"values", QJsonArray{60, 25, 15}}}}},
          {"layout", QJsonObject{{"title", "Time Breakdown"}}}
        }}}));
      auto *root = qobject_cast<QQuickItem *>(item.get());
      QTRY_VERIFY(findItem(root, "output-chart") != nullptr);
      auto *chart = findItem(root, "output-chart");
      QCOMPARE(chart->property("hasChart").toBool(), true);
      capture(surface, "chart-pie.png");
    }

    // 3. Document (inline Markdown + Source toggle + Copy, and PDF card)
    {
      auto item = load(entry(QJsonObject{{"type", "document"}, {"name", "summary.md"},
        {"text", "# Report\n\n- **Status**: Complete\n- `metrics`: 99.4%"}}));
      auto *root = qobject_cast<QQuickItem *>(item.get());
      QTRY_VERIFY(findItem(root, "output-document-text"));
      QCOMPARE(findItem(root, "output-document-title")->property("text").toString(), QString("summary.md"));
      capture(surface, "document-markdown.png");
      click(findItem(root, "document-toggle-source"));
      QCOMPARE(findItem(root, "document-toggle-source")->property("text").toString(), QString("Formatted"));
      click(findItem(root, "document-copy"));
      QVERIFY(QGuiApplication::clipboard()->text().contains("# Report"));
    }
    {
      auto item = load(entry(QJsonObject{{"type", "document"}, {"name", "manual.pdf"},
        {"data", QJsonArray{37, 80, 68, 70, 45, 49, 46, 55}}}));
      auto *root = qobject_cast<QQuickItem *>(item.get());
      QTRY_VERIFY(findItem(root, "output-document-binary"));
      capture(surface, "document-pdf.png");
    }

    // 4. Sketch (inline composited raster layers)
    {
      QImage bgLayer(64, 48, QImage::Format_ARGB32); bgLayer.fill(QColor("#2a4d8f"));
      QByteArray png; QBuffer buf(&png); buf.open(QIODevice::WriteOnly); bgLayer.save(&buf, "PNG");
      const QString dataUrl = QStringLiteral("data:image/png;base64,") + QString::fromLatin1(png.toBase64());
      auto item = load(entry(QJsonObject{{"type", "sketch"}, {"name", "Storyboard Frame"},
        {"document", QJsonObject{
          {"canvas", QJsonObject{{"width", 640}, {"height", 360}, {"backgroundColor", "#141821"}}},
          {"layers", QJsonArray{QJsonObject{{"id", "l1"}, {"type", "raster"}, {"visible", true}, {"opacity", 1.0}, {"data", dataUrl}}}}
        }}}));
      auto *root = qobject_cast<QQuickItem *>(item.get());
      QTRY_VERIFY(findItem(root, "output-sketch-image") != nullptr);
      auto *img = findItem(root, "output-sketch-image");
      QTRY_COMPARE(img->property("status").toInt(), 1);
      QCOMPARE(findItem(root, "output-sketch-dimensions")->property("text").toString(), QString("640 × 360"));
      capture(surface, "sketch.png");
    }

    // 5. Timeline (multi-track sequence)
    {
      auto item = load(entry(QJsonObject{{"type", "timeline"}, {"name", "Commercial Cut"},
        {"sequence", QJsonObject{
          {"width", 1920}, {"height", 1080}, {"fps", 24}, {"durationMs", 12000},
          {"tracks", QJsonArray{
            QJsonObject{{"id", "v1"}, {"name", "Video"}, {"kind", "video"}},
            QJsonObject{{"id", "t1"}, {"name", "Titles"}, {"kind", "text"}},
            QJsonObject{{"id", "a1"}, {"name", "Score"}, {"kind", "audio"}}
          }},
          {"clips", QJsonArray{
            QJsonObject{{"id", "c1"}, {"trackId", "v1"}, {"startMs", 0}, {"durationMs", 5000}},
            QJsonObject{{"id", "c2"}, {"trackId", "v1"}, {"startMs", 5200}, {"durationMs", 6800}},
            QJsonObject{{"id", "c3"}, {"trackId", "t1"}, {"startMs", 1500}, {"durationMs", 3000}},
            QJsonObject{{"id", "c4"}, {"trackId", "a1"}, {"startMs", 0}, {"durationMs", 12000}}
          }}
        }}}));
      auto *root = qobject_cast<QQuickItem *>(item.get());
      QTRY_VERIFY(findItem(root, "output-timeline-tracks"));
      QCOMPARE(findItem(root, "output-timeline-title")->property("text").toString(), QString("Commercial Cut"));
      capture(surface, "timeline.png");
    }

    // 6. Segmentation result (object with nested image mask)
    {
      auto item = load(entry(QJsonObject{{"type", "segmentation_result"},
        {"label", "foreground"}, {"score", 0.97},
        {"mask", QJsonObject{{"type", "image"}, {"uri", pngLocator(Qt::cyan)}}}}));
      auto *root = qobject_cast<QQuickItem *>(item.get());
      QTRY_VERIFY(findItem(root, "nested-output-gallery"));
      capture(surface, "segmentation.png");
    }
  }

  void mixedScatterAndPieChartAndOverflowGltfAreSafe() {
    MediaResolver resolver;
    QQmlEngine engine;
    QQuickWindow surface;
    surface.resize(520, 420);
    QQmlComponent component(&engine, QUrl("qrc:/qt/qml/NodeTool/NodeEditor/RichOutput.qml"));
    QVERIFY2(component.isReady(), qPrintable(component.errorString()));
    auto load = [&](const QVariantMap &model) {
      std::unique_ptr<QObject> output(component.createWithInitialProperties({{"modelData", model}, {"resolver", QVariant::fromValue<QObject *>(&resolver)}}));
      auto *item = qobject_cast<QQuickItem *>(output.get());
      if (item) { item->setParentItem(surface.contentItem()); item->setWidth(surface.width() - 16); item->setX(8); item->setY(8); }
      return output;
    };
    surface.show();

    // F30: Mixed numeric scatter trace at index 0 + pie trace (empty xs) at index 1 must not OOB read.
    {
      auto item = load(entry(QJsonObject{{"type", "plotly_config"},
        {"config", QJsonObject{
          {"data", QJsonArray{
            QJsonObject{{"type", "scatter"}, {"mode", "lines"}, {"x", QJsonArray{1, 2, 3}}, {"y", QJsonArray{4, 5, 6}}},
            QJsonObject{{"type", "pie"}, {"labels", QJsonArray{"A", "B"}}, {"values", QJsonArray{10, 20}}}
          }},
          {"layout", QJsonObject{{"title", "Mixed"}}}
        }}}));
      auto *root = qobject_cast<QQuickItem *>(item.get());
      QTRY_VERIFY(findItem(root, "output-chart") != nullptr);
      auto *chart = findItem(root, "output-chart");
      QCOMPARE(chart->property("hasChart").toBool(), true);
      QTest::qWait(50);
    }

    // F31: glTF with signed 64-bit overflowing byteOffset/byteStride or negative offsets must be rejected safely.
    {
      const QByteArray bin(48, '\0');
      const QByteArray overflowJson = QByteArray(
        R"({"asset":{"version":"2.0"},"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0}],"meshes":[{"primitives":[{"attributes":{"POSITION":0}}]}],"buffers":[{"uri":"data:application/octet-stream;base64,)" +
        bin.toBase64() +
        R"(","byteLength":48}],"bufferViews":[{"buffer":0,"byteOffset":9223372036854775800,"byteLength":48,"byteStride":9223372036854775800}],"accessors":[{"bufferView":0,"byteOffset":9223372036854775800,"componentType":5126,"count":3,"type":"VEC3"}]})");
      nodetool::node_editor::Model3DView view;
      view.loadBytes(overflowJson, QStringLiteral("gltf"));
      QCOMPARE(view.status(), QStringLiteral("error"));
      QCOMPARE(view.triangleCount(), 0);

      const QByteArray negativeJson = QByteArray(
        R"({"asset":{"version":"2.0"},"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0}],"meshes":[{"primitives":[{"attributes":{"POSITION":0}}]}],"buffers":[{"uri":"data:application/octet-stream;base64,)" +
        bin.toBase64() +
        R"(","byteLength":48}],"bufferViews":[{"buffer":0,"byteOffset":-16,"byteLength":48,"byteStride":-4}],"accessors":[{"bufferView":0,"byteOffset":-8,"componentType":5126,"count":3,"type":"VEC3"}]})");
      view.loadBytes(negativeJson, QStringLiteral("gltf"));
      QCOMPARE(view.status(), QStringLiteral("error"));
      QCOMPARE(view.triangleCount(), 0);
    }
  }
};

int main(int argc, char **argv) {
  QApplication app(argc, argv);
  nodetool::node_editor::registerMediaTypes();
  nodetool::node_editor::registerCodeHighlighter();
  OutputRenderersTest test;
  return QTest::qExec(&test, argc, argv);
}
#include "OutputRenderersTest.moc"
