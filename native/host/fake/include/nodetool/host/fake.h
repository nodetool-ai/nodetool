#pragma once

#include "nodetool/host/host.h"
#include "nodetool/host/detail/thread_role.h"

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

// Thread-safe scripted document backend. State's mutex guards rows, mutations and scripts.
// Revisions are "r0", "r1", ... per row. A save commits as the router does (section 7.4).
class DocumentServer {
public:
    struct State;
    DocumentServer();
    ~DocumentServer();
    DocumentServer(const DocumentServer&) = delete;
    DocumentServer& operator=(const DocumentServer&) = delete;
    void put(DocumentKind kind, std::string id, std::string body, std::string projectId = {});
    // The next save commits, then its reply is lost with `code` (Timeout, Offline or Cancelled).
    void loseNextReply(Errc code);
    // The next save fails with `code` before it reaches the row.
    void failNext(Errc code);
    // Another writer commits `body` now.
    void writeConcurrently(DocumentKind kind, const std::string& id, std::string body);
    // A held save waits on the work lane until release or a stop.
    void hold(bool on);
    void moveToProject(DocumentKind kind, const std::string& id, std::string projectId);
    std::size_t writes(DocumentKind kind, const std::string& id) const;
    std::string body(DocumentKind kind, const std::string& id) const;
    std::string revision(DocumentKind kind, const std::string& id) const;
    // The thread role of every save, recorded where the save ran.
    std::vector<ThreadRole> saveRoles() const;
    bool saving() const;
private:
    friend std::unique_ptr<Host> make(struct FakeOptions, Grants);
    // The script driver and Host jobs independently retain the rows.
    std::shared_ptr<State> m_state;
};

// Value options. Shared link lets a driver feed chunks while the Host reads them.
struct FakeOptions {
    std::shared_ptr<Link> link;
    // An external owner can retry shutdown after a timed-out Host is destroyed.
    std::shared_ptr<Lane> work;
    std::string instanceId = "fake";
    std::shared_ptr<DocumentServer> documents;
};
std::unique_ptr<Host> make(FakeOptions options, Grants grants);

} // namespace nodetool::host::fake
