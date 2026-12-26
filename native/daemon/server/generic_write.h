#pragma once

#include "descriptor_registry.h"
#include "file_batch.h"
#include "generic_write_store.h"
#include "store_common.h"

#include "nodetool/core/folder_roots.h"

#include <cstdint>
#include <filesystem>
#include <memory>
#include <string>
#include <unordered_map>

// Generic write engine for `rows.write` (daemon-generic-store.md sections 3.3,
// 3.4, 3.5, and T2 + T3). Stateless free function running on the write worker
// thread that owns `db`.
namespace nodetool::daemon::server::assetmanage { class DraftAssetReferences; }

namespace nodetool::daemon::server::genericwrite {

// Per-user mutation write counter used to throttle document_mutations pruning.
// Thread affinity: GenericWriteStore's single worker thread only.
struct PruneState {
    std::unordered_map<std::string, std::uint64_t> writesByUser;
};

struct Request {
    std::string userId;
    std::string defaultWriterId;
    std::string input; // raw JSON object body
    std::uint64_t maxReplyBytes = wire::Limits{}.maxPayloadBytes;
    std::shared_ptr<const assetmanage::DraftAssetReferences> drafts;
};

RowWriteOutcome run(sqlite3* db, const std::filesystem::path& database, const DescriptorRegistry& registry,
                    const FolderRoots& roots, const Request& request,
                    filebatch::StagedRegistry stagedRegistry = {},
                    std::shared_ptr<filebatch::Hooks> hooks = nullptr,
                    PruneState* pruneState = nullptr);

} // namespace nodetool::daemon::server::genericwrite
