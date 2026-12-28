// Tests for the host capabilities (src/host/): what node code reaches through
// globalThis.__host, called from JavaScript as the guest calls it. Each
// capability is checked for its success path, refusal when the embedder
// granted nothing, and escapes: `..`, absolute paths, symlinks and hard
// links out of a granted directory.
#include "bound_run.h"
#include "host/assets.h"
#include "host/capabilities.h"
#include "host/context.h"
#include "host/http.h"
#include "js/engine.h"
#include "kernel/async_jobs.h"
#include "kernel/host_lanes.h"
#include "nodetool/kernels.h"
#include "sanitizer_build.h"

#include <arpa/inet.h>
#include <csignal>
#include <fcntl.h>
#include <netinet/in.h>
#include <nlohmann/json.hpp>
#include <poll.h>
#include <sys/socket.h>
#include <sys/wait.h>
#ifdef __APPLE__
#include <sys/sysctl.h>
#endif

#include <cerrno>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <atomic>
#include <barrier>
#include <fstream>
#include <limits>
#include <map>
#include <new>
#include <optional>
#include <stop_token>
#include <thread>
#include <functional>
#include <string>
#include <unistd.h>
#include <vector>

#ifdef GR_HAVE_CURL
namespace gr::host::detail {
std::optional<HttpResponse> fetchForTestWithReserver(const std::string& start, const HttpFetchPolicy& policy,
                                                     const std::stop_token& stop,
                                                     void (*reserver)(std::vector<uint8_t>&, std::size_t, uint64_t));
}  // namespace gr::host::detail
#endif

namespace {

// native-rules #14: file-scope mutable test counters
int failures = 0;
int checks = 0;

#define CHECK(cond)                                                    \
  do {                                                                 \
    ++checks;                                                          \
    if (!(cond)) {                                                     \
      ++failures;                                                      \
      std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__,      \
                   __LINE__, #cond);                                   \
    }                                                                  \
  } while (0)

namespace fs = std::filesystem;
namespace js = gr::js;

// A temporary directory tree, removed at the end of the test.
struct TempDir {
  fs::path root;
  TempDir() {
    std::string tmpl = (fs::temp_directory_path() / "gr-host-XXXXXX").string();
    // Canonical, so expected paths match the real paths the host returns when
    // the temporary directory sits below a symlink (/var on macOS).
    root = fs::canonical(fs::path(::mkdtemp(tmpl.data())));
  }
  ~TempDir() {
    std::error_code ec;
    fs::remove_all(root, ec);
  }
  std::string path(const std::string& rel) const { return (root / rel).string(); }
};

void writeText(const std::string& path, const std::string& text) {
  fs::create_directories(fs::path(path).parent_path());
  std::ofstream(path, std::ios::binary) << text;
}

std::string readText(const std::string& path) {
  std::ifstream in(path, std::ios::binary);
  return std::string(std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>());
}

// An engine with every capability installed as globalThis.__host.
std::unique_ptr<js::Engine> engineWith(const gr::HostOptions& options) {
  auto e = js::createQuickJsEngine();
  js::Value host = e->object();
  for (const auto& capability : gr::host::capabilities()) {
    js::Value object = e->object();
    capability.install(*e, object, options);
    e->set(host, capability.name, object);
  }
  e->set(e->global(), "__host", host);
  e->evaluateScript(
      "globalThis.attempt = (f) => { try { const r = f(); return r === undefined ? 'ok' : String(r); } "
      "catch (e) { return 'error: ' + e.message; } };"
      "globalThis.text = (b) => String.fromCharCode(...b);"
      "globalThis.bytes = (s) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));",
      "helpers.js");
  return e;
}

// Runs `body` as attempt(() => body) and returns its string.
std::string run(js::Engine& e, const std::string& body) {
  return e.toString(e.evaluateScript("attempt(() => " + body + ")", "test.js"));
}

std::string lit(const std::string& s) {  // a JavaScript string literal
  std::string out = "\"";
  for (char c : s) {
    if (c == '"' || c == '\\') out += '\\';
    out += c;
  }
  return out + "\"";
}

bool startsWith(const std::string& s, const std::string& prefix) { return s.rfind(prefix, 0) == 0; }

// --- files ------------------------------------------------------------------

void filesGrantNothingByDefault() {
  TempDir t;
  writeText(t.path("secret.txt"), "hidden");
  auto e = engineWith({});
  CHECK(run(*e, "__host.files.cwd()") == "");
  CHECK(startsWith(run(*e, "__host.files.readFile(" + lit(t.path("secret.txt")) + ")"), "error: EACCES"));
  CHECK(startsWith(run(*e, "__host.files.readFile('notes.txt')"), "error: EACCES"));
  CHECK(startsWith(run(*e, "__host.files.writeFile(" + lit(t.path("new.txt")) + ", bytes('x'), false)"),
                   "error: EACCES"));
  CHECK(!fs::exists(t.path("new.txt")));
}

void filesCreatePrivateTemporaryDirectories() {
  TempDir t;
  fs::create_directories(t.path("ws"));
  fs::create_directories(t.path("readonly"));
  gr::HostOptions options;
  options.workspaceDir = t.path("ws");
  options.readRoots.push_back(t.path("readonly"));
  auto engine = engineWith(options);
  const auto first = run(*engine, "__host.files.mkdtemp('clip-')");
  const auto second = run(*engine, "__host.files.mkdtemp('clip-')");
  CHECK(first != second);
  fs::create_symlink(t.path("outside"), t.path("ws/alias-XXXXXX"));
  const auto aliasPrefix = run(*engine, "__host.files.mkdtemp('alias-')");
  CHECK(startsWith(aliasPrefix, t.path("ws/alias-")));
  CHECK(fs::is_directory(aliasPrefix));
  CHECK(!fs::exists(t.path("outside")));
  const auto emptyPrefix = run(*engine, "__host.files.mkdtemp('')");
  CHECK(fs::path(emptyPrefix).parent_path() == fs::canonical(t.path("ws")));
  CHECK(fs::path(emptyPrefix).filename().string().size() == 6);
  CHECK(startsWith(first, t.path("ws/clip-")));
  CHECK(first.size() == t.path("ws/clip-").size() + 6);
  CHECK(fs::is_directory(first));
  if (fs::is_directory(first)) {
    const auto permissions = fs::status(first).permissions();
    CHECK((permissions & (fs::perms::group_all | fs::perms::others_all)) == fs::perms::none);
  }
  CHECK(startsWith(run(*engine, "__host.files.mkdtemp('../escape-')"), "error: EACCES"));
  CHECK(startsWith(run(*engine, "__host.files.mkdtemp(" + lit(t.path("readonly/clip-")) + ")"), "error: EACCES"));
  CHECK(startsWith(run(*engine, "__host.files.mkdtemp('missing/clip-')"), "error: ENOENT"));
  auto denied = engineWith({});
  CHECK(startsWith(run(*denied, "__host.files.mkdtemp(" + lit(t.path("no-grant-")) + ")"), "error: EACCES"));
}

void filesReadAndWriteInTheWorkspace() {
  TempDir t;
  fs::create_directories(t.path("ws"));
  gr::HostOptions o;
  o.workspaceDir = t.path("ws");
  auto e = engineWith(o);
  std::string ws = fs::canonical(t.path("ws")).string();
  CHECK(run(*e, "__host.files.cwd()") == ws);

  // A missing parent is ENOENT until mkdir creates it.
  CHECK(startsWith(run(*e, "__host.files.writeFile('out/a.txt', bytes('hi'), false)"), "error: ENOENT"));
  CHECK(run(*e, "__host.files.mkdir('out/deep', true)") == ws + "/out");
  CHECK(run(*e, "__host.files.writeFile('out/a.txt', bytes('hi'), false)") == "ok");
  CHECK(run(*e, "__host.files.writeFile('out/a.txt', bytes(' there'), true)") == "ok");
  CHECK(readText(t.path("ws/out/a.txt")) == "hi there");
  CHECK(run(*e, "text(__host.files.readFile('out/a.txt'))") == "hi there");
  CHECK(run(*e, "text(__host.files.readFile(" + lit(ws + "/out/a.txt") + "))") == "hi there");
  CHECK(run(*e, "__host.files.readdir('out')") == R"([["a.txt","file"],["deep","directory"]])");
  CHECK(run(*e, "JSON.parse(__host.files.stat('out/a.txt', true)).size") == "8");
  CHECK(startsWith(run(*e, "__host.files.readFile('out/missing.txt')"), "error: ENOENT: no such file or directory, open 'out/missing.txt'"));
  CHECK(startsWith(run(*e, "__host.files.readFile('out')"), "error: EISDIR"));
  CHECK(run(*e, "__host.files.copyFile('out/a.txt', 'out/b.txt')") == "ok");
  CHECK(run(*e, "__host.files.rename('out/b.txt', 'out/c.txt')") == "ok");
  CHECK(readText(t.path("ws/out/c.txt")) == "hi there" && !fs::exists(t.path("ws/out/b.txt")));
  CHECK(startsWith(run(*e, "__host.files.rm('out', false, false)"), "error: EISDIR"));
  CHECK(run(*e, "__host.files.rm('out', true, false)") == "ok");
  CHECK(!fs::exists(t.path("ws/out")));
  CHECK(run(*e, "__host.files.rm('gone', false, true)") == "ok");
  // The workspace itself cannot be removed.
  CHECK(startsWith(run(*e, "__host.files.rm('.', true, false)"), "error: EACCES"));
  CHECK(fs::exists(t.path("ws")));
  CHECK(startsWith(run(*e, "__host.files.readFile('a\\u0000b')"), "error: EINVAL"));
}

void filesRefuseEscapes() {
  TempDir t;
  fs::create_directories(t.path("ws/sub"));
  writeText(t.path("outside.txt"), "outside");
  writeText(t.path("ws/inside.txt"), "inside");
  fs::create_directories(t.path("elsewhere"));
  gr::HostOptions o;
  o.workspaceDir = t.path("ws");
  auto e = engineWith(o);

  // `..` and absolute paths out of the workspace.
  CHECK(startsWith(run(*e, "__host.files.readFile('../outside.txt')"), "error: EACCES"));
  CHECK(startsWith(run(*e, "__host.files.readFile('sub/../../outside.txt')"), "error: EACCES"));
  CHECK(startsWith(run(*e, "__host.files.readFile(" + lit(t.path("outside.txt")) + ")"), "error: EACCES"));
  CHECK(startsWith(run(*e, "__host.files.readFile(" + lit(t.path("ws/../outside.txt")) + ")"), "error: EACCES"));
  CHECK(startsWith(run(*e, "__host.files.readFile('/etc/passwd')"), "error: EACCES"));
  CHECK(startsWith(run(*e, "__host.files.writeFile('../written.txt', bytes('x'), false)"), "error: EACCES"));
  CHECK(!fs::exists(t.path("written.txt")));
  CHECK(startsWith(run(*e, "__host.files.mkdir('../made', true)"), "error: EACCES"));
  CHECK(!fs::exists(t.path("made")));
  // `..` that stays inside is fine.
  CHECK(run(*e, "text(__host.files.readFile('sub/../inside.txt'))") == "inside");

  // A symlink to a file outside, to a directory outside, and a dangling one.
  fs::create_symlink(t.path("outside.txt"), t.path("ws/link.txt"));
  fs::create_directory_symlink(t.path("elsewhere"), t.path("ws/door"));
  fs::create_symlink(t.path("elsewhere/new.txt"), t.path("ws/dangling.txt"));
  CHECK(startsWith(run(*e, "__host.files.readFile('link.txt')"), "error: EACCES"));
  CHECK(startsWith(run(*e, "__host.files.stat('link.txt', true)"), "error: EACCES"));
  CHECK(startsWith(run(*e, "__host.files.writeFile('door/x.txt', bytes('x'), false)"), "error: EACCES"));
  CHECK(startsWith(run(*e, "__host.files.writeFile('dangling.txt', bytes('x'), false)"), "error: EACCES"));
  CHECK(startsWith(run(*e, "__host.files.readdir('door')"), "error: EACCES"));
  CHECK(fs::is_empty(t.path("elsewhere")));
  CHECK(readText(t.path("outside.txt")) == "outside");
  // A symlink that stays inside the workspace is followed.
  fs::create_symlink(t.path("ws/inside.txt"), t.path("ws/alias.txt"));
  CHECK(run(*e, "text(__host.files.readFile('alias.txt'))") == "inside");
  // A hard link can alias a file outside: refused.
  fs::create_hard_link(t.path("outside.txt"), t.path("ws/hard.txt"));
  CHECK(startsWith(run(*e, "__host.files.readFile('hard.txt')"), "error: EACCES"));
}

// A project folder keeps NodeTool's own files in .nodetool/ (docs/workspaces.md).
// Any path segment with that exact name, in any case, is refused, as
// packages/runtime-core/src/workspace.ts isReservedWorkspaceKey refuses it.
void filesRefuseTheReservedFolder() {
  TempDir t;
  writeText(t.path("ws/.nodetool/state.json"), "{}");
  writeText(t.path("ws/sub/.NodeTool/x.txt"), "nested");
  writeText(t.path("ws/.nodetool.md"), "notes");
  writeText(t.path("ws/.nodetool-old/x.txt"), "old");
  gr::HostOptions o;
  o.workspaceDir = t.path("ws");
  // A read root above the workspace must not open a way around the guard.
  o.readRoots = {t.root.string()};
  auto e = engineWith(o);
  const std::string ws = fs::canonical(t.path("ws")).string();
  const auto refused = [](const std::string& result) {
    return startsWith(result, "error: EACCES") &&
           result.find("NodeTool reserves .nodetool/ for its own files") != std::string::npos;
  };

  CHECK(refused(run(*e, "__host.files.readFile('.nodetool/state.json')")));
  CHECK(refused(run(*e, "__host.files.readFile(" + lit(ws + "/.nodetool/state.json") + ")")));
  CHECK(refused(run(*e, "__host.files.readFile('sub/../.nodetool/state.json')")));
  CHECK(refused(run(*e, "__host.files.readFile('sub/.NodeTool/x.txt')")));
  CHECK(refused(run(*e, "__host.files.readFile('.NODETOOL/state.json')")));
  CHECK(refused(run(*e, "__host.files.stat('.nodetool', true)")));
  CHECK(refused(run(*e, "__host.files.stat('.nodetool', false)")));
  CHECK(refused(run(*e, "__host.files.readdir('.nodetool')")));
  CHECK(refused(run(*e, "__host.files.realpath('.nodetool')")));
  CHECK(refused(run(*e, "__host.files.writeFile('.nodetool/state.json', bytes('x'), false)")));
  CHECK(refused(run(*e, "__host.files.writeFile('.nodetool/new.txt', bytes('x'), false)")));
  CHECK(refused(run(*e, "__host.files.mkdir('made/.nodetool/deep', true)")));
  CHECK(refused(run(*e, "__host.files.mkdtemp('.nodetool/tmp-')")));
  CHECK(refused(run(*e, "__host.files.rm('.nodetool', true, false)")));
  CHECK(refused(run(*e, "__host.files.rm('.nodetool/state.json', false, true)")));
  CHECK(refused(run(*e, "__host.files.rmdir('.nodetool')")));
  CHECK(refused(run(*e, "__host.files.rename('.nodetool', 'moved')")));
  CHECK(refused(run(*e, "__host.files.rename('.nodetool.md', '.nodetool/notes.md')")));
  CHECK(refused(run(*e, "__host.files.copyFile('.nodetool/state.json', 'copy.json')")));
  CHECK(refused(run(*e, "__host.files.copyFile('.nodetool.md', '.nodetool/copy.md')")));
  CHECK(readText(t.path("ws/.nodetool/state.json")) == "{}");
  CHECK(!fs::exists(t.path("ws/.nodetool/new.txt")) && !fs::exists(t.path("ws/made")));
  CHECK(!fs::exists(t.path("ws/moved")) && !fs::exists(t.path("ws/copy.json")));
  CHECK(fs::exists(t.path("ws/.nodetool.md")));

  // A symlink inside the workspace that leads into the folder is refused too.
  fs::create_directory_symlink(t.path("ws/.nodetool"), t.path("ws/alias"));
  CHECK(refused(run(*e, "__host.files.readFile('alias/state.json')")));
  CHECK(refused(run(*e, "__host.files.writeFile('alias/new.txt', bytes('x'), false)")));
  CHECK(!fs::exists(t.path("ws/.nodetool/new.txt")));

  // Only the exact name is reserved.
  CHECK(run(*e, "text(__host.files.readFile('.nodetool.md'))") == "notes");
  CHECK(run(*e, "text(__host.files.readFile('.nodetool-old/x.txt'))") == "old");
  CHECK(run(*e, "__host.files.writeFile('fox.nodetool', bytes('x'), false)") == "ok");
  CHECK(run(*e, "__host.files.mkdir('.nodetools/a', true)") == ws + "/.nodetools");
  // A .nodetool folder outside the workspace is not the workspace's.
  writeText(t.path(".nodetool/outside.txt"), "outside");
  CHECK(run(*e, "text(__host.files.readFile(" + lit(t.path(".nodetool/outside.txt")) + "))") == "outside");
}

// A Personal workspace can hold the folder of another project, marked by its
// .nodetool/ directory. A recursive removal or a rename of a directory with
// such a folder or a reserved directory anywhere below it is refused before
// anything changes, as StorageWorkspace.move refuses it ("holds").
void filesRefuseTreesThatHoldReservedFolders() {
  TempDir t;
  writeText(t.path("ws/projects/Film/.nodetool/project.json"), "{}");
  writeText(t.path("ws/projects/Film/footage.mov"), "frames");
  writeText(t.path("ws/projects/Aaa/a.txt"), "a");
  writeText(t.path("ws/projects/Zzz/z.txt"), "z");
  writeText(t.path("ws/legacy/deep/.NodeTool/x.txt"), "x");
  writeText(t.path("ws/loose/b.txt"), "b");
  gr::HostOptions o;
  o.workspaceDir = t.path("ws");
  auto e = engineWith(o);
  const auto refused = [](const std::string& result) {
    return startsWith(result, "error: EACCES") && result.find(".nodetool/") != std::string::npos;
  };
  const auto untouched = [&] {
    return readText(t.path("ws/projects/Film/.nodetool/project.json")) == "{}" &&
           readText(t.path("ws/projects/Film/footage.mov")) == "frames" &&
           readText(t.path("ws/projects/Aaa/a.txt")) == "a" && readText(t.path("ws/projects/Zzz/z.txt")) == "z" &&
           readText(t.path("ws/legacy/deep/.NodeTool/x.txt")) == "x";
  };

  CHECK(refused(run(*e, "__host.files.rm('projects', true, false)")));
  CHECK(refused(run(*e, "__host.files.rm('projects', true, true)")));
  CHECK(refused(run(*e, "__host.files.rm('projects/Film', true, false)")));
  CHECK(refused(run(*e, "__host.files.rm('legacy', true, false)")));
  CHECK(untouched());
  CHECK(refused(run(*e, "__host.files.rename('projects', 'moved')")));
  CHECK(refused(run(*e, "__host.files.rename('projects/Film', 'Film')")));
  CHECK(refused(run(*e, "__host.files.rename('legacy', 'moved')")));
  CHECK(untouched());
  CHECK(!fs::exists(t.path("ws/moved")) && !fs::exists(t.path("ws/Film")));

  // A tree with no such directory below it is removed and renamed as before.
  CHECK(run(*e, "__host.files.rename('projects/Zzz', 'zzz')") == "ok");
  CHECK(readText(t.path("ws/zzz/z.txt")) == "z");
  CHECK(run(*e, "__host.files.rm('projects/Aaa', true, false)") == "ok");
  CHECK(run(*e, "__host.files.rm('loose', true, false)") == "ok");
  CHECK(!fs::exists(t.path("ws/projects/Aaa")) && !fs::exists(t.path("ws/loose")));
  CHECK(fs::exists(t.path("ws/projects/Film/footage.mov")));

  // ASTRA-R3-GR-13: __host.files.isNestedFolder answers whether a granted
  // directory contains a `.nodetool` subdirectory without violating the
  // reserved-directory policy on ordinary files or absent output paths.
  writeText(t.path("ws/ordinary.txt"), "hello");
  CHECK(run(*e, "String(__host.files.isNestedFolder('ordinary.txt'))") == "false");
  CHECK(run(*e, "String(__host.files.isNestedFolder('absent-output.png'))") == "false");
  CHECK(run(*e, "String(__host.files.isNestedFolder('absent-dir/out.png'))") == "false");
  CHECK(run(*e, "String(__host.files.isNestedFolder('zzz'))") == "false");
  CHECK(run(*e, "String(__host.files.isNestedFolder('projects/Film'))") == "true");
  CHECK(run(*e, "String(__host.files.isNestedFolder('legacy/deep'))") == "true");
  CHECK(refused(run(*e, "__host.files.isNestedFolder('projects/Film/.nodetool')")));
  CHECK(startsWith(run(*e, "__host.files.isNestedFolder('../outside')"), "error: EACCES"));
}

void filesReadRootsAreReadOnly() {
  TempDir t;
  writeText(t.path("library/a.txt"), "shelf");
  gr::HostOptions o;
  o.readRoots = {t.path("library")};
  auto e = engineWith(o);
  CHECK(run(*e, "text(__host.files.readFile(" + lit(t.path("library/a.txt")) + "))") == "shelf");
  CHECK(startsWith(run(*e, "__host.files.writeFile(" + lit(t.path("library/b.txt")) + ", bytes('x'), false)"),
                   "error: EACCES"));
  CHECK(startsWith(run(*e, "__host.files.rm(" + lit(t.path("library/a.txt")) + ", false, false)"), "error: EACCES"));
  CHECK(!fs::exists(t.path("library/b.txt")) && fs::exists(t.path("library/a.txt")));
  // Without a workspace there is no directory for relative paths.
  CHECK(startsWith(run(*e, "__host.files.readFile('a.txt')"), "error: EACCES"));
}

// A write refuses a hard-linked file before it truncates it, and unlink,
// rmdir, rm and rename act on a symlink itself, never on what it points at.
void filesActOnLinksThemselves() {
  TempDir t;
  writeText(t.path("ws/target.txt"), "target");
  writeText(t.path("ws/dir/kept.txt"), "kept");
  writeText(t.path("ws/shared.txt"), "shared");
  fs::create_directories(t.path("db"));
  gr::HostOptions o;
  o.workspaceDir = t.path("ws");
  o.sqliteDirectory = t.path("db");
  auto e = engineWith(o);

  // writeFile on a file with a second hard link fails and keeps its content.
  fs::create_hard_link(t.path("ws/shared.txt"), t.path("ws/shared-link.txt"));
  const auto hardLinked = run(*e, "__host.files.writeFile('shared.txt', bytes('new'), false)");
  CHECK(startsWith(hardLinked, "error: EACCES") && hardLinked.find("hard-linked file") != std::string::npos);
  CHECK(readText(t.path("ws/shared.txt")) == "shared");
  CHECK(startsWith(run(*e, "__host.files.writeFile('shared.txt', bytes('new'), true)"), "error: EACCES"));
  CHECK(readText(t.path("ws/shared.txt")) == "shared");
  // A plain file is still replaced, appended to and created exclusively.
  writeText(t.path("ws/plain.txt"), "a much longer original text");
  CHECK(run(*e, "__host.files.writeFile('plain.txt', bytes('short'), false)") == "ok");
  CHECK(readText(t.path("ws/plain.txt")) == "short");
  CHECK(run(*e, "__host.files.writeFile('plain.txt', bytes('+'), true)") == "ok");
  CHECK(readText(t.path("ws/plain.txt")) == "short+");
  CHECK(startsWith(run(*e, "__host.files.writeFile('plain.txt', bytes('x'), false, true)"), "error: EEXIST"));
  CHECK(readText(t.path("ws/plain.txt")) == "short+");

  // unlink removes the link, not its target.
  fs::create_symlink(t.path("ws/target.txt"), t.path("ws/file-link"));
  CHECK(run(*e, "__host.files.unlink('file-link')") == "ok");
  CHECK(!fs::is_symlink(t.path("ws/file-link")) && readText(t.path("ws/target.txt")) == "target");
  // A dangling link can be unlinked too.
  fs::create_symlink(t.path("ws/missing.txt"), t.path("ws/dangling"));
  CHECK(run(*e, "__host.files.unlink('dangling')") == "ok");
  CHECK(!fs::is_symlink(t.path("ws/dangling")));

  // rmdir of a symlink to a directory leaves the directory.
  fs::create_directory_symlink(t.path("ws/dir"), t.path("ws/dir-link"));
  CHECK(startsWith(run(*e, "__host.files.rmdir('dir-link')"), "error: ENOTDIR"));
  CHECK(fs::is_directory(t.path("ws/dir")) && readText(t.path("ws/dir/kept.txt")) == "kept");
  // rm of the same link removes the link and leaves the tree.
  CHECK(run(*e, "__host.files.rm('dir-link', true, false)") == "ok");
  CHECK(!fs::is_symlink(t.path("ws/dir-link")) && readText(t.path("ws/dir/kept.txt")) == "kept");

  // rename moves the link, not its target.
  fs::create_symlink(t.path("ws/target.txt"), t.path("ws/link-a"));
  CHECK(run(*e, "__host.files.rename('link-a', 'link-b')") == "ok");
  CHECK(!fs::is_symlink(t.path("ws/link-a")) && fs::is_symlink(t.path("ws/link-b")));
  CHECK(fs::read_symlink(t.path("ws/link-b")) == fs::path(t.path("ws/target.txt")));
  CHECK(readText(t.path("ws/target.txt")) == "target");
  // A link at the destination is replaced, not written through.
  writeText(t.path("ws/incoming.txt"), "incoming");
  CHECK(run(*e, "__host.files.rename('incoming.txt', 'link-b')") == "ok");
  CHECK(!fs::is_symlink(t.path("ws/link-b")) && readText(t.path("ws/link-b")) == "incoming");
  CHECK(readText(t.path("ws/target.txt")) == "target");

  // A granted root cannot be renamed, nor replaced by a rename.
  const std::string db = fs::canonical(t.path("db")).string();
  const std::string ws = fs::canonical(t.path("ws")).string();
  CHECK(startsWith(run(*e, "__host.files.rename(" + lit(db) + ", 'moved-db')"), "error: EACCES"));
  CHECK(startsWith(run(*e, "__host.files.rename('.', " + lit(db + "/moved-ws") + ")"), "error: EACCES"));
  fs::create_directories(t.path("ws/empty"));
  CHECK(startsWith(run(*e, "__host.files.rename('empty', " + lit(db) + ")"), "error: EACCES"));
  CHECK(fs::is_directory(db) && fs::is_directory(ws) && !fs::exists(t.path("ws/moved-db")));
  CHECK(startsWith(run(*e, "__host.files.rmdir(" + lit(db) + ")"), "error: EACCES"));
  CHECK(startsWith(run(*e, "__host.files.unlink('..')"), "error: EACCES"));
  CHECK(startsWith(run(*e, "__host.files.unlink('dir/..')"), "error: EACCES"));
  CHECK(startsWith(run(*e, "__host.files.rmdir('dir/.')"), "error: EINVAL"));
  CHECK(fs::is_directory(t.path("ws/dir")));

  // Plain files and directories behave as before.
  CHECK(run(*e, "__host.files.rename('plain.txt', 'dir/plain.txt')") == "ok");
  CHECK(readText(t.path("ws/dir/plain.txt")) == "short+");
  CHECK(run(*e, "__host.files.rename('dir/plain.txt', " + lit(db + "/plain.txt") + ")") == "ok");
  CHECK(readText(t.path("db/plain.txt")) == "short+");
  CHECK(run(*e, "__host.files.unlink(" + lit(db + "/plain.txt") + ")") == "ok");
  CHECK(!fs::exists(t.path("db/plain.txt")));
  CHECK(startsWith(run(*e, "__host.files.unlink('plain.txt')"), "error: ENOENT"));
  CHECK(startsWith(run(*e, "__host.files.unlink('dir')"), "error: E"));
  CHECK(startsWith(run(*e, "__host.files.rmdir('dir')"), "error: ENOTEMPTY"));
  CHECK(run(*e, "__host.files.rmdir('empty')") == "ok");
  CHECK(!fs::exists(t.path("ws/empty")));
  CHECK(startsWith(run(*e, "__host.files.rmdir('nope/deeper')"), "error: ENOENT"));
}

void filesAcceptTheRootAsNamed() {
  // The workspace named through a symlink: paths under either spelling work.
  TempDir t;
  fs::create_directories(t.path("real"));
  fs::create_directory_symlink(t.path("real"), t.path("named"));
  gr::HostOptions o;
  o.workspaceDir = t.path("named");
  auto e = engineWith(o);
  CHECK(run(*e, "__host.files.writeFile(" + lit(t.path("named/a.txt")) + ", bytes('x'), false)") == "ok");
  CHECK(readText(t.path("real/a.txt")) == "x");
}

void filesAllowOnlyTheGrantedSqliteDirectory() {
  TempDir t;
  fs::create_directories(t.path("db"));
  fs::create_directories(t.path("ws"));
  gr::HostOptions o;
  o.sqliteDirectory = t.path("db");
  auto e = engineWith(o);
  CHECK(run(*e, "__host.files.cwd()") == "");
  CHECK(run(*e, "__host.files.mkdir(" + lit(t.path("db/vectors")) + ", true)") == t.path("db/vectors"));
  CHECK(run(*e, "__host.files.writeFile(" + lit(t.path("db/vectors/a")) + ", bytes('x'), false)") == "ok");
  CHECK(startsWith(run(*e, "__host.files.mkdir(" + lit(t.path("db/../escape")) + ", true)"), "error: EACCES"));
  fs::create_directory_symlink(t.path("ws"), t.path("db/link"));
  CHECK(startsWith(run(*e, "__host.files.writeFile(" + lit(t.path("db/link/a")) + ", bytes('x'), false)"), "error: EACCES"));
  o.workspaceDir = t.path("ws");
  e = engineWith(o);
  CHECK(run(*e, "__host.files.cwd()") == t.path("ws"));
  CHECK(run(*e, "__host.files.writeFile('relative', bytes('x'), false)") == "ok");
  CHECK(fs::exists(t.path("ws/relative")) && !fs::exists(t.path("db/relative")));
}

// --- assets -----------------------------------------------------------------

void assetsGrantNothingByDefault() {
  auto e = engineWith({});
  CHECK(run(*e, "__host.assets.available()") == "false");
  CHECK(startsWith(run(*e, "__host.assets.read('a.png')"), "error: EACCES"));
  CHECK(run(*e, "__host.assets.list('')") == "[]");
}

void assetsStoreAndRefuseEscapes() {
  TempDir t;
  fs::create_directories(t.path("assets"));
  writeText(t.path("outside.png"), "outside");
  gr::HostOptions o;
  o.assetDir = t.path("assets");
  auto e = engineWith(o);
  CHECK(run(*e, "__host.assets.available()") == "true");
  CHECK(run(*e, "__host.assets.write('default/abc.png', bytes('png'))") == "ok");
  CHECK(readText(t.path("assets/default/abc.png")) == "png");
  CHECK(run(*e, "text(__host.assets.read('default/abc.png'))") == "png");
  CHECK(run(*e, "__host.assets.read('default/none.png')") == "null");
  CHECK(run(*e, "JSON.parse(__host.assets.list('')).map((x) => x.key).join()") == "default/abc.png");
  CHECK(run(*e, "JSON.parse(__host.assets.stat('default/abc.png')).size") == "3");
  CHECK(run(*e, "__host.assets.remove('default/abc.png')") == "true");
  CHECK(run(*e, "__host.assets.remove('default/abc.png')") == "false");

  CHECK(startsWith(run(*e, "__host.assets.read('../outside.png')"), "error: Invalid storage key"));
  CHECK(startsWith(run(*e, "__host.assets.read(" + lit(t.path("outside.png")) + ")"), "error: Invalid storage key"));
  CHECK(startsWith(run(*e, "__host.assets.write('a/../../x.png', bytes('x'))"), "error: Invalid storage key"));
  fs::create_symlink(t.path("outside.png"), t.path("assets/link.png"));
  CHECK(startsWith(run(*e, "__host.assets.read('link.png')"), "error: EACCES"));
  fs::create_directory_symlink(t.path(""), t.path("assets/up"));
  CHECK(startsWith(run(*e, "__host.assets.read('up/outside.png')"), "error: EACCES"));
  CHECK(startsWith(run(*e, "__host.assets.write('up/new.png', bytes('x'))"), "error: EACCES"));
  CHECK(!fs::exists(t.path("new.png")));
  CHECK(run(*e, "JSON.parse(__host.assets.list('')).length") == "0");  // symlinks are not listed
}

// Concurrent writes to one key each use their own exclusive temporary file.
// Writers start each round together at a barrier while a reader reads the
// destination throughout: every read must be one complete payload. A
// synchronous write never waits for another one on the same key: one that
// finds the key busy fails at once with EBUSY.
void assetsConcurrentWritesStayWhole() {
  TempDir t;
  fs::create_directories(t.path("assets"));
  gr::HostOptions o;
  o.assetDir = t.path("assets");
  constexpr int threads = 6;
  constexpr int rounds = 60;
  constexpr size_t size = 256 * 1024;
  const std::string dest = t.path("assets/default/same.bin");
  {
    auto seed = engineWith(o);
    CHECK(run(*seed, "__host.assets.write('default/same.bin', new Uint8Array(" + std::to_string(size) + ").fill(65))") == "ok");
  }
  std::atomic<int> errors{0};
  std::atomic<int> busy{0};
  std::atomic<int> written{0};
  std::atomic<int> badReads{0};
  std::atomic<int> reads{0};
  std::atomic<bool> done{false};
  std::barrier sync(threads);
  std::thread reader([&] {
    while (!done) {
      if (!fs::exists(dest)) continue;  // absent is acceptable, partial is not
      const std::string bytes = readText(dest);
      ++reads;
      bool whole = bytes.size() == size;
      for (char c : bytes) whole = whole && c == bytes[0] && c >= 'A' && c < 'A' + threads;
      if (!whole) ++badReads;
    }
  });
  std::vector<std::thread> workers;
  for (int i = 0; i < threads; ++i) {
    workers.emplace_back([&, i] {
      auto e = engineWith(o);
      const std::string script = "__host.assets.write('default/same.bin', new Uint8Array(" + std::to_string(size) +
                                 ").fill(" + std::to_string(65 + i) + "))";
      for (int round = 0; round < rounds; ++round) {
        sync.arrive_and_wait();
        const std::string result = run(*e, script);
        if (result == "ok") {
          ++written;
        } else if (startsWith(result, "error: EBUSY")) {
          ++busy;
        } else {
          ++errors;
        }
      }
    });
  }
  for (auto& w : workers) w.join();
  done = true;
  reader.join();
  CHECK(errors == 0);
  CHECK(written > 0);
  CHECK(written + busy == threads * rounds);
  CHECK(reads > 0);
  CHECK(badReads == 0);
  const std::string final = readText(dest);
  CHECK(final.size() == size);
  CHECK(!final.empty() && final[0] >= 'A' && final[0] < 'A' + threads);
  size_t entries = 0;
  for (const auto& entry : fs::directory_iterator(t.path("assets/default"))) {
    ++entries;
    CHECK(entry.path().filename() == "same.bin");
  }
  CHECK(entries == 1);
}

// A temporary name that already exists forces a retry with the next name, and
// the write leaves the other file alone.
void assetsTempNameCollisionRetries() {
  TempDir t;
  fs::create_directories(t.path("assets/default"));
  gr::HostOptions o;
  o.assetDir = t.path("assets");
  auto e = engineWith(o);
  const auto next = gr::host::tempSequence().load();
  const std::string base = t.path("assets/default/c.bin.tmp-") + std::to_string(::getpid()) + "-";
  for (uint64_t k = next; k < next + 3; ++k) writeText(base + std::to_string(k), "squatter");
  CHECK(run(*e, "__host.assets.write('default/c.bin', bytes('real'))") == "ok");
  CHECK(readText(t.path("assets/default/c.bin")) == "real");
  CHECK(gr::host::tempSequence().load() == next + 4);  // three collisions, then success
  for (uint64_t k = next; k < next + 3; ++k) CHECK(readText(base + std::to_string(k)) == "squatter");
  CHECK(!fs::exists(base + std::to_string(next + 3)));
  size_t entries = 0;
  for (const auto& entry : fs::directory_iterator(t.path("assets/default"))) { (void)entry; ++entries; }
  CHECK(entries == 4);  // c.bin and the three squatters
}

// A rename that fails removes the operation's own temporary file and nothing else.
void assetsFailedRenameCleansUp() {
  TempDir t;
  fs::create_directories(t.path("assets/default/blocked.bin"));  // a directory cannot be replaced by a file
  writeText(t.path("assets/default/blocked.bin/keep"), "x");
  writeText(t.path("assets/default/other.tmp-1-1"), "bystander");
  gr::HostOptions o;
  o.assetDir = t.path("assets");
  auto e = engineWith(o);
  CHECK(startsWith(run(*e, "__host.assets.write('default/blocked.bin', bytes('data'))"), "error: "));
  CHECK(fs::is_directory(t.path("assets/default/blocked.bin")));
  CHECK(readText(t.path("assets/default/other.tmp-1-1")) == "bystander");
  size_t entries = 0;
  for (const auto& entry : fs::directory_iterator(t.path("assets/default"))) { (void)entry; ++entries; }
  CHECK(entries == 2);  // blocked.bin and the bystander, no temp of ours
}

// --- package assets ---------------------------------------------------------

void packageAssetsFailWithoutADirectory() {
  auto e = engineWith({});
  CHECK(run(*e, "__host.packageAssets.available()") == "false");
  CHECK(run(*e, "__host.packageAssets.read('nodetool-base/voice.wav')") ==
        "error: package://nodetool-base/voice.wav: the native runner has no package assets directory (--package-assets)");
}

void packageAssetsReadAndRefuseEscapes() {
  TempDir t;
  writeText(t.path("pkg/nodetool-base/recipe-inputs/voice.wav"), "wav");
  writeText(t.path("outside.txt"), "outside");
  gr::HostOptions o;
  o.packageAssetsDir = t.path("pkg");
  auto e = engineWith(o);
  CHECK(run(*e, "__host.packageAssets.available()") == "true");
  CHECK(run(*e, "text(__host.packageAssets.read('nodetool-base/recipe-inputs/voice.wav'))") == "wav");
  CHECK(run(*e, "__host.packageAssets.read('nodetool-base/missing.wav')") == "null");
  CHECK(run(*e, "typeof __host.packageAssets.write") == "undefined");  // read-only

  CHECK(startsWith(run(*e, "__host.packageAssets.read('../outside.txt')"), "error: Invalid storage key"));
  CHECK(startsWith(run(*e, "__host.packageAssets.read('nodetool-base/../../outside.txt')"), "error: Invalid storage key"));
  CHECK(startsWith(run(*e, "__host.packageAssets.read(" + lit(t.path("outside.txt")) + ")"), "error: Invalid storage key"));
  fs::create_symlink(t.path("outside.txt"), t.path("pkg/nodetool-base/link.wav"));
  CHECK(startsWith(run(*e, "__host.packageAssets.read('nodetool-base/link.wav')"), "error: EACCES"));
}

void packageAssetsMediaCacheFallback() {
  TempDir t;
  const std::string shaDirect = std::string(64, 'a');
  const std::string shaCached = std::string(64, 'b');
  const std::string shaWrongSize = std::string(64, 'c');
  const std::string shaSymlink = std::string(64, 'd');
  writeText(t.path("pkg/nodetool-base/direct.png"), "direct-bytes");
  writeText(t.path("cache/" + shaDirect + ".png"), "stale-cache");
  writeText(t.path("cache/" + shaCached + ".png"), "cached-png");
  writeText(t.path("cache/" + shaWrongSize + ".png"), "short");
  writeText(t.path("outside.txt"), "secret");
  fs::create_symlink(t.path("outside.txt"), t.path("cache/" + shaSymlink + ".png"));
  writeText(t.path("pkg/nodetool-base.media.json"),
            "{\"version\":1,\"base\":\"https://media.nodetool.ai/base/\",\"files\":{"
            "\"direct.png\":{\"sha256\":\"" + shaDirect + "\",\"size\":11},"
            "\"sub/cached.PNG\":{\"sha256\":\"" + shaCached + "\",\"size\":10},"
            "\"wrong-size.png\":{\"sha256\":\"" + shaWrongSize + "\",\"size\":99},"
            "\"symlink.png\":{\"sha256\":\"" + shaSymlink + "\",\"size\":6},"
            "\"bad-hash.png\":{\"sha256\":\"../outside\",\"size\":6}"
            "}}");

  gr::HostOptions o;
  o.packageAssetsDir = t.path("pkg");
  o.packageMediaCacheDir = t.path("cache");
  auto e = engineWith(o);
  CHECK(run(*e, "text(__host.packageAssets.read('nodetool-base/direct.png'))") == "direct-bytes");
  CHECK(run(*e, "text(__host.packageAssets.read('nodetool-base/sub/cached.PNG'))") == "cached-png");
  CHECK(run(*e, "__host.packageAssets.read('nodetool-base/wrong-size.png')") == "null");
  CHECK(run(*e, "__host.packageAssets.read('nodetool-base/bad-hash.png')") == "null");
  CHECK(run(*e, "__host.packageAssets.read('nodetool-base/absent.png')") == "null");
  CHECK(startsWith(run(*e, "__host.packageAssets.read('nodetool-base/symlink.png')"), "error: EACCES"));

  // A symlinked manifest itself must be refused by noSymlinks confinement.
  fs::create_symlink(t.path("outside.txt"), t.path("pkg/evil.media.json"));
  CHECK(startsWith(run(*e, "__host.packageAssets.read('evil/item.png')"), "error: EACCES"));
}

// --- bundle assets ----------------------------------------------------------

void bundleAssetsReadAndRefuseEscapes() {
  TempDir t;
  writeText(t.path("guest.assets/fonts/a.ttf"), "ttf");
  writeText(t.path("outside.txt"), "outside");
  CHECK(gr::defaultBundleAssetsDir(t.path("guest.bin")) == t.path("guest.assets"));
  CHECK(gr::defaultBundleAssetsDir(t.path("guest.js")) == t.path("guest.assets"));
  {
    auto e = engineWith({});
    CHECK(run(*e, "__host.bundleAssets.available()") == "false");
    CHECK(startsWith(run(*e, "__host.bundleAssets.read('fonts/a.ttf')"), "error: bundle asset fonts/a.ttf: the native runner has no bundle assets directory"));
  }
  gr::HostOptions o;
  o.bundleAssetsDir = t.path("guest.assets");
  auto e = engineWith(o);
  CHECK(run(*e, "__host.bundleAssets.available()") == "true");
  CHECK(run(*e, "text(__host.bundleAssets.read('fonts/a.ttf'))") == "ttf");
  CHECK(run(*e, "__host.bundleAssets.readText('fonts/a.ttf')") == "ttf");
  CHECK(startsWith(run(*e, "__host.bundleAssets.read('fonts/missing.ttf')"), "error: bundle asset fonts/missing.ttf is missing"));
  CHECK(startsWith(run(*e, "__host.bundleAssets.read('../outside.txt')"), "error: Invalid storage key"));
}

// --- providers --------------------------------------------------------------

void fakeProvidersDropProviderGrants() {
  gr::HostOptions o;
  for (const char* name : {"provider:p:open", "prediction:p:text_to_image", "provider:p:jobs:start", "model:getJob"}) {
    o.context.operations[name] = [](const std::string&) { return std::string("null"); };
  }
  auto real = engineWith(o);
  CHECK(run(*real, "__host.providers.fake()") == "false");
  CHECK(run(*real, "__host.context.has('provider:p:open') && __host.context.has('prediction:p:text_to_image')") == "true");
  o.fakeProviders = true;
  auto e = engineWith(o);
  CHECK(run(*e, "__host.providers.fake()") == "true");
  CHECK(run(*e, "__host.context.has('provider:p:open')") == "false");
  CHECK(run(*e, "__host.context.has('prediction:p:text_to_image')") == "false");
  CHECK(run(*e, "__host.context.has('provider:p:jobs:start')") == "false");
  CHECK(run(*e, "__host.context.has('model:getJob')") == "true");  // other grants stay
}

// --- context call rules -----------------------------------------------------

std::string callContext(js::Engine& e, const std::string& op, const std::string& payload = "{}") {
  return run(e, "__host.context.call(" + lit(op) + ", " + lit(payload) + ")");
}

void contextCallRules() {
  auto echo = [](const std::string& in) { return in; };
  // Not granted.
  {
    gr::HostOptions o;
    o.context.operations["model:get"] = echo;
    auto e = engineWith(o);
    CHECK(callContext(*e, "model:get", "\"x\"") == "\"x\"");
    CHECK(callContext(*e, "model:other") == "error: ProcessingContext service 'model:other' is not granted");
  }
  // Cancellation before the call, and the cleanup exemption after it.
  {
    bool cancelled = false;
    int ran = 0;
    gr::HostOptions o;
    o.context.cancelled = [&] { return cancelled; };
    o.context.operations["model:get"] = [&](const std::string& in) { ++ran; return in; };
    o.context.operations["provider:p:close"] = [&](const std::string& in) { ++ran; return in; };
    auto e = engineWith(o);
    CHECK(callContext(*e, "model:get") == "{}");
    cancelled = true;
    CHECK(callContext(*e, "model:get") == "error: Run cancelled");
    CHECK(ran == 1);
    CHECK(callContext(*e, "provider:p:close") == "{}");
    CHECK(ran == 2);
  }
  // Cancellation during the call fails the response, except for cleanup.
  {
    bool cancelled = false;
    int ran = 0;
    gr::HostOptions o;
    o.context.cancelled = [&] { return cancelled; };
    o.context.operations["model:get"] = [&](const std::string& in) { ++ran; cancelled = true; return in; };
    o.context.operations["provider:p:close"] = [&](const std::string& in) { ++ran; cancelled = true; return in; };
    auto e = engineWith(o);
    CHECK(callContext(*e, "provider:p:close") == "{}");
    CHECK(ran == 1);
    CHECK(cancelled);
    cancelled = false;  // admission passes, the callback cancels, the response check fails
    CHECK(callContext(*e, "model:get") == "error: Run cancelled");
    CHECK(ran == 2);
    CHECK(cancelled);
  }
  // Order: grant, cancellation, count, payload conversion, size. A payload
  // object's toString() runs only after admission, and consumes a call even if it throws.
  {
    bool cancelled = false;
    gr::HostOptions o;
    o.context.maxCalls = 2;
    o.context.cancelled = [&] { return cancelled; };
    o.context.operations["model:get"] = [](const std::string& in) { return in; };
    auto e = engineWith(o);
    e->evaluateScript("globalThis.hits = 0; globalThis.p = { toString() { hits++; return '{}'; } };"
                      "globalThis.q = { toString() { hits++; throw new Error('boom'); } };", "payload.js");
    cancelled = true;
    CHECK(run(*e, "__host.context.call('model:get', p)") == "error: Run cancelled");
    CHECK(run(*e, "hits") == "0");  // cancelled: no payload code ran
    cancelled = false;
    CHECK(run(*e, "__host.context.call('model:get', q)") == "error: boom");  // consumed call 1
    CHECK(run(*e, "__host.context.call('model:get', p)") == "{}");           // call 2
    CHECK(run(*e, "hits") == "2");
    CHECK(run(*e, "__host.context.call('model:get', p)") == "error: Context call limit exceeded");
    CHECK(run(*e, "hits") == "2");  // exhausted: no payload code ran
    CHECK(run(*e, "__host.context.call('model:missing', q)") == "error: ProcessingContext service 'model:missing' is not granted");
    CHECK(run(*e, "hits") == "2");  // not granted: no payload code ran
  }
  // Call limit, with cleanup exempt from both counting and the limit.
  {
    gr::HostOptions o;
    o.context.maxCalls = 2;
    o.context.operations["model:get"] = echo;
    o.context.operations["provider:p:close"] = echo;
    auto e = engineWith(o);
    CHECK(callContext(*e, "provider:p:close") == "{}");
    CHECK(callContext(*e, "model:get") == "{}");
    CHECK(callContext(*e, "model:get") == "{}");
    CHECK(callContext(*e, "model:get") == "error: Context call limit exceeded");
    CHECK(callContext(*e, "provider:p:close") == "{}");
  }
  // Payload limits apply to every operation, cleanup included.
  {
    gr::HostOptions o;
    o.context.maxPayloadBytes = 8;
    o.context.operations["model:get"] = [](const std::string& in) { return in == "\"big\"" ? std::string(9, 'x') : in; };
    o.context.operations["provider:p:close"] = [](const std::string&) { return std::string(9, 'x'); };
    auto e = engineWith(o);
    CHECK(callContext(*e, "model:get", "12345678") == "12345678");
    CHECK(callContext(*e, "model:get", "123456789") == "error: Context request size limit exceeded");
    CHECK(callContext(*e, "model:get", "\"big\"") == "error: Context response size limit exceeded");
    CHECK(callContext(*e, "provider:p:close", "123456789") == "error: Context request size limit exceeded");
    CHECK(callContext(*e, "provider:p:close") == "error: Context response size limit exceeded");
  }
}

void contextRulesApplyToAnyTransport() {
  gr::host::ContextOptions options;
  options.maxCalls = 1;
  options.maxPayloadBytes = 4;
  bool cancelled = false;
  options.cancelled = [&] { return cancelled; };
  gr::host::ContextCallRules rules(options);
  CHECK(gr::host::ContextCallRules::isCleanup("provider:p:close"));
  CHECK(!gr::host::ContextCallRules::isCleanup("provider:p:open"));
  CHECK(!gr::host::ContextCallRules::isCleanup("model:close"));
  auto throws = [](auto&& fn) { try { fn(); } catch (const std::runtime_error&) { return true; } return false; };
  rules.admit("model:get");
  CHECK(throws([&] { rules.admit("model:get"); }));  // call limit
  rules.admit("provider:p:close");                   // exempt
  rules.checkRequestSize(4);
  CHECK(throws([&] { rules.checkRequestSize(5); }));
  rules.resetCalls();
  rules.admit("model:get");
  rules.checkResponse("model:get", 4);
  CHECK(throws([&] { rules.checkResponse("model:get", 5); }));
  cancelled = true;
  CHECK(throws([&] { rules.checkResponse("model:get", 0); }));
  rules.checkResponse("provider:p:close", 0);
  // The grant lookup works on any map type.
  std::map<std::string, int> other{{"a", 1}};
  CHECK(gr::host::ContextCallRules::grant(other, "a") == 1);
  CHECK(throws([&] { gr::host::ContextCallRules::grant(other, "b"); }));
}

void fakeModeFiltersAnyGrantMap() {
  std::map<std::string, int> grants{{"provider:p:open", 1}, {"prediction:p:x", 2}, {"model:getJob", 3}, {"tool:t", 4}};
  gr::host::dropProviderGrants(grants);
  CHECK(grants.size() == 2 && grants.contains("model:getJob") && grants.contains("tool:t"));
  gr::host::ContextOptions::Callback cb = [](const std::string& s) { return s; };
  std::map<std::string, gr::host::ContextOptions::Callback> callbacks{{"provider:p:close", cb}, {"x", cb}};
  gr::host::dropProviderGrants(callbacks);
  CHECK(callbacks.size() == 1 && callbacks.contains("x"));
}

// --- secrets ----------------------------------------------------------------

void secretsComeFromTheEmbedderOnly() {
  setenv("GR_TEST_SECRET", "from-env", 1);
  auto none = engineWith({});
  CHECK(run(*none, "__host.secrets.get('GR_TEST_SECRET')") == "null");
  gr::HostOptions o;
  o.secrets = {{"OPENAI_API_KEY", "sk-test"}};
  auto e = engineWith(o);
  CHECK(run(*e, "__host.secrets.get('OPENAI_API_KEY')") == "sk-test");
  CHECK(run(*e, "__host.secrets.get('GR_TEST_SECRET')") == "null");
}

// --- http -------------------------------------------------------------------

void httpIsOffByDefault() {
  auto e = engineWith({});
  CHECK(startsWith(run(*e, "__host.http.get('https://example.com/a.png')"), "error: fetching http(s) URLs is turned off"));
}

void httpPolicyMatchesSafeFetch() {
  using gr::host::isBlockedIpLiteral;
  using gr::host::isSafePublicHttpsUrl;
  for (const char* blocked : {"127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1",
                              "169.254.169.254", "100.64.0.1", "198.18.0.1", "0.0.0.0", "::1", "[::1]", "::",
                              "fc00::1", "fd12::1", "fe80::1%eth0", "::ffff:127.0.0.1", "::ffff:7f00:1",
                              "::7f00:1", "2002:7f00:1::", "64:ff9b::7f00:1", "64:ff9b::a00:1"}) {
    CHECK(isBlockedIpLiteral(blocked));
  }
  for (const char* open : {"8.8.8.8", "172.32.0.1", "2606:4700::1111", "example.com", "::ffff:808:808"}) {
    CHECK(!isBlockedIpLiteral(open));
  }
#ifdef GR_HAVE_CURL
  CHECK(isSafePublicHttpsUrl("https://example.com/a.png"));
  CHECK(isSafePublicHttpsUrl("https://8.8.8.8/x"));
  for (const char* refused : {"http://example.com/a.png", "ftp://example.com/a", "file:///etc/passwd",
                              "https://localhost/a", "https://localhost./a", "https://api.localhost/a",
                              "https://printer.local/a", "https://metadata.google.internal/a",
                              "https://127.0.0.1/a", "https://[::1]/a", "https://169.254.169.254/latest",
                              "https://[::ffff:127.0.0.1]/a", "https://10.0.0.1:8443/a", "not a url"}) {
    CHECK(!isSafePublicHttpsUrl(refused));
  }
  // With fetching on, refused URLs never open a connection.
  gr::HostOptions o;
  o.allowHttpFetch = true;
  auto e = engineWith(o);
  CHECK(startsWith(run(*e, "__host.http.get('http://example.com/a.png')"), "error: Refusing to fetch unsafe URL"));
  CHECK(startsWith(run(*e, "__host.http.get('https://127.0.0.1/a.png')"), "error: Refusing to fetch unsafe URL"));
  CHECK(startsWith(run(*e, "__host.http.get('https://[::ffff:10.0.0.1]/a')"), "error: Refusing to fetch unsafe URL"));
#endif
}

// The address table agrees with isBlockedIpLiteral in
// packages/runtime-core/src/safe-url.ts: both read the same fixture. Literals
// that inet_pton accepts are also checked as connection addresses.
void httpAddressTableMatchesTheSharedFixture() {
  std::ifstream in(GR_IP_LITERAL_FIXTURE);
  CHECK(in.good());
  if (!in.good()) return;
  auto fixture = nlohmann::json::parse(in);
  auto socketAllowed = [](const std::string& host) -> std::optional<bool> {
    sockaddr_in v4{};
    v4.sin_family = AF_INET;
    if (inet_pton(AF_INET, host.c_str(), &v4.sin_addr) == 1) {
      return gr::host::isPublicSocketAddress(reinterpret_cast<const sockaddr*>(&v4));
    }
    sockaddr_in6 v6{};
    v6.sin6_family = AF_INET6;
    if (inet_pton(AF_INET6, host.c_str(), &v6.sin6_addr) == 1) {
      return gr::host::isPublicSocketAddress(reinterpret_cast<const sockaddr*>(&v6));
    }
    return std::nullopt;
  };
  int listed = 0;
  for (const auto& [key, blocked] : {std::pair{"blocked", true}, std::pair{"allowed", false}}) {
    for (const auto& entry : fixture.at(key)) {
      const std::string host = entry.get<std::string>();
      ++listed;
      if (gr::host::isBlockedIpLiteral(host) != blocked) {
        std::fprintf(stderr, "address table: %s should be %s\n", host.c_str(), key);
        CHECK(false);
      }
      if (auto allowed = socketAllowed(host); allowed && *allowed == blocked) {
        std::fprintf(stderr, "socket address: %s should be %s\n", host.c_str(), key);
        CHECK(false);
      }
    }
  }
  CHECK(listed > 100);
}

#ifdef GR_HAVE_CURL
// A5a-1 & A5a-3: Streaming fetch populates HttpResponse::body directly and
// enforces maxBodyBytes on every hop, including discarded 3xx redirect bodies.
void httpStreamingAndRedirectBodyLimit() {
  // Single-owner RAII wrapper for a POSIX socket descriptor.
  // Thread affinity: one owning thread until moved.
  class ScopedSock {
  public:
    explicit ScopedSock(int fd = -1) noexcept : fd_(fd) {}
    ~ScopedSock() { reset(); }
    ScopedSock(const ScopedSock&) = delete;
    ScopedSock& operator=(const ScopedSock&) = delete;
    ScopedSock(ScopedSock&& other) noexcept : fd_(std::exchange(other.fd_, -1)) {}
    ScopedSock& operator=(ScopedSock&& other) noexcept {
      if (this != &other) {
        reset();
        fd_ = std::exchange(other.fd_, -1);
      }
      return *this;
    }
    int get() const noexcept { return fd_; }
    bool valid() const noexcept { return fd_ >= 0; }
    void reset() noexcept {
      if (fd_ >= 0) {
        (void)::close(fd_);
        fd_ = -1;
      }
    }

  private:
    int fd_ = -1;
  };

  // Shared between test thread and loopback server thread.
  // Thread affinity: thread-safe (atomics; listener fd read-only after listen()).
  struct ServerState {
    ScopedSock listener;
    std::atomic<int> targetHits{0};
    std::atomic<int> totalHits{0};

    static bool setNonBlocking(int fd) noexcept {
      const int flags = ::fcntl(fd, F_GETFL, 0);
      if (flags < 0) return false;
      const int updated = static_cast<int>(static_cast<unsigned int>(flags) | static_cast<unsigned int>(O_NONBLOCK));
      return ::fcntl(fd, F_SETFL, updated) == 0;
    }

    void serve(std::stop_token stop) {
      while (!stop.stop_requested()) {
        pollfd p{listener.get(), POLLIN, 0};
        if (::poll(&p, 1, 20) <= 0) continue;
        ScopedSock client(::accept(listener.get(), nullptr, nullptr));
        if (!client.valid()) continue;
        if (!setNonBlocking(client.get())) continue;
#ifdef SO_NOSIGPIPE
        const int on = 1;
        (void)::setsockopt(client.get(), SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof(on));
#endif
        std::string req;
        char buf[1024];
        const auto readDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
        while (!stop.stop_requested() && req.find("\r\n\r\n") == std::string::npos &&
               std::chrono::steady_clock::now() < readDeadline) {
          pollfd rp{client.get(), POLLIN, 0};
          const int pr = ::poll(&rp, 1, 20);
          if (pr == 0) continue;
          if (pr < 0) {
            if (errno == EINTR) continue;
            break;
          }
          const ssize_t n = ::recv(client.get(), buf, sizeof(buf), 0);
          if (n < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK)) continue;
          if (n <= 0) break;
          req.append(buf, static_cast<std::size_t>(n));
        }
        if (stop.stop_requested() || req.find("\r\n\r\n") == std::string::npos) {
          continue;
        }
        const auto sp1 = req.find(' ');
        const auto sp2 = sp1 == std::string::npos ? std::string::npos : req.find(' ', sp1 + 1);
        const std::string path =
            (sp1 != std::string::npos && sp2 != std::string::npos) ? req.substr(sp1 + 1, sp2 - sp1 - 1) : "";
        totalHits.fetch_add(1, std::memory_order_relaxed);
        std::string resp;
        if (path == "/redirect-big") {
          resp = "HTTP/1.1 302 Found\r\nLocation: /target\r\nContent-Length: 1024\r\nConnection: close\r\n\r\n" +
                 std::string(1024, 'R');
        } else if (path == "/redirect-small") {
          resp = "HTTP/1.1 302 Found\r\nLocation: /ok64\r\nContent-Length: 32\r\nConnection: close\r\n\r\n" +
                 std::string(32, 'r');
        } else if (path == "/ok64") {
          resp = "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 64\r\nConnection: close\r\n\r\n" +
                 std::string(64, 'A');
        } else if (path == "/target") {
          targetHits.fetch_add(1, std::memory_order_relaxed);
          resp = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok";
        } else if (path == "/chunked-384k") {
          resp = "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\n"
                 "Transfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
          constexpr std::size_t kChunk = std::size_t{16} * 1024U;
          const std::string chunkBody(kChunk, 'B');
          for (int i = 0; i < 24; ++i) {
            resp += "4000\r\n";
            resp += chunkBody;
            resp += "\r\n";
          }
          resp += "0\r\n\r\n";
        } else if (path == "/chunked-144k") {
          resp = "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\n"
                 "Transfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
          constexpr std::size_t kChunk = std::size_t{16} * 1024U;
          const std::string chunkBody(kChunk, 'C');
          for (int i = 0; i < 9; ++i) {
            resp += "4000\r\n";
            resp += chunkBody;
            resp += "\r\n";
          }
          resp += "0\r\n\r\n";
        } else {
          resp = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        }
#ifdef MSG_NOSIGNAL
        constexpr int kFlags = MSG_NOSIGNAL;
#else
        constexpr int kFlags = 0;
#endif
        std::size_t off = 0;
        const auto writeDeadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
        while (!stop.stop_requested() && off < resp.size() && std::chrono::steady_clock::now() < writeDeadline) {
          pollfd wp{client.get(), POLLOUT, 0};
          const int pw = ::poll(&wp, 1, 20);
          if (pw == 0) continue;
          if (pw < 0) {
            if (errno == EINTR) continue;
            break;
          }
          const ssize_t n = ::send(client.get(), resp.data() + off, resp.size() - off, kFlags);
          if (n < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK)) continue;
          if (n <= 0) break;
          off += static_cast<std::size_t>(n);
        }
      }
    }
  };

  auto state = std::make_shared<ServerState>();
  state->listener = ScopedSock(::socket(AF_INET, SOCK_STREAM, 0));
  CHECK(state->listener.valid());
  CHECK(ServerState::setNonBlocking(state->listener.get()));
  const int reuse = 1;
  (void)::setsockopt(state->listener.get(), SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof(reuse));
  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  CHECK(::bind(state->listener.get(), reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0);
  CHECK(::listen(state->listener.get(), 8) == 0);
  socklen_t len = sizeof(addr);
  CHECK(::getsockname(state->listener.get(), reinterpret_cast<sockaddr*>(&addr), &len) == 0);
  const std::string origin = "http://127.0.0.1:" + std::to_string(ntohs(addr.sin_port));

  std::jthread serverThread([state](std::stop_token stop) { state->serve(std::move(stop)); });

  const auto allowLoopbackUrl = [](const std::string& url) { return url.rfind("http://127.0.0.1:", 0) == 0; };
  const auto allowLoopbackAddr = [](const sockaddr* a) {
    return a != nullptr && a->sa_family == AF_INET &&
           ntohl(reinterpret_cast<const sockaddr_in*>(a)->sin_addr.s_addr) == INADDR_LOOPBACK;
  };
  const gr::host::HttpFetchPolicy policy{"http", allowLoopbackUrl, allowLoopbackAddr, 64};

  // 1) 302 with a 1024-byte body > 64 fails immediately without following /target.
  {
    auto job = gr::host::makeHttpGetJob(origin + "/redirect-big", policy);
    bool threwTooLarge = false;
    try {
      const auto outcome = job->run(std::stop_token{});
      CHECK(outcome.kind == nodetool::jobs::JobOutcome::Kind::Error);
      threwTooLarge = outcome.error.find("Response too large") != std::string::npos;
    } catch (const std::exception& ex) {
      threwTooLarge = std::string(ex.what()).find("Response too large") != std::string::npos;
    }
    CHECK(threwTooLarge);
    CHECK(state->targetHits.load() == 0);
    CHECK(state->totalHits.load() == 1);
  }

  // 2) 302 with 32-byte body redirecting to 200 with 64-byte body succeeds (per-hop reset + streaming).
  {
    auto job = gr::host::makeHttpGetJob(origin + "/redirect-small", policy);
    const auto outcome = job->run(std::stop_token{});
    CHECK(outcome.kind == nodetool::jobs::JobOutcome::Kind::Value);
    auto* resp = dynamic_cast<gr::host::HttpResponse*>(outcome.payload.get());
    CHECK(resp != nullptr);
    if (resp != nullptr) {
      CHECK(resp->status == 200);
      CHECK(resp->contentType == "text/plain");
      CHECK(resp->body.size() == 64U);
      CHECK(std::string(resp->body.begin(), resp->body.end()) == std::string(64U, 'A'));
    }
  }

  // 3) A5R-1: Chunked responses grow without unbounded geometric over-allocation
  //    and stay within JobCost's declared outputBytes + workspaceBytes.
  //    (Uses 384 KiB — exact non-power-of-two ratio of 384 MiB where vector::resize
  //    doubling would allocate 512 KiB and peak at 768 KiB.)
  {
    constexpr uint64_t kCap384K = uint64_t{384} * 1024U;
    const gr::host::HttpFetchPolicy policy384{"http", allowLoopbackUrl, allowLoopbackAddr, kCap384K};
    auto job = gr::host::makeHttpGetJob(origin + "/chunked-384k", policy384);
    const nodetool::jobs::JobCost cost = job->cost();
    CHECK(cost.outputBytes == kCap384K + (uint64_t{256} * 1024U));
    CHECK(cost.workspaceBytes == kCap384K / 2U);
    CHECK(cost.outputBytes + cost.workspaceBytes >= kCap384K + (kCap384K / 2U));

    const auto outcome = job->run(std::stop_token{});
    CHECK(outcome.kind == nodetool::jobs::JobOutcome::Kind::Value);
    auto* resp = dynamic_cast<gr::host::HttpResponse*>(outcome.payload.get());
    CHECK(resp != nullptr);
    if (resp != nullptr) {
      CHECK(resp->status == 200);
      CHECK(resp->body.size() == kCap384K);
      CHECK(resp->body.capacity() <= kCap384K);
      CHECK(resp->body.front() == static_cast<uint8_t>('B'));
      CHECK(resp->body.back() == static_cast<uint8_t>('B'));
    }
  }

  // 4) A5R-1: Default 512 MiB fetch cost accounts for workspace scratch while
  //    still fitting inside the default 1 GiB per-run admission budget.
  {
    auto defaultJob = gr::host::makeHttpGetJob("https://example.com/media.bin");
    const nodetool::jobs::JobCost defaultCost = defaultJob->cost();
    CHECK(defaultCost.outputBytes == gr::host::kMaxHttpBodyBytes + (uint64_t{256} * 1024U));
    CHECK(defaultCost.workspaceBytes == gr::host::kMaxHttpBodyBytes / 2U);
    CHECK(defaultCost.total() <= nodetool::jobs::kGiB);
  }

  // 5) A5R-5: uint64_t overflow in policy.maxBodyBytes + metadata/workspace is rejected.
  {
    for (const uint64_t badMax : {
             std::numeric_limits<uint64_t>::max(),
             std::numeric_limits<uint64_t>::max() - uint64_t{1024},
             std::numeric_limits<uint64_t>::max() - (uint64_t{256} * 1024U),
         }) {
      const gr::host::HttpFetchPolicy badPolicy{"http", allowLoopbackUrl, allowLoopbackAddr, badMax};
      auto badJob = gr::host::makeHttpGetJob(origin + "/ok64", badPolicy);
      bool threwAdmission = false;
      try {
        (void)badJob->cost();
      } catch (const nodetool::jobs::AdmissionError&) {
        threwAdmission = true;
      }
      CHECK(threwAdmission);
    }
  }

  // 6) A5R2-1: A 144 KiB chunked response under a 384 KiB cap retains 384 KiB
  //    capacity; JS adoption must charge the full retained capacity while
  //    exposing logical length 144 KiB, and resize must keep charge aligned
  //    with retained capacity.
  {
    constexpr uint64_t kCap384K = uint64_t{384} * 1024U;
    constexpr std::size_t kBody144K = std::size_t{144} * 1024U;
    const gr::host::HttpFetchPolicy policy384{"http", allowLoopbackUrl, allowLoopbackAddr, kCap384K};
    auto job = gr::host::makeHttpGetJob(origin + "/chunked-144k", policy384);
    const nodetool::jobs::JobCost cost = job->cost();

    auto ledger = std::make_shared<nodetool::jobs::AdmissionLedger>();
    auto runner = ledger->openRunner();
    auto runAccount = runner->openRun();
    nodetool::jobs::Reservation reservation(runAccount);
    CHECK(reservation.admit(cost, nodetool::jobs::Reservation::Order::Immediate) ==
          nodetool::jobs::Reservation::Admission::Admitted);

    const auto outcome = job->run(std::stop_token{});
    CHECK(outcome.kind == nodetool::jobs::JobOutcome::Kind::Value);
    auto* resp = dynamic_cast<gr::host::HttpResponse*>(outcome.payload.get());
    CHECK(resp != nullptr);
    if (resp != nullptr) {
      CHECK(resp->status == 200);
      CHECK(resp->body.size() == kBody144K);
      CHECK(resp->body.capacity() >= kBody144K);
      CHECK(resp->body.capacity() <= kCap384K);
      // A5R3-11: Do not assume libcurl always delivers exact 16 KiB chunks yielding
      // 384 KiB capacity; reserve to kCap384K if needed so the spare-capacity adoption
      // and in-capacity growth checks are deterministic across libcurl versions.
      if (resp->body.capacity() < kCap384K) {
        resp->body.reserve(kCap384K);
      }
      const std::size_t retainedCapacity = resp->body.capacity();
      CHECK(retainedCapacity >= kCap384K);

      auto engine = js::createQuickJsEngine();
      {
        gr::ResultConversion conversion(*engine, resp, reservation, runner);
        js::Value adopted = conversion.adoptBytes(std::move(resp->body));
        engine->set(engine->global(), "adoptedBody", std::move(adopted));
      }
      // Release job reservation; adopted ArrayBuffer still holds the retained capacity.
      reservation = nodetool::jobs::Reservation{};

      CHECK(engine->toString(engine->evaluateScript("String(adoptedBody.byteLength)", "a5r2-1.js")) ==
            std::to_string(kBody144K));
      CHECK(runner->usage().javaScriptBytes == retainedCapacity);
      CHECK(ledger->usage().javaScriptBytes == retainedCapacity);

      // Growing within retained capacity (144 KiB -> 160 KiB) must NOT drop the charge
      // below the still-retained backing buffer capacity.
      CHECK(engine->toString(engine->evaluateScript(
                "globalThis.grown = adoptedBody.buffer.transfer(160 * 1024); String(grown.byteLength)",
                "a5r2-1-grow.js")) == std::to_string(std::size_t{160} * 1024U));
      CHECK(runner->usage().javaScriptBytes >= retainedCapacity);

      // Shrinking (160 KiB -> 64 KiB) updates the charge to match the shrunk capacity.
      CHECK(engine->toString(engine->evaluateScript(
                "globalThis.shrunk = grown.transfer(64 * 1024); String(shrunk.byteLength)",
                "a5r2-1-shrink.js")) == std::to_string(std::size_t{64} * 1024U));
      CHECK(runner->usage().javaScriptBytes >= std::size_t{64} * 1024U);
      CHECK(runner->usage().javaScriptBytes <= retainedCapacity);

      // Dropping references and collecting garbage releases the JS charge completely.
      (void)engine->evaluateScript("adoptedBody = null; grown = null; shrunk = null;", "a5r2-1-drop.js");
      engine->collectGarbage();
      CHECK(runner->usage().javaScriptBytes == 0U);
      CHECK(ledger->usage().javaScriptBytes == 0U);
    }
  }

  // 6b) A5R3-1: Refused ChargedBytes::resize leaves the original QuickJS buffer
  //     pointer, contents, and ledger charge completely intact.
  {
    constexpr std::size_t kInitSize = std::size_t{64} * 1024U;
    constexpr uint64_t kTightJsCap = uint64_t{96} * 1024U;
    nodetool::jobs::ProcessLimits procLimits;
    procLimits.javaScriptBytes = kTightJsCap;
    nodetool::jobs::RunnerLimits runLimits;
    runLimits.javaScriptBytes = kTightJsCap;

    auto ledger = std::make_shared<nodetool::jobs::AdmissionLedger>(procLimits);
    auto runner = ledger->openRunner(runLimits);
    auto engine = js::createQuickJsEngine();

    std::vector<uint8_t> fixture(kInitSize);
    for (std::size_t i = 0; i < kInitSize; ++i) {
      fixture[i] = static_cast<uint8_t>((i * 131U + 17U) & 0xFFU);
    }
    fixture.shrink_to_fit();
    const std::size_t initialCap = fixture.capacity();
    CHECK(initialCap >= kInitSize);
    CHECK(initialCap <= kTightJsCap);

    nodetool::jobs::Reservation emptyReservation;
    gr::ResultConversion conversion(*engine, nullptr, emptyReservation, runner);
    js::Value adopted = conversion.adoptBytes(std::move(fixture));
    const std::span<const uint8_t> beforeView = engine->viewBytes(adopted);
    const uint8_t* const beforePtr = beforeView.data();
    CHECK(beforePtr != nullptr);
    CHECK(beforeView.size() == kInitSize);
    const uint64_t chargeBefore = runner->usage().javaScriptBytes;
    CHECK(chargeBefore == std::max<uint64_t>(initialCap, gr::ResultConversion::kAdoptMinimum));

    engine->set(engine->global(), "tightBuf", std::move(adopted));
    // Attempt a transfer larger than kTightJsCap (256 KiB > 96 KiB): QuickJS reports
    // allocation refusal as an uncatchable JS OOM (surfaced in C++ as js::JsError)
    // and must keep the original buffer attached, at the same address, with intact bytes.
    bool refused = false;
    try {
      (void)engine->evaluateScript("tightBuf.buffer.transfer(256 * 1024);", "a5r3-1-refused.js");
    } catch (const js::JsError&) {
      refused = true;
    }
    CHECK(refused);

    // Verify JS still reads the original buffer cleanly through its live pointer.
    const std::string afterJsRead = engine->toString(engine->evaluateScript(
        "String(tightBuf.byteLength) + ':' + tightBuf[0] + ':' + tightBuf[tightBuf.length - 1]",
        "a5r3-1-readback.js"));
    const std::string expectedRead =
        std::to_string(kInitSize) + ":" + std::to_string(static_cast<unsigned>(17U)) + ":" +
        std::to_string(static_cast<unsigned>(((kInitSize - 1U) * 131U + 17U) & 0xFFU));
    CHECK(afterJsRead == expectedRead);

    js::Value afterVal = engine->get(engine->global(), "tightBuf");
    CHECK(!engine->isDetached(afterVal));
    const std::span<const uint8_t> afterView = engine->viewBytes(afterVal);
    CHECK(afterView.data() == beforePtr);
    CHECK(afterView.size() == kInitSize);
    bool bytesIntact = true;
    for (std::size_t i = 0; i < kInitSize; ++i) {
      if (afterView[i] != static_cast<uint8_t>((i * 131U + 17U) & 0xFFU)) {
        bytesIntact = false;
        break;
      }
    }
    CHECK(bytesIntact);
    CHECK(runner->usage().javaScriptBytes == chargeBefore);
    CHECK(ledger->usage().javaScriptBytes == chargeBefore);

    (void)engine->evaluateScript("tightBuf = null;", "a5r3-1-drop.js");
    adopted = js::Value{};
    afterVal = js::Value{};
    engine->collectGarbage();
    CHECK(runner->usage().javaScriptBytes == 0U);
    CHECK(ledger->usage().javaScriptBytes == 0U);
  }

  // 7) A5R2-4: Allocation failure (std::bad_alloc) inside http.cpp's write sink
  //    is caught at the callback boundary (never crossing libcurl C frames) and
  //    re-reported cleanly on the calling thread after client shutdown.
  {
    const gr::host::HttpFetchPolicy policyAlloc{"http", allowLoopbackUrl, allowLoopbackAddr, 4096};
    auto failingReserver = [](std::vector<uint8_t>&, std::size_t, uint64_t) { throw std::bad_alloc(); };
    bool caughtBadAlloc = false;
    try {
      (void)gr::host::detail::fetchForTestWithReserver(origin + "/ok64", policyAlloc, std::stop_token{},
                                                       failingReserver);
    } catch (const std::bad_alloc&) {
      caughtBadAlloc = true;
    }
    CHECK(caughtBadAlloc);
  }

  serverThread.request_stop();
  serverThread.join();
}
#endif

}  // namespace

// --- kernels ----------------------------------------------------------------

// The kernels capability gives the bytes of a direct call of the C function.
void kernelsMatchTheCFunctions() {
  auto e = engineWith(gr::HostOptions{});
  const std::vector<uint8_t> image = {10, 40, 90, 255, 20, 50, 80, 128, 200, 0, 7, 0, 30, 30, 30, 9};
  std::vector<uint8_t> want(image.size());
  CHECK(nt_image_equalize(image.data(), want.data(), 2, 2) == NT_OK);
  std::string expected = "0:1:";
  for (size_t i = 0; i < want.size(); i++) expected += (i ? "," : "") + std::to_string(want[i]);
  CHECK(run(*e, "(() => { const o = []; const r = __host.kernels.call('nt_image_equalize', "
                "[new Uint8Array([10,40,90,255,20,50,80,128,200,0,7,0,30,30,30,9]), new Uint8Array(16), 2, 2], "
                "'ionn', o); return r + ':' + o.length + ':' + Array.from(o[0]).join(','); })()") == expected);

  // State comes back with the output, in argument order.
  CHECK(run(*e, "(() => { const o = []; const state = new Float64Array(2); "
                "__host.kernels.call('nt_sample_hold_process', [state, new Float32Array([1, 2, 3]), "
                "new Float32Array([0, 1, 1]), new Float32Array(3), 3], 'xiion', o); "
                "return o.length + ':' + Array.from(new Float64Array(o[0].buffer)).join(',') + ':' + "
                "Array.from(new Float32Array(o[1].buffer)).join(','); })()") == "2:2,1:0,2,2");

  // Zero frames pass a valid pointer, as in the WebAssembly host.
  CHECK(run(*e, "__host.kernels.call('nt_audio_bitcrush', [new Float32Array(0), new Float32Array(0), 0, 2, 8, 1], "
                "'ionnnn', [])") == "0");
  // The kernel's own refusal is a result, not a throw.
  CHECK(run(*e, "__host.kernels.call('nt_audio_delay', [new Float32Array(4), new Float32Array(4), 4, 1, 1000, NaN, 0, 1], "
                "'ionnnnnn', [])") == std::to_string(NT_ERR_ARGS));
  CHECK(run(*e, "__host.kernels.call('nt_audio_delay_output_frames', [10, 10, 0.3], 'nnn', [])") == "22");

  // The sampler returns its voices in the state and the count of voices that
  // still sound. A null gate is high, so one voice plays the clip.
  CHECK(run(*e, "__host.kernels.call('nt_sampler_state_len', [2, 1], 'nn', [])") ==
        std::to_string(nt_sampler_state_len(2, 1)));
  CHECK(run(*e, "(() => { const o = []; const state = new Float64Array(15); "
                "const r = __host.kernels.call('nt_sampler_process', [state, 2, new Float32Array([0.5, 0.25, 0.125, 0]), "
                "4, 1, null, null, new Float32Array(3), 3, 0, 1, 0, 0, 1], 'xninnzzonnnnnn', o); "
                "return r + ':' + o.length + ':' + Array.from(new Float32Array(o[1].buffer)).join(','); })()") ==
        "1:2:0.5,0.25,0.125");

  // PCM: 16-bit decode, encode, and the input size that each format needs.
  CHECK(run(*e, "(() => { const o = []; __host.kernels.call('nt_pcm_decode', "
                "[new Uint8Array([0xff, 0x7f, 0x01, 0x80]), new Float32Array(2), 2, " +
                    std::to_string(NT_PCM_S16) + "], 'ionn', o); "
                "return Array.from(new Float32Array(o[0].buffer)).join(','); })()") == "1,-1");
  CHECK(run(*e, "(() => { const o = []; __host.kernels.call('nt_pcm16_encode', "
                "[new Float32Array([1, -2, NaN]), new Uint8Array(6), 3], 'ion', o); "
                "return Array.from(o[0]).join(','); })()") == "255,127,1,128,0,0");
  CHECK(startsWith(run(*e, "__host.kernels.call('nt_pcm_decode', [new Uint8Array(5), new Float32Array(2), 2, " +
                               std::to_string(NT_PCM_S24) + "], 'ionn', [])"),
                   "error: kernels.call: argument 0 of nt_pcm_decode holds 5 bytes, 6 required"));
  CHECK(run(*e, "__host.kernels.call('nt_pcm_decode', [new Uint8Array(4), new Float32Array(2), 2, 99], 'ionn', [])") ==
        std::to_string(NT_ERR_ARGS));
  CHECK(run(*e, "__host.kernels.call('nt_pcm_sample_bytes', [3], 'n', [])") == "3");
}

// Exercise each streaming adapter through the guest trust boundary, including buffer modes.
void streamingKernelsMatchTheCFunctions() {
  auto e = engineWith(gr::HostOptions{});
  const auto bytes = [](const auto& values) {
    const auto* data = reinterpret_cast<const uint8_t*>(values.data());
    std::string result;
    for (size_t i = 0; i < values.size() * sizeof(values[0]); ++i) result += (i ? "," : "") + std::to_string(data[i]);
    return result;
  };
  {
    const size_t length = nt_audio_bitcrush_state_len(2, 44100, 0.01);
    std::vector<double> state(length, 3);
    CHECK(nt_audio_bitcrush_init(state.data(), 2, 44100, 0.01) == NT_OK);
    CHECK(run(*e, "__host.kernels.call('nt_audio_bitcrush_state_len', [2, 44100, 0.01], 'nnn', [])") == std::to_string(length));
    CHECK(run(*e, "(() => { const outputs = []; const length = __host.kernels.call('nt_audio_bitcrush_state_len', [2,44100,0.01], 'nnn', []); "
                  "__host.kernels.call('nt_audio_bitcrush_init', [new Float64Array(length).fill(3),2,44100,0.01], 'onnn', outputs); "
                  "return Array.from(outputs[0]).join(','); })()") == bytes(state));
    std::vector<float> input{0.2f, -0.4f, 0.8f, -0.1f}, output(4);
    CHECK(nt_audio_bitcrush_block(state.data(), input.data(), output.data(), 2, 2, 8, 2) == NT_OK);
    const std::string setup = "const length = __host.kernels.call('nt_audio_bitcrush_state_len', [2,44100,0.01], 'nnn', []); "
                             "const initialized = []; __host.kernels.call('nt_audio_bitcrush_init', [new Float64Array(length),2,44100,0.01], 'onnn', initialized); const state = new Float64Array(initialized[0].buffer); ";
    CHECK(run(*e, "(() => { " + setup + "const outputs = []; __host.kernels.call('nt_audio_bitcrush_block', "
                  "[state,new Float32Array([0.2,-0.4,0.8,-0.1]),new Float32Array(4),2,2,8, 2], 'xionnnn', outputs); "
                  "return outputs.map(value => Array.from(value).join(',')).join(':'); })()") == bytes(state) + ":" + bytes(output));
    const auto bad = [&](const std::string& call) { return run(*e, "(() => { " + setup + "return " + call + "; })()"); };
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_bitcrush_init', [new Float64Array(length-1),2,44100,0.01], 'onnn', [])"), "error: kernels.call: argument 0"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_bitcrush_block', [new Float64Array(length-1),new Float32Array(4),new Float32Array(4),2,2,8, 2], 'xionnnn', [])"), "error: kernels.call: argument 0"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_bitcrush_block', [state,new Float32Array(3),new Float32Array(4),2,2,8, 2], 'xionnnn', [])"), "error: kernels.call: argument 1"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_bitcrush_block', [state,new Float32Array(4),new Float32Array(3),2,2,8, 2], 'xionnnn', [])"), "error: kernels.call: argument 2"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_bitcrush_block', [state,new Float32Array(4),new Float32Array(4),2,2,8, 2], 'iionnnn', [])"), "error: kernels.call: argument 0"));
  }
  {
    const size_t length = nt_audio_compress_state_len(2, 44100, 0.01);
    std::vector<double> state(length, 3);
    CHECK(nt_audio_compress_init(state.data(), 2, 44100, 0.01) == NT_OK);
    CHECK(run(*e, "__host.kernels.call('nt_audio_compress_state_len', [2, 44100, 0.01], 'nnn', [])") == std::to_string(length));
    CHECK(run(*e, "(() => { const outputs = []; const length = __host.kernels.call('nt_audio_compress_state_len', [2,44100,0.01], 'nnn', []); "
                  "__host.kernels.call('nt_audio_compress_init', [new Float64Array(length).fill(3),2,44100,0.01], 'onnn', outputs); "
                  "return Array.from(outputs[0]).join(','); })()") == bytes(state));
    std::vector<float> input{0.2f, -0.4f, 0.8f, -0.1f}, output(4);
    CHECK(nt_audio_compress_block(state.data(), input.data(), output.data(), 2, 2, 44100, -18, 4, 10, 100, 1) == NT_OK);
    const std::string setup = "const length = __host.kernels.call('nt_audio_compress_state_len', [2,44100,0.01], 'nnn', []); "
                             "const initialized = []; __host.kernels.call('nt_audio_compress_init', [new Float64Array(length),2,44100,0.01], 'onnn', initialized); const state = new Float64Array(initialized[0].buffer); ";
    CHECK(run(*e, "(() => { " + setup + "const outputs = []; __host.kernels.call('nt_audio_compress_block', "
                  "[state,new Float32Array([0.2,-0.4,0.8,-0.1]),new Float32Array(4),2,2,44100, -18, 4, 10, 100, 1], 'xionnnnnnnn', outputs); "
                  "return outputs.map(value => Array.from(value).join(',')).join(':'); })()") == bytes(state) + ":" + bytes(output));
    const auto bad = [&](const std::string& call) { return run(*e, "(() => { " + setup + "return " + call + "; })()"); };
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_compress_init', [new Float64Array(length-1),2,44100,0.01], 'onnn', [])"), "error: kernels.call: argument 0"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_compress_block', [new Float64Array(length-1),new Float32Array(4),new Float32Array(4),2,2,44100, -18, 4, 10, 100, 1], 'xionnnnnnnn', [])"), "error: kernels.call: argument 0"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_compress_block', [state,new Float32Array(3),new Float32Array(4),2,2,44100, -18, 4, 10, 100, 1], 'xionnnnnnnn', [])"), "error: kernels.call: argument 1"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_compress_block', [state,new Float32Array(4),new Float32Array(3),2,2,44100, -18, 4, 10, 100, 1], 'xionnnnnnnn', [])"), "error: kernels.call: argument 2"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_compress_block', [state,new Float32Array(4),new Float32Array(4),2,2,44100, -18, 4, 10, 100, 1], 'iionnnnnnnn', [])"), "error: kernels.call: argument 0"));
  }
  {
    const size_t length = nt_audio_limiter_state_len(2, 44100, 0.01);
    std::vector<double> state(length, 3);
    CHECK(nt_audio_limiter_init(state.data(), 2, 44100, 0.01) == NT_OK);
    CHECK(run(*e, "__host.kernels.call('nt_audio_limiter_state_len', [2, 44100, 0.01], 'nnn', [])") == std::to_string(length));
    CHECK(run(*e, "(() => { const outputs = []; const length = __host.kernels.call('nt_audio_limiter_state_len', [2,44100,0.01], 'nnn', []); "
                  "__host.kernels.call('nt_audio_limiter_init', [new Float64Array(length).fill(3),2,44100,0.01], 'onnn', outputs); "
                  "return Array.from(outputs[0]).join(','); })()") == bytes(state));
    std::vector<float> input{0.2f, -0.4f, 0.8f, -0.1f}, output(4);
    CHECK(nt_audio_limiter_block(state.data(), input.data(), output.data(), 2, 2, 44100, -3, 50, 0) == NT_OK);
    const std::string setup = "const length = __host.kernels.call('nt_audio_limiter_state_len', [2,44100,0.01], 'nnn', []); "
                             "const initialized = []; __host.kernels.call('nt_audio_limiter_init', [new Float64Array(length),2,44100,0.01], 'onnn', initialized); const state = new Float64Array(initialized[0].buffer); ";
    CHECK(run(*e, "(() => { " + setup + "const outputs = []; __host.kernels.call('nt_audio_limiter_block', "
                  "[state,new Float32Array([0.2,-0.4,0.8,-0.1]),new Float32Array(4),2,2,44100, -3, 50, 0], 'xionnnnnn', outputs); "
                  "return outputs.map(value => Array.from(value).join(',')).join(':'); })()") == bytes(state) + ":" + bytes(output));
    const auto bad = [&](const std::string& call) { return run(*e, "(() => { " + setup + "return " + call + "; })()"); };
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_limiter_init', [new Float64Array(length-1),2,44100,0.01], 'onnn', [])"), "error: kernels.call: argument 0"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_limiter_block', [new Float64Array(length-1),new Float32Array(4),new Float32Array(4),2,2,44100, -3, 50, 0], 'xionnnnnn', [])"), "error: kernels.call: argument 0"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_limiter_block', [state,new Float32Array(3),new Float32Array(4),2,2,44100, -3, 50, 0], 'xionnnnnn', [])"), "error: kernels.call: argument 1"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_limiter_block', [state,new Float32Array(4),new Float32Array(3),2,2,44100, -3, 50, 0], 'xionnnnnn', [])"), "error: kernels.call: argument 2"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_limiter_block', [state,new Float32Array(4),new Float32Array(4),2,2,44100, -3, 50, 0], 'iionnnnnn', [])"), "error: kernels.call: argument 0"));
  }
  {
    const size_t length = nt_audio_noise_gate_state_len(2, 44100, 0.01);
    std::vector<double> state(length, 3);
    CHECK(nt_audio_noise_gate_init(state.data(), 2, 44100, 0.01) == NT_OK);
    CHECK(run(*e, "__host.kernels.call('nt_audio_noise_gate_state_len', [2, 44100, 0.01], 'nnn', [])") == std::to_string(length));
    CHECK(run(*e, "(() => { const outputs = []; const length = __host.kernels.call('nt_audio_noise_gate_state_len', [2,44100,0.01], 'nnn', []); "
                  "__host.kernels.call('nt_audio_noise_gate_init', [new Float64Array(length).fill(3),2,44100,0.01], 'onnn', outputs); "
                  "return Array.from(outputs[0]).join(','); })()") == bytes(state));
    std::vector<float> input{0.2f, -0.4f, 0.8f, -0.1f}, output(4);
    CHECK(nt_audio_noise_gate_block(state.data(), input.data(), output.data(), 2, 2, 44100, -20, 1, 50) == NT_OK);
    const std::string setup = "const length = __host.kernels.call('nt_audio_noise_gate_state_len', [2,44100,0.01], 'nnn', []); "
                             "const initialized = []; __host.kernels.call('nt_audio_noise_gate_init', [new Float64Array(length),2,44100,0.01], 'onnn', initialized); const state = new Float64Array(initialized[0].buffer); ";
    CHECK(run(*e, "(() => { " + setup + "const outputs = []; __host.kernels.call('nt_audio_noise_gate_block', "
                  "[state,new Float32Array([0.2,-0.4,0.8,-0.1]),new Float32Array(4),2,2,44100, -20, 1, 50], 'xionnnnnn', outputs); "
                  "return outputs.map(value => Array.from(value).join(',')).join(':'); })()") == bytes(state) + ":" + bytes(output));
    const auto bad = [&](const std::string& call) { return run(*e, "(() => { " + setup + "return " + call + "; })()"); };
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_noise_gate_init', [new Float64Array(length-1),2,44100,0.01], 'onnn', [])"), "error: kernels.call: argument 0"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_noise_gate_block', [new Float64Array(length-1),new Float32Array(4),new Float32Array(4),2,2,44100, -20, 1, 50], 'xionnnnnn', [])"), "error: kernels.call: argument 0"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_noise_gate_block', [state,new Float32Array(3),new Float32Array(4),2,2,44100, -20, 1, 50], 'xionnnnnn', [])"), "error: kernels.call: argument 1"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_noise_gate_block', [state,new Float32Array(4),new Float32Array(3),2,2,44100, -20, 1, 50], 'xionnnnnn', [])"), "error: kernels.call: argument 2"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_noise_gate_block', [state,new Float32Array(4),new Float32Array(4),2,2,44100, -20, 1, 50], 'iionnnnnn', [])"), "error: kernels.call: argument 0"));
  }
  {
    const size_t length = nt_audio_phaser_state_len(2, 44100, 0.01);
    std::vector<double> state(length, 3);
    CHECK(nt_audio_phaser_init(state.data(), 2, 44100, 0.01) == NT_OK);
    CHECK(run(*e, "__host.kernels.call('nt_audio_phaser_state_len', [2, 44100, 0.01], 'nnn', [])") == std::to_string(length));
    CHECK(run(*e, "(() => { const outputs = []; const length = __host.kernels.call('nt_audio_phaser_state_len', [2,44100,0.01], 'nnn', []); "
                  "__host.kernels.call('nt_audio_phaser_init', [new Float64Array(length).fill(3),2,44100,0.01], 'onnn', outputs); "
                  "return Array.from(outputs[0]).join(','); })()") == bytes(state));
    std::vector<float> input{0.2f, -0.4f, 0.8f, -0.1f}, output(4);
    CHECK(nt_audio_phaser_block(state.data(), input.data(), output.data(), 2, 2, 44100, 0.5, 0.7, 1000, 0.3, 0.5) == NT_OK);
    const std::string setup = "const length = __host.kernels.call('nt_audio_phaser_state_len', [2,44100,0.01], 'nnn', []); "
                             "const initialized = []; __host.kernels.call('nt_audio_phaser_init', [new Float64Array(length),2,44100,0.01], 'onnn', initialized); const state = new Float64Array(initialized[0].buffer); ";
    CHECK(run(*e, "(() => { " + setup + "const outputs = []; __host.kernels.call('nt_audio_phaser_block', "
                  "[state,new Float32Array([0.2,-0.4,0.8,-0.1]),new Float32Array(4),2,2,44100, 0.5, 0.7, 1000, 0.3, 0.5], 'xionnnnnnnn', outputs); "
                  "return outputs.map(value => Array.from(value).join(',')).join(':'); })()") == bytes(state) + ":" + bytes(output));
    const auto bad = [&](const std::string& call) { return run(*e, "(() => { " + setup + "return " + call + "; })()"); };
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_phaser_init', [new Float64Array(length-1),2,44100,0.01], 'onnn', [])"), "error: kernels.call: argument 0"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_phaser_block', [new Float64Array(length-1),new Float32Array(4),new Float32Array(4),2,2,44100, 0.5, 0.7, 1000, 0.3, 0.5], 'xionnnnnnnn', [])"), "error: kernels.call: argument 0"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_phaser_block', [state,new Float32Array(3),new Float32Array(4),2,2,44100, 0.5, 0.7, 1000, 0.3, 0.5], 'xionnnnnnnn', [])"), "error: kernels.call: argument 1"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_phaser_block', [state,new Float32Array(4),new Float32Array(3),2,2,44100, 0.5, 0.7, 1000, 0.3, 0.5], 'xionnnnnnnn', [])"), "error: kernels.call: argument 2"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_phaser_block', [state,new Float32Array(4),new Float32Array(4),2,2,44100, 0.5, 0.7, 1000, 0.3, 0.5], 'iionnnnnnnn', [])"), "error: kernels.call: argument 0"));
  }
  {
    const size_t length = nt_audio_reverb_state_len(2, 44100, 0.01);
    std::vector<double> state(length, 3);
    CHECK(nt_audio_reverb_init(state.data(), 2, 44100, 0.01) == NT_OK);
    CHECK(run(*e, "__host.kernels.call('nt_audio_reverb_state_len', [2, 44100, 0.01], 'nnn', [])") == std::to_string(length));
    CHECK(run(*e, "(() => { const outputs = []; const length = __host.kernels.call('nt_audio_reverb_state_len', [2,44100,0.01], 'nnn', []); "
                  "__host.kernels.call('nt_audio_reverb_init', [new Float64Array(length).fill(3),2,44100,0.01], 'onnn', outputs); "
                  "return Array.from(outputs[0]).join(','); })()") == bytes(state));
    std::vector<float> input{0.2f, -0.4f, 0.8f, -0.1f}, output(4);
    CHECK(nt_audio_reverb_block(state.data(), input.data(), output.data(), 2, 2, 44100, 0.5, 0.5, 0.3, 0.7) == NT_OK);
    const std::string setup = "const length = __host.kernels.call('nt_audio_reverb_state_len', [2,44100,0.01], 'nnn', []); "
                             "const initialized = []; __host.kernels.call('nt_audio_reverb_init', [new Float64Array(length),2,44100,0.01], 'onnn', initialized); const state = new Float64Array(initialized[0].buffer); ";
    CHECK(run(*e, "(() => { " + setup + "const outputs = []; __host.kernels.call('nt_audio_reverb_block', "
                  "[state,new Float32Array([0.2,-0.4,0.8,-0.1]),new Float32Array(4),2,2,44100, 0.5, 0.5, 0.3, 0.7], 'xionnnnnnn', outputs); "
                  "return outputs.map(value => Array.from(value).join(',')).join(':'); })()") == bytes(state) + ":" + bytes(output));
    const auto bad = [&](const std::string& call) { return run(*e, "(() => { " + setup + "return " + call + "; })()"); };
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_reverb_init', [new Float64Array(length-1),2,44100,0.01], 'onnn', [])"), "error: kernels.call: argument 0"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_reverb_block', [new Float64Array(length-1),new Float32Array(4),new Float32Array(4),2,2,44100, 0.5, 0.5, 0.3, 0.7], 'xionnnnnnn', [])"), "error: kernels.call: argument 0"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_reverb_block', [state,new Float32Array(3),new Float32Array(4),2,2,44100, 0.5, 0.5, 0.3, 0.7], 'xionnnnnnn', [])"), "error: kernels.call: argument 1"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_reverb_block', [state,new Float32Array(4),new Float32Array(3),2,2,44100, 0.5, 0.5, 0.3, 0.7], 'xionnnnnnn', [])"), "error: kernels.call: argument 2"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_reverb_block', [state,new Float32Array(4),new Float32Array(4),2,2,44100, 0.5, 0.5, 0.3, 0.7], 'iionnnnnnn', [])"), "error: kernels.call: argument 0"));
  }
  {
    const size_t length = nt_audio_delay_state_len(2, 44100, 0.01);
    std::vector<double> state(length, 3);
    CHECK(nt_audio_delay_init(state.data(), 2, 44100, 0.01) == NT_OK);
    CHECK(run(*e, "__host.kernels.call('nt_audio_delay_state_len', [2, 44100, 0.01], 'nnn', [])") == std::to_string(length));
    CHECK(run(*e, "(() => { const outputs = []; const length = __host.kernels.call('nt_audio_delay_state_len', [2,44100,0.01], 'nnn', []); "
                  "__host.kernels.call('nt_audio_delay_init', [new Float64Array(length).fill(3),2,44100,0.01], 'onnn', outputs); "
                  "return Array.from(outputs[0]).join(','); })()") == bytes(state));
    std::vector<float> input{0.2f, -0.4f, 0.8f, -0.1f}, output(4);
    CHECK(nt_audio_delay_block(state.data(), input.data(), output.data(), 2, 2, 44100, 0.01, 0.5, 0.5) == NT_OK);
    const std::string setup = "const length = __host.kernels.call('nt_audio_delay_state_len', [2,44100,0.01], 'nnn', []); "
                             "const initialized = []; __host.kernels.call('nt_audio_delay_init', [new Float64Array(length),2,44100,0.01], 'onnn', initialized); const state = new Float64Array(initialized[0].buffer); ";
    CHECK(run(*e, "(() => { " + setup + "const outputs = []; __host.kernels.call('nt_audio_delay_block', "
                  "[state,new Float32Array([0.2,-0.4,0.8,-0.1]),new Float32Array(4),2,2,44100, 0.01, 0.5, 0.5], 'xionnnnnn', outputs); "
                  "return outputs.map(value => Array.from(value).join(',')).join(':'); })()") == bytes(state) + ":" + bytes(output));
    const auto bad = [&](const std::string& call) { return run(*e, "(() => { " + setup + "return " + call + "; })()"); };
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_delay_init', [new Float64Array(length-1),2,44100,0.01], 'onnn', [])"), "error: kernels.call: argument 0"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_delay_block', [new Float64Array(length-1),new Float32Array(4),new Float32Array(4),2,2,44100, 0.01, 0.5, 0.5], 'xionnnnnn', [])"), "error: kernels.call: argument 0"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_delay_block', [state,new Float32Array(3),new Float32Array(4),2,2,44100, 0.01, 0.5, 0.5], 'xionnnnnn', [])"), "error: kernels.call: argument 1"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_delay_block', [state,new Float32Array(4),new Float32Array(3),2,2,44100, 0.01, 0.5, 0.5], 'xionnnnnn', [])"), "error: kernels.call: argument 2"));
    CHECK(startsWith(bad("__host.kernels.call('nt_audio_delay_block', [state,new Float32Array(4),new Float32Array(4),2,2,44100, 0.01, 0.5, 0.5], 'iionnnnnn', [])"), "error: kernels.call: argument 0"));
  }
  std::vector<float> input{0, 1, 0, -1, 0, 1, 0, -1}, output(nt_resample_output_frames(4, 48000, 44100) * 2);
  CHECK(nt_resample(input.data(), output.data(), 4, 2, 48000, 44100) == NT_OK);
  CHECK(run(*e, "__host.kernels.call('nt_resample_output_frames', [4,48000,44100], 'nnn', [])") == std::to_string(output.size() / 2));
  CHECK(run(*e, "(() => { const outputs = []; __host.kernels.call('nt_resample', [new Float32Array([0,1,0,-1,0,1,0,-1]),new Float32Array(8),4,2,48000,44100], 'ionnnn', outputs); return Array.from(outputs[0]).join(','); })()") == bytes(output));
  CHECK(startsWith(run(*e, "__host.kernels.call('nt_resample', [new Float32Array(7),new Float32Array(8),4,2,48000,44100], 'ionnnn', [])"), "error: kernels.call: argument 0"));
  CHECK(startsWith(run(*e, "__host.kernels.call('nt_resample', [new Float32Array(8),new Float32Array(7),4,2,48000,44100], 'ionnnn', [])"), "error: kernels.call: argument 1"));
}

// The guest cannot make a kernel read or write past a buffer it passed.
void kernelsRefuseBadArguments() {
  auto e = engineWith(gr::HostOptions{});
  const auto call = [&](const std::string& args) { return run(*e, "__host.kernels.call(" + args + ")"); };
  CHECK(startsWith(call("'nt_image_equalize', [new Uint8Array(15), new Uint8Array(16), 2, 2], 'ionn', []"),
                   "error: kernels.call: argument 0 of nt_image_equalize holds 15 bytes, 16 required"));
  CHECK(startsWith(call("'nt_image_equalize', [new Uint8Array(16), new Uint8Array(15), 2, 2], 'ionn', []"),
                   "error: kernels.call: argument 1"));
  CHECK(startsWith(call("'nt_image_equalize', [new Uint8Array(16), new Uint8Array(16), 2.5, 2], 'ionn', []"),
                   "error: kernels.call: argument 2 of nt_image_equalize must be an integer"));
  CHECK(startsWith(call("'nt_image_equalize', [new Uint8Array(16), new Uint8Array(16), -1, 2], 'ionn', []"),
                   "error: kernels.call: argument 2"));
  CHECK(startsWith(call("'nt_image_equalize', [new Uint8Array(16), new Uint8Array(16), 4294967296, 2], 'ionn', []"),
                   "error: kernels.call: argument 2"));
  CHECK(startsWith(call("'nt_image_equalize', [new Uint8Array(16), new Uint8Array(16), 65536, 65536], 'ionn', []"),
                   "error: kernels.call: argument 0 of nt_image_equalize holds 16 bytes"));
  CHECK(startsWith(call("'nt_image_equalize', [new Uint8Array(16), new Uint8Array(16), 2, 2], 'iinn', []"),
                   "error: kernels.call: argument 1 of nt_image_equalize must have mode o"));
  CHECK(startsWith(call("'nt_image_equalize', [new Uint8Array(16), new Uint8Array(16), '2', 2], 'ionn', []"),
                   "error: kernels.call: argument 2 of nt_image_equalize must be a number"));
  CHECK(startsWith(call("'nt_image_equalize', [new Uint8Array(16), new Uint8Array(16), 2], 'ion', []"),
                   "error: kernels.call: nt_image_equalize takes 4 arguments, got 3"));
  CHECK(startsWith(call("'nt_osc_process', [new Float64Array(2), 0, 440, 1, 0.5, 0, 48000, new Float32Array(3), null, "
                        "new Float32Array(4), 4], 'xnnnnnnizon', []"),
                   "error: kernels.call: argument 7 of nt_osc_process holds 12 bytes, 16 required"));
  CHECK(startsWith(call("'nt_biquad_process', [new Float64Array(5), new Float64Array(4), new Float32Array(8), "
                        "new Float32Array(8), 4, 2], 'xxionn', []"),
                   "error: kernels.call: argument 0 of nt_biquad_process must have mode i"));
  CHECK(startsWith(call("'nt_biquad_process', [new Float64Array(5), new Float64Array(4), new Float32Array(8), "
                        "new Float32Array(8), 4, 2], 'ixionn', []"),
                   "error: kernels.call: argument 1 of nt_biquad_process holds 32 bytes, 64 required"));
  CHECK(startsWith(call("'nt_sampler_process', [new Float64Array(14), 2, new Float32Array(4), 4, 1, null, null, "
                        "new Float32Array(3), 3, 0, 1, 0, 0, 1], 'xninnzzonnnnnn', []"),
                   "error: kernels.call: argument 0 of nt_sampler_process holds 112 bytes, 120 required"));
  CHECK(startsWith(call("'nt_sampler_process', [new Float64Array(15), 2, new Float32Array(4), 5, 1, null, null, "
                        "new Float32Array(3), 3, 0, 1, 0, 0, 1], 'xninnzzonnnnnn', []"),
                   "error: kernels.call: argument 2 of nt_sampler_process holds 16 bytes, 20 required"));
  CHECK(startsWith(call("'nt_sampler_process', [new Float64Array(15), 2, new Float32Array(4), 4, 1, new Float32Array(2), "
                        "null, new Float32Array(3), 3, 0, 1, 0, 0, 1], 'xninnizonnnnnn', []"),
                   "error: kernels.call: argument 5 of nt_sampler_process holds 8 bytes, 12 required"));
  CHECK(startsWith(call("'nt_alloc', [], '', []"), "error: kernels.call: no kernel nt_alloc"));
  CHECK(startsWith(call("'nt_image_equalize'"), "error: kernels.call: expected (name, args, modes, outputs)"));
}

void execCancelKillsProcessGroup() {
  const long long scale = gr::test::timeBudgetScale();
  TempDir t;
  fs::create_directories(t.path("ws"));
  gr::HostOptions o;
  o.workspaceDir = t.path("ws");
  o.execPrograms["sh"] = "/bin/sh";
  auto e = engineWith(o);
  gr::ThreadPoolExecutor io("exec-cancel-test", 2);

  // 1) Cancelling an in-flight __host.exec kills both the direct child and any
  //    grandchild processes in its spawned process group (no orphans).
  {
    grtest::BoundRun bound(*e, io);
    e->evaluateScript(
        "globalThis.__execDone = false;"
        "globalThis.__execErr = '';"
        "__host.exec.run('sh', ['-c', 'sleep 30 & echo $! > child.pid; wait']).then("
        "  () => { globalThis.__execDone = true; },"
        "  (err) => { globalThis.__execErr = String(err.name) + ':' + String(err.message); globalThis.__execDone = true; }"
        ");",
        "exec-cancel.js");

    const std::string pidFile = t.path("ws/child.pid");
    pid_t childPid = -1;
    const auto waitStart = std::chrono::steady_clock::now();
    while (std::chrono::steady_clock::now() - waitStart < std::chrono::milliseconds(5000 * scale)) {
      if (fs::exists(pidFile)) {
        const std::string content = readText(pidFile);
        if (!content.empty() && content.find('\n') != std::string::npos) {
          childPid = static_cast<pid_t>(std::strtol(content.c_str(), nullptr, 10));
          if (childPid > 0) break;
        }
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    CHECK(childPid > 0);
    if (childPid > 0) {
      CHECK(::kill(childPid, 0) == 0);
    }

    const auto cancelStart = std::chrono::steady_clock::now();
    bound.cancel(std::chrono::milliseconds(2000 * scale));
    bound.runUntilGlobal("__execDone");
    const auto cancelElapsedMs =
        std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - cancelStart).count();
    CHECK(cancelElapsedMs < 2000 * scale);
    CHECK(startsWith(e->toString(e->get(e->global(), "__execErr")), "AbortError:"));
    bound.end();
    e->releaseRunResources();

    const auto deadStart = std::chrono::steady_clock::now();
    bool dead = false;
    while (childPid > 0 && std::chrono::steady_clock::now() - deadStart < std::chrono::milliseconds(3000 * scale)) {
      if (::kill(childPid, 0) != 0 && errno == ESRCH) {
        dead = true;
        break;
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    if (childPid > 0 && !dead) {
      (void)::kill(childPid, SIGKILL);
    }
    CHECK(dead);
  }

  // 2) Cancelling a child continuously flooding stdout still stops promptly.
  {
    grtest::BoundRun bound(*e, io);
    e->evaluateScript(
        "globalThis.__floodDone = false;"
        "globalThis.__floodErr = '';"
        "__host.exec.run('sh', ['-c', 'while :; do printf \"0123456789abcdef0123456789abcdef\\n\"; done']).then("
        "  () => { globalThis.__floodDone = true; },"
        "  (err) => { globalThis.__floodErr = String(err.name) + ':' + String(err.message); globalThis.__floodDone = true; }"
        ");",
        "exec-flood-cancel.js");
    std::this_thread::sleep_for(std::chrono::milliseconds(40));
    const auto cancelStart = std::chrono::steady_clock::now();
    bound.cancel(std::chrono::milliseconds(2000 * scale));
    bound.runUntilGlobal("__floodDone");
    const auto cancelElapsedMs =
        std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - cancelStart).count();
    CHECK(cancelElapsedMs < 2000 * scale);
    CHECK(startsWith(e->toString(e->get(e->global(), "__floodErr")), "AbortError:"));
    bound.end();
    e->releaseRunResources();
  }

  // 3) SOL-GR-16 / ASTRA-R2-GR-25: a descendant that ignores SIGTERM (both
  //    when the leader waits and when the leader exits immediately while the
  //    descendant holds stdout open) must be escalated to SIGKILL and
  //    terminated completely. The descendant publishes its PID only AFTER
  //    installing its TERM handler, and process inspection distinguishes
  //    zombies from still-running descendants while verifying leader reaping.
  auto isProcessRunning = [](pid_t pid) -> bool {
    if (pid <= 0) return false;
#if defined(__APPLE__)
    int mib[4] = {CTL_KERN, KERN_PROC, KERN_PROC_PID, pid};
    struct kinfo_proc kp {};
    size_t len = sizeof(kp);
    if (::sysctl(mib, 4, &kp, &len, nullptr, 0) != 0 || len == 0) {
      return false;
    }
    return kp.kp_proc.p_stat != SZOMB;
#elif defined(__linux__)
    std::ifstream statIn("/proc/" + std::to_string(pid) + "/stat");
    if (!statIn) return false;
    std::string line;
    std::getline(statIn, line);
    const auto rparen = line.rfind(')');
    if (rparen == std::string::npos || rparen + 2 >= line.size()) return false;
    const char state = line[rparen + 2];
    return state != 'Z' && state != 'X';
#else
    return ::kill(pid, 0) == 0 || errno == EPERM;
#endif
  };

  for (int mode = 0; mode < 2; ++mode) {
    const std::string pidName = mode == 0 ? "term_ign_wait.pid" : "term_ign_exited_leader.pid";
    const std::string leaderName = mode == 0 ? "term_ign_wait.leader" : "term_ign_exited_leader.leader";
    const std::string pidFile = t.path("ws/" + pidName);
    const std::string leaderFile = t.path("ws/" + leaderName);
    // Inner `sh -c` installs `trap "" TERM`, atomically publishes its own `$$`,
    // then execs `sleep 30` preserving SIG_IGN on SIGTERM. Single-quote the
    // inner script so the outer shell does not prematurely expand `$$` or `$1`.
    const std::string descScript =
        "trap \"\" TERM; printf \"%s\\n\" \"$$\" > \"$1.tmp\" && mv \"$1.tmp\" \"$1\"; exec sleep 30";
    const std::string cmd =
        mode == 0
            ? "printf '%s\\n' \"$$\" > " + leaderName + ".tmp && mv " + leaderName + ".tmp " + leaderName +
                  "; sh -c '" + descScript + "' _ " + pidName + " & wait"
            : "printf '%s\\n' \"$$\" > " + leaderName + ".tmp && mv " + leaderName + ".tmp " + leaderName +
                  "; sh -c '" + descScript + "' _ " + pidName + " & while [ ! -f " + pidName +
                  " ]; do sleep 0.01; done; exit 0";
    grtest::BoundRun bound(*e, io);
    e->evaluateScript(
        "globalThis.__ignDone = false;"
        "globalThis.__ignErr = '';"
        "__host.exec.run('sh', ['-c', " + nlohmann::json(cmd).dump() + "]).then("
        "  () => { globalThis.__ignDone = true; },"
        "  (err) => { globalThis.__ignErr = String(err.name) + ':' + String(err.message); globalThis.__ignDone = true; }"
        ");",
        "exec-term-ignore.js");

    auto waitForPidFile = [&](const std::string& file) -> pid_t {
      const auto start = std::chrono::steady_clock::now();
      while (std::chrono::steady_clock::now() - start < std::chrono::milliseconds(5000 * scale)) {
        if (fs::exists(file)) {
          const std::string content = readText(file);
          if (!content.empty() && content.find('\n') != std::string::npos) {
            const pid_t p = static_cast<pid_t>(std::strtol(content.c_str(), nullptr, 10));
            if (p > 0) return p;
          }
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
      }
      return -1;
    };

    const pid_t leaderPid = waitForPidFile(leaderFile);
    const pid_t descPid = waitForPidFile(pidFile);
    CHECK(leaderPid > 0);
    CHECK(descPid > 0);
    if (mode == 1) {
      // Wait for the shell leader to exit (or become zombie) while the
      // TERM-ignoring descendant still holds stdout open.
      const auto exitStart = std::chrono::steady_clock::now();
      while (isProcessRunning(leaderPid) &&
             std::chrono::steady_clock::now() - exitStart < std::chrono::milliseconds(2000 * scale)) {
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
      }
      CHECK(!isProcessRunning(leaderPid));
    }
    if (descPid > 0) CHECK(isProcessRunning(descPid));

    const auto cancelStart = std::chrono::steady_clock::now();
    bound.cancel(std::chrono::milliseconds(2500 * scale));
    bound.runUntilGlobal("__ignDone");
    const auto cancelElapsedMs =
        std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - cancelStart).count();
    CHECK(cancelElapsedMs < 2500 * scale);
    CHECK(startsWith(e->toString(e->get(e->global(), "__ignErr")), "AbortError:"));
    bound.end();
    e->releaseRunResources();

    // Separate assertion: direct child leader was reaped (not even a zombie)
    // once the cancelled I/O job finishes waitpid on the lane thread.
    if (leaderPid > 0) {
      const auto reapStart = std::chrono::steady_clock::now();
      bool leaderReaped = false;
      while (std::chrono::steady_clock::now() - reapStart < std::chrono::milliseconds(3000 * scale)) {
        if (::kill(leaderPid, 0) != 0 && errno == ESRCH) {
          leaderReaped = true;
          break;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
      }
      CHECK(leaderReaped);
    }

    // Descendant must no longer be running (dead or zombie awaiting PID 1/subreaper).
    const auto deadStart = std::chrono::steady_clock::now();
    bool notRunning = false;
    while (descPid > 0 && std::chrono::steady_clock::now() - deadStart < std::chrono::milliseconds(3000 * scale)) {
      if (!isProcessRunning(descPid)) {
        notRunning = true;
        break;
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    if (descPid > 0 && !notRunning) (void)::kill(descPid, SIGKILL);
    CHECK(notRunning);
  }

  CHECK(io.shutdown(std::chrono::steady_clock::now() + std::chrono::milliseconds(5000 * scale)) ==
        gr::HostShutdownStatus::Complete);
}

int main() {
  std::vector<std::pair<const char*, std::function<void()>>> tests = {
      {"filesGrantNothingByDefault", filesGrantNothingByDefault},
      {"filesReadAndWriteInTheWorkspace", filesReadAndWriteInTheWorkspace},
      {"filesCreatePrivateTemporaryDirectories", filesCreatePrivateTemporaryDirectories},
      {"filesRefuseEscapes", filesRefuseEscapes},
      {"filesRefuseTheReservedFolder", filesRefuseTheReservedFolder},
      {"filesRefuseTreesThatHoldReservedFolders", filesRefuseTreesThatHoldReservedFolders},
      {"filesReadRootsAreReadOnly", filesReadRootsAreReadOnly},
      {"filesActOnLinksThemselves", filesActOnLinksThemselves},
      {"filesAcceptTheRootAsNamed", filesAcceptTheRootAsNamed},
      {"filesAllowOnlyTheGrantedSqliteDirectory", filesAllowOnlyTheGrantedSqliteDirectory},
      {"assetsGrantNothingByDefault", assetsGrantNothingByDefault},
      {"assetsStoreAndRefuseEscapes", assetsStoreAndRefuseEscapes},
      {"assetsConcurrentWritesStayWhole", assetsConcurrentWritesStayWhole},
      {"assetsTempNameCollisionRetries", assetsTempNameCollisionRetries},
      {"assetsFailedRenameCleansUp", assetsFailedRenameCleansUp},
      {"packageAssetsFailWithoutADirectory", packageAssetsFailWithoutADirectory},
      {"packageAssetsReadAndRefuseEscapes", packageAssetsReadAndRefuseEscapes},
      {"packageAssetsMediaCacheFallback", packageAssetsMediaCacheFallback},
      {"fakeProvidersDropProviderGrants", fakeProvidersDropProviderGrants},
      {"contextCallRules", contextCallRules},
      {"contextRulesApplyToAnyTransport", contextRulesApplyToAnyTransport},
      {"fakeModeFiltersAnyGrantMap", fakeModeFiltersAnyGrantMap},
      {"secretsComeFromTheEmbedderOnly", secretsComeFromTheEmbedderOnly},
      {"httpIsOffByDefault", httpIsOffByDefault},
      {"httpPolicyMatchesSafeFetch", httpPolicyMatchesSafeFetch},
      {"httpAddressTableMatchesTheSharedFixture", httpAddressTableMatchesTheSharedFixture},
#ifdef GR_HAVE_CURL
      {"httpStreamingAndRedirectBodyLimit", httpStreamingAndRedirectBodyLimit},
#endif
      {"kernelsMatchTheCFunctions", kernelsMatchTheCFunctions},
      {"kernelsRefuseBadArguments", kernelsRefuseBadArguments},
      {"streamingKernelsMatchTheCFunctions", streamingKernelsMatchTheCFunctions},
      {"execCancelKillsProcessGroup", execCancelKillsProcessGroup},
  };
  for (const auto& [name, fn] : tests) {
    int before = failures;
    fn();
    std::fprintf(stderr, "%s %s\n", failures == before ? "PASS" : "FAIL", name);
  }
  std::fprintf(stderr, "%d checks, %d failed\n", checks, failures);
  return failures == 0 ? 0 : 1;
}
