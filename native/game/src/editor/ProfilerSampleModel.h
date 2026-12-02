#pragma once
#include "core/RuntimeTypes.h"
#include <QAbstractListModel>
#include <QString>
#include <cstdint>
#include <deque>
#include <optional>

namespace nodetool::game {

// Thread affinity: Qt GUI thread only.
class ProfilerSampleModel final : public QAbstractListModel {
  Q_OBJECT
  Q_PROPERTY(bool recording READ recording NOTIFY recordingChanged)
  Q_PROPERTY(bool viewingCapture READ viewingCapture NOTIFY viewingCaptureChanged)
  Q_PROPERTY(double tickRate READ tickRate WRITE setTickRate NOTIFY tickRateChanged)
  Q_PROPERTY(double budgetMs READ budgetMs NOTIFY tickRateChanged)
  Q_PROPERTY(int sampleCount READ sampleCount NOTIFY sampleCountChanged)
  Q_PROPERTY(double avgFrameMs READ avgFrameMs NOTIFY statsChanged)
  Q_PROPERTY(double p95FrameMs READ p95FrameMs NOTIFY statsChanged)
  Q_PROPERTY(double maxFrameMs READ maxFrameMs NOTIFY statsChanged)
  Q_PROPERTY(double latestSimMs READ latestSimMs NOTIFY statsChanged)
  Q_PROPERTY(double latestRenderCpuMs READ latestRenderCpuMs NOTIFY statsChanged)
  Q_PROPERTY(bool hasGpuFrameMs READ hasGpuFrameMs NOTIFY statsChanged)
  Q_PROPERTY(double latestGpuFrameMs READ latestGpuFrameMs NOTIFY statsChanged)
  Q_PROPERTY(int latestDrawCalls READ latestDrawCalls NOTIFY statsChanged)
  Q_PROPERTY(int latestTriangles READ latestTriangles NOTIFY statsChanged)
  Q_PROPERTY(int latestEntities READ latestEntities NOTIFY statsChanged)

public:
  static constexpr std::size_t kMaxLiveSamples = 600;
  static constexpr std::size_t kMaxCaptureSamples = 18000;

  struct Sample {
    std::uint64_t tick = 0;
    double frameMs = 0.0;
    double simMs = 0.0;
    double scriptsMs = 0.0;
    double physicsMs = 0.0;
    double presentationMs = 0.0;
    double renderCpuMs = 0.0;
    std::optional<double> gpuFrameMs;
    int drawCalls = 0;
    int triangles = 0;
    int entities = 0;
  };

  enum Roles {
    TickRole = Qt::UserRole + 1,
    FrameMsRole,
    SimMsRole,
    ScriptsMsRole,
    PhysicsMsRole,
    PresentationMsRole,
    RenderCpuMsRole,
    HasGpuMsRole,
    GpuFrameMsRole,
    DrawCallsRole,
    TrianglesRole,
    EntitiesRole,
  };
  Q_ENUM(Roles)

  explicit ProfilerSampleModel(QObject *parent = nullptr);

  int rowCount(const QModelIndex &parent = QModelIndex()) const override;
  QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override;
  QHash<int, QByteArray> roleNames() const override;

  bool recording() const noexcept { return recording_; }
  bool viewingCapture() const noexcept { return viewingCapture_; }
  double tickRate() const noexcept { return tickRate_; }
  void setTickRate(double tickRate);
  double budgetMs() const noexcept { return 1000.0 / tickRate_; }

  int sampleCount() const noexcept {
    return switchingBuffer_ ? 0 : static_cast<int>(activeSamples().size());
  }
  double avgFrameMs() const noexcept { return avgFrameMs_; }
  double p95FrameMs() const noexcept { return p95FrameMs_; }
  double maxFrameMs() const noexcept { return maxFrameMs_; }
  double latestSimMs() const noexcept { return latestSimMs_; }
  double latestRenderCpuMs() const noexcept { return latestRenderCpuMs_; }
  bool hasGpuFrameMs() const noexcept { return hasGpuFrameMs_; }
  double latestGpuFrameMs() const noexcept { return latestGpuFrameMs_; }
  int latestDrawCalls() const noexcept { return latestDrawCalls_; }
  int latestTriangles() const noexcept { return latestTriangles_; }
  int latestEntities() const noexcept { return latestEntities_; }

  void recordSample(const Sample &sample);
  void recordFromTelemetry(std::uint64_t tick, double frameMs, const TickTimings &timings,
                           const RenderReport &report, int entities);

  Q_INVOKABLE void startRecording();
  Q_INVOKABLE void stopRecording();
  Q_INVOKABLE void showLive();
  Q_INVOKABLE void clear();
  Q_INVOKABLE QString exportJson() const;
  Q_INVOKABLE double normalizedFrameHeight(int index, double maxMs = 0.0) const;

signals:
  void recordingChanged();
  void viewingCaptureChanged();
  void tickRateChanged();
  void sampleCountChanged();
  void statsChanged();

private:
  const std::deque<Sample> &activeSamples() const noexcept {
    return viewingCapture_ ? captureSamples_ : liveSamples_;
  }
  void recomputeStats();

  bool recording_ = false;
  bool viewingCapture_ = false;
  bool captureFull_ = false;
  bool switchingBuffer_ = false;
  double tickRate_ = 60.0;

  double avgFrameMs_ = 0.0;
  double p95FrameMs_ = 0.0;
  double maxFrameMs_ = 0.0;
  double latestSimMs_ = 0.0;
  double latestRenderCpuMs_ = 0.0;
  bool hasGpuFrameMs_ = false;
  double latestGpuFrameMs_ = 0.0;
  int latestDrawCalls_ = 0;
  int latestTriangles_ = 0;
  int latestEntities_ = 0;

  std::deque<Sample> liveSamples_;
  std::deque<Sample> captureSamples_;
};

} // namespace nodetool::game
