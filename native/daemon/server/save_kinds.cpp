#include "save_kinds.h"

#include "sketch_file.h"

#include <nodetool/protocol/generated/application_validators.h>
#include <nodetool/protocol/generated/jsscript_validators.h>
#include <nodetool/protocol/generated/scripts_validators.h>
#include <nodetool/protocol/generated/sketch_validators.h>
#include <nodetool/protocol/generated/storyboards_validators.h>
#include <nodetool/protocol/generated/timeline_validators.h>
#include <nodetool/protocol/generated/workflows_validators.h>
#include <nodetool/protocol/validation.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <span>

namespace nodetool::daemon::server::savekinds {
namespace {

using protocol::ValidationIssue;
using protocol::ValidationResult;
using wire::ErrorCode;

constexpr std::array<KindInfo, 7> kKinds{{
    {Kind::Workflow, "workflow", "workflow", "nodetool_workflows", "Workflow not found",
     "Workflow was modified since last read (optimistic concurrency conflict)", false, true, "Workflows", ".workflow.json",
     "nodetool.workflow", "Untitled workflow"},
    {Kind::Timeline, "timeline", "timeline", "timeline_sequences", "Timeline sequence not found",
     "Timeline has been modified since last load", true, true, "Timelines", ".timeline.json", "nodetool.timeline",
     "Untitled timeline"},
    // A sketch file is an OpenRaster zip, which sketch_file.h writes and reads.
    {Kind::Sketch, "sketch", "image_document", "image_documents", "Image document not found",
     "Document was modified since last read (optimistic concurrency conflict)", true, false, "Sketches", ".sketch.ora", "nodetool.sketch",
     "Untitled sketch"},
    {Kind::Storyboard, "storyboard", "storyboard", "storyboards", "Storyboard not found",
     "Storyboard was modified since last read (optimistic concurrency conflict)", true, false, "Storyboards", ".storyboard.json",
     "nodetool.storyboard", "Untitled storyboard"},
    {Kind::Script, "script", "script", "scripts", "Script not found",
     "Script was modified since last read (optimistic concurrency conflict)", false, false, "Scripts", ".script.json",
     "nodetool.script", "Untitled script"},
    {Kind::JsScript, "jsscript", "jsscript", "js_scripts", "JS script not found",
     "JS script was modified since last read (optimistic concurrency conflict)", false, false, "JsScripts", ".jsscript.json",
     "nodetool.jsscript", "Untitled script"},
    {Kind::Application, "application", "application", "applications", "Application not found",
     "Application was modified since last read (optimistic concurrency conflict)", false, false, "Apps", ".app.json",
     "nodetool.app", "Untitled app"},
}};

// The path of an issue as `a.0.b`, as `issue.path.join(".")` of the server.
std::string dotted(const ValidationIssue& issue) {
    std::string out;
    for (const auto& segment : issue.path) {
        if (!out.empty()) out.push_back('.');
        if (const auto* key = std::get_if<std::string>(&segment)) out += *key;
        else out += std::to_string(std::get<std::int64_t>(segment));
    }
    return out;
}

// UNKNOWN_FIELDS when every issue is an unknown key, otherwise INVALID_INPUT.
Refusal invalidInput(const std::vector<ValidationIssue>& issues) {
    if (const auto unknown = protocol::unknownFieldPaths(issues)) {
        std::string message = "UNKNOWN_FIELDS:";
        for (const auto& path : *unknown) message += " " + path;
        return refuse(ErrorCode::Validation, std::move(message), {{"unknownFields", *unknown}});
    }
    Json list = Json::array();
    std::string message = "INVALID_INPUT:";
    for (const auto& issue : issues) {
        list.push_back(issue.toJson());
        const std::string path = protocol::formatIssuePath(issue.path);
        message += " " + (path.empty() ? std::string() : path + ": ") + issue.message + ";";
    }
    return refuse(ErrorCode::Validation, std::move(message), {{"issues", std::move(list)}});
}

Refusal invalid(std::string message) { return refuse(ErrorCode::Validation, "INVALID_INPUT: " + std::move(message)); }

ValidationResult validateUpdate(Kind kind, const Json& input) {
    switch (kind) {
    case Kind::Timeline: return protocol::timeline::validate_timelineUpdateInput(input);
    case Kind::Sketch: return protocol::sketch::validate_imageDocumentUpdateInput(input);
    case Kind::Storyboard: return protocol::storyboards::validate_storyboardUpdateInput(input);
    case Kind::Script: return protocol::scripts::validate_scriptUpdateInput(input);
    case Kind::JsScript: return protocol::jsscript::validate_jsScriptUpdateInput(input);
    case Kind::Application: return protocol::application::validate_applicationUpdateInput(input);
    case Kind::Workflow: break;
    }
    return {};
}

const Ordered* memberOf(const Ordered& object, const std::string& key) {
    if (!object.is_object()) return nullptr;
    const auto it = object.find(key);
    return it == object.end() ? nullptr : &*it;
}

// A document as it is stored: the validated value in the order it was sent.
std::string storedText(const Json& value, const Ordered& sent, const std::string& key) {
    const Ordered* preferred = memberOf(sent, key);
    return savejson::stringify(preferred != nullptr ? savejson::inOrderOf(value, *preferred) : Ordered(value));
}

Cell numberCell(const Json& value) {
    if (value.is_number_integer() || value.is_number_unsigned()) return value.get<std::int64_t>();
    const double number = value.get<double>();
    if (std::nearbyint(number) == number && std::abs(number) < 9.0e15) return static_cast<std::int64_t>(number);
    return number;
}

// One column a save copies from the body. `nullable`: JSON null stores NULL.
enum class Shape : std::uint8_t { Text, Number, JsonValue, Boolean };
struct Field {
    std::string_view key;
    std::string_view column;
    Shape shape;
    bool nullable;
};

// Copies the fields the body has. A value of another shape refuses the save.
std::optional<Refusal> copyFields(std::span<const Field> fields, const Body& body, Plan& plan) {
    for (const Field& field : fields) {
        const auto it = body.data.find(std::string(field.key));
        if (it == body.data.end()) continue;
        const std::string column(field.column);
        if (it->is_null()) {
            if (!field.nullable) return invalid(std::string(field.key) + " must not be null");
            plan.set.emplace_back(column, nullptr);
            continue;
        }
        switch (field.shape) {
        case Shape::Text:
            if (!it->is_string()) return invalid(std::string(field.key) + " must be a string");
            plan.set.emplace_back(column, it->get<std::string>());
            break;
        case Shape::Number:
            if (!it->is_number()) return invalid(std::string(field.key) + " must be a number");
            plan.set.emplace_back(column, numberCell(*it));
            break;
        case Shape::Boolean:
            if (!it->is_boolean()) return invalid(std::string(field.key) + " must be a boolean");
            plan.set.emplace_back(column, static_cast<std::int64_t>(it->get<bool>() ? 1 : 0));
            break;
        case Shape::JsonValue:
            if (!it->is_structured()) return invalid(std::string(field.key) + " must be an object or a list");
            plan.set.emplace_back(column, storedText(*it, body.sent, std::string(field.key)));
            break;
        }
    }
    return std::nullopt;
}

constexpr std::array<Field, 5> kTimelineFields{{{"name", "name", Shape::Text, false},
                                                {"fps", "fps", Shape::Number, false},
                                                {"width", "width", Shape::Number, false},
                                                {"height", "height", Shape::Number, false},
                                                {"durationMs", "duration_ms", Shape::Number, false}}};
constexpr std::array<Field, 6> kSketchFields{{{"name", "name", Shape::Text, false},
                                              {"width", "width", Shape::Number, false},
                                              {"height", "height", Shape::Number, false},
                                              {"backgroundColor", "background_color", Shape::Text, false},
                                              {"thumbnailAssetId", "thumbnail_asset_id", Shape::Text, true},
                                              {"document", "document", Shape::JsonValue, false}}};
constexpr std::array<Field, 3> kStoryboardFields{{{"name", "name", Shape::Text, false},
                                                  {"document", "document", Shape::JsonValue, false},
                                                  {"timelineId", "timeline_id", Shape::Text, true}}};
constexpr std::array<Field, 4> kScriptFields{{{"name", "name", Shape::Text, false},
                                              {"document", "document", Shape::JsonValue, false},
                                              {"timelineId", "timeline_id", Shape::Text, true},
                                              {"storyboardId", "storyboard_id", Shape::Text, true}}};
constexpr std::array<Field, 2> kJsScriptFields{{{"name", "name", Shape::Text, false}, {"document", "document", Shape::JsonValue, false}}};
constexpr std::array<Field, 3> kApplicationFields{{{"name", "name", Shape::Text, false},
                                                   {"description", "description", Shape::Text, false},
                                                   {"document", "document", Shape::JsonValue, false}}};
// WorkflowUpdateFields of the models, without the fields the save sets itself.
constexpr std::array<Field, 15> kWorkflowFields{{{"name", "name", Shape::Text, false},
                                                 {"tool_name", "tool_name", Shape::Text, true},
                                                 {"description", "description", Shape::Text, false},
                                                 {"tags", "tags", Shape::JsonValue, false},
                                                 {"thumbnail", "thumbnail", Shape::Text, true},
                                                 {"thumbnail_url", "thumbnail_url", Shape::Text, true},
                                                 {"graph", "graph", Shape::JsonValue, false},
                                                 {"settings", "settings", Shape::JsonValue, true},
                                                 {"package_name", "package_name", Shape::Text, true},
                                                 {"path", "path", Shape::Text, true},
                                                 {"run_mode", "run_mode", Shape::Text, true},
                                                 {"workspace_id", "workspace_id", Shape::Text, true},
                                                 {"html_app", "html_app", Shape::Text, true},
                                                 {"app_doc", "app_doc", Shape::JsonValue, true},
                                                 {"receive_clipboard", "receive_clipboard", Shape::Boolean, true}}};

// acceptedSchemaVersion of save-rules.ts. The daemon's clients send the protocol header.
std::variant<std::int64_t, Refusal> acceptedSchemaVersion(const KindInfo& kind, std::int64_t stored, std::optional<std::int64_t> requested) {
    const std::int64_t written = requested.value_or(kDocumentSchemaVersion);
    const std::string name(kind.name);
    if (written > kDocumentSchemaVersion) {
        return invalid("This server writes " + name + " schema version " + std::to_string(kDocumentSchemaVersion) + ", not " +
                       std::to_string(written));
    }
    if (written < stored) {
        return refuse(ErrorCode::SchemaDowngrade,
                      "This " + name + " was saved in schema version " + std::to_string(stored) + ", and the save is in version " +
                          std::to_string(written) + ". Update the app to save it.",
                      {{"stored", stored}, {"sent", written}});
    }
    return written;
}

// Steps 5 and 6 for the two kinds that record a writer: the schema version,
// the writer of the new revision, and the revision to keep (D3).
std::optional<Refusal> stampWriter(const KindInfo& kind, const Row& stored, std::optional<std::int64_t> requested,
                                   const std::string& writer, Plan& plan) {
    auto accepted = acceptedSchemaVersion(kind, savesql::integerOf(stored, "schema_version"), requested);
    if (auto* refusal = std::get_if<Refusal>(&accepted)) return std::move(*refusal);
    plan.set.emplace_back("schema_version", std::get<std::int64_t>(accepted));
    plan.set.emplace_back("last_writer_instance", writer);
    // revisionToKeep: a save that replaces its own writer's revision keeps none.
    plan.keepRevision = savesql::optionalText(stored, "last_writer_instance") != std::optional<std::string>(writer);
    return std::nullopt;
}

std::variant<Plan, Refusal> planTimeline(const KindInfo& kind, const Row& stored, const Body& body, const std::string& writer) {
    Plan plan;
    if (auto refused = copyFields(kTimelineFields, body, plan)) return std::move(*refused);
    const auto document = body.data.find("document");
    if (document == body.data.end() || !document->is_object()) return plan;
    const Ordered current = Ordered::parse(savesql::textOf(stored, "document"), nullptr, false);
    if (!current.is_object()) return refuse(ErrorCode::Corrupt, "the stored timeline document does not decode");
    const Ordered* sentOrder = memberOf(body.sent, "document");
    const Ordered merged = mergedTimelineDocument(current, *document, sentOrder != nullptr ? *sentOrder : Ordered());
    plan.set.emplace_back("document", savejson::stringify(merged));
    if (!body.data.contains("durationMs")) plan.set.emplace_back("duration_ms", numberCell(Json(timelineDurationMs(merged))));
    std::optional<std::int64_t> requested;
    if (const auto version = body.data.find("schemaVersion"); version != body.data.end() && version->is_number_integer()) {
        requested = version->get<std::int64_t>();
    }
    if (auto refused = stampWriter(kind, stored, requested, writer, plan)) return std::move(*refused);
    plan.content = true;
    return plan;
}

std::variant<Plan, Refusal> planWorkflow(const KindInfo& kind, const Row& stored, const Body& body, const std::string& writer) {
    Plan plan;
    if (auto refused = copyFields(kWorkflowFields, body, plan)) return std::move(*refused);
    if (const auto target = moveTarget(kind, body)) plan.set.emplace_back("project_id", *target);
    if (const auto access = body.data.find("access"); access != body.data.end() && !access->is_null()) {
        if (!access->is_string() || (*access != "public" && *access != "private")) return invalid("access must be public or private");
        plan.set.emplace_back("access", access->get<std::string>());
    }
    if (const auto version = body.data.find("version"); version != body.data.end() && version->is_object()) {
        VersionAsk ask;
        if (const auto type = version->find("saveType"); type != version->end() && type->is_string()) ask.saveType = type->get<std::string>();
        if (ask.saveType != "autosave" && ask.saveType != "checkpoint") return invalid("version.saveType must be autosave or checkpoint");
        if (const auto text = version->find("description"); text != version->end() && text->is_string()) ask.description = text->get<std::string>();
        const auto keep = version->find("maxAutosaves");
        if (keep == version->end() || !keep->is_number_integer()) return invalid("version.maxAutosaves must be an integer");
        ask.maxAutosaves = keep->get<std::int64_t>();
        plan.version = std::move(ask);
    }
    // The schema version a client sends beside the columns, as `schemaVersion` of the save input of the server.
    std::optional<std::int64_t> requested;
    if (const auto sent = body.data.find("schemaVersion"); sent != body.data.end() && sent->is_number_integer()) requested = sent->get<std::int64_t>();
    if (auto refused = stampWriter(kind, stored, requested, writer, plan)) return std::move(*refused);
    plan.content = true;
    return plan;
}

Ordered parsedOr(const Row& row, std::string_view column, Ordered fallback) {
    const auto text = savesql::optionalText(row, column);
    if (!text) return fallback;
    Ordered parsed = Ordered::parse(*text, nullptr, false);
    return parsed.is_discarded() || parsed.is_null() ? fallback : parsed;
}

Ordered numberOf(const Cell& cell) {
    if (const auto* integer = std::get_if<std::int64_t>(&cell)) return *integer;
    if (const auto* real = std::get_if<double>(&cell)) return *real;
    return nullptr;
}

// The JSON text of the ops an event carries at most. Larger ops travel as
// none, so the event stays far below the frame header limit, and an open
// editor then takes the change as a whole document.
constexpr std::size_t kMaxEventOpsBytes = std::size_t{256} * 1024U;

// The ops of a timeline save (G2): a list of {tool, input}, as
// DocumentChangeOp of runtime-core. Null or an empty list is none.
std::variant<std::optional<Json>, Refusal> opsOf(const Json& ops) {
    if (ops.is_null()) return std::optional<Json>();
    if (!ops.is_array()) return invalid("ops must be a list");
    for (const Json& op : ops) {
        const auto tool = op.is_object() ? op.find("tool") : op.end();
        const auto input = op.is_object() ? op.find("input") : op.end();
        if (!op.is_object() || tool == op.end() || !tool->is_string() || tool->get_ref<const std::string&>().empty() ||
            input == op.end() || !input->is_object()) {
            return invalid("each op must have a tool name and an input object");
        }
    }
    if (ops.empty() || ops.dump().size() > kMaxEventOpsBytes) return std::optional<Json>();
    return std::optional<Json>(ops);
}

} // namespace

const KindInfo* findKind(std::string_view name) noexcept {
    const auto it = std::find_if(kKinds.begin(), kKinds.end(), [name](const KindInfo& kind) { return kind.wireName == name || kind.name == name; });
    return it == kKinds.end() ? nullptr : &*it;
}

Refusal refuse(wire::ErrorCode code, std::string message, Json data) {
    return Refusal{wire::WireError::make(code, std::move(message), std::move(data))};
}

std::variant<Body, Refusal> checkBody(const KindInfo& kind, const SaveIds& ids, std::string_view payload) {
    Body body;
    body.sent = Ordered::parse(payload, nullptr, false);
    if (!body.sent.is_object()) return invalid("the save input is not a JSON object");
    Json input = Json(body.sent);
    if (kind.kind == Kind::Workflow) {
        // workflowSaveInput of module.ts: the body is the server's columns, and only the graph has a schema.
        const auto graph = input.find("graph");
        // A save with no graph, such as a rename, keeps the stored one.
        if (graph == input.end() || graph->is_null()) {
            input.erase("graph");
            body.data = std::move(input);
            return body;
        }
        if (!graph->is_object() || !graph->contains("nodes") || !(*graph)["nodes"].is_array() ||
            !graph->contains("edges") || !(*graph)["edges"].is_array()) {
            return invalid("graph must be an object with nodes and edges lists");
        }
        const ValidationResult checked =
            protocol::workflows::validate_updateInput(Json{{"id", ids.id}, {"name", ""}, {"access", "private"}, {"graph", *graph}});
        std::vector<ValidationIssue> atGraph;
        for (const auto& issue : checked.issues) {
            const auto* first = issue.path.empty() ? nullptr : std::get_if<std::string>(&issue.path.front());
            if (first != nullptr && *first == "graph") atGraph.push_back(issue);
        }
        if (!atGraph.empty()) return invalidInput(atGraph);
        body.data = std::move(input);
        return body;
    }
    // The ops of a timeline save go to its event, not to the row (G2).
    if (const auto ops = input.find("ops"); kind.kind == Kind::Timeline && ops != input.end()) {
        auto checkedOps = opsOf(*ops);
        if (auto* refusal = std::get_if<Refusal>(&checkedOps)) return std::move(*refusal);
        body.ops = std::move(std::get<std::optional<Json>>(checkedOps));
        input.erase(ops);
    }
    // The identity fields belong to the schema, so the caller cannot send others.
    input["id"] = ids.id;
    input["baseUpdatedAt"] = ids.baseUpdatedAt;
    if (!ids.mutationId.empty()) input["mutationId"] = ids.mutationId;
    if (!ids.editingInstance.empty()) input["editingInstance"] = ids.editingInstance;
    ValidationResult checked = validateUpdate(kind.kind, input);
    if (!checked.success || !checked.data || !checked.data->is_object()) return invalidInput(checked.issues);
    body.data = std::move(*checked.data);
    return body;
}

std::optional<std::string> moveTarget(const KindInfo& kind, const Body& body) {
    if (kind.kind != Kind::Workflow) return std::nullopt;
    const auto it = body.data.find("project_id");
    if (it == body.data.end() || !it->is_string()) return std::nullopt;
    return it->get<std::string>();
}

std::variant<Plan, Refusal> planSave(const KindInfo& kind, const Row& stored, const Body& body, const std::string& writer) {
    if (kind.kind == Kind::Timeline) return planTimeline(kind, stored, body, writer);
    if (kind.kind == Kind::Workflow) return planWorkflow(kind, stored, body, writer);
    Plan plan;
    std::optional<Refusal> refused;
    switch (kind.kind) {
    case Kind::Sketch: refused = copyFields(kSketchFields, body, plan); break;
    case Kind::Storyboard: refused = copyFields(kStoryboardFields, body, plan); break;
    case Kind::Script: refused = copyFields(kScriptFields, body, plan); break;
    case Kind::JsScript: refused = copyFields(kJsScriptFields, body, plan); break;
    default: refused = copyFields(kApplicationFields, body, plan); break;
    }
    if (refused) return std::move(*refused);
    plan.content = body.data.contains("document");
    if (kind.kind == Kind::Application && plan.content) {
        // Recipe metadata belongs to Recipe-compatible clients. Another client's save cannot drop it.
        const Ordered current = Ordered::parse(savesql::textOf(stored, "document"), nullptr, false);
        if (current.is_object() && current.contains("recipe") && !body.data["document"].contains("recipe")) {
            return refuse(ErrorCode::Validation,
                          "Recipe metadata cannot be removed by an ordinary Application document update. Use a Recipe-compatible client.");
        }
    }
    return plan;
}

Ordered mergedTimelineDocument(const Ordered& stored, const Json& sent, const Ordered& sentOrder) {
    // The key order of mergedTimelineDocument of document-kinds.ts.
    static constexpr std::array<std::string_view, 15> kKeys{
        "workingColorSpaceVersion", "dropFrame", "tracks", "trackFolders", "clips", "markers", "storyboardMaterializations",
        "transcript", "scriptEnabled", "tempo", "master", "music", "camera2d", "setup", "mediaTracks"};
    Ordered merged = Ordered::object();
    const auto keep = [&](const std::string& key) {
        if (const Ordered* current = memberOf(stored, key)) merged[key] = *current;
    };
    for (const std::string_view name : kKeys) {
        const std::string key(name);
        const auto it = sent.find(key);
        // `sent ?? stored`: a null field keeps the stored one. `camera2d: null` clears the camera.
        if (it != sent.end() && (!it->is_null() || key == "camera2d")) {
            const Ordered* preferred = memberOf(sentOrder, key);
            merged[key] = preferred != nullptr ? savejson::inOrderOf(*it, *preferred) : Ordered(*it);
        } else {
            keep(key);
        }
    }
    // The lineage and the authoring source belong to the server. A save keeps them.
    keep("templateId");
    keep("source");
    return merged;
}

double timelineDurationMs(const Ordered& document) {
    const Ordered* clips = memberOf(document, "clips");
    if (clips == nullptr || !clips->is_array()) return 0;
    double end = 0;
    for (const auto& clip : *clips) {
        const auto numberAt = [&](const char* key) {
            const Ordered* value = memberOf(clip, key);
            const double number = value != nullptr && value->is_number() ? value->get<double>() : 0;
            return std::isfinite(number) ? number : 0;
        };
        end = std::max(end, numberAt("startMs") + numberAt("durationMs"));
    }
    return end;
}

std::optional<Ordered> fileBody(const KindInfo& kind, const Row& row) {
    Ordered body = Ordered::object();
    const auto document = [&]() -> bool {
        Ordered parsed = Ordered::parse(savesql::textOf(row, "document"), nullptr, false);
        if (parsed.is_discarded()) return false;
        body["document"] = std::move(parsed);
        return true;
    };
    switch (kind.kind) {
    case Kind::Timeline:
        for (const char* column : {"fps", "width", "height", "duration_ms"}) body[column] = numberOf(savesql::cellOf(row, column));
        return document() ? std::optional<Ordered>(std::move(body)) : std::nullopt;
    case Kind::Workflow: {
        body["description"] = savesql::textOf(row, "description");
        body["tags"] = parsedOr(row, "tags", Ordered::array());
        const auto runMode = savesql::optionalText(row, "run_mode");
        body["run_mode"] = runMode ? Ordered(*runMode) : Ordered(nullptr);
        body["settings"] = parsedOr(row, "settings", Ordered::object());
        const auto graph = savesql::optionalText(row, "graph");
        if (graph) {
            Ordered parsed = Ordered::parse(*graph, nullptr, false);
            if (parsed.is_discarded()) return std::nullopt;
            body["graph"] = std::move(parsed);
        }
        return body;
    }
    case Kind::Application:
        body["description"] = savesql::textOf(row, "description");
        return document() ? std::optional<Ordered>(std::move(body)) : std::nullopt;
    case Kind::Sketch:
        body["width"] = numberOf(savesql::cellOf(row, "width"));
        body["height"] = numberOf(savesql::cellOf(row, "height"));
        body["background_color"] = savesql::textOf(row, "background_color");
        {
            const auto workflow = savesql::optionalText(row, "workflow_id");
            body["workflow_id"] = workflow ? Ordered(*workflow) : Ordered(nullptr);
        }
        return document() ? std::optional<Ordered>(std::move(body)) : std::nullopt;
    default: return document() ? std::optional<Ordered>(std::move(body)) : std::nullopt;
    }
}

std::optional<std::string> fileText(const KindInfo& kind, const Row& row) {
    const auto body = fileBody(kind, row);
    if (!body) return std::nullopt;
    Ordered file = Ordered::object();
    file["format"] = kind.format;
    file["version"] = 1;
    file["id"] = savesql::textOf(row, "id");
    for (const auto& [key, value] : body->items()) file[key] = value;
    return savejson::stringify(file, 2) + "\n";
}

std::variant<Row, std::string> rowOfFileEdit(const KindInfo& kind, const Row& row, const Ordered& body) {
    Row edited = row;
    const Ordered* document = memberOf(body, "document");
    const auto invalidDocument = [&](const ValidationResult& checked, const std::string& what) -> std::optional<std::string> {
        if (checked.success) return std::nullopt;
        std::string lines = "\"document\" is not a valid " + what + " document";
        for (const auto& issue : checked.issues) {
            const std::string path = dotted(issue);
            lines += "\n" + (path.empty() ? std::string("document") : path) + ": " + issue.message;
        }
        return lines;
    };
    const Json value = document != nullptr ? Json(*document) : Json(nullptr);
    const auto withDocument = [&](std::optional<std::string> refusal) -> std::variant<Row, std::string> {
        if (refusal) return std::move(*refusal);
        edited["document"] = savejson::stringify(*document);
        return std::move(edited);
    };
    if (kind.kind != Kind::Workflow && (document == nullptr || !document->is_object())) return std::string("\"document\" must be an object");
    switch (kind.kind) {
    case Kind::Sketch: return sketchfile::rowOfFileEdit(row, body);
    case Kind::Script: return withDocument(invalidDocument(protocol::scripts::validate_scriptDocument(value), "script"));
    case Kind::Storyboard: return withDocument(invalidDocument(protocol::storyboards::validate_storyboardDocument(value), "storyboard"));
    case Kind::JsScript: return withDocument(invalidDocument(protocol::jsscript::validate_jsScriptDocument(value), "JS script"));
    case Kind::Application: {
        const Ordered* description = memberOf(body, "description");
        if (description != nullptr && !description->is_null() && !description->is_string()) return std::string("\"description\" must be a string");
        if (!protocol::application::validate_applicationDocument(value).success) return std::string("\"document\" is not a valid application document");
        if (description != nullptr && description->is_string()) edited["description"] = description->get<std::string>();
        return withDocument(std::nullopt);
    }
    case Kind::Timeline: {
        for (const char* list : {"tracks", "clips", "markers"}) {
            const Ordered* member = memberOf(*document, list);
            if (member == nullptr || !member->is_array()) return std::string("\"document\" must contain \"tracks\", \"clips\" and \"markers\" lists");
        }
        if (auto refusal = invalidDocument(protocol::timeline::validate_timelineDocument(value), "timeline")) return std::move(*refusal);
        for (const char* setting : {"fps", "width", "height"}) {
            const Ordered* sent = memberOf(body, setting);
            if (sent == nullptr || sent->is_null()) continue;
            if (!sent->is_number() || sent->get<double>() <= 0) return "\"" + std::string(setting) + "\" must be a positive number";
            edited[setting] = numberCell(Json(*sent));
        }
        edited["duration_ms"] = numberCell(Json(timelineDurationMs(*document)));
        return withDocument(std::nullopt);
    }
    case Kind::Workflow: {
        const Ordered* description = memberOf(body, "description");
        const Ordered* tags = memberOf(body, "tags");
        const Ordered* runMode = memberOf(body, "run_mode");
        const Ordered* settings = memberOf(body, "settings");
        const Ordered* graph = memberOf(body, "graph");
        if (description != nullptr && !description->is_string()) return std::string("\"description\" must be a string");
        const bool strings = tags == nullptr || (tags->is_array() && std::all_of(tags->begin(), tags->end(), [](const Ordered& tag) { return tag.is_string(); }));
        if (!strings) return std::string("\"tags\" must be a list of strings");
        if (runMode != nullptr && !runMode->is_null() && !runMode->is_string()) return std::string("\"run_mode\" must be a string or null");
        if (settings != nullptr && !settings->is_null() && !settings->is_object()) return std::string("\"settings\" must be an object or null");
        const auto listOf = [&](const char* key) {
            const Ordered* member = graph != nullptr && graph->is_object() ? memberOf(*graph, key) : nullptr;
            return member != nullptr && member->is_array();
        };
        if (!listOf("nodes") || !listOf("edges")) return std::string("\"graph\" must be an object with \"nodes\" and \"edges\" lists");
        const ValidationResult checked =
            protocol::workflows::validate_updateInput(Json{{"id", savesql::textOf(row, "id")}, {"name", ""}, {"access", "private"}, {"graph", Json(*graph)}});
        const bool atGraph = std::any_of(checked.issues.begin(), checked.issues.end(), [](const ValidationIssue& issue) {
            const auto* first = issue.path.empty() ? nullptr : std::get_if<std::string>(&issue.path.front());
            return first != nullptr && *first == "graph";
        });
        if (atGraph) return std::string("\"graph\" is not a valid workflow graph");
        edited["description"] = description != nullptr ? description->get<std::string>() : std::string();
        edited["tags"] = savejson::stringify(tags != nullptr ? *tags : Ordered::array());
        edited["run_mode"] = runMode != nullptr && runMode->is_string() ? runMode->get<std::string>() : std::string("workflow");
        if (settings != nullptr && settings->is_object()) edited["settings"] = savejson::stringify(*settings);
        else edited["settings"] = nullptr;
        edited["graph"] = savejson::stringify(*graph);
        return std::move(edited);
    }
    default: break;
    }
    return std::string("the kind has no project file");
}

} // namespace nodetool::daemon::server::savekinds
