#include "sketch_zip.h"

#include <zlib.h>

#include <algorithm>
#include <array>
#include <limits>

namespace nodetool::documents::sketchzip {
namespace {

constexpr std::uint32_t kLocalSignature = 0x04034b50;
constexpr std::uint32_t kCentralSignature = 0x02014b50;
constexpr std::uint32_t kEndSignature = 0x06054b50;
constexpr std::size_t kLocalHeader = 30;
constexpr std::size_t kCentralHeader = 46;
constexpr std::size_t kEndRecord = 22;
constexpr std::uint16_t kStored = 0;
constexpr std::uint16_t kDeflated = 8;
// 2000-01-01 00:00:00 in the date and time fields of a zip entry.
constexpr std::uint16_t kEntryDate = (20U << 9U) | (1U << 5U) | 1U;
constexpr std::uint16_t kEntryTime = 0;
constexpr std::uint16_t kUtf8Names = 0x0800;
constexpr std::uint16_t kEncrypted = 0x0001;
constexpr std::uint32_t kNoSize32 = 0xFFFFFFFF;

void put16(std::string& out, std::uint16_t value) {
    out.push_back(static_cast<char>(value & 0xFFU));
    out.push_back(static_cast<char>(value >> 8U));
}
void put32(std::string& out, std::uint32_t value) {
    put16(out, static_cast<std::uint16_t>(value & 0xFFFFU));
    put16(out, static_cast<std::uint16_t>(value >> 16U));
}

std::uint16_t get16(std::string_view bytes, std::size_t at) {
    return static_cast<std::uint16_t>(static_cast<unsigned>(static_cast<unsigned char>(bytes[at])) | (static_cast<unsigned>(static_cast<unsigned char>(bytes[at + 1])) << 8U));
}
std::uint32_t get32(std::string_view bytes, std::size_t at) {
    return static_cast<std::uint32_t>(get16(bytes, at)) | (static_cast<std::uint32_t>(get16(bytes, at + 2)) << 16U);
}

const Bytef* zbytes(std::string_view bytes) {
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): zlib reads bytes as unsigned char
    return reinterpret_cast<const Bytef*>(bytes.data());
}
Bytef* zbytes(std::string& bytes) {
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): zlib writes bytes as unsigned char
    return reinterpret_cast<Bytef*>(bytes.data());
}

std::uint32_t checksum(std::string_view bytes) {
    uLong crc = crc32(0L, Z_NULL, 0);
    std::size_t at = 0;
    while (at < bytes.size()) {
        const std::size_t part = std::min<std::size_t>(bytes.size() - at, 1U << 30U);
        crc = crc32(crc, zbytes(bytes.substr(at, part)), static_cast<uInt>(part));
        at += part;
    }
    return static_cast<std::uint32_t>(crc);
}

// One zlib stream. Ended in the destructor (rule 6).
class Stream {
public:
    enum class Mode : std::uint8_t { Deflate, Inflate };
    explicit Stream(Mode mode) : m_mode(mode) {
        // Raw deflate data, as a zip entry holds it: negative window bits.
        m_ready = mode == Mode::Deflate ? deflateInit2(&m_z, 6, Z_DEFLATED, -15, 8, Z_DEFAULT_STRATEGY) == Z_OK : inflateInit2(&m_z, -15) == Z_OK;
    }
    Stream(const Stream&) = delete;
    Stream& operator=(const Stream&) = delete;
    ~Stream() {
        if (!m_ready) return;
        if (m_mode == Mode::Deflate) (void)deflateEnd(&m_z);
        else (void)inflateEnd(&m_z);
    }
    bool ready() const noexcept { return m_ready; }
    z_stream& z() noexcept { return m_z; }

private:
    z_stream m_z{};
    Mode m_mode;
    bool m_ready = false;
};

std::optional<std::string> deflated(std::string_view bytes) {
    if (bytes.size() > std::numeric_limits<uInt>::max()) return std::nullopt;
    Stream stream(Stream::Mode::Deflate);
    if (!stream.ready()) return std::nullopt;
    std::string out(deflateBound(&stream.z(), static_cast<uLong>(bytes.size())), '\0');
    if (out.size() > std::numeric_limits<uInt>::max()) return std::nullopt;
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-const-cast): zlib does not write to its input
    stream.z().next_in = const_cast<Bytef*>(zbytes(bytes));
    stream.z().avail_in = static_cast<uInt>(bytes.size());
    stream.z().next_out = zbytes(out);
    stream.z().avail_out = static_cast<uInt>(out.size());
    if (deflate(&stream.z(), Z_FINISH) != Z_STREAM_END) return std::nullopt;
    out.resize(out.size() - stream.z().avail_out);
    return out;
}

// `bytes` inflated to exactly `size` bytes. Nullopt: the data is damaged or has another size.
std::optional<std::string> inflated(std::string_view bytes, std::size_t size) {
    if (bytes.size() > std::numeric_limits<uInt>::max() || size > std::numeric_limits<uInt>::max()) return std::nullopt;
    Stream stream(Stream::Mode::Inflate);
    if (!stream.ready()) return std::nullopt;
    // One more byte than declared, so that a longer stream does not end with Z_STREAM_END.
    std::string out(size + 1, '\0');
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-const-cast): zlib does not write to its input
    stream.z().next_in = const_cast<Bytef*>(zbytes(bytes));
    stream.z().avail_in = static_cast<uInt>(bytes.size());
    stream.z().next_out = zbytes(out);
    stream.z().avail_out = static_cast<uInt>(out.size());
    if (inflate(&stream.z(), Z_FINISH) != Z_STREAM_END || stream.z().avail_out != 1) return std::nullopt;
    out.resize(size);
    return out;
}

bool ascii(std::string_view text) {
    return std::all_of(text.begin(), text.end(), [](char c) { return static_cast<unsigned char>(c) < 0x80; });
}

} // namespace

std::optional<std::string> write(const std::vector<Entry>& entries) {
    if (entries.size() > 0xFFFE) return std::nullopt;
    std::string out;
    std::string directory;
    for (const Entry& entry : entries) {
        std::optional<std::string> packed;
        if (!entry.stored) {
            packed = deflated(entry.bytes);
            if (!packed) return std::nullopt;
        }
        const std::string_view data = packed ? std::string_view(*packed) : std::string_view(entry.bytes);
        if (entry.bytes.size() >= kNoSize32 || data.size() >= kNoSize32 || out.size() >= kNoSize32 || entry.name.size() > 0xFFFF) return std::nullopt;
        const std::uint16_t flags = ascii(entry.name) ? 0 : kUtf8Names;
        const std::uint16_t method = entry.stored ? kStored : kDeflated;
        const std::uint16_t needed = entry.stored ? 10 : 20;
        const std::uint32_t crc = checksum(entry.bytes);
        const auto offset = static_cast<std::uint32_t>(out.size());
        const auto fields = [&](std::string& to) {
            put16(to, needed);
            put16(to, flags);
            put16(to, method);
            put16(to, kEntryTime);
            put16(to, kEntryDate);
            put32(to, crc);
            put32(to, static_cast<std::uint32_t>(data.size()));
            put32(to, static_cast<std::uint32_t>(entry.bytes.size()));
            put16(to, static_cast<std::uint16_t>(entry.name.size()));
            put16(to, 0);  // no extra field
        };
        put32(out, kLocalSignature);
        fields(out);
        out += entry.name;
        out += data;

        put32(directory, kCentralSignature);
        put16(directory, 20);  // made by: the zip format 2.0
        fields(directory);
        put16(directory, 0);  // no comment
        put16(directory, 0);  // disk
        put16(directory, 0);  // internal attributes
        put32(directory, 0);  // external attributes
        put32(directory, offset);
        directory += entry.name;
    }
    if (out.size() >= kNoSize32 || directory.size() >= kNoSize32) return std::nullopt;
    const auto start = static_cast<std::uint32_t>(out.size());
    const auto size = static_cast<std::uint32_t>(directory.size());
    out += directory;
    put32(out, kEndSignature);
    put16(out, 0);
    put16(out, 0);
    put16(out, static_cast<std::uint16_t>(entries.size()));
    put16(out, static_cast<std::uint16_t>(entries.size()));
    put32(out, size);
    put32(out, start);
    put16(out, 0);
    return out;
}

const std::string* Archive::find(std::string_view name) const noexcept {
    for (auto it = entries.rbegin(); it != entries.rend(); ++it) {
        if (it->first == name) return &it->second;
    }
    return nullptr;
}

std::optional<Archive> read(std::string_view bytes, const Limits& limits, std::string& error) {
    const auto refuse = [&](std::string why) -> std::optional<Archive> {
        error = std::move(why);
        return std::nullopt;
    };
    if (bytes.size() < kEndRecord) return refuse("invalid zip data");
    // The end record is the last one, before a comment of at most 65535 bytes.
    std::optional<std::size_t> end;
    const std::size_t lowest = bytes.size() - std::min<std::size_t>(bytes.size(), kEndRecord + 0xFFFF);
    for (std::size_t at = bytes.size() - kEndRecord + 1; at-- > lowest;) {
        if (get32(bytes, at) == kEndSignature) {
            end = at;
            break;
        }
    }
    if (!end) return refuse("invalid zip data");
    const std::size_t count = get16(bytes, *end + 10);
    const std::uint32_t directorySize = get32(bytes, *end + 12);
    std::size_t at = get32(bytes, *end + 16);
    if (count == 0xFFFF || at == kNoSize32 || directorySize == kNoSize32) return refuse("a zip with the 64 bit extension is not read");
    if (count > limits.maxEntries) return refuse("Bundle rejected: too many entries (limit " + std::to_string(limits.maxEntries) + ")");

    struct Member {
        std::string name;
        std::uint16_t method = 0;
        std::uint32_t crc = 0;
        std::size_t packed = 0;
        std::size_t size = 0;
        std::size_t local = 0;
    };
    std::vector<Member> members;
    members.reserve(count);
    std::uint64_t total = 0;
    for (std::size_t i = 0; i < count; ++i) {
        if (at > bytes.size() || bytes.size() - at < kCentralHeader || get32(bytes, at) != kCentralSignature) return refuse("invalid zip data");
        const std::uint16_t flags = get16(bytes, at + 8);
        Member member;
        member.method = get16(bytes, at + 10);
        member.crc = get32(bytes, at + 16);
        member.packed = get32(bytes, at + 20);
        member.size = get32(bytes, at + 24);
        const std::size_t nameSize = get16(bytes, at + 28);
        const std::size_t skip = static_cast<std::size_t>(get16(bytes, at + 30)) + get16(bytes, at + 32);
        member.local = get32(bytes, at + 42);
        if (bytes.size() - at - kCentralHeader < nameSize + skip) return refuse("invalid zip data");
        member.name = std::string(bytes.substr(at + kCentralHeader, nameSize));
        at += kCentralHeader + nameSize + skip;
        if (member.packed == kNoSize32 || member.size == kNoSize32 || member.local == kNoSize32) return refuse("a zip with the 64 bit extension is not read");
        if ((flags & kEncrypted) != 0) return refuse("an encrypted zip is not read");
        total += member.size;
        if (total > limits.maxBytes) return refuse("Bundle rejected: decompressed size exceeds " + std::to_string(limits.maxBytes) + " bytes");
        members.push_back(std::move(member));
    }

    Archive archive;
    archive.entries.reserve(members.size());
    for (Member& member : members) {
        if (member.local > bytes.size() || bytes.size() - member.local < kLocalHeader || get32(bytes, member.local) != kLocalSignature) {
            return refuse("invalid zip data");
        }
        const std::size_t data = member.local + kLocalHeader + get16(bytes, member.local + 26) + get16(bytes, member.local + 28);
        if (data > bytes.size() || bytes.size() - data < member.packed) return refuse("invalid zip data");
        const std::string_view packed = bytes.substr(data, member.packed);
        if (member.method == kStored) {
            if (member.packed != member.size) return refuse("invalid zip data");
            if (checksum(packed) != member.crc) return refuse("zip entry CRC mismatch: " + member.name);
            archive.entries.emplace_back(std::move(member.name), std::string(packed));
        } else if (member.method == kDeflated) {
            auto plain = inflated(packed, member.size);
            if (!plain) return refuse("invalid zip data");
            if (checksum(*plain) != member.crc) return refuse("zip entry CRC mismatch: " + member.name);
            archive.entries.emplace_back(std::move(member.name), std::move(*plain));
        } else {
            return refuse("unknown compression type " + std::to_string(member.method));
        }
    }
    return archive;
}

} // namespace nodetool::documents::sketchzip
