#pragma once

#include "asset_references.h"

#include <cstdint>
#include <filesystem>
#include <mutex>

struct sqlite3;

namespace nodetool::daemon::server::assetmanage {

// Thread-safe under m_mutex. Registration and deletion also share the daemon's write scheduler.
class DraftAssetReferences {
public:
    void replace(sqlite3* db, const std::filesystem::path& assetsDir, std::uint64_t connection,
                 const std::string& userId, const std::string& draftId, AssetReferenceCheck::Ids ids);
    void release(std::uint64_t connection, const std::string& draftId);
    void disconnect(std::uint64_t connection);
    [[nodiscard]] bool references(const std::string& userId, const AssetReferenceCheck::Ids& ids) const;

private:
    struct Draft {
        std::string userId;
        AssetReferenceCheck::Ids ids;
    };
    mutable std::mutex m_mutex;
    std::map<std::uint64_t, std::map<std::string, Draft>> m_connections;
};

// Throws InUse for a reference from an open draft or saved source outside the deletion set.
void requireAssetsUnreferenced(sqlite3* db, const std::string& userId, const AssetReferenceCheck::Ids& ids,
                               const DraftAssetReferences* drafts = nullptr);

} // namespace nodetool::daemon::server::assetmanage
