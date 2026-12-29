#pragma once

// Where the tier 1 calls of the open timeline go (docs/plans/native-apps/sidecar.md,
// section 2): generate_media, lookup_generations, cancel_generation,
// generate_text and transcribe_audio, and the reads and writes that follow
// them. A server timeline sends them to its server. A local timeline sends the
// calls to the provider sidecar (BundledServer.h, started by
// nt::ai::GenerationTransport) and reads and writes its data through the local
// host, whose owner is the daemon.

#include "assets/AssetMedia.h"
#include "server/AutosaveController.h"
#include "server/SessionRpc.h"

#include <QJsonObject>
#include <QString>

#include <memory>
#include <optional>

namespace nt::server {

class TimelineHost;

// The target of the tier 1 calls: the save target of a server timeline, or,
// for a local timeline, a target with `documentId`, the local recovery folder
// and the local host, and no server URL. nullopt for a fixture file. UI thread.
std::optional<SaveTarget> generationTarget(const QString& documentId = {});

// Only for endpoints absent from the daemon and the provider sidecar.
std::optional<SaveTarget> remoteGenerationTarget();

// True for the target of a local timeline.
bool isLocalTarget(const SaveTarget& target);

// The refusal of the tier 1 calls of `target`, or empty when they can go
// out. A local target needs the daemon as the owner of its data: the sidecar
// reaches the data only through the daemon (rule R2).
QString localGenerationRefusal(const SaveTarget& target);

// The open timeline's data for one worker call: the server's tRPC procedures
// for a server target, or the local host for a local target. Procedures without a local implementation return
// UNSUPPORTED.
//
// Thread affinity: one worker thread. Blocking: never call it on the UI
// thread. Construct one per worker call. It shares the local host with the
// app, and owns its server client.
class TargetClient {
public:
    explicit TargetClient(const SaveTarget& target, int timeoutMs = 30000);
    ~TargetClient();
    TargetClient(const TargetClient&) = delete;
    TargetClient& operator=(const TargetClient&) = delete;

    bool local() const { return m_host != nullptr; }
    // The server client, or null for a local target.
    SessionRpcClient* server() { return m_server.get(); }
    // The local host's media store, or null.
    std::shared_ptr<nodetool::MediaStore> media() const;

    void setExpectedInstance(const QString& instance);
    RpcResult getAsset(const QString& id);
    RpcResult query(const QString& procedure, const QJsonObject& input, std::stop_token stop = {});
    std::vector<RpcResult> queryAll(const std::vector<std::pair<QString, QJsonObject>>& calls);
    RpcResult upload(const QJsonObject& fields, const QString& path, const QString& contentType);
    RpcResult mutate(const QString& procedure, const QJsonObject& input, std::uint64_t draftGeneration = 0,
                     const QByteArray& documentJson = {});

private:
    RpcResult loadDocument(const QString& procedure, const QJsonObject& input);
    RpcResult saveDocument(const QString& procedure, const QJsonObject& input, std::uint64_t draftGeneration,
                           const QByteArray& documentJson);

    std::unique_ptr<SessionRpcClient> m_server;
    // Shared with the app and its other users of the host.
    std::shared_ptr<TimelineHost> m_host;
};

// The media of `asset` for `clip`, from the server or the local media store.
// Local leases are pinned in `protection` for `generation`. Blocking.
nt::Clip resolveTargetMedia(TargetClient& client, const QJsonObject& asset, const QJsonObject& clip,
                            nt::assets::MediaProtection& protection, quint64 generation);

// The asset with a probed video duration when it has none. Blocking.
QJsonObject withProbedTargetDuration(TargetClient& client, QJsonObject asset);

}  // namespace nt::server
