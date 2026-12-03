// Host::secrets() (D28): the local backend over an item store, and the
// server backend over a fake tRPC call. The OS keychain is not touched.
#include "nodetool/host/secrets.h"

#include <nlohmann/json.hpp>

#include <atomic>
#include <cstring>
#include <iostream>
#include <map>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <vector>

using namespace nodetool::host;
namespace {
void require(bool ok, const char* message) { if (!ok) throw std::runtime_error(message); }

template<class T> Op<T> ready(Result<T> value) {
    Completion<T> c;
    auto op = c.operation();
    c.complete(std::move(value));
    return op;
}

void local() {
    auto items = secrets::memoryItems();
    auto store = secrets::local(items, {"OPENAI_API_KEY", "ANTHROPIC_API_KEY"});
    auto listed = store->list().wait();
    require(listed && listed.value().size() == 2, "list shows the known names");
    for (const auto& info : listed.value()) require(!info.configured, "nothing is configured yet");
    require(!store->set("OPENAI_API_KEY", "  ").wait(), "an empty value is refused");
    require(store->set("OPENAI_API_KEY", " sk-test-1 \n").wait().has_value(), "set");
    require(store->set("GROQ_API_KEY", "gsk-2").wait().has_value(), "set an unknown name");
    listed = store->list().wait();
    require(listed && listed.value().size() == 3, "list adds a stored name");
    for (const auto& info : listed.value())
        require(info.configured == (info.name != "ANTHROPIC_API_KEY"), "configured flags");
    auto source = store->source();
    require(source && source->read("OPENAI_API_KEY") == std::optional<std::string>("sk-test-1"), "the source reads the trimmed key");
    require(store->remove("OPENAI_API_KEY").wait().has_value(), "remove");
    require(!source->read("OPENAI_API_KEY"), "a removed key is gone");
    auto again = store->remove("OPENAI_API_KEY").wait();
    require(!again && again.error().code == Errc::NotFound, "remove of a missing key");
    auto unchecked = store->check("GROQ_API_KEY").wait();
    require(!unchecked && unchecked.error().code == Errc::Unsupported, "no checker: Unsupported");
    // The source outlives the backend.
    store.reset();
    require(source->read("GROQ_API_KEY") == std::optional<std::string>("gsk-2"), "source after the backend ended");
}

void check() {
    std::string seen;
    auto store = secrets::local(secrets::memoryItems(), {}, [&seen](std::string, std::string value) {
        seen = value;
        return ready<SecretCheck>(SecretCheck{value == "good" ? SecretCheck::Status::Valid : SecretCheck::Status::Invalid, "checked"});
    });
    auto missing = store->check("OPENAI_API_KEY").wait();
    require(missing && missing.value().status == SecretCheck::Status::Invalid && seen.empty(), "no key: Invalid without a vendor call");
    require(store->set("OPENAI_API_KEY", "good").wait().has_value(), "set");
    auto valid = store->check("OPENAI_API_KEY").wait();
    require(valid && valid.value().status == SecretCheck::Status::Valid && seen == "good", "the checker gets the stored value");
}

void server() {
    std::mutex mutex;
    std::vector<std::pair<std::string, std::string>> calls;
    auto store = secrets::server([&](std::string procedure, std::string input, bool) {
        std::lock_guard lock(mutex);
        calls.emplace_back(procedure, input);
        if (procedure == "settings.secrets.list")
            return ready<std::string>(std::string(R"({"secrets":[{"key":"OPENAI_API_KEY","is_configured":true},{"key":"GROQ_API_KEY","is_configured":false}],"next_key":null})"));
        if (procedure == "settings.secrets.validate")
            return ready<std::string>(std::string(R"({"status":"invalid","valid":false,"message":"rejected"})"));
        if (procedure == "settings.secrets.delete")
            return ready<std::string>(Error{Errc::NotFound, "Secret not found", {}});
        return ready<std::string>(std::string(R"({"key":"OPENAI_API_KEY","is_configured":true})"));
    });
    auto listed = store->list().wait();
    require(listed && listed.value().size() == 2 && listed.value()[0].configured && !listed.value()[1].configured, "server list");
    require(store->set("OPENAI_API_KEY", " sk-3 ").wait().has_value(), "server set");
    require(calls.back().first == "settings.secrets.upsert" &&
            nlohmann::json::parse(calls.back().second)["value"] == "sk-3", "upsert sends the trimmed value");
    auto removed = store->remove("X").wait();
    require(!removed && removed.error().code == Errc::NotFound, "server delete error passes through");
    auto checked = store->check("OPENAI_API_KEY").wait();
    require(checked && checked.value().status == SecretCheck::Status::Invalid && checked.value().message == "rejected", "validate");
    require(store->source() == nullptr, "no key source on the server backend");
}

// Many threads set, list and read at once (TSan).
void concurrent() {
    auto store = secrets::local(secrets::memoryItems(), {"A"});
    auto source = store->source();
    std::vector<std::thread> threads;
    std::atomic<int> failures{0};
    for (int t = 0; t < 8; ++t) {
        threads.emplace_back([&, t] {
            for (int i = 0; i < 50; ++i) {
                const auto name = "K" + std::to_string(t);
                if (!store->set(name, "v" + std::to_string(i)).wait()) ++failures;
                if (!store->list().wait()) ++failures;
                if (!source->read(name)) ++failures;
            }
        });
    }
    for (auto& thread : threads) thread.join();
    require(failures == 0, "concurrent calls succeed");
    require(store->list().wait().value().size() == 9, "all names listed");
}
} // namespace

int main(int argc, char** argv) {
    const std::string which = argc > 1 ? argv[1] : "";
    try {
        if (which == "local") local();
        else if (which == "check") check();
        else if (which == "server") server();
        else if (which == "concurrent") concurrent();
        else { std::cerr << "unknown case " << which << "\n"; return 2; }
    } catch (const std::exception& e) {
        std::cerr << "FAIL " << which << ": " << e.what() << "\n";
        return 1;
    }
    std::cout << "ok " << which << "\n";
    return 0;
}
