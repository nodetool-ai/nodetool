// The `folders` capability: what the project file sync and the folder lock
// file of a service module need beyond the `files` capability (H:7.1, F51).
// An exclusive create with a writable handle, link and readlink, confined to
// the writable roots (HostOptions::writeRoots and sqliteDirectory). Also the
// process facts the lock file records (process id, liveness of a process id,
// host name, boot uptime), UUIDs and SHA-256 in C++.
//
// Thread affinity: the functions run on the guest's thread. Open handles live
// in a per-engine table that the engine's run cleanup closes.
#include "host/paths.h"
#include "host/root_cache.h"
#include "js/engine.h"
#include "nodetool/graph_runner.h"
#include "nodetool/module_runtime.h"

#include <array>
#include <cerrno>
#include <fcntl.h>
#include <map>
#include <memory>
#include <random>
#include <string>
#include <sys/stat.h>
#include <sys/time.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <sys/sysctl.h>
#endif
#include <csignal>

namespace gr::host {

namespace {

using Args = const std::vector<js::Value>&;

// Thread affinity: the guest's thread. Owns every descriptor it holds.
struct Handles {
  std::map<int, int> open;  // handle id -> descriptor
  int next = 1;
  ~Handles() {
    for (const auto& [id, fd] : open) ::close(fd);
  }
  int descriptor(int id) const {
    const auto it = open.find(id);
    if (it == open.end()) throw FsError("EBADF", "write", "", "the handle is closed");
    return it->second;
  }
};

// The writable roots, through their one accessor: the fixed ones plus the
// embedder's dynamic folders as they are now (D13).
// Thread affinity: the guest's thread. RootCache guards the roots.
struct Roots {
  std::unique_ptr<RootCache> cache;
  std::string cwd;
  RootCache::Roots current() const { return cache->current(); }
};

std::string arg(js::Engine& e, Args a, std::size_t i) {
  if (a.size() <= i || !e.isString(a[i])) throw std::invalid_argument("folders: a path must be a string");
  return e.toString(a[i]);
}

std::string uuid4() {
  // One generator per guest thread, seeded from the OS.
  thread_local std::mt19937_64 random{std::random_device{}()};
  std::array<unsigned char, 16> b{};
  for (std::size_t i = 0; i < b.size(); i += 8) {
    const auto v = random();
    for (std::size_t j = 0; j < 8; ++j) b[i + j] = static_cast<unsigned char>(v >> (j * 8));
  }
  b[6] = static_cast<unsigned char>((b[6] & 0x0f) | 0x40);
  b[8] = static_cast<unsigned char>((b[8] & 0x3f) | 0x80);
  static constexpr char hex[] = "0123456789abcdef";
  std::string out;
  for (std::size_t i = 0; i < b.size(); ++i) {
    if (i == 4 || i == 6 || i == 8 || i == 10) out.push_back('-');
    out.push_back(hex[b[i] >> 4]);
    out.push_back(hex[b[i] & 15]);
  }
  return out;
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

}  // namespace

void installFolders(js::Engine& e, const js::Value& object, const HostOptions& options) {
  // Shared by the functions below, which the engine holds.
  auto roots = std::make_shared<Roots>();
  {
    RootCache::Dirs fixed;
    for (const auto& d : options.writeRoots) fixed.emplace_back(d, true);
    if (!options.sqliteDirectory.empty() && !options.writeRoots.empty()) fixed.emplace_back(options.sqliteDirectory, true);
    roots->cache = std::make_unique<RootCache>(
        [fixed = std::move(fixed)](const RootCache::Dirs& dynamic) {
          RootCache::Dirs dirs = fixed;
          dirs.insert(dirs.end(), dynamic.begin(), dynamic.end());
          return canonicalRoots(dirs);
        },
        nullptr, options.dynamicWriteRoots);
  }
  // Shared by the functions below and the run cleanup.
  auto handles = std::make_shared<Handles>();
  const auto add = [&](const char* name, int arity, js::HostFunction fn) {
    e.set(object, name, e.function(name, arity, std::move(fn)));
  };
  add("pid", 0, [](js::Engine& en, Args) { return en.number(double(::getpid())); });
  add("platform", 0, [](js::Engine& en, Args) {
#if defined(__APPLE__)
    return en.string("darwin");
#else
    return en.string("linux");
#endif
  });
  add("alive", 1, [](js::Engine& en, Args a) {
    const auto pid = static_cast<pid_t>(en.toNumber(a.at(0)));
    return en.boolean(pid > 0 && (::kill(pid, 0) == 0 || errno == EPERM));
  });
  add("hostname", 0, [](js::Engine& en, Args) {
    std::array<char, 256> name{};
    ::gethostname(name.data(), name.size() - 1);
    return en.string(name.data());
  });
  add("uptime", 0, [](js::Engine& en, Args) { return en.number(bootUptime()); });
  add("randomUUID", 0, [](js::Engine& en, Args) { return en.string(uuid4()); });
  add("sha256", 1, [](js::Engine& en, Args a) {
    if (en.isString(a.at(0))) {
      const std::string text = en.toString(a[0]);
      return en.string(moduleBytecodeHash({reinterpret_cast<const std::uint8_t*>(text.data()), text.size()}));
    }
    const auto bytes = en.viewBytes(a[0]);
    return en.string(moduleBytecodeHash({bytes.data(), bytes.size()}));
  });
  add("isDirectory", 1, [roots](js::Engine& en, Args a) {
    try {
      const auto r = confine(*roots->current(), roots->cwd, arg(en, a, 0), Access::Read, "stat");
      struct stat info {};
      return en.boolean(::stat(r.real.c_str(), &info) == 0 && S_ISDIR(info.st_mode));
    } catch (const FsError&) {
      return en.boolean(false);
    }
  });
  add("openExclusive", 1, [roots, handles](js::Engine& en, Args a) {
    const std::string path = arg(en, a, 0);
    const auto r = confine(*roots->current(), roots->cwd, path, Access::Write, "open");
    const int fd = ::open(r.real.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0666);
    if (fd < 0) throwErrno(errno, "open", path);
    const int id = handles->next++;
    handles->open.emplace(id, fd);
    return en.number(id);
  });
  add("write", 2, [handles](js::Engine& en, Args a) {
    const int fd = handles->descriptor(int(en.toNumber(a.at(0))));
    const std::string text = en.toString(a.at(1));
    std::size_t done = 0;
    while (done < text.size()) {
      const auto n = ::write(fd, text.data() + done, text.size() - done);
      if (n < 0) {
        if (errno == EINTR) continue;
        throwErrno(errno, "write", "");
      }
      done += std::size_t(n);
    }
    return en.undefined();
  });
  add("fsync", 1, [handles](js::Engine& en, Args a) {
    if (::fsync(handles->descriptor(int(en.toNumber(a.at(0))))) != 0) throwErrno(errno, "fsync", "");
    return en.undefined();
  });
  add("touch", 1, [handles](js::Engine& en, Args a) {
    if (::futimes(handles->descriptor(int(en.toNumber(a.at(0)))), nullptr) != 0) throwErrno(errno, "futimes", "");
    return en.undefined();
  });
  add("close", 1, [handles](js::Engine& en, Args a) {
    const int id = int(en.toNumber(a.at(0)));
    const int fd = handles->descriptor(id);
    handles->open.erase(id);
    if (::close(fd) != 0) throwErrno(errno, "close", "");
    return en.undefined();
  });
  add("link", 2, [roots](js::Engine& en, Args a) {
    const std::string from = arg(en, a, 0);
    const std::string to = arg(en, a, 1);
    const RootCache::Roots current = roots->current();
    const auto source = confineEntry(*current, roots->cwd, from, "link");
    const auto target = confine(*current, roots->cwd, to, Access::Write, "link");
    if (::link(source.path().c_str(), target.real.c_str()) != 0) throwErrno(errno, "link", to);
    return en.undefined();
  });
  add("readlink", 1, [roots](js::Engine& en, Args a) {
    const std::string path = arg(en, a, 0);
    const auto entry = confineEntry(*roots->current(), roots->cwd, path, "readlink");
    std::array<char, 4096> target{};
    const auto n = ::readlink(entry.path().c_str(), target.data(), target.size());
    if (n < 0) throwErrno(errno, "readlink", path);
    return en.string(std::string_view(target.data(), std::size_t(n)));
  });
}

}  // namespace gr::host
