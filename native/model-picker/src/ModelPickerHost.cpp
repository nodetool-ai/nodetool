#include "ModelPickerHost.h"

#include "CatalogRules.h"

#include <nodetool/net/egress.h>
#include <nodetool/qt/receiver.h>

#include <QJsonArray>    // json-boundary: /ws/download WebSocket frame
#include <QJsonDocument> // json-boundary: /ws/download WebSocket frame
#include <QJsonObject>   // json-boundary: tRPC and /ws/download wire values
#include <QPointer>
#include <QSet>

#include <chrono>
#include <mutex>
#include <utility>

namespace nt::modelpicker {
namespace {

constexpr auto kQueryCacheTtl = std::chrono::minutes(5);

QString queryCacheKey(const QString& procedure, const QJsonValue& input) { // json-boundary: tRPC wire values
    QByteArray encoded;
    if (input.isObject()) {
        auto obj = input.toObject();
        obj.remove(QStringLiteral("refresh"));
        if (!obj.isEmpty()) {
            encoded = QJsonDocument(obj).toJson(QJsonDocument::Compact); // json-boundary: tRPC wire values
        }
    } else if (input.isArray()) {
        encoded = QJsonDocument(input.toArray()).toJson(QJsonDocument::Compact); // json-boundary: tRPC wire values
    } else if (!input.isNull() && !input.isUndefined()) {
        encoded = QJsonDocument(QJsonArray{input}).toJson(QJsonDocument::Compact); // json-boundary: tRPC wire values
    }
    return procedure + QChar(0x1f) + QString::fromUtf8(encoded);
}

class WebSocketDownload final : public DownloadSocket {
public:
    WebSocketDownload() = default;
    WebSocketDownload(const WebSocketDownload&) = delete;
    WebSocketDownload& operator=(const WebSocketDownload&) = delete;
    WebSocketDownload(WebSocketDownload&&) = delete;
    WebSocketDownload& operator=(WebSocketDownload&&) = delete;
    nodetool::Result<void> sendText(std::string_view text) override {
        std::shared_ptr<nodetool::net::WebSocket> socket;
        {
            std::lock_guard lock(mutex);
            socket = ws;
        }
        if (!socket) return nodetool::Error{nodetool::Errc::Offline, "The download socket is closed", {}};
        return socket->sendText(text);
    }
    void shutdown() override {
        std::shared_ptr<nodetool::net::WebSocket> socket;
        {
            std::lock_guard lock(mutex);
            socket = std::exchange(ws, nullptr);
        }
        if (socket) (void)socket->shutdown(std::chrono::steady_clock::now() + std::chrono::milliseconds(500));
    }
    ~WebSocketDownload() override { shutdown(); }

    std::mutex mutex;
    std::shared_ptr<nodetool::net::WebSocket> ws; // guarded by mutex
};

} // namespace

nodetool::net::WsRequest downloadRequest(std::string_view baseUrl, std::string_view token, std::string_view userId) {
    nodetool::net::WsRequest request;
    const bool https = baseUrl.starts_with("https://");
    if (!https && !baseUrl.starts_with("http://")) return request;
    auto rest = baseUrl.substr(https ? 8 : 7);
    while (rest.ends_with('/')) rest.remove_suffix(1);
    const auto authority = rest.substr(0, rest.find('/'));
    std::string_view host = authority;
    if (host.starts_with('[')) {
        host = host.substr(1, host.find(']') == std::string_view::npos ? host.size() - 1 : host.find(']') - 1);
    } else if (const auto colon = host.rfind(':'); colon != std::string_view::npos) {
        host = host.substr(0, colon);
    }
    const bool loopback = host == "localhost" || nodetool::net::isLoopbackIpLiteral(host);
    request.url = (https ? "wss://" : "ws://") + std::string(rest) + "/ws/download";
    if (!token.empty() && (https || loopback)) request.headers.push_back({"Authorization", "Bearer " + std::string(token)});
    // A loopback name may resolve off the machine. Without TLS the token goes
    // only to a loopback address, also on the fallback transport.
    if (!token.empty() && !https && loopback) request.egress = nodetool::net::EgressPolicy::loopbackOnly({"/ws/download"});
    request.headers.push_back({"x-user-id", std::string(userId)});
    return request;
}

std::shared_ptr<DownloadSocket> openWebSocket(nodetool::net::WsRequest request, DownloadHandlers handlers,
                                              std::shared_ptr<nodetool::net::Client> client) {
    auto download = std::make_shared<WebSocketDownload>();
    nodetool::net::WsHandlers ws;
    ws.onOpen = [open = handlers.onOpen](const nodetool::net::ResponseHead&) { if (open) open(); };
    ws.onMessage = [text = handlers.onText](nodetool::net::WsMessage message) {
        if (!text || message.kind != nodetool::net::WsFrameKind::Text) return;
        text(std::string(reinterpret_cast<const char*>(message.payload.view().data()), message.payload.size()));
    };
    ws.onClose = [close = handlers.onClose](std::uint16_t, std::string) { if (close) close(); };
    ws.onError = [close = handlers.onClose](nodetool::Error) { if (close) close(); };
    auto socket = std::make_shared<nodetool::net::WebSocket>(
        client ? client->connectWebSocket(std::move(request), std::move(ws))
               : nodetool::net::WebSocket::connect(std::move(request), std::move(ws)));
    std::lock_guard lock(download->mutex);
    download->ws = std::move(socket);
    return download;
}

Host::Host(QObject* parent) : QObject(parent), m_receiver(nodetool::qt::Receiver::create(this)) {}

Host::~Host() {
    m_tasks.clear();
    dropSocket();
}

void Host::dropSocket() {
    ++m_socketSerial;
    m_socketOpen = false;
    if (auto socket = std::exchange(m_socket, nullptr)) socket->shutdown();
    m_queuedCommands.clear();
}

void Host::invalidateCache() {
    ++m_cacheGeneration;
    m_queryCache.clear();
    m_inFlight.clear();
}

void Host::configure(const QString& identity, Rpc rpc, OpenDownloadSocket openDownload) {
    m_tasks.clear();
    m_pending = 0;
    ++m_accountGeneration;
    invalidateCache();
    m_rankedKeys.clear();
    dropSocket();
    m_downloads.clear();
    m_requestedRows.clear();
    const bool live = !identity.isEmpty() && rpc;
    m_identity = live ? identity : QString{};
    m_rpc = live ? std::move(rpc) : Rpc{};
    m_openDownload = live ? std::move(openDownload) : OpenDownloadSocket{};
    for (auto* catalog : std::as_const(m_catalogs)) {
        catalog->setDownloadState({}, {});
        catalog->setIdentity(m_identity);
        catalog->reload();
    }
    emit changed();
}

Catalog* Host::catalogFor(const QString& modelType, const QStringList& allowedProviders, const QStringList& tasks,
                          const QString& nodeType) {
    const auto defaultContext = modelType == "image_model" && nodeType == "nodetool.image.Upscale" ? QStringLiteral("image_model:upscale")
        : modelType == "image_model" && nodeType == "nodetool.image.RemoveBackground" ? QStringLiteral("image_model:remove_background") : modelType;
    const auto recommendations = detail::catalogRecommendationProcedure(nodeType, modelType);
    const auto key = QStringList{modelType, allowedProviders.join(','), tasks.join(','), recommendations, defaultContext}.join('|');
    if (auto* existing = m_catalogs.value(key)) return existing;
    auto* catalog = new Catalog(this); // NOLINT(cppcoreguidelines-owning-memory): owned by Qt parent (this)
    catalog->setDefaultContext(defaultContext);
    catalog->setFilter(allowedProviders, tasks);
    catalog->setRecommendationProcedure(recommendations);
    if (modelType.startsWith("hf.") || modelType.startsWith("tjs.")) catalog->setRepositoryType(modelType);
    catalog->setMode(detail::catalogModeForType(modelType));
    catalog->setIdentity(m_identity);
    catalog->setMutation([this](const QString& procedure, QJsonValue input, Catalog::Completion done) { // json-boundary: model picker catalog transport
        mutate(procedure, input, std::move(done));
    });
    catalog->setBeforeRefresh([this] { invalidateCache(); });
    catalog->setDownloadHandler({
        [this](const QString& rowKey, const QVariantList& targets, const QString& type) { startDownload(rowKey, targets, type); },
        [this](const QString& id) { cancelDownload(id); }});
    catalog->setDownloadState(m_downloads, m_requestedRows);
    catalog->setQuery([this](const QString& procedure, QJsonObject input, Catalog::Completion done) { // json-boundary: model picker catalog transport
        query(procedure, input, std::move(done));
    });
    m_catalogs.insert(key, catalog);
    return catalog;
}

void Host::query(const QString& procedure, const QJsonValue& input, Catalog::Completion done) { // json-boundary: tRPC wire values
    if (!m_rpc) return;
    const bool forceRefresh = input.isObject() && input.toObject().value(QStringLiteral("refresh")).toBool();
    const auto cacheKey = queryCacheKey(procedure, input);
    const auto now = std::chrono::steady_clock::now();
    if (!forceRefresh) {
        if (const auto it = m_queryCache.constFind(cacheKey); it != m_queryCache.cend()) {
            if (now - it->storedAt < kQueryCacheTtl) {
                const auto cached = it->value;
                if (done) done(cached, {});
                return;
            }
            m_queryCache.erase(it);
        }
        if (const auto it = m_inFlight.constFind(cacheKey); it != m_inFlight.cend()) {
            (*it)->waiters.push_back(std::move(done));
            return;
        }
    }
    // Shared between m_inFlight (coalescing callers) and the completion lambda,
    // both executing exclusively on Host's Qt thread.
    auto inFlight = std::make_shared<InFlightQuery>();
    inFlight->generation = m_cacheGeneration;
    inFlight->waiters.push_back(std::move(done));
    m_inFlight.insert(cacheKey, inFlight);
    std::erase_if(m_tasks, [](const nodetool::Task& task) { return !task.pending(); });
    ++m_pending;
    const QPointer<Host> self(this);
    const auto accountGeneration = m_accountGeneration;
    m_tasks.push_back(m_rpc(procedure, input, false).then(m_receiver,
        [self, procedure, cacheKey, inFlight, accountGeneration](nodetool::Result<QJsonValue> result) mutable { // json-boundary: tRPC wire values
            if (!self || self->m_accountGeneration != accountGeneration) return;
            --self->m_pending;
            if (self->m_inFlight.value(cacheKey) == inFlight) {
                self->m_inFlight.remove(cacheKey);
            }
            if (result) {
                if (inFlight->generation == self->m_cacheGeneration) {
                    self->m_queryCache.insert(cacheKey, {result.value(), std::chrono::steady_clock::now()});
                }
                if (procedure == "models.rankedKeys") {
                    self->m_rankedKeys.clear();
                    for (const auto& entry : result.value().toArray()) {
                        if (entry.isString()) self->m_rankedKeys.append(entry.toString());
                    }
                }
            }
            // Move waiters out before invoking them; a callback may destroy or reconfigure this host.
            auto waiters = std::move(inFlight->waiters);
            const QString errorMessage = result
                ? QString{}
                : tr("Could not load models (%1). Retry or check provider configuration.")
                      .arg(QString::fromStdString(result.error().message));
            const QJsonValue value = result ? result.value() : QJsonValue{}; // json-boundary: tRPC wire values
            for (auto& waiter : waiters) {
                if (!self || self->m_accountGeneration != accountGeneration) break;
                if (waiter) waiter(value, errorMessage);
            }
            if (self && self->m_accountGeneration == accountGeneration) emit self->changed();
        }));
}

void Host::mutate(const QString& procedure, const QJsonValue& input, Catalog::Completion done) { // json-boundary: tRPC wire values
    call(procedure, input, true, std::move(done));
}

void Host::call(const QString& procedure, const QJsonValue& input, bool mutation, Catalog::Completion done) { // json-boundary: tRPC wire values
    if (!m_rpc) return;
    std::erase_if(m_tasks, [](const nodetool::Task& task) { return !task.pending(); });
    ++m_pending;
    const QPointer<Host> self(this);
    m_tasks.push_back(m_rpc(procedure, input, mutation).then(m_receiver,
        [self, procedure, done = std::move(done)](nodetool::Result<QJsonValue> result) mutable { // json-boundary: tRPC wire values
            if (!self) return;
            --self->m_pending;
            if (result && procedure == "models.rankedKeys") {
                self->m_rankedKeys.clear();
                for (const auto& entry : result.value().toArray()) {
                    if (entry.isString()) self->m_rankedKeys.append(entry.toString());
                }
            }
            // The caller's callback may destroy this host.
            const auto finish = std::move(done);
            if (!result) {
                const auto message = QString::fromStdString(result.error().message);
                finish({}, tr("Could not load models (%1). Retry or check provider configuration.").arg(message));
            } else {
                finish(result.value(), {});
            }
            if (self) emit self->changed();
        }));
}

// handleModelDownload and startDownload in the web: a row remembers its click,
// skips a repository another row is already downloading, and sends one
// start_download per repository. Ollama tags go through models.pullOllamaModel.
void Host::startDownload(const QString& rowKey, const QVariantList& targets, const QString& modelType) {
    static const QSet<QString> active{"running", "progress", "start", "pending"};
    if (!m_rpc) return;
    if (!m_requestedRows.contains(rowKey)) m_requestedRows.append(rowKey);
    for (const auto& entry : targets) {
        const auto target = entry.toMap();
        const auto id = target.value("id").toString();
        if (active.contains(m_downloads.value(id).toMap().value("status").toString())) continue;
        const auto type = target.value("model_type").toString().isEmpty() ? modelType : target.value("model_type").toString();
        m_downloads.insert(id, QVariantMap{{"status", "pending"}, {"downloaded_bytes", 0}, {"total_bytes", 0}, {"model_type", type}});
        if (type == "llama_model") {
            mutate(QStringLiteral("models.pullOllamaModel"), QJsonObject{{"model", id}}, [self = QPointer<Host>(this), id](QJsonValue value, QString error) { // json-boundary: tRPC wire values
                if (!self) return;
                const auto result = value.toObject();
                const bool failed = !error.isEmpty() || result.value("status").toString() == "unavailable";
                self->updateDownload(id, {{"status", failed ? "error" : "completed"}, {"message", error.isEmpty() ? result.value("message").toVariant() : QVariant(error)}});
            });
            continue;
        }
        const auto path = target.value("path").toString();
        QJsonObject command{{"command", "start_download"}, {"repo_id", target.value("repo_id").toString()}, // json-boundary: /ws/download WebSocket frame
                            {"model_type", type}, {"scope", "local"}};
        // A single file downloads as an allow list of that file.
        if (!path.isEmpty()) {
            command.insert("path", path);
            command.insert("allow_patterns", QJsonArray{path}); // json-boundary: /ws/download WebSocket frame
            command.insert("ignore_patterns", QJsonArray{});    // json-boundary: /ws/download WebSocket frame
        } else {
            command.insert("path", QJsonValue::Null); // json-boundary: /ws/download WebSocket frame
            command.insert("allow_patterns", QJsonValue::fromVariant(target.value("allow_patterns")));   // json-boundary: /ws/download WebSocket frame
            command.insert("ignore_patterns", QJsonValue::fromVariant(target.value("ignore_patterns"))); // json-boundary: /ws/download WebSocket frame
        }
        sendDownloadCommand(QJsonDocument(command).toJson(QJsonDocument::Compact)); // json-boundary: /ws/download WebSocket frame
    }
    publishDownloads();
}

void Host::cancelDownload(const QString& id) {
    if (!m_downloads.contains(id)) return;
    sendDownloadCommand(QJsonDocument(QJsonObject{{"command", "cancel_download"}, {"id", id}}).toJson(QJsonDocument::Compact)); // json-boundary: /ws/download WebSocket frame
    updateDownload(id, {{"status", "cancelled"}});
}

void Host::sendDownloadCommand(const QByteArray& command) {
    if (m_socket && m_socketOpen) {
        if (m_socket->sendText(std::string_view(command.constData(), static_cast<std::size_t>(command.size())))) return;
        // A half-open socket refuses frames before its close arrives: replace it.
        auto queued = std::exchange(m_queuedCommands, {});
        dropSocket();
        m_queuedCommands = std::move(queued);
    }
    m_queuedCommands.append(command);
    if (m_socket || !m_openDownload) {
        if (!m_openDownload) downloadClosed(m_socketSerial);
        return;
    }
    const auto serial = ++m_socketSerial;
    std::weak_ptr<nodetool::qt::Receiver> weak = m_receiver;
    const QPointer<Host> self(this);
    const auto post = [weak](std::function<void()> fn) {
        if (auto receiver = weak.lock()) receiver->post(std::move(fn));
    };
    DownloadHandlers handlers;
    handlers.onOpen = [post, self, serial] { post([self, serial] { if (self) self->downloadOpened(serial); }); };
    handlers.onText = [post, self, serial](std::string text) {
        post([self, serial, text = QByteArray::fromStdString(text)] { if (self) self->receiveDownloadFrame(serial, text); });
    };
    handlers.onClose = [post, self, serial] { post([self, serial] { if (self) self->downloadClosed(serial); }); };
    m_socket = m_openDownload(std::move(handlers));
    if (!m_socket) downloadClosed(serial);
}

void Host::downloadOpened(quint64 serial) {
    if (serial != m_socketSerial || !m_socket) return;
    m_socketOpen = true;
    const auto queued = std::exchange(m_queuedCommands, {});
    for (const auto& command : queued) {
        (void)m_socket->sendText(std::string_view(command.constData(), static_cast<std::size_t>(command.size())));
    }
}

// A lost socket fails the downloads still waiting for their first frame, as
// the web store does, so a row never spins forever.
void Host::downloadClosed(quint64 serial) {
    if (serial != m_socketSerial) return;
    dropSocket();
    for (auto it = m_downloads.begin(); it != m_downloads.end(); ++it) {
        auto download = it.value().toMap();
        if (download.value("status").toString() == "pending") {
            download.insert("status", "error");
            download.insert("message", tr("Failed to connect to download service"));
            it.value() = download;
        }
    }
    publishDownloads();
}

// The JSON progress frames of /ws/download, keyed like the web store.
void Host::receiveDownloadFrame(quint64 serial, const QByteArray& text) {
    // A frame queued by a socket this host already dropped.
    if (serial != m_socketSerial) return;
    const auto frame = QJsonDocument::fromJson(text).object(); // json-boundary: /ws/download WebSocket frame
    const auto repo = frame.value("repo_id").toString();
    const auto status = frame.value("status").toString();
    const auto message = frame.value("error").toString().isEmpty() ? frame.value("message").toString() : frame.value("error").toString();
    if (repo.isEmpty()) {
        if (status != "error") return;
        for (auto it = m_downloads.begin(); it != m_downloads.end(); ++it) {
            if (it.value().toMap().value("status").toString() == "pending") {
                auto download = it.value().toMap();
                download.insert("status", "error");
                download.insert("message", message.isEmpty() ? tr("Download failed") : message);
                it.value() = download;
            }
        }
        publishDownloads();
        return;
    }
    const auto path = frame.value("path").toString();
    const auto id = path.isEmpty() ? repo : repo + "/" + path;
    // A dismissed or cancelled row stays dismissed.
    if (!m_downloads.contains(id) || m_downloads.value(id).toMap().value("status").toString() == "cancelled") return;
    static const QSet<QString> statuses{"pending", "idle", "running", "completed", "cancelled", "error", "start", "progress"};
    QVariantMap update{{"downloaded_bytes", frame.value("downloaded_bytes").toDouble()},
                       {"total_bytes", frame.value("total_bytes").toDouble()}, {"message", message}};
    if (statuses.contains(status)) update.insert("status", status);
    updateDownload(id, update);
}

void Host::updateDownload(const QString& id, const QVariantMap& update) {
    if (!m_downloads.contains(id)) return;
    auto download = m_downloads.value(id).toMap();
    for (auto it = update.begin(); it != update.end(); ++it) download.insert(it.key(), it.value());
    m_downloads.insert(id, download);
    publishDownloads();
    // A finished download can change any model list, so every catalog reloads.
    if (update.value("status").toString() == "completed") {
        invalidateCache();
        for (auto* catalog : std::as_const(m_catalogs)) {
            if (catalog->loaded()) catalog->reload();
        }
    }
}

void Host::publishDownloads() {
    for (auto* catalog : std::as_const(m_catalogs)) catalog->setDownloadState(m_downloads, m_requestedRows);
    emit changed();
}

} // namespace nt::modelpicker
