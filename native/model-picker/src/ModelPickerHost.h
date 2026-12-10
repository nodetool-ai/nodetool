#pragma once
// The model picker's server side (nodetool_model_picker_host): Catalog queries
// and mutations over an injected tRPC call, and model downloads over the
// server's /ws/download socket, as ModelDownloadStore.ts.

#include "ModelPickerCatalog.h"

#include <nodetool/core/result.h>
#include <nodetool/net/websocket.h>

#include <QHash>
#include <QJsonValue> // json-boundary: tRPC wire values
#include <QObject>
#include <QStringList>
#include <QVariantMap>

#include <chrono>
#include <functional>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::qt {
class Receiver;
}

namespace nt::modelpicker {

// One open /ws/download socket. Thread-safe.
class DownloadSocket {
public:
    virtual ~DownloadSocket() = default;
    virtual nodetool::Result<void> sendText(std::string_view text) = 0;
    // Closes the socket. No handler runs after it returns.
    virtual void shutdown() = 0;
};

// Socket events. They may run on any thread; Host delivers them on its own.
struct DownloadHandlers {
    std::function<void()> onOpen;
    std::function<void(std::string text)> onText;
    std::function<void()> onClose;
};

using OpenDownloadSocket = std::function<std::shared_ptr<DownloadSocket>(DownloadHandlers)>;

// The /ws/download request for `baseUrl` (http or https). It carries the bearer
// token only over https or to a loopback host, and `x-user-id` always.
nodetool::net::WsRequest downloadRequest(std::string_view baseUrl, std::string_view token, std::string_view userId);

// Opens `request` on nodetool::net::WebSocket, through `client` when it is set
// so the socket takes the client's egress defaults.
std::shared_ptr<DownloadSocket> openWebSocket(nodetool::net::WsRequest request, DownloadHandlers handlers,
                                              std::shared_ptr<nodetool::net::Client> client = {});

// Thread affinity: the thread that constructs it, which must run a Qt event
// loop. Rpc operations and socket events complete on other threads and Host
// delivers them through a nodetool::qt::Receiver.
//
// Ownership: Host owns its catalogs as Qt children, the Rpc tasks and the
// download socket. configure() and the destructor drop the tasks, so a reply
// of an old account never arrives, and shut the socket down.
class Host final : public QObject {
    Q_OBJECT
public:
    // A tRPC query (mutation false) or mutation. Completes with `result.data`.
    using Rpc = std::function<nodetool::Op<QJsonValue>(const QString& procedure, const QJsonValue& input, bool mutation)>; // json-boundary: tRPC wire values

    explicit Host(QObject* parent = nullptr);
    Host(const Host&) = delete;
    Host& operator=(const Host&) = delete;
    Host(Host&&) = delete;
    Host& operator=(Host&&) = delete;
    ~Host() override;

    // Replaces the account. An empty `identity` or a null `rpc` disconnects.
    // Every catalog takes the identity and reloads. Downloads belong to the
    // account that started them, so they go.
    void configure(const QString& identity, Rpc rpc, OpenDownloadSocket openDownload);

    // One shared catalog per field shape. `nodeType` selects the recommended
    // downloads, as useRecommendedModelsForNode.
    Catalog* catalogFor(const QString& modelType, const QStringList& allowedProviders, const QStringList& tasks,
                        const QString& nodeType = {});

    // A query of the current account that counts in loading(). Results are
    // cached for the account and concurrent identical queries share one RPC.
    // Completes on the host thread with an error message on failure, or never
    // after configure().
    void query(const QString& procedure, const QJsonValue& input, Catalog::Completion done); // json-boundary: tRPC wire values
    void mutate(const QString& procedure, const QJsonValue& input, Catalog::Completion done); // json-boundary: tRPC wire values
    // Clears cached query responses so subsequent queries hit the server again.
    void invalidateCache();

    bool connected() const { return static_cast<bool>(m_rpc); }
    QString identity() const { return m_identity; }
    bool loading() const { return m_pending > 0; }
    // `provider:id` keys from the last models.rankedKeys reply.
    QStringList rankedKeys() const { return m_rankedKeys; }
    QVariantMap downloads() const { return m_downloads; }
    QList<Catalog*> catalogs() const { return m_catalogs.values(); }

signals:
    void changed();

private:
    struct CachedQuery {
        QJsonValue value{}; // json-boundary: tRPC wire values
        std::chrono::steady_clock::time_point storedAt{};
    };
    struct InFlightQuery {
        quint64 generation = 0;
        std::vector<Catalog::Completion> waiters{};
    };

    void call(const QString& procedure, const QJsonValue& input, bool mutation, Catalog::Completion done); // json-boundary: tRPC wire values
    void startDownload(const QString& rowKey, const QVariantList& targets, const QString& modelType);
    void cancelDownload(const QString& id);
    void sendDownloadCommand(const QByteArray& command);
    void downloadOpened(quint64 socket);
    void downloadClosed(quint64 socket);
    void receiveDownloadFrame(quint64 socket, const QByteArray& text);
    void updateDownload(const QString& id, const QVariantMap& update);
    void publishDownloads();
    void dropSocket();

    std::shared_ptr<nodetool::qt::Receiver> m_receiver;
    std::vector<nodetool::Task> m_tasks;
    QHash<QString, Catalog*> m_catalogs;
    QHash<QString, CachedQuery> m_queryCache;
    // Shared between m_inFlight (for coalescing new callers) and the active RPC
    // completion lambda; both access it exclusively on Host's Qt thread.
    QHash<QString, std::shared_ptr<InFlightQuery>> m_inFlight;
    quint64 m_cacheGeneration = 0;
    quint64 m_accountGeneration = 0;
    QString m_identity;
    Rpc m_rpc;
    OpenDownloadSocket m_openDownload;
    int m_pending = 0;
    QStringList m_rankedKeys;
    std::shared_ptr<DownloadSocket> m_socket;
    quint64 m_socketSerial = 0;
    bool m_socketOpen = false;
    QList<QByteArray> m_queuedCommands;
    QVariantMap m_downloads;
    QStringList m_requestedRows;
};

} // namespace nt::modelpicker
