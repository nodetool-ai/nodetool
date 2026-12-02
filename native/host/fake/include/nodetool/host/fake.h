#pragma once

#include "nodetool/host/host.h"

namespace nodetool::host::fake {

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
    friend std::unique_ptr<Host> make(struct FakeOptions, Grants);
    // Script driver and Host independently retain link entries.
    std::shared_ptr<State> m_state;
};

// Value options. Shared link lets a driver feed chunks while the Host reads them.
struct FakeOptions {
    std::shared_ptr<Link> link;
    // An external owner can retry shutdown after a timed-out Host is destroyed.
    std::shared_ptr<Lane> work;
    std::string instanceId = "fake";
};
std::unique_ptr<Host> make(FakeOptions options, Grants grants);

} // namespace nodetool::host::fake
