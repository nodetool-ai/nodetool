#pragma once

#include "nodetool/host/documents.h"
#include "nodetool/host/local/reads.h"

#include <cstdint>
#include <filesystem>
#include <memory>
#include <optional>
#include <string>

namespace nodetool::host::local {

// What the older-server probe found (H:7.5, D14).
enum class ServerProbe : std::uint8_t {
    NoServer,         // nothing answered on the port
    ChangeLogServer,  // a server that reads change_log answered
    OlderServer,      // a server without change_log answered: local writes stay off
};

// GET /ready on 127.0.0.1:`port`, with `timeout` for the connect and the
// reply. A reply without `x-nodetool-change-log: 1` is an older server.
ServerProbe probeLocalServer(std::uint16_t port, std::chrono::milliseconds timeout);

// Whether the database has the tables local writes need: document_mutations
// and change_log, with the change_log trigger of each kind table (H:7.5).
// It counts the triggers and does not compare their text.
bool hasLocalWriteSchema(const std::filesystem::path& database);

// Documents on the Write lane (H:7.4): load and save through the write
// instance of the documents module. A save forwards its mutationId, so a
// replay of a committed save answers with the stored result (replayed).
// create and remove are not in this version.
// Thread-safe: the members are immutable after construction, the lanes are
// thread-safe.
class LocalDocuments final : public Documents {
public:
    // `writes` is null when local writes are off; `refusal` then says why.
    LocalDocuments(std::shared_ptr<ReadLane> writes, Error refusal, std::vector<DocumentKind> readKinds,
                   std::vector<DocumentKind> writeKinds, std::string instanceId);
    Op<DocumentEnvelope> load(DocumentKind kind, std::string id, Priority p) override;
    Op<DocumentEnvelope> create(DocumentKind kind, Bytes input) override;
    Op<SaveResult> save(SaveRequest request) override;
    Op<void> remove(DocumentKind kind, std::string id) override;
    Subscription watch(DocumentKind, std::string, std::shared_ptr<Receiver>, std::function<void(const Change&)>) override {
        return {};
    }

protected:
    std::shared_ptr<Lane> codecLane() const override { return m_work; }
    std::function<Op<SaveResult>(SaveRequest)> saver() const override;

private:
    struct Shared;
    // Shared with saver(), whose saves can outlive this facade.
    std::shared_ptr<const Shared> m_shared;
    // Shared with codec jobs, which can outlive this facade.
    std::shared_ptr<Lane> m_work = std::make_shared<Lane>(1);
};

} // namespace nodetool::host::local
