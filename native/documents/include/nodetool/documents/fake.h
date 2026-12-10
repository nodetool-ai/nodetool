#pragma once

#include <nodetool/core/detail/thread_role.h>
#include <nodetool/documents/documents.h>

#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace nodetool::documents::fake {

// Thread-safe scripted document backend. State's mutex guards rows, mutations,
// watches, and scripted faults. Revisions are "r0", "r1", ... per row.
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
    // The next unforced autosave fails with Busy and this retry-after, as the
    // server's rate limit does. Manual and checkpoint saves pass.
    void rateLimitNextAutosave(std::int64_t retryAfterMs);
    // Another writer commits `body` now.
    void writeConcurrently(DocumentKind kind, const std::string& id, std::string body);
    // A held save waits on the work lane until release or a stop.
    void hold(bool on);
    void moveToProject(DocumentKind kind, const std::string& id, std::string projectId);
    // The reply JSON of every later workflowVersions(call, ...). A call without
    // a scripted reply fails with NotFound.
    void scriptVersions(VersionCall call, std::string reply);
    // "<call> <input JSON>" of every workflowVersions call, oldest first.
    std::vector<std::string> versionCalls() const;
    // Delivers a document event to matching watch() subscribers on their receivers.
    void publish(DocumentEvent event);

    std::size_t writes(DocumentKind kind, const std::string& id) const;
    std::string body(DocumentKind kind, const std::string& id) const;
    std::string revision(DocumentKind kind, const std::string& id) const;
    // SaveOptions::saveType of every committed save, oldest first ("" for manual).
    std::vector<std::string> saveTypes(DocumentKind kind, const std::string& id) const;
    // The thread role of every save, recorded where the save ran.
    std::vector<ThreadRole> saveRoles() const;
    bool saving() const;

private:
    friend std::unique_ptr<Documents> make(struct FakeOptions, DocumentGrants);
    // The script driver and fake backend jobs independently retain the rows.
    std::shared_ptr<State> m_state;
};

// Value options. An external owner can pass `work` to retry shutdown after destruction.
struct FakeOptions {
    std::shared_ptr<Lane> work;
    std::string instanceId = "fake";
    std::shared_ptr<DocumentServer> server;
};

std::unique_ptr<Documents> make(FakeOptions options, DocumentGrants grants);

} // namespace nodetool::documents::fake
