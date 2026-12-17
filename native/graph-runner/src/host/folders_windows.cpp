// The Windows half of folders_platform.h.
#include "host/folders_platform.h"

#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <winioctl.h>
#include <io.h>
#include <process.h>

#include <array>
#include <cerrno>
#include <cmath>
#include <cstddef>
#include <cstring>
#include <string>
#include <memory>
#include <vector>

namespace gr::host::folders {

namespace {

// Closes one handle (rule 6). One owning thread.
struct HandleCloser {
  void operator()(void* value) const {
    if (value != nullptr && value != INVALID_HANDLE_VALUE) CloseHandle(value);
  }
};
using Handle = std::unique_ptr<void, HandleCloser>;

int fail(DWORD error = GetLastError()) {
  switch (error) {
    case ERROR_FILE_NOT_FOUND: case ERROR_PATH_NOT_FOUND: errno = ENOENT; break;
    case ERROR_ALREADY_EXISTS: case ERROR_FILE_EXISTS: errno = EEXIST; break;
    case ERROR_ACCESS_DENIED: case ERROR_SHARING_VIOLATION: errno = EACCES; break;
    case ERROR_INVALID_HANDLE: errno = EBADF; break;
    case ERROR_DISK_FULL: errno = ENOSPC; break;
    case ERROR_NOT_SAME_DEVICE: errno = EXDEV; break;
    case ERROR_NOT_A_REPARSE_POINT: case ERROR_INVALID_NAME: case ERROR_INVALID_PARAMETER: errno = EINVAL; break;
    default: errno = EIO;
  }
  return -1;
}

// UTF-8 to UTF-16 and back. Text that is not valid converts with U+FFFD.
// C++20 gives `u8string()` as std::u8string and deprecates `u8path`, so the
// system converts.
std::wstring wide(const std::string& text) {
  if (text.empty()) return {};
  const int size = MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), nullptr, 0);
  if (size <= 0) return {};
  std::wstring out(static_cast<std::size_t>(size), L'\0');
  (void)MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), out.data(), size);
  return out;
}

std::string utf8(const std::wstring& text) {
  if (text.empty()) return {};
  const int size = WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), nullptr, 0, nullptr, nullptr);
  if (size <= 0) return {};
  std::string out(static_cast<std::size_t>(size), '\0');
  (void)WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), out.data(), size, nullptr, nullptr);
  return out;
}

HANDLE handleOf(int fd) {
  // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast, performance-no-int-to-ptr): the CRT gives the handle as an integer
  return reinterpret_cast<HANDLE>(_get_osfhandle(fd));
}

// REPARSE_DATA_BUFFER of the WDK, which the user-mode SDK does not declare.
// The header and the two layouts that name a target.
struct ReparseHeader {
  ULONG tag;
  USHORT dataLength;
  USHORT reserved;
  USHORT substituteNameOffset;
  USHORT substituteNameLength;
  USHORT printNameOffset;
  USHORT printNameLength;
};
constexpr std::size_t kSymlinkPathOffset = sizeof(ReparseHeader) + sizeof(ULONG);  // Flags come first
constexpr std::size_t kMountPointPathOffset = sizeof(ReparseHeader);

}  // namespace

int processId() { return _getpid(); }
const char* platformName() { return "win32"; }

bool processAlive(double value) {
  if (!std::isfinite(value) || value < 1.0 || value > 4294967295.0 || value != std::floor(value)) return false;
  const Handle process(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, static_cast<DWORD>(value)));
  // A process of another user or of the system exists and refuses the open.
  if (!process) return GetLastError() == ERROR_ACCESS_DENIED;
  DWORD code = 0;
  return GetExitCodeProcess(process.get(), &code) == 0 || code == STILL_ACTIVE;
}

std::string hostName() {
  std::array<wchar_t, 256> name{};
  auto size = static_cast<DWORD>(name.size());
  if (GetComputerNameExW(ComputerNameDnsHostname, name.data(), &size) == 0) return {};
  return utf8(std::wstring(name.data(), size));
}

double bootUptime() { return static_cast<double>(GetTickCount64() / 1000U); }

int syncFile(int fd) { return FlushFileBuffers(handleOf(fd)) != 0 ? 0 : fail(); }

int touchFile(int fd) {
  FILETIME now{};
  GetSystemTimeAsFileTime(&now);
  return SetFileTime(handleOf(fd), nullptr, nullptr, &now) != 0 ? 0 : fail();
}

int linkFile(const std::string& from, const std::string& to) {
  return CreateHardLinkW(wide(to).c_str(), wide(from).c_str(), nullptr) != 0 ? 0 : fail();
}

int readLink(const std::string& path, std::string& target) {
  const Handle link(CreateFileW(wide(path).c_str(), FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                                OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
  if (link.get() == INVALID_HANDLE_VALUE) return fail();
  std::vector<std::byte> buffer(MAXIMUM_REPARSE_DATA_BUFFER_SIZE);
  DWORD size = 0;
  if (DeviceIoControl(link.get(), FSCTL_GET_REPARSE_POINT, nullptr, 0, buffer.data(), static_cast<DWORD>(buffer.size()), &size, nullptr) == 0) {
    return fail();
  }
  if (size < sizeof(ReparseHeader)) return fail(ERROR_NOT_A_REPARSE_POINT);
  ReparseHeader header{};
  std::memcpy(&header, buffer.data(), sizeof(header));
  std::size_t base = 0;
  if (header.tag == IO_REPARSE_TAG_SYMLINK) base = kSymlinkPathOffset;
  else if (header.tag == IO_REPARSE_TAG_MOUNT_POINT) base = kMountPointPathOffset;
  else return fail(ERROR_NOT_A_REPARSE_POINT);
  // The print name is the target as the user wrote it. A link with none has the substitute name.
  const bool print = header.printNameLength > 0;
  const std::size_t offset = base + (print ? header.printNameOffset : header.substituteNameOffset);
  const std::size_t length = print ? header.printNameLength : header.substituteNameLength;
  if (offset + length > size) return fail(ERROR_INVALID_PARAMETER);
  std::wstring name(length / sizeof(wchar_t), L'\0');
  std::memcpy(name.data(), buffer.data() + offset, name.size() * sizeof(wchar_t));
  target = utf8(name);
  return 0;
}

}  // namespace gr::host::folders
