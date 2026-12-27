#include "asset_references.h"

#include <nodetool/protocol/refs.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <utility>

namespace nodetool::daemon::server::assetmanage {
namespace {

using Json = nlohmann::json;

std::string locationId(const Json& shot) {
    if (!shot.is_object()) return {};
    const auto value = shot.find("location_id");
    return value != shot.end() && value->is_string() ? value->get<std::string>() : std::string{};
}

void addStoryboardLocations(std::vector<std::string>& refs, const Json& board) {
    if (!board.is_object()) return;
    if (const auto presets = board.find("look_preset_ids"); presets != board.end() && presets->is_array()) {
        for (const auto& preset : *presets) {
            if (preset.is_string()) refs.push_back(preset.get<std::string>());
        }
    }
    if (const auto id = locationId(board); !id.empty()) {
        refs.push_back(id);
    }
    if (const auto shots = board.find("shots"); shots != board.end()) {
        if (shots->is_array()) {
            for (const auto& shot : *shots) {
                if (auto id = locationId(shot); !id.empty()) refs.push_back(std::move(id));
                if (shot.is_object()) {
                    if (const auto p = shot.find("look_preset_ids"); p != shot.end() && p->is_array()) {
                        for (const auto& preset : *p) {
                            if (preset.is_string()) refs.push_back(preset.get<std::string>());
                        }
                    }
                }
            }
        } else if (shots->is_object()) {
            // Storyboard forward/inverse delta shapes (CPP-67).
            if (const auto fields = shots->find("fields"); fields != shots->end() && fields->is_array()) {
                for (const auto& entry : *fields) {
                    if (!entry.is_object()) continue;
                    if (const auto setObj = entry.find("set"); setObj != entry.end() && setObj->is_object()) {
                        if (auto id = locationId(*setObj); !id.empty()) refs.push_back(std::move(id));
                        if (const auto p = setObj->find("look_preset_ids"); p != setObj->end() && p->is_array()) {
                            for (const auto& preset : *p) {
                                if (preset.is_string()) refs.push_back(preset.get<std::string>());
                            }
                        }
                    }
                }
            }
            if (const auto upserted = shots->find("upserted"); upserted != shots->end() && upserted->is_array()) {
                for (const auto& shot : *upserted) {
                    if (auto id = locationId(shot); !id.empty()) refs.push_back(std::move(id));
                }
            }
        }
    }
    // Storyboard delta screenplay/meta sections (CPP-67).
    if (const auto setObj = board.find("set"); setObj != board.end() && setObj->is_object()) {
        addStoryboardLocations(refs, *setObj);
    }
    if (const auto meta = board.find("meta"); meta != board.end() && meta->is_object()) {
        addStoryboardLocations(refs, *meta);
    }
}

} // namespace

void AssetReferenceCheck::addEntity(std::string id, std::string_view metadata) {
    const auto object = Json::parse(metadata, nullptr, false);
    if (!object.is_object()) return;
    const auto marker = object.find("nodetool_entity");
    if (marker == object.end() || !marker->is_object()) return;
    static constexpr std::array<std::string_view, 4> kinds{"character", "location", "style", "prop"};
    const auto kind = marker->find("kind");
    if (kind == marker->end() || !kind->is_string() ||
        std::find(kinds.begin(), kinds.end(), kind->get_ref<const std::string&>()) == kinds.end()) return;

    auto refs = protocol::refsOf(marker->dump());
    // The entity reader trims the selected reference image ID before using it.
    if (const auto reference = marker->find("reference_asset_id"); reference != marker->end() && reference->is_string()) {
        const auto& text = reference->get_ref<const std::string&>();
        const auto start = text.find_first_not_of(" \t\r\n\v\f");
        if (start != std::string::npos) {
            const auto end = text.find_last_not_of(" \t\r\n\v\f");
            refs.push_back(text.substr(start, end - start + 1));
        }
    }
    std::erase(refs, id);
    if (!refs.empty()) m_entities.emplace(std::move(id), std::move(refs));
}

bool AssetReferenceCheck::targetsDeletion(const std::vector<std::string>& refs) const {
    return std::any_of(refs.begin(), refs.end(), [this](const std::string& id) { return m_deleting.contains(id); });
}

void AssetReferenceCheck::collectMatches(const std::vector<std::string>& refs, std::set<std::string>& out) const {
    const auto isShortHex12 = [](std::string_view s) noexcept {
        return s.size() == 12 && std::all_of(s.begin(), s.end(), [](char c) {
            return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
        });
    };
    for (const std::string& candidate : refs) {
        if (m_deleting.contains(candidate)) {
            out.insert(candidate);
            continue;
        }
        if (isShortHex12(candidate)) {
            for (const std::string& id : m_deleting) {
                if (id.size() == 32 && std::string_view(id).starts_with(candidate)) {
                    out.insert(id);
                }
            }
        }
    }
}

std::vector<std::string> documentAssetReferences(std::string_view payload, bool storyboard) {
    auto refs = protocol::refsOf(payload);
    // Markdown and HTML can put an asset locator inside a larger text field.
    constexpr std::string_view prefix = "asset://";
    for (auto start = payload.find(prefix); start != std::string_view::npos; start = payload.find(prefix, start + prefix.size())) {
        if (start > 0 && std::string_view(" \t\r\n\"'(<[=").find(payload[start - 1]) == std::string_view::npos) continue;
        const auto end = payload.find_first_of(" \t\r\n\"')>]", start + prefix.size());
        for (auto& reference : protocol::refsOf(payload.substr(start, end - start))) refs.push_back(std::move(reference));
    }
    if (storyboard) {
        const auto board = Json::parse(payload, nullptr, false);
        addStoryboardLocations(refs, board);
        if (board.is_object()) {
            if (const auto screenplay = board.find("screenplay"); screenplay != board.end()) addStoryboardLocations(refs, *screenplay);
        }
    }
    return refs;
}

bool AssetReferenceCheck::documentReferences(std::string_view payload, bool storyboard) const {
    const auto refs = documentAssetReferences(payload, storyboard);
    if (targetsDeletion(refs)) return true;
    return std::any_of(refs.begin(), refs.end(), [this](const std::string& id) {
        const auto entity = m_entities.find(id);
        return entity != m_entities.end() && targetsDeletion(entity->second);
    });
}

std::vector<std::string> AssetReferenceCheck::matchedAssets(std::string_view payload, bool storyboard) const {
    const auto refs = documentAssetReferences(payload, storyboard);
    std::set<std::string> matched;
    collectMatches(refs, matched);
    for (const std::string& id : refs) {
        if (const auto entity = m_entities.find(id); entity != m_entities.end()) {
            collectMatches(entity->second, matched);
        }
    }
    return {matched.begin(), matched.end()};
}

bool AssetReferenceCheck::entityReferences() const {
    return std::any_of(m_entities.begin(), m_entities.end(), [this](const auto& entry) {
        return !m_deleting.contains(entry.first) && targetsDeletion(entry.second);
    });
}

} // namespace nodetool::daemon::server::assetmanage
