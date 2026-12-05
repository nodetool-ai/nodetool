#include "../../src/run/OutputValues.h"
#include "../../src/run/RunOutputModel.h"
#include "../../src/run/ValidationIssues.h"
#include <QTest>
#include <QBuffer>
#include <QColor>
#include <QImage>
#include <QJsonArray>
#include <QSignalSpy>
#include <QPersistentModelIndex>
using namespace nodetool::node_editor;
class RunOutputModelTests : public QObject {
 Q_OBJECT
private slots:
 void collectionSparseChangesPreserveRetainedMediaIndexes() {
  OutputCollectionModel model;
  auto group = [](QString key) {
   const QVariantMap locator{{"uri", "asset://" + key}};
   const QVariantMap item{{"kind", "image"}, {"locator", locator}};
   return QVariantMap{{"key", key}, {"items", QVariantList{item}}};
  };
  model.setGroups("media", {group("a"), group("b"), group("c")});
  QPersistentModelIndex first(model.index(0)), third(model.index(2));
  const auto firstItems = model.data(first, Qt::UserRole + 1), thirdItems = model.data(third, Qt::UserRole + 1);
  QSignalSpy resets(&model, &QAbstractItemModel::modelReset);
  model.setGroups("media", {group("new"), group("a"), group("c"), group("tail")});
  QVERIFY(first.isValid()); QVERIFY(third.isValid()); QCOMPARE(first.row(), 1); QCOMPARE(third.row(), 2);
  QCOMPARE(model.data(first, Qt::UserRole + 1), firstItems); QCOMPARE(model.data(third, Qt::UserRole + 1), thirdItems); QCOMPARE(resets.count(), 0);
  model.setGroups("media", {group("c"), group("a")}); QVERIFY(!first.isValid()); QCOMPARE(resets.count(), 1);
  QPersistentModelIndex scoped(model.index(0)); model.setGroups("other", {group("c"), group("a")}); QVERIFY(!scoped.isValid()); QCOMPARE(resets.count(), 2);
 }
 void collectionLargeRangeUpdatesRemainIncremental() {
  OutputCollectionModel model; QVariantList before, after;
  for (int i = 0; i < 20000; ++i) { before.append(QVariantMap{{"key", QString::number(i)}}); }
  model.setGroups("large", before); QPersistentModelIndex retained(model.index(15000));
  QSignalSpy resets(&model, &QAbstractItemModel::modelReset);
  for (int i = 10000; i < 30000; ++i) { after.append(QVariantMap{{"key", QString::number(i)}}); }
  model.setGroups("large", after); QVERIFY(retained.isValid()); QCOMPARE(retained.row(), 5000); QCOMPARE(resets.count(), 0); QCOMPARE(model.rowCount(), 20000);
 }
 void cancellationRemovesRichRolesBeforeControllerDestruction() {
  RunOutputModel model; model.beginRun("lifetime");
  model.ingest("lifetime", {{"job_id", "lifetime"}, {"type", "output_update"}, {"node_id", "file"}, {"output_name", "image"}, {"value", QJsonObject{{"type", "image"}, {"uri", "asset://retained"}}}});
  auto media = model.collections(); QPersistentModelIndex file(media->index(0, 0)); QVERIFY(file.isValid());
  const auto fileKey = media->data(file, Qt::UserRole);
  for (const auto &output : {"left", "right"}) {
   model.ingest("lifetime", {{"job_id", "lifetime"}, {"type", "output_update"}, {"node_id", "speaker"}, {"output_name", output}, {"value", QJsonObject{{"type", "chunk"}, {"content_type", "audio"}, {"content", "AAAAAA=="}}}});
  }
  auto rows = model.richEntries(); QCOMPARE(rows->rowCount(), 3);
  auto child = model.pcmFor("speaker", "right"); QVERIFY(child);
  bool observed = false, noControllerRoles = false, filePreserved = false;
  QObject observerContext;
  connect(child, &QObject::destroyed, &observerContext, [&] {
   observed = true;
   bool rawController = false;
   for (int row = 0; row < rows->rowCount(); ++row) {
    const auto entry = rows->data(rows->index(row, 0), Qt::UserRole + 4).toMap();
    rawController = rawController || entry["pcmController"].value<QObject *>();
   }
   const auto emptyRole = rows->data(rows->index(0, 0), Qt::UserRole + 4);
   noControllerRoles = !rawController && rows->rowCount() == 0 && !emptyRole.isValid();
   filePreserved = file.isValid() && media->data(file, Qt::UserRole) == fileKey;
  });
  QSignalSpy mediaResets(media, &QAbstractItemModel::modelReset);
  model.ingest("lifetime", {{"job_id", "lifetime"}, {"type", "job_update"}, {"status", "cancelled"}});
  QVERIFY(observed); QVERIFY(noControllerRoles); QVERIFY(filePreserved); QVERIFY(file.isValid()); QCOMPARE(mediaResets.count(), 0);
 }
 void richRowsSurviveStreamingAndSiblingArrival() {
  RunOutputModel model; model.beginRun("stable");
  auto event = [](QString output, QString content) { return QJsonObject{{"job_id", "stable"}, {"type", "output_update"}, {"node_id", "speaker"}, {"output_name", output}, {"value", QJsonObject{{"type", "chunk"}, {"content_type", "audio"}, {"content", content}}}}; };
  model.ingest("stable", event("left", "AAAAAA=="));
  auto rows = model.richEntries(); QPersistentModelIndex first(rows->index(0, 0)); QVERIFY(first.isValid());
  const auto key = rows->data(first, Qt::UserRole); const auto controller = model.pcmFor("speaker", "left"); QVERIFY(controller);
  QSignalSpy resets(rows, &QAbstractItemModel::modelReset), removals(rows, &QAbstractItemModel::rowsRemoved), insertions(rows, &QAbstractItemModel::rowsInserted);
  model.ingest("stable", event("left", "AID/fw==")); model.ingest("stable", event("right", "AAAAAA=="));
  QVERIFY(first.isValid()); QCOMPARE(rows->data(first, Qt::UserRole), key);
  QCOMPARE(rows->data(first, Qt::UserRole + 4).toMap()["pcmController"].value<QObject *>(), controller);
  QCOMPARE(resets.count(), 0); QCOMPARE(removals.count(), 0); QCOMPARE(insertions.count(), 1); QCOMPARE(rows->rowCount(), 2);
  auto replacement = event("left", "AAAAAA=="); replacement["disposition"] = "replace"; model.ingest("stable", replacement);
  QVERIFY(first.isValid()); QCOMPARE(rows->data(first, Qt::UserRole), key); QCOMPARE(resets.count(), 0);
 }
 void pcmWireEncoding() {
  PcmBuffer buffer; buffer.reset("run");
  QVERIFY(buffer.append("run", schema::WireChunk::fromJson({{"content", "AID/fw=="}, {"content_metadata", QJsonObject{{"encoding", "pcm16le"}}}})));
 }
 void pcmEmptyDone() {
  PcmBuffer buffer; buffer.reset("run");
  QVERIFY(buffer.append("run", schema::WireChunk::fromJson({{"content", ""}, {"done", true}})));
 }
 void pcmConsumedStorageDoesNotBlockLiveInput() {
  PcmBuffer buffer; buffer.reset("run", true);
  const auto block = schema::WireChunk::fromJson({{"content", QString::fromLatin1(QByteArray(4096, '\0').toBase64())}});
  for (int i = 0; i < 1024; ++i) {
   QVERIFY2(buffer.append("run", block), "Consumed samples must not exhaust sustained monitoring storage");
   buffer.consume(buffer.pending().size());
  }
 }
 void pcmOutputIsolation() {
  RunOutputModel model; model.beginRun("run");
  for (const auto &node : {"a", "b"}) {
   model.ingest("run", {{"job_id", "run"}, {"type", "output_update"}, {"node_id", node}, {"output_name", "audio"},
    {"value", QJsonObject{{"type", "chunk"}, {"content_type", "audio"}, {"content", "AAAAAA=="}}}});
  }
  const auto entries = model.entries(); QCOMPARE(entries.size(), 2);
  const auto a = entries[0].toMap()["pcmController"].value<QObject *>();
  const auto b = entries[1].toMap()["pcmController"].value<QObject *>();
  QVERIFY(a); QVERIFY(b); QVERIFY(a != b);
 }
 void toolCallDispatch() {
   RunOutputModel model; model.beginRun("tool");
   model.ingest("tool", {{"job_id", "tool"}, {"type", "output_update"}, {"node_id", "node"},
     {"value", QJsonObject{{"type", "chunk"}, {"content_type", "tool_call"}, {"content", "search(query)"},
       {"done", true}, {"content_metadata", QJsonObject{{"tool_name", "search"}, {"args", QJsonObject{{"query", "native"}}}}}}}});
   QCOMPARE(model.entries().last().toMap()["renderer"].toString(), QString("tool_call"));
 }

 void typedScalarText() {
   RunOutputModel model; model.beginRun("typed");
   auto show = [&](const QJsonValue &value) {
     model.ingest("typed", {{"job_id", "typed"}, {"type", "output_update"}, {"node_id", "node"}, {"output_name", "output"}, {"value", value}});
     return model.entries().last().toMap();
   };
   QCOMPARE(show(true)["text"].toString(), QString("TRUE"));
   QCOMPARE(show(QJsonObject{{"type", "boolean"}, {"value", false}})["text"].toString(), QString("FALSE"));
   const auto date = show(QJsonObject{{"type", "datetime"}, {"year", 2026}, {"month", 3}, {"day", 4}, {"hour", 5}, {"minute", 6}, {"second", 7}});
   QCOMPARE(date["renderer"].toString(), QString("text"));
   QCOMPARE(date["text"].toString(), QString("2026-03-04 05:06:07"));
   const auto json = show(QJsonObject{{"type", "json"}, {"data", "{\"a\":1}"}});
   QCOMPARE(json["renderer"].toString(), QString("json"));
   QCOMPARE(json["text"].toString().trimmed(), QString("{\n    \"a\": 1\n}"));
   const auto mail = show(QJsonObject{{"type", "email"}, {"sender", "a@x"}, {"to", "b@x"}, {"subject", "Hi"}, {"body", "Body"}});
   QCOMPARE(mail["renderer"].toString(), QString("text"));
   QCOMPARE(mail["text"].toString(), QString("From: a@x\nTo: b@x\nSubject: Hi\n\nBody"));
 }

 // TaskView, TaskPlanView, CalendarEventView, ThreadMessageList and ArrayView
 // in web/src/components/node, as Markdown or code text.
 void svgHtmlAndDocumentOutputs() {
   RunOutputModel model; model.beginRun("typed");
   int output = 0;
   auto show = [&](const QJsonValue &value) {
     model.ingest("typed", {{"job_id", "typed"}, {"type", "output_update"}, {"node_id", "node"}, {"output_name", QString::number(++output)}, {"value", value}});
     return model.entries().last().toMap();
   };
   // svg.tsx: the elements draw as one picture. Script and outside references are dropped.
   const QJsonObject rect{{"type", "svg_element"}, {"name", "rect"},
     {"attributes", QJsonObject{{"width", "40"}, {"height", "20"}, {"fill", "#ff0000"}, {"onclick", "alert(1)"}}}};
   const QJsonObject image{{"type", "svg_element"}, {"name", "image"}, {"attributes", QJsonObject{{"href", "file:///etc/passwd"}}}};
   const auto svg = show(QJsonObject{{"type", "svg_element"}, {"name", "svg"},
     {"attributes", QJsonObject{{"width", "40"}, {"height", "20"}}}, {"children", QJsonArray{rect, image, QJsonObject{{"type", "svg_element"}, {"name", "script"}}}}});
   QCOMPARE(svg["renderer"].toString(), QString("generic"));
   const auto items = svg["items"].toList();
   QCOMPARE(items.size(), 1);
   QCOMPARE(items.first().toMap()["kind"].toString(), QString("image"));
   const auto png = QImage::fromData(QByteArray::fromBase64(items.first().toMap()["locator"].toMap()["data"].toString().toLatin1()), "PNG");
   QCOMPARE(png.size(), QSize(40, 20));
   QCOMPARE(png.pixelColor(10, 10), QColor(255, 0, 0));
   QCOMPARE(show(QJsonArray{rect, rect})["items"].toList().size(), 1);
   // OutputRenderer's sandboxed iframe: formatted text, with no image to load.
   const auto html = show(QJsonObject{{"type", "html"}, {"data", "<h1>Title</h1><p>Some <b>bold</b> text<img src=\"https://example.com/t.png\" alt=\"pixel\"></p><script>alert(1)</script>"}});
   QCOMPARE(html["renderer"].toString(), QString("text"));
   QVERIFY(html["text"].toString().startsWith("# Title"));
   QVERIFY(html["text"].toString().contains("**bold**"));
   QVERIFY(!html["text"].toString().contains("example.com"));
   QCOMPARE(show(QJsonObject{{"type", "html"}, {"uri", "https://host/page.html"}})["text"].toString(), QString("[Open HTML output](https://host/page.html)"));
   const auto document = show(QJsonObject{{"type", "document"}, {"uri", "https://host/report.pdf"}});
   QCOMPARE(document["text"].toString(), QString("[Open document](https://host/report.pdf)"));
 }
 void agentAndArrayOutputs() {
   RunOutputModel model; model.beginRun("typed");
   int output = 0;
   auto show = [&](const QJsonValue &value) {
     model.ingest("typed", {{"job_id", "typed"}, {"type", "output_update"}, {"node_id", "node"}, {"output_name", QString::number(++output)}, {"value", value}});
     return model.entries().last().toMap();
   };
   const QJsonObject task{{"type", "task"}, {"title", "Research"}, {"description", "Find sources"},
     {"steps", QJsonArray{QJsonObject{{"instructions", "Search"}, {"completed", true}}, QJsonObject{{"instructions", "Summarize"}}}}};
   const auto single = show(task);
   QCOMPARE(single["renderer"].toString(), QString("text"));
   QCOMPARE(single["text"].toString(), QString("### Research\n\nFind sources\n\n- [x] Search\n- [ ] Summarize"));
   const auto plan = show(QJsonObject{{"type", "task_plan"}, {"title", "Plan"}, {"tasks", QJsonArray{task}}});
   QVERIFY(plan["text"].toString().startsWith("## Plan\n\n### Research"));
   const QJsonObject start{{"type", "datetime"}, {"year", 2026}, {"month", 11}, {"day", 13}, {"hour", 9}, {"minute", 30}};
   const QJsonObject end{{"type", "datetime"}, {"year", 2026}, {"month", 11}, {"day", 13}, {"hour", 10}};
   const auto event = show(QJsonObject{{"type", "calendar_event"}, {"title", "Review"}, {"start_date", start}, {"end_date", end}, {"location", "Room 2"}, {"notes", "Bring notes"}});
   QCOMPARE(event["text"].toString(), QString("**Review**\n\n2026-11-13 09:30 - 2026-11-13 10:00\n\nRoom 2\n\nBring notes"));
   const auto message = show(QJsonObject{{"type", "message"}, {"role", "assistant"}, {"content", QJsonArray{QJsonObject{{"type", "text"}, {"text", "Hello"}}}}});
   QCOMPARE(message["text"].toString(), QString("**assistant**\n\nHello"));
   const auto list = show(QJsonArray{QJsonObject{{"type", "message"}, {"role", "user"}, {"content", "Hi"}}, QJsonObject{{"type", "message"}, {"role", "assistant"}, {"content", "Yes"}}});
   QCOMPARE(list["renderer"].toString(), QString("sequence"));
   QCOMPARE(list["children"].toList().size(), 2);
   QCOMPARE(list["children"].toList().first().toMap()["text"].toString(), QString("**user**\n\nHi"));
   const auto array = show(QJsonObject{{"type", "np_array"}, {"dtype", "float32"}, {"shape", QJsonArray{2}}, {"value", QJsonArray{1.5, 2}}});
   QCOMPARE(array["renderer"].toString(), QString("json"));
   QVERIFY(array["text"].toString().startsWith("Array (float32)\nShape: 2\n\n["));
   QJsonArray many;
   for (int i = 0; i < 150; ++i) { many.append(i); }
   const auto cut = show(QJsonObject{{"type", "np_array"}, {"dtype", "int64"}, {"shape", QJsonArray{150}}, {"value", many}});
   QVERIFY(cut["text"].toString().endsWith("99]..."));
 }

 void dataframePreviewLimits() {
   RunOutputModel model; model.beginRun("table");
   QJsonArray rows;
   for (int i = 0; i < 1100; ++i) { rows.append(QJsonObject{{"value", i}}); }
   const QJsonObject value{{"type", "dataframe"}, {"rows", rows}};
   model.ingest("table", {{"job_id", "table"}, {"type", "output_update"}, {"node_id", "node"}, {"value", value}});
   const auto entry = model.entries().last().toMap();
   QCOMPARE(entry["renderer"].toString(), QString("dataframe"));
   QCOMPARE(entry["tableRows"].toList().size(), 1000);
   QCOMPARE(entry["tableColumns"].toList(), QVariantList{QString("value")});
   QCOMPARE(value["rows"].toArray().size(), 1100);
   QVERIFY(entry["tableNotice"].toString().contains("1000 of 1100"));
 }

 void dataframeShapesMatchWebOutputRenderer() {
   auto ingest = [](const QJsonValue &value, const QString &outputType = {}) {
     RunOutputModel model;
     model.beginRun("df");
     QJsonObject event{{"job_id", "df"}, {"type", "output_update"}, {"node_id", "node"}, {"output_name", "output"}, {"value", value}};
     if (!outputType.isEmpty()) { event["output_type"] = outputType; }
     model.ingest("df", event);
     return model.entries().last().toMap();
   };

   // DataGenerator shape: untyped { rows, columns, data }.
   const auto generator = ingest(QJsonObject{
     {"rows", QJsonArray{QJsonObject{{"front", "What is a list?"}, {"back", "Mutable sequence"}}}},
     {"columns", QJsonArray{QJsonObject{{"name", "front"}}, QJsonObject{{"name", "back"}}}},
     {"data", QJsonArray{QJsonArray{"What is a list?", "Mutable sequence"}}}});
   QCOMPARE(generator["renderer"].toString(), QString("dataframe"));
   QCOMPARE(generator["tableColumns"].toList(), QVariantList({QString("front"), QString("back")}));
   QCOMPARE(generator["tableRows"].toList().first().toMap()["cells"].toList(),
            QVariantList({QString("What is a list?"), QString("Mutable sequence")}));

   // data-nodes shape: untyped { rows }.
   const auto rowsOnly = ingest(QJsonObject{
     {"rows", QJsonArray{QJsonObject{{"region", "North"}, {"revenue", 120}}, QJsonObject{{"region", "South"}, {"revenue", QJsonValue::Null}}}}});
   QCOMPARE(rowsOnly["renderer"].toString(), QString("dataframe"));
   QCOMPARE(rowsOnly["tableColumns"].toList(), QVariantList({QString("region"), QString("revenue")}));
   QCOMPARE(rowsOnly["tableRows"].toList().size(), 2);
   QCOMPARE(rowsOnly["tableRows"].toList().at(1).toMap()["cells"].toList(),
            QVariantList({QString("South"), QString("")}));

   // Untyped { columns, data } with string column names.
   const auto stringCols = ingest(QJsonObject{
     {"columns", QJsonArray{"name", "score"}},
     {"data", QJsonArray{QJsonArray{"Ada", 99}}}});
   QCOMPARE(stringCols["renderer"].toString(), QString("dataframe"));
   QCOMPARE(stringCols["tableColumns"].toList(), QVariantList({QString("name"), QString("score")}));
   QCOMPARE(stringCols["tableRows"].toList().first().toMap()["cells"].toList(),
            QVariantList({QString("Ada"), QString("99")}));

   // Tagged dataframe whose `data` carries row objects.
   const auto objectData = ingest(QJsonObject{
     {"type", "dataframe"},
     {"data", QJsonArray{QJsonObject{{"a", 1}, {"b", "two"}}}}});
   QCOMPARE(objectData["renderer"].toString(), QString("dataframe"));
   QCOMPARE(objectData["tableColumns"].toList(), QVariantList({QString("a"), QString("b")}));
   QCOMPARE(objectData["tableRows"].toList().first().toMap()["cells"].toList(),
            QVariantList({QString("1"), QString("two")}));

   // Flat array of plain row records (including a column literally named "type").
   const auto flatArray = ingest(QJsonArray{
     QJsonObject{{"name", "Apple"}, {"type", "fruit"}},
     QJsonValue::Null,
     QJsonObject{{"name", "Carrot"}, {"type", "vegetable"}}});
   QCOMPARE(flatArray["renderer"].toString(), QString("dataframe"));
   QCOMPARE(flatArray["tableColumns"].toList(), QVariantList({QString("name"), QString("type")}));
   QCOMPARE(flatArray["tableRows"].toList().size(), 3);

   // Array of records with nested values stays sequence (matches hasNestedRecordValues).
   const auto nestedArray = ingest(QJsonArray{
     QJsonObject{{"front", "Q1"}, {"review_after_days", QJsonArray{0, 2, 5}}}});
   QCOMPARE(nestedArray["renderer"].toString(), QString("sequence"));

   // Declared output_type "dataframe" recognizes empty dataframes.
   const auto emptyDeclared = ingest(QJsonObject{{"rows", QJsonArray{}}}, QStringLiteral("dataframe"));
   QCOMPARE(emptyDeclared["renderer"].toString(), QString("dataframe"));
   QCOMPARE(emptyDeclared["tableRows"].toList().size(), 0);

   // Nested untyped dataframe inside an object renders its child as dataframe.
   const auto nested = ingest(QJsonObject{{"summary", "ok"}, {"table", QJsonObject{
     {"rows", QJsonArray{QJsonObject{{"k", "v"}}}}}}});
   QCOMPARE(nested["renderer"].toString(), QString("object"));
   QVariantMap tableField;
   for (const auto &item : nested["fields"].toList()) {
     const auto field = item.toMap();
     if (field["name"].toString() == "table") { tableField = field["output"].toMap(); }
   }
   QCOMPARE(tableField["renderer"].toString(), QString("dataframe"));
   QCOMPARE(tableField["tableColumns"].toList(), QVariantList({QString("k")}));
 }

 void richDispatchPreservesUnknown() {
   RunOutputModel model; model.beginRun("rich");
   model.ingest("rich", {{"job_id", "rich"}, {"type", "output_update"}, {"node_id", "node"}, {"output_name", "value"},
     {"value", QJsonObject{{"type", "plotly_config"}, {"config", QJsonObject{{"data", QJsonArray{1, 2}}}}}}});
   QCOMPARE(model.entries().last().toMap()["renderer"].toString(), QString("plotly"));
   model.ingest("rich", {{"job_id", "rich"}, {"type", "output_update"}, {"node_id", "node"}, {"output_name", "value"},
     {"disposition", "replace"}, {"value", QJsonObject{{"type", "future"}, {"text", "keep me"}}}});
   QCOMPARE(model.entries().last().toMap()["renderer"].toString(), QString("generic"));
   QVERIFY(model.entries().last().toMap()["text"].toString().contains("keep me"));
 }

 void resetRejectsPreviousActiveRunEvents() {
  RunOutputModel model;
  model.beginRun("old-run");
  model.reset();
  model.ingest("old-run", {{"type", "output_update"}, {"job_id", "old-run"},
    {"job_seq", 1}, {"node_id", "node"}, {"output_name", "text"}, {"value", "stale"}});
  QVERIFY(model.runs().isEmpty());
  QVERIFY(model.entries().isEmpty());
  QVERIFY(model.selectedRunId().isEmpty());
  model.beginRun("new-run");
  QCOMPARE(model.selectedRunId(), QString("new-run"));
 }
 void isolationAndReplay() {
  RunOutputModel m;
  m.beginRun("a"); m.beginRun("b");
  QJsonObject output{{"type","output_update"},{"job_id","a"},{"job_seq",1},{"node_id","node"},{"node_name","Text"},{"output_name","text"},{"output_type","str"},{"metadata",QJsonObject{}},{"value","hello"}};
  m.ingest("a",output); m.ingest("a",output);
  QVERIFY(m.entries().isEmpty());
  m.selectRun("a"); QCOMPARE(m.entries().size(),1);
  QCOMPARE(m.entries()[0].toMap()["text"].toString(),"hello");
  output["job_seq"] = 2; output["value"] = " world"; m.ingest("a",output);
  QCOMPARE(m.entries()[0].toMap()["text"].toString(),"hello world");
  output["job_seq"] = 3; output["disposition"] = "replace"; output["value"] = "asset://preserved"; output["done"] = true; m.ingest("a",output);
  QCOMPARE(m.entries()[0].toMap()["text"].toString(),"asset://preserved");
  QVERIFY(m.entries()[0].toMap()["done"].toBool());
  m.ingest("b",output); m.selectRun("b"); QVERIFY(m.entries().isEmpty());
  m.ingest("unknown",output); QCOMPARE(m.runs().size(),2);
 }
 void terminalAndNodes() {
  RunOutputModel m; m.beginRun("a");
  m.ingest("a",{{"type","node_update"},{"job_id","a"},{"node_id","one"},{"node_name","One"},{"node_type","test"},{"status","running"}});
  m.ingest("a",{{"type","node_update"},{"job_id","a"},{"node_id","two"},{"node_name","Two"},{"node_type","test"},{"status","error"},{"error","Failure"}});
  m.ingest("a",{{"type","job_update"},{"job_id","a"},{"status","completed"}});
  m.ingest("a",{{"type","job_resumed"},{"job_id","a"},{"status","running"}});
  QCOMPARE(m.runs()[0].toMap()["status"].toString(),"completed");
  m.ingest("a",{{"type","log_update"},{"job_id","a"},{"node_id","one"},{"node_name","One"},{"content","late log"},{"severity","info"}});
  QCOMPARE(m.entries().size(),4);
  QCOMPARE(m.entries().last().toMap()["text"].toString(),"late log");
 }
 void typedMedia() {
  RunOutputModel m; m.beginRun("a");
  QJsonObject image{{"type","image"},{"asset_id","asset-one"}};
  QJsonObject video{{"content_type","video/mp4"},{"uri","https://example.com/video.mp4"}};
  QJsonObject audio{{"mime_type","audio/wav"},{"data","aGVsbG8="}};
  m.ingest("a",{{"type","output_update"},{"job_id","a"},{"node_id","n"},{"output_name","result"},{"value",QJsonArray{image,image,QJsonObject{{"nested",QJsonArray{video,audio}}},"asset://untyped"}}});
  auto media = m.entries()[0].toMap()["media"].toList();
  QCOMPARE(media.size(),4);
  QVERIFY(media[0].toMap()["itemKey"] != media[1].toMap()["itemKey"]);
  QCOMPARE(media[0].toMap()["locator"], media[1].toMap()["locator"]);
  QCOMPARE(media[0].toMap()["kind"].toString(),"image");
  QCOMPARE(media[0].toMap()["locator"].toMap()["asset_id"].toString(),"asset-one");
  QVERIFY(m.entries()[0].toMap()["text"].toString().contains("asset://untyped"));
  m.ingest("a",{{"type","output_update"},{"job_id","a"},{"node_id","n"},{"output_name","result"},{"disposition","replace"},{"value",QJsonObject{{"type","image"},{"uri",42}}}});
  QVERIFY(m.entries()[0].toMap()["media"].toList().isEmpty());
  QVERIFY(m.entries()[0].toMap()["text"].toString().contains("42"));
  const QJsonObject largeVideo{{"type","video"},{"uri",QString("data:video/mp4;base64,") + QString(700000,'a')}};
  m.ingest("a",{{"type","output_update"},{"job_id","a"},{"node_id","n"},{"output_name","result"},{"disposition","replace"},{"value",largeVideo}});
  const auto largeMedia = m.entries().last().toMap()["media"].toList();
  QCOMPARE(largeMedia.size(),1);
  QCOMPARE(largeMedia[0].toMap()["locator"].toMap()["uri"].toString(),largeVideo["uri"].toString());
  QJsonValue deep = image;
  for (int i=0;i<10;++i) { deep = QJsonObject{{"nested",deep}}; }
  m.ingest("a",{{"type","node_update"},{"job_id","a"},{"node_id","n"},{"status","completed"},{"result",QJsonObject{{"deep",deep}}}});
  QVERIFY(m.entries().last().toMap()["media"].toList().isEmpty());
  QJsonArray many;
  for (int i=0;i<30;++i) { many.append(QJsonObject{{"type","image"},{"asset_id",QString::number(i)}}); }
  m.ingest("a",{{"type","job_update"},{"job_id","a"},{"status","completed"},{"result",QJsonObject{{"images",many}}}});
  QCOMPARE(m.entries().last().toMap()["media"].toList().size(),30);
 }
 void collectionsKeepOccurrencesMixedTextAndStableRows() {
  RunOutputModel model; model.beginRun("stream");
  const QJsonObject image{{"type", "image"}, {"asset_id", "0123456789abcdef0123456789abcdef"}};
  const QJsonArray values{image, image, "Mixed caption", QJsonObject{{"nested", QJsonArray{image, 42}}, {"title", "Preserved title"}}};
  const auto original = values;
  const auto send = [&](const QJsonValue &value) { model.ingest("stream", {{"type", "output_update"}, {"job_id", "stream"}, {"node_id", "node"}, {"output_name", "value"}, {"value", value}}); };
  send(values);
  QCOMPARE(values, original);
  const auto first = model.entries().last().toMap();
  const auto items = first["items"].toList();
  QCOMPARE(items.size(), 6);
  QCOMPARE(items[2].toMap()["text"].toString(), QString("Mixed caption"));
  QVERIFY(first["text"].toString().contains("Preserved title"));
  QVERIFY(first["text"].toString().contains("42"));
  QVERIFY(items[0].toMap()["itemKey"] != items[1].toMap()["itemKey"]);
  QCOMPARE(model.collections()->rowCount(), 1);
  QSignalSpy reset(model.collections(), &QAbstractItemModel::modelReset);
  QSignalSpy changed(model.collections(), &QAbstractItemModel::dataChanged);
  model.ingest("stream", {{"type", "log_update"}, {"job_id", "stream"}, {"content", "unrelated"}});
  QCOMPARE(reset.size(), 0); QCOMPARE(changed.size(), 0);
  send(image);
  QCOMPARE(model.collections()->rowCount(), 1);
  QCOMPARE(reset.size(), 0); QCOMPARE(changed.size(), 1);
  const auto media = model.entries()[0].toMap()["media"].toList();
  QCOMPARE(media.size(), 4);
  QCOMPARE(media[0].toMap()["itemKey"], items[0].toMap()["itemKey"]);
  QVERIFY(media[0].toMap()["itemKey"] != media[3].toMap()["itemKey"]);
  send("Trailing stream caption");
  QVERIFY(model.entries()[0].toMap()["text"].toString().contains("Trailing stream caption"));
  QCOMPARE(model.entries()[0].toMap()["media"].toList().size(), 4);
 }
 void boundedPreviewDoesNotMutateInputOrHideLaterMixedText() {
  RunOutputModel model; model.beginRun("large");
  QJsonArray many;
  for (int i = 0; i < 10000; ++i) { many.append(QJsonObject{{"type", "image"}, {"asset_id", QString::number(i, 16).rightJustified(32, '0')}}); }
  const auto original = many;
  model.ingest("large", {{"type", "output_update"}, {"job_id", "large"}, {"node_id", "node"}, {"output_name", "value"}, {"value", many}});
  QCOMPARE(many, original);
  QCOMPARE(model.entries().last().toMap()["media"].toList().size(), 256);
  QVERIFY(!model.entries().last().toMap()["previewNotice"].toString().isEmpty());
  const QJsonObject image{{"type", "image"}, {"uri", QString("data:image/png;base64,") + QString(700000, 'a')}};
  model.ingest("large", {{"type", "output_update"}, {"job_id", "large"}, {"node_id", "node"}, {"output_name", "value"}, {"disposition", "replace"},
    {"value", QJsonArray{image, image, image, "Visible after oversized media"}}});
  const auto entry = model.entries().last().toMap();
  QCOMPARE(entry["media"].toList().size(), 2);
  QVERIFY(entry["text"].toString().contains("Visible after oversized media"));
  QVERIFY(!entry["previewNotice"].toString().isEmpty());
 }
 void boundedNestedRenderers() {
  RunOutputModel model; model.beginRun("nested");
  auto send = [&](QJsonValue value) {
   model.ingest("nested", {{"type", "output_update"}, {"job_id", "nested"}, {"node_id", "node"}, {"disposition", "replace"}, {"value", value}});
   return model.entries().last().toMap();
  };
  auto entry = send(QJsonObject{{"nested", QJsonObject{{"message", "**Hello**"}}}});
  QCOMPARE(entry["fields"].toList()[0].toMap()["output"].toMap()["renderer"].toString(), QString("object"));
  QJsonValue deep = "end";
  for (int i = 0; i < 100; ++i) { deep = QJsonObject{{"child", deep}}; }
  entry = send(deep);
  auto leaf = entry;
  int levels = 0;
  while (leaf["renderer"] == "object") {
    QVERIFY(++levels <= 8);
    leaf = leaf["fields"].toList()[0].toMap()["output"].toMap();
  }
  QCOMPARE(leaf["text"].toString(), QString("[Preview truncated]"));
  QJsonObject wide;
  for (int i = 0; i < 10000; ++i) { wide[QString::number(i)] = "value"; }
  entry = send(wide);
  QVERIFY(entry["fields"].toList().size() <= 256);
  QVERIFY(entry["objectNotice"].toString().contains("truncated"));
  entry = send(QJsonArray{QJsonObject{{"type", "chunk"}, {"content_type", "text"}, {"content", "Hello"}}, QJsonObject{{"type", "chunk"}, {"content_type", "tool_call"}, {"content", "search"}}});
  QCOMPARE(entry["renderer"].toString(), QString("sequence"));
  QCOMPARE(entry["children"].toList()[0].toMap()["text"].toString(), QString("Hello"));
 }
 void missingDataTypesRenderers() {
  RunOutputModel model; model.beginRun("types");
  auto send = [&](QJsonValue value) {
   model.ingest("types", {{"type", "output_update"}, {"job_id", "types"}, {"node_id", "node"}, {"disposition", "replace"}, {"value", value}});
   return model.entries().last().toMap();
  };

  // model_3d: valid ref, asset with model/* MIME, and empty ref JSON fallback.
  const auto model3d = send(QJsonObject{{"type", "model_3d"}, {"uri", "https://example.com/meshes/robot.glb"}});
  QCOMPARE(model3d["renderer"].toString(), QString("model_3d"));
  QCOMPARE(model3d["model3d"].value<OutputModel3D>().filename, QString("robot.glb"));
  QCOMPARE(model3d["model3d"].value<OutputModel3D>().format, QString("glb"));
  const auto modelAsset = send(QJsonObject{{"type", "asset"}, {"mime_type", "model/gltf-binary"}, {"asset_id", "abc123def456"}});
  QCOMPARE(modelAsset["renderer"].toString(), QString("model_3d"));
  const auto emptyModel = send(QJsonObject{{"type", "model_3d"}});
  QCOMPARE(emptyModel["renderer"].toString(), QString("json"));

  // document: inline text, UTF-8 byte array, Uint8Array object, PDF bytes, HTTP link, empty fallback.
  const auto docText = send(QJsonObject{{"type", "document"}, {"name", "notes.md"}, {"text", "# Hello\nBody"}});
  QCOMPARE(docText["renderer"].toString(), QString("document"));
  QCOMPARE(docText["document"].value<OutputDocument>().title, QString("notes.md"));
  QCOMPARE(docText["document"].value<OutputDocument>().hasInlineText, true);
  QCOMPARE(docText["document"].value<OutputDocument>().inlineText, QString("# Hello\nBody"));

  const auto docBytes = send(QJsonObject{{"type", "document"}, {"data", QJsonArray{72, 105, 33}}});
  QCOMPARE(docBytes["renderer"].toString(), QString("document"));
  QCOMPARE(docBytes["document"].value<OutputDocument>().inlineText, QString("Hi!"));

  const auto docTypedArray = send(QJsonObject{{"type", "document"}, {"data", QJsonObject{{"0", 79}, {"1", 75}}}});
  QCOMPARE(docTypedArray["renderer"].toString(), QString("document"));
  QCOMPARE(docTypedArray["document"].value<OutputDocument>().inlineText, QString("OK"));

  const auto docPdf = send(QJsonObject{{"type", "document"}, {"name", "spec.pdf"}, {"data", QJsonArray{37, 80, 68, 70, 45, 49, 46, 52}}});
  QCOMPARE(docPdf["renderer"].toString(), QString("document"));
  QCOMPARE(docPdf["document"].value<OutputDocument>().isPdf, true);
  QCOMPARE(docPdf["document"].value<OutputDocument>().hasInlineText, false);

  const auto docHttp = send(QJsonObject{{"type", "document"}, {"uri", "https://host/report.pdf"}});
  QCOMPARE(docHttp["renderer"].toString(), QString("document"));
  QCOMPARE(docHttp["document"].value<OutputDocument>().isPdf, true);
  QCOMPARE(docHttp["text"].toString(), QString("[Open document](https://host/report.pdf)"));

  const auto emptyDoc = send(QJsonObject{{"type", "document"}});
  QCOMPARE(emptyDoc["renderer"].toString(), QString("json"));

  // sketch: inline compositing with ntlayer: + ancestor visibility, untyped inline, and ref-only.
  auto makePngUrl = [](QColor c) {
    QImage img(8, 8, QImage::Format_ARGB32); img.fill(c);
    QByteArray png; QBuffer buf(&png); buf.open(QIODevice::WriteOnly); img.save(&buf, "PNG");
    return QStringLiteral("data:image/png;base64,") + QString::fromLatin1(png.toBase64());
  };
  const QJsonObject visibleLayerPayload{{"image", makePngUrl(Qt::green)},
    {"bounds", QJsonObject{{"x", 0}, {"y", 0}, {"width", 16}, {"height", 16}}}};
  const QString visibleNtLayer = QStringLiteral("ntlayer:") + QString::fromLatin1(
      QJsonDocument(visibleLayerPayload).toJson(QJsonDocument::Compact).toBase64());
  const QJsonObject sketchDoc{
    {"canvas", QJsonObject{{"width", 16}, {"height", 16}, {"backgroundColor", "#000000"}}},
    {"layers", QJsonArray{
      QJsonObject{{"id", "l1"}, {"type", "raster"}, {"visible", true}, {"opacity", 1.0}, {"data", visibleNtLayer}},
      QJsonObject{{"id", "g1"}, {"type", "group"}, {"visible", false}},
      QJsonObject{{"id", "l2"}, {"type", "raster"}, {"visible", true}, {"parentId", "g1"}, {"data", makePngUrl(Qt::red)}}
    }},
    {"activeLayerId", "l1"}
  };
  const auto sketch = send(QJsonObject{{"type", "sketch"}, {"name", "Hero"}, {"document", sketchDoc}});
  QCOMPARE(sketch["renderer"].toString(), QString("sketch"));
  const auto sketchValue = sketch["sketch"].value<OutputSketch>();
  QCOMPARE(sketchValue.width, 16);
  QCOMPARE(sketchValue.height, 16);
  QCOMPARE(sketchValue.layerCount, 3);
  QCOMPARE(sketchValue.visibleLayerCount, 1);
  const QString previewUri = sketchValue.previewUri;
  QVERIFY(previewUri.startsWith("data:image/png;base64,"));
  QImage composited;
  QVERIFY(composited.loadFromData(QByteArray::fromBase64(previewUri.section(',', 1).toLatin1())));
  QCOMPARE(composited.pixelColor(4, 4), QColor(Qt::green));

  const auto untypedSketch = send(sketchDoc);
  QCOMPARE(untypedSketch["renderer"].toString(), QString("sketch"));
  const auto refSketch = send(QJsonObject{{"type", "sketch"}, {"sketch_id", "sk1234567890"}});
  QCOMPARE(refSketch["renderer"].toString(), QString("sketch"));
  QVERIFY(refSketch["sketch"].value<OutputSketch>().summary.contains("sk1234567890"));

  // timeline: inline sequence with tracks/clips/markers, untyped inline, and ref-only.
  const QJsonObject seqDoc{
    {"name", "Launch Cut"}, {"width", 1920}, {"height", 1080}, {"fps", 30}, {"durationMs", 10000},
    {"tracks", QJsonArray{
      QJsonObject{{"id", "v1"}, {"name", "Video 1"}, {"kind", "video"}},
      QJsonObject{{"id", "a1"}, {"name", "Music"}, {"kind", "audio"}}
    }},
    {"clips", QJsonArray{
      QJsonObject{{"id", "c1"}, {"trackId", "v1"}, {"startMs", 0}, {"durationMs", 4000}},
      QJsonObject{{"id", "c2"}, {"trackId", "v1"}, {"startMs", 4500}, {"durationMs", 5500}},
      QJsonObject{{"id", "c3"}, {"trackId", "a1"}, {"startMs", 0}, {"durationMs", 10000}}
    }},
    {"markers", QJsonArray{QJsonObject{{"timeMs", 4000}, {"label", "Beat"}}}}
  };
  const auto timeline = send(QJsonObject{{"type", "timeline"}, {"sequence", seqDoc}});
  QCOMPARE(timeline["renderer"].toString(), QString("timeline"));
  const auto tlValue = timeline["timeline"].value<OutputTimeline>();
  QCOMPARE(tlValue.name, QString("Launch Cut"));
  QCOMPARE(tlValue.tracks.size(), 2);
  QCOMPARE(tlValue.tracks[0].clips.size(), 2);
  QVERIFY(tlValue.meta.contains("1920"));
  QVERIFY(tlValue.stats.contains("2 tracks"));
  QVERIFY(tlValue.stats.contains("3 clips"));
  const auto untypedTimeline = send(seqDoc);
  QCOMPARE(untypedTimeline["renderer"].toString(), QString("timeline"));
  const auto refTimeline = send(QJsonObject{{"type", "timeline"}, {"timeline_id", "tl9876543210"}});
  QCOMPARE(refTimeline["renderer"].toString(), QString("timeline"));
  QVERIFY(refTimeline["timeline"].value<OutputTimeline>().summary.contains("tl9876543210"));

  // plotly_config: carries the parsed chart and indented JSON text.
  const auto plotly = send(QJsonObject{{"type", "plotly_config"},
    {"config", QJsonObject{{"data", QJsonArray{QJsonObject{{"type", "bar"}, {"x", QJsonArray{"A", "B"}}, {"y", QJsonArray{10, 20}}}}},
                           {"layout", QJsonObject{{"title", "Revenue"}}}}}});
  QCOMPARE(plotly["renderer"].toString(), QString("plotly"));
  const auto chart = plotly["chart"].value<OutputChart>();
  QCOMPARE(chart.title, QString("Revenue"));
  QCOMPARE(chart.traces.size(), size_t(1));
  QCOMPARE(chart.traces[0].ys, (std::vector<double>{10, 20}));
  QVERIFY(plotly["text"].toString().contains("Revenue"));

  // segmentation_result: object fields with "type" stripped and nested image mask.
  const auto seg = send(QJsonObject{{"type", "segmentation_result"},
    {"label", "cat"}, {"score", 0.95}, {"mask", QJsonObject{{"type", "image"}, {"uri", makePngUrl(Qt::blue)}}}});
  QCOMPARE(seg["renderer"].toString(), QString("object"));
  const auto segFields = seg["fields"].toList();
  QCOMPARE(segFields.size(), 3);
  for (const auto &f : segFields) { QVERIFY(f.toMap()["name"].toString() != "type"); }

  // classification_result: single text and array table.
  const auto clsSingle = send(QJsonObject{{"type", "classification_result"}, {"label", "dog"}, {"score", 0.9125}});
  QCOMPARE(clsSingle["renderer"].toString(), QString("text"));
  QCOMPARE(clsSingle["text"].toString(), QString("dog: 0.9125"));
  const auto clsList = send(QJsonArray{
    QJsonObject{{"type", "classification_result"}, {"label", "dog"}, {"score", 0.91}},
    QJsonObject{{"type", "classification_result"}, {"label", "cat"}, {"score", 0.09}}
  });
  QCOMPARE(clsList["renderer"].toString(), QString("dataframe"));
  QCOMPARE(clsList["tableColumns"].toList(), QVariantList({"label", "score"}));
  QCOMPARE(clsList["tableRows"].toList().size(), 2);

  // raw svg: rasterizes to PNG image and strips script/event handlers.
  const auto rawSvg = send(QJsonObject{{"type", "svg"},
    {"data", "<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32'><script>alert(1)</script><rect width='32' height='32' fill='#ff0000' onclick='evil()'/></svg>"}});
  QCOMPARE(rawSvg["items"].toList().size(), 1);
  QCOMPARE(rawSvg["items"].toList()[0].toMap()["kind"].toString(), QString("image"));
 }
 void validationIssuesExtractAndHumanize() {
  const QJsonObject structured{
    {"type", "job_update"}, {"status", "failed"},
    {"validation_issues", QJsonArray{
      QJsonObject{{"node_id", "bg"}, {"property", "model"}, {"code", "unset_model"},
        {"message", "Property \"model\" requires a image_model to be selected — assign {type: \"image_model\", provider, id, name} (the field is `id`, not `model_id`). `find_model` answers this shape."}},
      QJsonObject{{"node_id", "n2"}, {"property", "prompt"}, {"code", "required"},
        {"message", "Required dynamic input \"prompt\" is not set"}}
    }}};
  const auto issues = extractValidationIssues(structured);
  QCOMPARE(issues.size(), 2);
  QCOMPARE(issues[0].nodeId, QString("bg"));
  QCOMPARE(issues[0].property, QString("model"));
  QCOMPARE(issues[0].message, QString("Select an image model"));
  QVERIFY(!issues[0].message.contains("find_model"));
  QCOMPARE(issues[1].nodeId, QString("n2"));
  QCOMPARE(issues[1].property, QString("prompt"));
  QCOMPARE(issues[1].message, QString("Required field is not set"));

  // Fallback parsing from formatted error string without validation_issues array.
  const QJsonObject textOnly{
    {"type", "job_update"}, {"status", "failed"},
    {"error", "Graph validation failed with 1 issue(s):\n  - Property \"model\" requires a video_model to be selected — assign {type: \"video_model\"} on node \"vid1\" (nodetool.video.TextToVideo)"}};
  const auto parsed = extractValidationIssues(textOnly);
  QCOMPARE(parsed.size(), 1);
  QCOMPARE(parsed[0].nodeId, QString("vid1"));
  QCOMPARE(parsed[0].property, QString("model"));
  QCOMPARE(parsed[0].message, QString("Select a video model"));

  QVERIFY(isUnsetModelValue(QJsonValue::Null));
  QVERIFY(isUnsetModelValue(QJsonObject{{"type", "image_model"}, {"provider", "empty"}, {"id", ""}}));
  QVERIFY(!isUnsetModelValue(QJsonObject{{"type", "image_model"}, {"provider", "fal"}, {"id", "bria"}}));
  QVERIFY(!isUnsetModelValue(QJsonObject{{"type", "hf.image"}, {"repo_id", "org/model"}}));
 }
 void validationIssuesClearForBatchedFixes() {
  // A wire dropped on a card row and a node picked for a dragged wire both
  // send a batch ending in addEdge. It must clear the field as a plain addEdge does.
  const QJsonObject rowDrop{{"op", "batch"}, {"commands", QJsonArray{
    QJsonObject{{"op", "setNodeField"}, {"id", "n2"}, {"field", "ui_properties"}, {"value", QJsonObject{}}},
    QJsonObject{{"op", "addEdge"}, {"edge", QJsonObject{{"source", "n1"}, {"sourceHandle", "output"}, {"target", "n2"}, {"targetHandle", "prompt"}}}}}}};
  const auto rowFix = validationResolution(rowDrop);
  QVERIFY(!rowFix.all);
  QCOMPARE(rowFix.fields.size(), 1);
  QCOMPARE(rowFix.fields[0], (QPair<QString, QString>{"n2", "prompt"}));

  const auto nested = validationResolution({{"op", "batch"}, {"commands", QJsonArray{
    QJsonObject{{"op", "batch"}, {"commands", QJsonArray{QJsonObject{{"op", "setProperty"}, {"id", "img"}, {"name", "width"}, {"value", 64}},
                                                          QJsonObject{{"op", "setProperty"}, {"id", "img"}, {"name", "height"}, {"value", 64}}}}}}}});
  QCOMPARE(nested.fields.size(), 2);
  QCOMPARE(nested.fields[1], (QPair<QString, QString>{"img", "height"}));

  const auto moved = validationResolution({{"op", "reconnectEdge"}, {"id", "e1"},
    {"connection", QJsonObject{{"source", "a"}, {"sourceHandle", "output"}, {"target", "b"}, {"targetHandle", "image"}}}});
  QCOMPARE(moved.fields, (QVector<QPair<QString, QString>>{{"b", "image"}}));
  QCOMPARE(validationResolution({{"op", "removeNodes"}, {"ids", QJsonArray{"x"}}}).fields,
           (QVector<QPair<QString, QString>>{{"x", QString{}}}));
  QVERIFY(validationResolution({{"op", "replaceGraph"}}).all);
  QVERIFY(validationResolution({{"op", "moveNodes"}}).fields.isEmpty());
 }
 void textChunksRenderContent() {
  RunOutputModel model; model.beginRun("chunks");
  const QJsonArray chunks{QJsonObject{{"type", "chunk"}, {"content_type", "text"}, {"content", "Hello "}},
    QJsonObject{{"type", "chunk"}, {"content_type", "text"}, {"content", "world"}}};
  model.ingest("chunks", {{"type", "output_update"}, {"job_id", "chunks"}, {"node_id", "node"}, {"value", chunks}});
  QCOMPARE(model.entries().last().toMap()["renderer"].toString(), QString("text"));
  QCOMPARE(model.entries().last().toMap()["text"].toString(), QString("Hello world"));
 }
 void clearActiveRun() {
  RunOutputModel m; m.beginRun("active");
  const QJsonObject log{{"type","log_update"},{"job_id","active"},{"job_seq",2},{"content","before clear"},{"severity","info"}};
  m.ingest("active",{{"type","job_update"},{"job_id","active"},{"job_seq",1},{"status","running"}});
  m.ingest("active",log);
  m.beginRun("complete");
  m.ingest("complete",{{"type","job_update"},{"job_id","complete"},{"status","completed"}});
  m.clear();
  QCOMPARE(m.runs().size(),1);
  QCOMPARE(m.selectedRunId(),"active");
  QCOMPARE(m.runs()[0].toMap()["status"].toString(),"running");
  QVERIFY(m.entries().isEmpty());
  m.ingest("active",log);
  QVERIFY(m.entries().isEmpty());
  m.ingest("active",{{"type","output_update"},{"job_id","active"},{"job_seq",3},{"node_id","node"},{"node_name","Text"},{"output_name","text"},{"output_type","str"},{"metadata",QJsonObject{}},{"value","after clear"}});
  QCOMPARE(m.entries().size(),1);
  QCOMPARE(m.entries()[0].toMap()["text"].toString(),"after clear");
  m.ingest("active",{{"type","job_update"},{"job_id","active"},{"job_seq",4},{"status","completed"}});
  QVERIFY(m.runs()[0].toMap()["terminal"].toBool());
  QCOMPARE(m.entries().size(),2);
  m.clear(); QVERIFY(m.runs().isEmpty()); QVERIFY(m.selectedRunId().isEmpty());
 }
 void capsAndClear() {
  RunOutputModel m; m.beginRun("a");
  for (int i=0;i<510;++i) {
   m.ingest("a",{{"type","log_update"},{"job_id","a"},{"content",QString(70000,'x')},{"severity","info"}});
  }
  QVERIFY(m.entries().size()<=500);
  qsizetype chars = 0;
  for (const auto &entry : m.entries()) { chars += entry.toMap()["text"].toString().size(); }
  QVERIFY(chars <= 4 * 1024 * 1024 + 100);
  QCOMPARE(m.entries().first().toMap()["kind"].toString(),"notice");
  QVERIFY(m.entries().last().toMap()["text"].toString().size()<66000);
  QVERIFY(m.runs()[0].toMap()["truncated"].toBool());
  for (int i=0;i<25;++i) { m.beginRun(QString::number(i)); }
  QCOMPARE(m.runs().size(),20);
  m.selectRun("a"); QCOMPARE(m.selectedRunId(),"24");
  for (int i=5;i<25;++i) {
   m.ingest(QString::number(i),{{"type","job_update"},{"job_id",QString::number(i)},{"status","completed"}});
  }
  m.clear(); QVERIFY(m.runs().isEmpty()); QVERIFY(m.entries().isEmpty()); QVERIFY(m.selectedRunId().isEmpty());
 }
};
QTEST_MAIN(RunOutputModelTests)
#include "RunOutputModelTests.moc"
