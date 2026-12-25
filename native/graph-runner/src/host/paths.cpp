#include "host/platform_fs.h"
#include "host/paths.h"

#include <algorithm>
#include <cctype>
#include <cerrno>
#include <climits>
#include <cstdlib>
#include <cstring>
#include <map>
#include <string_view>
#include <filesystem>
#ifdef _WIN32
#include <windows.h>
#include <algorithm>
#include <cctype>
#include <cstddef>
#include <iterator>
#endif

namespace gr::host {
namespace {

// libuv's messages, which Node puts in its fs errors.
const std::map<std::string, std::string>& descriptions() {
  static const std::map<std::string, std::string> table = {
      {"ENOENT", "no such file or directory"},
      {"EACCES", "permission denied"},
      {"EPERM", "operation not permitted"},
      {"EISDIR", "illegal operation on a directory"},
      {"ENOTDIR", "not a directory"},
      {"EEXIST", "file already exists"},
      {"ENOTEMPTY", "directory not empty"},
      {"ELOOP", "too many symbolic links encountered"},
      {"EINVAL", "invalid argument"},
      {"EXDEV", "cross-device link not permitted"},
      {"ENAMETOOLONG", "name too long"},
      {"EFBIG", "file too large"},
      {"ENOSPC", "no space left on device"},
      {"EROFS", "read-only file system"},
      {"EIO", "i/o error"},
      {"EBUSY", "resource busy or locked"},
  };
  return table;
}

std::string codeFor(int err) {
  switch (err) {
    case ENOENT: return "ENOENT";
    case EACCES: return "EACCES";
    case EPERM: return "EPERM";
    case EISDIR: return "EISDIR";
    case ENOTDIR: return "ENOTDIR";
    case EEXIST: return "EEXIST";
    case ENOTEMPTY: return "ENOTEMPTY";
    case ELOOP: return "ELOOP";
    case EINVAL: return "EINVAL";
    case EXDEV: return "EXDEV";
    case ENAMETOOLONG: return "ENAMETOOLONG";
    case EFBIG: return "EFBIG";
    case ENOSPC: return "ENOSPC";
    case EROFS: return "EROFS";
    case EBUSY: return "EBUSY";
    default: return "EIO";
  }
}

std::string message(const std::string& code, const std::string& syscall,
                    const std::string& path, const std::string& note) {
  auto it = descriptions().find(code);
  std::string text = code + ": " + (it == descriptions().end() ? "unknown error" : it->second) +
                     ", " + syscall + " '" + path + "'";
  if (!note.empty()) text += " (" + note + ")";
  return text;
}

std::optional<std::string> realPath(const std::string& path, int& err) {
  char buf[PATH_MAX];
  if (fsapi::realpath(path.c_str(), buf)) return std::string(buf);
  err = errno;
  return std::nullopt;
}

std::string leafOf(const std::string& path) {
  auto slash = path.rfind('/');
  return slash == std::string::npos ? path : path.substr(slash + 1);
}

std::string joinPath(const std::string& dir, const std::string& leaf) {
  return dir.ends_with('/') ? dir + leaf : dir + "/" + leaf;
}

bool isWithinInput(const std::string& dir, const std::string& path) {
#ifdef _WIN32
  const auto root = std::filesystem::u8path(dir).wstring();
  const auto candidate = std::filesystem::u8path(path).wstring();
  if (root.empty() || candidate.size() < root.size()) return false;
  if (CompareStringOrdinal(root.data(), static_cast<int>(root.size()), candidate.data(),
      static_cast<int>(root.size()), TRUE) != CSTR_EQUAL) return false;
  return candidate.size() == root.size() || root.back() == L'/' || candidate[root.size()] == L'/';
#else
  return isWithin(dir, path);
#endif
}

// The root holding `real`, preferring a writable one when roots nest.
const Root* rootOf(const std::vector<Root>& roots, const std::string& real) {
  const Root* found = nullptr;
  for (const auto& r : roots) {
    if (!isWithin(r.dir, real)) continue;
    if (!found || (r.writable && !found->writable)) found = &r;
  }
  return found;
}

const char* kOutside = "outside the directories the native runner grants";
const char* kReserved = "NodeTool reserves .nodetool/ for its own files";
const char* kGrantedRoot = "a granted directory itself";

// Whether a segment of `path` below the root `dir` is `.nodetool`, compared
// without case because macOS and Windows folders ignore it.
bool reservedBelow(const std::string& dir, const std::string& path) {
  if (dir.empty() || !isWithinInput(dir, path)) return false;
  std::string_view rest(path);
  rest.remove_prefix(std::min(dir.size(), rest.size()));
  while (!rest.empty()) {
    const auto slash = rest.find('/');
    const auto segment = rest.substr(0, slash);
    if (segment.size() == 9 && std::equal(segment.begin(), segment.end(), ".nodetool",
                                          [](char a, char b) { return std::tolower(static_cast<unsigned char>(a)) == b; })) {
      return true;
    }
    if (slash == std::string_view::npos) break;
    rest.remove_prefix(slash + 1);
  }
  return false;
}

// Throws EACCES when `path`, lexical or canonical, lies in a reserved folder.
void refuseReserved(const std::vector<Root>& roots, const std::string& form,
                    const std::string& syscall, const std::string& path) {
  for (const auto& r : roots) {
    if (r.reservesNodetool && (reservedBelow(r.dir, form) || reservedBelow(r.given, form))) {
      throw FsError("EACCES", syscall, path, kReserved);
    }
  }
}

// Whether a symlink can explain why the canonical form of `lexicalForm` differs
// from its expected spelling below `root`.
bool linkBelowRoot(const Root& root, bool viaGiven, const std::string& lexicalForm) {
#ifdef _WIN32
  // Names match without case, and 8.3 short names alias long ones, so the
  // spelling differs for link-free paths too. Look at the input's own
  // components below the root instead, and refuse any reparse point there.
  if (!viaGiven && !isWithinInput(root.dir, lexicalForm)) return true;
  const auto base = std::filesystem::u8path(viaGiven ? root.given : root.dir);
  const auto skip = std::distance(base.begin(), base.end());
  std::filesystem::path current;
  std::ptrdiff_t index = 0;
  for (const auto& part : std::filesystem::u8path(lexicalForm)) {
    current /= part;
    if (++index <= skip) continue;
    const auto encoded = current.generic_u8string();
    fsapi::FileStat st {};
    if (fsapi::lstat(std::string(encoded.begin(), encoded.end()).c_str(), &st) != 0 || S_ISLNK(st.st_mode)) return true;
  }
  return false;
#else
  (void)root;
  (void)viaGiven;
  (void)lexicalForm;
  return true;
#endif
}

}  // namespace

std::string parentOf(const std::string& path) {
#ifdef _WIN32
  const auto parent = std::filesystem::u8path(path).parent_path().generic_u8string();
  return std::string(parent.begin(), parent.end());
#else
  auto slash = path.rfind('/');
  return slash == 0 || slash == std::string::npos ? "/" : path.substr(0, slash);
#endif
}

FsError::FsError(const std::string& c, const std::string& syscall, const std::string& path,
                 const std::string& note)
    : std::runtime_error(message(c, syscall, path, note)), code(c) {}

void throwErrno(int err, const std::string& syscall, const std::string& path) {
  throw FsError(codeFor(err), syscall, path);
}

std::vector<Root> canonicalRoots(const std::vector<std::pair<std::string, bool>>& dirs) {
  std::vector<Root> roots;
  for (const auto& [dir, writable] : dirs) {
    if (dir.empty()) continue;
    int err = 0;
    auto real = realPath(dir, err);
    fsapi::FileStat st {};
    if (!real || fsapi::stat(real->c_str(), &st) != 0 || !S_ISDIR(st.st_mode)) continue;
    roots.push_back({*real, writable, std::filesystem::u8path(dir).is_absolute() ? lexicalNormalize(dir) : *real});
  }
  return roots;
}

void reserveWorkspace(std::vector<Root>& roots, const std::string& workspaceDir) {
  if (workspaceDir.empty()) return;
  int err = 0;
  const auto real = realPath(workspaceDir, err);
  if (!real) return;
  for (auto& r : roots) {
    if (r.dir == *real) r.reservesNodetool = true;
  }
}

std::string lexicalNormalize(const std::string& absolute) {
#ifdef _WIN32
  auto result = std::filesystem::u8path(absolute).lexically_normal().generic_u8string();
  std::string text(result.begin(), result.end());
  if (text.size() > 3 && text.back() == '/') text.pop_back();
  return text;
#else
  std::vector<std::string> parts;
  size_t i = 0;
  while (i <= absolute.size()) {
    size_t j = absolute.find('/', i);
    if (j == std::string::npos) j = absolute.size();
    std::string part = absolute.substr(i, j - i);
    if (part == "..") {
      if (!parts.empty()) parts.pop_back();
    } else if (!part.empty() && part != ".") {
      parts.push_back(part);
    }
    i = j + 1;
  }
  std::string out;
  for (const auto& p : parts) out += "/" + p;
  return out.empty() ? "/" : out;
#endif
}

bool isWithin(const std::string& dir, const std::string& path) {
  // Resolved paths preserve filesystem casing, including case-sensitive NTFS directories.
  if (!dir.empty() && dir.back() == '/') return path.starts_with(dir);
  return path == dir || (path.size() > dir.size() && path.compare(0, dir.size(), dir) == 0 &&
                         path[dir.size()] == '/');
}

namespace {

// The normalized absolute form of `path` (absolute, or relative to `cwd`),
// after the checks that need no file system access: it must lie lexically
// inside a root and outside every reserved folder. Throws FsError naming
// `path`.
std::string lexicalFor(const std::vector<Root>& roots, const std::string& cwd, const std::string& path,
                       const std::string& syscall) {
  if (path.empty()) throw FsError("ENOENT", syscall, path);
  if (path.find('\0') != std::string::npos) throw FsError("EINVAL", syscall, path);
  std::string absolute;
  if (std::filesystem::u8path(path).is_absolute()) {
    absolute = path;
  } else if (cwd.empty()) {
    throw FsError("EACCES", syscall, path, "a relative path needs a workspace directory");
  } else {
    absolute = cwd + "/" + path;
  }
  const std::string lexical = lexicalNormalize(absolute);
#ifdef _WIN32
  // Refuse device namespaces, alternate streams and Win32 names that alias another entry.
  if (lexical.starts_with("//") || lexical.size() < 3 || lexical[1] != ':' || lexical[2] != '/') {
    throw FsError("EACCES", syscall, path, "a local drive path is required");
  }
  for (const auto& part : std::filesystem::u8path(lexical).relative_path()) {
    const auto encoded = part.u8string();
    std::string name(encoded.begin(), encoded.end());
    if (name.empty()) continue;
    std::transform(name.begin(), name.end(), name.begin(), [](unsigned char c) { return static_cast<char>(std::toupper(c)); });
    const auto stem = name.substr(0, name.find('.'));
    if (name.find(':') != std::string::npos || name.back() == '.' || name.back() == ' ' ||
        stem == "CON" || stem == "PRN" || stem == "AUX" || stem == "NUL" ||
        (stem.size() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem[3] >= '0' && stem[3] <= '9')) {
      throw FsError("EACCES", syscall, path, "reserved Windows path");
    }
  }
#endif
  // Refuse before touching the file system, so a refused path reveals
  // nothing about what exists outside the roots.
  bool inside = false;
  for (const auto& r : roots) inside = inside || isWithinInput(r.dir, lexical) || isWithinInput(r.given, lexical);
  if (!inside) throw FsError("EACCES", syscall, path, kOutside);
  refuseReserved(roots, lexical, syscall, path);
  return lexical;
}

// confine() for the already checked `lexical` form. Errors name `path`.
Resolved confineLexical(const std::vector<Root>& roots, const std::string& lexical, const std::string& path,
                        Access access, const std::string& syscall, bool noSymlinks) {
  auto check = [&](const std::string& real, const std::string& lexicalForm) -> const Root* {
    const Root* root = rootOf(roots, real);
    if (!root) throw FsError("EACCES", syscall, path, kOutside);
    // A symlink above the root, such as /var -> /private/var on macOS, was
    // resolved when the root was granted. Only a symlink below it is refused.
    const bool viaGiven = root->given != "/" && isWithinInput(root->given, lexicalForm);
    const std::string expected = viaGiven ? root->dir + lexicalForm.substr(root->given.size()) : lexicalForm;
    if (noSymlinks && real != expected && linkBelowRoot(*root, viaGiven, lexicalForm)) {
      throw FsError("EACCES", syscall, path, "symbolic links are refused here");
    }
    if (access != Access::Read && !root->writable) {
      throw FsError("EACCES", syscall, path, "read-only directory");
    }
    refuseReserved(roots, real, syscall, path);
    return root;
  };

  int err = 0;
  if (auto real = realPath(lexical, err)) {
    const Root* root = check(*real, lexical);
    return {*real, true, root};
  }
  if (err != ENOENT) throwErrno(err, syscall, path);
  fsapi::FileStat st {};
  if (fsapi::lstat(lexical.c_str(), &st) == 0) {
    // A dangling symlink. Following it on create could leave the roots.
    throw FsError(access == Access::Read ? "ENOENT" : "EACCES", syscall, path,
                  access == Access::Read ? "" : "dangling symbolic link");
  }
  if (access == Access::Read) throw FsError("ENOENT", syscall, path);

  std::string ancestor = parentOf(lexical);
  std::string tail = leafOf(lexical);
  while (true) {
    if (auto real = realPath(ancestor, err)) {
      const Root* root = check(*real, ancestor);
      Resolved resolved {joinPath(*real, tail), false, root};
      refuseReserved(roots, resolved.real, syscall, path);
      return resolved;
    }
    if (err != ENOENT || access == Access::Write) throwErrno(err, syscall, path);
    if (fsapi::lstat(ancestor.c_str(), &st) == 0) {
      throw FsError("EACCES", syscall, path, "dangling symbolic link");
    }
    tail = leafOf(ancestor) + "/" + tail;
    ancestor = parentOf(ancestor);
  }
}

}  // namespace

Resolved confine(const std::vector<Root>& roots, const std::string& cwd, const std::string& path,
                 Access access, const std::string& syscall, bool noSymlinks) {
  return confineLexical(roots, lexicalFor(roots, cwd, path, syscall), path, access, syscall, noSymlinks);
}

std::string ResolvedEntry::path() const { return joinPath(parent, leaf); }

ResolvedEntry confineEntry(const std::vector<Root>& roots, const std::string& cwd, const std::string& path,
                           const std::string& syscall) {
  const std::string lexical = lexicalFor(roots, cwd, path, syscall);
  const auto isRoot = [&](const std::string& form) {
    return std::any_of(roots.begin(), roots.end(), [&](const Root& r) {
      return (isWithinInput(r.dir, form) && isWithinInput(form, r.dir)) ||
             (!r.given.empty() && isWithinInput(r.given, form) && isWithinInput(form, r.given));
    });
  };
  if (isRoot(lexical)) throw FsError("EACCES", syscall, path, kGrantedRoot);
  // The last component as written, before normalization folded it away.
  std::string_view written(path);
#ifdef _WIN32
  constexpr std::string_view separators = "/\\";
#else
  constexpr std::string_view separators = "/";
#endif
  while (written.size() > 1 && separators.find(written.back()) != std::string_view::npos) written.remove_suffix(1);
  const auto cut = written.find_last_of(separators);
  const std::string_view writtenLeaf = cut == std::string_view::npos ? written : written.substr(cut + 1);
  const std::string leaf = leafOf(lexical);
  if (writtenLeaf.empty() || writtenLeaf == "." || writtenLeaf == ".." || leaf.empty() || leaf == "." ||
      leaf == "..") {
    throw FsError("EINVAL", syscall, path);
  }
  // The parent must be an existing directory inside a writable root. The
  // leaf itself is never resolved, so a symlink there names the link.
  Resolved parent = confineLexical(roots, parentOf(lexical), path, Access::Write, syscall, false);
  if (!parent.exists) throw FsError("ENOENT", syscall, path);
  ResolvedEntry entry {parent.real, leaf, parent.root};
  const std::string joined = entry.path();
  if (isRoot(joined)) throw FsError("EACCES", syscall, path, kGrantedRoot);
  refuseReserved(roots, joined, syscall, path);
  return entry;
}

}  // namespace gr::host
