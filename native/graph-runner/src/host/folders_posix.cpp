// The POSIX half of folders_platform.h.
#include "host/folders_platform.h"

#include <array>
#include <cerrno>
#include <cmath>
#include <csignal>
#include <ctime>
#include <limits>
#include <sys/time.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <sys/sysctl.h>
#endif

namespace gr::host::folders {

int processId() { return static_cast<int>(::getpid()); }

const char* platformName() {
#if defined(__APPLE__)
  return "darwin";
#else
  return "linux";
#endif
}

bool processAlive(double value) {
  if (!std::isfinite(value) || value < 1.0 ||
      value > static_cast<double>(std::numeric_limits<pid_t>::max()) ||
      value != std::floor(value)) {
    return false;
  }
  const auto pid = static_cast<pid_t>(value);
  return pid > 0 && (::kill(pid, 0) == 0 || errno == EPERM);
}

std::string hostName() {
  std::array<char, 256> name{};
  ::gethostname(name.data(), name.size() - 1);
  return name.data();
}

double bootUptime() {
#if defined(__APPLE__)
  timeval boot{};
  std::size_t size = sizeof boot;
  if (sysctlbyname("kern.boottime", &boot, &size, nullptr, 0) != 0) return 0;
  timeval now{};
  gettimeofday(&now, nullptr);
  return double(now.tv_sec - boot.tv_sec);
#else
  timespec t{};
  clock_gettime(CLOCK_BOOTTIME, &t);
  return double(t.tv_sec);
#endif
}

int syncFile(int fd) { return ::fsync(fd); }
int touchFile(int fd) { return ::futimes(fd, nullptr); }
int linkFile(const std::string& from, const std::string& to) { return ::link(from.c_str(), to.c_str()); }

int readLink(const std::string& path, std::string& target) {
  std::array<char, 4096> buffer{};
  const auto n = ::readlink(path.c_str(), buffer.data(), buffer.size());
  if (n < 0) return -1;
  target.assign(buffer.data(), static_cast<std::size_t>(n));
  return 0;
}

}  // namespace gr::host::folders
