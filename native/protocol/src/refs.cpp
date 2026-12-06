#include <nodetool/protocol/refs.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <cctype>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_set>
#include <vector>

namespace nodetool::protocol {
namespace {

constexpr std::string_view kSerializedLayerPrefix = "ntlayer:";
constexpr std::string_view kAssetLocatorPrefix = "asset://";
constexpr std::string_view kStoragePathMarker = "/api/storage/";

bool isAlnumAscii(char c) noexcept {
    return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}

bool endsWithCaseInsensitive(std::string_view s, std::string_view suffix) noexcept {
    if (s.size() < suffix.size()) return false;
    const std::size_t offset = s.size() - suffix.size();
    for (std::size_t i = 0; i < suffix.size(); ++i) {
        const char a = static_cast<char>(std::tolower(static_cast<unsigned char>(s[offset + i])));
        if (a != suffix[i]) return false;
    }
    return true;
}

// Mirrors `/(?:asset|entity)_?ids?$/i` from packages/protocol/src/closure.ts.
bool isAssetIdKey(std::string_view key) noexcept {
    constexpr std::array<std::string_view, 8> kSuffixes = {
        "assetid", "assetids", "asset_id", "asset_ids", "entityid", "entityids", "entity_id", "entity_ids",
    };
    for (const auto suffix : kSuffixes) {
        if (endsWithCaseInsensitive(key, suffix)) return true;
    }
    return false;
}

// Mirrors `/by_?asset_?id$/i` from packages/protocol/src/closure.ts.
bool isByAssetIdKey(std::string_view key) noexcept {
    constexpr std::array<std::string_view, 4> kSuffixes = {
        "byassetid", "by_assetid", "byasset_id", "by_asset_id",
    };
    for (const auto suffix : kSuffixes) {
        if (endsWithCaseInsensitive(key, suffix)) return true;
    }
    return false;
}

std::optional<std::string_view> idFromLocator(std::string_view value) noexcept {
    if (!value.starts_with(kAssetLocatorPrefix)) return std::nullopt;
    // remove_prefix and remove_suffix cannot throw; every count is within the view.
    std::string_view last = value;
    last.remove_prefix(kAssetLocatorPrefix.size());
    const std::size_t q = last.find_first_of("?#");
    if (q != std::string_view::npos) last.remove_suffix(last.size() - q);
    const std::size_t slash = last.rfind('/');
    if (slash != std::string_view::npos) last.remove_prefix(slash + 1);
    const std::size_t dot = last.rfind('.');
    if (dot != std::string_view::npos) last.remove_suffix(last.size() - dot);
    if (!isAssetId(last)) return std::nullopt;
    return last;
}

// Mirrors `/\/api\/storage\/(?:[^/?#]+\/)?([0-9a-f]{32})(?:_thumb|_proxy)?\.[A-Za-z0-9]+/g`.
void scanStoragePaths(std::string_view value, std::unordered_set<std::string>& found) {
    std::size_t pos = 0;
    while (pos < value.size()) {
        const std::size_t hit = value.find(kStoragePathMarker, pos);
        if (hit == std::string_view::npos) break;
        const std::size_t afterMarker = hit + kStoragePathMarker.size();

        auto tryMatchAt = [&](std::size_t idStart) -> std::size_t {
            if (idStart + 32 > value.size()) return 0;
            const std::string_view candidate = value.substr(idStart, 32);
            if (!isAssetId(candidate)) return 0;
            std::size_t cur = idStart + 32;
            const std::string_view tail = value.substr(cur);
            if (tail.starts_with("_thumb") || tail.starts_with("_proxy")) cur += 6;
            if (cur >= value.size() || value[cur] != '.') return 0;
            ++cur;
            const std::size_t extStart = cur;
            while (cur < value.size() && isAlnumAscii(value[cur])) ++cur;
            if (cur == extStart) return 0;
            found.emplace(candidate);
            return cur;
        };

        std::size_t nextEnd = 0;
        // Try optional `<owner>/` segment first (JS regex `(?:[^/?#]+\/)?` is greedy).
        std::size_t segEnd = afterMarker;
        while (segEnd < value.size() && value[segEnd] != '/' && value[segEnd] != '?' && value[segEnd] != '#') {
            ++segEnd;
        }
        if (segEnd > afterMarker && segEnd < value.size() && value[segEnd] == '/') {
            nextEnd = tryMatchAt(segEnd + 1);
        }
        if (nextEnd == 0) {
            nextEnd = tryMatchAt(afterMarker);
        }
        pos = (nextEnd > hit) ? nextEnd : (afterMarker);
    }
}

std::optional<std::string> decodeBase64(std::string_view encoded) {
    static constexpr std::array<std::int8_t, 256> kTable = [] {
        std::array<std::int8_t, 256> t{};
        t.fill(-1);
        for (int c = 'A'; c <= 'Z'; ++c) t[static_cast<std::size_t>(c)] = static_cast<std::int8_t>(c - 'A');
        for (int c = 'a'; c <= 'z'; ++c) t[static_cast<std::size_t>(c)] = static_cast<std::int8_t>(c - 'a' + 26);
        for (int c = '0'; c <= '9'; ++c) t[static_cast<std::size_t>(c)] = static_cast<std::int8_t>(c - '0' + 52);
        t[static_cast<std::size_t>('+')] = 62;
        t[static_cast<std::size_t>('/')] = 63;
        return t;
    }();

    std::string out;
    out.reserve((encoded.size() * 3U) / 4U);
    std::uint32_t acc = 0;
    int bits = 0;
    int padding = 0;
    for (const char ch : encoded) {
        if (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n') continue;
        if (ch == '=') {
            ++padding;
            continue;
        }
        if (padding > 0) return std::nullopt;
        const std::int8_t v = kTable[static_cast<unsigned char>(ch)];
        if (v < 0) return std::nullopt;
        acc = (acc << 6U) | static_cast<std::uint32_t>(v);
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out.push_back(static_cast<char>((acc >> static_cast<unsigned>(bits)) & 0xFFU));
        }
    }
    if (padding > 2) return std::nullopt;
    return out;
}

void addFromString(std::string_view value, std::unordered_set<std::string>& found, bool allowLayerEnvelope = true) {
    if (allowLayerEnvelope && value.starts_with(kSerializedLayerPrefix)) {
        const auto decodedBytes = decodeBase64(value.substr(kSerializedLayerPrefix.size()));
        if (!decodedBytes.has_value()) return;
        const auto parsed = nlohmann::json::parse(*decodedBytes, nullptr, false);
        if (!parsed.is_object()) return;
        const auto it = parsed.find("image");
        if (it != parsed.end() && it->is_string()) {
            const auto& img = it->get_ref<const std::string&>();
            if (!img.starts_with(kSerializedLayerPrefix)) {
                addFromString(img, found, false);
            }
        }
        return;
    }
    if (const auto locator = idFromLocator(value)) {
        found.emplace(*locator);
    }
    if (value.find(kStoragePathMarker) != std::string_view::npos) {
        scanStoragePaths(value, found);
    }
}

// Single-pass SAX handler mirroring packages/protocol/src/closure.ts `collect()`.
// Stack-local only, zero DOM allocation.
class RefsSaxHandler final : public nlohmann::json::json_sax_t {
public:
    explicit RefsSaxHandler(std::unordered_set<std::string>& out) : m_found(out) {}

    bool null() override {
        clearPending();
        return true;
    }
    bool boolean(bool /*val*/) override {
        clearPending();
        return true;
    }
    bool number_integer(number_integer_t /*val*/) override {
        clearPending();
        return true;
    }
    bool number_unsigned(number_unsigned_t /*val*/) override {
        clearPending();
        return true;
    }
    bool number_float(number_float_t /*val*/, const string_t& /*s*/) override {
        clearPending();
        return true;
    }
    bool binary(binary_t& /*val*/) override {
        clearPending();
        return true;
    }

    bool string(string_t& val) override {
        const bool checkAssetId = m_pendingAssetId || (!m_stack.empty() && m_stack.back().inAssetIdArray);
        clearPending();
        if (checkAssetId && isAssetId(val)) {
            m_found.insert(val);
        }
        addFromString(val, m_found);
        return true;
    }

    bool start_object(std::size_t /*elements*/) override {
        Frame frame;
        frame.isObject = true;
        frame.inByAssetIdMap = m_pendingByAssetId;
        clearPending();
        m_stack.push_back(frame);
        return true;
    }

    bool key(string_t& val) override {
        if (!m_stack.empty() && m_stack.back().inByAssetIdMap && isAssetId(val)) {
            m_found.insert(val);
        }
        m_pendingAssetId = isAssetIdKey(val);
        m_pendingByAssetId = isByAssetIdKey(val);
        return true;
    }

    bool end_object() override {
        if (!m_stack.empty()) m_stack.pop_back();
        clearPending();
        return true;
    }

    bool start_array(std::size_t /*elements*/) override {
        Frame frame;
        frame.isObject = false;
        frame.inAssetIdArray = m_pendingAssetId || (!m_stack.empty() && m_stack.back().inAssetIdArray);
        clearPending();
        m_stack.push_back(frame);
        return true;
    }

    bool end_array() override {
        if (!m_stack.empty()) m_stack.pop_back();
        clearPending();
        return true;
    }

    bool parse_error(std::size_t /*position*/, const std::string& /*lastToken*/,
                     const nlohmann::json::exception& /*ex*/) override {
        return false;
    }

private:
    struct Frame {
        bool isObject = false;
        bool inAssetIdArray = false;
        bool inByAssetIdMap = false;
    };

    void clearPending() noexcept {
        m_pendingAssetId = false;
        m_pendingByAssetId = false;
    }

    std::unordered_set<std::string>& m_found;
    std::vector<Frame> m_stack;
    bool m_pendingAssetId = false;
    bool m_pendingByAssetId = false;
};

} // namespace

bool isAssetId(std::string_view value) noexcept {
    if (value.size() != 32) return false;
    for (const char c : value) {
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
    }
    return true;
}

std::vector<std::string> refsOf(std::string_view input) {
    std::unordered_set<std::string> found;
    RefsSaxHandler sax(found);
    if (!nlohmann::json::sax_parse(input.begin(), input.end(), &sax, nlohmann::json::input_format_t::json, false)) {
        // Not valid JSON: mirror closure.ts fallback and scan raw text as one string value.
        found.clear();
        addFromString(input, found);
    }
    std::vector<std::string> sorted(found.begin(), found.end());
    std::sort(sorted.begin(), sorted.end());
    return sorted;
}

} // namespace nodetool::protocol
