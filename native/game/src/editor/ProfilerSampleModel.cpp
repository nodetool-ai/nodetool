#include "ProfilerSampleModel.h"
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <algorithm>
#include <cmath>
#include <vector>

namespace nodetool::game {
namespace {

double sanitizeMs(double value) noexcept {
  if (!std::isfinite(value) || value < 0.0) {
    return 0.0;
  }
  return value;
}

double round4(double value) noexcept {
  if (!std::isfinite(value)) {
    return 0.0;
  }
  return std::round(value * 10000.0) / 10000.0;
}

} // namespace

ProfilerSampleModel::ProfilerSampleModel(QObject *parent) : QAbstractListModel(parent) {}

int ProfilerSampleModel::rowCount(const QModelIndex &parent) const {
  if (parent.isValid() || switchingBuffer_) {
    return 0;
  }
  return static_cast<int>(activeSamples().size());
}

QVariant ProfilerSampleModel::data(const QModelIndex &index, int role) const {
  if (switchingBuffer_) {
    return {};
  }
  const auto &samples = activeSamples();
  if (!index.isValid() || index.row() < 0 ||
      static_cast<std::size_t>(index.row()) >= samples.size()) {
    return {};
  }
  const auto &sample = samples[static_cast<std::size_t>(index.row())];
  switch (role) {
  case Qt::DisplayRole:
  case FrameMsRole:
    return sample.frameMs;
  case TickRole:
    return static_cast<qulonglong>(sample.tick);
  case SimMsRole:
    return sample.simMs;
  case ScriptsMsRole:
    return sample.scriptsMs;
  case PhysicsMsRole:
    return sample.physicsMs;
  case PresentationMsRole:
    return sample.presentationMs;
  case RenderCpuMsRole:
    return sample.renderCpuMs;
  case HasGpuMsRole:
    return sample.gpuFrameMs.has_value();
  case GpuFrameMsRole:
    return sample.gpuFrameMs.value_or(0.0);
  case DrawCallsRole:
    return sample.drawCalls;
  case TrianglesRole:
    return sample.triangles;
  case EntitiesRole:
    return sample.entities;
  default:
    return {};
  }
}

QHash<int, QByteArray> ProfilerSampleModel::roleNames() const {
  return {
      {TickRole, QByteArrayLiteral("tick")},
      {FrameMsRole, QByteArrayLiteral("frameMs")},
      {SimMsRole, QByteArrayLiteral("simMs")},
      {ScriptsMsRole, QByteArrayLiteral("scriptsMs")},
      {PhysicsMsRole, QByteArrayLiteral("physicsMs")},
      {PresentationMsRole, QByteArrayLiteral("presentationMs")},
      {RenderCpuMsRole, QByteArrayLiteral("renderCpuMs")},
      {HasGpuMsRole, QByteArrayLiteral("hasGpuMs")},
      {GpuFrameMsRole, QByteArrayLiteral("gpuFrameMs")},
      {DrawCallsRole, QByteArrayLiteral("drawCalls")},
      {TrianglesRole, QByteArrayLiteral("triangles")},
      {EntitiesRole, QByteArrayLiteral("entities")},
  };
}

void ProfilerSampleModel::setTickRate(double tickRate) {
  if (!std::isfinite(tickRate) || tickRate <= 0.0) {
    return;
  }
  if (tickRate_ == tickRate) {
    return;
  }
  tickRate_ = tickRate;
  emit tickRateChanged();
}

void ProfilerSampleModel::recordSample(const Sample &rawSample) {
  Sample sample = rawSample;
  sample.frameMs = sanitizeMs(sample.frameMs);
  sample.simMs = sanitizeMs(sample.simMs);
  sample.scriptsMs = sanitizeMs(sample.scriptsMs);
  sample.physicsMs = sanitizeMs(sample.physicsMs);
  sample.presentationMs = sanitizeMs(sample.presentationMs);
  sample.renderCpuMs = sanitizeMs(sample.renderCpuMs);
  if (sample.gpuFrameMs.has_value()) {
    if (!std::isfinite(*sample.gpuFrameMs) || *sample.gpuFrameMs < 0.0) {
      sample.gpuFrameMs.reset();
    }
  }
  sample.drawCalls = std::max(0, sample.drawCalls);
  sample.triangles = std::max(0, sample.triangles);
  sample.entities = std::max(0, sample.entities);

  if (recording_) {
    if (captureSamples_.size() < kMaxCaptureSamples) {
      captureSamples_.push_back(sample);
    }
    if (captureSamples_.size() >= kMaxCaptureSamples) {
      captureFull_ = true;
      stopRecording();
    }
  }

  if (viewingCapture_) {
    // Keep live ring updated in background without disturbing displayed capture rows.
    if (liveSamples_.size() >= kMaxLiveSamples) {
      liveSamples_.pop_front();
    }
    liveSamples_.push_back(sample);
    return;
  }

  const int oldCount = static_cast<int>(liveSamples_.size());
  if (liveSamples_.size() >= kMaxLiveSamples) {
    beginRemoveRows(QModelIndex(), 0, 0);
    liveSamples_.pop_front();
    endRemoveRows();
  }
  const int insertRow = static_cast<int>(liveSamples_.size());
  beginInsertRows(QModelIndex(), insertRow, insertRow);
  liveSamples_.push_back(sample);
  endInsertRows();

  recomputeStats();
  if (static_cast<int>(liveSamples_.size()) != oldCount) {
    emit sampleCountChanged();
  }
}

void ProfilerSampleModel::recordFromTelemetry(std::uint64_t tick, double frameMs,
                                              const TickTimings &timings,
                                              const RenderReport &report, int entities) {
  Sample sample;
  sample.tick = tick;
  sample.frameMs = frameMs;
  sample.simMs = timings.totalMs;
  sample.scriptsMs = timings.scriptsMs;
  sample.physicsMs = timings.physicsMs;
  sample.presentationMs = timings.presentationMs;
  sample.renderCpuMs = report.renderCpuMs.value_or(0.0);
  sample.gpuFrameMs = report.gpuFrameMs;
  sample.drawCalls = static_cast<int>(report.totalDrawCalls.value_or(report.drawCalls));
  sample.triangles = static_cast<int>(report.totalTriangles.value_or(report.triangles.value_or(0)));
  sample.entities = entities > 0 ? entities : static_cast<int>(report.entitiesRendered);
  recordSample(sample);
}

void ProfilerSampleModel::startRecording() {
  if (recording_) {
    return;
  }
  const bool wasViewingCapture = viewingCapture_;
  const int oldRowCount = sampleCount();

  if (wasViewingCapture) {
    if (oldRowCount > 0) {
      beginRemoveRows(QModelIndex(), 0, oldRowCount - 1);
      switchingBuffer_ = true;
      endRemoveRows();
    }
    viewingCapture_ = false;
    captureSamples_.clear();
    if (!liveSamples_.empty()) {
      beginInsertRows(QModelIndex(), 0, static_cast<int>(liveSamples_.size()) - 1);
      switchingBuffer_ = false;
      endInsertRows();
    } else {
      switchingBuffer_ = false;
    }
  } else {
    captureSamples_.clear();
  }

  captureFull_ = false;
  recording_ = true;
  emit recordingChanged();
  if (wasViewingCapture) {
    emit viewingCaptureChanged();
    recomputeStats();
    if (sampleCount() != oldRowCount) {
      emit sampleCountChanged();
    }
  }
}

void ProfilerSampleModel::stopRecording() {
  if (!recording_) {
    return;
  }
  recording_ = false;
  emit recordingChanged();

  if (captureSamples_.empty()) {
    return;
  }

  const int oldRowCount = sampleCount();
  if (oldRowCount > 0) {
    beginRemoveRows(QModelIndex(), 0, oldRowCount - 1);
    switchingBuffer_ = true;
    endRemoveRows();
  }
  viewingCapture_ = true;
  beginInsertRows(QModelIndex(), 0, static_cast<int>(captureSamples_.size()) - 1);
  switchingBuffer_ = false;
  endInsertRows();

  emit viewingCaptureChanged();
  recomputeStats();
  if (sampleCount() != oldRowCount) {
    emit sampleCountChanged();
  }
}

void ProfilerSampleModel::showLive() {
  if (!viewingCapture_) {
    return;
  }
  const int oldRowCount = sampleCount();
  if (oldRowCount > 0) {
    beginRemoveRows(QModelIndex(), 0, oldRowCount - 1);
    switchingBuffer_ = true;
    endRemoveRows();
  }
  viewingCapture_ = false;
  if (!liveSamples_.empty()) {
    beginInsertRows(QModelIndex(), 0, static_cast<int>(liveSamples_.size()) - 1);
    switchingBuffer_ = false;
    endInsertRows();
  } else {
    switchingBuffer_ = false;
  }

  emit viewingCaptureChanged();
  recomputeStats();
  if (sampleCount() != oldRowCount) {
    emit sampleCountChanged();
  }
}

void ProfilerSampleModel::clear() {
  const bool wasRecording = recording_;
  const bool wasViewingCapture = viewingCapture_;
  const int oldRowCount = sampleCount();

  if (oldRowCount > 0) {
    beginRemoveRows(QModelIndex(), 0, oldRowCount - 1);
    liveSamples_.clear();
    captureSamples_.clear();
    recording_ = false;
    viewingCapture_ = false;
    captureFull_ = false;
    endRemoveRows();
  } else {
    liveSamples_.clear();
    captureSamples_.clear();
    recording_ = false;
    viewingCapture_ = false;
    captureFull_ = false;
  }

  if (wasRecording) {
    emit recordingChanged();
  }
  if (wasViewingCapture) {
    emit viewingCaptureChanged();
  }
  recomputeStats();
  if (oldRowCount != 0) {
    emit sampleCountChanged();
  }
}

QString ProfilerSampleModel::exportJson() const {
  const auto &samples = activeSamples();

  QJsonObject summary;
  summary.insert(QStringLiteral("sampleCount"), static_cast<int>(samples.size()));
  summary.insert(QStringLiteral("avgFrameMs"), round4(avgFrameMs_));
  summary.insert(QStringLiteral("p95FrameMs"), round4(p95FrameMs_));
  summary.insert(QStringLiteral("maxFrameMs"), round4(maxFrameMs_));
  summary.insert(QStringLiteral("latestSimMs"), round4(latestSimMs_));
  summary.insert(QStringLiteral("latestRenderCpuMs"), round4(latestRenderCpuMs_));
  if (hasGpuFrameMs_) {
    summary.insert(QStringLiteral("latestGpuFrameMs"), round4(latestGpuFrameMs_));
  } else {
    summary.insert(QStringLiteral("latestGpuFrameMs"), QJsonValue::Null);
  }
  summary.insert(QStringLiteral("latestDrawCalls"), latestDrawCalls_);
  summary.insert(QStringLiteral("latestTriangles"), latestTriangles_);
  summary.insert(QStringLiteral("latestEntities"), latestEntities_);

  QJsonArray sampleArray;
  for (const auto &s : samples) {
    QJsonObject obj;
    obj.insert(QStringLiteral("tick"), static_cast<qint64>(s.tick));
    obj.insert(QStringLiteral("frameMs"), round4(s.frameMs));
    obj.insert(QStringLiteral("simMs"), round4(s.simMs));
    obj.insert(QStringLiteral("scriptsMs"), round4(s.scriptsMs));
    obj.insert(QStringLiteral("physicsMs"), round4(s.physicsMs));
    obj.insert(QStringLiteral("presentationMs"), round4(s.presentationMs));
    obj.insert(QStringLiteral("renderCpuMs"), round4(s.renderCpuMs));
    if (s.gpuFrameMs.has_value()) {
      obj.insert(QStringLiteral("gpuFrameMs"), round4(*s.gpuFrameMs));
    } else {
      obj.insert(QStringLiteral("gpuFrameMs"), QJsonValue::Null);
    }
    obj.insert(QStringLiteral("drawCalls"), s.drawCalls);
    obj.insert(QStringLiteral("triangles"), s.triangles);
    obj.insert(QStringLiteral("entities"), s.entities);
    sampleArray.append(obj);
  }

  QJsonObject root;
  root.insert(QStringLiteral("format"), QStringLiteral("nodetool.game-profile"));
  root.insert(QStringLiteral("version"), 1);
  root.insert(QStringLiteral("source"),
              viewingCapture_ ? QStringLiteral("capture") : QStringLiteral("live"));
  root.insert(QStringLiteral("full"), viewingCapture_ && captureFull_);
  root.insert(QStringLiteral("tickRate"), round4(tickRate_));
  root.insert(QStringLiteral("budgetMs"), round4(budgetMs()));
  root.insert(QStringLiteral("summary"), summary);
  root.insert(QStringLiteral("samples"), sampleArray);

  return QString::fromUtf8(QJsonDocument(root).toJson(QJsonDocument::Compact));
}

double ProfilerSampleModel::normalizedFrameHeight(int index, double maxMs) const {
  const auto &samples = activeSamples();
  if (index < 0 || static_cast<std::size_t>(index) >= samples.size()) {
    return 0.0;
  }
  double ceiling = maxMs;
  if (!std::isfinite(ceiling) || ceiling <= 0.0) {
    ceiling = std::max(budgetMs(), maxFrameMs_) * 1.1;
  }
  if (!std::isfinite(ceiling) || ceiling <= 0.0) {
    return 0.0;
  }
  return std::clamp(samples[static_cast<std::size_t>(index)].frameMs / ceiling, 0.0, 1.0);
}

void ProfilerSampleModel::recomputeStats() {
  const auto &samples = activeSamples();
  if (samples.empty()) {
    const bool hadValues = avgFrameMs_ != 0.0 || p95FrameMs_ != 0.0 || maxFrameMs_ != 0.0 ||
                           latestSimMs_ != 0.0 || latestRenderCpuMs_ != 0.0 || hasGpuFrameMs_ ||
                           latestGpuFrameMs_ != 0.0 || latestDrawCalls_ != 0 ||
                           latestTriangles_ != 0 || latestEntities_ != 0;
    avgFrameMs_ = 0.0;
    p95FrameMs_ = 0.0;
    maxFrameMs_ = 0.0;
    latestSimMs_ = 0.0;
    latestRenderCpuMs_ = 0.0;
    hasGpuFrameMs_ = false;
    latestGpuFrameMs_ = 0.0;
    latestDrawCalls_ = 0;
    latestTriangles_ = 0;
    latestEntities_ = 0;
    if (hadValues) {
      emit statsChanged();
    }
    return;
  }

  double sum = 0.0;
  double maxVal = 0.0;
  std::vector<double> sortedFrames;
  sortedFrames.reserve(samples.size());
  for (const auto &s : samples) {
    sum += s.frameMs;
    if (s.frameMs > maxVal) {
      maxVal = s.frameMs;
    }
    sortedFrames.push_back(s.frameMs);
  }
  std::sort(sortedFrames.begin(), sortedFrames.end());
  const std::size_t p95Idx = std::min(
      sortedFrames.size() - 1,
      static_cast<std::size_t>(std::ceil(static_cast<double>(sortedFrames.size()) * 0.95)) - 1);

  const auto &latest = samples.back();
  avgFrameMs_ = sum / static_cast<double>(samples.size());
  p95FrameMs_ = sortedFrames[p95Idx];
  maxFrameMs_ = maxVal;
  latestSimMs_ = latest.simMs;
  latestRenderCpuMs_ = latest.renderCpuMs;
  hasGpuFrameMs_ = latest.gpuFrameMs.has_value();
  latestGpuFrameMs_ = latest.gpuFrameMs.value_or(0.0);
  latestDrawCalls_ = latest.drawCalls;
  latestTriangles_ = latest.triangles;
  latestEntities_ = latest.entities;

  emit statsChanged();
}

} // namespace nodetool::game
