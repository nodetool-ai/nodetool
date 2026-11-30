#pragma once
#include "Schema.h"
#include "core/RuntimeTypes.h"
#include <cstdint>
#include <deque>
#include <span>
#include <string>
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

Json validateDocument(Json document);
schema::NativeGameDocument validateDocumentTyped(const Json& rawDocument);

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

    const Json& inspect() const noexcept { return document_; }
    const schema::NativeGameDocument& typed() const noexcept { return typed_; }

    Json transact(const Json& transaction);
    Json undo(std::uint64_t expectedRevision);
    Json redo(std::uint64_t expectedRevision);

    DocumentTransactionResult transactTyped(const TypedTransaction& transaction);
    DocumentTransactionResult undoTyped(std::uint64_t expectedRevision);
    DocumentTransactionResult redoTyped(std::uint64_t expectedRevision);

private:
    Json document_;
    schema::NativeGameDocument typed_;
    std::deque<Json> past_;
    std::deque<Json> future_;
    Json commit(Json candidate, const Json& operations, bool history);
    void checkRevision(std::uint64_t expected) const;
};

} // namespace nodetool::game
