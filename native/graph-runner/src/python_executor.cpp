#include "python_executor.h"

#include "host/asset_destinations.h"
#include "host/platform_fs.h"
#include "host/unique_fd.h"
#include "kernel/destination_queue.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <mutex>
#include <random>
#include <set>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

namespace gr::python {
namespace {

using Json = nlohmann::json;

constexpr std::uint64_t kMaxMediaReadBytes = std::uint64_t{256} << 20U;
constexpr std::uint64_t kMaxManifestBytes = std::uint64_t{16} << 20U;
constexpr std::string_view kBlobUriPrefix = "blob://";
constexpr std::string_view kAssetUriPrefix = "asset://";
constexpr std::string_view kPackageUriPrefix = "package://";
constexpr std::string_view kStorageApiPrefix = "/api/storage/";

std::string trimAscii(std::string_view s) {
  std::size_t start = 0;
  while (start < s.size() && std::isspace(static_cast<unsigned char>(s[start])) != 0) ++start;
  std::size_t end = s.size();
  while (end > start && std::isspace(static_cast<unsigned char>(s[end - 1])) != 0) --end;
  return std::string(s.substr(start, end - start));
}

std::string toLowerAscii(std::string_view s) {
  std::string out(s);
  for (char& c : out) {
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
  }
  return out;
}

std::string randomHex32() {
  std::array<std::uint8_t, 16> bytes{};
  std::random_device rd;
  for (std::size_t i = 0; i < bytes.size(); ++i) {
    bytes[i] = static_cast<std::uint8_t>(rd());
  }
  static constexpr char kHex[] = "0123456789abcdef";
  std::string out;
  out.reserve(32);
  for (const std::uint8_t b : bytes) {
    out.push_back(kHex[b >> 4U]);
    out.push_back(kHex[b & 0x0FU]);
  }
  return out;
}

int hexValue(char c) noexcept {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
  if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
  return -1;
}

std::optional<std::string> percentDecode(std::string_view input) {
  std::string out;
  out.reserve(input.size());
  for (std::size_t i = 0; i < input.size(); ++i) {
    if (input[i] == '%') {
      if (i + 2 >= input.size()) return std::nullopt;
      const int hi = hexValue(input[i + 1]);
      const int lo = hexValue(input[i + 2]);
      if (hi < 0 || lo < 0) return std::nullopt;
      out.push_back(static_cast<char>((static_cast<unsigned>(hi) << 4U) | static_cast<unsigned>(lo)));
      i += 2;
    } else {
      out.push_back(input[i]);
    }
  }
  return out;
}

std::optional<std::vector<std::uint8_t>> decodeBase64(std::string_view input) {
  static constexpr std::array<int, 256> kTable = []() {
    std::array<int, 256> t{};
    t.fill(-1);
    for (int i = 'A'; i <= 'Z'; ++i) t[static_cast<std::size_t>(i)] = i - 'A';
    for (int i = 'a'; i <= 'z'; ++i) t[static_cast<std::size_t>(i)] = 26 + (i - 'a');
    for (int i = '0'; i <= '9'; ++i) t[static_cast<std::size_t>(i)] = 52 + (i - '0');
    t[static_cast<std::size_t>('+')] = 62;
    t[static_cast<std::size_t>('-')] = 62;  // base64url tolerant
    t[static_cast<std::size_t>('/')] = 63;
    t[static_cast<std::size_t>('_')] = 63;  // base64url tolerant
    return t;
  }();

  std::vector<std::uint8_t> out;
  out.reserve((input.size() * 3) / 4 + 3);
  std::uint32_t acc = 0;
  int bits = 0;
  for (const char ch : input) {
    const unsigned char u = static_cast<unsigned char>(ch);
    if (std::isspace(u) != 0) continue;
    if (ch == '=') break;
    const int val = kTable[u];
    if (val < 0) return std::nullopt;
    acc = (acc << 6U) | static_cast<std::uint32_t>(val);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push_back(static_cast<std::uint8_t>((acc >> static_cast<unsigned>(bits)) & 0xFFU));
    }
  }
  return out;
}

std::optional<std::vector<std::uint8_t>> decodeDataUri(std::string_view uri) {
  const std::size_t comma = uri.find(',');
  if (comma == std::string_view::npos) return std::nullopt;
  const std::string_view header = uri.substr(0, comma);
  const std::string_view payload = uri.substr(comma + 1);
  if (header.find(";base64") != std::string_view::npos) {
    return decodeBase64(payload);
  }
  const auto decoded = percentDecode(payload);
  if (!decoded) return std::nullopt;
  return std::vector<std::uint8_t>(decoded->begin(), decoded->end());
}

bool isAbsoluteHostPath(std::string_view uri) {
  if (uri.empty()) return false;
  if (uri[0] == '/') return true;
  if (uri.size() >= 3 && std::isalpha(static_cast<unsigned char>(uri[0])) != 0 &&
      uri[1] == ':' && (uri[2] == '/' || uri[2] == '\\')) {
    return true;
  }
  if (uri.starts_with("\\\\")) return true;
  return false;
}

std::optional<std::string> fileUriToHostPath(std::string_view uri) {
  if (!uri.starts_with("file://")) return std::nullopt;
  std::string_view rest = uri.substr(7);
  if (rest.starts_with("localhost/")) {
    rest.remove_prefix(9);  // keep leading '/'
  } else if (!rest.starts_with("/")) {
    // Non-local host in file:// URL is refused.
    return std::nullopt;
  }
  auto decoded = percentDecode(rest);
  if (!decoded) return std::nullopt;
  if (decoded->find('\0') != std::string::npos) return std::nullopt;
#if defined(_WIN32)
  if (decoded->size() >= 3 && (*decoded)[0] == '/' &&
      std::isalpha(static_cast<unsigned char>((*decoded)[1])) != 0 && (*decoded)[2] == ':') {
    decoded->erase(decoded->begin());
  }
#endif
  return decoded;
}

bool isSafeStorageKey(std::string_view key) {
  if (key.empty() || key[0] == '/' || key.find('\\') != std::string_view::npos ||
      key.find('\0') != std::string_view::npos) {
    return false;
  }
  std::size_t i = 0;
  while (i <= key.size()) {
    std::size_t j = key.find('/', i);
    if (j == std::string_view::npos) j = key.size();
    if (j - i == 2 && key.compare(i, 2, "..") == 0) return false;
    i = j + 1;
  }
  return true;
}

bool isLowerHex64(std::string_view s) noexcept {
  if (s.size() != 64) return false;
  for (const char c : s) {
    const bool ok = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
    if (!ok) return false;
  }
  return true;
}

std::string packageMediaExt(std::string_view relPath) {
  const std::size_t slash = relPath.rfind('/');
  const std::size_t dot = relPath.rfind('.');
  if (dot == std::string_view::npos || (slash != std::string_view::npos && dot <= slash)) return {};
  const std::size_t len = relPath.size() - dot;
  if (len < 2 || len > 9) return {};
  std::string ext;
  ext.reserve(len);
  ext.push_back('.');
  for (std::size_t i = dot + 1; i < relPath.size(); ++i) {
    const unsigned char ch = static_cast<unsigned char>(relPath[i]);
    const char lo = (ch >= 'A' && ch <= 'Z') ? static_cast<char>(ch - 'A' + 'a') : static_cast<char>(ch);
    if (!((lo >= '0' && lo <= '9') || (lo >= 'a' && lo <= 'z'))) return {};
    ext.push_back(lo);
  }
  return ext;
}

std::optional<std::vector<std::uint8_t>> readRegularFileConfined(
    const std::vector<host::Root>& roots,
    const std::string& cwd,
    const std::string& pathOrKey,
    bool noSymlinks,
    std::uint64_t maxBytes,
    std::optional<std::uint64_t> expectedSize = std::nullopt) {
  if (roots.empty()) return std::nullopt;
  host::Resolved resolved;
  try {
    resolved = host::confine(roots, cwd, pathOrKey, host::Access::Read, "open", noSymlinks);
  } catch (const host::FsError&) {
    return std::nullopt;
  } catch (const std::exception&) {
    return std::nullopt;
  }

  host::UniqueFd fd(host::fsapi::open(resolved.real.c_str(), O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK));
  if (!fd) return std::nullopt;
  host::fsapi::FileStat st{};
  if (host::fsapi::fstat(fd.get(), &st) != 0) return std::nullopt;
  if (!S_ISREG(st.st_mode)) return std::nullopt;
  if (noSymlinks && st.st_nlink > 1) return std::nullopt;
  if (st.st_size < 0) return std::nullopt;
  const auto fileSize = static_cast<std::uint64_t>(st.st_size);
  if (expectedSize.has_value() && fileSize != *expectedSize) return std::nullopt;
  if (fileSize > maxBytes) return std::nullopt;

  std::vector<std::uint8_t> out;
  out.reserve(static_cast<std::size_t>(fileSize));
  std::array<std::uint8_t, 65536> buf{};
  for (;;) {
    const host::fsapi::Count n = host::fsapi::read(fd.get(), buf.data(), buf.size());
    if (n < 0) {
      if (errno == EINTR) continue;
      return std::nullopt;
    }
    if (n == 0) break;
    if (out.size() + static_cast<std::size_t>(n) > maxBytes) return std::nullopt;
    out.insert(out.end(), buf.data(), buf.data() + n);
  }
  if (expectedSize.has_value() && out.size() != *expectedSize) return std::nullopt;
  return out;
}

std::vector<std::string> findAssetStemMatches(const std::vector<host::Root>& assetRoots,
                                              const std::string& dir,
                                              const std::string& stem) {
  std::vector<std::string> out;
  if (assetRoots.empty() || stem.empty() || stem.find('/') != std::string::npos) return out;
  std::string path = assetRoots[0].dir;
  if (!dir.empty()) {
    if (!isSafeStorageKey(dir)) return out;
    try {
      path = host::confine(assetRoots, assetRoots[0].dir, dir, host::Access::Read, "scandir", true).real;
    } catch (const std::exception&) {
      return out;
    }
  }
  auto d = host::fsapi::opendir(path.c_str());
  if (!d) return out;
  const std::string needle = stem + ".";
  std::vector<std::string> names;
  while (host::fsapi::Entry* e = host::fsapi::readdir(d.get())) {
    const std::string name = e->d_name;
    if (name.size() > needle.size() && name.compare(0, needle.size(), needle) == 0) {
      names.push_back(name);
    }
  }
  std::sort(names.begin(), names.end());
  for (const auto& name : names) {
    host::fsapi::FileStat st{};
    if (host::fsapi::lstat((path + "/" + name).c_str(), &st) != 0 || !S_ISREG(st.st_mode)) continue;
    out.push_back(dir.empty() ? name : dir + "/" + name);
  }
  return out;
}

bool isMediaRef(const Json& value) {
  if (!value.is_object()) return false;
  if (const auto uriIt = value.find("uri"); uriIt != value.end() && uriIt->is_string()) {
    return true;
  }
  const auto typeIt = value.find("type");
  const bool hasMediaType =
      typeIt != value.end() && typeIt->is_string() && normalizeMediaOutputType(typeIt->get<std::string>()).has_value();
  if (!hasMediaType) return false;
  if (const auto idIt = value.find("asset_id"); idIt != value.end() && idIt->is_string() && !idIt->get<std::string>().empty()) {
    return true;
  }
  if (const auto dataIt = value.find("data"); dataIt != value.end() && (dataIt->is_binary() || dataIt->is_string())) {
    return true;
  }
  return false;
}

bool isMediaRefList(const Json& value) {
  if (!value.is_array() || value.empty()) return false;
  return std::all_of(value.begin(), value.end(), isMediaRef);
}

bool isBinaryPayload(const Json& value) {
  if (value.is_binary()) return true;
  if (value.is_array()) {
    return std::any_of(value.begin(), value.end(), [](const Json& item) { return item.is_binary(); });
  }
  return false;
}

}  // namespace

std::optional<std::string> normalizeMediaOutputType(std::string_view outputType) {
  if (outputType == "ImageRef" || outputType == "image") return std::string("image");
  if (outputType == "AudioRef" || outputType == "audio") return std::string("audio");
  if (outputType == "VideoRef" || outputType == "video") return std::string("video");
  if (outputType == "Model3DRef" || outputType == "model_3d") return std::string("model_3d");
  return std::nullopt;
}

std::string extensionForMediaType(std::string_view mediaType) {
  if (mediaType == "image") return ".png";
  if (mediaType == "audio") return ".wav";
  if (mediaType == "video") return ".mp4";
  if (mediaType == "model_3d") return ".glb";
  return {};
}

std::string mimeForMediaType(std::string_view mediaType) {
  if (mediaType == "image") return "image/png";
  if (mediaType == "audio") return "audio/wav";
  if (mediaType == "video") return "video/mp4";
  if (mediaType == "model_3d") return "model/gltf-binary";
  return "application/octet-stream";
}

std::optional<std::string> mimeForFormat(std::string_view format) {
  static const std::unordered_map<std::string_view, std::string_view> kMap = {
      {"png", "image/png"},
      {"jpg", "image/jpeg"},
      {"jpeg", "image/jpeg"},
      {"webp", "image/webp"},
      {"gif", "image/gif"},
      {"bmp", "image/bmp"},
      {"tiff", "image/tiff"},
      {"wav", "audio/wav"},
      {"mp3", "audio/mpeg"},
      {"flac", "audio/flac"},
      {"ogg", "audio/ogg"},
      {"opus", "audio/opus"},
      {"m4a", "audio/mp4"},
      {"mp4", "video/mp4"},
      {"webm", "video/webm"},
      {"mov", "video/quicktime"},
      {"mkv", "video/x-matroska"},
      {"avi", "video/x-msvideo"},
      {"glb", "model/gltf-binary"},
      {"gltf", "model/gltf+json"},
      {"obj", "model/obj"},
      {"stl", "model/stl"},
      {"ply", "model/mesh"},
      {"fbx", "application/octet-stream"},
  };
  const auto it = kMap.find(format);
  if (it == kMap.end()) return std::nullopt;
  return std::string(it->second);
}

std::optional<std::string> refFormat(const Json* ref) {
  if (!ref || !ref->is_object()) return std::nullopt;
  const auto it = ref->find("format");
  if (it == ref->end() || !it->is_string()) return std::nullopt;
  const std::string fmt = toLowerAscii(trimAscii(it->get<std::string>()));
  if (fmt.empty() || fmt.size() > 8) return std::nullopt;
  for (const char c : fmt) {
    const bool ok = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9');
    if (!ok) return std::nullopt;
  }
  return fmt;
}

bool isForbiddenObjectKey(std::string_view key) noexcept {
  return key == "__proto__" || key == "constructor" || key == "prototype";
}

void stripForbiddenKeys(Json& value) {
  std::vector<Json*> stack{&value};
  while (!stack.empty()) {
    Json* cur = stack.back();
    stack.pop_back();
    if (cur->is_object()) {
      for (auto it = cur->begin(); it != cur->end();) {
        if (isForbiddenObjectKey(it.key())) {
          it = cur->erase(it);
        } else {
          if (it->is_structured()) stack.push_back(&*it);
          ++it;
        }
      }
    } else if (cur->is_array()) {
      for (Json& item : *cur) {
        if (item.is_structured()) stack.push_back(&item);
      }
    }
  }
}

std::vector<std::string> implicitSecrets(std::string_view nodeType) {
  if (nodeType.starts_with("huggingface.")) {
    return {"HF_TOKEN"};
  }
  return {};
}

void attachContextBlobs(Json& root, const std::vector<host::ContextBlob>& blobs) {
  if (blobs.empty()) return;
  std::vector<Json*> stack{&root};
  while (!stack.empty()) {
    Json* cur = stack.back();
    stack.pop_back();
    if (cur->is_object()) {
      const auto blobIt = cur->find("__blob__");
      if (blobIt != cur->end() && blobIt->is_number_integer() && cur->size() <= 2) {
        const auto idx = blobIt->get<std::int64_t>();
        if (idx >= 0 && static_cast<std::size_t>(idx) < blobs.size()) {
          *cur = Json::binary(blobs[static_cast<std::size_t>(idx)]);
          continue;
        }
      }
      for (auto it = cur->begin(); it != cur->end(); ++it) {
        if (it->is_structured()) stack.push_back(&*it);
      }
    } else if (cur->is_array()) {
      for (Json& item : *cur) {
        if (item.is_structured()) stack.push_back(&item);
      }
    }
  }
}

void extractContextBlobs(Json& root, std::vector<host::ContextBlob>& blobs) {
  std::vector<Json*> stack{&root};
  while (!stack.empty()) {
    Json* cur = stack.back();
    stack.pop_back();
    if (cur->is_binary()) {
      const std::size_t idx = blobs.size();
      blobs.push_back(std::move(cur->get_binary()));
      *cur = Json{{"__blob__", idx}};
    } else if (cur->is_object()) {
      for (auto it = cur->begin(); it != cur->end(); ++it) {
        if (it->is_structured() || it->is_binary()) stack.push_back(&*it);
      }
    } else if (cur->is_array()) {
      for (Json& item : *cur) {
        if (item.is_structured() || item.is_binary()) stack.push_back(&item);
      }
    }
  }
}

PythonNodeExecutor::PythonNodeExecutor(ExecutorHostConfig config) : config_(std::move(config)) {
  std::vector<std::pair<std::string, bool>> readDirs;
  if (!config_.workspaceDir.empty()) readDirs.emplace_back(config_.workspaceDir, false);
  for (const auto& r : config_.readRoots) {
    if (!r.empty()) readDirs.emplace_back(r, false);
  }
  fileReadRoots_ = host::canonicalRoots(readDirs);
  if (!config_.workspaceDir.empty()) {
    host::reserveWorkspace(fileReadRoots_, config_.workspaceDir);
  }

  if (!config_.assetDir.empty()) {
    assetReadRoots_ = host::canonicalRoots({{config_.assetDir, false}});
    assetWriteRoots_ = host::canonicalRoots({{config_.assetDir, true}});
  }

  std::vector<std::pair<std::string, bool>> localPathDirs = readDirs;
  if (!config_.assetDir.empty()) localPathDirs.emplace_back(config_.assetDir, false);
  assetLocalPathRoots_ = host::canonicalRoots(localPathDirs);
  if (!config_.workspaceDir.empty()) {
    host::reserveWorkspace(assetLocalPathRoots_, config_.workspaceDir);
  }

  if (!config_.packageAssetsDir.empty()) {
    packageAssetRoots_ = host::canonicalRoots({{config_.packageAssetsDir, false}});
  }
  if (!config_.packageMediaCacheDir.empty()) {
    packageMediaCacheRoots_ = host::canonicalRoots({{config_.packageMediaCacheDir, false}});
  }
}

PreparedExecution PythonNodeExecutor::prepareExecution(
    std::string_view nodeType,
    const Json& inputs,
    const std::vector<host::ContextBlob>& inputBlobs,
    const std::vector<std::string>& requiredSettings,
    std::stop_token stop) const {
  PreparedExecution prepared;
  if (inputs.is_object()) {
    Json hydrated = inputs;
    attachContextBlobs(hydrated, inputBlobs);
    for (auto it = hydrated.begin(); it != hydrated.end(); ++it) {
      const std::string& key = it.key();
      if (key == "_secrets" || key.starts_with("__") || isForbiddenObjectKey(key)) {
        continue;
      }
      prepared.fields[key] = std::move(*it);
    }
  }

  std::vector<std::string> keysToErase;
  for (auto it = prepared.fields.begin(); it != prepared.fields.end(); ++it) {
    const std::string& key = it.key();
    const Json& val = *it;
    if (isMediaRef(val)) {
      if (auto bytes = loadMediaRefBytes(val, stop); bytes.has_value()) {
        prepared.blobs[key] = Json::binary(std::move(*bytes));
        keysToErase.push_back(key);
      }
      continue;
    }
    if (isMediaRefList(val)) {
      Json blobList = Json::array();
      bool allLoaded = true;
      for (const Json& item : val) {
        auto bytes = loadMediaRefBytes(item, stop);
        if (!bytes.has_value()) {
          allLoaded = false;
          break;
        }
        blobList.push_back(Json::binary(std::move(*bytes)));
      }
      if (allLoaded) {
        prepared.blobs[key] = std::move(blobList);
        keysToErase.push_back(key);
      }
    }
  }
  for (const auto& key : keysToErase) {
    prepared.fields.erase(key);
  }

  std::set<std::string> secretKeys(requiredSettings.begin(), requiredSettings.end());
  for (const auto& implicitKey : implicitSecrets(nodeType)) {
    secretKeys.insert(implicitKey);
  }
  for (const auto& key : secretKeys) {
    const auto found = config_.secrets.find(key);
    if (found != config_.secrets.end() && !found->second.empty()) {
      prepared.secrets[key] = found->second;
    }
  }
  return prepared;
}

std::optional<std::vector<std::uint8_t>> PythonNodeExecutor::loadMediaRefBytes(
    const Json& ref,
    std::stop_token stop) const {
  if (!ref.is_object()) return std::nullopt;

  // 1. Inline data (binary blob attached from ContextBlob, or data:/base64 string).
  if (const auto dataIt = ref.find("data"); dataIt != ref.end()) {
    if (dataIt->is_binary() && !dataIt->get_binary().empty()) {
      return dataIt->get_binary();
    }
    if (dataIt->is_string()) {
      const std::string& str = dataIt->get_ref<const std::string&>();
      if (!str.empty()) {
        return str.starts_with("data:") ? decodeDataUri(str) : decodeBase64(str);
      }
    }
  }

  const std::string uri =
      (ref.contains("uri") && ref["uri"].is_string()) ? ref["uri"].get<std::string>() : std::string();
  const std::string assetId =
      (ref.contains("asset_id") && ref["asset_id"].is_string()) ? ref["asset_id"].get<std::string>() : std::string();
  const std::string mediaType =
      (ref.contains("type") && ref["type"].is_string()) ? ref["type"].get<std::string>() : std::string();

  if (uri.empty() && assetId.empty()) return std::nullopt;

  // 2. data: URI.
  if (uri.starts_with("data:")) {
    return decodeDataUri(uri);
  }

  // 3. package:// URI confined to packageAssetsDir (+ optional offline media cache).
  if (uri.starts_with(kPackageUriPrefix)) {
    return loadPackageAssetBytes(uri);
  }

  // 4. asset://, /api/storage/, or bare asset_id.
  if (uri.starts_with(kAssetUriPrefix) || uri.starts_with(kStorageApiPrefix) || (uri.empty() && !assetId.empty())) {
    return loadAssetBytes(uri, assetId, mediaType, stop);
  }

  // 5. file:// URI or absolute host path confined to workspaceDir + readRoots.
  if (uri.starts_with("file://") || isAbsoluteHostPath(uri)) {
    return loadConfinedLocalFile(uri, fileReadRoots_, config_.workspaceDir, /*noSymlinks=*/false);
  }

  return std::nullopt;
}

std::optional<std::vector<std::uint8_t>> PythonNodeExecutor::loadAssetBytes(
    std::string_view uri,
    std::string_view assetId,
    std::string_view mediaType,
    std::stop_token stop) const {
  const std::string lookupUri =
      !uri.empty() ? std::string(uri) : (std::string(kAssetUriPrefix) + std::string(assetId));

  // Try daemon/embedder assetLocalPath callback first when configured.
  if (config_.assetLocalPath && !assetLocalPathRoots_.empty()) {
    struct LocalPathWait {
      std::mutex mutex;
      std::condition_variable cv;
      bool done = false;
      std::string path;
    };
    auto waitState = std::make_shared<LocalPathWait>();
    config_.assetLocalPath(lookupUri, [waitState](std::string path) {
      {
        std::lock_guard lock(waitState->mutex);
        waitState->path = std::move(path);
        waitState->done = true;
      }
      waitState->cv.notify_all();
    });
    std::stop_callback stopWake(stop, [waitState] { waitState->cv.notify_all(); });
    std::string resolvedPath;
    {
      std::unique_lock lock(waitState->mutex);
      waitState->cv.wait_for(lock, std::chrono::seconds(10), [&] {
        return waitState->done || stop.stop_requested();
      });
      if (waitState->done) resolvedPath = waitState->path;
    }
    if (!resolvedPath.empty()) {
      if (auto bytes = loadConfinedLocalFile(resolvedPath, assetLocalPathRoots_, config_.workspaceDir, false)) {
        return bytes;
      }
    }
  }

  if (assetReadRoots_.empty()) return std::nullopt;

  auto tryKey = [&](const std::string& key) -> std::optional<std::vector<std::uint8_t>> {
    if (!isSafeStorageKey(key)) return std::nullopt;
    return readRegularFileConfined(assetReadRoots_, assetReadRoots_[0].dir, key, /*noSymlinks=*/true,
                                   kMaxMediaReadBytes);
  };

  std::string key;
  if (uri.starts_with(kAssetUriPrefix)) {
    key = std::string(uri.substr(kAssetUriPrefix.size()));
  } else if (uri.starts_with(kStorageApiPrefix)) {
    key = std::string(uri.substr(kStorageApiPrefix.size()));
  } else if (!assetId.empty()) {
    key = std::string(assetId);
  }
  const std::size_t qPos = key.find_first_of("?#");
  if (qPos != std::string::npos) key.resize(qPos);

  if (!key.empty()) {
    if (auto direct = tryKey(key); direct.has_value()) return direct;
  }

  // Try resolving bare stem `<id>` to `<id>.<ext>` or `<userId>/<id>.<ext>`.
  const std::string stem = !assetId.empty() ? std::string(assetId) : key;
  if (!stem.empty() && stem.find('/') == std::string::npos && stem.find('.') == std::string::npos) {
    for (const auto& match : findAssetStemMatches(assetReadRoots_, "", stem)) {
      if (auto bytes = tryKey(match); bytes.has_value()) return bytes;
    }
    if (!config_.userId.empty() && isSafeStorageKey(config_.userId)) {
      for (const auto& match : findAssetStemMatches(assetReadRoots_, config_.userId, stem)) {
        if (auto bytes = tryKey(match); bytes.has_value()) return bytes;
      }
    }
    // Fallback candidate extensions matching media-ref-bytes.ts.
    const std::string kind = toLowerAscii(mediaType);
    static const std::unordered_map<std::string, std::vector<std::string>> kExts = {
        {"image", {"png", "jpg", "jpeg", "webp", "gif", "bmp", "svg"}},
        {"audio", {"wav", "mp3", "ogg", "m4a", "aac", "flac"}},
        {"video", {"mp4", "webm", "mov", "avi", "mpeg", "mkv"}},
        {"model_3d", {"glb", "gltf", "obj", "fbx"}},
        {"model3d", {"glb", "gltf", "obj", "fbx"}},
    };
    if (const auto it = kExts.find(kind); it != kExts.end()) {
      for (const auto& ext : it->second) {
        if (auto bytes = tryKey(stem + "." + ext); bytes.has_value()) return bytes;
      }
    }
  }
  return std::nullopt;
}

std::optional<std::vector<std::uint8_t>> PythonNodeExecutor::loadPackageAssetBytes(
    std::string_view packageUri) const {
  if (packageAssetRoots_.empty() || !packageUri.starts_with(kPackageUriPrefix)) return std::nullopt;
  const std::string key(packageUri.substr(kPackageUriPrefix.size()));
  if (!isSafeStorageKey(key)) return std::nullopt;
  if (auto direct = readRegularFileConfined(packageAssetRoots_, packageAssetRoots_[0].dir, key,
                                            /*noSymlinks=*/true, kMaxMediaReadBytes)) {
    return direct;
  }

  // Fallback to content-addressed packageMediaCacheDir via <pkg>.media.json.
  if (packageMediaCacheRoots_.empty()) return std::nullopt;
  const std::size_t slash = key.find('/');
  if (slash == std::string::npos || slash == 0 || slash + 1 >= key.size()) return std::nullopt;
  const std::string pkg = key.substr(0, slash);
  const std::string relPath = key.substr(slash + 1);
  if (pkg == "." || pkg == "..") return std::nullopt;
  const auto manifestBytes = readRegularFileConfined(
      packageAssetRoots_, packageAssetRoots_[0].dir, pkg + ".media.json", /*noSymlinks=*/true,
      kMaxManifestBytes);
  if (!manifestBytes) return std::nullopt;
  const Json parsed = Json::parse(manifestBytes->begin(), manifestBytes->end(), nullptr, false);
  if (!parsed.is_object() || parsed.value("version", 0) != 1) return std::nullopt;
  const auto filesIt = parsed.find("files");
  if (filesIt == parsed.end() || !filesIt->is_object()) return std::nullopt;
  const auto entryIt = filesIt->find(relPath);
  if (entryIt == filesIt->end() || !entryIt->is_object()) return std::nullopt;
  const auto shaIt = entryIt->find("sha256");
  const auto sizeIt = entryIt->find("size");
  if (shaIt == entryIt->end() || !shaIt->is_string() || sizeIt == entryIt->end() ||
      (!sizeIt->is_number_integer() && !sizeIt->is_number_unsigned())) {
    return std::nullopt;
  }
  const std::string sha = shaIt->get<std::string>();
  if (!isLowerHex64(sha)) return std::nullopt;
  if (sizeIt->is_number_integer() && sizeIt->get<std::int64_t>() < 0) return std::nullopt;
  const std::uint64_t expectedSize = sizeIt->get<std::uint64_t>();
  if (expectedSize > kMaxMediaReadBytes) return std::nullopt;
  const std::string cacheKey = sha + packageMediaExt(relPath);
  return readRegularFileConfined(packageMediaCacheRoots_, packageMediaCacheRoots_[0].dir, cacheKey,
                                 /*noSymlinks=*/true, kMaxMediaReadBytes, expectedSize);
}

std::optional<std::vector<std::uint8_t>> PythonNodeExecutor::loadConfinedLocalFile(
    std::string_view uriOrPath,
    const std::vector<host::Root>& roots,
    const std::string& cwd,
    bool noSymlinks) const {
  if (roots.empty()) return std::nullopt;
  std::string localPath;
  if (uriOrPath.starts_with("file://")) {
    auto converted = fileUriToHostPath(uriOrPath);
    if (!converted) return std::nullopt;
    localPath = std::move(*converted);
  } else if (isAbsoluteHostPath(uriOrPath)) {
    localPath = std::string(uriOrPath);
  } else {
    return std::nullopt;
  }
  const std::string baseCwd = !cwd.empty() ? cwd : roots[0].dir;
  return readRegularFileConfined(roots, baseCwd, localPath, noSymlinks, kMaxMediaReadBytes);
}

Json PythonNodeExecutor::storeOrInlineBlob(
    const std::vector<std::uint8_t>& bytes,
    const Json* carriedRef,
    const std::optional<std::string>& mediaType) const {
  Json out = (carriedRef && carriedRef->is_object()) ? *carriedRef : Json::object();
  stripForbiddenKeys(out);

  if (!assetWriteRoots_.empty()) {
    const auto format = refFormat(carriedRef);
    const std::string ext = format ? ("." + *format) : (mediaType ? extensionForMediaType(*mediaType) : std::string());
    const std::string id = randomHex32();
    const std::string filename = id + ext;
    host::writeAssetNow(processDestinationQueue(), assetWriteRoots_, filename, bytes);
    out["uri"] = std::string(kAssetUriPrefix) + id;
    out["asset_id"] = id;
    if (mediaType) out["type"] = *mediaType;
    if (format) out["format"] = *format;
    if (const auto dataIt = out.find("data"); dataIt != out.end() && isBinaryPayload(*dataIt)) {
      out.erase(dataIt);
    }
    return out;
  }

  // No assetDir: keep inline bytes via Json::binary (extracted to ContextBlob).
  if (mediaType) out["type"] = *mediaType;
  out["data"] = Json::binary(bytes);
  return out;
}

MaterializedOutputs PythonNodeExecutor::materializeOutputs(
    const Json& rawOutputs,
    const std::map<std::string, std::vector<std::uint8_t>>& rawBlobs,
    const std::map<std::string, std::string>& outputTypes) const {
  MaterializedOutputs result;
  if (rawOutputs.is_object()) {
    result.outputs = rawOutputs;
    stripForbiddenKeys(result.outputs);
  }

  std::map<std::string, const std::vector<std::uint8_t>*> nestedBlobs;
  for (const auto& [name, blobBytes] : rawBlobs) {
    if (isForbiddenObjectKey(name)) continue;

    const bool hasOutputSlot = result.outputs.contains(name);
    const auto typeIt = outputTypes.find(name);
    const bool hasDeclaredType = typeIt != outputTypes.end();

    if (name != "output" && !hasOutputSlot && !hasDeclaredType) {
      nestedBlobs.emplace(name, &blobBytes);
      continue;
    }

    const std::optional<std::string> mediaType =
        hasDeclaredType ? normalizeMediaOutputType(typeIt->second) : std::nullopt;
    const Json* carried = (hasOutputSlot && result.outputs[name].is_object()) ? &result.outputs[name] : nullptr;

    if (mediaType) {
      result.outputs[name] = storeOrInlineBlob(blobBytes, carried, mediaType);
    } else if (carried && carried->contains("type") && (*carried)["type"].is_string()) {
      const auto carriedMedia = normalizeMediaOutputType((*carried)["type"].get<std::string>());
      if (carriedMedia) {
        result.outputs[name] = storeOrInlineBlob(blobBytes, carried, carriedMedia);
      } else {
        result.outputs[name] = Json::binary(blobBytes);
      }
    } else {
      result.outputs[name] = Json::binary(blobBytes);
    }
  }

  // Reattach nested `blob://<key>` references across the output tree.
  if (!nestedBlobs.empty()) {
    std::vector<Json*> stack{&result.outputs};
    while (!stack.empty()) {
      Json* cur = stack.back();
      stack.pop_back();
      if (cur->is_object()) {
        if (const auto uriIt = cur->find("uri"); uriIt != cur->end() && uriIt->is_string()) {
          const std::string& uri = uriIt->get_ref<const std::string&>();
          if (uri.starts_with(kBlobUriPrefix)) {
            const std::string key = uri.substr(kBlobUriPrefix.size());
            if (const auto found = nestedBlobs.find(key); found != nestedBlobs.end()) {
              std::optional<std::string> mediaType;
              if (const auto tIt = cur->find("type"); tIt != cur->end() && tIt->is_string()) {
                mediaType = normalizeMediaOutputType(tIt->get<std::string>());
              }
              *cur = storeOrInlineBlob(*found->second, cur, mediaType);
              continue;
            }
          }
        }
        for (auto it = cur->begin(); it != cur->end(); ++it) {
          if (it->is_structured()) stack.push_back(&*it);
        }
      } else if (cur->is_array()) {
        for (Json& item : *cur) {
          if (item.is_structured()) stack.push_back(&item);
        }
      }
    }
  }

  extractContextBlobs(result.outputs, result.blobs);
  return result;
}

}  // namespace gr::python
