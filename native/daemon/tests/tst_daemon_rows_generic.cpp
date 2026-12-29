// tst_daemon_rows_generic (sidecar.md 4.2, gap C14): rows.put, rows.patch,
// rows.batch and the `where` and `order` of rows.list over the four
// generation kinds, against the real nodetool-daemon. The scope case runs the
// store on a connection of its own with a limited scope, which a trusted
// session never has. Run under ASan+UBSan and TSan.
#include "daemon_test.h"

#include "row_generic.h"
#include "store_common.h"

#include <algorithm>
#include <array>
#include <iterator>
#include <set>
#include <string>
#include <utility>
#include <vector>

using namespace dt;

namespace {

namespace server = nodetool::daemon::server;

constexpr const char* kCreated = "2026-12-06T10:00:00.000Z";

Result<Reply> ask(Client& client, const std::string& method, const Json& params) { return client.call(method, params).wait(); }
Result<Reply> put(Client& client, const std::string& kind, const Json& row) { return ask(client, "rows.put", {{"kind", kind}, {"row", row}}); }
Result<Reply> patch(Client& client, const std::string& kind, const std::string& id, const Json& expect, const Json& set) {
    Json params = {{"kind", kind}, {"id", id}, {"set", set}};
    if (!expect.is_null()) params["expect"] = expect;
    return ask(client, "rows.patch", params);
}
Result<Reply> list(Client& client, const Json& params) { return ask(client, "rows.list", params); }

Json rowOf(const Reply& reply) { return Json::parse(text(reply.payload)); }
Json okRow(Result<Reply> reply, const std::string& what) { return rowOf(okValue(std::move(reply), what)); }
bool refused(const Result<Reply>& reply, Errc code) { return !reply && reply.error().code == code; }
std::string describeReply(const Result<Reply>& reply) { return reply ? text(reply.value().payload) : describe(reply.error()); }

Json predictionRow(const std::string& projectId = {}) {
    Json row = {{"id", hex32()},          {"provider", "fal_ai"}, {"model", "fal-ai/video-edit"}, {"lifecycle_owner", "durable"},
                {"status", "running"},    {"created_at", kCreated}, {"parameters", {{"prompt", "a clip"}}}};
    if (!projectId.empty()) row["project_id"] = projectId;
    return row;
}
Json attemptRow(const std::string& generation, int number = 1) {
    return {{"id", hex32()},         {"generation_id", generation}, {"attempt_number", number}, {"provider", "fal_ai"},
            {"created_at", kCreated}, {"updated_at", kCreated},     {"request_payload", {{"video_url", "https://example.com/a.mp4"}}}};
}
Json outputRow(const std::string& generation, const std::string& attempt, int index = 0) {
    return {{"id", hex32()},        {"generation_id", generation}, {"attempt_id", attempt}, {"output_key", "video"},
            {"output_index", index}, {"created_at", kCreated},      {"updated_at", kCreated}};
}
Json attachmentRow(const std::string& generation, const std::string& output) {
    return {{"id", hex32()},           {"generation_id", generation}, {"output_id", output}, {"target_type", "timeline_clip"},
            {"target_id", "clip-1"},   {"selected", true},            {"created_at", kCreated}, {"updated_at", kCreated}};
}

// One generation with one attempt and one output.
struct Generation {
    std::string id;
    std::string attempt;
    std::string output;
};
Generation makeGeneration(Client& client, const std::string& projectId = {}) {
    Generation g;
    g.id = okRow(put(client, "prediction", predictionRow(projectId)), "put prediction").at("id").get<std::string>();
    g.attempt = okRow(put(client, "generation_attempt", attemptRow(g.id)), "put attempt").at("id").get<std::string>();
    g.output = okRow(put(client, "generation_output", outputRow(g.id, g.attempt)), "put output").at("id").get<std::string>();
    return g;
}

// The refusal of one request with its data, which the client library does not keep for a conflict.
wire::Response rawCall(Raw& raw, const std::string& method, const Json& params) { return raw.response(raw.request(method, params)); }
// The data of a `conflict` refusal. Null for any other answer.
Json conflictData(const wire::Response& reply) {
    return reply.error && reply.error->code == wire::ErrorCode::Conflict ? reply.error->data : Json();
}

std::string count(const fs::path& database, const std::string& table, const std::string& id) {
    return sqlText(database, "SELECT COUNT(*) FROM " + table + " WHERE id = '" + id + "'");
}

// ---- cases -----------------------------------------------------------------

void capability() {
    const Fixture f = makeFixture("rows-generic-cap", 1);
    auto o = options(f.database);
    o.want = {std::string(wire::capability::kRowsGeneric)};
    auto client = okValue(Client::connect(o), "connect with want rows.generic.v1");
    require(client->supports(wire::capability::kRowsGeneric) && client->supports(wire::capability::kRowsRead),
            "the daemon advertises rows.generic.v1 beside rows.read.v1");
    {
        Raw raw = Raw::open(f.database);
        const auto& caps = raw.welcome.capabilities;
        require(std::find(caps.begin(), caps.end(), "rows.generic.v1") != caps.end(), "welcome lists rows.generic.v1");
    }
    close(client);
    finish(f);
}

void putRows() {
    const Fixture f = makeFixture("rows-generic-put", 1);
    const std::string project = f.users.at("1").at("projectId").get<std::string>();
    auto client = connect(f.database);

    const Json source = predictionRow(project);
    const Json prediction = okRow(put(*client, "prediction", source), "put prediction");
    const std::string generation = prediction.at("id").get<std::string>();
    require(prediction.at("user_id") == "1" && prediction.at("project_id") == project && prediction.at("node_id") == "" &&
                prediction.at("attachment_status") == "pending" && prediction.at("lease_version") == 0 && prediction.at("asset_ids").is_null() &&
                prediction.at("parameters") == Json{{"prompt", "a clip"}},
            "rows.put answers the stored row with the Drizzle defaults: " + prediction.dump());
    require(sqlText(f.database, "SELECT parameters FROM nodetool_predictions WHERE id = '" + generation + "'") == R"({"prompt":"a clip"})",
            "a JSON column stores its JSON text");
    require(sqlText(f.database, "SELECT node_id || '|' || status FROM nodetool_predictions WHERE id = '" + generation + "'") == "|running",
            "an absent column with a Drizzle default stores the default");

    // An existing id is a conflict that names the id.
    require(refused(put(*client, "prediction", source), Errc::Conflict), "a second put of one id is a conflict");
    {
        Raw raw = Raw::open(f.database);
        const Json existing = conflictData(rawCall(raw, "rows.put", {{"kind", "prediction"}, {"row", source}}));
        require(existing.is_object() && existing.value("id", Json()) == generation && existing.value("current", Json()) == Json{{"id", generation}},
                "the conflict of an existing id names it: " + existing.dump());
        // A unique index other than the id is a conflict that names its columns and the row that holds the values (accept once).
        Json keyed = predictionRow(project);
        keyed["idempotency_key"] = "edit-1";
        require(raw.response(raw.request("rows.put", {{"kind", "prediction"}, {"row", keyed}})).ok(), "a put with an idempotency key");
        const std::string first = keyed.at("id").get<std::string>();
        keyed["id"] = hex32();
        const Json twice = conflictData(rawCall(raw, "rows.put", {{"kind", "prediction"}, {"row", keyed}}));
        const Json unique = twice.is_object() ? twice.value("unique", Json()) : Json();
        require(unique == Json{"user_id", "idempotency_key"} && twice.value("current", Json()) == Json{{"id", first}},
                "a repeated idempotency key is a conflict that names the accepted prediction: " + twice.dump());
        require(count(f.database, "nodetool_predictions", keyed.at("id").get<std::string>()) == "0", "the refused prediction is not stored");
    }

    const Json attempt = okRow(put(*client, "generation_attempt", attemptRow(generation)), "put attempt");
    require(attempt.at("submission_status") == "accepted" && attempt.at("request_payload").at("video_url") == "https://example.com/a.mp4",
            "an attempt answers its defaults and its JSON column: " + attempt.dump());
    // The body may be the payload, whose key order a JSON column keeps.
    const std::string attemptId = attempt.at("id").get<std::string>();
    const std::string outputId = hex32();
    const std::string asset = hex32();
    const std::string body = R"({"kind":"generation_output","row":{"id":")" + outputId + R"(","generation_id":")" + generation +
                             R"(","attempt_id":")" + attemptId + R"(","output_key":"video","created_at":")" + kCreated + R"(","updated_at":")" +
                             kCreated + R"(","status":"saving","pending_import":{"handle":"h1","assetId":")" + asset + R"("}}})";
    const Json output = rowOf(okValue(client->call("rows.put", Json::object(), bytes(body)).wait(), "put output by payload"));
    require(output.at("pending_import") == Json{{"handle", "h1"}, {"assetId", asset}} && output.at("output_index") == 0 &&
                output.at("output_type") == "media",
            "an output answers pending_import as JSON: " + output.dump());
    require(sqlText(f.database, "SELECT pending_import FROM nodetool_generation_outputs WHERE id = '" + outputId + "'") ==
                R"({"handle":"h1","assetId":")" + asset + R"("})",
            "pending_import keeps the key order of the payload");
    const Json attachmentSource = attachmentRow(generation, outputId);
    const Json attachment = okRow(put(*client, "generation_attachment", attachmentSource), "put attachment");
    require(attachment.at("selected") == true && attachment.at("status") == "pending", "a Boolean column travels as true: " + attachment.dump());
    {
        // The identity index of an output (record once) and of an attachment (track once).
        Raw raw = Raw::open(f.database);
        Json again = outputRow(generation, attemptId, 0);
        const Json output = conflictData(rawCall(raw, "rows.put", {{"kind", "generation_output"}, {"row", again}}));
        require(output.is_object() && output.value("unique", Json()) == Json{"generation_id", "attempt_id", "output_key", "output_index"} &&
                    output.value("current", Json()) == Json{{"id", outputId}},
                "a second output of one identity is a conflict that names the recorded output: " + output.dump());
        Json tracked = attachmentSource;
        tracked["id"] = hex32();
        const Json attached = conflictData(rawCall(raw, "rows.put", {{"kind", "generation_attachment"}, {"row", tracked}}));
        require(attached.is_object() && attached.value("current", Json()) == Json{{"id", attachment.at("id")}},
                "a second attachment of one target is a conflict that names the tracked attachment: " + attached.dump());
        // In a batch the conflict also names its operation.
        again["id"] = hex32();
        const Json batched = conflictData(rawCall(raw, "rows.batch", {{"ops", {{{"op", "put"}, {"kind", "generation_output"}, {"row", again}}}}}));
        require(batched.is_object() && batched.value("index", Json()) == 0 && batched.value("current", Json()) == Json{{"id", outputId}},
                "a batch put of a taken identity names its index and the recorded output: " + batched.dump());
    }
    require(sqlText(f.database, "SELECT selected FROM nodetool_generation_attachments WHERE id = '" + attachment.at("id").get<std::string>() + "'") == "1",
            "a Boolean column stores 1");

    // The validator of each descriptor.
    Json unknown = attemptRow(generation);
    unknown["colour"] = "red";
    const auto unknownReply = put(*client, "generation_attempt", unknown);
    require(refused(unknownReply, Errc::Invalid) && unknownReply.error().unknownFields == std::vector<std::string>{"colour"},
            "an undeclared column is refused and named: " + describeReply(unknownReply));
    Json noProvider = attemptRow(generation, 2);
    noProvider.erase("provider");
    require(refused(put(*client, "generation_attempt", noProvider), Errc::Invalid), "a required column without a default is refused");
    Json badType = attemptRow(generation, 3);
    badType["lease_version"] = "one";
    require(refused(put(*client, "generation_attempt", badType), Errc::Invalid), "a value of the wrong type is refused");
    Json nullRequired = attemptRow(generation, 4);
    nullRequired["submission_status"] = nullptr;
    require(refused(put(*client, "generation_attempt", nullRequired), Errc::Invalid), "null in a NOT NULL column is refused");
    Json shortId = predictionRow();
    shortId["id"] = "abc";
    require(refused(put(*client, "prediction", shortId), Errc::Invalid), "an id that is not 32 hex characters is refused");
    require(refused(put(*client, "settings", predictionRow()), Errc::Invalid), "a kind with no descriptor is refused");
    require(refused(put(*client, "prediction", predictionRow(hex32())), Errc::NotFound), "a prediction in a missing project is refused");
    Json foreign = predictionRow();
    foreign["user_id"] = "2";
    require(refused(put(*client, "prediction", foreign), Errc::NotGranted), "a prediction of another user is refused");
    require(refused(ask(*client, "rows.put", {{"kind", "prediction"}, {"row", "x"}}), Errc::Invalid), "a row that is no object is refused");
    close(client);
    finish(f);
}

void patchRows() {
    const Fixture f = makeFixture("rows-generic-patch", 1);
    auto client = connect(f.database);
    const Generation g = makeGeneration(*client);

    const Json done = okRow(patch(*client, "prediction", g.id, {{"status", "running"}}, {{"status", "completed"}, {"cost", 0.25}}), "patch with expect");
    require(done.at("status") == "completed" && done.at("cost") == 0.25, "rows.patch answers the changed row: " + done.dump());
    require(refused(patch(*client, "prediction", g.id, {{"status", "running"}}, {{"status", "failed"}}), Errc::Conflict),
            "a patch whose expect fails is a conflict");
    {
        Raw raw = Raw::open(f.database);
        const Json data = conflictData(rawCall(
            raw, "rows.patch", {{"kind", "prediction"}, {"id", g.id}, {"expect", {{"status", "running"}, {"lease_version", 0}}}, {"set", {{"status", "failed"}}}}));
        require(data.is_object() && data.value("current", Json()) == Json{{"status", "completed"}, {"lease_version", 0}},
                "the conflict names the current value of every expect column: " + data.dump());

        // An expect of null means IS NULL: the bind of a provider request runs once.
        const Json bind = {{"kind", "generation_attempt"},
                           {"id", g.attempt},
                           {"expect", {{"provider_request_id", nullptr}}},
                           {"set", {{"provider_request_id", "req-1"}, {"submission_status", "submitted"}}}};
        require(raw.response(raw.request("rows.patch", bind)).ok(), "an expect of null matches a null column");
        const Json bound = conflictData(rawCall(raw, "rows.patch", bind));
        require(bound.is_object() && bound.value("current", Json()) == Json{{"provider_request_id", "req-1"}},
                "an expect of null does not match a set column: " + bound.dump());
        const Json checked = conflictData(rawCall(
            raw, "rows.batch", {{"ops", {{{"op", "check"}, {"kind", "generation_attempt"}, {"id", g.attempt}, {"expect", {{"provider_request_id", nullptr}}}}}}}));
        require(checked.is_object() && checked.value("index", Json()) == 0 && checked.value("current", Json()) == Json{{"provider_request_id", "req-1"}},
                "a check with an expect of null fails on a set column: " + checked.dump());
        require(raw.response(raw.request("rows.batch", {{"ops", {{{"op", "check"}, {"kind", "generation_attempt"}, {"id", g.attempt},
                                                                   {"expect", {{"lease_owner", nullptr}, {"provider_request_id", "req-1"}}}}}}}))
                    .ok(),
                "a check with an expect of null passes on a null column");
        require(conflictData(rawCall(raw, "rows.patch", {{"kind", "prediction"}, {"id", g.id}, {"expect", {{"status", nullptr}}}, {"set", {{"error", "x"}}}}))
                        .value("current", Json()) == Json{{"status", "completed"}},
                "an expect of null on a NOT NULL column is a conflict");

        // A patch that a unique index refuses names the row that holds the values, as a put does.
        Json keyed = predictionRow();
        keyed["idempotency_key"] = "patch-key";
        require(raw.response(raw.request("rows.put", {{"kind", "prediction"}, {"row", keyed}})).ok(), "a put with an idempotency key");
        const Json plain = predictionRow();
        require(raw.response(raw.request("rows.put", {{"kind", "prediction"}, {"row", plain}})).ok(), "a put without an idempotency key");
        const Json taken = {{"kind", "prediction"}, {"id", plain.at("id")}, {"set", {{"idempotency_key", "patch-key"}}}};
        const Json patched = conflictData(rawCall(raw, "rows.patch", taken));
        require(patched.is_object() && patched.value("unique", Json()) == Json{"user_id", "idempotency_key"} &&
                    patched.value("current", Json()) == Json{{"id", keyed.at("id")}},
                "a patch to a taken idempotency key names the prediction that holds it: " + patched.dump());
        Json op = taken;
        op["op"] = "patch";
        const Json batched = conflictData(rawCall(raw, "rows.batch", {{"ops", Json::array({op})}}));
        require(batched.is_object() && batched.value("index", Json()) == 0 && batched.value("current", Json()) == Json{{"id", keyed.at("id")}},
                "a batch patch to a taken idempotency key names its index and the holder: " + batched.dump());
    }
    require(sqlText(f.database, "SELECT status FROM nodetool_predictions WHERE id = '" + g.id + "'") == "completed", "a failed patch changes nothing");

    (void)okRow(patch(*client, "prediction", g.id, nullptr, {{"error", "late"}}), "a patch without expect");
    (void)okRow(patch(*client, "prediction", g.id, {{"error", "late"}}, {{"error", nullptr}}), "a nullable column takes null");
    require(okRow(patch(*client, "generation_output", g.output, {{"asset_id", nullptr}}, {{"raw_result", {{"url", "https://example.com/b.mp4"}}}}),
                  "patch a JSON column")
                    .at("raw_result")
                    .at("url") == "https://example.com/b.mp4",
            "a JSON column patches as a value");
    for (const auto& [kind, id, column] : {std::tuple{"prediction", g.id, "user_id"}, std::tuple{"prediction", g.id, "project_id"},
                                           std::tuple{"generation_output", g.output, "attempt_id"}, std::tuple{"generation_attempt", g.attempt, "id"}}) {
        require(refused(patch(*client, kind, id, nullptr, {{column, hex32()}}), Errc::Invalid), std::string("a patch cannot change ") + column);
    }
    require(refused(patch(*client, "prediction", g.id, nullptr, {{"status", nullptr}}), Errc::Invalid), "null in a NOT NULL column is refused");
    require(refused(patch(*client, "prediction", g.id, nullptr, Json::object()), Errc::Invalid), "an empty set is refused");
    require(refused(patch(*client, "prediction", g.id, {{"parameters", nullptr}}, {{"status", "x"}}), Errc::Invalid),
            "an expect on a JSON column is refused");
    require(refused(patch(*client, "prediction", hex32(), nullptr, {{"status", "x"}}), Errc::NotFound), "a patch of a missing row is not_found");
    const std::string attachment = okRow(put(*client, "generation_attachment", attachmentRow(g.id, g.output)), "put attachment").at("id");
    require(okRow(patch(*client, "generation_attachment", attachment, {{"selected", true}}, {{"selected", false}}), "patch a Boolean").at("selected") == false,
            "an expect and a set of a Boolean column");
    close(client);
    finish(f);
}

// row_version counts the daemon's writes of a row (contract B): a put stores 0
// and each patch adds 1, so an expect on it fences a read against any later
// write, also one that leaves every other expected column and updated_at as
// they were.
void rowVersion() {
    const Fixture f = makeFixture("rows-generic-row-version", 1);
    auto client = connect(f.database);
    const Generation g = makeGeneration(*client);
    const std::string table = "nodetool_generation_outputs";
    const auto stored = [&](const std::string& id) {
        return sqlText(f.database, "SELECT row_version FROM " + table + " WHERE id = '" + id + "'");
    };
    require(okRow(ask(*client, "rows.list", {{"kind", "generation_output"}, {"where", {{{"column", "id"}, {"op", "="}, {"value", g.output}}}}}),
                  "list the output")
                    .at("rows")
                    .at(0)
                    .at("row_version") == 0,
            "a put stores row_version 0");

    // Two writes in one millisecond: the same updated_at and status, another pending import.
    const Json staged = {{"status", "saving"}, {"pending_import", {{"handle", "h1"}, {"assetId", hex32()}}}, {"updated_at", kCreated}};
    const Json first = okRow(patch(*client, "generation_output", g.output, {{"row_version", 0}}, staged), "the first write");
    require(first.at("row_version") == 1 && stored(g.output) == "1", "a patch adds 1: " + first.dump());
    Json restaged = staged;
    restaged["pending_import"] = {{"handle", "h2"}, {"assetId", hex32()}};
    require(okRow(patch(*client, "generation_output", g.output, {{"status", "saving"}, {"updated_at", kCreated}}, restaged), "the second write")
                    .at("row_version") == 2,
            "a second patch in the same millisecond adds 1 again");
    {
        Raw raw = Raw::open(f.database);
        // The confirm of the first read: status and updated_at still match, row_version does not.
        const Json data = conflictData(rawCall(raw, "rows.patch", {{"kind", "generation_output"},
                                                                    {"id", g.output},
                                                                    {"expect", {{"status", "saving"}, {"row_version", 1}}},
                                                                    {"set", {{"status", "ready"}, {"pending_import", nullptr}}}}));
        require(data.is_object() && data.value("current", Json()) == Json{{"status", "saving"}, {"row_version", 2}},
                "an expect on an old row_version is a conflict that names the current one: " + data.dump());
    }
    require(stored(g.output) == "2", "the refused write leaves row_version");

    // A batch adds 1 for each patch of the row. A check adds nothing.
    const Json batched = okRow(ask(*client, "rows.batch",
                                   {{"ops", {{{"op", "check"}, {"kind", "generation_output"}, {"id", g.output}, {"expect", {{"row_version", 2}}}},
                                             {{"op", "patch"}, {"kind", "generation_output"}, {"id", g.output}, {"set", {{"error", "a"}}}},
                                             {{"op", "patch"}, {"kind", "generation_output"}, {"id", g.output}, {"set", {{"error", nullptr}}}},
                                             {{"op", "check"}, {"kind", "generation_output"}, {"id", g.output}, {"expect", {{"row_version", 4}}}}}}}),
                               "a batch of two patches");
    require(batched.at("rows").at(0).at("row_version") == 2 && batched.at("rows").at(2).at("row_version") == 4 && stored(g.output) == "4",
            "each patch of a batch adds 1: " + batched.dump());

    // The daemon keeps the count: a put or a set that names it is refused.
    require(refused(patch(*client, "generation_output", g.output, nullptr, {{"row_version", 9}}), Errc::Invalid), "a set of row_version is refused");
    Json counted = predictionRow();
    counted["row_version"] = 5;
    require(refused(put(*client, "prediction", counted), Errc::Invalid), "a put of row_version is refused");
    require(stored(g.output) == "4", "a refused set leaves row_version");
    // Each kind counts: the prediction, the attempt and an attachment.
    for (const auto& [kind, id, rowTable] : {std::tuple{std::string("prediction"), g.id, std::string("nodetool_predictions")},
                                            std::tuple{std::string("generation_attempt"), g.attempt, std::string("nodetool_generation_attempts")}}) {
        require(okRow(patch(*client, kind, id, {{"row_version", 0}}, {{"next_check_at", kCreated}}), "patch " + kind).at("row_version") == 1,
                kind + " counts its writes");
        require(sqlText(f.database, "SELECT row_version FROM " + rowTable + " WHERE id = '" + id + "'") == "1", kind + " stores the count");
    }
    const std::string attachment = okRow(put(*client, "generation_attachment", attachmentRow(g.id, g.output)), "put attachment").at("id");
    require(okRow(patch(*client, "generation_attachment", attachment, {{"row_version", 0}}, {{"status", "ready"}}), "patch attachment")
                    .at("row_version") == 1,
            "an attachment counts its writes");
    close(client);
    finish(f);
}

// Two workers claim one lease with the same expect. One wins, one gets conflict.
void leaseRace() {
    const Fixture f = makeFixture("rows-generic-lease", 1);
    auto a = connect(f.database);
    auto b = connect(f.database);
    const Generation g = makeGeneration(*a);
    const auto claim = [](Client& client, const std::string& attempt, const std::string& worker) {
        return client.call("rows.patch", {{"kind", "generation_attempt"},
                                          {"id", attempt},
                                          {"expect", {{"lease_owner", nullptr}, {"lease_version", 0}}},
                                          {"set", {{"lease_owner", worker}, {"lease_version", 1}, {"lease_expires_at", "2026-12-06T10:05:00.000Z"}}}});
    };
    for (int round = 0; round < 8; ++round) {
        const std::string attempt = okRow(put(*a, "generation_attempt", attemptRow(g.id, round + 2)), "put attempt").at("id");
        auto first = claim(*a, attempt, "worker-a");
        auto second = claim(*b, attempt, "worker-b");
        const auto ra = std::move(first).wait();
        const auto rb = std::move(second).wait();
        require(ra.has_value() != rb.has_value(), "exactly one claim wins: " + describeReply(ra) + " / " + describeReply(rb));
        const auto& lost = ra ? rb : ra;
        require(lost.error().code == Errc::Conflict, "the other claim is a conflict: " + describe(lost.error()));
        const std::string winner = ra ? "worker-a" : "worker-b";
        require(rowOf(ra ? ra.value() : rb.value()).at("lease_owner") == winner, "the winner gets the claimed row");
        require(sqlText(f.database, "SELECT lease_owner || ':' || lease_version FROM nodetool_generation_attempts WHERE id = '" + attempt + "'") ==
                    winner + ":1",
                "the stored lease is the winner's");
    }
    close(b);
    close(a);
    finish(f);
}

void batchRows() {
    const Fixture f = makeFixture("rows-generic-batch", 1);
    auto client = connect(f.database);
    const Generation g = makeGeneration(*client);
    (void)okRow(patch(*client, "generation_attempt", g.attempt, nullptr, {{"lease_owner", "w1"}, {"lease_version", 1}}), "claim");
    const Json lease = {{"lease_owner", "w1"}, {"lease_version", 1}};

    // A lease-checked batch: the check, a new output, the first output ready, an attachment.
    const Json second = outputRow(g.id, g.attempt, 1);
    const Json done = okRow(ask(*client, "rows.batch",
                                {{"ops", {{{"op", "check"}, {"kind", "generation_attempt"}, {"id", g.attempt}, {"expect", lease}},
                                          {{"op", "put"}, {"kind", "generation_output"}, {"row", second}},
                                          {{"op", "patch"}, {"kind", "generation_output"}, {"id", g.output}, {"expect", {{"status", "pending"}}},
                                           {"set", {{"status", "ready"}, {"asset_id", "a1"}}}},
                                          {{"op", "put"}, {"kind", "generation_attachment"}, {"row", attachmentRow(g.id, second.at("id").get<std::string>())}}}}}),
                            "a batch");
    require(done.at("rows").size() == 4 && done.at("rows")[0].at("lease_owner") == "w1" && done.at("rows")[2].at("status") == "ready",
            "rows.batch answers a row for each operation: " + done.dump());

    // A failed check rolls back the writes before it, and the refusal names the operation.
    const Json third = outputRow(g.id, g.attempt, 2);
    {
        Raw raw = Raw::open(f.database);
        const Json data = conflictData(rawCall(raw, "rows.batch",
                                               {{"ops", {{{"op", "put"}, {"kind", "generation_output"}, {"row", third}},
                                                         {{"op", "patch"}, {"kind", "generation_output"}, {"id", g.output}, {"set", {{"status", "failed"}}}},
                                                         {{"op", "check"}, {"kind", "generation_attempt"}, {"id", g.attempt},
                                                          {"expect", {{"lease_owner", "w1"}, {"lease_version", 0}}}}}}}));
        require(data.is_object() && data.value("index", Json()) == 2 && data.value("current", Json()) == Json{{"lease_owner", "w1"}, {"lease_version", 1}},
                "a failed check names its index and the current lease: " + data.dump());
    }
    require(count(f.database, "nodetool_generation_outputs", third.at("id").get<std::string>()) == "0", "the put before the failed check is rolled back");
    require(sqlText(f.database, "SELECT status FROM nodetool_generation_outputs WHERE id = '" + g.output + "'") == "ready",
            "the patch before the failed check is rolled back");

    // A failed write in the middle rolls back the batch too.
    const Json fourth = outputRow(g.id, g.attempt, 3);
    require(refused(ask(*client, "rows.batch",
                        {{"ops", {{{"op", "put"}, {"kind", "generation_output"}, {"row", fourth}},
                                  {{"op", "put"}, {"kind", "generation_output"}, {"row", second}},
                                  {{"op", "patch"}, {"kind", "generation_output"}, {"id", g.output}, {"set", {{"status", "failed"}}}}}}}),
                    Errc::Conflict),
            "a put of an existing id fails the batch");
    require(count(f.database, "nodetool_generation_outputs", fourth.at("id").get<std::string>()) == "0", "the put before the failed put is rolled back");

    // A batch of checks only reads.
    require(okRow(ask(*client, "rows.batch", {{"ops", {{{"op", "check"}, {"kind", "generation_attempt"}, {"id", g.attempt}, {"expect", lease}}}}}),
                  "a read-only batch")
                    .at("rows")
                    .size() == 1,
            "a batch of one check answers the row");
    require(refused(ask(*client, "rows.batch", {{"ops", {{{"op", "check"}, {"kind", "generation_attempt"}, {"id", g.attempt}, {"set", lease}}}}}),
                    Errc::Invalid),
            "a check takes no set");
    require(refused(ask(*client, "rows.batch", {{"ops", {{{"op", "remove"}, {"kind", "prediction"}, {"id", g.id}}}}}), Errc::Invalid),
            "an unknown operation is refused");
    require(refused(ask(*client, "rows.batch", {{"ops", Json::array()}}), Errc::Invalid), "an empty batch is refused");
    close(client);
    finish(f);
}

// An output, an attempt and an attachment belong to one generation, on writes and on reads.
void parentLinks() {
    const Fixture f = makeFixture("rows-generic-links", 1);
    auto client = connect(f.database);
    const Generation one = makeGeneration(*client);
    const Generation two = makeGeneration(*client);

    require(refused(put(*client, "generation_output", outputRow(one.id, two.attempt)), Errc::Invalid),
            "an output with the attempt of another generation is refused");
    require(refused(put(*client, "generation_output", outputRow(one.id, hex32())), Errc::Invalid), "an output with a missing attempt is refused");
    require(refused(put(*client, "generation_attachment", attachmentRow(one.id, two.output)), Errc::Invalid),
            "an attachment with the output of another generation is refused");
    require(refused(put(*client, "generation_attempt", attemptRow(hex32())), Errc::NotFound), "an attempt of a missing generation is not_found");

    // Rows that another writer stored with broken links stay hidden.
    const std::string broken = hex32();
    sql(f.database, "INSERT INTO nodetool_generation_outputs (id, generation_id, attempt_id, output_key, output_index, output_type, status, "
                    "created_at, updated_at) VALUES ('" + broken + "', '" + one.id + "', '" + two.attempt + "', 'video', 7, 'media', 'pending', '" +
                        kCreated + "', '" + kCreated + "')");
    const std::string orphan = hex32();
    sql(f.database, "INSERT INTO nodetool_generation_attachments (id, generation_id, output_id, target_type, target_id, status, selected, "
                    "created_at, updated_at) VALUES ('" + orphan + "', '" + one.id + "', '" + broken + "', 'timeline_clip', 'c', 'pending', 0, '" +
                        kCreated + "', '" + kCreated + "')");
    const Json outputs = okRow(list(*client, {{"kind", "generation_output"}, {"where", {{{"column", "generation_id"}, {"op", "="}, {"value", one.id}}}}}),
                               "list outputs");
    require(outputs.at("rows").size() == 1 && outputs.at("rows")[0].at("id") == one.output, "a list hides an output with broken links: " + outputs.dump());
    require(okRow(list(*client, {{"kind", "generation_attachment"}}), "list attachments").at("rows").empty(),
            "a list hides an attachment whose output has broken links");
    require(refused(patch(*client, "generation_output", broken, nullptr, {{"status", "ready"}}), Errc::NotFound), "a patch of a broken output is not_found");
    require(refused(put(*client, "generation_attachment", attachmentRow(one.id, broken)), Errc::Invalid),
            "an attachment of a broken output is refused");
    close(client);
    finish(f);
}

// Rows belong to the owner of the daemon's session (D2).
void owner() {
    const Fixture f = makeFixture("rows-generic-owner", 2);
    auto client = connect(f.database);
    auto other = connect(f.database, "2");
    const Generation g = makeGeneration(*client, f.users.at("1").at("projectId").get<std::string>());

    require(refused(patch(*other, "prediction", g.id, nullptr, {{"status", "failed"}}), Errc::NotFound), "another user cannot patch the prediction");
    require(refused(patch(*other, "generation_output", g.output, nullptr, {{"status", "failed"}}), Errc::NotFound),
            "another user cannot patch an output");
    require(refused(put(*other, "generation_attempt", attemptRow(g.id, 2)), Errc::NotFound), "another user cannot add an attempt");
    require(refused(ask(*other, "rows.batch", {{"ops", {{{"op", "check"}, {"kind", "generation_attempt"}, {"id", g.attempt}, {"expect", {{"lease_version", 0}}}}}}}),
                    Errc::NotFound),
            "another user cannot check an attempt");
    {
        // A put of another user's id is a conflict that does not confirm the row.
        Raw raw = Raw::open(f.database, "2");
        Json taken = predictionRow();
        taken["id"] = g.id;
        const Json data = conflictData(rawCall(raw, "rows.put", {{"kind", "prediction"}, {"row", taken}}));
        require(data.is_object() && data.value("id", Json()) == g.id && !data.contains("current"),
                "the conflict of another user's id names no current row: " + data.dump());
    }
    for (const char* kind : {"prediction", "generation_attempt", "generation_output"}) {
        require(okRow(list(*other, {{"kind", kind}}), std::string("list ") + kind).at("rows").empty(), std::string("another user lists no ") + kind);
        require(okRow(list(*client, {{"kind", kind}}), std::string("list ") + kind).at("rows").size() == 1, std::string("the owner lists the ") + kind);
    }
    // The other user's own generation stays apart.
    (void)makeGeneration(*other);
    require(okRow(list(*client, {{"kind", "prediction"}}), "list predictions").at("rows").size() == 1, "the owner lists its prediction only");
    close(other);
    close(client);
    finish(f);
}

// A limited scope (5.4) on the store's own connection: a trusted session has every project.
void scope() {
    const Fixture f = makeFixture("rows-generic-scope", 1);
    const std::string project = f.users.at("1").at("projectId").get<std::string>();
    std::string error;
    const server::store::Db db = server::store::openDb(f.database, false, &error);
    require(db != nullptr, "open the database: " + error);
    const auto write = [&](const std::string& method, Json body, const Json& projects) {
        if (!projects.is_null()) body["scope"] = {{"projects", projects}};
        return server::rowgeneric::write(db.get(), "1", method, body.dump(), wire::Limits{}.maxPayloadBytes);
    };
    const auto deniedCode = [](const server::RowWriteOutcome& outcome) { return outcome.error ? outcome.error->code : wire::ErrorCode::Internal; };
    const Json elsewhere = Json::array({"P-elsewhere"});
    const Json inProject = Json::array({project});
    const Json personal = Json::array({"personal:1"});

    const Json placed = predictionRow(project);
    require(deniedCode(write("rows.put", {{"kind", "prediction"}, {"row", placed}}, elsewhere)) == wire::ErrorCode::GrantDenied,
            "a prediction outside the scope is refused");
    require(!write("rows.put", {{"kind", "prediction"}, {"row", placed}}, inProject).error, "a prediction in the scope is stored");
    const Json loose = predictionRow();
    require(deniedCode(write("rows.put", {{"kind", "prediction"}, {"row", loose}}, inProject)) == wire::ErrorCode::GrantDenied,
            "a loose prediction is in the Personal project, outside a project scope");
    require(!write("rows.put", {{"kind", "prediction"}, {"row", loose}}, personal).error, "a loose prediction under the Personal scope");

    const std::string placedId = placed.at("id");
    const std::string looseId = loose.at("id");
    const Json attempt = attemptRow(placedId);
    require(deniedCode(write("rows.put", {{"kind", "generation_attempt"}, {"row", attempt}}, elsewhere)) == wire::ErrorCode::GrantDenied,
            "a child inherits the scope of its prediction");
    require(!write("rows.put", {{"kind", "generation_attempt"}, {"row", attempt}}, inProject).error, "a child in the scope is stored");
    require(!write("rows.put", {{"kind", "generation_attempt"}, {"row", attemptRow(looseId)}}, nullptr).error, "a child with every project");
    require(deniedCode(write("rows.patch", {{"kind", "generation_attempt"}, {"id", attempt.at("id")}, {"set", {{"lease_version", 1}}}}, personal)) ==
                wire::ErrorCode::GrantDenied,
            "a patch outside the scope is refused");
    require(deniedCode(write("rows.batch", {{"ops", {{{"op", "check"}, {"kind", "prediction"}, {"id", placedId}, {"expect", {{"status", "running"}}}}}}},
                             personal)) == wire::ErrorCode::GrantDenied,
            "a check outside the scope is refused");
    require(!write("rows.patch", {{"kind", "generation_attempt"}, {"id", attempt.at("id")}, {"set", {{"lease_version", 1}}}}, inProject).error,
            "a patch in the scope");

    const auto ids = [&](const std::string& kind, const Json& projects) {
        Json input = {{"kind", kind}};
        if (!projects.is_null()) input["scope"] = {{"projects", projects}};
        std::set<std::string> out;
        const server::store::Scope limited = server::store::Scope::of(input);
        const Json page = server::rowgeneric::list(db.get(), "1", input, limited);
        for (const auto& row : page.at("rows")) out.insert(row.at("id").get<std::string>());
        return out;
    };
    require(ids("prediction", inProject) == std::set<std::string>{placedId}, "a list holds the rows of the scope");
    require(ids("prediction", personal) == std::set<std::string>{looseId}, "a loose prediction lists under the Personal scope");
    require(ids("prediction", nullptr).size() == 2, "a list with every project holds both");
    require(ids("generation_attempt", inProject) == std::set<std::string>{attempt.at("id").get<std::string>()}, "a child lists by its prediction's project");
    require(ids("generation_attempt", Json::array()).empty(), "an empty scope lists nothing");
    finish(f);
}

// Filtered, ordered pages with equal sort values and nulls, against the order computed here.
void filteredPages() {
    const Fixture f = makeFixture("rows-generic-pages", 1);
    auto client = connect(f.database);
    const Generation g = makeGeneration(*client);
    const Generation other = makeGeneration(*client);
    const std::array<const char*, 3> times{"2026-12-06T10:00:01.000Z", "2026-12-06T10:00:02.000Z", "2026-12-06T10:00:02.000Z"};
    const std::array<const char*, 3> statuses{"ready", "pending", "failed"};
    Json ops = Json::array();
    std::vector<Json> rows;
    for (int i = 1; i <= 11; ++i) {
        Json row = outputRow(g.id, g.attempt, i);
        row["updated_at"] = times.at(static_cast<std::size_t>(i % 3));
        row["status"] = statuses.at(static_cast<std::size_t>(i % 3));
        row["asset_id"] = i % 4 == 0 ? Json(nullptr) : Json("asset-" + std::to_string(i % 2));
        rows.push_back(row);
        ops.push_back({{"op", "put"}, {"kind", "generation_output"}, {"row", row}});
    }
    (void)okRow(ask(*client, "rows.batch", {{"ops", ops}}), "put outputs in one batch");
    rows.push_back(okRow(ask(*client, "rows.list", {{"kind", "generation_output"}, {"where", {{{"column", "id"}, {"op", "="}, {"value", g.output}}}}}),
                         "read the first output")
                       .at("rows")[0]);

    // Pages through rows.list, following nextCursor until hasMore is false.
    const auto pages = [&](Json params, std::size_t limit) {
        std::vector<std::string> out;
        Json cursor = nullptr;
        for (int page = 0; page < 100; ++page) {
            params["limit"] = limit;
            if (!cursor.is_null()) params["cursor"] = cursor;
            const Reply reply = okValue(list(*client, params), "list page");
            const Json body = rowOf(reply);
            require(body.at("rows").size() <= limit, "a page holds at most limit rows");
            for (const auto& row : body.at("rows")) out.push_back(row.at("id").get<std::string>());
            const bool more = reply.result.at("hasMore").get<bool>();
            require(more == !body.at("next").is_null() && (!more || reply.result.at("nextCursor") == body.at("next")),
                    "nextCursor and hasMore follow the page: " + reply.result.dump());
            if (!more) return out;
            cursor = reply.result.at("nextCursor");
        }
        throw std::runtime_error("the pages did not end");
    };
    // The expected order: `keys` with directions, then the id in the direction of the last key.
    const auto expected = [&](const std::function<bool(const Json&)>& keep, const std::vector<std::pair<std::string, bool>>& keys) {
        std::vector<Json> kept;
        std::copy_if(rows.begin(), rows.end(), std::back_inserter(kept), keep);
        const bool idDescending = !keys.empty() && keys.back().second;
        // SQLite sorts null first in ascending order, so null is the lowest value.
        const auto less = [](const Json& a, const Json& b) { return a.is_null() ? !b.is_null() : (!b.is_null() && a < b); };
        std::sort(kept.begin(), kept.end(), [&](const Json& a, const Json& b) {
            for (const auto& [column, descending] : keys) {
                const Json& x = a.at(column);
                const Json& y = b.at(column);
                if (x == y) continue;
                return descending ? less(y, x) : less(x, y);
            }
            return idDescending ? a.at("id") > b.at("id") : a.at("id") < b.at("id");
        });
        std::vector<std::string> out;
        for (const auto& row : kept) out.push_back(row.at("id").get<std::string>());
        return out;
    };
    const Json ofGeneration = {{"column", "generation_id"}, {"op", "="}, {"value", g.id}};

    const auto byTime = pages({{"kind", "generation_output"},
                               {"where", {ofGeneration, {{"column", "status"}, {"op", "in"}, {"value", {"ready", "pending"}}}}},
                               {"order", {{{"column", "updated_at"}, {"direction", "desc"}}}}},
                              2);
    const auto wantTime = expected([](const Json& row) { return row.at("status") == "ready" || row.at("status") == "pending"; }, {{"updated_at", true}});
    require(byTime == wantTime && byTime.size() == 8, "pages in updated_at order with equal values: " + Json(byTime).dump() + " vs " + Json(wantTime).dump());

    for (const bool descending : {false, true}) {
        const auto got = pages({{"kind", "generation_output"},
                                {"where", {ofGeneration}},
                                {"order", {{{"column", "asset_id"}, {"direction", descending ? "desc" : "asc"}}, {{"column", "updated_at"}}}}},
                               // Three nulls: a page of 2 ends inside them in both directions.
                               2);
        const auto want = expected([](const Json&) { return true; }, {{"asset_id", descending}, {"updated_at", false}});
        require(got == want && got.size() == 12, std::string("pages over a column with nulls, ") + (descending ? "desc" : "asc") + ": " + Json(got).dump() +
                                                       " vs " + Json(want).dump());
    }
    const auto byId = pages({{"kind", "generation_output"}, {"where", {ofGeneration}}}, 5);
    require(byId == expected([](const Json&) { return true; }, {}), "with no order the pages follow the id");

    const auto ids = [&](const Json& where) {
        std::set<std::string> out;
        const Json page = okRow(list(*client, {{"kind", "generation_output"}, {"where", where}}), "list");
        for (const auto& row : page.at("rows")) out.insert(row.at("id").get<std::string>());
        return out;
    };
    const auto idsOf = [&](const std::function<bool(const Json&)>& keep) {
        std::set<std::string> out;
        for (const auto& row : rows) {
            if (keep(row)) out.insert(row.at("id").get<std::string>());
        }
        return out;
    };
    require(ids({ofGeneration, {{"column", "output_index"}, {"op", "<"}, {"value", 3}}}) ==
                idsOf([](const Json& row) { return row.at("output_index").get<int>() < 3; }),
            "the < operator");
    require(ids({ofGeneration, {{"column", "updated_at"}, {"op", ">"}, {"value", "2026-12-06T10:00:01.500Z"}}}) ==
                idsOf([](const Json& row) { return row.at("updated_at") > "2026-12-06T10:00:01.500Z"; }),
            "the > operator");
    require(ids({ofGeneration, {{"column", "asset_id"}, {"op", "is null"}}}) == idsOf([](const Json& row) { return row.at("asset_id").is_null(); }),
            "the is null operator");
    require(ids({{{"column", "status"}, {"op", "in"}, {"value", Json::array()}}}).empty(), "an empty in matches nothing");
    require(ids({{{"column", "generation_id"}, {"op", "="}, {"value", other.id}}}) == std::set<std::string>{other.output}, "the = operator");
    const std::string attachment = okRow(put(*client, "generation_attachment", attachmentRow(g.id, g.output)), "put attachment").at("id");
    const Json selected = okRow(list(*client, {{"kind", "generation_attachment"}, {"where", {{{"column", "selected"}, {"op", "="}, {"value", true}}}}}),
                                "list selected");
    require(selected.at("rows").size() == 1 && selected.at("rows")[0].at("id") == attachment, "a Boolean filter");

    // The request checks.
    for (const Json& bad : {Json{{"kind", "generation_output"}, {"where", {{{"column", "raw_result"}, {"op", "is null"}}}}},
                            Json{{"kind", "generation_output"}, {"where", {{{"column", "colour"}, {"op", "="}, {"value", "x"}}}}},
                            Json{{"kind", "generation_output"}, {"where", {{{"column", "status"}, {"op", "like"}, {"value", "x"}}}}},
                            Json{{"kind", "generation_output"}, {"where", {{{"column", "status"}, {"op", "="}, {"value", nullptr}}}}},
                            Json{{"kind", "generation_output"}, {"where", {{{"column", "output_index"}, {"op", "="}, {"value", "3"}}}}},
                            Json{{"kind", "generation_output"}, {"order", {{{"column", "updated_at"}, {"direction", "up"}}}}},
                            Json{{"kind", "generation_output"}, {"limit", 0}},
                            Json{{"kind", "generation_output"}, {"cursor", "not a cursor"}},
                            Json{{"kind", "generation_output"}, {"cursor", R"(["x"])"}, {"order", {{{"column", "updated_at"}}}}},
                            Json{{"kind", "generation_output"}, {"query", Json::object()}},
                            Json{{"kind", "entity"}, {"where", Json::array()}},
                            Json{{"kind", "timeline"}, {"order", {{{"column", "name"}}}}}}) {
        require(refused(list(*client, bad), Errc::Invalid), "refused: " + bad.dump());
    }
    close(client);
    finish(f);
}

// The refusal code of a raw answer, or "ok".
std::string codeOf(const wire::Response& reply) { return reply.error ? std::string(wire::toString(reply.error->code)) + ": " + reply.error->message : "ok"; }

// A write whose answer would be above the payload limit is refused before its commit, so no refusal follows a stored write.
void replyBound() {
    const Fixture f = makeFixture("rows-generic-bound", 1);
    auto client = connect(f.database, "1", {"--max-payload-bytes", "65536"});
    const Generation a = makeGeneration(*client);
    const Generation b = makeGeneration(*client);
    for (const std::string& id : {a.id, b.id}) (void)okRow(patch(*client, "prediction", id, nullptr, {{"logs", std::string(40000, 'l')}}), "store 40 kB of logs");
    const auto column = [&](const std::string& id, const std::string& expression) {
        return sqlText(f.database, "SELECT " + expression + " FROM nodetool_predictions WHERE id = '" + id + "'");
    };
    const auto tooLarge = [](const wire::Response& reply) {
        return reply.error && reply.error->code == wire::ErrorCode::TooLarge && reply.error->data.value("limit", Json()) == 65536;
    };
    const Json done = {{"status", "completed"}};
    {
        Raw raw = Raw::open(f.database);
        const wire::Response batch = rawCall(raw, "rows.batch", {{"ops", {{{"op", "patch"}, {"kind", "prediction"}, {"id", a.id}, {"set", done}},
                                                                          {{"op", "patch"}, {"kind", "prediction"}, {"id", b.id}, {"set", done}}}}});
        require(tooLarge(batch), "a batch whose rows pass the payload limit is too_large: " + codeOf(batch));
        require(column(a.id, "status") == "running" && column(b.id, "status") == "running", "the refused batch changes no row");
        const wire::Response grown = rawCall(raw, "rows.patch", {{"kind", "prediction"}, {"id", a.id}, {"set", {{"error", std::string(30000, 'e')}}}});
        require(tooLarge(grown), "a patch whose row passes the payload limit is too_large: " + codeOf(grown));
        require(column(a.id, "error IS NULL") == "1", "the refused patch changes no row");
        const wire::Response fits = rawCall(raw, "rows.patch", {{"kind", "prediction"}, {"id", a.id}, {"set", done}});
        require(fits.ok() && column(a.id, "status") == "completed", "a patch whose row fits the limit is stored: " + codeOf(fits));
    }
    close(client);
    finish(f);
}

// The first page of `params` with limit 1, then the page that its cursor names.
Result<Reply> secondPage(Client& client, Json params) {
    params["limit"] = 1;
    const Reply first = okValue(list(client, params), "the first page");
    require(first.result.at("hasMore").get<bool>(), "the first page has more: " + first.result.dump());
    params["cursor"] = first.result.at("nextCursor");
    return list(client, params);
}

// `order` takes only columns with bounded values, so every cursor that rows.list issues fits the bound of the next page.
void boundedOrder() {
    const Fixture f = makeFixture("rows-generic-order", 1);
    auto client = connect(f.database);
    const Generation g = makeGeneration(*client);
    const Generation other = makeGeneration(*client);

    // A free text column such as logs can hold a value above any cursor bound.
    for (const std::string& id : {g.id, other.id}) (void)okRow(patch(*client, "prediction", id, nullptr, {{"logs", std::string(9000, 'l')}}), "store 9 kB of logs");
    for (const char* column : {"logs", "error"}) {
        require(refused(list(*client, {{"kind", "prediction"}, {"order", {{{"column", column}}}}}), Errc::Invalid),
                std::string("order by the free text column ") + column + " is refused");
    }
    require(refused(list(*client, {{"kind", "prediction"}, {"order", {{{"column", "created_at"}}, {{"column", "created_at"}, {"direction", "desc"}}}}}),
                    Errc::Invalid),
            "an order that names a column twice is refused");
    // An orderable text column takes short values only.
    Json longStatus = predictionRow();
    longStatus["status"] = std::string(300, 's');
    require(refused(put(*client, "prediction", longStatus), Errc::Invalid), "a put of a 300-byte status is refused");
    require(refused(patch(*client, "prediction", g.id, nullptr, {{"created_at", std::string(300, '2')}}), Errc::Invalid),
            "a patch of a 300-byte created_at is refused");
    const Reply byTime = okValue(secondPage(*client, {{"kind", "prediction"}, {"order", {{{"column", "created_at"}, {"direction", "desc"}}}}}),
                                 "order by created_at");
    require(rowOf(byTime).at("rows").size() == 1, "the cursor of a short column decodes");
    // A stored value longer than the daemon writes: the daemon issues no cursor that it cannot read.
    sql(f.database, "UPDATE nodetool_predictions SET created_at = '" + std::string(40000, '2') + "'");
    const auto longStored = list(*client, {{"kind", "prediction"}, {"order", {{{"column", "created_at"}}}}, {"limit", 1}});
    require(refused(longStored, Errc::Corrupt), "a cursor above the bound is not issued: " + describeReply(longStored));
    close(client);
    finish(f);
}

// A value that another writer stored with another storage class still pages: the cursor decodes what it encodes.
void foreignValues() {
    const Fixture f = makeFixture("rows-generic-foreign", 1);
    auto client = connect(f.database);
    const Generation g = makeGeneration(*client);
    (void)makeGeneration(*client);
    for (std::size_t i = 0; i < 2; ++i) {
        sql(f.database, "INSERT INTO nodetool_generation_attachments (id, generation_id, output_id, target_type, target_id, status, selected, "
                        "created_at, updated_at) VALUES ('" + hex32() + "', '" + g.id + "', '" + g.output + "', 'timeline_clip', 'c" + std::to_string(i) +
                            "', 'pending', 0.5, '" + kCreated + "', '" + kCreated + "')");
    }
    const auto realInBoolean = secondPage(*client, {{"kind", "generation_attachment"}, {"order", {{{"column", "selected"}}}}});
    require(realInBoolean.has_value(), "the cursor of a REAL in a Boolean column decodes: " + describeReply(realInBoolean));
    sql(f.database, "UPDATE nodetool_generation_outputs SET output_index = 'first' WHERE id = '" + g.output + "'");
    const auto textInInteger = secondPage(*client, {{"kind", "generation_output"}, {"order", {{{"column", "output_index"}, {"direction", "desc"}}}}});
    require(textInInteger.has_value(), "the cursor of a TEXT in an Integer column decodes: " + describeReply(textInInteger));
    close(client);
    finish(f);
}

// A cursor value outside the int64 range is not wrapped into it.
void cursorRange() {
    const Fixture f = makeFixture("rows-generic-range", 1);
    auto client = connect(f.database);
    const Generation g = makeGeneration(*client);
    const Json order = {{{"column", "output_index"}}};
    require(okValue(list(*client, {{"kind", "generation_output"}, {"order", order}, {"cursor", "[-1, \"" + g.output + "\"]"}}), "a cursor in range")
                    .result.is_object(),
            "a cursor value in the int64 range is read");
    require(refused(list(*client, {{"kind", "generation_output"}, {"order", order}, {"cursor", "[18446744073709551615, \"" + g.output + "\"]"}}),
                    Errc::Invalid),
            "a cursor value above the int64 range is refused");
    close(client);
    finish(f);
}

// An order direction is asc, desc, absent or null.
void orderDirection() {
    const Fixture f = makeFixture("rows-generic-direction", 1);
    auto client = connect(f.database);
    (void)makeGeneration(*client);
    for (const Json& direction : {Json(true), Json(-1), Json("")}) {
        require(refused(list(*client, {{"kind", "generation_output"}, {"order", {{{"column", "output_index"}, {"direction", direction}}}}}), Errc::Invalid),
                "an order direction of " + direction.dump() + " is refused");
    }
    require(okValue(list(*client, {{"kind", "generation_output"}, {"order", {{{"column", "output_index"}, {"direction", nullptr}}}}}), "a null direction")
                    .result.is_object(),
            "a null direction is ascending");
    close(client);
    finish(f);
}

// `columns` answers the named columns and the id, so a list need not move a large JSON column.
void listColumns() {
    const Fixture f = makeFixture("rows-generic-columns", 1);
    auto client = connect(f.database, "1", {"--max-payload-bytes", "65536"});
    std::set<std::string> stored;
    for (int i = 0; i < 2; ++i) {
        Json row = predictionRow();
        row["parameters"] = {{"prompt", std::string(40000, 'p')}};
        row["created_at"] = "2026-12-06T10:00:0" + std::to_string(i) + ".000Z";
        stored.insert(okRow(put(*client, "prediction", row), "put a prediction with 40 kB of parameters").at("id").get<std::string>());
    }
    require(refused(list(*client, {{"kind", "prediction"}}), Errc::Invalid), "a list of every column passes the payload limit");

    // Pages in created_at order with the order column outside `columns`.
    std::set<std::string> got;
    Json params = {{"kind", "prediction"}, {"columns", {"status"}}, {"order", {{{"column", "created_at"}, {"direction", "desc"}}}}, {"limit", 1}};
    for (int page = 0; page < 3; ++page) {
        const Reply reply = okValue(list(*client, params), "list status only");
        const Json body = rowOf(reply);
        for (const auto& row : body.at("rows")) {
            std::set<std::string> keys;
            for (const auto& item : row.items()) keys.insert(item.key());
            require(keys == std::set<std::string>{"id", "status"} && row.at("status") == "running", "a row holds the named columns and the id: " + row.dump());
            got.insert(row.at("id").get<std::string>());
        }
        if (!reply.result.at("hasMore").get<bool>()) break;
        params["cursor"] = reply.result.at("nextCursor");
    }
    require(got == stored, "the pages hold every prediction");
    const Json idsOnly = okRow(list(*client, {{"kind", "prediction"}, {"columns", Json::array()}}), "list ids only").at("rows");
    require(idsOnly.size() == 2 && std::all_of(idsOnly.begin(), idsOnly.end(), [](const Json& row) { return row.size() == 1 && row.contains("id"); }),
            "an empty columns answers the id: " + idsOnly.dump());
    const auto unknown = list(*client, {{"kind", "prediction"}, {"columns", {"status", "colour"}}});
    require(refused(unknown, Errc::Invalid) && unknown.error().unknownFields == std::vector<std::string>{"colour"},
            "an undeclared column is refused and named: " + describeReply(unknown));
    require(refused(list(*client, {{"kind", "prediction"}, {"columns", "status"}}), Errc::Invalid), "columns that is no array is refused");
    require(refused(list(*client, {{"kind", "entity"}, {"columns", {"id"}}}), Errc::Invalid), "columns of another kind is refused");
    close(client);
    finish(f);
}

// A client of rows.read.v1 pages through a project as before.
void legacyPages() {
    const Fixture f = makeFixture("rows-generic-legacy", 1);
    const std::string project = f.users.at("1").at("projectId").get<std::string>();
    for (int i = 0; i < 6; ++i) {
        // Two pairs share a created_at, so the id breaks the tie.
        const std::string created = "2026-12-0" + std::to_string(1 + i / 2) + "T08:00:00.000Z";
        sql(f.database, "INSERT INTO nodetool_assets (id, type, user_id, parent_id, name, content_type, created_at, updated_at, project_id, favorite) "
                        "VALUES ('" + hex32() + "', 'image', '1', NULL, 'a" + std::to_string(i) + ".png', 'image/png', '" + created + "', '" + created +
                            "', '" + project + "', 0)");
    }
    const std::string want = sqlText(f.database, "SELECT group_concat(id, ',') FROM (SELECT id FROM nodetool_assets WHERE user_id = '1' AND project_id = '" +
                                                     project + "' AND content_type LIKE 'image/%' ORDER BY created_at DESC, id DESC)");
    auto client = connect(f.database);
    std::string got;
    std::string cursor;
    for (int page = 0; page < 20; ++page) {
        Json query = {{"project_id", project}, {"content_type", "image/"}, {"page_size", 2}};
        if (!cursor.empty()) query["cursor"] = cursor;
        const Reply reply = okValue(list(*client, {{"kind", "asset"}, {"query", query}}), "rows.list asset");
        const Json body = rowOf(reply);
        for (const auto& asset : body.at("assets")) got += (got.empty() ? "" : ",") + asset.at("id").get<std::string>();
        const bool more = reply.result.at("hasMore").get<bool>();
        require(more == body.at("next").is_string() && (!more || reply.result.at("nextCursor") == body.at("next")),
                "a legacy page carries next, nextCursor and hasMore: " + reply.result.dump());
        if (!more) break;
        cursor = reply.result.at("nextCursor").get<std::string>();
    }
    require(got == want && std::count(want.begin(), want.end(), ',') >= 5, "a legacy list pages through the project: " + got + " vs " + want);
    close(client);
    finish(f);
}

void exactInt64JsonColumns() {
    const Fixture f = makeFixture("rows-generic-exact-int64", 1);
    auto client = connect(f.database);
    const Generation g = makeGeneration(*client);

    const std::string rawBody =
        R"({"kind":"generation_output","id":")" + g.output +
        R"(","set":{"raw_result":{"pow53":9007199254740992,"pow53Plus1":9007199254740993,"i64Max":9223372036854775807,"i64Min":-9223372036854775808,"u64Max":18446744073709551615}}})";
    const Json patched = rowOf(okValue(client->call("rows.patch", Json::object(), bytes(rawBody)).wait(), "patch exact int64 json column"));
    const std::string stored = sqlText(f.database, "SELECT raw_result FROM nodetool_generation_outputs WHERE id = '" + g.output + "'");
    require(stored.find(R"("pow53Plus1":9007199254740993)") != std::string::npos, "JsonText column preserves 2^53+1: " + stored);
    require(stored.find(R"("i64Max":9223372036854775807)") != std::string::npos, "JsonText column preserves INT64_MAX: " + stored);
    require(stored.find(R"("i64Min":-9223372036854775808)") != std::string::npos, "JsonText column preserves INT64_MIN: " + stored);
    require(stored.find(R"("u64Max":18446744073709551615)") != std::string::npos, "JsonText column preserves UINT64_MAX: " + stored);
    require(patched.at("raw_result").at("pow53Plus1").get<std::int64_t>() == 9007199254740993LL, "readback preserves 2^53+1");
    require(patched.at("raw_result").at("i64Max").get<std::int64_t>() == std::numeric_limits<std::int64_t>::max(), "readback preserves INT64_MAX");
    require(patched.at("raw_result").at("i64Min").get<std::int64_t>() == std::numeric_limits<std::int64_t>::min(), "readback preserves INT64_MIN");
    require(patched.at("raw_result").at("u64Max").get<std::uint64_t>() == std::numeric_limits<std::uint64_t>::max(), "readback preserves UINT64_MAX");
    close(client);
    finish(f);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv,
                    {{"capability", capability},
                     {"put", putRows},
                     {"patch", patchRows},
                     {"row-version", rowVersion},
                     {"lease-race", leaseRace},
                     {"batch", batchRows},
                     {"parent-links", parentLinks},
                     {"owner", owner},
                     {"scope", scope},
                     {"filtered-pages", filteredPages},
                     {"reply-bound", replyBound},
                     {"bounded-order", boundedOrder},
                     {"foreign-values", foreignValues},
                     {"cursor-range", cursorRange},
                     {"order-direction", orderDirection},
                     {"list-columns", listColumns},
                     {"legacy-pages", legacyPages},
                     {"exact-int64-json", exactInt64JsonColumns}});
} catch (...) {
    return EXIT_FAILURE;
}
