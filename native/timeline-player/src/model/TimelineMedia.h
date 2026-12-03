#pragma once

#include <QObject>
#include <QJsonObject>
#include <functional>
#include <memory>

namespace nodetool::host { class MediaLease; }
namespace nt {
struct Clip;
// Immutable handles shared by snapshots, render synchronization and audio plans.
struct ClipMedia {
    std::shared_ptr<const nodetool::host::MediaLease> picture;
    std::shared_ptr<const nodetool::host::MediaLease> audio;
    std::shared_ptr<const nodetool::host::MediaLease> original;
    std::shared_ptr<const nodetool::host::MediaLease> matte;
};
// Model thread only. Destruction cancels pending delivery before the model goes away.
class TimelineMediaBinding {
public:
    virtual ~TimelineMediaBinding() = default;
    virtual void setPlayhead(double timeMs) = 0;
};
// Immutable plan shared by a load result and its adopted document.
class TimelineMedia {
public:
    virtual ~TimelineMedia() = default;
    virtual QJsonObject report() const = 0;
    virtual std::unique_ptr<TimelineMediaBinding> bind(QObject& model,
        std::function<void(const Clip&)> update, double playheadMs = 0) const = 0;
};
} // namespace nt
