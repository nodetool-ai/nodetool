// tst_daemon_rows_write (daemon.md section 12, row S7): the row writes of
// rows.write.v1 through the real nodetool-daemon. Run under ASan+UBSan.
#include "daemon_test.h"
#include <cstdlib>

using namespace dt;

namespace {

Reply write(Client& client, const std::string& method, const Json& body) {
    return okValue(client.call(method, Json::object(), bytes(body.dump())).wait(), method);
}

Json rowOf(const Reply& reply) { return Json::parse(text(reply.payload)); }

Result<Reply> getRow(Client& client, const std::string& kind, const std::string& id) {
    return client.call("rows.get", {{"kind", kind}, {"id", id}}).wait();
}

// rows.get answers null for a row that is missing.
bool missing(Client& client, const std::string& kind, const std::string& id) {
    const auto reply = getRow(client, kind, id);
    return reply.has_value() && text(reply.value().payload) == "null";
}

bool refused(const Result<Reply>& reply, Errc code) { return !reply && reply.error().code == code; }

Result<Reply> tryWrite(Client& client, const std::string& method, const Json& body) {
    return client.call(method, Json::object(), bytes(body.dump())).wait();
}

// A thread and its messages: the rows a chat with no server stores.
void threadsAndMessages() {
    const Fixture f = makeFixture("rows-write-chat");
    auto client = connect(f.database);
    auto reader = connect(f.database);
    auto other = connect(f.database, "2");
    require(client->supports(wire::capability::kRowsWrite), "the daemon advertises rows.write.v1");

    Watch watch;
    watch.attach(*reader, "thread", "");
    require(watch.waitCount(1), "the watcher got its first Resync");
    const std::size_t before = watch.events->size();

    const Json thread = rowOf(write(*client, "threads.create", {{"title", "Daemon chat"}}));
    const std::string threadId = thread.at("id").get<std::string>();
    require(thread.at("title") == "Daemon chat" && thread.at("user_id") == "1", "threads.create answers the stored row: " + thread.dump());
    require(waitFor([&] { watch.receiver->drain(); return watch.events->size() > before; }), "the thread write reached the change feed");
    const auto& event = watch.events->back();
    require(event.id == threadId && event.writerInstance == client->instanceId() && event.projectId == "personal:1",
            "the event names the thread, its project and the writing instance: " + watch.dump());

    // The row input may also be the request params.
    const Json first = rowOf(okValue(
        client->call("messages.create", {{"thread_id", threadId}, {"role", "user"}, {"content", "hello"}}).wait(), "messages.create"));
    const Json second = rowOf(write(*client, "messages.create",
                                    {{"thread_id", threadId}, {"role", "assistant"}, {"content", "hi"}, {"provider", "fake"}, {"model", "m"}}));
    require(first.at("thread_id") == threadId && second.at("role") == "assistant", "messages.create answers the stored rows");
    require(first.at("project_id") == "personal:1", "a message answers the project of its thread: " + first.dump());

    // A second connection reads what the first one wrote.
    const Json read = rowOf(okValue(getRow(*reader, "thread", threadId), "rows.get thread"));
    require(read.at("title") == "Daemon chat", "another connection reads the thread: " + read.dump());
    const Json listed = rowOf(okValue(
        reader->call("rows.list", {{"kind", "message"}, {"query", {{"thread_id", threadId}}}}).wait(), "rows.list message"));
    require(listed.at("messages").size() == 2, "another connection lists both messages: " + listed.dump());

    // A message for a thread of nobody is refused, and so is every write of another user.
    require(refused(tryWrite(*client, "messages.create", {{"thread_id", hex32()}, {"role", "user"}, {"content", "x"}}), Errc::NotFound),
            "a message for a missing thread is not_found");
    require(refused(tryWrite(*other, "threads.update", {{"id", threadId}, {"title", "Stolen"}}), Errc::NotFound),
            "another user cannot rename the thread");
    require(refused(tryWrite(*other, "threads.remove", {{"id", threadId}}), Errc::NotFound), "another user cannot remove the thread");
    require(refused(tryWrite(*client, "threads.create", Json::array()), Errc::Invalid), "a row input that is no object is refused");

    const Json renamed = rowOf(write(*client, "threads.update", {{"id", threadId}, {"title", "Renamed"}}));
    require(renamed.at("title") == "Renamed", "threads.update answers the renamed row");
    (void)write(*client, "threads.remove", {{"id", threadId}});
    require(missing(*reader, "thread", threadId), "the removed thread is gone");
    require(sqlText(f.database, "SELECT COUNT(*) FROM nodetool_messages WHERE thread_id = '" + threadId + "'") == "0",
            "threads.remove removes the messages of the thread");
    watch.subscription = {};
    close(other);
    close(reader);
    close(client);
    finish(f);
}

void workflows() {
    const Fixture f = makeFixture("rows-write-workflow");
    auto client = connect(f.database);
    auto other = connect(f.database, "2");
    const Json created = rowOf(write(*client, "workflows.create",
                                     {{"name", "Daemon workflow"}, {"graph", {{"nodes", Json::array()}, {"edges", Json::array()}}}}));
    const std::string id = created.at("id").get<std::string>();
    require(created.at("name") == "Daemon workflow", "workflows.create answers the stored row: " + created.dump());
    require(getRow(*client, "workflow", id).has_value(), "the workflow row reads back");
    require(client->call("documents.load", {{"kind", "workflow"}, {"id", id}}).wait().has_value(), "the workflow loads as a document");
    require(refused(tryWrite(*client, "workflows.create", {{"name", "No graph"}}), Errc::Invalid), "a create with no graph is refused");
    require(refused(tryWrite(*other, "workflows.remove", {{"id", id}}), Errc::NotFound), "another user cannot remove the workflow");
    (void)write(*client, "workflows.remove", {{"id", id}});
    require(missing(*client, "workflow", id), "the removed workflow is gone");
    require(refused(tryWrite(*client, "workflows.remove", {{"id", id}}), Errc::NotFound), "a second remove is not_found");
    close(other);
    close(client);
    finish(f);
}

void entities() {
    const Fixture f = makeFixture("rows-write-entity");
    auto client = connect(f.database);
    auto other = connect(f.database, "2");
    const std::string assetId = f.users.at("1").at("assetId").get<std::string>();
    const Json upsert = rowOf(write(*client, "entities.upsert",
                                    {{"kind", "prop"}, {"name", "Cube"}, {"descriptor", "a red cube"}, {"imageAssetId", assetId}}));
    require(upsert.at("created") == true && upsert.at("entity").at("id") == assetId, "entities.upsert marks the image: " + upsert.dump());
    const Json asset = rowOf(okValue(getRow(*client, "asset", assetId), "rows.get asset"));
    require(asset.at("metadata").at("nodetool_entity").at("name") == "Cube", "the asset row carries the marker: " + asset.dump());

    require(refused(tryWrite(*other, "entities.update", {{"id", assetId}, {"name", "Theirs"}}), Errc::NotFound),
            "another user cannot change the entity");
    require(refused(tryWrite(*client, "entities.upsert",
                            {{"kind", "vehicle"}, {"name", "Car"}, {"descriptor", "d"}, {"imageAssetId", assetId}}), Errc::Invalid),
            "an unknown entity kind is refused");
    const Json updated = rowOf(write(*client, "entities.update", {{"id", assetId}, {"descriptor", "a blue cube"}}));
    require(updated.at("descriptor") == "a blue cube" && updated.at("name") == "Cube", "entities.update answers the entity: " + updated.dump());

    (void)write(*client, "entities.remove", {{"id", assetId}});
    const Json after = rowOf(okValue(getRow(*client, "asset", assetId), "rows.get asset"));
    require(!after.at("metadata").is_object() || !after.at("metadata").contains("nodetool_entity"),
            "entities.remove keeps the asset and drops the marker: " + after.dump());
    require(refused(tryWrite(*client, "entities.remove", {{"id", assetId}}), Errc::NotFound), "a second remove is not_found");
    close(other);
    close(client);
    finish(f);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {
        {"threads-and-messages", threadsAndMessages},
        {"workflows", workflows},
        {"entities", entities},
    });
} catch (...) {
    return EXIT_FAILURE;
}
