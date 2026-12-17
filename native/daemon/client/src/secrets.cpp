#include "facade_util.h"

#include <nodetool/secrets/secret_source.h>

#include <algorithm>
#include <future>

namespace nodetool::daemon {
namespace {

using Json = nlohmann::json;

// Thread-safe: holds only the shared Client. read() blocks until the IO
// thread delivers the response, so it is legal on every thread but that one (7.4).
class DaemonSecretSource final : public SecretSource {
public:
    explicit DaemonSecretSource(std::shared_ptr<Client> client) : m_client(std::move(client)) {}
    std::optional<std::string> read(std::string_view name) override {
        // The IO thread delivers the response, so a wait there never returns:
        // the read fails at once, as Op::wait does with WrongThread on a UI thread.
        if (m_client->onIoThread()) return std::nullopt;
        // The providers read a key on their lane thread, where Op::wait is
        // refused. The IO thread completes the call, so this thread waits for
        // it here: one request on the local socket, as the keychain read of
        // the local backend blocks its caller. Shared with the completion,
        // which can run after an abandoned wait.
        auto answer = std::make_shared<std::promise<std::optional<std::string>>>();
        auto value = answer->get_future();
        (void)m_client->call("secrets.get", {{"name", std::string(name)}}).forward([answer](Result<Reply> reply) {
            std::optional<std::string> out;
            if (reply) {
                const auto found = reply.value().result.find("value");
                if (found != reply.value().result.end() && found->is_string()) out = found->get<std::string>();
            }
            answer->set_value(std::move(out));
        });
        // A call that ends with no completion drops the promise.
        try {
            return value.get();
        } catch (const std::future_error&) {
            return std::nullopt;
        }
    }
private:
    const std::shared_ptr<Client> m_client;
};

// Thread-safe and stateless beyond its immutable members (11.2).
class DaemonSecrets final : public Secrets {
public:
    DaemonSecrets(std::shared_ptr<Client> client, std::vector<std::string> names, SecretChecker checker)
        : m_client(std::move(client)), m_names(std::move(names)), m_checker(std::move(checker)),
          m_source(std::make_shared<DaemonSecretSource>(m_client)) {}

    Op<std::vector<SecretInfo>> list() override {
        return detail::mapReply<std::vector<SecretInfo>>(m_client->call("secrets.list"),
            [names = m_names](const Reply& reply) -> Result<std::vector<SecretInfo>> {
                std::vector<SecretInfo> out;
                for (const auto& name : names) out.push_back({name, false});
                const auto stored = reply.result.find("secrets");
                if (stored == reply.result.end() || !stored->is_array()) return Error{Errc::Corrupt, "the secrets reply has no list", {}};
                for (const auto& item : *stored) {
                    const std::string name = item.value("name", std::string());
                    if (name.empty()) continue;
                    const bool configured = item.value("configured", true);
                    auto known = std::find_if(out.begin(), out.end(), [&name](const SecretInfo& info) { return info.name == name; });
                    if (known != out.end()) known->configured = configured;
                    else out.push_back({name, configured});
                }
                return out;
            });
    }

    Op<void> set(std::string name, std::string value) override {
        // Values travel in the header and are never logged (7.4).
        return detail::mapReply<void>(m_client->call("secrets.set", {{"name", std::move(name)}, {"value", std::move(value)}}),
                                      [](const Reply&) { return Result<void>(); });
    }

    Op<void> remove(std::string name) override {
        return detail::mapReply<void>(m_client->call("secrets.remove", {{"name", std::move(name)}}),
                                      [](const Reply&) { return Result<void>(); });
    }

    Op<SecretCheck> check(std::string name) override {
        if (!m_checker) return detail::failedOp<SecretCheck>(Error{Errc::Unsupported, "no secret checker is configured", {}});
        // The vendor check is a provider call, so it stays in the app (G3).
        Completion<SecretCheck> out;
        auto op = out.operation();
        documents::detail::link(m_client->call("secrets.get", {{"name", name}}), out,
            [checker = m_checker, name](Result<Reply> reply, const Completion<SecretCheck>& done) {
                if (!reply) { done.complete(reply.error()); return; }
                const auto value = reply.value().result.find("value");
                if (value == reply.value().result.end() || !value->is_string()) {
                    done.complete(Error{Errc::NotFound, "no value is stored for " + name, name});
                    return;
                }
                documents::detail::link(checker(name, value->get<std::string>()), done,
                    [](Result<SecretCheck> checked, const Completion<SecretCheck>& last) { last.complete(std::move(checked)); });
            });
        return op;
    }

    std::shared_ptr<SecretSource> source() override { return m_source; }

private:
    const std::shared_ptr<Client> m_client;
    const std::vector<std::string> m_names;
    const SecretChecker m_checker;
    // Shared with provider code that reads keys after this backend is gone.
    const std::shared_ptr<DaemonSecretSource> m_source;
};

} // namespace

std::shared_ptr<Secrets> openSecrets(std::shared_ptr<Client> client, std::vector<std::string> knownSecretNames,
                                     SecretChecker checker) {
    if (!client) return nullptr;
    return std::make_shared<DaemonSecrets>(std::move(client), std::move(knownSecretNames), std::move(checker));
}

} // namespace nodetool::daemon
