// Provider secrets: the local backend over an item store, and the server
// backend over a fake tRPC call. The OS keychain is not touched.
#include "nodetool/secrets/secrets.h"

#include <nlohmann/json.hpp>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <iostream>
#include <map>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <vector>

using namespace nodetool;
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

    // F16: malformed or type-mismatched JSON fields must never throw nlohmann::json::type_error.
    auto badStore = secrets::server([](std::string procedure, std::string, bool) {
        if (procedure == "settings.secrets.list")
            return ready<std::string>(std::string(R"({"secrets":[{"key":123,"is_configured":"yes"},{"key":"GOOD","is_configured":null}]})"));
        if (procedure == "settings.secrets.validate")
            return ready<std::string>(std::string(R"({"status":null,"message":42})"));
        return ready<std::string>(std::string("[]"));
    });
    auto badListed = badStore->list().wait();
    require(badListed && badListed.value().size() == 1 && badListed.value()[0].name == "GOOD" && !badListed.value()[0].configured,
            "malformed list fields skipped/defaulted without throwing");
    auto badChecked = badStore->check("GOOD").wait();
    require(badChecked && badChecked.value().status == SecretCheck::Status::Unverifiable && badChecked.value().message.empty(),
            "malformed validate fields defaulted without throwing");
    auto arrayStore = secrets::server([](std::string, std::string, bool) {
        return ready<std::string>(std::string("[]"));
    });
    auto arrayList = arrayStore->list().wait();
    require(!arrayList && arrayList.error().code == Errc::Corrupt, "non-object list reply returns Corrupt");
    auto arrayCheck = arrayStore->check("GOOD").wait();
    require(!arrayCheck && arrayCheck.error().code == Errc::Corrupt, "non-object check reply returns Corrupt");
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

// N-23: Destroying LocalSecrets while SecretItems::read blocks past the
// destructor shutdown deadline must not cause UAF when read() unblocks and
// invokes the checker.
void checkOutlivesDestroy() {
    class BlockingItems final : public SecretItems {
    public:
        std::optional<std::string> read(std::string_view) override {
            std::unique_lock lock(m_mutex);
            m_entered = true;
            m_cv.notify_all();
            m_cv.wait(lock, [&] { return m_release; });
            return std::string("sk-delayed-secret");
        }
        bool write(std::string_view, std::string_view) override { return true; }
        bool remove(std::string_view) override { return true; }

        void waitEntered() {
            std::unique_lock lock(m_mutex);
            m_cv.wait(lock, [&] { return m_entered; });
        }
        void releaseRead() {
            {
                std::lock_guard lock(m_mutex);
                m_release = true;
            }
            m_cv.notify_all();
        }

    private:
        std::mutex m_mutex;
        std::condition_variable m_cv;
        bool m_entered = false;
        bool m_release = false;
    };

    auto items = std::make_shared<BlockingItems>();
    auto checkerCalls = std::make_shared<std::atomic<int>>(0);
    auto seenValue = std::make_shared<std::string>();
    auto seenMutex = std::make_shared<std::mutex>();

    auto store = secrets::local(
        items, {"OPENAI_API_KEY"},
        [checkerCalls, seenValue, seenMutex](std::string, std::string value) {
            {
                std::lock_guard lock(*seenMutex);
                *seenValue = value;
            }
            checkerCalls->fetch_add(1);
            return ready<SecretCheck>(SecretCheck{SecretCheck::Status::Valid, "ok"});
        });

    auto op = store->check("OPENAI_API_KEY");
    items->waitEntered();

    // LocalSecrets destructor waits up to 2 s then returns while read() is still blocked.
    store.reset();

    // Unblock read() after LocalSecrets has been freed.
    items->releaseRead();

    auto res = std::move(op).wait();
    require(res.has_value() && res.value().status == SecretCheck::Status::Valid,
            "check after LocalSecrets destruction did not complete validly");
    require(checkerCalls->load() == 1, "checker was not called exactly once");
    {
        std::lock_guard lock(*seenMutex);
        require(*seenValue == "sk-delayed-secret", "checker received wrong value");
    }
    // Give lane worker a brief moment to settle after completing op.
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
}

// FA-5: Exceptions thrown by SecretItems must complete with Errc::Internal
// instead of calling std::terminate.
void itemsException() {
    class ThrowingItems final : public SecretItems {
    public:
        std::optional<std::string> read(std::string_view) override {
            throw std::runtime_error("keychain read exploded");
        }
        bool write(std::string_view, std::string_view) override {
            throw std::runtime_error("keychain write exploded");
        }
        bool remove(std::string_view) override {
            throw std::runtime_error("keychain remove exploded");
        }
    };

    auto store = secrets::local(
        std::make_shared<ThrowingItems>(), {"OPENAI_API_KEY"},
        [](std::string, std::string) {
            return ready<SecretCheck>(SecretCheck{SecretCheck::Status::Valid, "ok"});
        });

    auto listed = store->list().wait();
    require(!listed && listed.error().code == Errc::Internal, "list exception must return Errc::Internal");

    auto setRes = store->set("OPENAI_API_KEY", "sk-test").wait();
    require(!setRes && setRes.error().code == Errc::Internal, "set exception must return Errc::Internal");

    auto remRes = store->remove("OPENAI_API_KEY").wait();
    require(!remRes && remRes.error().code == Errc::Internal, "remove exception must return Errc::Internal");

    auto chkRes = store->check("OPENAI_API_KEY").wait();
    require(!chkRes && chkRes.error().code == Errc::Internal, "check exception must return Errc::Internal");
}
} // namespace

int main(int argc, char** argv) {
    try {
        const std::string which = argc > 1 ? argv[1] : "";
        if (which == "local") local();
        else if (which == "check") check();
        else if (which == "server") server();
        else if (which == "concurrent") concurrent();
        else if (which == "check_outlives_destroy") checkOutlivesDestroy();
        else if (which == "items_exception") itemsException();
        else { std::cerr << "unknown case " << which << "\n"; return 2; }
        std::cout << "ok " << which << "\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "FAIL: " << e.what() << "\n";
        return 1;
    } catch (...) {
        std::cerr << "FAIL: unknown exception\n";
        return 1;
    }
}
