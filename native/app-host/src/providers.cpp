#include <nodetool/app_host/app_host.h>
#include <nodetool/app_host/services.h>

#include <nodetool/session/session.h>

#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonParseError>

#include <array>
#include <chrono>
#include <utility>

namespace nodetool::app {
namespace {

struct ModelList {
    ModelKind kind;
    std::string_view procedure;
};

constexpr std::array<ModelList, 13> kModelLists{{
    {ModelKind::Language, "models.llmByProvider"},
    {ModelKind::Image, "models.imageByProvider"},
    {ModelKind::Video, "models.videoByProvider"},
    {ModelKind::Speech, "models.ttsByProvider"},
    {ModelKind::Transcription, "models.asrByProvider"},
    {ModelKind::Music, "models.musicByProvider"},
    {ModelKind::Embedding, "models.embeddingByProvider"},
    {ModelKind::Rerank, "models.rerankByProvider"},
    {ModelKind::AudioToAudio, "models.audioToAudioByProvider"},
    {ModelKind::Model3d, "models.model3dByProvider"},
    {ModelKind::HuggingFace, "models.huggingfaceByType"},
    {ModelKind::TransformersJs, "models.transformersJsByType"},
    {ModelKind::Ollama, "models.ollama"},
}};

bool providerKind(ModelKind kind) {
    return kind != ModelKind::HuggingFace && kind != ModelKind::TransformersJs && kind != ModelKind::Ollama;
}

// The procedures the provider sidecar serves (packages/sidecar/src/routes/).
bool sidecarServes(std::string_view procedure) {
    if (procedure == "models.providers" || procedure == "settings.providerCatalog" || procedure == "settings.providerCredits" ||
        procedure == "models.rankedKeys" || procedure == "comfy.nodes" || procedure == "comfy.serverStatus" ||
        procedure == "comfy.importGraph" || procedure == "runtimes.list" || procedure == "runtimes.install" ||
        procedure == "runtimes.remove" || procedure == "runtimes.job" || procedure == "runtimes.cancel" ||
        procedure == "packs.runtimeStatuses" || procedure == "packs.listBuiltins" || procedure == "packs.setBuiltinEnabled") {
        return true;
    }
    const auto kind = modelKindOf(procedure);
    return kind && providerKind(*kind);
}

std::string text(const QJsonObject& object, QLatin1StringView key) { return object.value(key).toString().toStdString(); }

std::vector<std::string> strings(const QJsonValue& value) {
    std::vector<std::string> out;
    for (const auto& entry : value.toArray()) {
        if (entry.isString()) out.push_back(entry.toString().toStdString());
    }
    return out;
}

// Parses `result.data` once. Corrupt when it is not a JSON array.
Result<QJsonArray> array(const std::string& json, std::string_view procedure) {
    QJsonParseError error{};
    const auto document = QJsonDocument::fromJson(QByteArray::fromRawData(json.data(), static_cast<qsizetype>(json.size())), &error);
    if (error.error != QJsonParseError::NoError || !document.isArray()) {
        return Error{Errc::Corrupt, std::string(procedure) + " did not return a list.", std::string(procedure)};
    }
    return document.array();
}

ProviderInfo providerOf(const QJsonObject& object) {
    return {text(object, QLatin1StringView("provider")), text(object, QLatin1StringView("display_name")),
            text(object, QLatin1StringView("access")), strings(object.value(QLatin1StringView("capabilities")))};
}

ProviderSetup setupOf(const QJsonObject& object) {
    return {text(object, QLatin1StringView("provider")), text(object, QLatin1StringView("name")),
            object.value(QLatin1StringView("configured")).toBool(), strings(object.value(QLatin1StringView("keys")))};
}

std::optional<double> number(const QJsonObject& object, QLatin1StringView key) {
    const auto value = object.value(key);
    return value.isDouble() ? std::optional<double>(value.toDouble()) : std::nullopt;
}

ProviderCredit creditOf(const QJsonObject& object) {
    ProviderCredit entry{text(object, QLatin1StringView("provider")), object.value(QLatin1StringView("supported")).toBool(), std::nullopt};
    if (const auto credit = object.value(QLatin1StringView("credit")); credit.isObject()) {
        const auto value = credit.toObject();
        entry.credit = CreditStatus{text(value, QLatin1StringView("state")),    number(value, QLatin1StringView("remaining")),
                                    number(value, QLatin1StringView("limit")),  text(value, QLatin1StringView("unit")),
                                    text(value, QLatin1StringView("currency")), text(value, QLatin1StringView("source")),
                                    text(value, QLatin1StringView("summary"))};
    }
    return entry;
}

ModelInfo modelOf(QJsonObject object) {
    ModelInfo model;
    model.id = text(object, QLatin1StringView("id"));
    model.provider = text(object, QLatin1StringView("provider"));
    model.name = text(object, QLatin1StringView("name"));
    model.type = text(object, QLatin1StringView("type"));
    if (const auto execution = object.value(QLatin1StringView("execution")); execution.isObject()) {
        const auto value = execution.toObject();
        model.execution = ModelExecution{text(value, QLatin1StringView("state")), text(value, QLatin1StringView("kind")),
                                         text(value, QLatin1StringView("label"))};
    }
    model.entry = std::move(object);
    return model;
}

std::string inputOf(const ModelQuery& query) {
    QJsonObject input;
    if (providerKind(query.kind)) {
        input.insert(QLatin1StringView("provider"), QString::fromStdString(query.provider));
    } else if (query.kind != ModelKind::Ollama) {
        input.insert(QLatin1StringView("model_type"), QString::fromStdString(query.modelType));
        if (query.kind == ModelKind::HuggingFace && !query.scope.empty()) {
            input.insert(QLatin1StringView("scope"), QString::fromStdString(query.scope));
        }
    }
    return QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString();
}

template <class T>
Op<T> failed(Error error) {
    Completion<T> out;
    auto op = out.operation();
    out.complete(std::move(error));
    return op;
}

// Completes `out` with `decode` of the answer of `op`. `decode` runs on the
// network thread that completes `op`, once.
template <class T, class Decode>
Op<T> decoded(Op<std::string> op, Decode decode) {
    Completion<T> out;
    auto result = out.operation();
    (void)std::move(op).forward([out, decode = std::move(decode)](Result<std::string> answer) mutable {
        if (!answer) {
            out.complete(answer.error());
            return;
        }
        out.complete(decode(answer.value()));
    });
    return result;
}

// UI thread only, as the resolver it calls. The decoders run on network
// threads and touch only the answer they decode.
class ProvidersClient final : public Providers {
public:
    explicit ProvidersClient(std::shared_ptr<EndpointResolver> endpoints) : m_endpoints(std::move(endpoints)) {}

    bool supports(std::string_view procedure) const override {
        switch (m_endpoints->kind()) {
        case EndpointKind::Server: return true;
        case EndpointKind::Sidecar: return sidecarServes(procedure);
        case EndpointKind::None: return false;
        }
        return false;
    }

    // A host with no endpoint answers at once, with its error.
    bool ready() const override {
        return m_endpoints->kind() == EndpointKind::None || m_endpoints->ready().has_value();
    }

    Op<std::vector<ProviderInfo>> listProviders() override {
        return query<std::vector<ProviderInfo>>("models.providers", "{}", [](const std::string& json) {
            return list(json, "models.providers", providerOf);
        });
    }

    Op<std::vector<ProviderSetup>> providerCatalog() override {
        return query<std::vector<ProviderSetup>>("settings.providerCatalog", "{}", [](const std::string& json) {
            return list(json, "settings.providerCatalog", setupOf);
        });
    }

    Op<std::vector<ProviderCredit>> providerCredits() override {
        return query<std::vector<ProviderCredit>>("settings.providerCredits", "{}", [](const std::string& json) {
            return list(json, "settings.providerCredits", creditOf);
        });
    }

    Op<std::vector<std::string>> rankedModelKeys() override {
        return query<std::vector<std::string>>("models.rankedKeys", "{}", [](const std::string& json) -> Result<std::vector<std::string>> {
            auto parsed = array(json, "models.rankedKeys");
            if (!parsed) return parsed.error();
            return strings(parsed.value());
        });
    }

    Op<std::vector<ModelInfo>> listModels(ModelQuery query) override {
        // A view of the static procedure table, so the decoder copies without throwing.
        const std::string_view procedure = modelListProcedure(query.kind);
        return this->query<std::vector<ModelInfo>>(std::string(procedure), inputOf(query), [procedure](const std::string& json) {
            return list(json, procedure, [](const QJsonObject& object) { return modelOf(object); });
        });
    }

    Op<std::string> call(std::string procedure, std::string inputJson, bool mutation) override {
        if (refuses(procedure)) return failed<std::string>(unsupported(procedure));
        return m_endpoints->trpc(std::move(procedure), std::move(inputJson), mutation);
    }
    Op<McpAnswer> mcp(McpRequest request) override { return m_endpoints->mcp(std::move(request)); }

private:
    static Error unsupported(std::string_view procedure) {
        return Error{Errc::Unsupported, "This needs a NodeTool server.", std::string(procedure)};
    }

    // A host with no endpoint answers every call with the resolver's error,
    // which says why it has none.
    bool refuses(std::string_view procedure) const {
        return m_endpoints->kind() != EndpointKind::None && !supports(procedure);
    }

    template <class T, class Decode>
    Op<T> query(const std::string& procedure, std::string inputJson, Decode decode) {
        if (refuses(procedure)) return failed<T>(unsupported(procedure));
        return decoded<T>(m_endpoints->trpc(procedure, std::move(inputJson), false), std::move(decode));
    }

    template <class Map>
    static auto list(const std::string& json, std::string_view procedure, Map map)
        -> Result<std::vector<decltype(map(QJsonObject{}))>> {
        auto parsed = array(json, procedure);
        if (!parsed) return parsed.error();
        std::vector<decltype(map(QJsonObject{}))> out;
        out.reserve(static_cast<std::size_t>(parsed.value().size()));
        for (const auto& entry : parsed.value()) {
            if (entry.isObject()) out.push_back(map(entry.toObject()));
        }
        return out;
    }

    // Shared with the host, which built it and may hand it to other groups.
    const std::shared_ptr<EndpointResolver> m_endpoints;
};

// Thread-safe: shuts its session down on a helper thread when it goes.
struct OwnedSession {
    OwnedSession() = default;
    OwnedSession(const OwnedSession&) = delete;
    OwnedSession& operator=(const OwnedSession&) = delete;
    std::shared_ptr<session::ServerSession> session;
    ~OwnedSession() {
        if (!session) return;
        detail::runOffUiThread([owned = std::move(session)]() mutable {
            (void)owned->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
            owned.reset();
        });
    }
};

}  // namespace

std::string_view modelListProcedure(ModelKind kind) noexcept {
    for (const auto& list : kModelLists) {
        if (list.kind == kind) return list.procedure;
    }
    return {};
}

std::optional<ModelKind> modelKindOf(std::string_view procedure) noexcept {
    for (const auto& list : kModelLists) {
        if (list.procedure == procedure) return list.kind;
    }
    return std::nullopt;
}

std::shared_ptr<Providers> providersClient(std::shared_ptr<EndpointResolver> endpoints) {
    return std::make_shared<ProvidersClient>(std::move(endpoints));
}

std::shared_ptr<const Services> serverServices(const std::string& baseUrl, const std::string& token) {
    session::SessionOptions options;
    options.baseUrl = baseUrl;
    options.token = token;
    auto created = session::ServerSession::create(std::move(options));
    if (!created) return nullptr;
    // Shared by the resolver and the deleter of the Services, which shuts it down last.
    auto owned = std::make_shared<OwnedSession>();
    owned->session = std::move(created).value();
    auto services = std::make_shared<const Services>(providersClient(serverResolver(owned->session)),
                                                     baseUrl + '\x1f' + token);
    return {services.get(), [services, owned](const Services*) mutable {
                services.reset();
                owned.reset();
            }};
}

}  // namespace nodetool::app
