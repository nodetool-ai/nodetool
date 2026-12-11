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

// The wire error of a refused rows.write, with its code string and data.
wire::WireError rawWriteRefusal(const Fixture& f, const std::string& body) {
    Raw raw = Raw::open(f.database);
    auto reply = raw.response(raw.request("rows.write", Json::object(), body));
    return need(reply.error, "the write was not refused");
}

void conflict() {
    const Fixture f = makeFixture("refusals-conflict");
    auto client = connect(f.database);
    auto docs = documentsOf(client);
    auto refused = docs->save(request(f, "2020-01-01T00:00:00.000Z", timelineBody("stale"))).wait();
    require(!refused && refused.error().code == Errc::Conflict, "a stale base is a conflict");
    require(refused.error().subject == f.updatedAt(), "conflict subject is currentUpdatedAt, got " + refused.error().subject);
    const auto wireError = rawWriteRefusal(f, saveWriteBody(f.timeline(), "2020-01-01T00:00:00.000Z", "stale", hex32()));
    require(wireError.code == wire::ErrorCode::Conflict, "raw rows.write conflict");
    close(client);
    finish(f);
}

void unknownFields() {
    const Fixture f = makeFixture("refusals-unknown");
    auto client = connect(f.database);
    auto docs = documentsOf(client);
    const std::string body = R"({"document":{"tracks":[],"clips":[],"markers":[],"unexpectedExtraKey":1}})";
    auto refused = docs->save(request(f, f.updatedAt(), body)).wait();
    require(!refused && refused.error().code == Errc::Invalid, "unknown field is Invalid");
    require(refused.error().unknownFields == std::vector<std::string>{"document.unexpectedExtraKey"},
            "unknown field paths, got " + Json(refused.error().unknownFields).dump());
    // Unknown column in raw rows.write is refused with Validation.
    const std::string badCol = Json{{"ops", Json::array({{{"patch", "timeline"}, {"id", f.timeline()},
                                                           {"set", {{"no_such_column", 1}}}}})}}.dump();
    const auto wireError = rawWriteRefusal(f, badCol);
    require(wireError.code == wire::ErrorCode::Validation, "unknown column validation refusal");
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
    // Removed v1 methods are Unsupported on v2.
    auto legacyRemoved = client->call("documents.save", saveParams(f.timeline(), f.updatedAt(), hex32()), bytes(timelineBody("x"))).wait();
    require(!legacyRemoved && legacyRemoved.error().code == Errc::Unsupported, "removed v1 documents.save is Unsupported");
    auto badKind = client->call("documents.load", {{"kind", "nope"}, {"id", "x"}}).wait();
    require(!badKind && badKind.error().code == Errc::Invalid, "unknown kind is Invalid");
    auto badOps = client->call("rows.write", Json::object(), bytes(R"({"ops":"not-an-array"})")).wait();
    require(!badOps && badOps.error().code == Errc::Invalid, "malformed rows.write ops is Invalid");
    auto unsupported = client->call("projects.relocate", {{"id", "x"}}).wait();
    require(!unsupported && unsupported.error().code == Errc::Unsupported, "removed/unknown method is Unsupported");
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
    const std::string rawBody = Json{{"ops", Json::array({{{"patch", "timeline"}, {"id", f.timeline()},
                                                            {"expect", {{"updated_at", f.updatedAt()}}},
                                                            {"set", {{"schema_version", 1}, {"name", "old"}}}}})}}.dump();
    const auto wireError = rawWriteRefusal(f, rawBody);
    require(wireError.code == wire::ErrorCode::SchemaDowngrade &&
                wireError.data.is_object() &&
                wireError.data.value("current", 0) == 2 &&
                wireError.data.value("requested", 0) == 1 &&
                wireError.data.value("index", -1) == 0,
            "downgrade data: " + wireError.data.dump());
    close(client);
    finish(f);
}

void attachNotChecked() {
    const Fixture f = makeFixture("refusals-attach");
    auto client = connect(f.database);
    auto docs = documentsOf(client);
    // The daemon runs no attach check (daemon-native-store.md, "Removed from the
    // local daemon"): a reference to an asset of another owner is saved as it is.
    const std::string asset = "asset://" + f.users["2"]["assetId"].get<std::string>();
    const std::string body = Json{{"document", {{"tracks", Json::array({{{"id", "t1"}, {"name", asset}, {"type", "video"}, {"index", 0}, {"visible", true}, {"locked", false}}})},
                                                {"clips", Json::array()}, {"markers", Json::array()}}}}.dump();
    const auto saved = okValue(docs->save(request(f, f.updatedAt(), body)).wait(), "a save with a reference");
    require(!saved.replayed, "the save is stored");
    close(client);
    finish(f);
}

// A refusal before welcome: goodbye with flat error fields (Q8).
void helloRefusals() {
    const Fixture f = makeFixture("refusals-hello");
    auto client = connect(f.database);
    auto want = options(f.database);
    want.want = {"documents.later.v9"};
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
                                 {"attach-not-checked", attachNotChecked}, {"hello-refusals", helloRefusals}});
} catch (...) {
    return EXIT_FAILURE;
}
