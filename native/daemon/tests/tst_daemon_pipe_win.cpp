// tst_daemon_pipe_win (daemon.md section 12, row S2): the named pipe, both
// detached start paths, the two-stage connection close and the record rules
// of 6.1. Windows only.
#include "daemon_test.h"

#include "start.h"

#include <aclapi.h>
#include <algorithm>
#include <cctype>
#include <cwchar>

using namespace dt;
using transport::win::Win;

namespace {

std::wstring pipeNameOf(const fs::path& database) { return okValue(transport::endpointFor(database), "endpoint").socket.wstring(); }

Win openPipe(const std::wstring& name) {
    return Win(CreateFileW(name.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING,
                           SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, nullptr));
}

// The DACL of the daemon's pipe holds one entry, for the current user, who is also the owner.
void daclHoldsOneSid() {
    const Fixture f = makeFixture("pipe-dacl");
    auto client = connect(f.database);
    const Win pipe = openPipe(pipeNameOf(f.database));
    require(pipe.valid(), "the test opens the daemon's pipe");
    auto user = okValue(transport::win::UserSecurity::make(), "UserSecurity");
    PSID owner = nullptr;
    PACL dacl = nullptr;
    PSECURITY_DESCRIPTOR descriptor = nullptr;
    require(GetSecurityInfo(pipe.get(), SE_KERNEL_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, &owner, nullptr, &dacl,
                            nullptr, &descriptor) == ERROR_SUCCESS, "GetSecurityInfo");
    bool one = false;
    bool mine = false;
    if (dacl != nullptr && dacl->AceCount == 1) {
        one = true;
        void* ace = nullptr;
        if (GetAce(dacl, 0, &ace) != 0) {
            // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): the ACE layout
            const auto* allowed = reinterpret_cast<const ACCESS_ALLOWED_ACE*>(ace);
            mine = allowed->Header.AceType == ACCESS_ALLOWED_ACE_TYPE &&
                   // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast, cppcoreguidelines-pro-type-const-cast): the SID starts at SidStart
                   EqualSid(const_cast<PSID>(reinterpret_cast<const void*>(&allowed->SidStart)), user->sid()) != 0;
        }
    }
    const bool owned = owner != nullptr && EqualSid(owner, user->sid()) != 0;
    (void)LocalFree(descriptor);
    require(one, "the DACL holds one entry");
    require(mine, "the entry allows the current user's SID");
    require(owned, "the current user owns the pipe");
    close(client);
    finish(f);
}

// A second create of the name as a first instance fails while the daemon serves.
void secondFirstInstanceFails() {
    const Fixture f = makeFixture("pipe-first");
    auto client = connect(f.database);
    const std::wstring name = pipeNameOf(f.database);
    const Win squatter(CreateNamedPipeW(name.c_str(), PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_TYPE_BYTE, 1, 4096, 4096, 0,
                                        nullptr));
    const DWORD err = GetLastError();
    require(!squatter.valid() && err == ERROR_ACCESS_DENIED, "a second first instance is refused: " + std::to_string(err));
    close(client);
    finish(f);
}

// The name through the network redirector is a remote client, which the pipe rejects.
void remoteClientRejected() {
    const Fixture f = makeFixture("pipe-remote");
    auto client = connect(f.database);
    std::wstring name = pipeNameOf(f.database);
    const std::wstring local = LR"(\\.\pipe\)";
    require(name.rfind(local, 0) == 0, "the endpoint is a local pipe name");
    const std::wstring remote = LR"(\\127.0.0.1\pipe\)" + name.substr(local.size());
    const Win pipe = openPipe(remote);
    const DWORD err = GetLastError();
    require(!pipe.valid(), "an open through the redirector is rejected");
    std::cout << "remote open failed with " << err << std::endl;
    require(openPipe(name).valid(), "the local name still opens");
    close(client);
    finish(f);
}

// A pipe at the endpoint's name whose owner is another SID: the client closes
// its handle. An elevated administrator can name the Administrators group as
// the owner, which stands in for the second account of the plan.
void otherOwnerRefused() {
    const fs::path dir = freshDir("pipe-owner");
    const auto endpoint = okValue(transport::endpointFor(dir / "nodetool.sqlite3"), "endpoint");
    std::array<std::byte, SECURITY_MAX_SID_SIZE> admins{};
    DWORD size = static_cast<DWORD>(admins.size());
    require(CreateWellKnownSid(WinBuiltinAdministratorsSid, nullptr, admins.data(), &size) != 0, "the Administrators SID");
    SECURITY_DESCRIPTOR descriptor{};
    require(InitializeSecurityDescriptor(&descriptor, SECURITY_DESCRIPTOR_REVISION) != 0 &&
            SetSecurityDescriptorOwner(&descriptor, admins.data(), FALSE) != 0, "the descriptor");
    SECURITY_ATTRIBUTES attributes{sizeof(SECURITY_ATTRIBUTES), &descriptor, FALSE};
    const Win server(CreateNamedPipeW(endpoint.socket.c_str(), PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE,
                                      PIPE_TYPE_BYTE | PIPE_REJECT_REMOTE_CLIENTS, 4, 4096, 4096, 0, &attributes));
    if (!server.valid()) {
        const DWORD err = GetLastError();
        fs::remove_all(dir);
        // ERROR_INVALID_OWNER: this token cannot give the group as an owner.
        require(err == ERROR_INVALID_OWNER, "the pipe with another owner: " + std::to_string(err));
        require(std::getenv("CI") == nullptr, "CI runs this case as an elevated administrator");
        std::cout << "NOT RUN other-owner-refused: it needs an elevated administrator token" << std::endl;
        return;
    }
    auto connected = transport::connectEndpoint(endpoint);
    require(!connected && connected.error().code == Errc::Unauthorized && connected.error().subject == "pipe_owner",
            "the client refuses a pipe of another owner: " + (connected ? std::string("connected") : describe(connected.error())));
    fs::remove_all(dir);
}

// Every instance is taken: the client waits for a free one and connects.
void pipeBusyWaits() {
    const fs::path dir = freshDir("pipe-busy");
    const auto endpoint = okValue(transport::endpointFor(dir / "nodetool.sqlite3"), "endpoint");
    auto user = okValue(transport::win::UserSecurity::make(), "UserSecurity");
    const Win server(CreateNamedPipeW(endpoint.socket.c_str(), PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
                                      PIPE_TYPE_BYTE | PIPE_REJECT_REMOTE_CLIENTS, 1, 4096, 4096, 0, user->attributes()));
    require(server.valid(), "the one-instance pipe");
    Win first = openPipe(endpoint.socket.wstring());
    require(first.valid(), "the first client takes the one instance");
    const Win second = openPipe(endpoint.socket.wstring());
    require(!second.valid() && GetLastError() == ERROR_PIPE_BUSY, "a second open reports ERROR_PIPE_BUSY");
    // The test thread owns `server` and `first`. The helper only reads the
    // handle values, and it is joined before either closes.
    const HANDLE serverHandle = server.get();
    std::thread release([serverHandle, firstHandle = first.release()] {
        std::this_thread::sleep_for(milliseconds(400));
        (void)CloseHandle(firstHandle);
        (void)DisconnectNamedPipe(serverHandle);
        (void)ConnectNamedPipe(serverHandle, nullptr);
    });
    const auto started = Clock::now();
    auto connected = transport::connectEndpoint(endpoint);
    const auto waited = Clock::now() - started;
    release.join();
    require(connected.has_value(), "the client connects after the wait: " + (connected ? std::string() : describe(connected.error())));
    require(waited >= milliseconds(300) && waited < milliseconds(2500), "the client waited for the free instance");
    connected.value().reset();
    fs::remove_all(dir);
}

// A reader that holds the old record open does not block its replacement.
void recordReplacedUnderReader() {
    const fs::path dir = freshDir("pipe-record");
    wire::DaemonRecord record{1, 4188, 1796464800000, hex32(), "pipe", {1, 1}, "0.1.0", wire::pathUtf8(dir),
                              wire::pathUtf8(dir / "nodetool.sqlite3")};
    require(server::writeDaemonRecord(dir, record).has_value(), "the first record");
    // The reader's open of 6.1: all three share modes.
    const Win reader(CreateFileW(wire::daemonRecordPath(dir).c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                                 nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
    require(reader.valid(), "a reader holds the old record");
    const std::string old = record.instanceId;
    record.instanceId = hex32();
    auto replaced = server::writeDaemonRecord(dir, record);
    require(replaced.has_value(), "the replacement succeeds under the reader: " + (replaced ? std::string() : describe(replaced.error())));
    const auto fresh = okValue(server::readDaemonRecord(dir), "readDaemonRecord");
    require(fresh.instanceId == record.instanceId, "the name holds the new record");
    std::array<char, 4096> buffer{};
    DWORD count = 0;
    require(ReadFile(reader.get(), buffer.data(), static_cast<DWORD>(buffer.size()), &count, nullptr) != 0, "the reader still reads");
    require(std::string(buffer.data(), count).find(old) != std::string::npos, "the reader holds the old record");
    // A reparse point at the record's name is refused.
    std::error_code ec;
    fs::remove(wire::daemonRecordPath(dir), ec);
    fs::create_symlink(dir / "elsewhere.json", wire::daemonRecordPath(dir), ec);
    if (!ec) {
        auto refused = server::writeDaemonRecord(dir, record);
        require(!refused && refused.error().subject == "record_reparse", "a reparse point is refused");
    } else {
        std::cout << "NOT RUN record reparse point: this account cannot create a symlink" << std::endl;
    }
    fs::remove_all(dir, ec);
}

// The launcher process of jobSurvives: it starts the daemon, reports and waits to be killed.
int launcherMain(const std::string& database) {
    auto client = Client::connect(options(wire::pathFromUtf8(database)));
    if (!client) {
        std::cout << "launch failed: " << describe(client.error()) << std::endl;
        return 1;
    }
    std::cout << "launched " << client.value()->stats().launches << std::endl;
    Sleep(INFINITE);
    return 0;
}

// The launcher runs in a kill-on-close job that forbids breakaway, so the
// first start path fails and the daemon starts through Win32_Process.Create.
// The job then ends the launcher while a second client is attached, and the
// daemon stays.
void jobSurvives() {
    const Fixture f = makeFixture("pipe-job", 0);
    Win job(CreateJobObjectW(nullptr, nullptr));
    require(job.valid(), "CreateJobObject");
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    require(SetInformationJobObject(job.get(), JobObjectExtendedLimitInformation, &limits, sizeof(limits)) != 0, "the job limits");

    const fs::path out = f.dir / "launcher.out";
    SECURITY_ATTRIBUTES inherit{sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE};
    const Win outFile(CreateFileW(out.c_str(), GENERIC_WRITE, FILE_SHARE_READ, &inherit, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr));
    require(outFile.valid(), "the launcher's output file");
    STARTUPINFOW startup{};
    startup.cb = sizeof(startup);
    startup.dwFlags = STARTF_USESTDHANDLES;
    startup.hStdOutput = outFile.get();
    startup.hStdError = outFile.get();
    std::wstring commandLine = transport::win::quoteArgument(transport::selfExecutable().wstring()) + L" --launcher " +
                               transport::win::quoteArgument(f.database.wstring());
    PROCESS_INFORMATION started{};
    require(CreateProcessW(nullptr, commandLine.data(), nullptr, nullptr, TRUE, CREATE_SUSPENDED, nullptr, nullptr, &startup, &started) != 0,
            "the launcher starts");
    const Win launcher(started.hProcess);
    const Win thread(started.hThread);
    require(AssignProcessToJobObject(job.get(), launcher.get()) != 0, "the launcher joins the job");
    (void)ResumeThread(thread.get());

    require(waitFor([&] { return readFile(out).find('\n') != std::string::npos; }, milliseconds(60000)), "the launcher reported");
    require(readFile(out).rfind("launched 1", 0) == 0, "the launcher started the daemon: " + readFile(out));
    auto second = connect(f.database);
    require(second->stats().launches == 0, "the second client found the launcher's daemon");
    const std::string instance = second->welcome().daemon.instanceId;
    const long daemonPid = static_cast<long>(second->welcome().daemon.pid);

    BOOL inJob = TRUE;
    {
        const Win daemon(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, static_cast<DWORD>(daemonPid)));
        require(daemon.valid() && IsProcessInJob(daemon.get(), job.get(), &inJob) != 0, "IsProcessInJob");
    }
    require(inJob == FALSE, "the daemon is outside the launcher's job");

    job.reset();  // Kill on close: the launcher ends.
    require(WaitForSingleObject(launcher.get(), 20000) == WAIT_OBJECT_0, "the job ended the launcher");
    std::this_thread::sleep_for(milliseconds(500));
    require(status(*second).at("instanceId") == instance, "the daemon still answers the second client");
    close(second);
    finish(f);
}

// A client that leaves in the middle of a large frame, in each direction.
// The daemon frees the connection's buffers only when the cancelled
// operations have ended: under AddressSanitizer an early free ends the daemon.
void disconnectDuringTransfer() {
    const Fixture f = makeFixture("pipe-transfer");
    auto keeper = connect(f.database);
    const std::string instance = keeper->welcome().daemon.instanceId;
    const std::size_t big = 64U << 20U;
    for (int round = 0; round < 3; ++round) {
        // Inbound: the first part of a 64 MiB frame, then the close.
        Raw sender = Raw::open(f.database);
        wire::Frame frame{wire::FrameType::Request,
                          wire::toJson(wire::Request{1, "documents.save", Priority::Default,
                                                     saveParams(f.timeline(), f.updatedAt(), hex32())}), {}};
        frame.payload.resize(big - 4096);
        const auto encoded = wire::encodeFrame(frame, wire::FrameBounds::afterWelcome(sender.welcome.limits.maxPayloadBytes));
        require(encoded.has_value(), "the large frame encodes");
        const std::span<const std::byte> part(encoded.value().data(), encoded.value().size() / 3);
        require(transport::writeAll(sender.fd(), part).has_value(), "the first part of the frame");
        sender.closeNow();
    }
    // Outbound: a stored 16 MiB document asked for several times, and the reader leaves at once.
    const std::size_t stored = 16U << 20U;
    const Reply saved = okValue(save(*keeper, f.timeline(), f.updatedAt(), "big", {}, Priority::Default, stored), "big save");
    (void)saved;
    for (int round = 0; round < 3; ++round) {
        Raw reader = Raw::open(f.database);
        for (int i = 0; i < 4; ++i) (void)reader.request("documents.load", {{"kind", "timeline"}, {"id", f.timeline()}});
        std::this_thread::sleep_for(milliseconds(50 * (round + 1)));
        reader.closeNow();
    }
    require(waitFor([&] { return status(*keeper).at("connections").size() == 1; }), "the daemon dropped the connections that left");
    require(status(*keeper).at("instanceId") == instance, "the same daemon still serves");
    close(keeper);
    finish(f);
}

// Two spellings of one database name in a fresh folder reach one daemon.
void twoSpellings() {
    const fs::path dir = freshDir("pipe-spelling");
    auto upper = connect(dir / "NodeTool-\xC3\x84.sqlite3");
    auto lower = connect(dir / "nodetool-\xC3\xA4.sqlite3");
    require(upper->welcome().daemon.instanceId == lower->welcome().daemon.instanceId, "two spellings of one name reach one daemon");
    require(lower->stats().launches == 0, "the second spelling launched nothing");
    close(upper);
    close(lower);
    stopDaemon(dir / "NodeTool-\xC3\x84.sqlite3");
    fs::remove_all(dir);
}

// A file-bearing rows.write publishes the project file through the ported `folders`
// capability, which takes and releases the Windows folder lock.
void projectFileSave() {
    const Fixture f = makeFixture("pipe-folders");
    auto client = connect(f.database);
    const auto saveWithFile = [&](const std::string& base, const std::string& label) -> Reply {
        const auto staged = okValue(
            client->call("assets.stage", {{"projectId", f.users.at("1").at("projectId")},
                                          {"name", label + ".json"},
                                          {"contentType", "application/json"}}).wait(),
            "assets.stage").result;
        {
            std::ofstream out(staged.at("path").get<std::string>(), std::ios::binary | std::ios::trunc);
            out << Json{{"label", label}}.dump();
            require(out.good(), "write staged file");
        }
        const std::string mut = hex32();
        Json body = Json::parse(saveWriteBody(f.timeline(), base, label, mut));
        body["files"] = Json::array({{{"publish", timelineFile(f).string()}, {"staged", staged.at("handle")}}});
        return okValue(client->call("rows.write", {{"mutationId", mut}}, bytes(body.dump())).wait(), "rows.write with file");
    };
    const Reply first = saveWithFile(f.updatedAt(), "first");
    require(fs::exists(timelineFile(f)) && readFile(timelineFile(f)).find("first") != std::string::npos, "the project file holds the save");
    const Reply second = saveWithFile(updatedAtOf(first), "second");
    (void)second;
    require(readFile(timelineFile(f)).find("second") != std::string::npos, "the project file holds the second save");
    close(client);
    finish(f);
}

// Fake daemon binary entrypoint for Windows env probe: writes process environment
// to the JSON file path passed via `--env-out <path>` and replies `busy` on status pipe.
int envProbeDaemonMain(const std::vector<std::string>& args) {
    fs::path outPath;
    std::string token;
    for (std::size_t i = 0; i + 1 < args.size(); ++i) {
        if (args[i] == "--env-out") outPath = wire::pathFromUtf8(args[i + 1]);
        else if (args[i] == "--status") token = args[i + 1];
    }
    if (!outPath.empty()) {
        Json observed = Json::object();
        const LPWCH raw = GetEnvironmentStringsW();
        if (raw != nullptr) {
            for (const wchar_t* cur = raw; *cur != L'\0'; cur += std::wcslen(cur) + 1) {
                const std::wstring_view entry(cur);
                const std::size_t eq = entry.find(L'=');
                if (eq == std::wstring_view::npos || eq == 0) continue;
                std::string key = wire::pathUtf8(fs::path(std::wstring(entry.substr(0, eq))));
                std::transform(key.begin(), key.end(), key.begin(),
                               [](unsigned char c) { return static_cast<char>(std::toupper(c)); });
                observed[key] = wire::pathUtf8(fs::path(std::wstring(entry.substr(eq + 1))));
            }
            (void)FreeEnvironmentStringsW(raw);
        }
        std::ofstream out(outPath, std::ios::binary | std::ios::trunc);
        out << observed.dump();
    }
    if (!token.empty()) {
        const std::wstring pipeName = fs::path(R"(\\.\pipe\nodetool-daemon-status-)" + token).wstring();
        const Win pipe(CreateFileW(pipeName.c_str(), GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, 0, nullptr));
        if (pipe.valid()) {
            const std::string line = R"({"result":"busy","holder":"win-env-probe","pid":1})" "\n";
            DWORD written = 0;
            (void)WriteFile(pipe.get(), line.data(), static_cast<DWORD>(line.size()), &written, nullptr);
        }
    }
    return 0;
}

fs::path stageWindowsEnvProbeBinary(const fs::path& probeDir) {
    fs::create_directories(probeDir / "modules");
    const fs::path probeExe = probeDir / "nodetool-daemon.exe";
    fs::copy_file(transport::selfExecutable(), probeExe, fs::copy_options::overwrite_existing);
    {
        std::ofstream(probeDir / "modules" / "descriptors.json", std::ios::binary | std::ios::trunc) << "{}";
        std::ofstream(probeDir / "modules" / "migrate.bin", std::ios::binary | std::ios::trunc) << "";
        std::ofstream(probeDir / "nodetool-migrate.exe", std::ios::binary | std::ios::trunc) << "@exit /b 0\r\n";
    }
    return probeExe;
}

// Verifies unified production + dev-loader cold-start daemon environment filtering
// (D3 / F16 / OP-ARCH-14 / ASTRA-10 / ASTRA2-18) on BOTH Windows launch paths: direct
// CREATE_BREAKAWAY_FROM_JOB and WMI Win32_Process.Create fallback inside a
// kill-on-close Job Object.
void coldStartEnvFiltering() {
    const fs::path dir = freshDir("pipe-cold-env");
    const fs::path db = dir / "nodetool.sqlite3";
    const fs::path probeExe = stageWindowsEnvProbeBinary(dir / "probe-install");

    struct EnvGuard {
        std::vector<std::pair<std::string, std::optional<std::string>>> saved;
        ~EnvGuard() {
            for (auto it = saved.rbegin(); it != saved.rend(); ++it) {
                if (it->second.has_value()) setEnv(it->first.c_str(), *it->second);
                else unsetEnv(it->first.c_str());
            }
        }
        void record(const char* name) {
            const char* prev = std::getenv(name);  // NOLINT(concurrency-mt-unsafe): test thread
            saved.emplace_back(name, prev != nullptr ? std::optional<std::string>(prev) : std::nullopt);
        }
        void put(const char* name, const std::string& val) {
            record(name);
            setEnv(name, val);
        }
        void clear(const char* name) {
            record(name);
            unsetEnv(name);
        }
    };

    const auto runDirectProbe = [&](const std::string& label, bool allowDevEnv) -> Json {
        EnvGuard guard;
        if (allowDevEnv) guard.put("NODETOOL_DAEMON_ALLOW_DEV_ENV", "1");
        else guard.clear("NODETOOL_DAEMON_ALLOW_DEV_ENV");
        guard.put("SECRETS_MASTER_KEY", "win-preserved-master-key");
        guard.put("PROJECTS_DIR", "C:\\nodetool-test-projects");
        guard.put("NODETOOL_DISABLE_TRIGGERS", "1");
        guard.put("ELECTRON_RUN_AS_NODE", "1");
        guard.put("NODETOOL_GRAPH_RUNNER_PATH", "C:\\Opt\\NodeTool\\nodetool-graph-runner.exe");
        guard.put("NODETOOL_GUEST_BUNDLE", "\\\\server\\share\\guest.bin");
        guard.put("NODETOOL_SCHEDULER_PATH", ".\\relative-scheduler.exe");
        guard.put("NODETOOL_FFMPEG_PATH", " C:\\Opt\\NodeTool\\ffmpeg.exe");
        guard.put("NT_SIDECAR_SCRIPT", "C:\\Opt\\NodeTool\\sidecar.mjs ");
        guard.put("LD_LIBRARY_PATH", "C:\\dev\\libs");
        guard.put("ASAN_OPTIONS", "detect_leaks=0");
        guard.put("NODETOOL_DAEMON_TEST_CUSTOM", "win-dev-hook");
        guard.put("NODETOOL_SIDECAR_TOKEN", "win-stripped-sidecar-token");
        guard.put("NODETOOL_SIDECAR_URL", "http://127.0.0.1:41234");
        guard.put("NODETOOL_SIDECAR_EXTRA", "win-stripped-sidecar-extra");
        guard.put("OPENAI_API_KEY", "sk-win-stripped-openai");

        const fs::path envOut = dir / ("direct-" + label + "-env.json");
        ConnectOptions o = options(db);
        o.startOnDemand = true;
        o.daemonPath = probeExe;
        o.daemonArgs = {"--env-probe-daemon", "--env-out", wire::pathUtf8(envOut)};
        o.maxLaunches = 1;
        (void)Client::connect(o);
        return Json::parse(readFile(envOut));
    };

    // 1. Direct CREATE_BREAKAWAY_FROM_JOB path in default production mode
    {
        const Json observed = runDirectProbe("prod", false);
        require(observed.value("SECRETS_MASTER_KEY", std::string()) == "win-preserved-master-key",
                "Windows direct breakaway (prod) must preserve SECRETS_MASTER_KEY");
        require(observed.value("PROJECTS_DIR", std::string()) == "C:\\nodetool-test-projects",
                "Windows direct breakaway (prod) must preserve PROJECTS_DIR");
        require(observed.value("NODETOOL_DISABLE_TRIGGERS", std::string()) == "1",
                "Windows direct breakaway (prod) must preserve NODETOOL_DISABLE_TRIGGERS");
        require(observed.value("ELECTRON_RUN_AS_NODE", std::string()) == "1",
                "Windows direct breakaway (prod) must preserve ELECTRON_RUN_AS_NODE (OPUS-6)");
        require(observed.value("NODETOOL_GRAPH_RUNNER_PATH", std::string()) ==
                    "C:\\Opt\\NodeTool\\nodetool-graph-runner.exe",
                "Windows direct breakaway (prod) must preserve absolute NODETOOL_GRAPH_RUNNER_PATH");
        require(observed.value("NODETOOL_GUEST_BUNDLE", std::string()) == "\\\\server\\share\\guest.bin",
                "Windows direct breakaway (prod) must preserve UNC NODETOOL_GUEST_BUNDLE");
        require(!observed.contains("NODETOOL_SCHEDULER_PATH"),
                "Windows direct breakaway (prod) must drop relative NODETOOL_SCHEDULER_PATH");
        require(!observed.contains("NODETOOL_FFMPEG_PATH") && !observed.contains("NT_SIDECAR_SCRIPT"),
                "Windows direct breakaway (prod) must drop whitespace-padded runtime path overrides (ASTRA2-18)");
        require(!observed.contains("LD_LIBRARY_PATH") && !observed.contains("ASAN_OPTIONS") &&
                    !observed.contains("NODETOOL_DAEMON_TEST_CUSTOM"),
                "Windows direct breakaway (prod) must gate dev/loader/sanitizer/test vars");
        require(!observed.contains("NODETOOL_SIDECAR_TOKEN") && !observed.contains("NODETOOL_SIDECAR_URL") &&
                    !observed.contains("NODETOOL_SIDECAR_EXTRA") && !observed.contains("OPENAI_API_KEY"),
                "Windows direct breakaway (prod) must strip NODETOOL_SIDECAR_* and OPENAI_API_KEY");
    }

    // 2. Direct CREATE_BREAKAWAY_FROM_JOB path in explicit dev-loader mode
    {
        const Json observed = runDirectProbe("dev", true);
        require(observed.value("LD_LIBRARY_PATH", std::string()) == "C:\\dev\\libs" &&
                    observed.value("ASAN_OPTIONS", std::string()) == "detect_leaks=0" &&
                    observed.value("NODETOOL_DAEMON_TEST_CUSTOM", std::string()) == "win-dev-hook",
                "Windows direct breakaway (dev) must forward gated dev/loader/sanitizer/test vars");
        require(!observed.contains("NODETOOL_SCHEDULER_PATH") && !observed.contains("NODETOOL_FFMPEG_PATH") &&
                    !observed.contains("NT_SIDECAR_SCRIPT"),
                "Windows direct breakaway (dev) must still drop relative and whitespace-padded path overrides");
        require(!observed.contains("NODETOOL_SIDECAR_TOKEN") && !observed.contains("OPENAI_API_KEY"),
                "Windows direct breakaway (dev) must still strip NODETOOL_SIDECAR_* and OPENAI_API_KEY");
    }

    // 3. WMI fallback path inside a kill-on-close Job Object that forbids breakaway
    {
        EnvGuard guard;
        guard.clear("NODETOOL_DAEMON_ALLOW_DEV_ENV");
        guard.put("SECRETS_MASTER_KEY", "win-preserved-master-key");
        guard.put("PROJECTS_DIR", "C:\\nodetool-test-projects");
        guard.put("NODETOOL_GRAPH_RUNNER_PATH", "C:\\Opt\\NodeTool\\nodetool-graph-runner.exe");
        guard.put("NODETOOL_SCHEDULER_PATH", " C:\\Opt\\NodeTool\\nodetool-scheduler.exe");
        guard.put("NODETOOL_GUEST_BUNDLE", "\\\\server\\share\\guest.bin ");
        guard.put("ASAN_OPTIONS", "detect_leaks=0");
        guard.put("NODETOOL_SIDECAR_TOKEN", "win-stripped-sidecar-token");
        guard.put("NODETOOL_SIDECAR_URL", "http://127.0.0.1:41234");
        guard.put("NODETOOL_SIDECAR_EXTRA", "win-stripped-sidecar-extra");
        guard.put("OPENAI_API_KEY", "sk-win-stripped-openai");

        const fs::path envOut = dir / "wmi-env.json";
        Win job(CreateJobObjectW(nullptr, nullptr));
        require(job.valid(), "CreateJobObjectW");
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        require(SetInformationJobObject(job.get(), JobObjectExtendedLimitInformation, &limits, sizeof(limits)) != 0,
                "SetInformationJobObject");

        STARTUPINFOW startup{};
        startup.cb = sizeof(startup);
        std::wstring cmd = transport::win::quoteArgument(transport::selfExecutable().wstring()) +
                           L" --env-probe-launcher " + transport::win::quoteArgument(db.wstring()) + L" " +
                           transport::win::quoteArgument(envOut.wstring()) + L" " +
                           transport::win::quoteArgument(probeExe.wstring());
        PROCESS_INFORMATION started{};
        require(CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, CREATE_SUSPENDED, nullptr, nullptr,
                               &startup, &started) != 0,
                "start WMI env probe launcher");
        const Win launcher(started.hProcess);
        const Win thread(started.hThread);
        require(AssignProcessToJobObject(job.get(), launcher.get()) != 0, "assign launcher to job");
        (void)ResumeThread(thread.get());
        require(WaitForSingleObject(launcher.get(), 30000) == WAIT_OBJECT_0, "WMI env probe launcher exited");
        const Json observed = Json::parse(readFile(envOut));
        require(observed.value("SECRETS_MASTER_KEY", std::string()) == "win-preserved-master-key",
                "Windows WMI fallback must preserve SECRETS_MASTER_KEY");
        require(observed.value("PROJECTS_DIR", std::string()) == "C:\\nodetool-test-projects",
                "Windows WMI fallback must preserve PROJECTS_DIR");
        require(observed.value("NODETOOL_GRAPH_RUNNER_PATH", std::string()) ==
                    "C:\\Opt\\NodeTool\\nodetool-graph-runner.exe",
                "Windows WMI fallback must preserve absolute NODETOOL_GRAPH_RUNNER_PATH");
        require(!observed.contains("NODETOOL_SCHEDULER_PATH") && !observed.contains("NODETOOL_GUEST_BUNDLE"),
                "Windows WMI fallback must drop whitespace-padded runtime overrides (ASTRA2-18)");
        require(!observed.contains("ASAN_OPTIONS"),
                "Windows WMI fallback must not forward ASAN_OPTIONS");
        require(!observed.contains("NODETOOL_SIDECAR_TOKEN") && !observed.contains("NODETOOL_SIDECAR_URL") &&
                    !observed.contains("NODETOOL_SIDECAR_EXTRA") && !observed.contains("OPENAI_API_KEY"),
                "Windows WMI fallback must strip NODETOOL_SIDECAR_* and OPENAI_API_KEY");
    }

    fs::remove_all(dir);
}

} // namespace

int main(int argc, char** argv) try {
    if (argc >= 2 && std::string(argv[1]) == "serve") {
        transport::useUtf8Paths();
        const auto all = transport::utf8Arguments(argc, argv);
        if (std::find(all.begin(), all.end(), "--env-probe-daemon") != all.end()) {
            return envProbeDaemonMain(all);
        }
    }
    if (argc == 5 && std::string(argv[1]) == "--env-probe-launcher") {
        transport::useUtf8Paths();
        const auto all = transport::utf8Arguments(argc, argv);
        ConnectOptions o = options(wire::pathFromUtf8(all.at(2)));
        o.startOnDemand = true;
        o.daemonPath = wire::pathFromUtf8(all.at(4));
        o.daemonArgs = {"--env-probe-daemon", "--env-out", all.at(3)};
        o.maxLaunches = 1;
        (void)Client::connect(o);
        return 0;
    }
    if (argc == 3 && std::string(argv[1]) == "--launcher") {
        transport::useUtf8Paths();
        const auto all = transport::utf8Arguments(argc, argv);
        return launcherMain(all.at(2));
    }
    return runTests(argc, argv, {{"dacl-holds-one-sid", daclHoldsOneSid}, {"second-first-instance-fails", secondFirstInstanceFails},
                                 {"remote-client-rejected", remoteClientRejected}, {"other-owner-refused", otherOwnerRefused},
                                 {"pipe-busy-waits", pipeBusyWaits}, {"record-replaced-under-reader", recordReplacedUnderReader},
                                 {"job-survives", jobSurvives}, {"disconnect-during-transfer", disconnectDuringTransfer},
                                 {"two-spellings", twoSpellings}, {"project-file-save", projectFileSave},
                                 {"cold-start-env-filtering", coldStartEnvFiltering}});
} catch (...) {
    return EXIT_FAILURE;
}
