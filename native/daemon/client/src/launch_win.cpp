#include "launch.h"

#if defined(_WIN32)

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/transport_win.h"

#include <objbase.h>
#include <oleauto.h>
#include <wbemidl.h>

#include <algorithm>
#include <array>
#include <cwchar>
#include <future>
#include <string_view>
#include <vector>

// The status channel and the two detached start paths of Windows (daemon.md 6.2).
namespace nodetool::daemon::detail {
namespace fs = std::filesystem;
using Clock = std::chrono::steady_clock;
using Json = nlohmann::json;
using transport::win::lastError;
using transport::win::Win;

namespace {

constexpr DWORD kSliceMs = 50;

// The launcher's end of the status pipe: a named pipe with a random 128-bit
// name, which the daemon opens by that name, because the second start path
// inherits no handle. One owning thread.
class NamedStatusChannel final : public StatusChannel {
public:
    NamedStatusChannel(Win pipe, Win event) noexcept : m_pipe(std::move(pipe)), m_event(std::move(event)) {}

    // Two stages, as for a transport handle: cancel, then wait for the
    // completion before the OVERLAPPED block and the buffer go.
    ~NamedStatusChannel() override {
        if (!m_pending) return;
        (void)CancelIoEx(m_pipe.get(), nullptr);
        while (!HasOverlappedIoCompleted(&m_op)) (void)WaitForSingleObject(m_event.get(), 10);
    }

    // Starts the wait for the daemon. Called once, before the daemon starts.
    Result<void> listen() {
        m_op = OVERLAPPED{};
        m_op.hEvent = m_event.get();
        if (ConnectNamedPipe(m_pipe.get(), &m_op) != 0) {
            m_connected = true;
            return {};
        }
        const DWORD err = GetLastError();
        if (err == ERROR_IO_PENDING) m_pending = true;
        else if (err == ERROR_PIPE_CONNECTED || err == ERROR_NO_DATA) m_connected = true;
        else return lastError(Errc::Internal, "ConnectNamedPipe", err);
        return {};
    }

    // The daemon's process, when the start path gave one. Its end with no
    // connection means that the channel closed with no line.
    void watch(Win process) noexcept { m_process = std::move(process); }

    Result<Json> read(Clock::time_point deadline, const std::atomic<bool>& stop) override {
        std::string line;
        while (line.find('\n') == std::string::npos) {
            if (stop.load()) return Error{Errc::Cancelled, "the client is shutting down", {}};
            if (Clock::now() >= deadline) {
                return Error{Errc::Offline, "the daemon did not report its start in time", "start_timeout", true};
            }
            if (m_pending) {
                if (!HasOverlappedIoCompleted(&m_op)) {
                    // A daemon that ended before it opened the channel never will.
                    if (!m_connected && m_process.valid() && WaitForSingleObject(m_process.get(), 0) == WAIT_OBJECT_0 &&
                        !HasOverlappedIoCompleted(&m_op)) {
                        break;
                    }
                    (void)WaitForSingleObject(m_event.get(), kSliceMs);
                    continue;
                }
                m_pending = false;
                DWORD count = 0;
                const bool ok = GetOverlappedResult(m_pipe.get(), &m_op, &count, FALSE) != 0;
                if (!m_connected) {
                    if (!ok) break;
                    m_connected = true;
                    continue;
                }
                if (!ok || count == 0) break;  // The daemon closed its end.
                line.append(m_buffer.data(), count);
                continue;
            }
            m_op = OVERLAPPED{};
            m_op.hEvent = m_event.get();
            DWORD count = 0;
            if (ReadFile(m_pipe.get(), m_buffer.data(), static_cast<DWORD>(m_buffer.size()), &count, &m_op) != 0) {
                if (count == 0) break;
                line.append(m_buffer.data(), count);
                continue;
            }
            if (GetLastError() != ERROR_IO_PENDING) break;  // ERROR_BROKEN_PIPE: the daemon closed its end.
            m_pending = true;
        }
        return parseLaunchLine(std::move(line));
    }

private:
    Win m_pipe;
    Win m_event;
    Win m_process;
    OVERLAPPED m_op{};
    std::array<char, 1024> m_buffer{};
    bool m_pending = false;
    bool m_connected = false;
};

// Releases one COM interface (rule 6). One owning thread.
struct ComRelease {
    void operator()(IUnknown* object) const noexcept {
        if (object != nullptr) (void)object->Release();
    }
};
template<class T> using Com = std::unique_ptr<T, ComRelease>;

// Owns one BSTR. One owning thread.
struct BstrFree {
    void operator()(BSTR text) const noexcept { SysFreeString(text); }
};
using Bstr = std::unique_ptr<OLECHAR, BstrFree>;
Bstr bstr(const wchar_t* text) { return Bstr(SysAllocString(text)); }

// Balances one CoInitializeEx. The thread that made it.
struct ComApartment {
    ComApartment() = default;
    ComApartment(const ComApartment&) = delete;
    ComApartment& operator=(const ComApartment&) = delete;
    ~ComApartment() { CoUninitialize(); }
};

// The variables the daemon reads from its environment (daemon.cpp,
// secrets_service.cpp, gap_store.cpp, scheduler_supervisor.cpp) plus the
// system variables required to resolve DLLs (vips/webp) and temp directories
// when Win32_ProcessStartup.EnvironmentVariables replaces the default WMI
// environment block.
constexpr std::array<const wchar_t*, 12> kDaemonVariables{
    L"PATH",
    L"SYSTEMROOT",
    L"TEMP",
    L"TMP",
    L"SECRETS_MASTER_KEY",
    L"PROJECTS_DIR",
    L"VECTORSTORE_DB_PATH",
    L"NODETOOL_DISABLE_TRIGGERS",
    L"NODETOOL_WORKSPACES_DIR",
    L"NODETOOL_SCHEDULER_PATH",
    L"NODETOOL_GRAPH_RUNNER_PATH",
    L"NODETOOL_GUEST_BUNDLE"};

// Unified production cold-start daemon environment contract (D3 / F16 / ASTRA-10),
// matching `DAEMON_COLD_START_ENV_KEYS` in `@nodetool-ai/native-services/process`.
constexpr auto kAllowedDaemonEnvVars = std::to_array<std::wstring_view>({
    // Core OS, user directories, locale, and desktop keyring session
    L"PATH",
    L"HOME",
    L"USER",
    L"LOGNAME",
    L"SHELL",
    L"TMPDIR",
    L"TMP",
    L"TEMP",
    L"LANG",
    L"LANGUAGE",
    L"LC_ALL",
    L"LC_CTYPE",
    L"TZ",
    L"XDG_RUNTIME_DIR",
    L"XDG_DATA_HOME",
    L"XDG_CONFIG_HOME",
    L"XDG_CACHE_HOME",
    L"XDG_STATE_HOME",
    L"DBUS_SESSION_BUS_ADDRESS",
    L"DISPLAY",
    L"WAYLAND_DISPLAY",
    L"XAUTHORITY",
    // TLS certificates, proxy settings, terminal and macOS locale hints
    L"SSL_CERT_FILE",
    L"SSL_CERT_DIR",
    L"NODE_EXTRA_CA_CERTS",
    L"HTTP_PROXY",
    L"HTTPS_PROXY",
    L"NO_PROXY",
    L"ALL_PROXY",
    L"http_proxy",
    L"https_proxy",
    L"no_proxy",
    L"all_proxy",
    L"NO_COLOR",
    L"__CF_USER_TEXT_ENCODING",
    // Windows OS, system, and user profile directories
    L"SYSTEMROOT",
    L"WINDIR",
    L"COMSPEC",
    L"PATHEXT",
    L"USERPROFILE",
    L"APPDATA",
    L"LOCALAPPDATA",
    L"PROGRAMDATA",
    L"PROGRAMFILES",
    L"PROGRAMFILES(X86)",
    L"COMMONPROGRAMFILES",
    L"COMMONPROGRAMFILES(X86)",
    L"ALLUSERSPROFILE",
    L"PUBLIC",
    L"NUMBER_OF_PROCESSORS",
    L"OS",
    L"COMPUTERNAME",
    L"USERNAME",
    L"USERDOMAIN",
    L"USERDOMAIN_ROAMINGPROFILE",
    L"PROCESSOR_ARCHITECTURE",
    L"HOMEDRIVE",
    L"HOMEPATH",
    L"SYSTEMDRIVE",
    // NodeTool daemon and durable runtime settings
    L"SECRETS_MASTER_KEY",
    L"NODETOOL_DATA_DIR",
    L"NODETOOL_WORKSPACES_DIR",
    L"PROJECTS_DIR",
    L"VECTORSTORE_DB_PATH",
    L"ASSET_FOLDER",
    L"STORAGE_PATH",
    L"NODETOOL_DISABLE_TRIGGERS",
    L"NODETOOL_LOG_LEVEL",
    L"ELECTRON_RUN_AS_NODE",
    // Validated absolute runtime path overrides (checked by kAbsolutePathDaemonEnvVars)
    L"NODETOOL_SCHEDULER_PATH",
    L"NODETOOL_GRAPH_RUNNER_PATH",
    L"NODETOOL_GRAPH_RUNNER",
    L"NODETOOL_GUEST_BUNDLE",
    L"NODETOOL_DAEMON_PATH",
    L"NODETOOL_NODE",
    L"NT_SIDECAR_SCRIPT",
    L"NT_BUNDLED_BACKEND_DIR",
    L"NODETOOL_FFMPEG_PATH"});

constexpr std::array<std::wstring_view, 1> kAllowedDaemonEnvPrefixes{
    L"LC_"};

// Runtime executable and asset path overrides requiring validated absolute paths
// (matching `DAEMON_ABSOLUTE_PATH_ENV_KEYS` in `@nodetool-ai/native-services/process`).
constexpr auto kAbsolutePathDaemonEnvVars = std::to_array<std::wstring_view>({
    L"NODETOOL_SCHEDULER_PATH",
    L"NODETOOL_GRAPH_RUNNER_PATH",
    L"NODETOOL_GRAPH_RUNNER",
    L"NODETOOL_GUEST_BUNDLE",
    L"NODETOOL_DAEMON_PATH",
    L"NODETOOL_NODE",
    L"NT_SIDECAR_SCRIPT",
    L"NT_BUNDLED_BACKEND_DIR",
    L"NODETOOL_FFMPEG_PATH"});

// Dev, dynamic loader, sanitizer, and test-hook variables gated strictly behind
// `NODETOOL_DAEMON_ALLOW_DEV_ENV=1` (matching `DAEMON_DEV_LOADER_ENV_KEYS`).
constexpr auto kDevLoaderDaemonEnvVars = std::to_array<std::wstring_view>({
    L"LD_LIBRARY_PATH",
    L"DYLD_LIBRARY_PATH",
    L"DYLD_FALLBACK_LIBRARY_PATH",
    L"ASAN_OPTIONS",
    L"UBSAN_OPTIONS",
    L"LSAN_OPTIONS",
    L"TSAN_OPTIONS",
    L"MSAN_OPTIONS",
    L"ASAN_SYMBOLIZER_PATH",
    L"LLVM_SYMBOLIZER_PATH",
    L"NODETOOL_DAEMON_CRASH_RECOVERY_MARKER"});

constexpr std::array<std::wstring_view, 1> kDevLoaderDaemonEnvPrefixes{
    L"NODETOOL_DAEMON_TEST_"};

struct EnvStringsFree {
    void operator()(LPWCH block) const noexcept {
        if (block != nullptr) (void)FreeEnvironmentStringsW(block);
    }
};
using EnvStrings = std::unique_ptr<WCHAR, EnvStringsFree>;

constexpr wchar_t asciiLower(wchar_t c) noexcept {
    return (c >= L'A' && c <= L'Z') ? static_cast<wchar_t>(c - L'A' + L'a') : c;
}

constexpr bool isAsciiAlpha(wchar_t c) noexcept {
    return (c >= L'A' && c <= L'Z') || (c >= L'a' && c <= L'z');
}

constexpr bool isAsciiSpace(wchar_t c) noexcept {
    return c == L' ' || c == L'\t' || c == L'\r' || c == L'\n' || c == L'\v' || c == L'\f';
}

std::wstring_view trimAscii(std::wstring_view value) noexcept {
    while (!value.empty() && isAsciiSpace(value.front())) value.remove_prefix(1);
    while (!value.empty() && isAsciiSpace(value.back())) value.remove_suffix(1);
    return value;
}

bool hasSurroundingAsciiWhitespace(std::wstring_view value) noexcept {
    return !value.empty() && (isAsciiSpace(value.front()) || isAsciiSpace(value.back()));
}

bool equalsIgnoreCaseAscii(std::wstring_view a, std::wstring_view b) noexcept {
    if (a.size() != b.size()) return false;
    return std::equal(a.begin(), a.end(), b.begin(), [](wchar_t x, wchar_t y) noexcept {
        return asciiLower(x) == asciiLower(y);
    });
}

bool startsWithIgnoreCaseAscii(std::wstring_view text, std::wstring_view prefix) noexcept {
    if (text.size() < prefix.size()) return false;
    return std::equal(prefix.begin(), prefix.end(), text.begin(), [](wchar_t x, wchar_t y) noexcept {
        return asciiLower(x) == asciiLower(y);
    });
}

bool isAbsolutePathEnvKey(std::wstring_view key) noexcept {
    for (const std::wstring_view name : kAbsolutePathDaemonEnvVars) {
        if (equalsIgnoreCaseAscii(key, name)) return true;
    }
    return false;
}

bool isDevLoaderEnvKey(std::wstring_view key) noexcept {
    for (const std::wstring_view name : kDevLoaderDaemonEnvVars) {
        if (equalsIgnoreCaseAscii(key, name)) return true;
    }
    for (const std::wstring_view prefix : kDevLoaderDaemonEnvPrefixes) {
        if (startsWithIgnoreCaseAscii(key, prefix)) return true;
    }
    return false;
}

// Rejects empty values, NUL bytes, leading/trailing whitespace (ASTRA2-18), and
// non-absolute paths consistently across direct CreateProcessW and WMI launches.
bool isValidAbsoluteWindowsPath(std::wstring_view value) noexcept {
    if (value.empty() || hasSurroundingAsciiWhitespace(value) || value.find(L'\0') != std::wstring_view::npos) {
        return false;
    }
    // Drive-letter absolute: C:\... or C:/...
    if (value.size() >= 3 && isAsciiAlpha(value[0]) && value[1] == L':' &&
        (value[2] == L'\\' || value[2] == L'/')) {
        return true;
    }
    // UNC absolute: \\server\share or \\server/share
    if (value.size() >= 5 && value[0] == L'\\' && value[1] == L'\\') {
        const std::wstring_view rest = value.substr(2);
        const std::size_t sep = rest.find_first_of(L"\\/");
        if (sep == std::wstring_view::npos || sep == 0) return false;
        const std::wstring_view share = rest.substr(sep + 1);
        return !share.empty() && share.front() != L'\\' && share.front() != L'/';
    }
    return false;
}

bool isAllowedDaemonEnvEntry(std::wstring_view entry, bool allowDevEnv) noexcept {
    const std::size_t eq = entry.find(L'=');
    if (eq == std::wstring_view::npos) return false;
    const std::wstring_view key = entry.substr(0, eq);
    const std::wstring_view value = entry.substr(eq + 1);
    if (key.empty() || startsWithIgnoreCaseAscii(key, L"NODETOOL_SIDECAR_")) return false;
    if (!allowDevEnv && isDevLoaderEnvKey(key)) return false;

    bool allowed = false;
    for (const std::wstring_view name : kAllowedDaemonEnvVars) {
        if (equalsIgnoreCaseAscii(key, name)) {
            allowed = true;
            break;
        }
    }
    if (!allowed) {
        for (const std::wstring_view prefix : kAllowedDaemonEnvPrefixes) {
            if (startsWithIgnoreCaseAscii(key, prefix)) {
                allowed = true;
                break;
            }
        }
    }
    if (!allowed && allowDevEnv) {
        for (const std::wstring_view name : kDevLoaderDaemonEnvVars) {
            if (equalsIgnoreCaseAscii(key, name)) {
                allowed = true;
                break;
            }
        }
        if (!allowed) {
            for (const std::wstring_view prefix : kDevLoaderDaemonEnvPrefixes) {
                if (startsWithIgnoreCaseAscii(key, prefix)) {
                    allowed = true;
                    break;
                }
            }
        }
    }
    if (!allowed) return false;
    if (isAbsolutePathEnvKey(key) && !isValidAbsoluteWindowsPath(value)) return false;
    return true;
}

// Builds a double-NUL-terminated UTF-16 environment block filtered to the
// aligned cold-start daemon contract for CreateProcessW. Fails closed on error
// so a launch never falls back to inheriting an unfiltered parent environment.
Result<std::wstring> filteredProcessEnvironmentBlock() {
    const EnvStrings raw(GetEnvironmentStringsW());
    if (!raw) {
        const DWORD err = GetLastError();
        if (err != 0) return lastError(Errc::Internal, "GetEnvironmentStringsW", err);
        return Error{Errc::Internal, "GetEnvironmentStringsW returned null", {}};
    }
    bool allowDevEnv = false;
    for (const wchar_t* cur = raw.get(); *cur != L'\0'; cur += std::wcslen(cur) + 1) {
        const std::wstring_view entry(cur);
        const std::size_t eq = entry.find(L'=');
        if (eq != std::wstring_view::npos && equalsIgnoreCaseAscii(entry.substr(0, eq), L"NODETOOL_DAEMON_ALLOW_DEV_ENV")) {
            allowDevEnv = trimAscii(entry.substr(eq + 1)) == L"1";
        }
    }
    std::wstring block;
    for (const wchar_t* cur = raw.get(); *cur != L'\0'; cur += std::wcslen(cur) + 1) {
        const std::wstring_view entry(cur);
        if (isAllowedDaemonEnvEntry(entry, allowDevEnv)) {
            block.append(entry);
            block.push_back(L'\0');
        }
    }
    if (block.empty()) block.push_back(L'\0');
    block.push_back(L'\0');
    return block;
}

// "NAME=value" for each of kDaemonVariables this process has (enforcing
// identical absolute-path and whitespace validation as direct launches, ASTRA2-18).
std::vector<std::wstring> daemonEnvironment() {
    std::vector<std::wstring> out;
    for (const wchar_t* name : kDaemonVariables) {
        std::wstring value(256, L'\0');
        while (true) {
            const DWORD size = GetEnvironmentVariableW(name, value.data(), static_cast<DWORD>(value.size()));
            if (size == 0) {
                value.clear();
                break;
            }
            if (size < value.size()) {
                value.resize(size);
                break;
            }
            value.resize(size);
        }
        if (value.empty()) continue;
        if (isAbsolutePathEnvKey(name) && !isValidAbsoluteWindowsPath(value)) continue;
        out.push_back(std::wstring(name) + L"=" + value);
    }
    return out;
}

Error comError(const char* what, HRESULT hr) {
    return Error{Errc::Internal, std::string("Win32_Process.Create: ") + what + " failed with " + std::to_string(static_cast<long>(hr)), {}};
}

// The second start path: the WMI service creates the process, so it is not a
// child of this process and is outside its job. Runs on a thread of its own,
// which owns its COM apartment. Returns the process id.
Result<DWORD> createThroughWmi(std::wstring commandLine, std::vector<std::wstring> environment) {
    HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    if (FAILED(hr)) return comError("CoInitializeEx", hr);
    const ComApartment apartment;

    IWbemLocator* rawLocator = nullptr;
    hr = CoCreateInstance(CLSID_WbemLocator, nullptr, CLSCTX_INPROC_SERVER, IID_IWbemLocator,
                          // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): the COM out-parameter idiom
                          reinterpret_cast<void**>(&rawLocator));
    if (FAILED(hr)) return comError("CoCreateInstance", hr);
    const Com<IWbemLocator> locator(rawLocator);

    IWbemServices* rawServices = nullptr;
    hr = locator->ConnectServer(bstr(L"ROOT\\CIMV2").get(), nullptr, nullptr, nullptr, 0, nullptr, nullptr, &rawServices);
    if (FAILED(hr)) return comError("ConnectServer", hr);
    const Com<IWbemServices> services(rawServices);
    hr = CoSetProxyBlanket(services.get(), RPC_C_AUTHN_WINNT, RPC_C_AUTHZ_NONE, nullptr, RPC_C_AUTHN_LEVEL_CALL,
                           RPC_C_IMP_LEVEL_IMPERSONATE, nullptr, EOAC_NONE);
    if (FAILED(hr)) return comError("CoSetProxyBlanket", hr);

    const Bstr className = bstr(L"Win32_Process");
    const Bstr methodName = bstr(L"Create");
    IWbemClassObject* rawClass = nullptr;
    hr = services->GetObject(className.get(), 0, nullptr, &rawClass, nullptr);
    if (FAILED(hr)) return comError("GetObject", hr);
    const Com<IWbemClassObject> processClass(rawClass);
    IWbemClassObject* rawSignature = nullptr;
    hr = processClass->GetMethod(methodName.get(), 0, &rawSignature, nullptr);
    if (FAILED(hr)) return comError("GetMethod", hr);
    const Com<IWbemClassObject> signature(rawSignature);
    IWbemClassObject* rawInput = nullptr;
    hr = signature->SpawnInstance(0, &rawInput);
    if (FAILED(hr)) return comError("SpawnInstance", hr);
    const Com<IWbemClassObject> input(rawInput);

    VARIANT command;
    VariantInit(&command);
    command.vt = VT_BSTR;
    command.bstrVal = SysAllocString(commandLine.c_str());
    hr = input->Put(L"CommandLine", 0, &command, 0);
    (void)VariantClear(&command);
    if (FAILED(hr)) return comError("Put", hr);

    // Win32_ProcessStartup: no console window, and the variables of the
    // launcher that the daemon reads. They do not go on the command line,
    // which every process of the user can read.
    const Bstr startupName = bstr(L"Win32_ProcessStartup");
    IWbemClassObject* rawStartupClass = nullptr;
    hr = services->GetObject(startupName.get(), 0, nullptr, &rawStartupClass, nullptr);
    if (FAILED(hr)) return comError("GetObject(Win32_ProcessStartup)", hr);
    const Com<IWbemClassObject> startupClass(rawStartupClass);
    IWbemClassObject* rawStartup = nullptr;
    hr = startupClass->SpawnInstance(0, &rawStartup);
    if (FAILED(hr)) return comError("SpawnInstance(Win32_ProcessStartup)", hr);
    const Com<IWbemClassObject> startup(rawStartup);

    VARIANT show;
    VariantInit(&show);
    show.vt = VT_I4;
    show.lVal = SW_HIDE;
    hr = startup->Put(L"ShowWindow", 0, &show, 0);
    if (FAILED(hr)) return comError("Put(ShowWindow)", hr);

    if (!environment.empty()) {
        // The VARIANT owns the array, and VariantClear frees it with its strings.
        VARIANT variables;
        VariantInit(&variables);
        variables.vt = VT_ARRAY | VT_BSTR;
        variables.parray = SafeArrayCreateVector(VT_BSTR, 0, static_cast<ULONG>(environment.size()));
        if (variables.parray == nullptr) return comError("SafeArrayCreateVector", E_OUTOFMEMORY);
        hr = S_OK;
        for (LONG i = 0; SUCCEEDED(hr) && i < static_cast<LONG>(environment.size()); ++i) {
            // SafeArrayPutElement copies the string.
            const Bstr entry = bstr(environment[static_cast<std::size_t>(i)].c_str());
            hr = entry ? SafeArrayPutElement(variables.parray, &i, entry.get()) : E_OUTOFMEMORY;
        }
        if (SUCCEEDED(hr)) hr = startup->Put(L"EnvironmentVariables", 0, &variables, 0);
        (void)VariantClear(&variables);
        if (FAILED(hr)) return comError("Put(EnvironmentVariables)", hr);
    }

    // Put takes its own reference to the startup object.
    VARIANT startupValue;
    VariantInit(&startupValue);
    startupValue.vt = VT_UNKNOWN;
    startupValue.punkVal = startup.get();
    hr = input->Put(L"ProcessStartupInformation", 0, &startupValue, 0);
    if (FAILED(hr)) return comError("Put(ProcessStartupInformation)", hr);

    IWbemClassObject* rawOutput = nullptr;
    hr = services->ExecMethod(className.get(), methodName.get(), 0, nullptr, input.get(), &rawOutput, nullptr);
    if (FAILED(hr)) return comError("ExecMethod", hr);
    const Com<IWbemClassObject> output(rawOutput);

    const auto number = [&output](const wchar_t* name) -> long {
        VARIANT value;
        VariantInit(&value);
        long out = -1;
        if (SUCCEEDED(output->Get(name, 0, &value, nullptr, nullptr)) && (value.vt == VT_I4 || value.vt == VT_UI4)) out = value.lVal;
        (void)VariantClear(&value);
        return out;
    };
    const long code = number(L"ReturnValue");
    if (code != 0) return Error{Errc::Internal, "Win32_Process.Create returned " + std::to_string(code), {}};
    const long pid = number(L"ProcessId");
    return static_cast<DWORD>(pid > 0 ? pid : 0);
}

} // namespace

Result<std::unique_ptr<StatusChannel>> spawnDetached(const fs::path& binary, const fs::path& database,
                                                     const std::vector<std::string>& extra) {
    auto security = transport::win::UserSecurity::make();
    if (!security) return security.error();
    const std::string token = transport::randomHex32();
    const std::wstring name = fs::path(R"(\\.\pipe\nodetool-daemon-status-)" + token).wstring();
    Win pipe(CreateNamedPipeW(name.c_str(), PIPE_ACCESS_INBOUND | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE,
                              PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, 1, 4096, 4096, 0,
                              security.value()->attributes()));
    if (!pipe.valid()) return lastError(Errc::Internal, "cannot create the status pipe", GetLastError());
    Win event(CreateEventW(nullptr, TRUE, FALSE, nullptr));
    if (!event.valid()) return lastError(Errc::Internal, "CreateEvent", GetLastError());
    auto channel = std::make_unique<NamedStatusChannel>(std::move(pipe), std::move(event));
    if (auto listening = channel->listen(); !listening) return listening.error();

    std::wstring commandLine = transport::win::quoteArgument(binary.wstring()) + L" serve --database " +
                               transport::win::quoteArgument(database.wstring()) + L" --status " + fs::path(token).wstring();
    for (const std::string& arg : extra) commandLine += L" " + transport::win::quoteArgument(wire::pathFromUtf8(arg).wstring());

    // First path: a detached process outside this process's job, with no inherited handle.
    STARTUPINFOW startup{};
    startup.cb = sizeof(startup);
    PROCESS_INFORMATION started{};
    std::wstring mutableLine = commandLine;
    auto filteredEnv = filteredProcessEnvironmentBlock();
    if (!filteredEnv) return filteredEnv.error();
    if (filteredEnv.value().empty()) {
        return Error{Errc::Internal, "cannot construct sanitized daemon environment block", {}};
    }
    if (CreateProcessW(binary.c_str(), mutableLine.data(), nullptr, nullptr, FALSE,
                       DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB | CREATE_UNICODE_ENVIRONMENT,
                       filteredEnv.value().data(), nullptr, &startup, &started) != 0) {
        (void)CloseHandle(started.hThread);
        channel->watch(Win(started.hProcess));
        return Result<std::unique_ptr<StatusChannel>>(std::move(channel));
    }
    const DWORD err = GetLastError();
    // A job that forbids breakaway refuses the flag. A child inside the job
    // would end with a kill-on-close job, so the WMI service starts the daemon.
    if (err != ERROR_ACCESS_DENIED) return lastError(Errc::Internal, "cannot start " + wire::pathUtf8(binary), err);
    auto created = std::async(std::launch::async, createThroughWmi, commandLine, daemonEnvironment()).get();
    if (!created) return created.error();
    if (created.value() != 0) channel->watch(Win(OpenProcess(SYNCHRONIZE, FALSE, created.value())));
    return Result<std::unique_ptr<StatusChannel>>(std::move(channel));
}

} // namespace nodetool::daemon::detail

#endif
