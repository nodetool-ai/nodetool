#include "row_write_internal.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <utility>

// The entity writes of rows.write.v1 (daemon.md 7.6): an entity is an image
// asset with a marker in its metadata. The rules are those of
// entityModelInterfaces of document-services and of readEntityMarker of the protocol.
namespace nodetool::daemon::server::rowwrites::detail {
namespace {

using store::Refusal;
using store::Statement;
using wire::ErrorCode;

constexpr const char* kMarkerKey = "nodetool_entity";
constexpr const char* kUpsert = "rowsWrite.entities.upsert";
constexpr const char* kUpdate = "rowsWrite.entities.update";
// How many of the caller's image assets a library scan reads.
constexpr int kAssetLimit = 1000;

std::string text(const Row& row, std::string_view column) { return savesql::textOf(row, column); }

bool isKind(const std::string& kind) { return kind == "character" || kind == "location" || kind == "style" || kind == "prop"; }

// One asset row with its metadata parsed. A value.
struct Asset {
    std::string id;
    std::string name;
    std::string contentType;
    std::string projectId;
    std::string createdAt;
    bool file = false;  // the bytes are a file in the project folder
    Ordered metadata;   // null, or the stored object in its key order
};

Asset assetOf(const Row& row) {
    Asset asset;
    asset.id = text(row, "id");
    asset.name = text(row, "name");
    asset.contentType = text(row, "content_type");
    asset.projectId = text(row, "project_id");
    asset.createdAt = text(row, "created_at");
    asset.file = !text(row, "workspace_path").empty();
    const auto stored = savesql::optionalText(row, "metadata");
    asset.metadata = stored ? Ordered::parse(*stored, nullptr, false) : Ordered(nullptr);
    if (asset.metadata.is_discarded()) asset.metadata = nullptr;
    return asset;
}

std::optional<Asset> findAsset(const Call& call, const std::string& id) {
    const auto row = owned(call.db, "nodetool_assets", call.userId, id);
    return row ? std::optional<Asset>(assetOf(*row)) : std::nullopt;
}

// entityAsset of the row write module: the caller's asset of an entity write, inside the scope.
Asset entityAsset(const Call& call, const std::string& id) {
    auto asset = findAsset(call, id);
    if (!asset) throw store::refuse(ErrorCode::NotFound, "Entity not found");
    requireScope(call, asset->projectId, "the entity");
    return std::move(*asset);
}

const Ordered* markerOf(const Ordered& metadata) {
    if (!metadata.is_object()) return nullptr;
    const auto it = metadata.find(kMarkerKey);
    return it == metadata.end() ? nullptr : &*it;
}

std::string trimmed(const std::string& value) {
    const auto space = [](unsigned char c) { return std::isspace(c) != 0; };
    const auto first = std::find_if_not(value.begin(), value.end(), space);
    const auto last = std::find_if_not(value.rbegin(), value.rend(), space).base();
    return first < last ? std::string(first, last) : std::string();
}

std::string normalized(const std::string& value) {
    std::string out = trimmed(value);
    std::transform(out.begin(), out.end(), out.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return out;
}

// An optional string member of a marker object. False: the member fails the schema.
bool optionalString(const Ordered& object, const char* key, bool nullable = false) { return isString(object, key, false, nullable); }

// The stored marker, parsed (readEntityMarker). Each field falls back alone. Only `kind` has no fallback.
struct Marker {
    Ordered fields;              // kind, name, descriptor, voice_id, lora, palette, then description, tags and source when present
    std::string referenceAsset;  // the swapped picture, trimmed. Empty: the asset's own bytes
    std::string thumbnail;       // the package picture of a shipped preset
    std::string sourceKey;       // source.key as stored
    bool hasSourceKey = false;
};

std::optional<Marker> readMarker(const Ordered& metadata) {
    const Ordered* raw = markerOf(metadata);
    if (raw == nullptr || !raw->is_object()) return std::nullopt;
    const auto kind = member(*raw, "kind");
    if (!kind || !isKind(*kind)) return std::nullopt;
    Marker marker;
    Ordered& out = marker.fields;
    out["kind"] = *kind;
    out["name"] = member(*raw, "name").value_or("");
    out["descriptor"] = member(*raw, "descriptor").value_or("");
    out["voice_id"] = nullptr;
    if (auto voice = member(*raw, "voice_id")) out["voice_id"] = std::move(*voice);
    out["lora"] = nullptr;
    if (const auto lora = raw->find("lora"); lora != raw->end() && lora->is_object()) {
        const auto scale = lora->find("scale");
        if (optionalString(*lora, "url") && optionalString(*lora, "asset_id", true) && (scale == lora->end() || scale->is_number())) {
            Ordered kept = Ordered::object();
            for (const char* key : {"url", "asset_id", "scale"}) {
                if (lora->contains(key)) kept[key] = (*lora)[key];
            }
            out["lora"] = std::move(kept);
        }
    }
    out["palette"] = nullptr;
    if (const auto palette = raw->find("palette"); palette != raw->end() && palette->is_array()) {
        Ordered kept = Ordered::array();
        bool valid = true;
        for (const Ordered& item : *palette) {
            valid = valid && item.is_object() && optionalString(item, "name") && isString(item, "hex", true);
            if (!valid) break;
            Ordered color = Ordered::object();
            if (item.contains("name")) color["name"] = item["name"];
            color["hex"] = item["hex"];
            kept.push_back(std::move(color));
        }
        if (valid) out["palette"] = std::move(kept);
    }
    if (const auto description = member(*raw, "description")) out["description"] = *description;
    if (const auto tags = raw->find("tags"); tags != raw->end() && tags->is_array()) {
        // A tag that is not a string loses itself, not the list.
        Ordered kept = Ordered::array();
        for (const Ordered& tag : *tags) {
            if (tag.is_string()) kept.push_back(tag);
        }
        out["tags"] = std::move(kept);
    }
    marker.referenceAsset = trimmed(member(*raw, "reference_asset_id").value_or(""));
    const auto system = raw->find("system");
    const std::string thumbnail = trimmed(member(*raw, "thumbnail").value_or(""));
    if (system != raw->end() && system->is_boolean() && system->get<bool>() && thumbnail.starts_with("package://")) marker.thumbnail = thumbnail;
    if (const auto source = raw->find("source");
        source != raw->end() && source->is_object() && optionalString(*source, "workflow_id") && optionalString(*source, "key")) {
        Ordered kept = Ordered::object();
        for (const char* key : {"workflow_id", "key"}) {
            if (source->contains(key)) kept[key] = (*source)[key];
        }
        if (const auto key = member(kept, "key")) {
            marker.sourceKey = *key;
            marker.hasSourceKey = true;
        }
        out["source"] = std::move(kept);
    }
    return marker;
}

// The file extension of the `asset://<id>.<ext>` picture of an entity (MIME_TO_EXT of the models).
std::string_view extensionOf(std::string_view contentType) {
    constexpr std::array<std::pair<std::string_view, std::string_view>, 15> table{{
        {"image/png", "png"}, {"image/jpeg", "jpg"}, {"image/jpg", "jpg"}, {"image/webp", "webp"}, {"image/gif", "gif"},
        {"image/bmp", "bmp"}, {"video/mp4", "mp4"}, {"video/webm", "webm"}, {"audio/mpeg", "mp3"}, {"audio/mp3", "mp3"},
        {"audio/wav", "wav"}, {"audio/x-wav", "wav"}, {"audio/flac", "flac"}, {"audio/ogg", "ogg"}, {"application/octet-stream", "bin"},
    }};
    for (const auto& [type, extension] : table) {
        if (type == contentType) return extension;
    }
    return "png";
}

// entityFromAsset of the models. Nullopt: the asset has no marker.
std::optional<Json> entityOf(const Asset& asset) {
    const auto marker = readMarker(asset.metadata);
    if (!marker) return std::nullopt;
    Json entity = Json::parse(marker->fields.dump());
    Json image = {{"type", "image"}};
    if (!marker->referenceAsset.empty() && marker->referenceAsset != asset.id) {
        image["asset_id"] = marker->referenceAsset;
        image["uri"] = "asset://" + marker->referenceAsset;
    } else if (!marker->thumbnail.empty()) {
        image["uri"] = marker->thumbnail;
    } else {
        image["asset_id"] = asset.id;
        image["uri"] = "asset://" + asset.id + "." + std::string(extensionOf(asset.contentType));
    }
    entity["type"] = "entity";
    entity["id"] = asset.id;
    entity["project_id"] = asset.projectId.empty() ? "default" : asset.projectId;
    entity["reference_images"] = Json::array({std::move(image)});
    if (!asset.createdAt.empty()) entity["created_at"] = asset.createdAt;
    return entity;
}

// Asset.systemEntityRefusal of the models: a shipped style preset is never changed.
void refuseSystem(const Asset& asset) {
    const Ordered* raw = markerOf(asset.metadata);
    if (raw == nullptr || !raw->is_object()) return;
    const auto system = raw->find("system");
    if (system == raw->end() || !system->is_boolean() || !system->get<bool>()) return;
    throw store::refuse(ErrorCode::Internal, "\"" + (asset.name.empty() ? asset.id : asset.name) +
                                                 "\" is a shipped style preset and cannot be changed. Use \"Add your own style\" to make an editable copy.");
}

void requireImage(const Asset& asset) {
    if (asset.contentType.starts_with("image/")) return;
    throw store::refuse(ErrorCode::Internal,
                        (asset.name.empty() ? asset.id : asset.name) + " is a " + asset.contentType + " asset; entities are image assets");
}

// Asset.save of the models: the save guard, then the metadata and the project of the row.
void saveAsset(const Call& call, const Asset& asset) {
    savesql::Transaction transaction(call.db);
    if (!transaction.open()) throw store::refuse(ErrorCode::Busy, "the database is busy");
    guardProject(call.db, call.userId, asset.projectId);
    Statement update(call.db, "UPDATE nodetool_assets SET metadata = ?, project_id = ?, updated_at = ? WHERE id = ? AND user_id = ?");
    update.cell(asset.metadata.is_null() ? Cell(nullptr) : Cell(savejson::stringify(asset.metadata)));
    if (!update.text(asset.projectId).text(store::nowIso()).text(asset.id).text(call.userId).done() || !transaction.commit()) {
        throw store::refuse(ErrorCode::Internal, "the asset row was not saved");
    }
}

// The fields of one marker write (EntityUpsertArgs of the runtime).
struct MarkerWrite {
    std::string projectId;  // empty: the asset stays in its project
    std::string kind;
    std::string name;
    std::string descriptor;
    std::string imageAssetId;
    const Ordered& input;   // description, tags, voiceId and source, when present
};

// writeEntityMarker of document-services: the marker fields onto the metadata
// of the asset. `answerOf` makes the answer from the entity. The answer is
// measured before the save, so one above the payload limit changes no row.
template<class AnswerOf> RowWriteOutcome writeMarker(const Call& call, Asset asset, const MarkerWrite& write, AnswerOf answerOf) {
    refuseSystem(asset);
    const Ordered* raw = markerOf(asset.metadata);
    // Unknown keys of a stored marker are kept.
    Ordered marker = raw != nullptr && raw->is_object() ? *raw : Ordered::object();
    marker["kind"] = write.kind;
    marker["name"] = write.name;
    marker["descriptor"] = write.descriptor;
    const Ordered& input = write.input;
    if (input.contains("description")) marker["description"] = input["description"];
    if (input.contains("tags")) marker["tags"] = input["tags"];
    if (const auto voice = input.find("voiceId"); voice != input.end()) {
        if (voice->is_null()) marker.erase("voice_id");
        else marker["voice_id"] = *voice;
    }
    if (const auto source = input.find("source"); source != input.end()) {
        Ordered kept = Ordered::object();
        for (const char* key : {"workflow_id", "key"}) {
            if (source->contains(key)) kept[key] = (*source)[key];
        }
        marker["source"] = std::move(kept);
    }
    // A swap points the picture of the entity at another asset. The marker stays on its asset.
    if (!write.imageAssetId.empty() && write.imageAssetId != asset.id) marker["reference_asset_id"] = write.imageAssetId;
    else marker.erase("reference_asset_id");
    if (!asset.metadata.is_object()) asset.metadata = Ordered::object();
    asset.metadata[kMarkerKey] = std::move(marker);
    if (!write.projectId.empty()) {
        // saveAssetInProject of the models. The move of a file between project folders is not in the daemon.
        if (asset.file && asset.projectId != write.projectId) {
            throw store::refuse(ErrorCode::Internal, "Asset " + asset.id + " is a file in its project folder and cannot change project on this host: "
                                                     "no asset file mover is installed");
        }
        asset.projectId = write.projectId;
    }
    // The entity of the asset as the save stores it.
    auto entity = entityOf(asset);
    if (!entity) throw store::refuse(ErrorCode::Internal, "Entity marker on asset " + asset.id + " was not readable");
    std::string reply = measured(call, answerOf(std::move(*entity)));
    saveAsset(call, asset);
    return answered(std::move(reply));
}

// The checks of entityUpsertInput. `partial`: entityUpdateInput, where only `id` is required.
bool validFields(const Ordered& input, bool partial) {
    const auto kind = member(input, "kind");
    const auto source = input.find("source");
    return isString(input, "projectId") && isString(input, "kind", !partial) && (!kind || isKind(*kind)) &&
           isString(input, "name", !partial, false, 1) && isString(input, "descriptor", !partial) &&
           isString(input, "imageAssetId", !partial, false, 1) && isString(input, "description") && isStringArray(input, "tags") &&
           isString(input, "voiceId", false, true) &&
           (source == input.end() || (source->is_object() && optionalString(*source, "workflow_id") && optionalString(*source, "key")));
}

// findUpsertTarget of document-services: the row of an earlier run with the same
// source key, else the row with the same kind and name. A caller with a key
// never lands on a row with another key.
std::optional<Asset> upsertTarget(const Call& call, const std::optional<std::string>& projectId, const std::string& kind,
                                  const std::string& name) {
    std::vector<std::string> values{call.userId};
    std::string where = "user_id = ? AND content_type LIKE 'image%'";
    if (projectId) where += " AND " + store::projectCondition("project_id", call.userId, *projectId, values);
    Statement query(call.db, "SELECT * FROM nodetool_assets WHERE " + where + " ORDER BY created_at DESC, id DESC LIMIT " + std::to_string(kAssetLimit));
    for (const auto& value : values) query.text(value);
    std::vector<std::pair<Asset, std::optional<Marker>>> assets;
    while (query.row()) {
        Asset asset = assetOf(query.all());
        auto marker = readMarker(asset.metadata);
        assets.emplace_back(std::move(asset), std::move(marker));
    }
    store::requireOk(call.db, query, "the read of the image assets");
    std::string key;
    if (const auto source = call.input.find("source"); source != call.input.end()) key = trimmed(member(*source, "key").value_or(""));
    if (!key.empty()) {
        for (const auto& [asset, marker] : assets) {
            if (marker && marker->hasSourceKey && marker->sourceKey == key) return asset;
        }
    }
    const std::string wanted = normalized(name);
    for (const auto& [asset, marker] : assets) {
        if (!marker || marker->fields["kind"] != Ordered(kind) || normalized(marker->fields["name"].get<std::string>()) != wanted) continue;
        if (key.empty() || trimmed(marker->sourceKey).empty()) return asset;
    }
    return std::nullopt;
}

} // namespace

RowWriteOutcome entityUpsert(const Call& call) {
    const Ordered& input = call.input;
    if (!validFields(input, false)) throw invalidInput(kUpsert);
    const Asset picture = entityAsset(call, detail::text(input, "imageAssetId", kUpsert));
    const auto projectId = member(input, "projectId");
    if (projectId) requireScope(call, *projectId, "the target project");
    // With no project the search for the row to overwrite reads every project of the caller.
    else if (!call.scope.all) throw store::refuse(ErrorCode::Validation, "projectId is required under a limited scope");
    requireImage(picture);
    const std::string kind = detail::text(input, "kind", kUpsert);
    const std::string name = detail::text(input, "name", kUpsert);
    auto existing = upsertTarget(call, projectId, kind, name);
    const bool created = !existing;
    const MarkerWrite write{projectId.value_or(""), kind, name, detail::text(input, "descriptor", kUpsert), picture.id, input};
    return writeMarker(call, existing ? std::move(*existing) : picture, write,
                       [created](Json entity) { return Json{{"entity", std::move(entity)}, {"created", created}}; });
}

RowWriteOutcome entityUpdate(const Call& call) {
    const Ordered& input = call.input;
    if (!validFields(input, true) || !isString(input, "id", true, false, 1)) throw invalidInput(kUpdate);
    Asset asset = entityAsset(call, detail::text(input, "id", kUpdate));
    const auto projectId = member(input, "projectId");
    if (projectId) requireScope(call, *projectId, "the target project");
    const auto imageAssetId = member(input, "imageAssetId");
    std::optional<Asset> picture;
    if (imageAssetId) {
        picture = findAsset(call, *imageAssetId);
        if (picture) requireScope(call, picture->projectId, "the entity picture");
    }
    const auto existing = readMarker(asset.metadata);
    if (!existing) throw store::refuse(ErrorCode::NotFound, "Entity not found");
    std::string image = existing->referenceAsset.empty() ? asset.id : existing->referenceAsset;
    if (imageAssetId) {
        if (!picture) throw store::refuse(ErrorCode::Internal, "Asset " + *imageAssetId + " was not found");
        requireImage(*picture);
        image = picture->id;
    }
    const std::string stored = asset.projectId.empty() ? "default" : asset.projectId;
    const MarkerWrite write{projectId.value_or(stored),
                            member(input, "kind").value_or(existing->fields["kind"].get<std::string>()),
                            member(input, "name").value_or(existing->fields["name"].get<std::string>()),
                            member(input, "descriptor").value_or(existing->fields["descriptor"].get<std::string>()),
                            image,
                            input};
    return writeMarker(call, std::move(asset), write, [](Json entity) { return entity; });
}

RowWriteOutcome entityRemove(const Call& call) {
    if (!isString(call.input, "id", true, false, 1)) throw invalidInput("rowsWrite.entities.delete");
    Asset asset = entityAsset(call, detail::text(call.input, "id", "rowsWrite.entities.delete"));
    if (!readMarker(asset.metadata)) throw store::refuse(ErrorCode::NotFound, "Entity not found");
    refuseSystem(asset);
    // The marker goes. The image asset stays.
    asset.metadata.erase(kMarkerKey);
    std::string reply = measured(call, {{"ok", true}, {"id", asset.id}, {"project_id", store::answeredProject(call.userId, asset.projectId)}});
    saveAsset(call, asset);
    return answered(std::move(reply));
}

} // namespace nodetool::daemon::server::rowwrites::detail
