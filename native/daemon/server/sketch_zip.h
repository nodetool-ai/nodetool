#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

// The zip container of a sketch file (sketch_file.h): the writer that puts
// entries in a fixed order, stored or deflated, and the bounded reader of
// unzip-bounded.ts. zlib does the deflate, the inflate and the checksum.
// Free functions with no state: each is safe on any thread.
namespace nodetool::daemon::server::sketchzip {

// One entry to write. A value: it owns its name and its bytes.
struct Entry {
    std::string name;
    std::string bytes;
    // False: the entry is deflated. True: it is stored as it is.
    bool stored = true;
};

// The zip of `entries`, in their order. Every entry carries the date
// 2000-01-01, so equal entries give equal bytes. Nullopt: an entry is larger
// than a zip without the 64 bit extension holds, or zlib failed.
std::optional<std::string> write(const std::vector<Entry>& entries);

struct Limits {
    std::uint64_t maxBytes = 512ULL * 1024 * 1024;
    std::size_t maxEntries = 10000;
};

// The entries of a zip by name, in the order of its directory. A value.
struct Archive {
    std::vector<std::pair<std::string, std::string>> entries;
    // The entry `name`. With two entries of one name the last one counts,
    // as it does for the object fflate returns. Null: no such entry.
    const std::string* find(std::string_view name) const noexcept;
};

// Reads `bytes`. Returns the archive, or the reason the bytes are refused in
// `error`. The limits apply to the sizes the directory declares, before any
// entry is inflated, and an entry that inflates to another size is refused.
std::optional<Archive> read(std::string_view bytes, const Limits& limits, std::string& error);

} // namespace nodetool::daemon::server::sketchzip
