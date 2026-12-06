#include "PcmStream.h"
#include <QtTest>
#include <QBuffer>
#include <QAudioDevice>
#include <QtEndian>
#include <QJsonArray>
#include <QJsonDocument>
#include <QPersistentModelIndex>
#include "run/RunOutputModel.h"
using namespace nodetool::node_editor;
using namespace nodetool::outputviews;
struct SinkRecord {
 QAudioFormat supported;
 QAudioFormat configured;
 QByteArray bytes;
 qint64 writeLimit = 1000000;
 qsizetype capacity = 1000000;
 qsizetype buffered = 0;
 bool trackBuffered = false;
 qsizetype largestWrite = 0;
 bool drain = true;
 bool error = false;
 int starts = 0;
 int stops = 0;
};
class RecordingSink final : public PcmSink {
public:
 // native-rules #1: std::shared_ptr without a comment explaining why unique ownership is impossible
 explicit RecordingSink(std::shared_ptr<SinkRecord> record) : record(std::move(record)) {}
 QAudioFormat preferredFormat() const override { return record->supported; }
 bool supports(const QAudioFormat &format) const override { return format == record->supported; }
 bool start(const QAudioFormat &format) override { record->configured = format; ++record->starts; return true; }
 qsizetype capacityBytes() const override { return std::max<qsizetype>(0, record->capacity - record->buffered); }
 qsizetype bufferedBytes() const override { return record->buffered; }
 qint64 write(QByteArrayView bytes) override {
  if (record->writeLimit < 0) { return -1; }
  const auto size = std::min<qsizetype>(bytes.size(), record->writeLimit);
  record->bytes.append(bytes.data(), size); record->largestWrite = std::max(record->largestWrite, bytes.size()); if (record->trackBuffered) { record->buffered += size; } return size;
 }
 bool drained() const override { return record->drain && record->buffered == 0; }
 bool failed() const override { return record->error; }
 void stop() override { ++record->stops; record->buffered = 0; }
 // native-rules #1: std::shared_ptr without a comment explaining why unique ownership is impossible
 std::shared_ptr<SinkRecord> record;
};
// native-rules #1: std::shared_ptr without a comment explaining why unique ownership is impossible
static std::shared_ptr<SinkRecord> attach(PcmStream &player, int rate = 24000, int channels = 1, QAudioFormat::SampleFormat format = QAudioFormat::Float) {
 // native-rules #1: std::shared_ptr without a comment explaining why unique ownership is impossible
 auto record = std::make_shared<SinkRecord>(); record->supported.setSampleRate(rate); record->supported.setChannelCount(channels); record->supported.setSampleFormat(format);
 player.setSinkFactory([record] { return std::make_unique<RecordingSink>(record); }); return record;
}
static QJsonObject samples(int frames, bool done = false, int rate = 24000, int channels = 1) {
 QByteArray data(frames * channels * 2, '\0');
 for (int i = 0; i < frames * channels; ++i) { qToLittleEndian<qint16>(static_cast<qint16>((i % 100) * 100), data.data() + i * 2); }
 return {{"content", QString::fromLatin1(data.toBase64())}, {"done", done}, {"content_metadata", QJsonObject{{"encoding", "pcm16le"}, {"sample_rate", rate}, {"channels", channels}}}};
}
static PcmChunk wireChunk(const QJsonObject &obj) { return PcmChunk::fromJson(obj); }
static PcmChunk sampleChunk(int frames, bool done = false, int rate = 24000, int channels = 1) {
 return wireChunk(samples(frames, done, rate, channels));
}

class PcmStreamTest : public QObject {
 Q_OBJECT
private slots:
 void mixedPreviewBytePressureKeepsPcmControls() {
  PcmQueue queue; RunOutputModel model(nullptr, &queue);
  // native-rules #1: std::shared_ptr without a comment explaining why unique ownership is impossible
  auto record = std::make_shared<SinkRecord>(); record->supported.setSampleRate(24000); record->supported.setChannelCount(1); record->supported.setSampleFormat(QAudioFormat::Float); record->drain = false;
  model.setPcmSinkFactory([record] { return std::make_unique<RecordingSink>(record); }); model.beginRun("mixed");
  auto chunk = samples(1024); chunk["type"] = "chunk"; chunk["content_type"] = "audio";
  const QJsonObject preview{{"type", "image"}, {"data", QString(1536 * 1024, QLatin1Char('A'))}};
  for (const auto &node : {"a", "b", "c"}) { model.ingest("mixed", {{"job_id", "mixed"}, {"type", "output_update"}, {"node_id", node}, {"output_name", "chunk"}, {"value", QJsonArray{chunk, preview}}}); }
  qsizetype bytes = 0; int controls = 0;
  for (const auto &value : model.entries()) {
   const auto entry = value.toMap(); bytes += entry["text"].toString().size() + QJsonDocument::fromVariant(entry["media"]).toJson(QJsonDocument::Compact).size();
   if (entry["pcmController"].value<QObject *>()) { ++controls; }
  }
  QCOMPARE(controls, 3); QVERIFY(bytes <= 4 * 1024 * 1024); QCOMPARE(record->starts, 1);
  for (const auto &node : {"a", "b", "c"}) { auto player = qobject_cast<PcmStream *>(model.pcmFor(node, "chunk")); QVERIFY(player); QVERIFY(player->playing()); }
 }
 void historyEvictionKeepsAudibleAndQueuedControls_data() {
  QTest::addColumn<int>("logSize");
  QTest::newRow("entry-bound") << 0;
  QTest::newRow("byte-bound") << 65536;
 }
 void historyEvictionKeepsAudibleAndQueuedControls() {
  QFETCH(int, logSize);
  PcmQueue queue; RunOutputModel model(nullptr, &queue);
  // native-rules #1: std::shared_ptr without a comment explaining why unique ownership is impossible
  auto record = std::make_shared<SinkRecord>(); record->supported.setSampleRate(24000); record->supported.setChannelCount(1); record->supported.setSampleFormat(QAudioFormat::Float); record->drain = false;
  model.setPcmSinkFactory([record] { return std::make_unique<RecordingSink>(record); });
  model.setLiveNodes({"a", "b"}); model.beginRun("history");
  auto value = samples(1024); value["type"] = "chunk"; value["content_type"] = "audio";
  for (const auto &node : {"a", "b"}) { model.ingest("history", {{"job_id", "history"}, {"type", "output_update"}, {"node_id", node}, {"output_name", "chunk"}, {"value", value}}); }
  auto first = qobject_cast<PcmStream *>(model.pcmFor("a", "chunk")), second = qobject_cast<PcmStream *>(model.pcmFor("b", "chunk"));
  QVERIFY(first); QVERIFY(second); QVERIFY(first->playing() && !first->queued()); QVERIFY(second->queued()); QVERIFY(!record->bytes.isEmpty());
  auto rows = model.richEntries(); QPersistentModelIndex firstRow(rows->index(0, 0)), secondRow(rows->index(1, 0)); QVERIFY(firstRow.isValid()); QVERIFY(secondRow.isValid());
  for (int i = 0; i < 600; ++i) { model.ingest("history", {{"job_id", "history"}, {"type", "log_update"}, {"content", QString("Log %1 ").arg(i) + QString(logSize, QLatin1Char('x'))}}); }
  QVERIFY(model.entries().size() <= 500);
  qsizetype bytes = 0;
  for (const auto &value : model.entries()) { const auto entry = value.toMap(); bytes += entry["text"].toString().size() + QJsonDocument::fromVariant(entry["media"]).toJson(QJsonDocument::Compact).size(); }
  QVERIFY(bytes <= 4 * 1024 * 1024);
  bool firstRepresented = false, secondRepresented = false;
  for (const auto &value : model.entries()) {
   const auto controller = value.toMap()["pcmController"].value<QObject *>();
   firstRepresented = firstRepresented || controller == first; secondRepresented = secondRepresented || controller == second;
  }
  QVERIFY2(firstRepresented && secondRepresented, "Bounded history must retain controls for active and queued PCM");
  QVERIFY(firstRow.isValid()); QVERIFY(secondRow.isValid());
  QCOMPARE(rows->data(firstRow, Qt::UserRole + 4).toMap()["pcmController"].value<QObject *>(), static_cast<QObject *>(first));
  QCOMPARE(rows->data(secondRow, Qt::UserRole + 4).toMap()["pcmController"].value<QObject *>(), static_cast<QObject *>(second));
  QVERIFY(first->playing() && !first->queued()); QVERIFY(second->queued()); QCOMPARE(record->starts, 1);
 }
 void cancellationClearsScopedPcmAndRejectsLateFrames() {
  PcmQueue queue; RunOutputModel model(nullptr, &queue);
  // native-rules #1: std::shared_ptr without a comment explaining why unique ownership is impossible
  auto record = std::make_shared<SinkRecord>(); record->supported.setSampleRate(24000); record->supported.setChannelCount(1); record->supported.setSampleFormat(QAudioFormat::Float); record->drain = false;
  model.setPcmSinkFactory([record] { return std::make_unique<RecordingSink>(record); }); model.beginRun("run");
  auto value = samples(1024); value["type"] = "chunk"; value["content_type"] = "audio";
  auto event = [value](QString node) { return QJsonObject{{"job_id", "run"}, {"type", "output_update"}, {"node_id", node}, {"output_name", "chunk"}, {"value", value}}; };
  model.ingest("run", event("a")); model.ingest("run", event("b"));
  QPointer<PcmStream> first = qobject_cast<PcmStream *>(model.pcmFor("a", "chunk"));
  QVERIFY(first); QCOMPARE(record->starts, 1);
  model.ingest("run", {{"job_id", "run"}, {"type", "job_update"}, {"status", "cancelled"}});
  QVERIFY(!model.pcmFor("a", "chunk")); QVERIFY(!model.pcmFor("b", "chunk"));
  if (first) { QCOMPARE(first->queuedFrames(), 0); QVERIFY(!first->playing()); }
  QCOMPARE(record->starts, 1);
  for (const auto &entry : model.entries()) { QVERIFY(!entry.toMap()["pcmController"].value<QObject *>()); }
  model.ingest("run", event("a")); QVERIFY(!model.pcmFor("a", "chunk")); QCOMPARE(record->starts, 1);
 }
 void nonPcmReplacementReleasesQueue() {
  for (const auto replacement : {QJsonValue("replacement text"), QJsonValue(QJsonArray{}), QJsonValue(QJsonObject{{"type", "audio"}, {"uri", "asset://completed"}})}) {
   PcmQueue queue; RunOutputModel model(nullptr, &queue);
   // native-rules #1: std::shared_ptr without a comment explaining why unique ownership is impossible
   auto record = std::make_shared<SinkRecord>(); record->supported.setSampleRate(24000); record->supported.setChannelCount(1); record->supported.setSampleFormat(QAudioFormat::Float); record->drain = false;
   model.setPcmSinkFactory([record] { return std::make_unique<RecordingSink>(record); }); model.beginRun("run");
   auto value = samples(1024); value["type"] = "chunk"; value["content_type"] = "audio";
   for (const auto &node : {"a", "b"}) { model.ingest("run", {{"job_id", "run"}, {"type", "output_update"}, {"node_id", node}, {"output_name", "chunk"}, {"value", value}}); }
   auto first = qobject_cast<PcmStream *>(model.pcmFor("a", "chunk")); auto second = qobject_cast<PcmStream *>(model.pcmFor("b", "chunk"));
   QVERIFY(first); QVERIFY(second); QVERIFY(second->queued());
   model.ingest("run", {{"job_id", "run"}, {"type", "output_update"}, {"node_id", "a"}, {"output_name", "chunk"}, {"value", replacement}, {"disposition", "replace"}});
   QVERIFY(!first->playing()); QVERIFY(queue.active(second)); QCOMPARE(record->starts, 2);
  }
 }
 void replacementPreservesStopAndClearsReplay() {
  PcmQueue queue; RunOutputModel model(nullptr, &queue);
  // native-rules #1: std::shared_ptr without a comment explaining why unique ownership is impossible
  auto record = std::make_shared<SinkRecord>(); record->supported.setSampleRate(24000); record->supported.setChannelCount(1); record->supported.setSampleFormat(QAudioFormat::Float); record->drain = false;
  model.setPcmSinkFactory([record] { return std::make_unique<RecordingSink>(record); }); model.beginRun("run");
  auto event = [](QJsonObject value, QString disposition) { value["type"] = "chunk"; value["content_type"] = "audio"; return QJsonObject{{"job_id", "run"}, {"type", "output_update"}, {"node_id", "n"}, {"output_name", "chunk"}, {"value", value}, {"disposition", disposition}}; };
  model.ingest("run", event(samples(1024), "append"));
  auto player = qobject_cast<PcmStream *>(model.pcmFor("n", "chunk")); QVERIFY(player); QCOMPARE(record->starts, 1);
  player->stop(); record->bytes.clear();
  model.ingest("run", event(samples(4, true), "replace"));
  QCOMPARE(model.pcmFor("n", "chunk"), static_cast<QObject *>(player)); QVERIFY(!player->playing()); QCOMPARE(record->starts, 1);
  player->start(); for (int i = 0; i < 4; ++i) { player->pump(); }
  QCOMPARE(record->bytes.size(), 4 * 4); QCOMPARE(record->starts, 2);
  model.beginRun("next"); model.selectRun("run"); QVERIFY(!model.pcmFor("n", "chunk")); QVERIFY(!player->playing());
 }
 void sharedQueueAcrossModelsAndDestruction() {
  PcmQueue queue;
  auto first = std::make_unique<RunOutputModel>(nullptr, &queue); RunOutputModel second(nullptr, &queue);
  // native-rules #1: std::shared_ptr without a comment explaining why unique ownership is impossible
  auto a = std::make_shared<SinkRecord>(), b = std::make_shared<SinkRecord>();
  for (const auto &record : {a, b}) { record->supported.setSampleRate(24000); record->supported.setChannelCount(1); record->supported.setSampleFormat(QAudioFormat::Float); record->drain = false; }
  first->setPcmSinkFactory([a] { return std::make_unique<RecordingSink>(a); }); second.setPcmSinkFactory([b] { return std::make_unique<RecordingSink>(b); });
  first->beginRun("a"); second.beginRun("b");
  auto emitAudio = [](RunOutputModel &model, const QString &job) { auto value = samples(1024); value["type"] = "chunk"; value["content_type"] = "audio"; model.ingest(job, {{"job_id", job}, {"type", "output_update"}, {"node_id", "speaker"}, {"output_name", "chunk"}, {"value", value}}); };
  emitAudio(*first, "a"); emitAudio(second, "b"); QCOMPARE(a->starts, 1); QCOMPARE(b->starts, 0);
  first.reset(); QCOMPARE(b->starts, 1); QCOMPARE(a->stops, 1);
  auto player = qobject_cast<PcmStream *>(second.pcmFor("speaker", "chunk")); QVERIFY(player);
  player->stop(); emitAudio(second, "b"); QVERIFY(!player->playing());
  second.reset(); QVERIFY(!second.pcmFor("speaker", "chunk"));
 }
 void outputStreamsHaveDistinctControllers() {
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
 void scopesAndStop() {
  RunOutputModel model; model.beginRun("first");
  auto player = qobject_cast<PcmStream *>(model.pcm()); QVERIFY(player);
  const auto event = [](QString job) { return QJsonObject{{"job_id", job}, {"job_seq", 1}, {"type", "output_update"}, {"node_id", "n"}, {"value", QJsonObject{{"type", "chunk"}, {"content_type", "audio"}, {"content", "AAAAAA=="}}}}; };
  model.ingest("first", event("first")); QCOMPARE(model.entries().last().toMap()["renderer"].toString(), "pcm");
  player->startOnDevice(QAudioDevice{}); QCOMPARE(player->state(), "No audio output device available"); QVERIFY(!player->playing());
  player->stop(); QVERIFY(!player->playing()); QCOMPARE(player->state(), "Stopped");
  model.beginRun("second"); QVERIFY(!player->playing()); QCOMPARE(player->state(), "Ready");
  model.ingest("first", event("first")); QCOMPARE(player->state(), "Ready");
  model.reset(); model.ingest("second", event("second")); QVERIFY(model.entries().isEmpty()); QVERIFY(!player->playing());
 }
};
QTEST_GUILESS_MAIN(PcmStreamTest)
#include "PcmStreamTest.moc"
