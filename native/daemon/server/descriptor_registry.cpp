#include "descriptor_registry.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <cctype>
#include <fstream>
#include <set>
#include <sstream>
#include <utility>

namespace nodetool::daemon::server {
namespace {

namespace fs = std::filesystem;
using Json = nlohmann::json;

std::string lowerAscii(std::string_view text) {
    std::string out;
    out.reserve(text.size());
    for (const unsigned char c : text) out.push_back(static_cast<char>(std::tolower(c)));
    return out;
}

bool isIdentifier(std::string_view text) noexcept {
    if (text.empty()) return false;
    const unsigned char first = static_cast<unsigned char>(text.front());
    if (!((first >= 'a' && first <= 'z') || first == '_')) return false;
    return std::all_of(text.begin() + 1, text.end(), [](char ch) {
        const unsigned char c = static_cast<unsigned char>(ch);
        return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_';
    });
}

bool isMigrationId(std::string_view text) noexcept {
    if (text.empty()) return false;
    return std::all_of(text.begin(), text.end(), [](char ch) {
        const unsigned char c = static_cast<unsigned char>(ch);
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_';
    });
}

std::optional<RowOperation> parseOperation(std::string_view text) noexcept {
    if (text == "get") return RowOperation::Get;
    if (text == "list") return RowOperation::List;
    if (text == "put") return RowOperation::Put;
    if (text == "patch") return RowOperation::Patch;
    if (text == "delete") return RowOperation::Delete;
    return std::nullopt;
}

std::optional<DescriptorColumnType> parseColumnType(std::string_view text) noexcept {
    if (text == "Text") return DescriptorColumnType::Text;
    if (text == "Integer") return DescriptorColumnType::Integer;
    if (text == "Real") return DescriptorColumnType::Real;
    if (text == "Boolean") return DescriptorColumnType::Boolean;
    if (text == "JsonText") return DescriptorColumnType::JsonText;
    return std::nullopt;
}

Error invalid(std::string message) { return Error{Errc::Invalid, std::move(message), {}}; }

} // namespace

bool TableDescriptor::allows(RowOperation op) const noexcept {
    return std::find(operations.begin(), operations.end(), op) != operations.end();
}

const ColumnDescriptor* TableDescriptor::findColumn(std::string_view name) const noexcept {
    const auto it = std::find_if(columns.begin(), columns.end(), [name](const ColumnDescriptor& c) { return c.name == name; });
    return it == columns.end() ? nullptr : &*it;
}

bool DescriptorRegistry::isReservedTable(std::string_view tableName) noexcept {
    static constexpr std::array<std::string_view, 5> kReserved{{
        "nodetool_secrets",
        "_nodetool_migrations",
        "_nodetool_migration_lock",
        "document_mutations",
        "recovery_copies",
    }};
    const std::string lower = lowerAscii(tableName);
    if (lower.starts_with("sqlite_")) return true;
    return std::find(kReserved.begin(), kReserved.end(), lower) != kReserved.end();
}

Result<DescriptorRegistry> DescriptorRegistry::parse(std::string_view jsonText) {
    const Json root = Json::parse(jsonText, nullptr, false);
    if (!root.is_object()) return invalid("descriptors.json must be a JSON object");

    const auto versionIt = root.find("version");
    if (versionIt == root.end() || !versionIt->is_number_integer() || versionIt->get<std::int64_t>() != 1) {
        return invalid("descriptors.json must have integer version 1");
    }

    const auto migrationsIt = root.find("migrations");
    if (migrationsIt == root.end() || !migrationsIt->is_array() || migrationsIt->empty()) {
        return invalid("descriptors.json must have a non-empty migrations array");
    }
    DescriptorRegistry registry;
    std::set<std::string> seenMigrations;
    registry.m_migrations.reserve(migrationsIt->size());
    for (const Json& item : *migrationsIt) {
        if (!item.is_string()) return invalid("descriptors.json migrations entries must be strings");
        const std::string& ver = item.get_ref<const std::string&>();
        if (!isMigrationId(ver)) return invalid("invalid migration version in descriptors.json: " + ver);
        if (!seenMigrations.insert(ver).second) return invalid("duplicate migration version in descriptors.json: " + ver);
        registry.m_migrations.push_back(ver);
    }

    const auto tablesIt = root.find("tables");
    if (tablesIt == root.end() || !tablesIt->is_array()) {
        return invalid("descriptors.json must have a tables array");
    }
    std::set<std::string> seenKinds;
    registry.m_tables.reserve(tablesIt->size());
    for (std::size_t i = 0; i < tablesIt->size(); ++i) {
        const Json& entry = (*tablesIt)[i];
        const std::string where = "tables[" + std::to_string(i) + "]";
        if (!entry.is_object()) return invalid(where + " must be an object");

        const auto kindIt = entry.find("kind");
        const auto tableIt = entry.find("table");
        if (kindIt == entry.end() || !kindIt->is_string() || !isIdentifier(kindIt->get_ref<const std::string&>())) {
            return invalid(where + ".kind must be a plain identifier");
        }
        if (tableIt == entry.end() || !tableIt->is_string() || !isIdentifier(tableIt->get_ref<const std::string&>())) {
            return invalid(where + ".table must be a plain identifier");
        }
        TableDescriptor desc;
        desc.kind = kindIt->get<std::string>();
        desc.table = tableIt->get<std::string>();
        if (isReservedTable(desc.table) || isReservedTable(desc.kind)) {
            return invalid(where + ": reserved table cannot be exposed: " + desc.table);
        }
        if (!seenKinds.insert(desc.kind).second) {
            return invalid(where + ": duplicate descriptor kind " + desc.kind);
        }

        const auto opsIt = entry.find("operations");
        if (opsIt == entry.end() || !opsIt->is_array()) {
            return invalid(where + ".operations must be an array");
        }
        for (const Json& opJson : *opsIt) {
            if (!opJson.is_string()) return invalid(where + ".operations entries must be strings");
            const auto op = parseOperation(opJson.get_ref<const std::string&>());
            if (!op) return invalid(where + ".operations contains unknown operation: " + opJson.get<std::string>());
            if (!desc.allows(*op)) desc.operations.push_back(*op);
        }

        if (const auto it = entry.find("legacyGeneric"); it != entry.end() && !it->is_null()) {
            if (!it->is_boolean()) return invalid(where + ".legacyGeneric must be a boolean");
            desc.legacyGeneric = it->get<bool>();
        }
        if (const auto it = entry.find("child"); it != entry.end() && !it->is_null()) {
            if (!it->is_boolean()) return invalid(where + ".child must be a boolean");
            desc.child = it->get<bool>();
        }
        if (const auto it = entry.find("link"); it != entry.end() && !it->is_null()) {
            if (!it->is_object()) return invalid(where + ".link must be an object or null");
            const auto colIt = it->find("column");
            const auto lkIt = it->find("kind");
            if (colIt == it->end() || !colIt->is_string() || lkIt == it->end() || !lkIt->is_string()) {
                return invalid(where + ".link must have string column and kind");
            }
            desc.link = LinkDescriptor{colIt->get<std::string>(), lkIt->get<std::string>()};
        }

        const auto colsIt = entry.find("columns");
        if (colsIt == entry.end() || !colsIt->is_array() || colsIt->empty()) {
            return invalid(where + ".columns must be a non-empty array");
        }
        std::set<std::string> seenCols;
        desc.columns.reserve(colsIt->size());
        for (std::size_t c = 0; c < colsIt->size(); ++c) {
            const Json& colJson = (*colsIt)[c];
            const std::string cWhere = where + ".columns[" + std::to_string(c) + "]";
            if (!colJson.is_object()) return invalid(cWhere + " must be an object");
            const auto nameIt = colJson.find("name");
            const auto typeIt = colJson.find("type");
            if (nameIt == colJson.end() || !nameIt->is_string() || !isIdentifier(nameIt->get_ref<const std::string&>())) {
                return invalid(cWhere + ".name must be a plain identifier");
            }
            if (typeIt == colJson.end() || !typeIt->is_string()) {
                return invalid(cWhere + ".type must be a string");
            }
            const auto colType = parseColumnType(typeIt->get_ref<const std::string&>());
            if (!colType) return invalid(cWhere + ".type is unknown: " + typeIt->get<std::string>());
            ColumnDescriptor col;
            col.name = nameIt->get<std::string>();
            if (!seenCols.insert(col.name).second) return invalid(cWhere + ": duplicate column " + col.name);
            col.type = *colType;
            if (const auto it = colJson.find("notNull"); it != colJson.end() && !it->is_null()) {
                if (!it->is_boolean()) return invalid(cWhere + ".notNull must be a boolean");
                col.notNull = it->get<bool>();
            }
            if (const auto it = colJson.find("fallback"); it != colJson.end() && !it->is_null()) {
                if (!it->is_string()) return invalid(cWhere + ".fallback must be a string or null");
                col.fallback = it->get<std::string>();
            }
            if (const auto it = colJson.find("fixed"); it != colJson.end() && !it->is_null()) {
                if (!it->is_boolean()) return invalid(cWhere + ".fixed must be a boolean");
                col.fixed = it->get<bool>();
            }
            if (const auto it = colJson.find("shortText"); it != colJson.end() && !it->is_null()) {
                if (!it->is_boolean()) return invalid(cWhere + ".shortText must be a boolean");
                col.shortText = it->get<bool>();
                if (col.shortText && col.type != DescriptorColumnType::Text) {
                    return invalid(cWhere + ".shortText requires type Text");
                }
            }
            desc.columns.push_back(std::move(col));
        }

        const auto checkOptCol = [&](const char* field, std::optional<std::string>& out) -> Result<void> {
            const auto it = entry.find(field);
            if (it == entry.end() || it->is_null()) return {};
            if (!it->is_string()) return invalid(where + "." + field + " must be a string");
            const std::string& name = it->get_ref<const std::string&>();
            if (desc.findColumn(name) == nullptr) {
                return invalid(where + "." + field + " names undeclared column " + name);
            }
            out = name;
            return {};
        };
        if (auto ok = checkOptCol("revision", desc.revision); !ok) return ok.error();
        if (auto ok = checkOptCol("liveRevisionColumn", desc.liveRevisionColumn); !ok) return ok.error();
        if (auto ok = checkOptCol("schemaVersion", desc.schemaVersion); !ok) return ok.error();
        if (auto ok = checkOptCol("writer", desc.writer); !ok) return ok.error();
        if (desc.link && desc.findColumn(desc.link->column) == nullptr) {
            return invalid(where + ".link.column names undeclared column " + desc.link->column);
        }

        if (const auto it = entry.find("versions"); it != entry.end() && !it->is_null()) {
            if (!it->is_object()) return invalid(where + ".versions must be an object");
            const auto vtIt = it->find("table");
            const auto fkIt = it->find("foreignKey");
            const auto copyIt = it->find("copyColumns");
            if (vtIt == it->end() || !vtIt->is_string() || !isIdentifier(vtIt->get_ref<const std::string&>())) {
                return invalid(where + ".versions.table must be a plain identifier");
            }
            if (isReservedTable(vtIt->get_ref<const std::string&>())) {
                return invalid(where + ".versions.table targets reserved table " + vtIt->get<std::string>());
            }
            if (fkIt == it->end() || !fkIt->is_string() || !isIdentifier(fkIt->get_ref<const std::string&>())) {
                return invalid(where + ".versions.foreignKey must be a plain identifier");
            }
            if (copyIt == it->end() || !copyIt->is_array() || copyIt->empty()) {
                return invalid(where + ".versions.copyColumns must be a non-empty array");
            }
            VersionPolicy policy;
            policy.table = vtIt->get<std::string>();
            policy.foreignKey = fkIt->get<std::string>();
            for (const Json& col : *copyIt) {
                if (!col.is_string() || desc.findColumn(col.get_ref<const std::string&>()) == nullptr) {
                    return invalid(where + ".versions.copyColumns names an invalid or undeclared column");
                }
                policy.copyColumns.push_back(col.get<std::string>());
            }
            if (const auto mi = it->find("minIntervalMs"); mi != it->end() && !mi->is_null()) {
                if (!mi->is_number_unsigned() && !(mi->is_number_integer() && mi->get<std::int64_t>() >= 0)) {
                    return invalid(where + ".versions.minIntervalMs must be a non-negative integer");
                }
                policy.minIntervalMs = mi->get<std::uint64_t>();
            }
            if (const auto mk = it->find("maxKeep"); mk != it->end() && !mk->is_null()) {
                if (!mk->is_number_unsigned() && !(mk->is_number_integer() && mk->get<std::int64_t>() >= 0)) {
                    return invalid(where + ".versions.maxKeep must be a non-negative integer");
                }
                policy.maxKeep = mk->get<std::uint64_t>();
            }
            desc.versions = std::move(policy);
        }

        if (const auto it = entry.find("children"); it != entry.end() && !it->is_null()) {
            if (!it->is_array()) return invalid(where + ".children must be an array");
            for (std::size_t ch = 0; ch < it->size(); ++ch) {
                const Json& childJson = (*it)[ch];
                const std::string chWhere = where + ".children[" + std::to_string(ch) + "]";
                if (!childJson.is_object()) return invalid(chWhere + " must be an object");
                const auto ctIt = childJson.find("table");
                const auto ccIt = childJson.find("column");
                if (ctIt == childJson.end() || !ctIt->is_string() || !isIdentifier(ctIt->get_ref<const std::string&>())) {
                    return invalid(chWhere + ".table must be a plain identifier");
                }
                if (isReservedTable(ctIt->get_ref<const std::string&>())) {
                    return invalid(chWhere + ".table targets reserved table " + ctIt->get<std::string>());
                }
                if (ccIt == childJson.end() || !ccIt->is_string() || !isIdentifier(ccIt->get_ref<const std::string&>())) {
                    return invalid(chWhere + ".column must be a plain identifier");
                }
                ChildCascade cascade{ctIt->get<std::string>(), ccIt->get<std::string>(), std::nullopt, std::nullopt};
                const auto fcIt = childJson.find("filterColumn");
                const auto fvIt = childJson.find("filterValue");
                const bool hasFilterCol = (fcIt != childJson.end() && !fcIt->is_null());
                const bool hasFilterVal = (fvIt != childJson.end() && !fvIt->is_null());
                if (hasFilterCol != hasFilterVal) {
                    return invalid(chWhere + ": filterColumn and filterValue must both be set or both omitted");
                }
                if (hasFilterCol) {
                    if (!fcIt->is_string() || !isIdentifier(fcIt->get_ref<const std::string&>())) {
                        return invalid(chWhere + ".filterColumn must be a plain identifier");
                    }
                    if (!fvIt->is_string() || fvIt->get_ref<const std::string&>().empty()) {
                        return invalid(chWhere + ".filterValue must be a non-empty string");
                    }
                    cascade.filterColumn = fcIt->get<std::string>();
                    cascade.filterValue = fvIt->get<std::string>();
                }
                desc.children.push_back(std::move(cascade));
            }
        }

        registry.m_tables.push_back(std::move(desc));
    }

    // Second pass: verify every link.kind names a declared descriptor kind.
    for (const TableDescriptor& desc : registry.m_tables) {
        if (desc.link && registry.findByKind(desc.link->kind) == nullptr) {
            return invalid(desc.kind + ".link.kind names unknown descriptor kind " + desc.link->kind);
        }
    }

    return registry;
}

Result<DescriptorRegistry> DescriptorRegistry::loadFromFile(const fs::path& path) {
    if (path.empty()) return Error{Errc::NotFound, "descriptors.json path is empty", {}};
    std::ifstream in(path, std::ios::binary);
    if (!in) return Error{Errc::NotFound, "cannot open descriptors file " + wire::pathUtf8(path), {}};
    std::stringstream buffer;
    buffer << in.rdbuf();
    return parse(buffer.str());
}

fs::path DescriptorRegistry::findDescriptorsFile(const fs::path& overridePath) {
    if (!overridePath.empty()) return overridePath;
    const fs::path self = transport::selfExecutable();
    if (self.empty()) return {};
    const fs::path exeDir = self.parent_path();
    std::error_code ec;
    const std::array<fs::path, 3> candidates{{
        exeDir / "modules" / "descriptors.json",
        exeDir.parent_path() / "Resources" / "modules" / "descriptors.json",
        exeDir / "descriptors.json",
    }};
    for (const fs::path& candidate : candidates) {
        if (fs::is_regular_file(candidate, ec)) return candidate;
    }
    return {};
}

const TableDescriptor* DescriptorRegistry::findByKind(std::string_view kind) const noexcept {
    const auto it = std::find_if(m_tables.begin(), m_tables.end(), [kind](const TableDescriptor& d) { return d.kind == kind; });
    return it == m_tables.end() ? nullptr : &*it;
}

const TableDescriptor* DescriptorRegistry::findByTable(std::string_view table) const noexcept {
    const std::string lower = lowerAscii(table);
    const auto it = std::find_if(m_tables.begin(), m_tables.end(), [&lower](const TableDescriptor& d) { return lowerAscii(d.table) == lower; });
    return it == m_tables.end() ? nullptr : &*it;
}

} // namespace nodetool::daemon::server
