#pragma once
#include "core/Error.h"
#include <nlohmann/json.hpp>
#include <string>
namespace nodetool::game {
using Json = nlohmann::json;
Json normalizeSchema(const Json& schema, Json value);
const Json& documentSchema();
const Json& transactionSchema(const std::string& dimension = "3d");
}
