// Qt-free copy of native/node-editor/src/server/MsgPack.cpp over nlohmann::json.
#include <nodetool/runs/msgpack.h>
#include <nodetool/runs/runs.h>

#include <nlohmann/json.hpp>

#include <bit>
#include <cmath>
#include <cstdint>
#include <vector>

namespace nodetool::runs {
namespace {

using Json = nlohmann::json;

constexpr std::size_t kMaxMessageBytes = std::size_t{32} * 1024 * 1024;
constexpr int kMaxDepth = 64;
// A 32 MiB frame of one-byte values would decode to tens of millions of nodes.
constexpr std::size_t kMaxNodes = 4'000'000;

void number(std::vector<std::byte>& b, std::uint64_t n, int size) {
    for (int i = size - 1; i >= 0; --i) b.push_back(static_cast<std::byte>((n >> (8U * static_cast<unsigned>(i))) & 0xffU));
}

void head(std::vector<std::byte>& b, std::uint8_t tag, std::uint64_t n) {
    b.push_back(static_cast<std::byte>(tag));
    number(b, n, 4);
}

// Every number goes out as float64 and every container with a 32-bit length, as the editor's encoder does.
void pack(std::vector<std::byte>& b, const Json& v) {
    if (v.is_boolean()) {
        b.push_back(static_cast<std::byte>(v.get<bool>() ? 0xc3 : 0xc2));
    } else if (v.is_number()) {
        b.push_back(std::byte{0xcb});
        number(b, std::bit_cast<std::uint64_t>(v.get<double>()), 8);
    } else if (v.is_string()) {
        const auto& s = v.get_ref<const std::string&>();
        head(b, 0xdb, s.size());
        for (const char c : s) b.push_back(static_cast<std::byte>(c));
    } else if (v.is_array()) {
        head(b, 0xdd, v.size());
        for (const auto& x : v) pack(b, x);
    } else if (v.is_object()) {
        head(b, 0xdf, v.size());
        for (auto it = v.begin(); it != v.end(); ++it) {
            pack(b, Json(it.key()));
            pack(b, it.value());
        }
    } else {
        b.push_back(std::byte{0xc0});
    }
}

bool validUtf8(std::span<const std::byte> s) {
    std::size_t i = 0;
    while (i < s.size()) {
        const auto c = std::to_integer<std::uint8_t>(s[i]);
        std::size_t extra = 0;
        std::uint32_t cp = 0;
        if (c < 0x80) { ++i; continue; }
        if ((c & 0xe0U) == 0xc0U) { extra = 1; cp = c & 0x1fU; }
        else if ((c & 0xf0U) == 0xe0U) { extra = 2; cp = c & 0x0fU; }
        else if ((c & 0xf8U) == 0xf0U) { extra = 3; cp = c & 0x07U; }
        else return false;
        if (i + extra >= s.size()) return false;
        for (std::size_t k = 1; k <= extra; ++k) {
            const auto n = std::to_integer<std::uint8_t>(s[i + k]);
            if ((n & 0xc0U) != 0x80U) return false;
            cp = (cp << 6U) | (n & 0x3fU);
        }
        if ((extra == 1 && cp < 0x80) || (extra == 2 && cp < 0x800) || (extra == 3 && cp < 0x10000) ||
            cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
            return false;
        }
        i += extra + 1;
    }
    return true;
}

// A double that holds an integer becomes a JSON integer, so the text reads as QJsonDocument writes it.
Json numberValue(double value) {
    if (std::trunc(value) == value && std::fabs(value) < 9007199254740992.0) {
        return Json(static_cast<std::int64_t>(value));
    }
    return Json(value);
}

class Reader {
public:
    explicit Reader(std::span<const std::byte> bytes) : b(bytes) {}
    std::span<const std::byte> b;
    std::size_t p = 0;
    bool ok = true;
    std::size_t nodes = 0;

    std::uint64_t take(std::size_t n) {
        if (n > b.size() - p) { ok = false; return 0; }
        std::uint64_t v = 0;
        while (n-- > 0) v = (v << 8U) | std::to_integer<std::uint8_t>(b[p++]);
        return v;
    }

    Json read(int depth = 0) {
        if (depth > kMaxDepth || p >= b.size() || ++nodes > kMaxNodes) { ok = false; return {}; }
        const auto c = static_cast<std::uint8_t>(take(1));
        std::uint64_t count = 0;
        enum { String, Array, Map } kind = String;
        if (c < 128) return numberValue(c);
        if (c >= 224) return numberValue(static_cast<std::int8_t>(c));
        if ((c & 0xe0U) == 0xa0U) { kind = String; count = c & 31U; }
        else if ((c & 0xf0U) == 0x90U) { kind = Array; count = c & 15U; }
        else if ((c & 0xf0U) == 0x80U) { kind = Map; count = c & 15U; }
        else {
            switch (c) {
            case 0xc0: return nullptr;
            case 0xc2: return false;
            case 0xc3: return true;
            case 0xcc: return numberValue(static_cast<double>(take(1)));
            case 0xcd: return numberValue(static_cast<double>(take(2)));
            case 0xce: return numberValue(static_cast<double>(take(4)));
            case 0xcf: return numberValue(static_cast<double>(take(8)));
            case 0xd0: return numberValue(static_cast<std::int8_t>(take(1)));
            case 0xd1: return numberValue(static_cast<std::int16_t>(take(2)));
            case 0xd2: return numberValue(static_cast<std::int32_t>(take(4)));
            case 0xd3: return numberValue(static_cast<double>(static_cast<std::int64_t>(take(8))));
            case 0xca: {
                const auto value = static_cast<double>(std::bit_cast<float>(static_cast<std::uint32_t>(take(4))));
                if (!std::isfinite(value)) ok = false;
                return numberValue(value);
            }
            case 0xcb: {
                const auto value = std::bit_cast<double>(take(8));
                if (!std::isfinite(value)) ok = false;
                return numberValue(value);
            }
            case 0xd9: kind = String; count = take(1); break;
            case 0xda: kind = String; count = take(2); break;
            case 0xdb: kind = String; count = take(4); break;
            case 0xdc: kind = Array; count = take(2); break;
            case 0xdd: kind = Array; count = take(4); break;
            case 0xde: kind = Map; count = take(2); break;
            case 0xdf: kind = Map; count = take(4); break;
            default: ok = false; return {};
            }
        }
        if (!ok || count > b.size() - p) { ok = false; return {}; }
        if (kind == String) {
            const auto text = b.subspan(p, static_cast<std::size_t>(count));
            if (!validUtf8(text)) { ok = false; return {}; }
            p += static_cast<std::size_t>(count);
            return std::string(reinterpret_cast<const char*>(text.data()), text.size());
        }
        if (kind == Array) {
            Json a = Json::array();
            for (std::uint64_t i = 0; i < count && ok; ++i) a.push_back(read(depth + 1));
            return a;
        }
        Json o = Json::object();
        for (std::uint64_t i = 0; i < count && ok; ++i) {
            auto k = read(depth + 1);
            if (!k.is_string() || o.contains(k.get<std::string>())) { ok = false; break; }
            auto value = read(depth + 1);
            o[k.get<std::string>()] = std::move(value);
        }
        return o;
    }
};

} // namespace

Result<Bytes> encodeMsgPack(std::string_view json) {
    Json value = Json::parse(json, nullptr, false);
    if (value.is_discarded()) return Error{Errc::Invalid, "run command is not JSON", {}};
    std::vector<std::byte> out;
    pack(out, value);
    return Bytes(std::move(out));
}

Result<std::string> decodeMsgPack(std::span<const std::byte> bytes) {
    if (bytes.size() > kMaxMessageBytes) return Error{Errc::Corrupt, "Invalid MsgPack run event", {}};
    Reader reader(bytes);
    auto value = reader.read();
    if (!reader.ok || reader.p != bytes.size()) return Error{Errc::Corrupt, "Invalid MsgPack run event", {}};
    return value.dump();
}

} // namespace nodetool::runs
