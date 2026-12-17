// tst_daemon_secrets (daemon.md section 12, row S3): secrets.v1 on the
// `nodetool_secrets` table, the value formats against packages/security-core,
// and the master key rules of D9 and Q7. No case reads the keychain: the
// daemon gets SECRETS_MASTER_KEY or the file store of the fault hooks.
#include "daemon_test.h"

#include <nodetool/secrets/crypto.h>
#include <nodetool/secrets/master_key.h>
#include <nodetool/secrets/secrets.h>

#include <atomic>
#include <algorithm>
#include <future>
#include <map>

using namespace dt;

namespace {

constexpr const char* kKeyStoreEnv = "NODETOOL_DAEMON_TEST_KEY_STORE";
constexpr const char* kKeyStoreModeEnv = "NODETOOL_DAEMON_TEST_KEY_STORE_MODE";
constexpr const char* kMasterKeyEnv = "SECRETS_MASTER_KEY";

// Sets environment variables for one case. A daemon that the case starts
// inherits them. Test thread only.
class Env {
public:
    Env(std::initializer_list<std::pair<const char*, std::string>> values) {
        for (const auto& [name, value] : values) {
            const char* old = std::getenv(name);  // NOLINT(concurrency-mt-unsafe): the suite has one thread here
            m_saved.emplace_back(name, old != nullptr ? std::optional<std::string>(old) : std::nullopt);
            setEnv(name, value);
        }
    }
    ~Env() {
        for (const auto& [name, value] : m_saved) {
            // A destructor does not throw: a variable that stays is the next case's failure.
            try {
                if (value) setEnv(name.c_str(), *value);
                else unsetEnv(name.c_str());
            } catch (const std::exception&) {  // NOLINT(bugprone-empty-catch): see above
            }
        }
    }
    Env(const Env&) = delete;
    Env& operator=(const Env&) = delete;

private:
    std::vector<std::pair<std::string, std::optional<std::string>>> m_saved;
};

// The stdout of the parity script, which runs the real Node packages.
std::string node(const std::vector<std::string>& args) {
    const fs::path out = fs::temp_directory_path() / ("nt-daemon-secrets-node-" + std::to_string(transport::selfPid()) + ".out");
    std::vector<std::string> argv = {NODETOOL_DAEMON_NODE, NODETOOL_DAEMON_SECRETS_SCRIPT};
    argv.insert(argv.end(), args.begin(), args.end());
    const int rc = runProcess(argv, out);
    const std::string text = readFile(out);
    std::error_code ec;
    fs::remove(out, ec);
    require(rc == 0, "the parity script failed with " + std::to_string(rc) + " in mode " + args.at(0));
    return text;
}

// The responses of `ids`, in any order of arrival.
std::map<std::uint64_t, wire::Response> responses(Raw& raw, const std::vector<std::uint64_t>& ids) {
    std::map<std::uint64_t, wire::Response> out;
    while (out.size() < ids.size()) {
        const wire::Frame frame = need(raw.read(milliseconds(30000)), "a response did not arrive");
        if (frame.type != wire::FrameType::Response) continue;
        auto reply = okValue(wire::parseResponse(frame.header), "response");
        if (std::find(ids.begin(), ids.end(), reply.id) != ids.end()) out.emplace(reply.id, std::move(reply));
    }
    return out;
}

std::string logOf(const Fixture& f) { return readFile(f.dir / "logs" / "daemon.log"); }

std::shared_ptr<Secrets> secretsOf(const std::shared_ptr<Client>& client, std::vector<std::string> names = {}) {
    auto secrets = openSecrets(client, std::move(names));
    require(secrets != nullptr, "openSecrets");
    return secrets;
}

// C++ reads both formats Node writes, and Node reads the format C++ writes.
void cryptoParity() {
    const std::string master = "dGhpcyBpcyBhIHRlc3QgbWFzdGVyIGtleSBvZiAzMiBieXRlcyE=";
    const std::vector<std::string> values = {"x", "sk-test-0123456789", "exactly16bytes!!", "ключ 🔑 schlüssel",
                                             std::string(5000, 'v') + "end"};
    for (const std::string user : {"1", "user-ü"}) {
        const auto key = need(secrets::deriveKey(master, user), "deriveKey");
        for (const auto& value : values) {
            const std::string fernet = node({"encrypt-fernet", master, user, value});
            require(secrets::decryptFernet(key, fernet) == value, "C++ decrypts Node's Fernet token");
            require(secrets::decryptStored(key, fernet) == value, "the read order reaches Fernet");
            const std::string gcm = node({"encrypt-gcm", master, user, value});
            require(secrets::decryptAesGcm(key, gcm) == value, "C++ decrypts Node's AES-256-GCM value");
            require(secrets::decryptStored(key, gcm) == value, "the read order reaches AES-256-GCM");
            const std::string mine = need(secrets::encryptFernet(key, value), "encryptFernet");
            require(node({"decrypt-fernet", master, user, mine}) == value, "Node decrypts the C++ Fernet token");
            require(mine.find('+') == std::string::npos && mine.find('/') == std::string::npos && mine.size() % 4 == 0,
                    "the token is URL-safe base64 with padding");
            // A changed byte, another user and another master key do not decrypt.
            std::string broken = gcm;
            broken[broken.size() / 2] = broken[broken.size() / 2] == 'A' ? 'B' : 'A';
            require(!secrets::decryptStored(key, broken).has_value(), "a changed AES-256-GCM value is refused");
            const auto other = need(secrets::deriveKey(master + "x", user), "deriveKey");
            require(!secrets::decryptStored(other, fernet).has_value() && !secrets::decryptStored(other, gcm).has_value(),
                    "another master key decrypts nothing");
        }
    }
    require(!secrets::decryptStored(need(secrets::deriveKey(master, "1"), "deriveKey"), "").has_value(), "an empty value is refused");
    const std::string generated = need(secrets::generateMasterKey(), "generateMasterKey");
    require(generated.size() == 44 && generated.back() == '=', "a master key is 32 bytes as base64");
}

// A store that counts its calls and fails as the case asks. Test thread only.
class FakeStore final : public secrets::MasterKeyStore {
public:
    secrets::MasterKeyRead read() override {
        ++reads;
        if (unavailable) return {secrets::MasterKeyRead::Status::Unavailable, {}, "locked"};
        if (!key) return {secrets::MasterKeyRead::Status::Absent, {}, {}};
        return {secrets::MasterKeyRead::Status::Found, *key, {}};
    }
    Result<void> write(std::string_view value) override {
        ++writes;
        if (refuse) return Error{Errc::Offline, "refused", std::string(secrets::kMasterKeyUnavailable)};
        key = std::string(value);
        return {};
    }
    std::optional<std::string> key;
    bool unavailable = false;
    bool refuse = false;
    int reads = 0;
    int writes = 0;
};

// The order of D9 and the rule of Q7: no answer creates no key.
void masterKeyRules() {
    FakeStore store;
    store.key = "stored-key";
    auto fromEnv = secrets::loadMasterKey({"env-key", &store, {}});
    require(fromEnv.has_value() && fromEnv.value() == "env-key" && store.reads == 0, "SECRETS_MASTER_KEY overrides the store, which is not read");
    auto fromStore = secrets::loadMasterKey({"", &store, {}});
    require(fromStore.has_value() && fromStore.value() == "stored-key" && store.writes == 0, "the stored key is used and not replaced");

    FakeStore locked;
    locked.unavailable = true;
    auto none = secrets::loadMasterKey({"", &locked, {}});
    require(!none && none.error().subject == secrets::kMasterKeyUnavailable && locked.writes == 0,
            "a store with no answer is unavailable, and no second key is created");

    FakeStore fresh;
    auto created = secrets::loadMasterKey({"", &fresh, {}});
    require(created.has_value() && created.value().size() == 44 && fresh.writes == 1 && fresh.key == created.value(),
            "first use creates a key, stores it and uses the stored value");
    auto again = secrets::loadMasterKey({"", &fresh, {}});
    require(again.has_value() && again.value() == created.value() && fresh.writes == 1, "the second load reads the same key");

    FakeStore refusing;
    refusing.refuse = true;
    auto refused = secrets::loadMasterKey({"", &refusing, {}});
    require(!refused && refused.error().subject == secrets::kMasterKeyUnavailable, "a store that refuses the key fails the load");
    auto noStore = secrets::loadMasterKey({"", nullptr, {}});
    require(!noStore && noStore.error().subject == secrets::kMasterKeyUnavailable, "no store is unavailable");

    auto memory = secrets::memoryMasterKeyStore();
    const fs::path lockFile = freshDir("secrets-lock") / "master-key.lock";
    auto locked1 = secrets::loadMasterKey({"", memory.get(), lockFile});
    auto locked2 = secrets::loadMasterKey({"", memory.get(), lockFile});
    require(locked1.has_value() && locked2.has_value() && locked1.value() == locked2.value(), "the lock file path works, and the key is stable");
    std::error_code ec;
    fs::remove_all(lockFile.parent_path(), ec);
}

// The contract of 7.4 through the public facade.
void contract() {
    const Fixture f = makeFixture("secrets-contract", 0);
    const Env env({{kKeyStoreEnv, (f.dir / "key-store").string()}, {"NODETOOL_DAEMON_TEST_HOST_KEYS", "HOST_ONLY_KEY"}});
    auto client = connect(f.database);
    require(client->supports("secrets.v1"), "the daemon serves secrets.v1");
    auto secrets = secretsOf(client, {"OPENAI_API_KEY", "ANTHROPIC_API_KEY"});

    auto fresh = okValue(secrets->list().wait(), "list on a fresh database");
    require(fresh.size() == 2 && fresh[0].name == "OPENAI_API_KEY" && !fresh[0].configured && !fresh[1].configured,
            "a fresh database lists every known name, not configured");
    auto absent = secrets->remove("OPENAI_API_KEY").wait();
    require(!absent && absent.error().code == Errc::NotFound, "remove of an absent name is not_found");

    const std::string value = "sk-contract-VALUE-7f3a9c";
    okValue(client->call("secrets.set", {{"name", "OPENAI_API_KEY"}, {"value", "  \t" + value + " \r\n"}}).wait(), "secrets.set");
    require(secrets->source()->read("OPENAI_API_KEY") == value, "set stores the trimmed value");
    require(sqlText(f.database, "SELECT encrypted_value FROM nodetool_secrets WHERE key = 'OPENAI_API_KEY'").find(value) == std::string::npos,
            "the row holds no plain value");
    auto empty = client->call("secrets.set", {{"name", "OPENAI_API_KEY"}, {"value", " \n\t "}}).wait();
    require(!empty && empty.error().code == Errc::Invalid, "a value that is empty after the trim is refused");
    auto noName = client->call("secrets.set", {{"name", ""}, {"value", "v"}}).wait();
    require(!noName && noName.error().code == Errc::Invalid, "an empty name is refused");
    auto host = client->call("secrets.set", {{"name", "HOST_ONLY_KEY"}, {"value", "v"}}).wait();
    require(!host && host.error().code == Errc::Unauthorized && host.error().subject.find("HOST_ONLY_KEY") != std::string::npos,
            "a host-configured key is unauthorized with {key}");
    require(secrets->source()->read("OPENAI_API_KEY") == value, "the refused writes changed nothing");

    okValue(secrets->set("CUSTOM_KEY", "custom-VALUE-51").wait(), "set of an unknown name");
    auto listed = okValue(secrets->list().wait(), "list");
    require(listed.size() == 3, "list shows the known names and the stored name");
    for (const auto& info : listed) require(info.configured == (info.name != "ANTHROPIC_API_KEY"), "configured follows the rows: " + info.name);

    // A value set by one client is read by another. Another user sees nothing.
    auto second = connect(f.database);
    require(secretsOf(second)->source()->read("CUSTOM_KEY") == std::string("custom-VALUE-51"), "a second client reads the value");
    auto other = connect(f.database, "2");
    require(!secretsOf(other)->source()->read("CUSTOM_KEY").has_value(), "another user has no value");
    require(okValue(secretsOf(other)->list().wait(), "list of user 2").empty(), "another user lists no name");

    // The second set keeps the row's id and created_at.
    const std::string id = sqlText(f.database, "SELECT id FROM nodetool_secrets WHERE key = 'CUSTOM_KEY'");
    okValue(secrets->set("CUSTOM_KEY", "custom-VALUE-52").wait(), "second set");
    require(sqlText(f.database, "SELECT id FROM nodetool_secrets WHERE key = 'CUSTOM_KEY'") == id && id.size() == 32, "an update keeps the row");
    require(sqlText(f.database, "SELECT count(*) FROM nodetool_secrets WHERE user_id = '1'") == "2", "two rows for user 1");

    // ifAbsent inserts atomically when absent and preserves existing values without overwriting.
    require(client->supports("secrets.if_absent.v1"), "daemon advertises secrets.if_absent.v1 capability");
    auto badIfAbsent = client->call("secrets.set", {{"name", "IF_ABSENT_KEY"}, {"value", "v"}, {"ifAbsent", "yes"}}).wait();
    require(!badIfAbsent && badIfAbsent.error().code == Errc::Invalid, "non-boolean ifAbsent is refused");
    const auto inserted = okValue(client->call("secrets.set", {{"name", "IF_ABSENT_KEY"}, {"value", "  first-secret  "}, {"ifAbsent", true}}).wait(),
                                  "secrets.set ifAbsent first");
    require(inserted.result.value("created", false), "ifAbsent inserts absent secret and reports created=true");
    require(secrets->source()->read("IF_ABSENT_KEY") == std::string("first-secret"), "ifAbsent stores trimmed value");
    const auto skipped = okValue(client->call("secrets.set", {{"name", "IF_ABSENT_KEY"}, {"value", "second-secret"}, {"ifAbsent", true}}).wait(),
                                 "secrets.set ifAbsent existing");
    require(skipped.result.contains("created") && !skipped.result.at("created").get<bool>(),
            "ifAbsent leaves existing secret untouched and reports created=false");
    require(secrets->source()->read("IF_ABSENT_KEY") == std::string("first-secret"), "ifAbsent did not overwrite existing secret");
    okValue(secrets->remove("IF_ABSENT_KEY").wait(), "remove IF_ABSENT_KEY");

    // A row that neither format decrypts is corrupt.
    sql(f.database, "INSERT INTO nodetool_secrets (id, user_id, key, encrypted_value, description, created_at, updated_at) "
                    "VALUES ('bad', '1', 'BROKEN', 'bm90IGEgc2VjcmV0IHZhbHVlIGF0IGFsbCwgbm8=', '', 'now', 'now')");
    auto corrupt = client->call("secrets.get", {{"name", "BROKEN"}}).wait();
    require(!corrupt && corrupt.error().code == Errc::Corrupt, "a row that does not decrypt is corrupt");

    okValue(secrets->remove("CUSTOM_KEY").wait(), "remove");
    require(!secrets->source()->read("CUSTOM_KEY").has_value(), "a removed secret has no value");
    auto gone = secrets->remove("CUSTOM_KEY").wait();
    require(!gone && gone.error().code == Errc::NotFound, "the second remove is not_found");

    // No value in the log.
    const std::string log = logOf(f);
    require(log.find("the master key is loaded") != std::string::npos, "the log was read and has the key load line");
    for (const std::string& secret : {value, std::string("custom-VALUE-51"), std::string("custom-VALUE-52"), readFile(f.dir / "key-store")}) {
        require(!secret.empty() && log.find(secret) == std::string::npos, "no value and no key appears in the log");
    }
    close(other);
    close(second);
    close(client);
    finish(f);
}

// First use creates and stores one key. A restart reads the same rows.
void firstUseAndRestart() {
    const Fixture f = makeFixture("secrets-first-use", 0);
    const fs::path keyFile = freshDir("secrets-first-use-key") / "key";
    const Env env({{kKeyStoreEnv, keyFile.string()}});
    {
        auto client = connect(f.database);
        require(okValue(secretsOf(client, {"A"})->list().wait(), "list").size() == 1 && !fs::exists(keyFile), "list needs no key and creates none");
        okValue(secretsOf(client)->set("A", "first-value").wait(), "the first set");
        close(client);
    }
    const std::string key = readFile(keyFile);
    require(key.size() == 44, "first use stored a key of 32 bytes as base64");
    stopDaemon(f.database);
    {
        auto client = connect(f.database);
        require(secretsOf(client)->source()->read("A") == std::string("first-value"), "a restart reads the same row");
        close(client);
    }
    require(readFile(keyFile) == key, "the restart kept the key");
    // The row is a Fernet token of the stored key, which Node reads.
    const std::string row = sqlText(f.database, "SELECT encrypted_value FROM nodetool_secrets WHERE key = 'A'");
    require(node({"decrypt-fernet", key, "1", row}) == "first-value", "Node decrypts the row with the stored key");
    finish(f);
    std::error_code ec;
    fs::remove_all(keyFile.parent_path(), ec);
}

// A store that refuses the key, and a store with no answer: no row, no key, `unavailable`.
void storeRefusesOrIsSilent() {
    for (const std::string mode : {"refuse-write", "none"}) {
        const Fixture f = makeFixture("secrets-" + mode, 0);
        const fs::path keyFile = f.dir / "key-store";
        const Env env({{kKeyStoreEnv, mode == "none" ? std::string("none") : keyFile.string()},
                       {kKeyStoreModeEnv, mode == "none" ? std::string() : mode}});
        auto keeper = connect(f.database);
        Raw raw = Raw::open(f.database);
        const auto set = raw.response(raw.request("secrets.set", {{"name", "A"}, {"value", "v"}}));
        require(refusedWith(set, wire::ErrorCode::Unavailable), mode + ": secrets.set answers unavailable");
        const auto get = raw.response(raw.request("secrets.get", {{"name", "A"}}));
        require(refusedWith(get, wire::ErrorCode::Unavailable), mode + ": secrets.get answers unavailable");
        require(raw.call("secrets.list").at("secrets").empty(), mode + ": secrets.list still answers");
        require(sqlText(f.database, "SELECT count(*) FROM nodetool_secrets") == "0", mode + ": no row was written");
        require(!fs::exists(keyFile), mode + ": no key was stored");
        auto client = connect(f.database);
        auto viaFacade = secretsOf(client)->set("A", "v").wait();
        require(!viaFacade && viaFacade.error().code == Errc::Offline && !viaFacade.error().retryable, mode + ": the facade reports Offline");
        require(!secretsOf(client)->source()->read("A").has_value(), mode + ": the source has no value");
        close(client);
        close(keeper);
        finish(f);
    }
}

// Two daemons on two folders at first use end with one key.
void twoDaemonsFirstUse() {
    const Fixture a = makeFixture("secrets-two-a", 0);
    const Fixture b = makeFixture("secrets-two-b", 0);
    const fs::path keyFile = freshDir("secrets-two-key") / "key";
    // The answer "no entry" takes 300 ms, so without the lock of D9 both daemons would create a key.
    const Env env({{kKeyStoreEnv, keyFile.string()}, {kKeyStoreModeEnv, "block-read:300"}});
    auto first = connect(a.database);
    auto second = connect(b.database);
    auto setA = first->call("secrets.set", {{"name", "K"}, {"value", "value-a"}});
    auto setB = second->call("secrets.set", {{"name", "K"}, {"value", "value-b"}});
    okValue(std::move(setA).wait(), "set on the first daemon");
    okValue(std::move(setB).wait(), "set on the second daemon");
    const std::string key = readFile(keyFile);
    require(key.size() == 44, "one key was stored");
    const auto derived = need(secrets::deriveKey(key, "1"), "deriveKey");
    require(secrets::decryptStored(derived, sqlText(a.database, "SELECT encrypted_value FROM nodetool_secrets")) == std::string("value-a"),
            "the first daemon wrote with the stored key");
    require(secrets::decryptStored(derived, sqlText(b.database, "SELECT encrypted_value FROM nodetool_secrets")) == std::string("value-b"),
            "the second daemon wrote with the stored key");
    close(first);
    close(second);
    finish(a);
    finish(b);
    std::error_code ec;
    fs::remove_all(keyFile.parent_path(), ec);
}

// With SECRETS_MASTER_KEY, rows cross between Node and the daemon.
void nodeRows() {
    const Fixture f = makeFixture("secrets-node-rows", 0);
    const Env env({{kMasterKeyEnv, "bm9kZS1yb3dzLW1hc3Rlci1rZXktZm9yLXRoZS10ZXN0cw=="}, {kKeyStoreEnv, "none"}});
    require(node({"upsert", f.database.string(), "1", "FROM_NODE", "node-wrote-this"}) == "ok", "Secret.upsert");
    {
        auto client = connect(f.database);
        auto secrets = secretsOf(client);
        require(secrets->source()->read("FROM_NODE") == std::string("node-wrote-this"), "the daemon reads the row Secret.upsert wrote");
        okValue(secrets->set("FROM_DAEMON", "daemon-wrote-this ü").wait(), "secrets.set");
        okValue(secrets->set("FROM_NODE", "daemon-changed-this").wait(), "secrets.set over Node's row");
        close(client);
    }
    stopDaemon(f.database);
    require(node({"read", f.database.string(), "1", "FROM_DAEMON"}) == "daemon-wrote-this ü", "Secret.getDecryptedValue reads the daemon's row");
    require(node({"read", f.database.string(), "1", "FROM_NODE"}) == "daemon-changed-this", "Secret.getDecryptedValue reads the changed row");
    finish(f);
}

// SecretSource::read on the client's IO thread returns at once with no value (7.4).
void sourceOnIoThread() {
    const Fixture f = makeFixture("secrets-io-thread", 0);
    const Env env({{kMasterKeyEnv, "io-thread-master-key"}, {kKeyStoreEnv, "none"}});
    auto client = connect(f.database);
    auto secrets = secretsOf(client);
    okValue(secrets->set("A", "io-value").wait(), "set");
    auto source = secrets->source();
    require(source->read("A") == std::string("io-value"), "a read on the test thread has the value");
    auto done = std::make_shared<std::promise<std::pair<bool, bool>>>();
    std::weak_ptr<Client> weak = client;
    (void)client->call("daemon.status").forward([weak, source, done](Result<Reply>) {
        auto self = weak.lock();
        const bool onIo = self && self->onIoThread();
        done->set_value({onIo, source->read("A").has_value()});
    });
    auto future = done->get_future();
    require(future.wait_for(std::chrono::seconds(10)) == std::future_status::ready, "the read on the IO thread returns");
    const auto [onIo, hasValue] = future.get();
    require(onIo && !hasValue, "the read on the IO thread is refused as WrongThread, with no value");
    close(client);
    finish(f);
}

// A drain while the key loader blocks: the waiting request is refused, and the daemon ends.
void drainWhileKeyLoads() {
    const Fixture f = makeFixture("secrets-drain-key", 0);
    const Env env({{kKeyStoreEnv, (f.dir / "key-store").string()}, {kKeyStoreModeEnv, "block-read:2500"}});
    auto keeper = connect(f.database);
    Raw raw = Raw::open(f.database);
    const auto get = raw.request("secrets.get", {{"name", "A"}});
    const auto set = raw.request("secrets.set", {{"name", "A"}, {"value", "v"}});
    const auto list = raw.request("secrets.list");
    require(raw.response(list).ok(), "secrets.list answers while the key loads");
    const auto started = Clock::now();
    (void)raw.request("daemon.stop");
    const auto refused = responses(raw, {get, set});
    require(refusedWith(refused.at(get), wire::ErrorCode::ShuttingDown), "the get that waits for the key is refused at the drain");
    require(refusedWith(refused.at(set), wire::ErrorCode::ShuttingDown), "the set that waits for the key is refused at the drain");
    close(keeper);
    require(waitFor([&] { return !lockHeld(f.dir); }, milliseconds(30000)), "the daemon ended after the loader returned");
    require(Clock::now() - started < std::chrono::seconds(9), "the drain did not wait for the exit deadline");
    require(sqlText(f.database, "SELECT count(*) FROM nodetool_secrets") == "0", "no row was written");
    finish(f);
}

// 4.7: a request that waits for the master key and is cancelled never runs.
void cancelWhileKeyLoads() {
    const Fixture f = makeFixture("secrets-cancel-key", 0);
    const Env env({{kKeyStoreEnv, (f.dir / "key-store").string()}, {kKeyStoreModeEnv, "block-read:1500"}});
    auto keeper = connect(f.database);
    Raw raw = Raw::open(f.database);
    const auto set = raw.request("secrets.set", {{"name", "CANCELLED"}, {"value", "v"}});
    raw.cancel(set);
    // This write waits for the same key load, and the scheduler runs it after the cancelled one would run.
    const auto later = raw.request("secrets.set", {{"name", "LATER"}, {"value", "v"}});
    const auto answers = responses(raw, {set, later});
    require(refusedWith(answers.at(set), wire::ErrorCode::Cancelled), "the set that waited for the key answers cancelled");
    require(answers.at(later).ok(), "the write after it runs when the key is loaded");
    require(sqlText(f.database, "SELECT group_concat(key) FROM nodetool_secrets") == "LATER", "the cancelled set wrote no row");
    close(keeper);
    finish(f);
}

// 4.7 and D9: requests that wait for the master key hold their ids, and
// daemon.status on the same connection answers at once. This is the probe of
// the provider sidecar while a keychain prompt waits. The key load can also
// wait for master-key.lock of another daemon of this user: the case holds either way.
void statusWhileKeyLoads() {
    const Fixture f = makeFixture("secrets-status-key", 0);
    const Env env({{kKeyStoreEnv, (f.dir / "key-store").string()}, {kKeyStoreModeEnv, "block-read:3000"}});
    auto keeper = connect(f.database);
    Raw raw = Raw::open(f.database);
    // Every id but one waits for the key.
    for (std::uint64_t i = 0; i + 1 < raw.welcome.limits.maxRequests; ++i) {
        (void)raw.request("secrets.get", {{"name", "KEY_" + std::to_string(i)}});
    }
    const auto started = Clock::now();
    std::vector<wire::Frame> before;
    const auto status = raw.response(raw.request("daemon.status"), &before, nullptr, milliseconds(1000));
    require(status.ok(), "daemon.status answers while the key loads");
    require(Clock::now() - started < milliseconds(1000), "daemon.status answers within 1 s");
    require(before.empty(), "no secrets.get answered before daemon.status: they wait for the key");
    // The waiting requests leave with the connection (6.4).
    raw.closeNow();
    close(keeper);
    finish(f);
}

// 6.4: the requests of a connection that closed while the key loaded never run.
void closeWhileKeyLoads() {
    const Fixture f = makeFixture("secrets-close-key", 0);
    const Env env({{kKeyStoreEnv, (f.dir / "key-store").string()}, {kKeyStoreModeEnv, "block-read:1500"}});
    auto keeper = connect(f.database);
    Raw gone = Raw::open(f.database);
    Raw stays = Raw::open(f.database);
    (void)gone.request("secrets.set", {{"name", "GONE"}, {"value", "v"}});
    require(waitFor([&] { return status(*keeper).at("connections").size() == 3; }), "three connections");
    // The daemon has read the request when it answers the next one on this connection.
    require(gone.response(gone.request("secrets.list")).ok(), "the daemon read the set");
    gone.closeNow();
    require(waitFor([&] { return status(*keeper).at("connections").size() == 2; }), "the daemon dropped the closed connection");
    const auto later = stays.response(stays.request("secrets.set", {{"name", "LATER"}, {"value", "v"}}));
    require(later.ok(), "the write of the other connection runs when the key is loaded");
    require(sqlText(f.database, "SELECT group_concat(key) FROM nodetool_secrets") == "LATER", "the set of the closed connection wrote no row");
    close(keeper);
    finish(f);
}

// A drain with a read in flight: its client gets the answer before goodbye (Q21).
void drainWithReadInFlight() {
    const Fixture f = makeFixture("secrets-drain-read", 0);
    const Env env({{kMasterKeyEnv, "drain-read-master-key"}, {kKeyStoreEnv, "none"}, {"NODETOOL_DAEMON_TEST_SECRET_READ_DELAY_MS", "600"}});
    auto keeper = connect(f.database);
    okValue(keeper->call("secrets.set", {{"name", "A"}, {"value", "in-flight"}}).wait(), "set");
    Raw reader = Raw::open(f.database);
    Raw stopper = Raw::open(f.database);
    const auto get = reader.request("secrets.get", {{"name", "A"}});
    const auto list = reader.request("secrets.list");
    const auto third = reader.request("secrets.list");
    std::this_thread::sleep_for(milliseconds(150));  // two reads run, one waits in the store's queue
    (void)stopper.request("daemon.stop");
    const auto answers = responses(reader, {get, list, third});
    require(answers.at(get).ok() && answers.at(get).result.at("value") == "in-flight", "the get in flight is answered");
    require(answers.at(list).ok(), "the list in flight is answered");
    require(answers.at(third).ok() || refusedWith(answers.at(third), wire::ErrorCode::ShuttingDown),
            "the read that waited is answered or refused, never lost");
    const wire::Frame last = need(reader.read(milliseconds(30000)), "the goodbye arrives");
    require(last.type == wire::FrameType::Goodbye, "goodbye follows the answers");
    close(keeper);
    finish(f);
}

} // namespace

int main(int argc, char** argv) try {
    // Each case sets NODETOOL_DAEMON_TEST_KEY_STORE or SECRETS_MASTER_KEY explicitly;
    // clear an inherited SECRETS_MASTER_KEY so test key-store cases exercise their FileKeyStore.
    unsetEnv(kMasterKeyEnv);
    return runTests(argc, argv, {{"crypto-parity", cryptoParity}, {"master-key-rules", masterKeyRules}, {"contract", contract},
                                 {"first-use-and-restart", firstUseAndRestart}, {"store-refuses-or-is-silent", storeRefusesOrIsSilent},
                                 {"two-daemons-first-use", twoDaemonsFirstUse}, {"node-rows", nodeRows},
                                 {"source-on-io-thread", sourceOnIoThread}, {"drain-while-key-loads", drainWhileKeyLoads},
                                 {"cancel-while-key-loads", cancelWhileKeyLoads}, {"close-while-key-loads", closeWhileKeyLoads},
                                 {"status-while-key-loads", statusWhileKeyLoads},
                                 {"drain-with-read-in-flight", drainWithReadInFlight}});
} catch (...) {
    return EXIT_FAILURE;
}
