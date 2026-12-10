#pragma once

#include "model/TimelineDocumentLoader.h"

#include <nodetool/documents/documents.h>
#include <nodetool/media/media.h>

#include <QPointer>
#include <QString>
#include <QUrl>

#include <concepts>
#include <functional>
#include <memory>
#include <optional>
#include <stop_token>

class QThread;

namespace nt::server {

struct ServerOpenResult;

// UI thread only. The host owns this object and destroys it before
// QCoreApplication. It owns the QThreads, even after their loaders go.
class ServerLoaderWorkers final : public QObject {
public:
    ServerLoaderWorkers();
    ~ServerLoaderWorkers() override;

    // Permanently stops admitting requests, interrupts network I/O and joins
    // all workers. aboutToQuit and the destructor call this on the UI thread.
    // Create a new owner before running the application event loop again.
    void shutdown();

private:
    friend class ServerTimelineLoader;
    QThread* makeWorker(std::function<void()> run);
    bool m_stopped = false;
};

// UI thread only. The host owns the loader. Destroying it cancels its work
// without waiting. ServerLoaderWorkers drains all outstanding workers at
// host shutdown. A new load replaces any pending request.
class ServerTimelineLoader final : public TimelineDocumentLoader {
    Q_OBJECT

public:
    ServerTimelineLoader(ServerLoaderWorkers& workers, QUrl origin, QString token, QString cacheDir,
                         QObject* parent = nullptr);
    template <typename CacheLike>
        requires requires(const CacheLike& cache) {
            { cache.path() } -> std::convertible_to<QString>;
        }
    ServerTimelineLoader(ServerLoaderWorkers& workers, QUrl origin, QString token, const CacheLike& cache,
                         QObject* parent = nullptr)
        : ServerTimelineLoader(workers, std::move(origin), std::move(token), QString(cache.path()), parent) {}
    ServerTimelineLoader(ServerLoaderWorkers& workers, std::shared_ptr<nodetool::documents::Documents> documents,
                         std::shared_ptr<nodetool::MediaStore> media, QString cacheDir = {}, QObject* parent = nullptr);
    ~ServerTimelineLoader() override;

    void load(const QString& timelineId, const QUuid& request) override;
    void cancel() override;

private:
    struct Request {
        QString id;
        QUuid token;
    };

    void start(const Request& request);
    void finish(const Request& request, ServerOpenResult result);

    QPointer<ServerLoaderWorkers> m_workers;
    QUrl m_origin;
    QString m_token;
    QString m_cacheDir;
    // Shared with worker loads when driven by a TimelineHost (Local or Remote).
    std::shared_ptr<nodetool::documents::Documents> m_documents;
    std::shared_ptr<nodetool::MediaStore> m_media;
    QPointer<QThread> m_worker;
    std::optional<Request> m_pending;
    bool m_discard = false;
    std::stop_source m_stop;
};

}  // namespace nt::server
