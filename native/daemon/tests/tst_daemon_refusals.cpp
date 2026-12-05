// tst_daemon_refusals (daemon.md section 12): each row of the map in 4.5
// through the public facade, with its `data`.
#include "daemon_test.h"

using namespace dt;

namespace {

documents::SaveRequest request(const Fixture& f, const std::string& base, const std::string& body, std::size_t index = 0) {
    documents::SaveRequest r;
    r.kind = documents::DocumentKind::Timeline;
    r.id = f.timeline("1", index);
    r.base = {base, 1};
    r.mutationId = hex32();
    r.body = bytes(body);
    return r;
}

std::shared_ptr<documents::Documents> documentsOf(const std::shared_ptr<Client>& client) {
    documents::DocumentGrants grants;
    grants.readDocuments = {documents::DocumentKind::Timeline};
    grants.writeDocuments = {documents::DocumentKind::Timeline};
    return openDocuments(client, grants);
}

// The wire error of a refused save, with its code string and data.
wire::WireError rawRefusal(const Fixture& f, Json params, const std::string& body) {
    Raw raw = Raw::open(f.database);
    auto reply = raw.response(raw.request("documents.save", std::move(params), body));
    return need(reply.error, "the save was not refused");
}

void conflict() {
    const Fixture f = makeFixture("refusals-conflict");
    auto client = connect(f.database);
    auto docs = documentsOf(client);
    auto refused = docs->save(request(f, "2020-01-01T00:00:00.000Z", timelineBody("stale"))).wait();
    require(!refused && refused.error().code == Errc::Conflict, "a stale base is a conflict");
    require(refused.error().subject == f.updatedAt(), "conflict subject is currentUpdatedAt, got " + refused.error().subject);
    const auto wireError = rawRefusal(f, saveParams(f.timeline(), "2020-01-01T00:00:00.000Z", hex32()), timelineBody("stale"));
    require(wireError.code == wire::ErrorCode::Conflict && wireError.data.at("currentUpdatedAt") == f.updatedAt(), "conflict data");
    close(client);
    finish(f);
}

void unknownFields() {
    const Fixture f = makeFixture("refusals-unknown");
    auto client = connect(f.database);
    const std::string body = R"({"document":{"tracks":[],"clips":[],"markers":[],"unexpectedExtraKey":1}})";
    // The raw call skips the facade's own strict codec: the daemon's module refuses.
    auto refused = client->call("documents.save", saveParams(f.timeline(), f.updatedAt(), hex32()), bytes(body)).wait();
    require(!refused && refused.error().code == Errc::Invalid, "unknown field is Invalid");
    require(refused.error().unknownFields == std::vector<std::string>{"document.unexpectedExtraKey"},
            "unknown field paths, got " + Json(refused.error().unknownFields).dump());
    const auto wireError = rawRefusal(f, saveParams(f.timeline(), f.updatedAt(), hex32()), body);
    require(wireError.code == wire::ErrorCode::Validation && wireError.data.at("unknownFields").size() == 1, "validation data");
    close(client);
    finish(f);
}

void validationAndNotFound() {
    const Fixture f = makeFixture("refusals-validation");
    auto client = connect(f.database);
    auto docs = documentsOf(client);
    auto missing = request(f, f.updatedAt(), timelineBody("x"));
    missing.id = "00000000000000000000000000000000";
    auto notFound = docs->save(std::move(missing)).wait();
    require(!notFound && notFound.error().code == Errc::NotFound, "unknown id is NotFound");
    auto loadMissing = docs->load(documents::DocumentKind::Timeline, "00000000000000000000000000000000", Priority::Default).wait();
    require(!loadMissing && loadMissing.error().code == Errc::NotFound, "load of an unknown id is NotFound");
    // Another owner's document is not found.
    auto foreign = docs->load(documents::DocumentKind::Timeline, f.timeline("2"), Priority::Default).wait();
    require(!foreign && foreign.error().code == Errc::NotFound, "another owner's document is NotFound");
    auto badMutation = client->call("documents.save", saveParams(f.timeline(), f.updatedAt(), "not-hex"), bytes(timelineBody("x"))).wait();
    require(!badMutation && badMutation.error().code == Errc::Invalid, "bad mutationId is Invalid");
    auto badKind = client->call("documents.load", {{"kind", "nope"}, {"id", "x"}}).wait();
    require(!badKind && badKind.error().code == Errc::Invalid, "unknown kind is Invalid");
    auto missingShape = client->call("documents.save", saveParams(f.timeline(), f.updatedAt(), hex32()), bytes(R"({"document":{"clips":[]}})")).wait();
    require(!missingShape && missingShape.error().code == Errc::Invalid && missingShape.error().unknownFields.empty(),
            "a schema failure with no unknown field");
    auto unsupported = client->call("documents.create", {{"kind", "timeline"}}).wait();
    require(!unsupported && unsupported.error().code == Errc::Unsupported, "a method of a later step is Unsupported");
    auto payloadOnRead = client->call("documents.load", {{"kind", "timeline"}, {"id", f.timeline()}}, bytes("x")).wait();
    require(!payloadOnRead && payloadOnRead.error().code == Errc::Invalid, "a payload on a read is too_large");
    close(client);
    finish(f);
}

void schemaDowngrade() {
    const Fixture f = makeFixture("refusals-downgrade");
    sql(f.database, "UPDATE timeline_sequences SET schema_version = 2 WHERE id = '" + f.timeline() + "'");
    auto client = connect(f.database);
    auto docs = documentsOf(client);
    auto refused = docs->save(request(f, f.updatedAt(), timelineBody("old"))).wait();
    require(!refused, "a downgrade is refused");
    require(refused.error().code == Errc::SchemaMismatch, "a downgrade is SchemaMismatch: " + describe(refused.error()));
    require(Json::parse(refused.error().subject) == Json({{"stored", 2}, {"sent", 1}}), "downgrade data in the subject: " + refused.error().subject);
    const auto wireError = rawRefusal(f, saveParams(f.timeline(), f.updatedAt(), hex32()), timelineBody("old"));
    require(wireError.code == wire::ErrorCode::SchemaDowngrade && wireError.data == Json({{"stored", 2}, {"sent", 1}}), "downgrade data");
    close(client);
    finish(f);
}

void attachDenied() {
    const Fixture f = makeFixture("refusals-attach");
    auto client = connect(f.database);
    // An asset of another owner is not readable by this writer.
    const std::string asset = "asset://" + f.users["2"]["assetId"].get<std::string>();
    const std::string body = Json{{"document", {{"tracks", Json::array({{{"id", "t1"}, {"name", asset}, {"type", "video"}, {"index", 0}, {"visible", true}, {"locked", false}}})},
                                                {"clips", Json::array()}, {"markers", Json::array()}}}}.dump();
    auto refused = client->call("documents.save", saveParams(f.timeline(), f.updatedAt(), hex32()), bytes(body)).wait();
    require(!refused, "an unreadable reference is refused");
    require(refused.error().code == Errc::NotGranted, "attach_denied is NotGranted: " + describe(refused.error()));
    const Json data = Json::parse(refused.error().subject);
    require(data.at("refs").is_array() && data.at("refs").size() == 1, "attach data in the subject: " + refused.error().subject);
    const auto wireError = rawRefusal(f, saveParams(f.timeline(), f.updatedAt(), hex32()), body);
    require(wireError.code == wire::ErrorCode::AttachDenied && wireError.data.at("refs").size() == 1, "attach data");
    close(client);
    finish(f);
}

// A refusal before welcome: goodbye with flat error fields (Q8).
void helloRefusals() {
    const Fixture f = makeFixture("refusals-hello");
    auto client = connect(f.database);
    auto want = options(f.database);
    want.want = {"documents.lifecycle.v1"};
    auto missing = Client::connect(want);
    require(!missing && missing.error().code == Errc::Unsupported, "a missing capability fails connect with Unsupported");
    // Another database in the folder the daemon owns (D2).
    auto other = Client::connect(options(f.dir / "other.sqlite3"));
    require(!other && other.error().code == Errc::Busy && other.error().subject == f.database.string(),
            "another database of the folder is Busy with the served one as subject");
    close(client);
    finish(f);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {{"conflict", conflict}, {"unknown-fields", unknownFields},
                                 {"validation-not-found", validationAndNotFound}, {"schema-downgrade", schemaDowngrade},
                                 {"attach-denied", attachDenied}, {"hello-refusals", helloRefusals}});
} catch (...) {
    return EXIT_FAILURE;
}
