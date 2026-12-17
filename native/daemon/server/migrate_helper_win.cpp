#include "migrate_helper.h"

#if defined(_WIN32)

#include "nodetool/daemon/transport_win.h"
#include "nodetool/daemon/wire/paths.h"

#include <array>

namespace nodetool::daemon::server::detail {
namespace fs = std::filesystem;
using Clock = std::chrono::steady_clock;
using transport::win::Win;

namespace {

constexpr std::size_t kKeepBytes = 64U << 10U;

// Frees one attribute list of CreateProcess (rule 6). One owning thread.
struct AttributeListDelete {
    void operator()(LPPROC_THREAD_ATTRIBUTE_LIST list) const noexcept {
        if (list != nullptr) DeleteProcThreadAttributeList(list);
    }
};

// Takes what the pipe holds now, without a wait.
void drain(HANDLE pipe, std::string& output) {
    std::array<char, 4096> buffer{};
    while (true) {
        DWORD available = 0;
        if (PeekNamedPipe(pipe, nullptr, 0, nullptr, &available, nullptr) == 0 || available == 0) return;
        DWORD got = 0;
        const DWORD want = available < buffer.size() ? available : static_cast<DWORD>(buffer.size());
        if (ReadFile(pipe, buffer.data(), want, &got, nullptr) == 0 || got == 0) return;
        output.append(buffer.data(), got);
        if (output.size() > kKeepBytes) output.erase(0, output.size() - kKeepBytes);
    }
}

std::string systemText(const char* what, DWORD err) { return std::string(what) + " failed with " + std::to_string(err); }

} // namespace

// CreateProcess, never the WMI service: the helper must be this process's
// child, because it compares its parent with the holder record of
// writer.lock. That holds for a daemon the WMI service started too. Such a
// daemon has no console and no standard handles, so the child gets its own:
// the null device and one pipe, named in a handle list, and no window. It
// stays in the daemon's job, so it ends with a kill-on-close job as the daemon
// does. The child inherits this process's environment. For a daemon from the
// WMI start that is the user's default environment plus the variables the
// launcher sent (kDaemonVariables of launch_win.cpp), so the helper sees the
// same variables as the daemon on both start paths.
HelperEnd runHelperProcess(const fs::path& helper, const std::vector<std::string>& args, Clock::time_point deadline) {
    HelperEnd end;
    SECURITY_ATTRIBUTES inherit{};
    inherit.nLength = sizeof(inherit);
    inherit.bInheritHandle = TRUE;
    HANDLE rawRead = nullptr;
    HANDLE rawWrite = nullptr;
    if (CreatePipe(&rawRead, &rawWrite, &inherit, 0) == 0) {
        end.error = systemText("CreatePipe", GetLastError());
        return end;
    }
    Win readEnd(rawRead);
    Win writeEnd(rawWrite);
    (void)SetHandleInformation(readEnd.get(), HANDLE_FLAG_INHERIT, 0);
    Win nul(CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &inherit, OPEN_EXISTING, 0, nullptr));
    if (!nul.valid()) {
        end.error = systemText("CreateFile(NUL)", GetLastError());
        return end;
    }

    std::wstring commandLine = transport::win::quoteArgument(helper.wstring());
    for (const std::string& arg : args) commandLine += L" " + transport::win::quoteArgument(wire::pathFromUtf8(arg).wstring());

    // Only the two handles below go to the child, whatever else is inheritable here.
    std::array<HANDLE, 2> handles{nul.get(), writeEnd.get()};
    SIZE_T listSize = 0;
    (void)InitializeProcThreadAttributeList(nullptr, 1, 0, &listSize);
    std::vector<std::byte> listBytes(listSize);
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): the list lives in a byte buffer of the size the system asked for
    auto* rawList = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(listBytes.data());
    if (InitializeProcThreadAttributeList(rawList, 1, 0, &listSize) == 0) {
        end.error = systemText("InitializeProcThreadAttributeList", GetLastError());
        return end;
    }
    const std::unique_ptr<_PROC_THREAD_ATTRIBUTE_LIST, AttributeListDelete> list(rawList);
    if (UpdateProcThreadAttribute(list.get(), 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles.data(), handles.size() * sizeof(HANDLE),
                                  nullptr, nullptr) == 0) {
        end.error = systemText("UpdateProcThreadAttribute", GetLastError());
        return end;
    }
    STARTUPINFOEXW startup{};
    startup.StartupInfo.cb = sizeof(startup);
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = nul.get();
    startup.StartupInfo.hStdOutput = writeEnd.get();
    startup.StartupInfo.hStdError = writeEnd.get();
    startup.lpAttributeList = list.get();
    PROCESS_INFORMATION started{};
    if (CreateProcessW(helper.c_str(), commandLine.data(), nullptr, nullptr, TRUE,
                       CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT, nullptr, nullptr,
                       &startup.StartupInfo, &started) == 0) {
        end.error = systemText("CreateProcess", GetLastError());
        return end;
    }
    (void)CloseHandle(started.hThread);
    const Win process(started.hProcess);
    writeEnd.reset();
    end.started = true;

    while (true) {
        const DWORD waited = WaitForSingleObject(process.get(), 50);
        drain(readEnd.get(), end.output);
        if (waited == WAIT_OBJECT_0) break;
        if (waited == WAIT_FAILED || Clock::now() >= deadline) {
            end.timedOut = true;
            (void)TerminateProcess(process.get(), 1);
            (void)WaitForSingleObject(process.get(), INFINITE);
            break;
        }
    }
    drain(readEnd.get(), end.output);
    DWORD code = 0;
    end.status = !end.timedOut && GetExitCodeProcess(process.get(), &code) != 0 ? static_cast<int>(code) : -1;
    return end;
}

} // namespace nodetool::daemon::server::detail

#endif
