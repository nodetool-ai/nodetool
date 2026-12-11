// tst_daemon_backpressure (daemon.md section 12, 4.7): credits, cancel,
// deadlines, the outbound limits and the limit check at start.
#include "daemon_test.h"

using namespace dt;

namespace {

Json loadParams(const std::string& id) { return {{"kind", "timeline"}, {"id", id}}; }

void stalledReaderActiveWriter() {
    const Fixture f = makeFixture("bp-stalled");
    auto writer = connect(f.database);
    const std::size_t big = 2U << 20U;
    (void)okValue(save(*writer, f.timeline("1", 0), f.updatedAt("1", 0), "big", {}, Priority::Default, big), "big save");
    Raw stalled = Raw::open(f.database);
    for (int i = 0; i < 12; ++i) (void)stalled.request("documents.load", loadParams(f.timeline("1", 0)));
    require(waitFor([&] { return status(*writer).at("queuedBytes").get<std::uint64_t>() > big; }), "the stalled reader's queue fills");
    std::string base = f.updatedAt("1", 1);
    for (int i = 0; i < 5; ++i) {
        const auto started = Clock::now();
        base = updatedAtOf(okValue(save(*writer, f.timeline("1", 1), base, "w" + std::to_string(i)), "save beside a stalled reader"));
        require(Clock::now() - started < std::chrono::seconds(5), "the writer is not slowed by the stalled reader");
        (void)load(*writer, f.timeline("1", 1));
    }
    stalled.closeNow();
    require(waitFor([&] { const Json s = status(*writer); return s.at("connections").size() == 1 && s.at("queuedBytes").get<std::uint64_t>() < big; }),
            "the closed connection's queue is freed");
    close(writer);
    finish(f);
}

void cancelAtCreditLimit() {
    const Fixture f = makeFixture("bp-cancel");
    auto keeper = connect(f.database, "1", {"--max-requests", "2"});
    Raw holder = Raw::open(f.database);
    require(holder.welcome.limits.maxRequests == 2, "welcome carries the limit");
    (void)holder.call("test.holdAfterCommit", {{"ms", 1000}});
    const std::string heldMut = hex32();
    const auto held = holder.request("rows.write", {{"mutationId", heldMut}}, saveWriteBody(f.timeline("1", 0), f.updatedAt("1", 0), "held", heldMut));
    std::this_thread::sleep_for(milliseconds(150));
    Raw client = Raw::open(f.database);
    const std::string firstMut = hex32();
    const std::string secondMut = hex32();
    const auto first = client.request("rows.write", {{"mutationId", firstMut}}, saveWriteBody(f.timeline("1", 1), f.updatedAt("1", 1), "first", firstMut));
    const auto second = client.request("rows.write", {{"mutationId", secondMut}}, saveWriteBody(f.timeline("1", 1), f.updatedAt("1", 1), "second", secondMut));
    // Both credits are in use. `cancel` is not a request, so it passes.
    client.cancel(second);
    const auto cancelled = client.response(second);
    require(refusedWith(cancelled, wire::ErrorCode::Cancelled), "the queued request answers cancelled");
    // The cancelled id gave its credit back: one more request fits.
    const auto third = client.request("daemon.status");
    require(client.response(third).ok(), "a request fits after the cancel");
    require(client.response(first).ok(), "the first write was not cancelled");
    require(holder.response(held).ok(), "the held write settled");
    // A cancel of a write that runs does not interrupt it.
    (void)holder.call("test.holdAfterCommit", {{"ms", 400}});
    const std::string heldBase = Json::parse(text(load(*keeper, f.timeline("1", 0)).payload)).at("updatedAt");
    const std::string runMut = hex32();
    const auto running = holder.request("rows.write", {{"mutationId", runMut}}, saveWriteBody(f.timeline("1", 0), heldBase, "running", runMut));
    std::this_thread::sleep_for(milliseconds(100));
    holder.cancel(running);
    require(holder.response(running).ok(), "a running write is not interrupted by cancel");
    // A third open request is a transport violation (4.7).
    (void)holder.call("test.holdAfterCommit", {{"ms", 600}});
    const std::string again = Json::parse(text(load(*keeper, f.timeline("1", 0)).payload)).at("updatedAt");
    const std::string againMut = hex32();
    (void)holder.request("rows.write", {{"mutationId", againMut}}, saveWriteBody(f.timeline("1", 0), again, "again", againMut));
    std::this_thread::sleep_for(milliseconds(100));
    Raw greedy = Raw::open(f.database);
    for (int i = 0; i < 3; ++i) (void)greedy.request("documents.load", loadParams(f.timeline("1", 0)));
    bool goodbye = false;
    while (auto frame = greedy.read(milliseconds(5000))) {
        if (frame->type != wire::FrameType::Goodbye) continue;
        const auto bye = okValue(wire::parseGoodbye(frame->header), "goodbye");
        goodbye = bye.error && bye.error->code == wire::ErrorCode::Protocol;
    }
    require(goodbye && greedy.closed(), "a request above the credit closes the connection with goodbye {protocol}");
    close(keeper);
    finish(f);
}

void timedOutIdStaysCounted() {
    const Fixture f = makeFixture("bp-timeout");
    auto client = connect(f.database);
    Raw holder = Raw::open(f.database);
    (void)holder.call("test.holdAfterCommit", {{"ms", 1500}});
    const std::string heldMut = hex32();
    const auto held = holder.request("rows.write", {{"mutationId", heldMut}}, saveWriteBody(f.timeline("1", 0), f.updatedAt("1", 0), "held", heldMut));
    std::this_thread::sleep_for(milliseconds(150));
    const std::string lateMut = hex32();
    auto late = client->call("rows.write", {{"mutationId", lateMut}}, bytes(saveWriteBody(f.timeline("1", 1), f.updatedAt("1", 1), "late", lateMut)),
                             {Priority::Default, milliseconds(300)}).wait();
    require(!late && late.error().code == Errc::Timeout, "the client-side deadline ends the call with Timeout");
    require(client->stats().openIds == 1, "the timed-out id still holds its credit");
    require(holder.response(held).ok(), "the held write settled");
    require(waitFor([&] { return client->stats().openIds == 0; }), "the credit returns when the response arrives");
    // The daemon removed the queued write at the cancel that follows a timeout: the document did not change.
    require(Json::parse(text(load(*client, f.timeline("1", 1)).payload)).at("updatedAt") == f.updatedAt("1", 1), "the timed-out write did not run");
    close(client);
    finish(f);
}

void eightConnectionsGlobalCap() {
    const Fixture f = makeFixture("bp-global");
    const std::uint64_t cap = 4ULL << 20U;
    const std::size_t doc = 1U << 20U;
    auto keeper = connect(f.database, "1", {"--global-cap-bytes", std::to_string(cap), "--global-resume-bytes", std::to_string(3ULL << 20U),
                                             "--global-small-bytes", "65536",
                                             // The readers drain in turn, so the last one holds a queued payload for the whole run.
                                             // The stall rule (4.7) is not under test here: under TSan a 1 MB read takes about 2.5 s,
                                             // and the default 30 s limit closed the readers that waited their turn.
                                             "--stall-timeout-ms", "600000"});
    (void)okValue(save(*keeper, f.timeline(), f.updatedAt(), "big", {}, Priority::Default, doc), "big save");
    std::vector<Raw> readers;
    for (int i = 0; i < 8; ++i) readers.push_back(Raw::open(f.database));
    for (auto& reader : readers) for (int i = 0; i < 8; ++i) (void)reader.request("documents.load", loadParams(f.timeline()));
    require(waitFor([&] { return status(*keeper).at("queuedBytes").get<std::uint64_t>() >= cap / 2; }), "the queues fill");
    std::this_thread::sleep_for(milliseconds(1500));
    const Json held = status(*keeper);
    require(held.at("readsWaiting").get<int>() > 0, "reads wait while the global cap holds");
    // The stated overshoot: one payload for each connection whose own queue was below the small limit.
    const std::uint64_t bound = cap + 8ULL * (doc + 65536U);
    require(held.at("maxQueuedBytes").get<std::uint64_t>() <= bound,
            "queued bytes stay inside the cap plus the overshoot: " + std::to_string(held.at("maxQueuedBytes").get<std::uint64_t>()));
    for (auto& reader : readers) {
        int responses = 0;
        while (responses < 8) {
            const wire::Frame frame = need(reader.read(milliseconds(30000)), "every held read is answered after the readers drain");
            if (frame.type == wire::FrameType::Response) {
                require(okValue(wire::parseResponse(frame.header), "response").ok() && frame.payload.size() > doc, "a full payload");
                ++responses;
            }
        }
    }
    const Json after = status(*keeper);
    require(after.at("maxQueuedBytes").get<std::uint64_t>() <= bound, "the bound held for the whole run");
    close(keeper);
    finish(f);
}

void limitsRefusedAtStart() {
    const Fixture f = makeFixture("bp-limits", 0);
    const int bad = runProcess({NODETOOL_DAEMON_BIN, "serve", "--database", f.database.string(), "--max-payload-bytes", "8192",
                                "--max-inbound-bytes", "4096"});
    require(bad == 2, "maxInboundBytes below maxPayloadBytes is refused at start, exit " + std::to_string(bad));
    require(!lockHeld(f.dir), "the refused daemon holds no lock");
    // The same limits in a valid order start a daemon.
    auto client = connect(f.database, "1", {"--max-payload-bytes", "8192", "--max-inbound-bytes", "8192"});
    require(client->welcome().limits.maxPayloadBytes == 8192, "valid limits are served");
    auto tooLarge = client->call("rows.write", Json::object(), bytes(std::string(9000, ' '))).wait();
    require(!tooLarge && tooLarge.error().code == Errc::Invalid, "a payload above the limit fails in the client");
    close(client);
    finish(f);
}

} // namespace

int main(int argc, char** argv) try {
    return runTests(argc, argv, {{"stalled-reader-active-writer", stalledReaderActiveWriter}, {"cancel-at-credit-limit", cancelAtCreditLimit},
                                 {"timed-out-id-stays-counted", timedOutIdStaysCounted},
                                 {"eight-connections-global-cap", eightConnectionsGlobalCap},
                                 {"limits-refused-at-start", limitsRefusedAtStart}});
} catch (...) {
    return EXIT_FAILURE;
}
