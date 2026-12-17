#include "../support/OverlayCanvasFixture.h"
#include "canvas/CanvasStyle.h"
#include "graph/WorkflowGraphModel.h"
#include "document/WorkflowDocument.h"
#include "run/NodeRuntimeModel.h"
#include <QClipboard>
#include <QGuiApplication>
#include <QImage>
#include <QSignalSpy>
#include <QtTest>
using namespace nodetool;
using namespace nodetool::node_editor;
using namespace QtNodes;
// The card warnings BaseNode.tsx draws above a node's body: ApiKeyValidation
// for a provider node without its key and InputNodeNameWarning for an input
// node whose name is empty or shared. Also NodeErrors' Report control on a
// failed card.
namespace {
QJsonArray catalog() {
  const QJsonObject str{{"type", "str"}};
  return {
      QJsonObject{{"node_type", "openai.text.Summarize"}, {"namespace", "openai.text"}, {"title", "Summarize"},
                  {"properties", QJsonArray{QJsonObject{{"name", "text"}, {"type", str}}}},
                  {"outputs", QJsonArray{QJsonObject{{"name", "output"}, {"type", str}}}}},
      QJsonObject{{"node_type", "nodetool.input.StringInput"}, {"namespace", "nodetool.input"}, {"title", "String Input"},
                  {"properties", QJsonArray{QJsonObject{{"name", "name"}, {"type", str}}, QJsonObject{{"name", "value"}, {"type", str}}}},
                  {"outputs", QJsonArray{QJsonObject{{"name", "output"}, {"type", str}}}}},
      QJsonObject{{"node_type", "custom.audio.Speak"}, {"namespace", "custom.audio"}, {"title", "Speak"},
                  {"required_settings", QJsonArray{"REPLICATE_API_TOKEN", "HF_TOKEN", "COMFY_URL"}},
                  {"properties", QJsonArray{QJsonObject{{"name", "text"}, {"type", str}}}},
                  {"outputs", QJsonArray{QJsonObject{{"name", "output"}, {"type", str}}}}},
      QJsonObject{{"node_type", "nodetool.video.ImageToVideo"}, {"namespace", "nodetool.video"}, {"title", "Image To Video"},
                  {"body", "content_card"},
                  {"properties", QJsonArray{
                      QJsonObject{{"name", "images"}, {"type", QJsonObject{{"type", "list"}}}},
                      QJsonObject{{"name", "image"}, {"type", QJsonObject{{"type", "image"}}}},
                      QJsonObject{{"name", "prompt"}, {"type", str}},
                      QJsonObject{{"name", "model"}, {"type", QJsonObject{{"type", "video_model"}}},
                                  {"default", QJsonObject{{"type", "video_model"}, {"provider", "dreamina"},
                                                          {"id", "seedance-1.0"}, {"name", "Dreamina Seedance 1.0"}}}}}},
                  {"input_fields", QJsonArray{"images", "image", "prompt"}},
                  {"outputs", QJsonArray{QJsonObject{{"name", "video"}, {"type", QJsonObject{{"type", "video"}}}}}}}};
}
QJsonObject node(const QString &id, const QString &type, const QJsonObject &data, double x) {
  return {{"id", id}, {"type", type}, {"data", data}, {"ui_properties", QJsonObject{{"position", QJsonObject{{"x", x}, {"y", 0}}}}}};
}
QJsonObject workflow(const QString &secondName, bool speak) {
  QJsonArray nodes{node("llm", "openai.text.Summarize", {}, 0),
                   node("first", "nodetool.input.StringInput", {{"name", "prompt"}}, 300),
                   node("second", "nodetool.input.StringInput", {{"name", secondName}}, 600)};
  if (speak) { nodes.append(node("speak", "custom.audio.Speak", {}, 900)); }
  return {{"id", "wf"}, {"name", "Warnings"}, {"graph", QJsonObject{{"nodes", nodes}, {"edges", QJsonArray{}}}}};
}
struct Fixture {
  WorkflowDocument document;
  WorkflowGraphModel model;
  test::OverlayCanvasFixture host{model};
  QuickCanvas &canvas = host.surface();
  explicit Fixture(const QString &secondName, bool speak = false) {
    document.setNodeMetadata(catalog());
    if (!document.load(workflow(secondName, speak))) { qFatal("fixture workflow does not load"); }
    model.commit = [this](const QJsonObject &command) {
      const auto result = document.applyCommand(command);
      if (result) { model.project(document.snapshot(), catalog()); }
      return bool(result);
    };
    model.project(document.snapshot(), catalog());
  }
  NodeId id(const QString &resource) const {
    for (const auto node : model.allNodeIds()) { if (model.resourceId(node) == resource) { return node; } }
    return InvalidNodeId;
  }
  QStringList warnings(const QString &resource) const {
    QStringList result;
    for (const auto &row : model.layout(id(resource)).rows) {
      if (row.warning) { result.append(row.label); }
    }
    return result;
  }
};
} // namespace

class CardWarningTest : public QObject {
  Q_OBJECT
private slots:
  void missingKeyWarnsOnceSecretsLoad() {
    Fixture f(QStringLiteral("other"));
    // Before the secrets load nothing warns, as useApiKeyValidation while loading.
    QVERIFY(f.warnings("llm").isEmpty());
    const auto before = f.model.layout(f.id("llm")).size.height();
    QSignalSpy updated(&f.model, &WorkflowGraphModel::nodeUpdated);
    f.model.setConfiguredSecrets({QStringLiteral("FAL_API_KEY")}, true);
    QCOMPARE(f.warnings("llm"), (QStringList{"OpenAI API Key is missing!", "Connect provider"}));
    QVERIFY(f.model.layout(f.id("llm")).size.height() > before);
    // Only the gated card is rebuilt.
    QCOMPARE(updated.size(), 1);
    QVERIFY(f.warnings("first").isEmpty());
    f.model.setConfiguredSecrets({QStringLiteral("OPENAI_API_KEY")}, true);
    QVERIFY(f.warnings("llm").isEmpty());
    QCOMPARE(f.model.layout(f.id("llm")).size.height(), before);
  }
  void connectProviderNamesTheSecret() {
    Fixture f(QStringLiteral("other"));
    f.model.setConfiguredSecrets({}, true);
    QSignalSpy requested(&f.canvas.scene().interaction(), &canvas::CanvasInteraction::providerConnectRequested);
    QRectF button;
    for (const auto &row : f.model.layout(f.id("llm")).rows) {
      if (row.action == QStringLiteral("connectProvider")) { button = row.rect; }
    }
    QVERIFY(!button.isEmpty());
    f.host.show({1200, 600}, {480, 200});
    QVERIFY(QTest::qWaitForWindowExposed(&f.host.host()));
    const auto point = f.canvas.mapFromScene(f.canvas.mapFromNode(f.id("llm"), button.center()));
    QTest::mouseClick(&f.canvas.viewportWidget(), Qt::LeftButton, {}, point);
    QTRY_COMPARE(requested.size(), 1);
    QCOMPARE(requested.first().first().toString(), QStringLiteral("OPENAI_API_KEY"));
  }
  void inputNamesMustBeSetAndUnique() {
    Fixture duplicate(QStringLiteral("prompt"));
    QCOMPARE(duplicate.warnings("first"), QStringList{"Duplicate name"});
    QCOMPARE(duplicate.warnings("second"), QStringList{"Duplicate name"});
    // Renaming one input clears the warning on the other.
    QVERIFY(duplicate.model.commit(duplicate.model.propertyCommand(duplicate.id("second"), QStringLiteral("name"), QJsonValue(QStringLiteral("style")))));
    QVERIFY(duplicate.warnings("first").isEmpty());
    QVERIFY(duplicate.warnings("second").isEmpty());
    Fixture empty(QStringLiteral("  "));
    QCOMPARE(empty.warnings("second"), QStringList{"Name required"});
    QVERIFY(empty.warnings("first").isEmpty());
  }
  void requiredSecretSettingsWarn() {
    Fixture f(QStringLiteral("other"), true);
    // COMFY_URL is not a secret the server lists, so only the secrets warn, as
    // one sentence with one settings button.
    const QStringList secrets{"REPLICATE_API_TOKEN", "HF_TOKEN", "OPENAI_API_KEY"};
    f.model.setConfiguredSecrets({}, true, secrets);
    QCOMPARE(f.warnings("speak"), (QStringList{"Required settings REPLICATE_API_TOKEN, HF_TOKEN are not configured!", "Configure in settings"}));
    f.model.setConfiguredSecrets({QStringLiteral("HF_TOKEN")}, true, secrets);
    QCOMPARE(f.warnings("speak"), (QStringList{"Required setting REPLICATE_API_TOKEN is not configured!", "Configure in settings"}));
    f.model.setConfiguredSecrets({QStringLiteral("HF_TOKEN"), QStringLiteral("REPLICATE_API_TOKEN")}, true, secrets);
    QVERIFY(f.warnings("speak").isEmpty());
  }
  void failedCardOffersReport() {
    Fixture f(QStringLiteral("other"));
    const int baseHeight = f.model.layout(f.id("llm")).size.height();
    node_editor::NodeRuntimeModel runtime;
    f.model.setRuntimeModel(&runtime);
    runtime.beginRun(QStringLiteral("job"));
    const QString errorMessage = QStringLiteral(
        "The attached tab (id 835300153) does not respond to the debugger. Reload the tab and try again");
    runtime.ingest(QStringLiteral("job"), {{"type", "node_update"}, {"job_id", "job"}, {"node_id", "llm"}, {"status", "error"}, {"error", errorMessage}});

    const auto errorLayout = f.model.layout(f.id("llm"));
    QVERIFY(!errorLayout.errorBanner.isEmpty());
    QCOMPARE(errorLayout.errorBanner.text, errorMessage);
    // Error banner sits below the header and pushes body rows/handles down cleanly.
    QVERIFY(errorLayout.errorBanner.rect.top() >= node_metrics::headerBandBottom);
    QVERIFY(errorLayout.size.height() > baseHeight);
    for (const auto &row : errorLayout.rows) {
      const double rowTop = row.rect.isEmpty() ? row.y : row.rect.top();
      QVERIFY2(rowTop >= errorLayout.errorBanner.rect.bottom(),
               qPrintable(QStringLiteral("Row overlapped error banner: rowTop=%1 bannerBottom=%2")
                              .arg(rowTop)
                              .arg(errorLayout.errorBanner.rect.bottom())));
    }
    QVERIFY(!errorLayout.errorBanner.logsRect.isEmpty());
    QVERIFY(!errorLayout.errorBanner.reportRect.isEmpty());
    QVERIFY(!errorLayout.errorBanner.copyRect.isEmpty());
    QCOMPARE(reportErrorRect(f.model.runtimeState(f.id("llm")), errorLayout), errorLayout.errorBanner.reportRect);

    QSignalSpy reportRequested(&f.canvas.scene().interaction(), &canvas::CanvasInteraction::errorReportRequested);
    QSignalSpy logsRequested(&f.canvas.scene().interaction(), &canvas::CanvasInteraction::errorLogsRequested);
    f.host.show({1200, 600}, {480, 200});
    QVERIFY(QTest::qWaitForWindowExposed(&f.host.host()));

    const auto reportPoint = f.canvas.mapFromScene(f.canvas.mapFromNode(f.id("llm"), errorLayout.errorBanner.reportRect.center()));
    QTest::mouseClick(&f.canvas.viewportWidget(), Qt::LeftButton, {}, reportPoint);
    QTRY_COMPARE(reportRequested.size(), 1);
    QCOMPARE(reportRequested.first().first().toString(), QStringLiteral("llm"));

    const auto logsPoint = f.canvas.mapFromScene(f.canvas.mapFromNode(f.id("llm"), errorLayout.errorBanner.logsRect.center()));
    QTest::mouseClick(&f.canvas.viewportWidget(), Qt::LeftButton, {}, logsPoint);
    QTRY_COMPARE(logsRequested.size(), 1);
    QCOMPARE(logsRequested.first().first().toString(), QStringLiteral("llm"));

    QGuiApplication::clipboard()->clear();
    const auto copyPoint = f.canvas.mapFromScene(f.canvas.mapFromNode(f.id("llm"), errorLayout.errorBanner.copyRect.center()));
    QTest::mouseClick(&f.canvas.viewportWidget(), Qt::LeftButton, {}, copyPoint);
    QTRY_COMPARE(QGuiApplication::clipboard()->text(), errorMessage);

    // A card that ran cleanly has no error banner and returns to its normal height.
    runtime.beginRun(QStringLiteral("next"));
    runtime.ingest(QStringLiteral("next"), {{"type", "node_update"}, {"job_id", "next"}, {"node_id", "llm"}, {"status", "completed"}});
    QCOMPARE(f.model.runtimeState(f.id("llm")).status, QStringLiteral("completed"));
    QVERIFY(f.model.layout(f.id("llm")).errorBanner.isEmpty());
    QCOMPARE(f.model.layout(f.id("llm")).size.height(), baseHeight);
    QTest::mouseClick(&f.canvas.viewportWidget(), Qt::LeftButton, {}, reportPoint);
    QTest::qWait(50);
    QCOMPARE(reportRequested.size(), 1);
  }

  void contentCardErrorBannerClearsModelChip() {
    WorkflowDocument document;
    WorkflowGraphModel model;
    test::OverlayCanvasFixture host{model};
    QuickCanvas &canvas = host.surface();
    document.setNodeMetadata(catalog());
    const QJsonObject wf{
        {"id", "wf-video"},
        {"name", "Video"},
        {"graph", QJsonObject{
            {"nodes", QJsonArray{node("i2v", "nodetool.video.ImageToVideo",
                                      {{"model", QJsonObject{{"type", "video_model"},
                                                             {"provider", "dreamina"},
                                                             {"id", "seedance-1.0"},
                                                             {"name", "Dreamina Seedance 1.0"}}}},
                                      40)}},
            {"edges", QJsonArray{}}}}};
    QVERIFY(document.load(wf));
    model.project(document.snapshot(), catalog());
    NodeId i2vId = InvalidNodeId;
    for (const auto id : model.allNodeIds()) {
      if (model.resourceId(id) == QStringLiteral("i2v")) { i2vId = id; }
    }
    QVERIFY(i2vId != InvalidNodeId);
    const int baseHeight = model.layout(i2vId).size.height();

    node_editor::NodeRuntimeModel runtime;
    model.setRuntimeModel(&runtime);
    runtime.beginRun(QStringLiteral("job"));
    const QString errorMessage = QStringLiteral(
        "The attached tab (id 835300153) does not respond to the debugger. Reload the tab and try again");
    runtime.ingest(QStringLiteral("job"), {{"type", "node_update"},
                                           {"job_id", "job"},
                                           {"node_id", "i2v"},
                                           {"status", "error"},
                                           {"error", errorMessage}});

    const auto layout = model.layout(i2vId);
    QVERIFY(!layout.errorBanner.isEmpty());
    QVERIFY(layout.size.height() > baseHeight);
    bool foundModelChip = false;
    for (const auto &row : layout.rows) {
      const double rowTop = row.rect.isEmpty() ? row.y : row.rect.top();
      QVERIFY2(rowTop >= layout.errorBanner.rect.bottom(),
               qPrintable(QStringLiteral("Content row overlapped error banner: top=%1 bannerBottom=%2")
                              .arg(rowTop)
                              .arg(layout.errorBanner.rect.bottom())));
      if (row.kind == NodeRowKind::ModelChip) {
        foundModelChip = true;
        QVERIFY(row.rect.bottom() <= layout.size.height() - node_metrics::padding);
      }
    }
    QVERIFY(foundModelChip);

    if (const QString capture = qEnvironmentVariable("NODETOOL_TEST_CAPTURE"); !capture.isEmpty()) {
      canvas.scene().setTheme(CanvasTheme::fromRoles({
          {QStringLiteral("canvas"), QColor(QStringLiteral("#0B0C0E"))},
          {QStringLiteral("grid"), QColor(255, 255, 255, 15)},
          {QStringLiteral("node"), QColor(QStringLiteral("#16181D"))},
          {QStringLiteral("nodeHeader"), QColor(255, 255, 255, 6)},
          {QStringLiteral("nodeHeaderBorder"), QColor(255, 255, 255, 15)},
          {QStringLiteral("divider"), QColor(255, 255, 255, 23)},
          {QStringLiteral("field"), QColor(QStringLiteral("#111215"))},
          {QStringLiteral("fieldBorder"), QColor(255, 255, 255, 20)},
          {QStringLiteral("text"), QColor(QStringLiteral("#F3F4F6"))},
          {QStringLiteral("secondary"), QColor(QStringLiteral("#9CA3AF"))},
          {QStringLiteral("portLabel"), QColor(QStringLiteral("#8B909A"))},
          {QStringLiteral("primary"), QColor(QStringLiteral("#3B82F6"))},
          {QStringLiteral("error"), QColor(QStringLiteral("#EF4444"))},
          {QStringLiteral("warning"), QColor(QStringLiteral("#F59E0B"))},
          {QStringLiteral("sans"), QStringLiteral("Helvetica Neue")},
      }));
      host.show({420, 380}, {180, 140});
      QVERIFY(QTest::qWaitForWindowExposed(&host.host()));
      const auto headerPt = canvas.mapFromScene(canvas.mapFromNode(i2vId, QPointF(80, 16)));
      QTest::mouseClick(&canvas.viewportWidget(), Qt::LeftButton, {}, headerPt);
      QTest::qWait(80);
      QVERIFY(host.host().grab().save(capture));
    }
  }
};
QTEST_MAIN(CardWarningTest)
#include "CardWarningTest.moc"
