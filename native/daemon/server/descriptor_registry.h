#pragma once

#include "nodetool/core/result.h"

#include <cstdint>
#include <filesystem>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

// Runtime table descriptors and expected migration list loaded from
// modules/descriptors.json (daemon-generic-store.md sections 3.2 and 7.2).
namespace nodetool::daemon::server {

enum class RowOperation : std::uint8_t {
    Get,
    List,
    Put,
    Patch,
    Delete,
};

enum class DescriptorColumnType : std::uint8_t {
    Text,
    Integer,
    Real,
    Boolean,
    JsonText,
};

struct ColumnDescriptor {
    std::string name;
    DescriptorColumnType type = DescriptorColumnType::Text;
    bool notNull = false;
    std::optional<std::string> fallback;
    bool fixed = false;
    bool shortText = false;
};

struct LinkDescriptor {
    std::string column;
    std::string kind;
};

struct VersionPolicy {
    std::string table;
    std::string foreignKey;
    std::vector<std::string> copyColumns;
    std::uint64_t minIntervalMs = 300000;
    std::uint64_t maxKeep = 20;
};

struct ChildCascade {
    std::string table;
    std::string column;
    // Optional bound equality predicate (e.g., document_type = 'script') for shared child tables (W3-1).
    std::optional<std::string> filterColumn;
    std::optional<std::string> filterValue;
};

struct TableDescriptor {
    std::string kind;
    std::string table;
    std::vector<RowOperation> operations;
    bool legacyGeneric = false;
    bool child = false;
    std::optional<LinkDescriptor> link;
    std::vector<ColumnDescriptor> columns;
    std::optional<std::string> revision;
    std::optional<std::string> liveRevisionColumn;
    std::optional<std::string> schemaVersion;
    std::optional<std::string> writer;
    std::optional<VersionPolicy> versions;
    std::vector<ChildCascade> children;

    [[nodiscard]] bool allows(RowOperation op) const noexcept;
    [[nodiscard]] const ColumnDescriptor* findColumn(std::string_view name) const noexcept;
};

// Immutable after construction. Thread-safe for concurrent read-only access
// across the IO thread, ReadStore workers, and write workers.
class DescriptorRegistry {
public:
    static bool isReservedTable(std::string_view tableName) noexcept;

    // Parses and validates a descriptors.json document. Rejects malformed JSON,
    // unknown column types or operations, missing migrations, and any table,
    // version policy, or child cascade targeting a reserved table.
    static Result<DescriptorRegistry> parse(std::string_view jsonText);

    // Reads and parses `path`.
    static Result<DescriptorRegistry> loadFromFile(const std::filesystem::path& path);

    // Resolves the descriptors.json path: `overridePath` if non-empty, else
    // `<exeDir>/modules/descriptors.json`, `<exeDir>/../Resources/modules/descriptors.json`
    // (macOS bundle), or `<exeDir>/descriptors.json`. Empty if not found.
    static std::filesystem::path findDescriptorsFile(const std::filesystem::path& overridePath = {});

    [[nodiscard]] const std::vector<std::string>& migrations() const noexcept { return m_migrations; }
    [[nodiscard]] const std::vector<TableDescriptor>& tables() const noexcept { return m_tables; }
    [[nodiscard]] const TableDescriptor* findByKind(std::string_view kind) const noexcept;
    [[nodiscard]] const TableDescriptor* findByTable(std::string_view table) const noexcept;

private:
    std::vector<std::string> m_migrations;
    std::vector<TableDescriptor> m_tables;
};

} // namespace nodetool::daemon::server
