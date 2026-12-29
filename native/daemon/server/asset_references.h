#pragma once

#include <map>
#include <set>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::daemon::server::assetmanage {

std::vector<std::string> documentAssetReferences(std::string_view payload, bool storyboard = false);

// Checks one complete deletion set. Only a source that will survive the delete
// can keep a candidate in use.
class AssetReferenceCheck {
public:
    using Ids = std::set<std::string, std::less<>>;

    explicit AssetReferenceCheck(Ids deleting) : m_deleting(std::move(deleting)) {}
    void addEntity(std::string id, std::string_view metadata);
    [[nodiscard]] bool documentReferences(std::string_view payload, bool storyboard = false) const;
    [[nodiscard]] std::vector<std::string> matchedAssets(std::string_view payload, bool storyboard = false) const;
    [[nodiscard]] bool entityReferences() const;

private:
    [[nodiscard]] bool targetsDeletion(const std::vector<std::string>& refs) const;
    void collectMatches(const std::vector<std::string>& refs, std::set<std::string>& out) const;

    const Ids m_deleting;
    std::map<std::string, std::vector<std::string>, std::less<>> m_entities;
};

} // namespace nodetool::daemon::server::assetmanage
