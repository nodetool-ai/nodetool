#include "GenerationActivity.h"

#include <QDateTime>
#include <QRegularExpression>
#include <QSet>
#include <algorithm>

namespace nodetool::activity {
namespace {
// MEDIA_PREDICTION_CAPABILITIES in the web app's mediaPrediction.ts.
bool mediaCapability(const QString &capability) {
  static const QSet<QString> capabilities{"text_to_image", "image_to_image", "text_to_video", "image_to_video",
                                          "reference_to_video", "video_to_video", "extend_video", "lip_sync",
                                          "text_to_speech", "text_to_music"};
  return capabilities.contains(capability);
}

// mediaKindOf in the web app's GenerationActivityStore.ts.
QString mediaKind(const QString &capability) {
  static const QRegularExpression video(QStringLiteral("video|retake|extend|lip_sync|motion"));
  static const QRegularExpression audio(QStringLiteral("audio|speech|music|tts|voice"));
  static const QRegularExpression image(QStringLiteral("image|sketch|inpaint|outpaint|upscale"));
  if (video.match(capability).hasMatch()) { return QStringLiteral("video"); }
  if (audio.match(capability).hasMatch()) { return QStringLiteral("audio"); }
  if (image.match(capability).hasMatch()) { return QStringLiteral("image"); }
  return QStringLiteral("other");
}

// settledStatus in the web app's useGenerationActivityTracking.ts. An empty
// string means the generation still runs.
QString settledStatus(const QString &status) {
  if (status == "completed") { return QStringLiteral("generated"); }
  if (status == "cancelled") { return QStringLiteral("cancelled"); }
  if (status == "failed" || status == "needs_attention" || status == "interrupted") { return QStringLiteral("failed"); }
  return {};
}

QStringList nonEmptyStrings(const QJsonValue &value) { // json-boundary: decode wire string array
  QStringList result;
  for (const auto &item : value.toArray()) {
    if (item.isString() && !item.toString().isEmpty()) { result.append(item.toString()); }
  }
  return result;
}

QString wireString(const QJsonObject &object, const char *key) { // json-boundary: decode wire string field
  const auto value = object.value(QLatin1String(key));
  return value.isString() ? value.toString() : QString();
}

qint64 wireTime(const QJsonObject &record, const char *key, qint64 fallback) { // json-boundary: decode wire ISO timestamp
  const auto parsed = QDateTime::fromString(wireString(record, key), Qt::ISODateWithMs);
  return parsed.isValid() ? parsed.toMSecsSinceEpoch() : fallback;
}

QString kindLabel(const QString &kind) {
  if (kind == "image") { return QStringLiteral("Image"); }
  if (kind == "video") { return QStringLiteral("Video"); }
  if (kind == "audio") { return QStringLiteral("Audio"); }
  return QStringLiteral("Media");
}
}  // namespace

GenerationPrediction GenerationPrediction::fromJson(const QJsonObject &message) { // json-boundary: wire prediction decode
  GenerationPrediction out;
  out.id = wireString(message, "id");
  out.capability = wireString(message, "capability");
  out.status = wireString(message, "status");
  out.provider = wireString(message, "provider");
  out.model = wireString(message, "model");
  out.workflowId = wireString(message, "workflow_id");
  out.error = wireString(message, "error");
  if (message.value("params").isObject()) { out.params = message.value("params").toObject(); }
  out.presetIds = nonEmptyStrings(message.value("preset_ids"));
  if (message.value("asset_ids").isArray()) { out.assetIds = nonEmptyStrings(message.value("asset_ids")); }
  return out;
}

GenerationActivity::GenerationActivity(QObject *parent) : QObject(parent) {}

GenerationActivity::~GenerationActivity() = default;

void GenerationActivity::ingestPrediction(const GenerationPrediction &message, qint64 now) {
  const auto &capability = message.capability;
  const auto &id = message.id;
  if (!mediaCapability(capability) || id.isEmpty()) { return; }
  const auto statusText = message.status.isEmpty() ? QStringLiteral("running") : message.status;
  const auto outcome = settledStatus(statusText);
  auto existing = entries_.find(id);
  if (existing == entries_.end()) {
    // The start was missed. The surface that ran it already shows the result.
    if (!outcome.isEmpty()) { return; }
    Entry entry;
    entry.id = id;
    entry.status = QStringLiteral("generating");
    entry.capability = capability;
    entry.kind = mediaKind(capability);
    entry.provider = message.provider;
    entry.model = message.model;
    entry.workflowId = message.workflowId;
    entry.params = message.params;
    entry.prompt = entry.params.value("prompt").isString() ? entry.params.value("prompt").toString() : QString();
    entry.presetIds = message.presetIds;
    entry.recorded = true;
    entry.startedAt = now;
    entries_.insert(id, entry);
    cleared_.remove(id);
    prune();
    emit rowsChanged();
    return;
  }
  // A settled generation keeps its first outcome.
  if (outcome.isEmpty() || existing->status != "generating") { return; }
  existing->status = outcome;
  existing->assetIds = message.assetIds.value_or(QStringList{});
  existing->error = message.error;
  existing->endedAt = now;
  prune();
  emit rowsChanged();
}

void GenerationActivity::ingestPrediction(const QJsonObject &message, qint64 now) { // json-boundary: wire prediction decode
  ingestPrediction(GenerationPrediction::fromJson(message), now);
}

void GenerationActivity::replaceHistory(const QList<GenerationHistoryRecord> &records, qint64 now) {
  bool changed = false;
  for (const auto &record : records) {
    if (record.id.isEmpty() || !mediaCapability(record.capability) || cleared_.contains(record.id)) { continue; }
    const auto outcome = settledStatus(record.status);
    auto existing = entries_.find(record.id);
    if (existing != entries_.end()) {
      // The server settles a live generation whose closing message never arrived.
      if (outcome.isEmpty() || existing->status != "generating") { continue; }
      existing->status = outcome;
      existing->assetIds = record.assetIds;
      existing->endedAt = record.endedAt > 0 ? record.endedAt : now;
      changed = true;
      continue;
    }
    Entry entry;
    entry.id = record.id;
    entry.status = outcome.isEmpty() ? QStringLiteral("generating") : outcome;
    entry.capability = record.capability;
    entry.kind = mediaKind(record.capability);
    entry.provider = record.provider;
    entry.model = record.model;
    entry.prompt = record.prompt;
    entry.workflowId = record.workflowId;
    entry.assetIds = record.assetIds;
    entry.error = record.error;
    entry.startedAt = record.startedAt > 0 ? record.startedAt : now;
    if (!outcome.isEmpty()) { entry.endedAt = record.endedAt > 0 ? record.endedAt : entry.startedAt; }
    entries_.insert(record.id, entry);
    changed = true;
  }
  if (changed) {
    prune();
    emit rowsChanged();
  }
}

void GenerationActivity::replaceHistory(const QJsonArray &records, qint64 now) { // json-boundary: wire generations.list decode
  QList<GenerationHistoryRecord> typed;
  typed.reserve(records.size());
  for (const auto &value : records) {
    const auto record = value.toObject();
    GenerationHistoryRecord item;
    item.id = wireString(record, "generation_id");
    item.status = wireString(record, "status");
    item.capability = wireString(record, "capability");
    item.provider = wireString(record, "provider");
    item.model = wireString(record, "model");
    item.prompt = wireString(record, "prompt");
    item.workflowId = wireString(record, "workflow_id");
    item.assetIds = nonEmptyStrings(record.value("asset_ids"));
    for (const auto *key : {"generation_error", "provider_error", "submission_error", "output_error", "attachment_error"}) {
      if (item.error.isEmpty()) { item.error = wireString(record, key); }
    }
    item.startedAt = wireTime(record, "started_at", now);
    item.endedAt = wireTime(record, "completed_at", 0);
    typed.append(std::move(item));
  }
  replaceHistory(typed, now);
}

void GenerationActivity::setLoading(bool loading, const QString &error) {
  if (loading_ == loading && error_ == error) { return; }
  loading_ = loading;
  error_ = error;
  emit loadingChanged();
}

void GenerationActivity::setWorkflowNames(const QHash<QString, QString> &names) {
  if (workflowNames_ == names) { return; }
  workflowNames_ = names;
  emit rowsChanged();
}

void GenerationActivity::clearFinished() {
  bool changed = false;
  for (auto it = entries_.begin(); it != entries_.end();) {
    if (it->status != "generating") {
      cleared_.insert(it.key());
      it = entries_.erase(it);
      changed = true;
    } else {
      ++it;
    }
  }
  if (changed) { emit rowsChanged(); }
}

void GenerationActivity::openSource(const QString &id) {
  const auto entry = entries_.constFind(id);
  if (entry != entries_.constEnd() && !entry->workflowId.isEmpty()) { emit openSourceRequested(entry->workflowId); }
}

void GenerationActivity::openAsWorkflow(const QString &id) {
  const auto entry = entries_.constFind(id);
  if (entry == entries_.constEnd()) { return; }
  const auto workflow = workflowBuilder_ ? workflowBuilder_({.provider = entry->provider,
                                                             .model = entry->model,
                                                             .capability = entry->capability,
                                                             .prompt = entry->prompt,
                                                             .params = entry->params})
                                         : QJsonObject{};
  if (workflow.isEmpty()) {
    // ejection.failed with ejection.unavailable in the web locale.
    emit errorOccurred(QStringLiteral("Could not open as workflow: The exact inputs for this older render were not recorded. "
                                      "Render a new take to open it as a workflow."));
    return;
  }
  emit openAsWorkflowRequested(workflow);
}

QList<const GenerationActivity::Entry *> GenerationActivity::ordered() const {
  QList<const Entry *> running, finished;
  for (const auto &entry : entries_) { (entry.status == "generating" ? running : finished).append(&entry); }
  // Running first, oldest of those first. Then finished, newest first.
  std::sort(running.begin(), running.end(), [](const Entry *a, const Entry *b) {
    return a->startedAt == b->startedAt ? a->id < b->id : a->startedAt < b->startedAt;
  });
  const auto end = [](const Entry *entry) { return entry->endedAt ? entry->endedAt : entry->startedAt; };
  std::sort(finished.begin(), finished.end(), [&](const Entry *a, const Entry *b) {
    return end(a) == end(b) ? a->id < b->id : end(a) > end(b);
  });
  return running + finished;
}

void GenerationActivity::prune() {
  const auto all = ordered();
  int finished = 0;
  QStringList drop;
  for (const auto *entry : all) {
    if (entry->status != "generating" && ++finished > historyLimit) { drop.append(entry->id); }
  }
  for (const auto &id : drop) { entries_.remove(id); }
}

QString GenerationActivity::sourceTitle(const Entry &entry) const {
  if (entry.workflowId.isEmpty()) { return {}; }
  // generations.source.workflow when no open tab names it.
  return workflowNames_.value(entry.workflowId, QStringLiteral("Workflow"));
}

QVariantList GenerationActivity::rows() const {
  QVariantList rows;
  for (const auto *entry : ordered()) {
    const bool mediaMode = entry->kind == "image" || entry->kind == "video";
    rows.append(QVariantMap{
        {"id", entry->id},
        {"status", entry->status},
        {"kind", entry->kind},
        // generations.untitled when the generation sent no prompt.
        {"title", entry->prompt.isEmpty() ? kindLabel(entry->kind) + QStringLiteral(" generation") : entry->prompt},
        {"source", sourceTitle(*entry)},
        {"model", entry->model},
        {"error", entry->error},
        {"assetId", entry->assetIds.value(0)},
        {"workflowId", entry->workflowId},
        {"startedAt", entry->startedAt},
        {"endedAt", entry->endedAt},
        {"canOpenSource", !entry->workflowId.isEmpty()},
        // GenerationTile.tsx offers it for a preset image or video generation.
        {"canOpenAsWorkflow", entry->recorded && !entry->presetIds.isEmpty() && mediaMode},
    });
  }
  return rows;
}

QVariantMap GenerationActivity::counts() const {
  int generating = 0, failed = 0;
  for (const auto &entry : entries_) {
    if (entry.status == "generating") { ++generating; }
    if (entry.status == "failed") { ++failed; }
  }
  return {{"all", entries_.size()}, {"generating", generating}, {"failed", failed}};
}

}  // namespace nodetool::activity
