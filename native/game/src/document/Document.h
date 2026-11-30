#pragma once
#include "NativeGameComponents.h"
#include "Schema.h"
#include "core/RuntimeTypes.h"
#include <cstddef>
#include <cstdint>
#include <deque>
#include <span>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

namespace nodetool::game {

using TypedTransaction =
    std::variant<schema::NativeGameTransaction, schema::NativeGame2dTransaction>;
using TypedOperations =
    std::variant<std::vector<schema::NativeGameOperation>,
                 std::vector<schema::NativeGame2dOperation>>;

struct DocumentTransactionResult {
    schema::NativeGameDocument document;
    std::uint64_t revision = 0;
    TypedOperations operations;
    TypedOperations inverseOperations;
    bool operator==(const DocumentTransactionResult&) const = default;
};

struct ComponentAttachResult {
    bool allowed = false;
    std::string reason;
    bool operator==(const ComponentAttachResult&) const = default;
};

Json validateDocument(Json document);
schema::NativeGameDocument validateDocumentTyped(const Json& rawDocument);

ComponentAttachResult canAttachComponent(
    const schema::NativeGameDocument& document,
    std::string_view sceneId,
    std::string_view entityId,
    schema::components::AuthoredComponentId componentId);

Json resolvePrefabs(const Json& document, const std::string& sceneId);
std::vector<RuntimeEntity> resolvePrefabsTyped(
    const schema::NativeGameDocument& document,
    const std::string& sceneId);

Json validateAndExpandSpawnEntity(const Json& document, const Json& liveEntities, Json entity);
std::vector<RuntimeEntity> validateAndExpandSpawnEntityTyped(
    const schema::NativeGameDocument& document,
    std::span<const RuntimeEntity> liveEntities,
    const schema::NativeGameEntity& entity);
std::vector<RuntimeEntity> validateAndExpandSpawnEntityTyped(
    const schema::NativeGameDocument& document,
    std::span<const RuntimeEntity> liveEntities,
    const schema::NativeGame2dEntity& entity);

// Thread affinity: single authoring/session thread only (not thread-safe).
class Document {
public:
    explicit Document(Json document);
    explicit Document(schema::NativeGameDocument document);

    const Json& inspect() const;
    const schema::NativeGameDocument& typed() const noexcept { return typed_; }

    Json transact(const Json& transaction);
    Json undo(std::uint64_t expectedRevision);
    Json redo(std::uint64_t expectedRevision);

    DocumentTransactionResult transactTyped(const TypedTransaction& transaction);
    DocumentTransactionResult undoTyped(std::uint64_t expectedRevision);
    DocumentTransactionResult redoTyped(std::uint64_t expectedRevision);

private:
    struct HistoryEntry {
        schema::NativeGameDocument typed;
        std::size_t approxBytes = 0;
    };

    schema::NativeGameDocument typed_;
    std::size_t typedApproxBytes_ = 0;
    mutable Json jsonCache_;
    mutable bool jsonCacheDirty_ = true;
    std::deque<HistoryEntry> past_;
    std::deque<HistoryEntry> future_;
    std::size_t historyBytes_ = 0;

    void pushPast(HistoryEntry entry);
    Json commit(Json candidate, const Json& operations, bool history);
    void checkRevision(std::uint64_t expected) const;
};

} // namespace nodetool::game
