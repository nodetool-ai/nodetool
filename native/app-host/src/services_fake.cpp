#include <nodetool/app_host/services_fake.h>

namespace nodetool::app::fake {
namespace {

template <class T>
Op<T> answer(Result<T> value) {
    Completion<T> out;
    auto op = out.operation();
    out.complete(std::move(value));
    return op;
}

std::string procedureOf(const ModelQuery& query) { return std::string(modelListProcedure(query.kind)); }

}  // namespace

void FakeProviders::setReady(bool ready) {
    const std::scoped_lock lock(m_mutex);
    m_ready = ready;
}

void FakeProviders::setUnsupported(std::set<std::string> procedures) {
    const std::scoped_lock lock(m_mutex);
    m_unsupported = std::move(procedures);
}

void FakeProviders::setProviders(std::vector<ProviderInfo> providers) {
    const std::scoped_lock lock(m_mutex);
    m_providers = std::move(providers);
}

void FakeProviders::setProviderCatalog(std::vector<ProviderSetup> catalog) {
    const std::scoped_lock lock(m_mutex);
    m_catalog = std::move(catalog);
}

void FakeProviders::setProviderCredits(std::vector<ProviderCredit> credits) {
    const std::scoped_lock lock(m_mutex);
    m_credits = std::move(credits);
}

void FakeProviders::setRankedKeys(std::vector<std::string> keys) {
    const std::scoped_lock lock(m_mutex);
    m_rankedKeys = std::move(keys);
}

void FakeProviders::setModels(ModelKind kind, const std::string& provider, std::vector<ModelInfo> models) {
    const std::scoped_lock lock(m_mutex);
    m_models[{kind, provider}] = std::move(models);
}

void FakeProviders::setCallResult(const std::string& procedure, std::string json) {
    const std::scoped_lock lock(m_mutex);
    m_callResults[procedure] = std::move(json);
}

void FakeProviders::failNext(const std::string& procedure, Error error) {
    const std::scoped_lock lock(m_mutex);
    m_failures[procedure] = std::move(error);
}

std::vector<std::string> FakeProviders::calls() const {
    const std::scoped_lock lock(m_mutex);
    return m_calls;
}

bool FakeProviders::supports(std::string_view procedure) const {
    const std::scoped_lock lock(m_mutex);
    return !m_unsupported.contains(std::string(procedure));
}

bool FakeProviders::ready() const {
    const std::scoped_lock lock(m_mutex);
    return m_ready;
}

std::optional<Error> FakeProviders::take(const std::string& procedure) {
    const std::scoped_lock lock(m_mutex);
    m_calls.push_back(procedure);
    // The fake answers, so it now counts as running.
    m_ready = true;
    if (m_unsupported.contains(procedure)) {
        return Error{Errc::Unsupported, "This needs a NodeTool server.", procedure};
    }
    const auto found = m_failures.find(procedure);
    if (found == m_failures.end()) return std::nullopt;
    Error error = std::move(found->second);
    m_failures.erase(found);
    return error;
}

Op<std::vector<ProviderInfo>> FakeProviders::listProviders() {
    if (auto error = take("models.providers")) return answer<std::vector<ProviderInfo>>(std::move(*error));
    const std::scoped_lock lock(m_mutex);
    return answer<std::vector<ProviderInfo>>(m_providers);
}

Op<std::vector<ProviderSetup>> FakeProviders::providerCatalog() {
    if (auto error = take("settings.providerCatalog")) return answer<std::vector<ProviderSetup>>(std::move(*error));
    const std::scoped_lock lock(m_mutex);
    return answer<std::vector<ProviderSetup>>(m_catalog);
}

Op<std::vector<ProviderCredit>> FakeProviders::providerCredits() {
    if (auto error = take("settings.providerCredits")) return answer<std::vector<ProviderCredit>>(std::move(*error));
    const std::scoped_lock lock(m_mutex);
    return answer<std::vector<ProviderCredit>>(m_credits);
}

Op<std::vector<std::string>> FakeProviders::rankedModelKeys() {
    if (auto error = take("models.rankedKeys")) return answer<std::vector<std::string>>(std::move(*error));
    const std::scoped_lock lock(m_mutex);
    return answer<std::vector<std::string>>(m_rankedKeys);
}

Op<std::vector<ModelInfo>> FakeProviders::listModels(ModelQuery query) {
    if (auto error = take(procedureOf(query))) return answer<std::vector<ModelInfo>>(std::move(*error));
    const std::scoped_lock lock(m_mutex);
    const auto found = m_models.find({query.kind, query.provider});
    return answer<std::vector<ModelInfo>>(found == m_models.end() ? std::vector<ModelInfo>{} : found->second);
}

Op<std::string> FakeProviders::call(std::string procedure, std::string /*inputJson*/, bool /*mutation*/) {
    if (auto error = take(procedure)) return answer<std::string>(std::move(*error));
    const std::scoped_lock lock(m_mutex);
    const auto found = m_callResults.find(procedure);
    if (found == m_callResults.end()) {
        return answer<std::string>(Error{Errc::NotFound, "The fake has no answer for " + procedure + ".", procedure});
    }
    return answer<std::string>(found->second);
}

void FakeProviders::setMcp(std::function<Result<McpAnswer>(const McpRequest&)> answer) {
    const std::scoped_lock lock(m_mutex);
    m_mcp = std::move(answer);
}

Op<McpAnswer> FakeProviders::mcp(McpRequest request) {
    if (auto error = take("mcp")) return answer<McpAnswer>(std::move(*error));
    std::function<Result<McpAnswer>(const McpRequest&)> script;
    {
        const std::scoped_lock lock(m_mutex);
        script = m_mcp;
    }
    if (!script) return answer<McpAnswer>(Error{Errc::Offline, "The fake has no MCP endpoint.", "/mcp"});
    return answer<McpAnswer>(script(request));
}

std::shared_ptr<const Services> services(std::shared_ptr<FakeProviders> providers, std::string accountKey) {
    return std::make_shared<const Services>(std::move(providers), std::move(accountKey));
}

}  // namespace nodetool::app::fake
