#pragma once
#include "model/TimelineTypes.h"
#include "preview/WorkingFormat.h"
#include <QImage>
#include <QJsonObject>
#include <QString>
#include <QStringList>
#include <QSize>
#include <functional>
#include <stop_token>

namespace nt::server { class AssetCacheRoot; }

namespace nt::exporting {
// After a cancel request the export process exits within this time.
inline constexpr int kCancelStopBudgetMs = 3000;
QImage fitFrame(const QImage& frame, QSize target, const QString& scaleMode);
struct Options {
    QString output;
    QString format = QStringLiteral("mp4");
    bool alpha = false;
    QString videoEncoder;
    QString audioEncoder;
    QString stagingDirectory;  // editor-owned, retained until the child exits
    // Replace a file already at `output` (the save dialog confirmed it). The
    // old file stays until the new one is complete.
    bool replace = false;
    double startMs = 0;
    double endMs = -1;
    int width = 0;
    int height = 0;
    double fps = 0;
    int videoBitrateKbps = 0;
    QString scaleMode = QStringLiteral("fit");
    std::function<void(const QByteArray&)> videoFrameForTest = {}; // packed YUV420P, before encoding
    std::function<void(const QImage&)> floatCanvasForTest = {}; // straight FP32, before resize
    nt::WorkingFormat workingFormat = nt::WorkingFormat::Rgba8; // internal test selection only
    int audioBitDepth = 16;  // WAV only: 16 (TPDF dither), 24 (rounded/clamped, no dither), or 32 (IEEE float, no dither)
    int audioSampleRate = 48000;  // Output audio sample rate in Hz (44100, 48000, 88200, 96000, or 192000)
};
struct Progress {
    QString phase;
    qint64 frame = 0;
    qint64 totalFrames = 0;
    double ratio = 0;
};
struct Result {
    QString error;
    bool cancelled = false;
    qint64 frames = 0;
    qint64 samples = 0;
    double fps = 0;
    QString videoEncoder;
    QString audioEncoder;
    int width = 0;
    int height = 0;
    double startMs = 0;
    double endMs = 0;
    int audioSampleRate = 48000;
    bool ok() const { return error.isEmpty() && !cancelled; }
};
using ProgressCallback = std::function<void(const Progress&)>;
using CancelProbe = std::function<bool()>;
bool mp4Available();
struct CliParseResult {
    bool ok = false;
    QString error;
    QString timelineSource;
    Options options;
    qint64 cancelAt = -1;
    QString cancelFile;
};
CliParseResult parseExportCliArguments(const QStringList& arguments);
QJsonObject exportResultJson(const Options& options, const Result& result);
// Publishes a completed export file from `temporary` to `destination`. When
// `replace` is true, uses an atomic same-filesystem replacement so an existing
// file is never lost on failure. If cross-device fallback must preserve a moved
// backup after restore failure, sets `*preserveStaging = true` before throwing.
void publishExportOutput(const QString& temporary, const QString& destination, bool replace,
                         const QString& stagingPath, bool* preserveStaging = nullptr);
// Runs on the owning Qt GUI/QRhi thread. The editor controller launches a
// separate process so neither mixing nor encoder work blocks the editor.
Result exportTimeline(const Timeline& timeline, const Options& options, const server::AssetCacheRoot& cache,
                      std::stop_token stop = {},
                      ProgressCallback progress = {}, CancelProbe cancel = {});
}
