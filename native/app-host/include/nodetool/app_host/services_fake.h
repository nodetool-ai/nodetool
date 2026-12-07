#pragma once

// A scripted Providers for app and panel tests: no network, no process.

#include <nodetool/app_host/services.h>

#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <set>
#include <string>
#include <utility>
#include <vector>

namespace nodetool::app::fake {

// Thread-safe: m_mutex guards the script and the call log. Each call
// completes at once, so its Op::then delivery comes from the receiver's
// event loop.
class FakeProviders final : public Providers {
public:
    void setReady(bool ready);
    // Procedures that supports() answers false for, such as "models.ollama".
    void setUnsupported(std::set<std::string> procedures);
    void setProviders(std::vector<ProviderInfo> providers);
    void setProviderCatalog(std::vector<ProviderSetup> catalog);
    void setProviderCredits(std::vector<ProviderCredit> credits);
    void setRankedKeys(std::vector<std::string> keys);
    // The list for `kind` and `provider`. `provider` is empty for the repository kinds.
    void setModels(ModelKind kind, const std::string& provider, std::vector<ModelInfo> models);
    // The answer of call(procedure): JSON text.
    void setCallResult(const std::string& procedure, std::string json);
    // The answer of each mcp() message, computed on the calling thread.
    // Unset: every message fails with Offline.
    void setMcp(std::function<Result<McpAnswer>(const McpRequest&)> answer);
    // The next call of `procedure` fails with `error`.
    void failNext(const std::string& procedure, Error error);
    // The procedures called so far, in order. Each mcp() message logs "mcp".
    std::vector<std::string> calls() const;

    bool supports(std::string_view procedure) const override;
    bool ready() const override;
    Op<std::vector<ProviderInfo>> listProviders() override;
    Op<std::vector<ProviderSetup>> providerCatalog() override;
    Op<std::vector<ProviderCredit>> providerCredits() override;
    Op<std::vector<std::string>> rankedModelKeys() override;
    Op<std::vector<ModelInfo>> listModels(ModelQuery query) override;
    Op<std::string> call(std::string procedure, std::string inputJson, bool mutation) override;
    Op<McpAnswer> mcp(McpRequest request) override;

private:
    // The scripted failure of `procedure`, if any, after the call is logged.
    std::optional<Error> take(const std::string& procedure);

    mutable std::mutex m_mutex;
    bool m_ready = true;                                              // guarded by m_mutex
    std::set<std::string> m_unsupported;                              // guarded by m_mutex
    std::vector<ProviderInfo> m_providers;                            // guarded by m_mutex
    std::vector<ProviderSetup> m_catalog;                             // guarded by m_mutex
    std::vector<ProviderCredit> m_credits;                            // guarded by m_mutex
    std::vector<std::string> m_rankedKeys;                            // guarded by m_mutex
    std::map<std::pair<ModelKind, std::string>, std::vector<ModelInfo>> m_models;  // guarded by m_mutex
    std::map<std::string, std::string> m_callResults;                 // guarded by m_mutex
    std::map<std::string, Error> m_failures;                          // guarded by m_mutex
    std::function<Result<McpAnswer>(const McpRequest&)> m_mcp;        // guarded by m_mutex
    std::vector<std::string> m_calls;                                 // guarded by m_mutex
};

// Services whose providers() is `providers`.
std::shared_ptr<const Services> services(std::shared_ptr<FakeProviders> providers,
                                         std::string accountKey = "fake");

}  // namespace nodetool::app::fake
