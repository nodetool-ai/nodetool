// gr::FolderRoots and the root cache of the `files` and `folders`
// capabilities (docs/plans/native-apps/daemon.md, D13): the generation number,
// immutable snapshots, confinement to the current set, the symlink and
// `.nodetool/` rules after a replace, and replace against snapshot from
// several threads. Depends only on src/host/paths.cpp, so the sanitizer builds
// compile it alone.
//
//   tst_folder_roots [basic|confine|reserved|threads]
#include "host/paths.h"
#include "host/root_cache.h"
#include "nodetool/module_runtime.h"

#include <atomic>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <string>
#include <thread>
#include <unistd.h>
#include <vector>

namespace {

namespace fs = std::filesystem;
using gr::FolderRoots;
using gr::host::Access;
using gr::host::FsError;
using gr::host::Root;
using gr::host::RootCache;

int failures = 0;
int checks = 0;
#define CHECK(cond)                                                              \
  do {                                                                           \
    ++checks;                                                                    \
    if (!(cond)) {                                                               \
      ++failures;                                                                \
      std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, #cond); \
    }                                                                            \
  } while (0)

// A fresh directory under the system temp directory, removed on scope exit.
struct TempDir {
  fs::path path;
  explicit TempDir(const std::string& tag) {
    path = fs::canonical(fs::temp_directory_path()) / ("gr-folder-roots-" + tag + "-" + std::to_string(::getpid()));
    fs::remove_all(path);
    fs::create_directories(path);
  }
  TempDir(const TempDir&) = delete;
  TempDir& operator=(const TempDir&) = delete;
  ~TempDir() {
    std::error_code ec;
    fs::remove_all(path, ec);
  }
};

// The root cache as installFolders builds it: fixed write roots plus the set.
std::unique_ptr<RootCache> writeCache(std::vector<std::string> fixed, std::shared_ptr<FolderRoots> dynamic) {
  RootCache::Dirs dirs;
  for (auto& dir : fixed) dirs.emplace_back(std::move(dir), true);
  return std::make_unique<RootCache>(
      [dirs](const RootCache::Dirs& extra) {
        RootCache::Dirs all = dirs;
        all.insert(all.end(), extra.begin(), extra.end());
        return gr::host::canonicalRoots(all);
      },
      nullptr, std::move(dynamic));
}

// "" when `path` resolves for a write, otherwise the error code.
std::string writeCode(const RootCache& cache, const fs::path& path) {
  try {
    (void)gr::host::confine(*cache.current(), "", path.string(), Access::Write, "open");
    return "";
  } catch (const FsError& error) {
    return error.code;
  }
}

void basic() {
  FolderRoots roots;
  const auto first = roots.snapshot();
  CHECK(first.generation == 0);
  CHECK(first.folders && first.folders->empty());
  CHECK(roots.generation() == 0);

  CHECK(roots.replace({"/a", "/b"}) == 1);
  const auto second = roots.snapshot();
  CHECK(second.generation == 1);
  CHECK(second.folders->size() == 2 && second.folders->at(1) == fs::path("/b"));
  // A snapshot keeps the list it was taken from.
  CHECK(first.folders->empty());

  // The same folders again are a new generation: the caller decides when.
  CHECK(roots.replace({"/a", "/b"}) == 2);
  CHECK(roots.replace({}) == 3);
  CHECK(roots.snapshot().folders->empty());
  CHECK(second.folders->size() == 2);

  const FolderRoots seeded({"/x"});
  CHECK(seeded.snapshot().generation == 0 && seeded.snapshot().folders->size() == 1);
}

void confineToTheCurrentSet() {
  const TempDir base("confine");
  const fs::path data = base.path / "data";
  const fs::path one = base.path / "one";
  const fs::path two = base.path / "two";
  const fs::path outside = base.path / "outside";
  for (const auto& dir : {data, one, two, outside}) fs::create_directories(dir);
  fs::create_directory_symlink(outside, one / "leaves");

  // Shared with the cache, as an embedder shares it with a module.
  auto dynamic = std::make_shared<FolderRoots>();
  const auto cache = writeCache({data.string()}, dynamic);

  // Before any replace only the fixed root is granted.
  CHECK(writeCode(*cache, data / "a.json").empty());
  CHECK(writeCode(*cache, one / "a.json") == "EACCES");
  const auto before = cache->current();
  CHECK(before->size() == 1);
  // Without a new generation the same list is handed out.
  CHECK(cache->current() == before);

  // A folder added after the start is writable at the next operation.
  dynamic->replace({one});
  CHECK(writeCode(*cache, one / "a.json").empty());
  CHECK(writeCode(*cache, two / "a.json") == "EACCES");
  CHECK(writeCode(*cache, data / "a.json").empty());
  // An operation that runs keeps the roots it started with.
  CHECK(before->size() == 1);

  // A symlink that leaves a root is refused, as for a fixed root.
  CHECK(writeCode(*cache, one / "leaves" / "a.json") == "EACCES");
  CHECK(writeCode(*cache, outside / "a.json") == "EACCES");

  // A folder that left the set is refused at the next operation.
  dynamic->replace({two});
  CHECK(writeCode(*cache, one / "a.json") == "EACCES");
  CHECK(writeCode(*cache, two / "a.json").empty());

  // A folder that does not exist grants nothing and breaks nothing.
  dynamic->replace({base.path / "missing", two});
  CHECK(cache->current()->size() == 2);
  CHECK(writeCode(*cache, two / "a.json").empty());

  dynamic->replace({});
  CHECK(writeCode(*cache, two / "a.json") == "EACCES");
  CHECK(writeCode(*cache, data / "a.json").empty());

  // Without a dynamic set the roots are fixed.
  const auto fixed = writeCache({data.string()}, nullptr);
  CHECK(fixed->current() == fixed->current());
  CHECK(writeCode(*fixed, one / "a.json") == "EACCES");
}

// The cache of installFiles: a workspace that reserves `.nodetool/` beside the
// dynamic folders. The reserved-folder rule is applied again at each rebuild.
void reservedFolderStays() {
  const TempDir base("reserved");
  const fs::path workspace = base.path / "workspace";
  const fs::path project = base.path / "project";
  fs::create_directories(workspace / ".nodetool");
  fs::create_directories(project / ".nodetool");

  auto dynamic = std::make_shared<FolderRoots>();
  const std::string workspaceDir = workspace.string();
  const RootCache cache(
      [workspaceDir](const RootCache::Dirs& extra) {
        RootCache::Dirs all = {{workspaceDir, true}};
        all.insert(all.end(), extra.begin(), extra.end());
        std::vector<Root> roots = gr::host::canonicalRoots(all);
        gr::host::reserveWorkspace(roots, workspaceDir);
        return roots;
      },
      nullptr, dynamic);

  CHECK(writeCode(cache, workspace / "a.json").empty());
  CHECK(writeCode(cache, workspace / ".nodetool" / "x.json") == "EACCES");
  for (int round = 0; round < 3; ++round) {
    dynamic->replace(round == 1 ? std::vector<fs::path>{} : std::vector<fs::path>{project});
    CHECK(writeCode(cache, workspace / ".nodetool" / "x.json") == "EACCES");
    CHECK(writeCode(cache, workspace / "a.json").empty());
  }
  // A dynamic folder is a project folder, which reserves nothing itself, as
  // a fixed write root does not.
  CHECK(writeCode(cache, project / "a.json").empty());
}

// replace on one thread against snapshot and the cache on others. Each reader
// must see a list that some replace installed, whole.
void threads() {
  const TempDir base("threads");
  const fs::path data = base.path / "data";
  std::vector<fs::path> folders;
  for (int i = 0; i < 4; ++i) {
    folders.push_back(base.path / ("p" + std::to_string(i)));
    fs::create_directories(folders.back());
  }
  fs::create_directories(data);

  auto dynamic = std::make_shared<FolderRoots>();
  const auto cache = writeCache({data.string()}, dynamic);
  std::atomic<bool> stop{false};
  std::atomic<int> torn{0};
  std::atomic<long> reads{0};

  std::vector<std::thread> readers;
  for (int t = 0; t < 4; ++t) {
    readers.emplace_back([&, t] {
      std::uint64_t last = 0;
      while (!stop.load()) {
        const auto snapshot = dynamic->snapshot();
        // Generation n holds n % 5 folders: a list never mixes two replaces.
        if (snapshot.folders->size() != snapshot.generation % 5) ++torn;
        if (snapshot.generation < last) ++torn;
        last = snapshot.generation;
        const auto roots = cache->current();
        if (roots->empty() || roots->size() > 5) ++torn;
        try {
          (void)gr::host::confine(*roots, "", (data / ("f" + std::to_string(t))).string(), Access::Write, "open");
        } catch (const FsError&) {
          ++torn;
        }
        ++reads;
      }
    });
  }
  std::uint64_t generation = 0;
  for (int i = 0; i < 2000; ++i) {
    const std::size_t count = (generation + 1) % 5;
    generation = dynamic->replace(std::vector<fs::path>(folders.begin(), folders.begin() + static_cast<long>(count)));
  }
  while (reads.load() < 200) std::this_thread::yield();
  stop.store(true);
  for (auto& reader : readers) reader.join();
  CHECK(generation == 2000);
  CHECK(torn.load() == 0);
  // The cache ends on the last set.
  CHECK(cache->current()->size() == 1 + generation % 5);
}

}  // namespace

int main(int argc, char** argv) {
  const std::string which = argc > 1 ? argv[1] : "all";
  if (which == "all" || which == "basic") basic();
  if (which == "all" || which == "confine") confineToTheCurrentSet();
  if (which == "all" || which == "reserved") reservedFolderStays();
  if (which == "all" || which == "threads") threads();
  // An audit that inspected nothing is not a pass.
  if (checks == 0) {
    std::fprintf(stderr, "unknown test case: %s\n", which.c_str());
    return 1;
  }
  std::fprintf(stderr, "%s: %d checks, %d failure(s)\n", which.c_str(), checks, failures);
  return failures == 0 ? 0 : 1;
}
