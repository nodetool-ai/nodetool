#pragma once

// The fifth Host part, beside rows(), documents(), media() and the settings
// (decision D6, reshaped by D7): the feature groups that need Node logic.
// Each group is one typed client over the host's EndpointResolver
// (endpoint.h), so the same code serves a Remote host through its server and
// a local host through the provider sidecar. A panel calls the group and
// never asks which one it has.
//
// The groups so far: providers(), the provider and model catalog with the
// known credit of each provider
// (docs/plans/native-apps/host-interface-native.md, section 8.8, which names
// the group). The full Providers of section 8.8, with chat and media
// generation, is not here yet: chat in a local app runs through
// nodetool::Providers of native/providers.

#include <nodetool/app_host/endpoint.h>
#include <nodetool/core/result.h>

#include <QJsonObject>

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace nodetool::app {

// One entry of models.providers: a provider that can list models now.
// Immutable value.
struct ProviderInfo {
    std::string id;           // "fal_ai"
    std::string displayName;  // empty: none
    std::string access;       // "remote_api", "local", ... empty: unknown
    std::vector<std::string> capabilities;  // "text_to_video", ...
};

// One entry of settings.providerCatalog: whether the provider's key is set.
// Immutable value.
struct ProviderSetup {
    std::string id;
    std::string name;
    bool configured = false;
    std::vector<std::string> keys;  // the secret names it reads, never their values
};

// What is known about the remaining credit of a provider account
// (ProviderCredit of @nodetool-ai/runtime). Immutable value.
struct CreditStatus {
    std::string state;                // "available", "low" or "exhausted"
    std::optional<double> remaining;  // in `unit`; nullopt: the provider does not say
    std::optional<double> limit;      // the cap `remaining` counts down from; nullopt: none
    std::string unit;                 // "currency", "credits" or "characters"; empty: not said
    std::string currency;             // ISO 4217 code for the unit "currency"; empty: not said
    std::string source;               // "balance_endpoint", or "call_failure": a call was refused for payment
    std::string summary;              // one English line to show as-is
};

// One entry of settings.providerCredits: a provider whose key is set.
// Immutable value.
struct ProviderCredit {
    std::string id;
    bool supported = false;              // NodeTool can read the provider's balance
    std::optional<CreditStatus> credit;  // nullopt: nothing is known
};

// The model lists: models.<kind>ByProvider for the provider kinds, and the
// repository lists models.huggingfaceByType, models.transformersJsByType and
// models.ollama.
enum class ModelKind : std::uint8_t {
    Language, Image, Video, Speech, Transcription, Music, Embedding, Rerank, AudioToAudio, Model3d,
    HuggingFace, TransformersJs, Ollama
};

// Immutable value.
struct ModelQuery {
    ModelKind kind = ModelKind::Language;
    std::string provider;   // the provider kinds
    std::string modelType;  // HuggingFace and TransformersJs: "hf.model", "tjs.text_generation", ...
    std::string scope;      // HuggingFace: "local" or "worker", empty: the server's default
};

// Whether a model can run now (resolveModelExecutionAvailability of
// @nodetool-ai/generation-services). Immutable value.
struct ModelExecution {
    std::string state;  // "ready", "needs_download", ...
    std::string kind;   // "api", "local", ...
    std::string label;
};

// One model of a list. Immutable value.
struct ModelInfo {
    std::string id;
    std::string provider;
    std::string name;
    std::string type;  // "video_model", ...
    std::optional<ModelExecution> execution;
    // The whole entry as the server sends it (UnifiedModel), parsed once with
    // the response. The model picker keeps it for its constraint fields, such
    // as durations and voices, and hands it to QML. Empty when a fake gives
    // only the fields above.
    QJsonObject entry;
};

// The provider and model catalog of the host.
//
// Thread affinity: UI thread only. No method blocks. Each Op completes on a
// network thread: deliver it with Op::then(receiver). Dropping the Op or its
// Task cancels the request. Errors: Unsupported when the endpoint does not
// serve the procedure, Offline when it does not answer, SidecarFailed when
// the provider sidecar does not start, and the server's own error otherwise.
class Providers {
public:
    virtual ~Providers() = default;
    // Whether this host serves `procedure`, such as "models.providers". A
    // server serves every procedure. The provider sidecar serves the
    // procedures of this group's typed methods for the provider kinds.
    virtual bool supports(std::string_view procedure) const = 0;
    // True when a call answers without a process start. A panel that has
    // not been opened waits while this is false (sidecar.md, rule R3).
    virtual bool ready() const = 0;
    virtual Op<std::vector<ProviderInfo>> listProviders() = 0;         // models.providers
    virtual Op<std::vector<ProviderSetup>> providerCatalog() = 0;      // settings.providerCatalog
    // From the host's credit cache: a balance read is at most ten minutes old,
    // and a call refused for payment counts for fifteen.
    virtual Op<std::vector<ProviderCredit>> providerCredits() = 0;     // settings.providerCredits
    virtual Op<std::vector<std::string>> rankedModelKeys() = 0;        // models.rankedKeys
    virtual Op<std::vector<ModelInfo>> listModels(ModelQuery query) = 0;
    // One procedure as JSON text, for the ports that take raw calls, such as
    // ProviderBackends::Call of native/provider-settings. Unsupported when
    // supports(procedure) is false.
    virtual Op<std::string> call(std::string procedure, std::string inputJson, bool mutation) = 0;
    // One message to the host's MCP endpoint (EndpointResolver::mcp), which
    // serves the server's provider tools: find_model, list_providers,
    // list_models, generate_text and transcribe_audio. The timeline's MCP
    // server forwards those tools through it.
    virtual Op<McpAnswer> mcp(McpRequest request) = 0;
};

// The one Providers client: parses each response once into the values above.
std::shared_ptr<Providers> providersClient(std::shared_ptr<EndpointResolver> endpoints);

// The procedure of a model list, such as "models.videoByProvider".
std::string_view modelListProcedure(ModelKind kind) noexcept;
// The kind of a model list procedure, or nullopt for another procedure.
std::optional<ModelKind> modelKindOf(std::string_view procedure) noexcept;

// The groups of one host. The host builds it at open and owns it. A panel
// keeps a group only while the host stays the same.
//
// Thread affinity: immutable after construction, so every accessor is
// thread-safe. The groups have their own thread rules.
class Services final {
public:
    // `accountKey` names the account that panels keep favorites and
    // selections under. It stays the same across sidecar restarts.
    Services(std::shared_ptr<Providers> providers, std::string accountKey)
        : m_providers(std::move(providers)), m_accountKey(std::move(accountKey)) {}
    // Shared with the panels that call it while the host stays open.
    const std::shared_ptr<Providers>& providers() const noexcept { return m_providers; }
    const std::string& accountKey() const noexcept { return m_accountKey; }

private:
    const std::shared_ptr<Providers> m_providers;
    const std::string m_accountKey;
};

// Services for a server that no host serves: a ServerSession of its own,
// shut down off the calling thread when the last copy goes. For tools and
// tests that point one panel at one server. Null when the URL is not valid.
std::shared_ptr<const Services> serverServices(const std::string& baseUrl, const std::string& token);

}  // namespace nodetool::app
