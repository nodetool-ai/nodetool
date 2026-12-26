#include <nodetool/app_host/app_host.h>

#include <nodetool/documents/local.h>
#include <nodetool/documents/server.h>
#include <nodetool/media/local.h>
#include <nodetool/media/remote.h>
#include <nodetool/net/client.h>
#include <nodetool/net/egress.h>
#include <nodetool/rows/local.h>
#include <nodetool/rows/server.h>
#include <nodetool/session/transport.h>

#if defined(NODETOOL_APP_HOST_DAEMON)
#include <nodetool/daemon/client.h>
#include <nodetool/daemon/generic_ops.h>
#include <nodetool/daemon/wire/messages.h>
#endif

#include <QCoreApplication>
#include <QCryptographicHash>
#include <QDir>
#include <QJsonDocument>
#include <QJsonObject>
#include <QScopedValueRollback>
#include <QThread>
#include <QUrl>

#include <algorithm>
#include <array>
#include <atomic>
#include <cctype>
#include <chrono>
#include <fstream>
#include <mutex>
#include <optional>
#include <string_view>
#include <utility>

namespace nodetool::app {
namespace {

namespace fs = std::filesystem;

nodetool::documents::DocumentGrants allDocumentGrants(const std::string& ownerId) {
    using nodetool::documents::DocumentKind;
    nodetool::documents::DocumentGrants grants;
    grants.ownerId = ownerId;
    grants.readDocuments = {
        DocumentKind::Workflow,
        DocumentKind::Script,
        DocumentKind::Storyboard,
        DocumentKind::ImageDocument,
        DocumentKind::Timeline,
        DocumentKind::JsScript,
        DocumentKind::Application,
    };
    grants.writeDocuments = grants.readDocuments;
    return grants;
}

nodetool::rows::RowGrants allRowGrants(const std::string& ownerId) {
    using nodetool::rows::DocumentKind;
    using nodetool::rows::Kind;
    nodetool::rows::RowGrants grants;
    grants.ownerId = ownerId;
    grants.readRows = {
        Kind::Asset,
        Kind::Workflow,
        Kind::Job,
        Kind::Thread,
        Kind::Message,
        Kind::Script,
        Kind::Storyboard,
        Kind::ImageDocument,
        Kind::Timeline,
        Kind::Entity,
        Kind::Project,
        Kind::Setting,
    };
    grants.readDocuments = {
        DocumentKind::Workflow,
        DocumentKind::Script,
        DocumentKind::Storyboard,
        DocumentKind::ImageDocument,
        DocumentKind::Timeline,
        DocumentKind::JsScript,
        DocumentKind::Application,
    };
    return grants;
}

nodetool::ShutdownStatus worstStatus(nodetool::ShutdownStatus a, nodetool::ShutdownStatus b) noexcept {
    if (a == nodetool::ShutdownStatus::TimedOut || b == nodetool::ShutdownStatus::TimedOut) {
        return nodetool::ShutdownStatus::TimedOut;
    }
    return nodetool::ShutdownStatus::Complete;
}

std::vector<std::string> defaultKnownSecretNames() {
    return {
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "GEMINI_API_KEY",
        "FAL_API_KEY",
        "REPLICATE_API_TOKEN",
        "ELEVENLABS_API_KEY",
        "HF_TOKEN",
        "OPENROUTER_API_KEY",
        "GROQ_API_KEY",
        "DEEPSEEK_API_KEY",
        "MISTRAL_API_KEY",
        "XAI_API_KEY",
        "KIE_API_KEY",
        "HIGGSFIELD_API_KEY_ID",
        "HIGGSFIELD_API_KEY_SECRET",
        "RUNPOD_API_KEY",
        "MINIMAX_API_KEY",
        "TOPAZ_API_KEY",
        "REVE_API_KEY",
        "ATLASCLOUD_API_KEY",
        "TOGETHER_API_KEY",
        "SERPAPI_API_KEY",
        "MESHY_API_KEY",
        "RODIN_API_KEY",
        "TRELLIS_API_KEY",
        "TRIPO_API_KEY",
        "HUNYUAN3D_API_KEY",
        "SHAP_E_API_KEY",
        "POINT_E_API_KEY",
        "APIFY_API_TOKEN",
        "CALENDLY_API_TOKEN",
        "COMFY_API_KEY",
        "COMFY_WORKER_TOKEN",
    };
}

fs::path toFsPath(const QString& path) {
    if (path.isEmpty()) {
        return {};
    }
    const QByteArray utf8 = path.toUtf8();
    return fs::path(
        std::u8string_view(reinterpret_cast<const char8_t*>(utf8.constData()), static_cast<std::size_t>(utf8.size())));
}

std::string toLowerAscii(std::string_view text) {
    std::string out(text);
    std::ranges::transform(out, out.begin(), [](unsigned char ch) { return static_cast<char>(std::tolower(ch)); });
    return out;
}

bool isSafeSinglePathComponent(std::string_view name) noexcept {
    if (name.empty() || name == "." || name == "..") {
        return false;
    }
    for (const char ch : name) {
        if (ch == '/' || ch == '\\' || ch == '\0') {
            return false;
        }
    }
    return true;
}

bool hasPathWithinRoot(const fs::path& candidate, const fs::path& root) {
    if (candidate.empty() || root.empty()) {
        return false;
    }
    auto cIt = candidate.begin();
    auto rIt = root.begin();
    for (; rIt != root.end(); ++rIt, ++cIt) {
        if (cIt == candidate.end() || *cIt != *rIt) {
            return false;
        }
    }
    return true;
}

bool isWithinAuthorizedRoots(const fs::path& canonicalPath, const std::vector<fs::path>& canonicalRoots) {
    for (const auto& root : canonicalRoots) {
        if (hasPathWithinRoot(canonicalPath, root)) {
            return true;
        }
    }
    return false;
}

std::string inferContentTypeFromExtension(const fs::path& filePath) {
    const std::string ext = toLowerAscii(filePath.extension().string());
    if (ext == ".mp4" || ext == ".m4v") { return "video/mp4"; }
    if (ext == ".webm") { return "video/webm"; }
    if (ext == ".mov") { return "video/quicktime"; }
    if (ext == ".avi") { return "video/x-msvideo"; }
    if (ext == ".mkv") { return "video/x-matroska"; }
    if (ext == ".wav") { return "audio/wav"; }
    if (ext == ".mp3") { return "audio/mpeg"; }
    if (ext == ".ogg") { return "audio/ogg"; }
    if (ext == ".flac") { return "audio/flac"; }
    if (ext == ".m4a") { return "audio/mp4"; }
    if (ext == ".aac") { return "audio/aac"; }
    if (ext == ".png") { return "image/png"; }
    if (ext == ".jpg" || ext == ".jpeg") { return "image/jpeg"; }
    if (ext == ".webp") { return "image/webp"; }
    if (ext == ".gif") { return "image/gif"; }
    if (ext == ".svg") { return "image/svg+xml"; }
    if (ext == ".glb") { return "model/gltf-binary"; }
    if (ext == ".gltf") { return "model/gltf+json"; }
    return "application/octet-stream";
}

std::string extensionForContentType(std::string_view contentType) {
    const std::string lower = toLowerAscii(contentType);
    if (lower == "video/mp4") { return ".mp4"; }
    if (lower == "video/webm") { return ".webm"; }
    if (lower == "video/quicktime") { return ".mov"; }
    if (lower == "audio/wav" || lower == "audio/x-wav") { return ".wav"; }
    if (lower == "audio/mpeg" || lower == "audio/mp3") { return ".mp3"; }
    if (lower == "audio/ogg") { return ".ogg"; }
    if (lower == "audio/flac" || lower == "audio/x-flac") { return ".flac"; }
    if (lower == "audio/aac") { return ".aac"; }
    if (lower == "audio/mp4" || lower == "audio/x-m4a") { return ".m4a"; }
    if (lower == "image/png") { return ".png"; }
    if (lower == "image/jpeg" || lower == "image/jpg") { return ".jpg"; }
    if (lower == "image/webp") { return ".webp"; }
    if (lower == "image/gif") { return ".gif"; }
    if (lower == "image/svg+xml") { return ".svg"; }
    if (lower == "model/gltf-binary") { return ".glb"; }
    if (lower == "model/gltf+json") { return ".gltf"; }
    return {};
}

bool moduleDirHasFiles(const fs::path& dir, const char* binName, const char* manifestName) {
    std::error_code ec;
    return !dir.empty() && fs::is_regular_file(dir / binName, ec) && !ec &&
           fs::is_regular_file(dir / manifestName, ec) && !ec;
}

fs::path discoverModuleDir(const char* binName, const char* manifestName) {
    std::vector<fs::path> candidates;
    if (QCoreApplication::instance()) {
        const fs::path appDir = toFsPath(QCoreApplication::applicationDirPath());
        if (!appDir.empty()) {
            candidates.push_back(appDir);
            candidates.push_back(appDir / "modules");
            candidates.push_back(appDir / ".." / "Resources" / "modules");
            fs::path probe = appDir;
            for (int depth = 0; depth < 6 && !probe.empty(); ++depth) {
                candidates.push_back(probe / "native" / "datastore" / "build" / "modules");
                candidates.push_back(probe / "datastore" / "build" / "modules");
                const fs::path parent = probe.parent_path();
                if (parent == probe) {
                    break;
                }
                probe = parent;
            }
        }
    }
    std::error_code ec;
    const fs::path cwd = fs::current_path(ec);
    if (!ec && !cwd.empty()) {
        candidates.push_back(cwd / "native" / "datastore" / "build" / "modules");
        candidates.push_back(cwd / "datastore" / "build" / "modules");
    }
    for (const auto& candidate : candidates) {
        if (moduleDirHasFiles(candidate, binName, manifestName)) {
            std::error_code canonEc;
            const fs::path canon = fs::weakly_canonical(candidate, canonEc);
            return canonEc ? candidate.lexically_normal() : canon;
        }
    }
    return {};
}

std::optional<fs::path> resolveRegularFileInRoots(const fs::path& candidate,
                                                  const std::vector<fs::path>& canonicalRoots) {
    std::error_code ec;
    if (candidate.empty() || !fs::is_regular_file(candidate, ec) || ec) {
        return std::nullopt;
    }
    const fs::path canonical = fs::canonical(candidate, ec);
    if (ec || !isWithinAuthorizedRoots(canonical, canonicalRoots)) {
        return std::nullopt;
    }
    return canonical;
}

fs::path normalizeCanonicalPath(const fs::path& path) {
    if (path.empty()) {
        return {};
    }
    std::error_code ec;
    const fs::path canon = fs::weakly_canonical(path, ec);
    return (ec || canon.empty()) ? path.lexically_normal() : canon;
}

void appendUniqueExistingDir(std::vector<fs::path>& out, const fs::path& dir) {
    if (dir.empty()) {
        return;
    }
    std::error_code ec;
    if (!fs::is_directory(dir, ec) || ec) {
        return;
    }
    const fs::path normalized = normalizeCanonicalPath(dir);
    if (normalized.empty()) {
        return;
    }
    if (std::ranges::find(out, normalized) == out.end()) {
        out.push_back(normalized);
    }
}

std::vector<fs::path> discoverPackageAssetRoots() {
    std::vector<fs::path> roots;
    if (const QString fromEnv = qEnvironmentVariable("NODETOOL_PACKAGE_ASSETS_DIR").trimmed(); !fromEnv.isEmpty()) {
        appendUniqueExistingDir(roots, toFsPath(fromEnv));
    }
    if (const QString examplesEnv = qEnvironmentVariable("NODETOOL_EXAMPLES_DIR").trimmed(); !examplesEnv.isEmpty()) {
        const fs::path examplesDir = toFsPath(examplesEnv);
        appendUniqueExistingDir(roots, examplesDir.parent_path() / "assets");
        appendUniqueExistingDir(roots, examplesDir.parent_path().parent_path() / "assets");
    }

    auto probeRepoAncestors = [&](fs::path probe) {
        for (int depth = 0; depth < 7 && !probe.empty(); ++depth) {
            appendUniqueExistingDir(roots, probe / "packages" / "base-nodes" / "nodetool" / "assets");
            const fs::path parent = probe.parent_path();
            if (parent == probe) {
                break;
            }
            probe = parent;
        }
    };

    if (QCoreApplication::instance() != nullptr) {
        const fs::path appDir = toFsPath(QCoreApplication::applicationDirPath());
        if (!appDir.empty()) {
            appendUniqueExistingDir(roots, appDir / "assets");
            appendUniqueExistingDir(roots, appDir / ".." / "Resources" / "assets");
            appendUniqueExistingDir(roots, appDir / ".." / "Resources" / "backend" / "assets");
            appendUniqueExistingDir(roots, appDir / ".." / "share" / "nodetool" / "assets");
            probeRepoAncestors(appDir);
        }
    }

    std::error_code ec;
    const fs::path cwd = fs::current_path(ec);
    if (!ec && !cwd.empty()) {
        probeRepoAncestors(cwd);
    }
    return roots;
}

fs::path packageMediaCacheDir() {
    if (const QString override = qEnvironmentVariable("NODETOOL_PACKAGE_MEDIA_CACHE").trimmed(); !override.isEmpty()) {
        return toFsPath(override).lexically_normal();
    }
    if (const QString cacheOverride = qEnvironmentVariable("NODETOOL_CACHE_DIR").trimmed(); !cacheOverride.isEmpty()) {
        return (toFsPath(cacheOverride) / "package-media").lexically_normal();
    }
#if defined(_WIN32)
    if (const QString localAppData = qEnvironmentVariable("LOCALAPPDATA").trimmed(); !localAppData.isEmpty()) {
        return (toFsPath(localAppData) / "nodetool" / "cache" / "package-media").lexically_normal();
    }
    if (const QString profile = qEnvironmentVariable("USERPROFILE").trimmed(); !profile.isEmpty()) {
        return (toFsPath(profile) / "AppData" / "Local" / "nodetool" / "cache" / "package-media").lexically_normal();
    }
#else
    if (const QString xdgCache = qEnvironmentVariable("XDG_CACHE_HOME").trimmed(); !xdgCache.isEmpty()) {
        const fs::path base = toFsPath(xdgCache);
        if (base.is_absolute()) {
            return (base / "nodetool" / "package-media").lexically_normal();
        }
    }
    if (const QString home = qEnvironmentVariable("HOME").trimmed(); !home.isEmpty()) {
        return (toFsPath(home) / ".cache" / "nodetool" / "package-media").lexically_normal();
    }
#endif
    return {};
}

constexpr std::string_view kPackageMediaOrigin = "https://media.nodetool.ai";
constexpr std::uint64_t kMaxPackageMediaManifestBytes = std::uint64_t{16} << 20U;
constexpr std::uint64_t kMaxPackageMediaObjectBytes = nodetool::net::kDefaultMaxResponseBytes;

struct PackageMediaManifestEntry {
    std::string baseUrl;
    std::string sha256;
    std::uint64_t size = 0;
};

bool isLowerHexSha256(std::string_view value) noexcept {
    if (value.size() != 64) {
        return false;
    }
    for (const char ch : value) {
        if (!((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f'))) {
            return false;
        }
    }
    return true;
}

bool isSafePackageMediaExtension(std::string_view ext) noexcept {
    if (ext.size() < 2 || ext.size() > 9 || ext[0] != '.') {
        return false;
    }
    for (std::size_t i = 1; i < ext.size(); ++i) {
        const char ch = ext[i];
        if (!((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'z'))) {
            return false;
        }
    }
    return true;
}

std::string normalizePackageMediaBaseUrl(std::string_view raw) {
    const QUrl url(QString::fromUtf8(raw.data(), static_cast<qsizetype>(raw.size())), QUrl::StrictMode);
    if (!url.isValid() || url.scheme() != QStringLiteral("https") ||
        url.host().toLower() != QStringLiteral("media.nodetool.ai") || url.port() != -1 ||
        !url.userInfo().isEmpty() || url.hasQuery() || url.hasFragment()) {
        return {};
    }
    std::string normalized = url.toString(QUrl::FullyEncoded).toStdString();
    if (!normalized.ends_with('/')) {
        normalized.push_back('/');
    }
    return normalized;
}

std::string packageMediaObjectKey(std::string_view relPath, const PackageMediaManifestEntry& entry) {
    const auto lastSlash = relPath.rfind('/');
    const auto lastDot = relPath.rfind('.');
    std::string ext;
    if (lastDot != std::string_view::npos && (lastSlash == std::string_view::npos || lastDot > lastSlash)) {
        ext = toLowerAscii(relPath.substr(lastDot));
    }
    if (isSafePackageMediaExtension(ext)) {
        return entry.sha256 + ext;
    }
    return entry.sha256;
}

std::optional<PackageMediaManifestEntry> readPackageMediaManifestEntry(const fs::path& manifestFile,
                                                                       std::string_view relPath) {
    std::error_code ec;
    const auto fileSize = fs::file_size(manifestFile, ec);
    if (ec || fileSize == 0 || fileSize > kMaxPackageMediaManifestBytes) {
        return std::nullopt;
    }
    std::ifstream in(manifestFile, std::ios::binary);
    if (!in) {
        return std::nullopt;
    }
    QByteArray raw(static_cast<qsizetype>(fileSize), Qt::Uninitialized);
    in.read(raw.data(), static_cast<std::streamsize>(fileSize));
    if (!in || in.gcount() != static_cast<std::streamsize>(fileSize)) {
        return std::nullopt;
    }
    const QJsonDocument doc = QJsonDocument::fromJson(raw);
    if (!doc.isObject()) {
        return std::nullopt;
    }
    const QJsonObject root = doc.object();
    if (root.value(u"version").toInt(-1) != 1) {
        return std::nullopt;
    }
    const std::string baseUrl = normalizePackageMediaBaseUrl(root.value(u"base").toString().toStdString());
    if (baseUrl.empty()) {
        return std::nullopt;
    }
    const QJsonObject files = root.value(u"files").toObject();
    const QJsonValue entryVal = files.value(QString::fromUtf8(relPath.data(), static_cast<qsizetype>(relPath.size())));
    if (!entryVal.isObject()) {
        return std::nullopt;
    }
    const QJsonObject entryObj = entryVal.toObject();
    const std::string sha256 = entryObj.value(u"sha256").toString().toStdString();
    const QJsonValue sizeVal = entryObj.value(u"size");
    if (!isLowerHexSha256(sha256) || !sizeVal.isDouble()) {
        return std::nullopt;
    }
    const double rawSize = sizeVal.toDouble(-1.0);
    if (rawSize < 0.0 || rawSize > static_cast<double>(kMaxPackageMediaObjectBytes) ||
        static_cast<double>(static_cast<std::uint64_t>(rawSize)) != rawSize) {
        return std::nullopt;
    }
    return PackageMediaManifestEntry{
        .baseUrl = baseUrl,
        .sha256 = sha256,
        .size = static_cast<std::uint64_t>(rawSize),
    };
}

// Thread-safe lazy downloader for package media manifest entries.
// Only creates a nodetool::net::Client when an uncached manifest object is requested,
// restricted strictly to https://media.nodetool.ai with redirects disabled and SHA-256 verification.
class PackageMediaDownloader {
public:
    PackageMediaDownloader() = default;
    PackageMediaDownloader(const PackageMediaDownloader&) = delete;
    PackageMediaDownloader& operator=(const PackageMediaDownloader&) = delete;
    PackageMediaDownloader(PackageMediaDownloader&&) = delete;
    PackageMediaDownloader& operator=(PackageMediaDownloader&&) = delete;
    ~PackageMediaDownloader() {
        std::unique_ptr<nodetool::net::Client> client;
        {
            std::scoped_lock lock(m_mutex);
            client = std::move(m_client);
        }
        if (client) {
            (void)client->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
        }
    }

    std::optional<fs::path> fetchToCache(const fs::path& cacheDir, const std::string& key,
                                         const PackageMediaManifestEntry& entry, std::stop_token stop) {
        if (cacheDir.empty() || key.empty() || stop.stop_requested()) {
            return std::nullopt;
        }
        std::error_code ec;
        fs::create_directories(cacheDir, ec);
        if (ec && !fs::is_directory(cacheDir, ec)) {
            return std::nullopt;
        }
        const fs::path canonicalCache = normalizeCanonicalPath(cacheDir);
        const fs::path target = canonicalCache / key;

        if (!fs::is_symlink(target, ec) && !ec && fs::is_regular_file(target, ec) && !ec &&
            fs::file_size(target, ec) == entry.size && !ec) {
            const fs::path canonicalTarget = fs::canonical(target, ec);
            if (!ec && hasPathWithinRoot(canonicalTarget, canonicalCache)) {
                return canonicalTarget;
            }
        }

        nodetool::net::Client* client = ensureClient();
        if (client == nullptr) {
            return std::nullopt;
        }
        nodetool::net::Request req;
        req.method = "GET";
        req.url = entry.baseUrl + key;
        req.maxRedirects = 0;
        req.maxResponseBytes = entry.size;
        req.timeout = std::chrono::seconds(60);

        auto resp = client->send(std::move(req), stop).wait(stop);
        if (!resp || resp.value().head.status != 200) {
            return std::nullopt;
        }
        const auto view = resp.value().body.view();
        if (view.size() != entry.size) {
            return std::nullopt;
        }
        const QByteArray digest = QCryptographicHash::hash(
            QByteArrayView(reinterpret_cast<const char*>(view.data()), static_cast<qsizetype>(view.size())),
            QCryptographicHash::Sha256).toHex();
        if (std::string_view(digest.constData(), static_cast<std::size_t>(digest.size())) != entry.sha256) {
            return std::nullopt;
        }

        const std::uint64_t seq = m_partialSeq.fetch_add(1, std::memory_order_relaxed);
        const fs::path partial = canonicalCache / (key + "." + std::to_string(seq) + ".partial");
        {
            std::ofstream out(partial, std::ios::binary | std::ios::trunc);
            if (!out) {
                return std::nullopt;
            }
            if (!view.empty()) {
                out.write(reinterpret_cast<const char*>(view.data()), static_cast<std::streamsize>(view.size()));
            }
            out.flush();
            if (!out) {
                out.close();
                fs::remove(partial, ec);
                return std::nullopt;
            }
        }
        fs::rename(partial, target, ec);
        if (ec) {
            fs::remove(partial, ec);
            std::error_code checkEc;
            if (fs::is_symlink(target, checkEc) || checkEc || !fs::is_regular_file(target, checkEc) || checkEc ||
                fs::file_size(target, checkEc) != entry.size || checkEc) {
                return std::nullopt;
            }
        }
        const fs::path canonicalTarget = fs::canonical(target, ec);
        if (ec || !hasPathWithinRoot(canonicalTarget, canonicalCache)) {
            return std::nullopt;
        }
        return canonicalTarget;
    }

private:
    nodetool::net::Client* ensureClient() {
        std::scoped_lock lock(m_mutex);
        if (!m_client) {
            nodetool::net::OriginRule rule;
            rule.id = "package-media";
            rule.origins = {std::string(kPackageMediaOrigin)};
            nodetool::net::ClientOptions opts;
            opts.maxConcurrent = 2;
            opts.egress = nodetool::net::EgressPolicy::allowlist({std::move(rule)});
            m_client = std::make_unique<nodetool::net::Client>(std::move(opts));
        }
        return m_client.get();
    }

    std::mutex m_mutex;
    std::unique_ptr<nodetool::net::Client> m_client;
    std::atomic<std::uint64_t> m_partialSeq{0};
};

std::optional<fs::path> findAssetFileByStemInDir(const fs::path& dir, std::string_view assetId,
                                                 const std::vector<fs::path>& canonicalRoots) {
    std::error_code ec;
    if (!fs::is_directory(dir, ec) || ec) {
        return std::nullopt;
    }
    for (const auto& entry : fs::directory_iterator(dir, ec)) {
        if (ec) {
            break;
        }
        if (!entry.is_regular_file(ec) || ec) {
            continue;
        }
        const std::string fileName = entry.path().filename().string();
        if (fileName == assetId ||
            (fileName.size() > assetId.size() + 1 && fileName.starts_with(assetId) &&
             fileName[assetId.size()] == '.')) {
            if (auto resolved = resolveRegularFileInRoots(entry.path(), canonicalRoots)) {
                return resolved;
            }
        }
    }
    return std::nullopt;
}

// Thread-safe lazy Secrets backend that never probes the OS keychain on the GUI thread
// and never falls back to volatile MemoryItems when the durable keychain is unavailable.
class LazyKeychainSecrets final : public nodetool::Secrets {
public:
    LazyKeychainSecrets(std::vector<std::string> names, nodetool::SecretChecker checker,
                        std::function<std::shared_ptr<nodetool::SecretItems>()> factory)
        : m_state(std::make_shared<State>(std::move(names), std::move(checker), std::move(factory))) {}

    ~LazyKeychainSecrets() override {
        if (m_state && m_state->lane) {
            (void)m_state->lane->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
        }
    }
    LazyKeychainSecrets(const LazyKeychainSecrets&) = delete;
    LazyKeychainSecrets& operator=(const LazyKeychainSecrets&) = delete;

    nodetool::Op<std::vector<nodetool::SecretInfo>> list() override {
        return m_state->lane->submit<std::vector<nodetool::SecretInfo>>(
            nodetool::Priority::Interactive,
            [state = m_state](std::stop_token stop) -> nodetool::Result<std::vector<nodetool::SecretInfo>> {
                auto inner = state->ensureInner();
                if (!inner) {
                    return inner.error();
                }
                return inner.value()->list().wait(stop);
            });
    }

    nodetool::Op<void> set(std::string name, std::string value) override {
        return m_state->lane->submit<void>(
            nodetool::Priority::Interactive,
            [state = m_state, name = std::move(name), value = std::move(value)](
                std::stop_token stop) mutable -> nodetool::Result<void> {
                auto inner = state->ensureInner();
                if (!inner) {
                    return inner.error();
                }
                return inner.value()->set(std::move(name), std::move(value)).wait(stop);
            });
    }

    nodetool::Op<void> remove(std::string name) override {
        return m_state->lane->submit<void>(
            nodetool::Priority::Interactive,
            [state = m_state, name = std::move(name)](std::stop_token stop) mutable -> nodetool::Result<void> {
                auto inner = state->ensureInner();
                if (!inner) {
                    return inner.error();
                }
                return inner.value()->remove(std::move(name)).wait(stop);
            });
    }

    nodetool::Op<nodetool::SecretCheck> check(std::string name) override {
        return m_state->lane->submit<nodetool::SecretCheck>(
            nodetool::Priority::Interactive,
            [state = m_state, name = std::move(name)](
                std::stop_token stop) mutable -> nodetool::Result<nodetool::SecretCheck> {
                auto inner = state->ensureInner();
                if (!inner) {
                    return inner.error();
                }
                return inner.value()->check(std::move(name)).wait(stop);
            });
    }

    std::shared_ptr<nodetool::SecretSource> source() override {
        class LazySource final : public nodetool::SecretSource {
        public:
            explicit LazySource(std::shared_ptr<State> state) : m_state(std::move(state)) {}
            std::optional<std::string> read(std::string_view name) override {
                auto inner = m_state->ensureInner();
                if (!inner || !inner.value()->source()) {
                    return std::nullopt;
                }
                return inner.value()->source()->read(name);
            }
        private:
            // Shared with LazyKeychainSecrets because provider hosts may hold SecretSource independently.
            std::shared_ptr<State> m_state;
        };
        return std::make_shared<LazySource>(m_state);
    }

private:
    // Thread-safe: mutex guards probed and inner.
    struct State {
        State(std::vector<std::string> namesIn, nodetool::SecretChecker checkerIn,
              std::function<std::shared_ptr<nodetool::SecretItems>()> factoryIn)
            : names(std::move(namesIn)),
              checker(std::move(checkerIn)),
              factory(std::move(factoryIn)),
              lane(std::make_shared<nodetool::Lane>(1)) {}

        nodetool::Result<std::shared_ptr<nodetool::Secrets>> ensureInner() {
            std::lock_guard lock(mutex);
            if (!probed) {
                probed = true;
                auto items = factory ? factory() : nodetool::secrets::keychainItems();
                if (items) {
                    inner = std::shared_ptr<nodetool::Secrets>(
                        nodetool::secrets::local(std::move(items), names, checker));
                }
            }
            if (!inner) {
                return nodetool::Error{
                    nodetool::Errc::Unsupported,
                    "The OS keychain is unavailable. Provider credentials cannot be saved durably.",
                    "keychain",
                };
            }
            return inner;
        }

        const std::vector<std::string> names;
        const nodetool::SecretChecker checker;
        const std::function<std::shared_ptr<nodetool::SecretItems>()> factory;
        // Shared with submitted worker closures and LazySource.
        std::shared_ptr<nodetool::Lane> lane;
        std::mutex mutex;
        bool probed = false;  // guarded by mutex
        std::shared_ptr<nodetool::Secrets> inner;  // guarded by mutex
    };

    // Shared with queued Lane jobs and LazySource handles.
    std::shared_ptr<State> m_state;
};

}  // namespace

QString formatWriterLockError(const nodetool::Error& error, const std::filesystem::path& dataDir) {
    if (error.code == nodetool::Errc::Busy) {
        const auto dirUtf8 = dataDir.u8string();
        const QString dir = QString::fromUtf8(reinterpret_cast<const char*>(dirUtf8.data()),
                                              static_cast<qsizetype>(dirUtf8.size()));
        if (!dir.isEmpty()) {
            return QStringLiteral(
                       "Another NodeTool app is currently using this local data folder (%1). "
                       "Close the other NodeTool app and try again.")
                .arg(dir);
        }
        return QStringLiteral(
            "Another NodeTool app is currently using this local data folder. "
            "Close the other NodeTool app and try again.");
    }
    return error.message.empty()
               ? QStringLiteral("Could not open the local NodeTool datastore.")
               : QString::fromStdString(error.message);
}

namespace {
// Set on the retirement threads runOffUiThread / shareMediaStore start. Work
// that lands on one of them is already off the UI thread, so it runs inline
// and never touches the application object, which the UI thread may be destroying.
thread_local bool g_inRetirementThread = false;
}  // namespace

std::shared_ptr<nodetool::MediaStore> shareMediaStore(std::unique_ptr<nodetool::MediaStore> store) {
    return {store.release(), [](nodetool::MediaStore* raw) {
        std::unique_ptr<nodetool::MediaStore> owned(raw);
        if (g_inRetirementThread) {
            (void)owned->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
            return;
        }
        auto* app = QCoreApplication::instance();
        if (!app || QCoreApplication::closingDown()) {
            (void)owned->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
            return;
        }
        // Shutdown joins the lanes, so it runs on its own thread, never on
        // the UI, render or audio thread that drops the last reference.
        auto* thread = QThread::create([owned = std::move(owned)]() mutable { // NOLINT(cppcoreguidelines-owning-memory): deleted by deleteLater on finished
            const QScopedValueRollback<bool> scope(g_inRetirementThread, true);
            (void)owned->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
            owned.reset();
        });
        QObject::connect(thread, &QThread::finished, thread, &QObject::deleteLater);
        thread->moveToThread(app->thread());
        // The application joins a shutdown that is still running before main returns.
        QObject::connect(app, &QObject::destroyed, thread, [thread] { thread->wait(); },
                         Qt::DirectConnection);
        thread->start();
    }};
}

namespace detail {
void runOffUiThread(std::function<void()> job) {
    auto* app = QCoreApplication::instance();
    if (g_inRetirementThread || !app || QCoreApplication::closingDown()) {
        job();
        return;
    }
    auto* thread = QThread::create([job = std::move(job)]() mutable {  // NOLINT(cppcoreguidelines-owning-memory): deleted by deleteLater on finished
        const QScopedValueRollback<bool> scope(g_inRetirementThread, true);
        job();
    });
    QObject::connect(thread, &QThread::finished, thread, &QObject::deleteLater);
    thread->moveToThread(app->thread());
    QObject::connect(app, &QObject::destroyed, thread, [thread] { thread->wait(); }, Qt::DirectConnection);
    thread->start();
}
}  // namespace detail

bool hostMatchesRemoteTarget(const AppHost& host, const QUrl& baseUrl, const QString& token,
                             const QString& expectedInstance) {
    return host.isRemote() && host.baseUrl() == baseUrl && host.token() == token &&
           host.expectedInstance() == expectedInstance;
}

QString localDatastoreKey(const AppHost& host) {
    const fs::path rawPath = !host.databasePath().empty() ? host.databasePath() : host.dataDir();
    std::error_code ec;
    const fs::path canonical = rawPath.empty() ? fs::path{} : fs::weakly_canonical(rawPath, ec);
    const fs::path resolved = (ec || canonical.empty()) ? rawPath.lexically_normal() : canonical;
    const auto utf8 = resolved.u8string();
    const QByteArray bytes(reinterpret_cast<const char*>(utf8.data()), static_cast<qsizetype>(utf8.size()));
    return QString::fromLatin1(QCryptographicHash::hash(bytes, QCryptographicHash::Sha256).toHex().left(16));
}


AppHost::AppHost(PrivateTag, HostMode mode) : m_mode(mode) {}

AppHost::~AppHost() {
    (void)shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
}

std::shared_ptr<nodetool::datastore::Datastore> AppHost::datastore() const noexcept {
    std::scoped_lock lock(m_shutdownMutex);
    return m_datastore;
}

std::shared_ptr<nodetool::session::ServerSession> AppHost::session() const noexcept {
    std::scoped_lock lock(m_shutdownMutex);
    return m_session;
}

std::shared_ptr<nodetool::documents::Documents> AppHost::documents() const noexcept {
    std::scoped_lock lock(m_shutdownMutex);
    return m_documents;
}

std::shared_ptr<nodetool::rows::Rows> AppHost::rows() const noexcept {
    std::scoped_lock lock(m_shutdownMutex);
    return m_rows;
}

std::shared_ptr<nodetool::MediaStore> AppHost::media() const noexcept {
    std::scoped_lock lock(m_shutdownMutex);
    return m_media;
}

std::shared_ptr<nodetool::Settings> AppHost::settings() const noexcept {
    std::scoped_lock lock(m_shutdownMutex);
    return m_settings;
}

std::shared_ptr<nodetool::Secrets> AppHost::secrets() const noexcept {
    std::scoped_lock lock(m_shutdownMutex);
    return m_secrets;
}

std::shared_ptr<const Services> AppHost::services() const noexcept {
    std::scoped_lock lock(m_shutdownMutex);
    return m_services;
}

std::shared_ptr<Assets> AppHost::assets() const noexcept {
    std::scoped_lock lock(m_shutdownMutex);
    return m_assets;
}

std::shared_ptr<nodetool::daemon::Client> AppHost::daemonClient() const noexcept {
    std::scoped_lock lock(m_shutdownMutex);
    return m_daemon;
}

LocalOwner resolveLocalOwner(LocalOwner owner) {
    if (owner != LocalOwner::Auto) { return owner; }
    // S6 of daemon.md makes the daemon the default for an unset variable.
    return qEnvironmentVariable("NODETOOL_DAEMON") == QStringLiteral("0") ? LocalOwner::InProcess
                                                                           : LocalOwner::Daemon;
}

namespace {

// The capability that carries a method of AppHost::call (daemon.md 4.5). Empty: not a method of call.
std::string_view capabilityOfMethod(std::string_view method) {
    if (method == "documents.create" || method == "documents.remove" || method == "documents.rename" ||
        method == "documents.versions" || method == "documents.version" || method == "documents.createVersion" ||
        method == "documents.renameVersion" || method == "documents.deleteVersion" ||
        method == "documents.restoreVersion" || method == "workflows.create" || method == "workflows.remove" ||
        method == "projects.assignDocument" || method == "projects.update") {
        return "store.generic.v1";
    }
    if (method == "projects.create") { return "projects.create.v1"; }
    if (method == "projects.remove") { return "sql.v1"; }
    if (method == "assets.updateMetadata" || method == "assets.stage" || method == "assets.import" || method == "assets.replaceBytes" ||
        method == "assets.rescan") {
        return "assets.write.v1";
    }
    if (method == "assets.localPath") { return "assets.localPath.v1"; }
    if (method == "assets.discard") { return "assets.discard.v1"; }
    if (method == "assets.createFolder" || method == "assets.delete" || method == "assets.relinkExternal") { return "assets.manage.v1"; }
    if (method == "projects.documentByFile") { return "rows.read.v1"; }
    if (method == "triggers.listByWorkflow" || method == "triggers.running" || method == "triggers.start" || method == "triggers.stop" ||
        method == "triggers.fire" || method == "jobs.triggersRunning" || method == "jobs.triggerStart" || method == "jobs.triggerStop" ||
        method == "jobs.cancel") {
        return "triggers.v1";
    }
    return {};
}

// The write-module procedure an in-process host runs for a method.
std::string procedureOfMethod(std::string_view method) {
    if (method == "documents.create") { return "create"; }
    if (method == "documents.remove") { return "remove"; }
    return std::string(method);
}

nodetool::Bytes bytesOfText(std::string_view text) {
    std::vector<std::byte> out(text.size());
    std::transform(text.begin(), text.end(), out.begin(), [](char c) { return static_cast<std::byte>(c); });
    return nodetool::Bytes(std::move(out));
}

template<class T> nodetool::Op<T> failedOp(nodetool::Error error) {
    nodetool::Completion<T> done;
    auto op = done.operation();
    done.complete(std::move(error));
    return op;
}

} // namespace

bool AppHost::supports(std::string_view method) const {
    if (capabilityOfMethod(method).empty()) { return false; }
    std::scoped_lock lock(m_shutdownMutex);
#if defined(NODETOOL_APP_HOST_DAEMON)
    if (m_daemon) {
        return nodetool::daemon::supportsGenericMethod(*m_daemon, method) ||
               m_daemon->supports(capabilityOfMethod(method));
    }
#endif
    return m_datastore && m_datastore->hasWriteProcedure(procedureOfMethod(method));
}

nodetool::Op<nodetool::Bytes> AppHost::call(std::string method, std::string json) {
    if (capabilityOfMethod(method).empty()) {
        return failedOp<nodetool::Bytes>({nodetool::Errc::Invalid, "AppHost::call has no method " + method, {}});
    }
    auto params = nlohmann::json::parse(json, nullptr, false);
    if (!params.is_object()) {
        return failedOp<nodetool::Bytes>({nodetool::Errc::Invalid, method + " needs a JSON object", {}});
    }
    std::shared_ptr<nodetool::datastore::Datastore> datastore;
#if defined(NODETOOL_APP_HOST_DAEMON)
    std::shared_ptr<nodetool::daemon::Client> daemon;
#endif
    {
        std::scoped_lock lock(m_shutdownMutex);
        datastore = m_datastore;
#if defined(NODETOOL_APP_HOST_DAEMON)
        daemon = m_daemon;
#endif
    }
#if defined(NODETOOL_APP_HOST_DAEMON)
    if (daemon) {
        nodetool::Bytes payload;
        if (method == "documents.create") {
            payload = bytesOfText(params.value("body", nlohmann::json::object()).dump());
            params.erase("body");
        }
        nodetool::Completion<nodetool::Bytes> done;
        auto result = done.operation();
        // The reply completes on the client's IO thread. A stop of `result` cancels the request.
        auto call = method == "assets.updateMetadata" && daemon->supports("assets.manage.v1")
                        ? daemon->call(std::move(method), std::move(params), std::move(payload))
                        : nodetool::daemon::callGenericOrLegacy(daemon, daemon->workLane(), std::move(method),
                                                               std::move(params), std::move(payload));
        nodetool::documents::detail::link(
            std::move(call), done,
            [](nodetool::Result<nodetool::daemon::Reply> reply, const nodetool::Completion<nodetool::Bytes>& out) {
                if (!reply) {
                    out.complete(reply.error());
                } else if (!reply.value().payload.empty()) {
                    out.complete(std::move(reply).value().payload);
                } else {
                    out.complete(bytesOfText(reply.value().result.dump()));
                }
            });
        return result;
    }
#endif
    if (!datastore) {
        return failedOp<nodetool::Bytes>({nodetool::Errc::Invalid, method + " needs a local host", {}});
    }
    const std::string procedure = procedureOfMethod(method);
    if (!datastore->hasWriteProcedure(procedure)) {
        return failedOp<nodetool::Bytes>({nodetool::Errc::Invalid, "the write module has no " + procedure, "unsupported"});
    }
    if (method == "documents.create") {
        // The lane's `create` takes the body with the kind and the project beside it.
        // `value` and `operator[]` throw on a value of another type, so the types are checked first.
        const auto body = params.find("body");
        const auto kind = params.find("kind");
        if ((body != params.end() && !body->is_object()) || (kind != params.end() && !kind->is_string())) {
            return failedOp<nodetool::Bytes>({nodetool::Errc::Invalid, "documents.create needs an object body and a text kind", {}});
        }
        nlohmann::json input = body != params.end() ? *body : nlohmann::json::object();
        input["kind"] = kind != params.end() ? kind->get<std::string>() : std::string();
        if (params.contains("projectId")) { input["projectId"] = params["projectId"]; }
        return datastore->callWrite(procedure, input.dump());
    }
    return datastore->callWrite(procedure, std::move(json));
}

bool AppHost::holdsWriterLock() const noexcept {
    if (m_mode != HostMode::Local) { return false; }
    std::scoped_lock lock(m_shutdownMutex);
    return (m_datastore && m_datastore->holdsWriterLock()) || m_fallbackWriterLock.isLocked();
}

namespace {

// The Services of a local host. The provider sidecar reads the database
// through the daemon, so a host whose process opened the database itself
// has no endpoint (sidecar.md, section 4.1).
std::shared_ptr<const Services> localServices(const AppHost& host) {
    const QString dataDir = QDir(QString::fromStdU16String(host.dataDir().u16string())).absolutePath();
    auto endpoints = host.usesDaemon()
                         ? sidecarResolver(dataDir.toStdString())
                         : noResolver(nodetool::Error{
                               nodetool::Errc::Unsupported,
                               "This feature needs the NodeTool daemon in a local project. Unset NODETOOL_DAEMON=0 "
                               "and open the project again.",
                               "NODETOOL_DAEMON"});
    return std::make_shared<const Services>(
        providersClient(std::move(endpoints)),
        (QStringLiteral("local") + QChar(0x1f) + dataDir + QChar(0x1f) + host.userId()).toStdString());
}

// The asset writes of a local host go through AppHost::call. The group holds
// the host weakly: the host owns the group.
std::shared_ptr<Assets> localAssets(const std::shared_ptr<AppHost>& host) {
    const std::weak_ptr<AppHost> weak = host;
    return assets::local(
        [weak](std::string method, std::string params) {
            if (const auto owner = weak.lock()) { return owner->call(std::move(method), std::move(params)); }
            return failedOp<nodetool::Bytes>({nodetool::Errc::Cancelled, "The project is closed.", {}});
        },
        [weak](std::string_view method) {
            const auto owner = weak.lock();
            return owner && owner->supports(method);
        }, host->rows());
}

}  // namespace

nodetool::Result<std::shared_ptr<AppHost>> AppHost::openLocal(LocalOptions options) {
    const std::string userId = options.userId.empty() ? std::string("1") : options.userId;
    const fs::path lockDir =
        !options.database.empty() ? options.database.parent_path() : options.dataDir;

    std::shared_ptr<AppHost> host;
    const bool useDaemon = options.owner == LocalOwner::Daemon ||
                           (options.owner == LocalOwner::Auto && !options.readOnly &&
                            resolveLocalOwner(options.owner) == LocalOwner::Daemon);
    if (useDaemon) {
#if defined(NODETOOL_APP_HOST_DAEMON)
        if (options.database.empty() && options.dataDir.empty()) {
            return nodetool::Error{nodetool::Errc::Invalid, "A local host needs a data folder or a database", "dataDir"};
        }
        nodetool::daemon::ConnectOptions connect;
        connect.database = !options.database.empty() ? options.database : options.dataDir / "nodetool.sqlite3";
        connect.userId = userId;
        connect.appName = options.appName.empty() ? std::string("nodetool") : options.appName;
        connect.instanceId = options.instanceId;
        connect.appManifest = options.appManifest;
        connect.appId = options.appId;
        // T13 (v2): generic store + read + change feed + live documents capabilities.
        connect.want = {"store.generic.v1", "rows.replace_refs.v1", "rows.read.v1", "changes.v1",
                        "documents.draft-assets.v1", "documents.live.v1"};
        auto connected = nodetool::daemon::Client::connect(std::move(connect));
        if (!connected) {
            auto err = connected.error();
            // Another app holds writer.lock (D2). The other Busy case names a database.
            if (err.code == nodetool::Errc::Busy && err.subject == "writer_locked") {
                err.message = formatWriterLockError(err, lockDir).toStdString();
            }
            return err;
        }
        host = std::make_shared<AppHost>(PrivateTag{}, HostMode::Local);
        host->m_usesDaemon = true;
        host->m_daemon = std::move(connected).value();
        host->m_databasePath = host->m_daemon->database();
        host->m_dataDir = lockDir.empty() ? host->m_databasePath.parent_path() : lockDir;
        host->m_userId = QString::fromStdString(userId);
        auto documentGrants = allDocumentGrants(userId);
        auto rowGrants = allRowGrants(userId);
        // A mini session reports the document kinds of welcome.grants (daemon.md
        // 5.1). The daemon enforces every grant itself, whatever this reports.
        if (const auto granted = host->m_daemon->welcome().grants; !granted.value("trusted", false)) {
            const auto keep = [&granted](std::vector<nodetool::documents::DocumentKind>& kinds, const char* verb) {
                const auto names = granted.value("documents", nlohmann::json::object()).value(verb, std::vector<std::string>{});
                std::erase_if(kinds, [&names](nodetool::documents::DocumentKind kind) {
                    return std::find(names.begin(), names.end(), nodetool::documents::documentKindName(kind)) == names.end();
                });
            };
            keep(documentGrants.readDocuments, "read");
            keep(documentGrants.writeDocuments, "write");
            const auto rowNames = granted.value("rows", nlohmann::json::object()).value("read", std::vector<std::string>{});
            std::erase_if(rowGrants.readRows, [&rowNames](nodetool::rows::Kind kind) {
                return std::find(rowNames.begin(), rowNames.end(), nodetool::daemon::rowKindName(kind)) == rowNames.end();
            });
            std::erase_if(rowGrants.readDocuments, [&documentGrants](nodetool::rows::DocumentKind kind) {
                const auto& kinds = documentGrants.readDocuments;
                return std::none_of(kinds.begin(), kinds.end(), [kind](nodetool::documents::DocumentKind granted) {
                    return nodetool::documents::documentKindName(granted) == nodetool::rows::documentKindName(kind);
                });
            });
        }
        host->m_documents =
            nodetool::daemon::openDocuments(host->m_daemon, std::move(documentGrants), host->m_daemon->workLane());
        host->m_rows = nodetool::daemon::openRows(host->m_daemon, std::move(rowGrants));
#else
        return nodetool::Error{nodetool::Errc::Unsupported, "This build has no NodeTool daemon client", "NODETOOL_DAEMON"};
#endif
    }

    if (!host) {
    if (options.writeModuleDir.empty() && options.writeBytecode.empty()) {
        options.writeModuleDir = discoverModuleDir("documents.bin", "documents.manifest.json");
    }
    if (options.readModuleDir.empty() && options.readBytecode.empty()) {
        options.readModuleDir = discoverModuleDir("reads.bin", "reads.manifest.json");
    }

    nodetool::datastore::DatastoreOptions dsOpts;
    dsOpts.dataDir = options.dataDir;
    dsOpts.database = options.database;
    dsOpts.writeModuleDir = options.writeModuleDir;
    dsOpts.readModuleDir = options.readModuleDir;
    dsOpts.writeBytecode = std::move(options.writeBytecode);
    dsOpts.writeManifest = std::move(options.writeManifest);
    dsOpts.readBytecode = std::move(options.readBytecode);
    dsOpts.readManifest = std::move(options.readManifest);
    dsOpts.userId = userId;
    dsOpts.projectFolders = options.projectFolders;
    if (dsOpts.projectFolders.empty() && !lockDir.empty()) {
        dsOpts.projectFolders.push_back(lockDir);
    }
    dsOpts.instanceId = options.instanceId;
    dsOpts.appName = options.appName.empty() ? std::string("nodetool") : options.appName;
    dsOpts.readOnly = options.readOnly;

    auto openedStore = nodetool::datastore::Datastore::open(std::move(dsOpts));
    if (!openedStore) {
        auto err = openedStore.error();
        if (err.code == nodetool::Errc::Busy) {
            err.message = formatWriterLockError(err, lockDir).toStdString();
        }
        return err;
    }

    host = std::make_shared<AppHost>(PrivateTag{}, HostMode::Local);
    host->m_datastore = std::move(openedStore).value();
    host->m_databasePath = host->m_datastore->databasePath();
    host->m_dataDir = lockDir.empty() ? host->m_databasePath.parent_path() : lockDir;
    host->m_userId = QString::fromStdString(userId);

    // If neither write nor read guest modules were configured, Datastore released its
    // transient startup lock; hold writer.lock directly for single-app exclusion.
    if (!options.readOnly && !host->m_datastore->holdsWriterLock()) {
        auto fallbackLock = nodetool::datastore::WriterLock::acquire(
            host->m_dataDir, std::string(host->m_datastore->instanceId()),
            options.appName.empty() ? std::string("nodetool") : options.appName);
        if (!fallbackLock) {
            auto err = fallbackLock.error();
            if (err.code == nodetool::Errc::Busy) {
                err.message = formatWriterLockError(err, host->m_dataDir).toStdString();
            }
            (void)host->shutdown();
            return err;
        }
        host->m_fallbackWriterLock = std::move(fallbackLock).value();
    }

    nodetool::documents::local::LocalDocumentsOptions docOpts;
    docOpts.grants = allDocumentGrants(userId);
    auto openedDocs = nodetool::documents::local::open(host->m_datastore, std::move(docOpts));
    if (!openedDocs) {
        (void)host->shutdown();
        return openedDocs.error();
    }
    host->m_documents = std::shared_ptr<nodetool::documents::Documents>(std::move(openedDocs).value());

    auto openedRows = nodetool::rows::local::open(host->m_datastore, allRowGrants(userId));
    if (!openedRows) {
        (void)host->shutdown();
        return openedRows.error();
    }
    host->m_rows = std::shared_ptr<nodetool::rows::Rows>(std::move(openedRows).value());
    }  // in-process foundation

    nodetool::MediaGrants mediaGrants;
    mediaGrants.ownerId = userId;
    mediaGrants.readAssetMedia = true;
    mediaGrants.readPackageMedia = true;
    mediaGrants.mediaRoots = std::move(options.mediaRoots);
    for (const auto& folder : options.projectFolders) {
        mediaGrants.mediaRoots.push_back(folder);
    }
    if (!host->m_dataDir.empty()) {
        mediaGrants.mediaRoots.push_back(host->m_dataDir);
    }
    const QString envAssetDir = !qEnvironmentVariable("ASSET_FOLDER").isEmpty()
                                    ? qEnvironmentVariable("ASSET_FOLDER")
                                    : qEnvironmentVariable("STORAGE_PATH");
    fs::path envAssetRoot;
    if (!envAssetDir.isEmpty()) {
        envAssetRoot = toFsPath(envAssetDir);
        mediaGrants.mediaRoots.push_back(envAssetRoot);
    }

    std::vector<fs::path> canonicalRoots;
    canonicalRoots.reserve(mediaGrants.mediaRoots.size());
    for (const auto& root : mediaGrants.mediaRoots) {
        if (root.empty()) {
            continue;
        }
        std::error_code ec;
        const fs::path canon = fs::weakly_canonical(root, ec);
        canonicalRoots.push_back((ec || canon.empty()) ? root.lexically_normal() : canon);
    }

    std::vector<fs::path> assetSearchRoots;
    if (!envAssetRoot.empty()) {
        assetSearchRoots.push_back(envAssetRoot);
    }
    if (!host->m_dataDir.empty()) {
        assetSearchRoots.push_back(host->m_dataDir / "assets");
        assetSearchRoots.push_back(host->m_dataDir / "media");
        assetSearchRoots.push_back(host->m_dataDir);
    }
    for (const auto& folder : options.projectFolders) {
        assetSearchRoots.push_back(folder);
    }

    std::vector<fs::path> packageSearchRoots;
    if (!host->m_dataDir.empty()) {
        packageSearchRoots.push_back(host->m_dataDir / "packages");
        packageSearchRoots.push_back(host->m_dataDir / "assets" / "packages");
    }
    for (const auto& root : canonicalRoots) {
        packageSearchRoots.push_back(root / "packages");
        packageSearchRoots.push_back(root);
    }
    std::vector<fs::path> packageAuthorizedRoots = canonicalRoots;
    for (const auto& assetRoot : discoverPackageAssetRoots()) {
        if (std::ranges::find(packageSearchRoots, assetRoot) == packageSearchRoots.end()) {
            packageSearchRoots.push_back(assetRoot);
        }
        if (std::ranges::find(packageAuthorizedRoots, assetRoot) == packageAuthorizedRoots.end()) {
            packageAuthorizedRoots.push_back(assetRoot);
        }
    }
    const fs::path packageCacheRoot = packageMediaCacheDir();

    nodetool::media::local::Options mediaOpts;
    mediaOpts.workThreads = 2;
    if (options.resolveAsset) {
        mediaOpts.resolveAsset = std::move(options.resolveAsset);
    } else {
        struct LocalAssetResolveConfig {
            std::weak_ptr<nodetool::rows::Rows> weakRows;
            std::weak_ptr<nodetool::datastore::Datastore> weakStore;
            std::string userId;
            std::vector<fs::path> assetSearchRoots;
            std::vector<fs::path> canonicalRoots;
#if defined(NODETOOL_APP_HOST_DAEMON)
            // The daemon of a daemon-mode host, which answers the project-folder file of an asset.
            std::weak_ptr<nodetool::daemon::Client> weakDaemon;
#endif
        };
        // Shared so the std::function resolver captures one handle with noexcept copy/move.
        auto resolveCfg = std::make_shared<LocalAssetResolveConfig>(LocalAssetResolveConfig{
            .weakRows = host->m_rows,
            .weakStore = host->m_datastore,
            .userId = userId,
            .assetSearchRoots = std::move(assetSearchRoots),
            .canonicalRoots = canonicalRoots,
#if defined(NODETOOL_APP_HOST_DAEMON)
            .weakDaemon = host->m_daemon,
#endif
        });
        mediaOpts.resolveAsset = [resolveCfg](
                                     const nodetool::MediaRef& ref, nodetool::MediaUse use,
                                     std::stop_token stop) -> nodetool::Result<nodetool::media::local::ResolvedFile> {
            const auto& weakRows = resolveCfg->weakRows;
            const auto& weakStore = resolveCfg->weakStore;
            const auto& userId = resolveCfg->userId;
            const auto& assetSearchRoots = resolveCfg->assetSearchRoots;
            const auto& canonicalRoots = resolveCfg->canonicalRoots;
            if (stop.stop_requested()) {
                return nodetool::detail::cancelled();
            }
            if (!isSafeSinglePathComponent(ref.id)) {
                return nodetool::Error{nodetool::Errc::Invalid, "invalid local asset id", ref.id};
            }

            std::string owner = userId;
            std::string contentType;
            std::string fileNameHint;
            std::vector<fs::path> explicitPaths;
            std::optional<fs::path> externalPath;

            if (auto rows = weakRows.lock()) {
                auto store = weakStore.lock();
                if (!store || store->hasReadProcedure("assets.get")) {
                    auto rowRes = rows->get(nodetool::rows::Kind::Asset, ref.id, nodetool::Priority::Interactive)
                                      .wait(stop);
                    if (stop.stop_requested()) {
                        return nodetool::detail::cancelled();
                    }
                    if (rowRes) {
                        const auto view = rowRes.value().view();
                        const QJsonDocument doc = QJsonDocument::fromJson(
                            QByteArray(reinterpret_cast<const char*>(view.data()), static_cast<qsizetype>(view.size())));
                        if (doc.isObject()) {
                            const QJsonObject obj = doc.object();
                            if (const QString uid = obj.value(u"user_id").toString(); !uid.isEmpty()) {
                                owner = uid.toStdString();
                            }
                            contentType = obj.value(u"content_type").toString().toStdString();
                            fileNameHint = obj.value(u"name").toString().toStdString();
                            if (const QString extRaw = obj.value(u"external_path").toString(); !extRaw.isEmpty()) {
                                const fs::path extPath =
                                    extRaw.startsWith(u"file://") ? toFsPath(QUrl(extRaw).toLocalFile()) : toFsPath(extRaw);
                                if (extPath.is_absolute()) {
                                    externalPath = extPath;
                                }
                            }
                            for (const char* key : {"local_path", "file_path", "source_path", "path", "get_url"}) {
                                const QString raw = obj.value(QLatin1String(key)).toString();
                                if (raw.isEmpty()) {
                                    continue;
                                }
                                if (raw.startsWith(u"file://")) {
                                    const QString local = QUrl(raw).toLocalFile();
                                    if (!local.isEmpty()) {
                                        explicitPaths.push_back(toFsPath(local));
                                    }
                                } else {
                                    const fs::path p = toFsPath(raw);
                                    if (p.is_absolute()) {
                                        explicitPaths.push_back(p);
                                    }
                                }
                            }
                        }
                    }
                }
            }

            const auto checkVariant = [&](const fs::path& candidate, nodetool::MediaVariant variant,
                                          std::string ct) -> std::optional<nodetool::media::local::ResolvedFile> {
                if (auto resolved = resolveRegularFileInRoots(candidate, canonicalRoots)) {
                    if (ct.empty()) {
                        ct = inferContentTypeFromExtension(*resolved);
                    }
                    return nodetool::media::local::ResolvedFile{std::move(*resolved), variant, std::move(ct)};
                }
                return std::nullopt;
            };

            std::vector<fs::path> candidateDirs;
            for (const auto& base : assetSearchRoots) {
                if (!owner.empty() && isSafeSinglePathComponent(owner)) {
                    candidateDirs.push_back(base / owner);
                }
                candidateDirs.push_back(base);
            }

            if (use == nodetool::MediaUse::Thumbnail) {
                for (const auto& dir : candidateDirs) {
                    if (auto hit = checkVariant(dir / (ref.id + "_thumb.jpg"), nodetool::MediaVariant::Thumbnail,
                                                "image/jpeg")) {
                        return *hit;
                    }
                    if (auto hit = checkVariant(dir / (ref.id + "_thumb.png"), nodetool::MediaVariant::Thumbnail,
                                                "image/png")) {
                        return *hit;
                    }
                }
            }

            if (use == nodetool::MediaUse::Picture) {
                for (const auto& dir : candidateDirs) {
                    if (auto hit = checkVariant(dir / (ref.id + "_proxy.mp4"), nodetool::MediaVariant::Proxy,
                                                "video/mp4")) {
                        return *hit;
                    }
                    if (auto hit = checkVariant(dir / (ref.id + "_proxy.webm"), nodetool::MediaVariant::Proxy,
                                                "video/webm")) {
                        return *hit;
                    }
                }
            }

            for (const auto& explicitPath : explicitPaths) {
                if (auto hit = checkVariant(explicitPath, nodetool::MediaVariant::Original, contentType)) {
                    return *hit;
                }
            }

            // An external-linked asset explicitly points to a user file outside the
            // data/project roots. Verify it is a regular file and serve it directly.
            if (externalPath) {
                std::error_code ec;
                const fs::path canonical = fs::weakly_canonical(*externalPath, ec);
                if (!ec && fs::is_regular_file(canonical, ec)) {
                    std::string ct = contentType.empty() ? inferContentTypeFromExtension(canonical) : contentType;
                    return nodetool::media::local::ResolvedFile{canonical, nodetool::MediaVariant::Original, std::move(ct)};
                }
            }

#if defined(NODETOOL_APP_HOST_DAEMON)
            // A row names its file by `workspace_path` in its project folder, which the
            // media roots need not hold. The daemon answers that file and guarantees it is
            // a regular file inside the asset's project folder, so no root check follows.
            if (const auto daemon = resolveCfg->weakDaemon.lock();
                daemon && daemon->supports(nodetool::daemon::wire::capability::kAssetsLocalPath)) {
                auto reply = daemon->call("assets.localPath", nlohmann::json{{"id", ref.id}}).wait(stop);
                if (stop.stop_requested()) {
                    return nodetool::detail::cancelled();
                }
                if (reply && reply.value().result.is_object()) {
                    const auto& result = reply.value().result;
                    if (const auto found = result.find("path"); found != result.end() && found->is_string()) {
                        const fs::path file = toFsPath(QString::fromStdString(found->get<std::string>()));
                        std::error_code ec;
                        if (fs::is_regular_file(file, ec)) {
                            std::string ct = contentType.empty() ? inferContentTypeFromExtension(file) : contentType;
                            return nodetool::media::local::ResolvedFile{file, nodetool::MediaVariant::Original,
                                                                        std::move(ct)};
                        }
                    }
                }
            }
#endif

            const std::string extFromType = extensionForContentType(contentType);
            const std::string extFromName = fs::path(fileNameHint).extension().string();
            for (const auto& dir : candidateDirs) {
                if (!extFromType.empty()) {
                    if (auto hit = checkVariant(dir / (ref.id + extFromType), nodetool::MediaVariant::Original,
                                                contentType)) {
                        return *hit;
                    }
                }
                if (!extFromName.empty() && extFromName != extFromType) {
                    if (auto hit = checkVariant(dir / (ref.id + extFromName), nodetool::MediaVariant::Original,
                                                contentType)) {
                        return *hit;
                    }
                }
                if (auto hit = checkVariant(dir / ref.id, nodetool::MediaVariant::Original, contentType)) {
                    return *hit;
                }
                if (auto scanned = findAssetFileByStemInDir(dir, ref.id, canonicalRoots)) {
                    std::string ct = contentType.empty() ? inferContentTypeFromExtension(*scanned) : contentType;
                    return nodetool::media::local::ResolvedFile{std::move(*scanned), nodetool::MediaVariant::Original,
                                                                std::move(ct)};
                }
            }

            return nodetool::Error{nodetool::Errc::NotFound, "local asset file not found", ref.id};
        };
    }

    if (options.resolvePackage) {
        mediaOpts.resolvePackage = std::move(options.resolvePackage);
    } else {
        struct LocalPackageResolveConfig {
            std::vector<fs::path> packageSearchRoots;
            std::vector<fs::path> packageAuthorizedRoots;
            fs::path packageCacheRoot;
            PackageMediaDownloader downloader;
        };
        // Shared so the std::function resolver captures one handle with noexcept copy/move.
        auto pkgCfg = std::make_shared<LocalPackageResolveConfig>();
        pkgCfg->packageSearchRoots = std::move(packageSearchRoots);
        pkgCfg->packageAuthorizedRoots = std::move(packageAuthorizedRoots);
        pkgCfg->packageCacheRoot = std::move(packageCacheRoot);
        mediaOpts.resolvePackage = [pkgCfg](
                                       const nodetool::MediaRef& ref,
                                       std::stop_token stop) -> nodetool::Result<nodetool::media::local::ResolvedFile> {
            const auto& searchRoots = pkgCfg->packageSearchRoots;
            const auto& authorizedRoots = pkgCfg->packageAuthorizedRoots;
            const auto& cacheRoot = pkgCfg->packageCacheRoot;
            if (stop.stop_requested()) {
                return nodetool::detail::cancelled();
            }
            constexpr std::string_view kPrefix = "package://";
            std::string_view tail = ref.id;
            if (tail.starts_with(kPrefix)) {
                tail.remove_prefix(kPrefix.size());
            }
            const auto slash = tail.find('/');
            if (slash == std::string_view::npos || slash == 0 || slash + 1 >= tail.size()) {
                return nodetool::Error{nodetool::Errc::Invalid, "invalid package URI", ref.id};
            }
            const std::string_view pkg = tail.substr(0, slash);
            const std::string_view rel = tail.substr(slash + 1);
            if (!isSafeSinglePathComponent(pkg)) {
                return nodetool::Error{nodetool::Errc::Invalid, "invalid package name", ref.id};
            }
            fs::path relPath;
            std::size_t pos = 0;
            while (pos <= rel.size()) {
                const auto next = rel.find('/', pos);
                const std::string_view part =
                    (next == std::string_view::npos) ? rel.substr(pos) : rel.substr(pos, next - pos);
                if (!isSafeSinglePathComponent(part)) {
                    return nodetool::Error{nodetool::Errc::Invalid, "invalid package asset path", ref.id};
                }
                relPath /= fs::path(std::string(part));
                if (next == std::string_view::npos) {
                    break;
                }
                pos = next + 1;
            }

            for (const auto& base : searchRoots) {
                const std::array<fs::path, 2> candidates = {
                    base / std::string(pkg) / relPath,
                    base / std::string(pkg) / "assets" / relPath,
                };
                for (const auto& candidate : candidates) {
                    if (auto resolved = resolveRegularFileInRoots(candidate, authorizedRoots)) {
                        std::string ct = inferContentTypeFromExtension(*resolved);
                        return nodetool::media::local::ResolvedFile{std::move(*resolved),
                                                                    nodetool::MediaVariant::Package, std::move(ct)};
                    }
                }
            }

            if (!cacheRoot.empty()) {
                const std::string manifestFileName = std::string(pkg) + ".media.json";
                for (const auto& base : searchRoots) {
                    const auto manifestPath = resolveRegularFileInRoots(base / manifestFileName, authorizedRoots);
                    if (!manifestPath) {
                        continue;
                    }
                    const auto entry = readPackageMediaManifestEntry(*manifestPath, rel);
                    if (!entry) {
                        continue;
                    }
                    const std::string key = packageMediaObjectKey(rel, *entry);
                    const fs::path canonicalCache = normalizeCanonicalPath(cacheRoot);
                    const fs::path cached = canonicalCache / key;
                    std::error_code ec;
                    if (!fs::is_symlink(cached, ec) && !ec && fs::is_regular_file(cached, ec) && !ec &&
                        fs::file_size(cached, ec) == entry->size && !ec) {
                        const fs::path canonicalCached = fs::canonical(cached, ec);
                        if (!ec && hasPathWithinRoot(canonicalCached, canonicalCache)) {
                            std::string ct = inferContentTypeFromExtension(canonicalCached);
                            return nodetool::media::local::ResolvedFile{canonicalCached,
                                                                        nodetool::MediaVariant::Package, std::move(ct)};
                        }
                    }
                    if (auto downloaded = pkgCfg->downloader.fetchToCache(cacheRoot, key, *entry, stop)) {
                        std::string ct = inferContentTypeFromExtension(*downloaded);
                        return nodetool::media::local::ResolvedFile{std::move(*downloaded),
                                                                    nodetool::MediaVariant::Package, std::move(ct)};
                    }
                    if (stop.stop_requested()) {
                        return nodetool::detail::cancelled();
                    }
                }
            }
            return nodetool::Error{nodetool::Errc::NotFound, "local package media not found", ref.id};
        };
    }

    auto openedMedia = nodetool::media::local::open(std::move(mediaOpts), std::move(mediaGrants));
    if (!openedMedia) {
        (void)host->shutdown();
        return openedMedia.error();
    }
    host->m_media = shareMediaStore(std::move(openedMedia).value());

#if defined(NODETOOL_APP_HOST_DAEMON)
    if (host->m_daemon) {
        // Q24 / T13: settings are served from generic `setting` rows (`store.generic.v1`).
        if (!host->m_daemon->supports(nodetool::daemon::wire::capability::kStoreGeneric)) {
            (void)host->shutdown();
            return nodetool::Error{nodetool::Errc::Unsupported, "The NodeTool daemon has no settings store",
                                   std::string(nodetool::daemon::wire::capability::kStoreGeneric)};
        }
        // The pass-through of daemon.md 7.3: the daemon runs the settings procedures.
        host->m_settings = std::shared_ptr<nodetool::Settings>(nodetool::settings::module(host->m_daemon->moduleCall()));
    } else
#endif
    if (host->m_datastore && host->m_datastore->hasWriteProcedure("settings.list")) {
        host->m_settings = std::shared_ptr<nodetool::Settings>(
            nodetool::settings::module(host->m_datastore->writeCaller()));
    } else {
        auto store = options.memorySettings ? std::move(options.memorySettings) : nodetool::settings::memoryStore();
        host->m_settings = std::shared_ptr<nodetool::Settings>(nodetool::settings::memory(std::move(store)));
    }

    auto secretNames = options.knownSecretNames.empty() ? defaultKnownSecretNames() : std::move(options.knownSecretNames);
#if defined(NODETOOL_APP_HOST_DAEMON)
    if (host->m_daemon) {
        // daemon.md D9 and Q24: in daemon mode the secrets are the rows of
        // `nodetool_secrets`, and the daemon is their only owner. The app
        // keychain is not read, also when the daemon cannot answer.
        host->m_secrets = nodetool::daemon::openSecrets(host->m_daemon, std::move(secretNames), std::move(options.secretChecker));
    } else
#endif
    if (options.secretItems) {
        host->m_secrets = std::shared_ptr<nodetool::Secrets>(
            nodetool::secrets::local(std::move(options.secretItems), std::move(secretNames),
                                     std::move(options.secretChecker)));
    } else {
        // Never probe the OS keychain synchronously on the GUI thread or silently substitute volatile MemoryItems.
        host->m_secrets = std::make_shared<LazyKeychainSecrets>(
            std::move(secretNames), std::move(options.secretChecker), std::move(options.keychainFactory));
    }

    host->m_services = localServices(*host);
    host->m_assets = localAssets(host);
    return host;
}

nodetool::Result<std::shared_ptr<AppHost>> AppHost::openRemote(RemoteOptions options) {
    std::shared_ptr<nodetool::session::ServerSession> session = std::move(options.session);
    bool ownsSession = options.ownsSessionShutdown;

    if (!session) {
        if (!options.baseUrl.isValid() || options.baseUrl.host().isEmpty()) {
            return nodetool::Error{nodetool::Errc::Invalid, "Remote host requires a valid server URL", "baseUrl"};
        }
        const std::string accountKey = [&]() -> std::string {
            if (!options.accountKey.isEmpty()) { return options.accountKey.toStdString(); }
            if (options.token.isEmpty()) { return "1"; }
            const QByteArray h =
                QCryptographicHash::hash(options.token.toUtf8(), QCryptographicHash::Sha256).toHex().left(12);
            return std::string("token-") + h.toStdString();
        }();

        nodetool::session::SessionOptions sessionOpts;
        sessionOpts.baseUrl = options.baseUrl.toEncoded().toStdString();
        sessionOpts.token = options.token.toStdString();
        sessionOpts.accountKey = accountKey;
        sessionOpts.expectedInstance = options.expectedInstance.toStdString();
        sessionOpts.authorizer = options.authorizer;
        sessionOpts.connections = options.connections;
        sessionOpts.extraHeaders = options.extraHeaders;
        auto created = nodetool::session::ServerSession::create(std::move(sessionOpts));
        if (!created) {
            return created.error();
        }
        session = std::move(created).value();
        ownsSession = true;
    }

    auto host = std::make_shared<AppHost>(PrivateTag{}, HostMode::Remote);
    host->m_session = session;
    host->m_ownsSessionShutdown = ownsSession;
    host->m_baseUrl = options.baseUrl.isValid()
                          ? options.baseUrl
                          : QUrl::fromEncoded(QByteArray::fromStdString(session->baseUrl()));
    host->m_token = !options.token.isEmpty() ? options.token : QString::fromStdString(session->token());
    host->m_expectedInstance = !options.expectedInstance.isEmpty()
                                   ? options.expectedInstance
                                   : QString::fromStdString(session->expectedInstance());
    host->m_userId = QString::fromStdString(session->accountKey());

    nodetool::documents::server::ServerOptions docOpts;
    docOpts.baseUrl = session->baseUrl();
    docOpts.token = session->token();
    docOpts.accountKey = session->accountKey();
    docOpts.expectedInstance = session->expectedInstance();
    docOpts.authorizer = session->authorizer();
    docOpts.workThreads = 2;
    docOpts.session = session;
    auto openedDocs = nodetool::documents::server::open(std::move(docOpts), allDocumentGrants(session->accountKey()));
    if (!openedDocs) {
        (void)host->shutdown();
        return openedDocs.error();
    }
    host->m_documents = std::shared_ptr<nodetool::documents::Documents>(std::move(openedDocs).value());

    nodetool::rows::server::ServerOptions rowOpts;
    rowOpts.baseUrl = session->baseUrl();
    rowOpts.token = session->token();
    rowOpts.accountKey = session->accountKey();
    rowOpts.expectedInstance = session->expectedInstance();
    rowOpts.authorizer = session->authorizer();
    rowOpts.workThreads = 2;
    rowOpts.session = session;
    auto openedRows = nodetool::rows::server::open(std::move(rowOpts), allRowGrants(session->accountKey()));
    if (!openedRows) {
        (void)host->shutdown();
        return openedRows.error();
    }
    host->m_rows = std::shared_ptr<nodetool::rows::Rows>(std::move(openedRows).value());

    host->m_settings = std::shared_ptr<nodetool::Settings>(nodetool::settings::server(session));
    host->m_secrets = std::shared_ptr<nodetool::Secrets>(nodetool::secrets::server(
        [session](std::string procedure, std::string input, bool mutation) {
            return session->callTrpc(std::move(procedure), std::move(input), mutation);
        }));

    if (!options.cacheRoot.isEmpty()) {
        nodetool::media::remote::Options mediaOpts;
        mediaOpts.baseUrl = session->baseUrl();
        mediaOpts.token = session->token();
        mediaOpts.accountKey = session->accountKey();
        mediaOpts.authorizer = session->authorizer();
        mediaOpts.cacheRoot = options.cacheRoot.toStdString();
        mediaOpts.sharedFolders = std::move(options.sharedFolders);
        mediaOpts.workThreads = 2;
        mediaOpts.transport = nodetool::session::makeTransport(
            session->client(),
            /*ownsClientShutdown=*/false,
            std::chrono::seconds(30),
            session->egressPolicy());
        nodetool::MediaGrants mediaGrants;
        mediaGrants.ownerId = session->accountKey();
        mediaGrants.readAssetMedia = true;
        mediaGrants.readPackageMedia = true;
        auto openedMedia = nodetool::media::remote::open(std::move(mediaOpts), std::move(mediaGrants));
        if (!openedMedia) {
            (void)host->shutdown();
            return openedMedia.error();
        }
        host->m_media = shareMediaStore(std::move(openedMedia).value());
    }

    host->m_services = std::make_shared<const Services>(
        providersClient(serverResolver(session)),
        (host->m_baseUrl.toString(QUrl::RemoveUserInfo) + QChar(0x1f) + host->m_token).toStdString());
    host->m_assets = assets::server(session, host->m_rows);
    return host;
}

nodetool::ShutdownStatus AppHost::shutdown(std::chrono::steady_clock::time_point deadline) {
    std::shared_ptr<nodetool::Secrets> secretsHandle;
    std::shared_ptr<nodetool::Settings> settingsHandle;
    std::shared_ptr<nodetool::MediaStore> mediaHandle;
    std::shared_ptr<nodetool::rows::Rows> rowsHandle;
    std::shared_ptr<nodetool::documents::Documents> documentsHandle;
    std::shared_ptr<nodetool::datastore::Datastore> datastoreHandle;
    std::shared_ptr<nodetool::daemon::Client> daemonHandle;
    nodetool::datastore::WriterLock fallbackLock;
    std::shared_ptr<nodetool::session::ServerSession> sessionHandle;
    std::shared_ptr<const Services> servicesHandle;
    std::shared_ptr<Assets> assetsHandle;
    bool ownsSession = false;
    {
        std::scoped_lock lock(m_shutdownMutex);
        if (m_shutdownDone) {
            return nodetool::ShutdownStatus::Complete;
        }
        m_shutdownDone = true;
        servicesHandle = std::move(m_services);
        assetsHandle = std::move(m_assets);
        secretsHandle = std::move(m_secrets);
        settingsHandle = std::move(m_settings);
        mediaHandle = std::move(m_media);
        rowsHandle = std::move(m_rows);
        documentsHandle = std::move(m_documents);
        datastoreHandle = std::move(m_datastore);
        daemonHandle = std::move(m_daemon);
        fallbackLock = std::move(m_fallbackWriterLock);
        sessionHandle = std::move(m_session);
        ownsSession = m_ownsSessionShutdown;
    }

    nodetool::ShutdownStatus status = nodetool::ShutdownStatus::Complete;
    // A panel that still holds a group keeps it: its calls end with the session or the sidecar.
    servicesHandle.reset();
    assetsHandle.reset();
    secretsHandle.reset();
    settingsHandle.reset();
    // MediaStore is wrapped via shareMediaStore so active playback/reader consumers keep it
    // alive until their last lease drops, and its custom deleter shuts it down off the UI thread.
    mediaHandle.reset();
    if (rowsHandle) {
        status = worstStatus(status, rowsHandle->shutdown(deadline));
        rowsHandle.reset();
    }
    if (documentsHandle) {
        status = worstStatus(status, documentsHandle->shutdown(deadline));
        documentsHandle.reset();
    }
    if (datastoreHandle) {
        status = worstStatus(status, datastoreHandle->shutdown(deadline));
        datastoreHandle.reset();
    }
#if defined(NODETOOL_APP_HOST_DAEMON)
    if (daemonHandle) {
        // Closes the connection, which is this app's lease on the daemon (D8).
        status = worstStatus(status, daemonHandle->shutdown(deadline));
        daemonHandle.reset();
    }
#endif
    fallbackLock.release();
    if (sessionHandle) {
        if (ownsSession) {
            status = worstStatus(status, sessionHandle->shutdown(deadline));
        }
        sessionHandle.reset();
    }
    return status;
}

}  // namespace nodetool::app
