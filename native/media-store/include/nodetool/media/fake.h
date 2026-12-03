#pragma once

#include <nodetool/media/media.h>

#include <memory>
#include <optional>
#include <string>

namespace nodetool::media::fake {

// Immutable entry description. Bytes must be one immutable revision.
struct Media {
    MediaRef ref;
    std::string revision;
    std::uint64_t size = 0;
    MediaVariant variant = MediaVariant::Original;
    std::string contentType;
    Bytes bytes;
    std::optional<Error> error;
};

// Thread-safe scripted link. State's mutex guards entries, chunks and subscribers.
class Link {
public:
    struct State;
    Link();
    ~Link();
    Link(const Link&) = delete;
    Link& operator=(const Link&) = delete;
    void put(Media media);
    void append(MediaRef ref, Bytes bytes);
    std::size_t lookups() const;
private:
    friend std::unique_ptr<MediaStore> make(struct Options, MediaGrants);
    // Script driver and fake store independently retain link entries.
    std::shared_ptr<State> m_state;
};

// Value options. Shared link lets a driver feed chunks while the store reads them.
struct Options {
    std::shared_ptr<Link> link;
    // An external owner can retry shutdown after a timed-out store is destroyed.
    std::shared_ptr<Lane> work;
};

// Creates a deterministic, Qt-free fake MediaStore for unit tests.
std::unique_ptr<MediaStore> make(Options options, MediaGrants grants);

} // namespace nodetool::media::fake
