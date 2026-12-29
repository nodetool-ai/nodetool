#pragma once

#include "common/save_json.h"
#include "storyboard/generated_fields.h"

#include <algorithm>
#include <span>
#include <string>

namespace nodetool::document_cores::storyboard::schema {

inline const Field* findField(std::span<const Field> fields, std::string_view name) {
    for (const auto& field : fields) {
        if (field.name == name) { return &field; }
    }
    return nullptr;
}

inline bool allowed(const Field& field, std::string_view value) {
    return field.choices.size() == 0 ||
           std::find(field.choices.begin(), field.choices.end(), value) != field.choices.end();
}

// Legacy snapshots can omit fields. Validate what is present without changing
// key order, adding defaults or dropping unknown extensions.
inline bool validateFields(const savejson::Ordered& object, std::span<const Field> fields,
                           std::string& path, std::string& requirement) {
    for (const auto& field : fields) {
        const auto it = object.find(field.name);
        if (it == object.end() || (field.nullable && it->is_null())) { continue; }
        switch (field.kind) {
        case Kind::String:
            if (it->is_string() && allowed(field, it->get_ref<const std::string&>())) { continue; }
            requirement = field.choices.size() ? "has an invalid value" : "must be a string";
            break;
        case Kind::Number:
            if (it->is_number()) { continue; }
            requirement = "must be a number";
            break;
        case Kind::Boolean:
            if (it->is_boolean()) { continue; }
            requirement = "must be a boolean";
            break;
        case Kind::Object:
            if (it->is_object()) {
                if (!field.members.empty() && !validateFields(*it, field.members, path, requirement)) {
                    path = std::string(field.name) + "." + path;
                    return false;
                }
                continue;
            }
            requirement = "must be an object";
            break;
        case Kind::Strings:
        case Kind::Objects:
            if (!it->is_array()) {
                requirement = "must be an array";
                break;
            }
            if (field.maxLength >= 0 && it->size() > static_cast<std::size_t>(field.maxLength)) {
                requirement = "must contain at most " + std::to_string(field.maxLength) + " entries";
                break;
            }
            for (std::size_t i = 0; i < it->size(); ++i) {
                if (field.kind == Kind::Strings ? (*it)[i].is_string() : (*it)[i].is_object()) { continue; }
                path = std::string(field.name) + "[" + std::to_string(i) + "]";
                requirement = field.kind == Kind::Strings ? "must be a string" : "must be an object";
                return false;
            }
            continue;
        }
        path = field.name;
        return false;
    }
    return true;
}

} // namespace nodetool::document_cores::storyboard::schema
