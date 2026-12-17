// tst_daemon_feed (daemon.md section 12, 4.6): the change feed, its cursors,
// replay and the baseline after an overflow.
#include "daemon_test.h"

#include <algorithm>

using namespace dt;

namespace {

constexpr const char* kTimeline = "timeline";

void commitBetweenLoadAndWatch() {
    const Fixture f = makeFixture("feed-gap");
    auto a = connect(f.database);
    auto b = connect(f.database);
    auto stranger = connect(f.database, "2");
    (void)okValue(stranger->call("rows.list", {{"kind", "timeline"}}).wait(), "rows.list");  // remembers a cursor (4.6)
    Watch foreign;
    foreign.attach(*stranger, kTimeline, "");
    (void)load(*a, f.timeline());
    const Reply saved = okValue(save(*b, f.timeline(), f.updatedAt(), "gap"), "save");
    Watch watch;
    watch.attach(*a, kTimeline, f.timeline());
    require(watch.waitCount(1), "the commit between load and watch arrives");
    require(watch.settle() == 1 && watch.count(wire::Change::Updated) == 1, "exactly one Updated event");
    const auto& event = watch.events->front();
    require(event.id == f.timeline() && revisionOf(event) == updatedAtOf(saved), "the event carries the saved revision");
    require(event.writerInstance == b->instanceId(), "the event names the writer");
    require(foreign.settle() == 0, "another owner's watcher sees nothing: " + foreign.dump());
    // A watcher with no remembered cursor gets one Resync after the subscribe response.
    Watch blind;
    blind.attach(*b, kTimeline, f.timeline());
    require(blind.waitCount(1) && blind.settle() == 1 && blind.count(wire::Change::Resync) == 1, "no cursor gives one Resync");
    close(a); close(b); close(stranger);
    finish(f);
}

void twoLoadsKeepSmallerCursor() {
    const Fixture f = makeFixture("feed-two-loads");
    auto a = connect(f.database);
    auto b = connect(f.database);
    (void)load(*a, f.timeline());
    const Reply first = okValue(save(*b, f.timeline(), f.updatedAt(), "one"), "save");
    (void)load(*a, f.timeline());  // a larger cursor, which must not replace the first
    Watch watch;
    watch.attach(*a, kTimeline, f.timeline());
    require(watch.waitCount(1) && watch.settle() == 1, "the replay starts at the smaller cursor");
    require(revisionOf(watch.events->front()) == updatedAtOf(first), "the replayed event is the first save");
    close(a); close(b);
    finish(f);
}

void disconnectDuringReplay() {
    const Fixture f = makeFixture("feed-disconnect");
    auto a = connect(f.database);
    auto b = connect(f.database);
    (void)load(*a, f.timeline());
    std::string base = f.updatedAt();
    for (int i = 0; i < 3; ++i) base = updatedAtOf(okValue(save(*b, f.timeline(), base, "r" + std::to_string(i)), "save"));
    // The daemon closes the connection in place of the subscribe response, with the replay queued behind it.
    (void)okValue(a->call("test.dropNextReply", {{"method", "changes.subscribe"}}).wait(), "hook");
    Watch watch;
    watch.attach(*a, kTimeline, f.timeline());
    require(watch.waitCount(3), "all three events arrive after the reconnect, got " + std::to_string(watch.events->size()));
    require(watch.settle() == 3 && watch.count(wire::Change::Updated) == 3, "no event is lost and none is doubled");
    require(revisionOf(watch.events->back()) == base, "the last event is the last save");
    require(a->stats().connects == 2, "the client connected again");
    close(a); close(b);
    finish(f);
}

void baselineAfterOverflow() {
    const Fixture f = makeFixture("feed-overflow");
    auto writer = connect(f.database, "1", {"--event-queue", "4"});
    const std::size_t big = 2U << 20U;
    const Reply bigSave = okValue(save(*writer, f.timeline("1", 0), f.updatedAt("1", 0), "big", {}, Priority::Default, big), "big save");
    Raw stalled = Raw::open(f.database);
    const Json subscribed = stalled.call("changes.subscribe", {{"kinds", {"timeline"}}});
    const std::uint64_t sub = subscribed.at("sub").get<std::uint64_t>();
    // 24 MiB of responses that nobody reads: the connection's queue stays full.
    std::vector<std::uint64_t> loads;
    for (int i = 0; i < 12; ++i) loads.push_back(stalled.request("documents.load", {{"kind", "timeline"}, {"id", f.timeline("1", 0)}}));
    require(waitFor([&] { return status(*writer).at("queuedBytes").get<std::uint64_t>() > big; }), "the stalled reader's queue fills");
    std::string base = f.updatedAt("1", 1);
    for (int i = 0; i < 12; ++i) base = updatedAtOf(okValue(save(*writer, f.timeline("1", 1), base, "o" + std::to_string(i)), "save"));
    const std::uint64_t head = status(*writer).at("head").get<std::uint64_t>();
    // Now the reader reads everything.
    std::size_t responses = 0;
    std::size_t baselines = 0;
    std::size_t updates = 0;
    std::uint64_t lastSeq = 0;
    bool chained = true;
    while (responses < loads.size() || lastSeq < head) {
        const wire::Frame frame = need(stalled.read(milliseconds(20000)), "frames arrive after the stall");
        if (frame.type == wire::FrameType::Response) { ++responses; continue; }
        if (frame.type != wire::FrameType::Event) continue;
        const auto event = okValue(wire::parseEventFrame(frame.header), "event frame");
        require(event.sub == sub, "the event names the subscription");
        const wire::Change change = event.event.has_value() ? event.event->change : wire::Change::Created;
        const bool baseline = event.event.has_value() && change == wire::Change::Resync && event.event->id.empty();
        if (baseline) ++baselines;
        else if (event.prev != lastSeq && lastSeq != 0) chained = false;
        if (event.event.has_value() && change == wire::Change::Updated) ++updates;
        lastSeq = event.seq;
    }
    require(baselines >= 1, "one baseline resync follows the overflow");
    require(updates < 12, "the overflow dropped queued events, saw " + std::to_string(updates));
    require(chained && lastSeq == head, "the chain continues from the baseline to the head");
    (void)bigSave;
    close(writer);
    finish(f);
}

void twoWindowsOneProcess() {
    const Fixture f = makeFixture("feed-windows");
    auto client = connect(f.database);
    const std::string left = hex32();
    const std::string right = hex32();
    Watch leftWatch;
    Watch rightWatch;
    (void)load(*client, f.timeline());  // each window loads, then watches
    leftWatch.attach(*client, kTimeline, f.timeline());
    require(waitFor([&] { return status(*client).at("subscriptions").get<int>() == 1; }), "subscribed");
    (void)load(*client, f.timeline());
    rightWatch.attach(*client, kTimeline, f.timeline());
    Raw leftConn = Raw::open(f.database, "1", left);
    Raw rightConn = Raw::open(f.database, "1", right);
    const std::string mut1 = hex32();
    std::string body1;
    require(leftConn.response(leftConn.request("rows.write", {{"mutationId", mut1}}, saveWriteBody(f.timeline(), f.updatedAt(), "left", mut1)), nullptr, &body1).ok(), "left save");
    const std::string rev1 = Json::parse(body1).at("results").at(0).at("updated_at").get<std::string>();
    const std::string mut2 = hex32();
    require(rightConn.response(rightConn.request("rows.write", {{"mutationId", mut2}}, saveWriteBody(f.timeline(), rev1, "right", mut2))).ok(), "right save");
    for (Watch* watch : {&leftWatch, &rightWatch}) {
        require(watch->waitCount(2) && watch->settle() == 2, "each window sees both events: " + watch->dump());
        require(watch->events->at(0).writerInstance == left && watch->events->at(1).writerInstance == right,
                "each event names the window that wrote it");
    }
    require(status(*client).at("subscriptions").get<int>() == 1 && client->stats().subscriptions == 1, "both windows share one daemon subscription");
    close(client);
    finish(f);
}

void secondWatcherGetsOneResync() {
    const Fixture f = makeFixture("feed-second-watcher");
    auto a = connect(f.database);
    auto b = connect(f.database);
    (void)load(*a, f.timeline());
    Watch first;
    first.attach(*a, kTimeline, f.timeline());
    require(waitFor([&] { return status(*a).at("subscriptions").get<int>() == 1; }), "the first watcher subscribed");
    (void)load(*a, f.timeline());  // the second window loads here
    (void)okValue(save(*b, f.timeline(), f.updatedAt(), "between"), "save");
    require(first.waitCount(1), "the first watcher sees the commit");
    Watch second;
    second.attach(*a, kTimeline, f.timeline());
    require(second.waitCount(1) && second.settle() == 1 && second.count(wire::Change::Resync) == 1,
            "the second watcher, which loaded before the commit, gets one Resync");
    require(first.settle() == 1, "the first watcher gets no Resync: " + first.dump());
    // A watcher whose load is at the applied cursor joins in silence.
    (void)load(*a, f.timeline());
    Watch third;
    third.attach(*a, kTimeline, f.timeline());
    require(third.settle() == 0, "a watcher at the applied cursor gets nothing");
    require(status(*a).at("subscriptions").get<int>() == 1, "one daemon subscription for three watchers");
    close(a); close(b);
    finish(f);
}

void prevMismatchLeavesOneSubscription() {
    const Fixture f = makeFixture("feed-prev");
    auto a = connect(f.database);
    auto b = connect(f.database);
    (void)load(*a, f.timeline());
    Watch watch;
    watch.attach(*a, kTimeline, f.timeline());
    require(waitFor([&] { return status(*a).at("subscriptions").get<int>() == 1; }), "subscribed");
    (void)okValue(a->call("test.breakChain").wait(), "hook");
    (void)okValue(save(*b, f.timeline(), f.updatedAt(), "broken"), "save");
    require(watch.waitCount(1), "the event arrives through the replacement subscription");
    require(watch.settle() == 1 && watch.count(wire::Change::Updated) == 1, "the event arrives once: " + watch.dump());
    require(a->stats().resubscribes == 1, "the client replaced the subscription once");
    require(waitFor([&] { return status(*a).at("subscriptions").get<int>() == 1; }), "daemon.status counts one subscription");
    require(a->stats().subscriptions == 1, "the client holds one subscription");
    close(a); close(b);
    finish(f);
}

void rowsWatchAfterList() {
    const Fixture f = makeFixture("feed-rows");
    auto a = connect(f.database);
    auto b = connect(f.database);
    rows::RowGrants grants;
    grants.readRows = {rows::Kind::Timeline};
    auto table = openRows(a, grants);
    (void)okValue(table->list(rows::Kind::Timeline, "{}", Priority::Default).wait(), "Rows::list");
    auto receiver = std::make_shared<QueueReceiver>();
    auto events = std::make_shared<std::vector<rows::RowEvent>>();
    auto subscription = table->watch(rows::Kind::Timeline, receiver, [events](const rows::RowEvent& e) { events->push_back(e); });
    std::this_thread::sleep_for(milliseconds(300));
    receiver->drain();
    require(events->empty(), "Rows::watch after rows.list gets no Resync");
    (void)okValue(save(*b, f.timeline(), f.updatedAt(), "row"), "save");
    require(waitFor([&] { receiver->drain(); return !events->empty(); }), "the row event arrives");
    std::this_thread::sleep_for(milliseconds(300));
    receiver->drain();
    require(events->size() == 1 && events->front().event == rows::ChangeEvent::Updated && events->front().id == f.timeline(),
            "one Updated row event and no extra Resync");
    subscription = {};
    close(a); close(b);
    finish(f);
}

} // namespace

// G2: the `updated` event of a timeline rows.write carries the ops the write
// sent, so an open editor merges the change. A write with no ops, and a
// replay of a mutation id, emit no ops event.
void timelineSaveOps() {
    const Fixture f = makeFixture("feed-ops");
    auto writer = connect(f.database);
    auto reader = connect(f.database);
    require(writer->supports("store.generic.v1"), "store.generic.v1");
    (void)load(*reader, f.timeline());  // remembers a cursor (4.6), so the watch starts with no Resync
    Watch watch;
    watch.attach(*reader, kTimeline, f.timeline());
    const auto eventOf = [&](const std::string& updatedAt) -> std::optional<wire::ChangeEvent> {
        if (!waitFor([&] {
                watch.receiver->drain();
                return std::any_of(watch.events->begin(), watch.events->end(), [&](const wire::ChangeEvent& e) { return revisionOf(e) == updatedAt; });
            })) {
            return std::nullopt;
        }
        return *std::find_if(watch.events->begin(), watch.events->end(), [&](const wire::ChangeEvent& e) { return revisionOf(e) == updatedAt; });
    };
    const Json ops = Json::array({{{"tool", "add_marker"}, {"input", {{"timeMs", 0}, {"label", "take"}}}},
                                  {{"tool", "update_marker"}, {"input", {{"id", "m1"}}}}});
    const std::string mutation = hex32();
    const std::string withOpsBody = saveWriteBody(f.timeline(), f.updatedAt(), "with ops", mutation, 0, {}, ops);
    const Reply first = okValue(writer->call("rows.write", {{"mutationId", mutation}}, bytes(withOpsBody)).wait(), "save with ops");
    const auto withOps = eventOf(updatedAtOf(first));
    require(withOps && withOps->ops == ops, "the event of the save carries the ops: " + watch.dump());
    const Reply replay = okValue(writer->call("rows.write", {{"mutationId", mutation}}, bytes(withOpsBody)).wait(), "replay");
    require(replay.result.at("replayed").get<bool>() && updatedAtOf(replay) == updatedAtOf(first), "the replay answers the first revision");
    const Reply plain = okValue(save(*writer, f.timeline(), updatedAtOf(first), "no ops"), "save without ops");
    const auto withoutOps = eventOf(updatedAtOf(plain));
    require(withoutOps && !withoutOps->ops, "the event of a save without ops has none: " + watch.dump());
    const auto withOpsCount = std::count_if(watch.events->begin(), watch.events->end(), [](const wire::ChangeEvent& e) { return e.ops.has_value(); });
    require(withOpsCount == 1, "only the first event of the save with ops carries them: " + watch.dump());
    // Oversized event ops (exceeding 1 MiB event header bound) are refused before commit with TooLarge.
    const std::string hugeMut = hex32();
    const Json hugeOps = Json::array({{{"tool", "add_marker"}, {"input", {{"label", std::string(std::size_t{1200} * 1024U, 'x')}}}}});
    const auto hugeRefused = writer->call("rows.write", {{"mutationId", hugeMut}},
                                          bytes(saveWriteBody(f.timeline(), updatedAtOf(plain), "huge ops", hugeMut, 0, {}, hugeOps))).wait();
    require(!hugeRefused, "oversized event frame refused before commit");
    // Malformed event ops (non-array) are refused with Validation.
    Json badBody = Json::parse(saveWriteBody(f.timeline(), updatedAtOf(plain), "bad ops", hex32()));
    badBody["events"][0]["ops"] = "add_marker";
    const auto badRefused = writer->call("rows.write", Json::object(), bytes(badBody.dump())).wait();
    require(!badRefused && badRefused.error().code == Errc::Invalid, "non-array event ops are refused");
    close(reader);
    close(writer);
    finish(f);
}

int main(int argc, char** argv) try {
    return runTests(argc, argv, {{"commit-between-load-and-watch", commitBetweenLoadAndWatch},
                                 {"two-loads-keep-smaller-cursor", twoLoadsKeepSmallerCursor},
                                 {"disconnect-during-replay", disconnectDuringReplay},
                                 {"baseline-after-overflow", baselineAfterOverflow},
                                 {"two-windows-one-process", twoWindowsOneProcess},
                                 {"second-watcher-gets-one-resync", secondWatcherGetsOneResync},
                                 {"prev-mismatch-leaves-one-subscription", prevMismatchLeavesOneSubscription},
                                 {"rows-watch-after-list", rowsWatchAfterList},
                                 {"timeline-save-ops", timelineSaveOps}});
} catch (...) {
    return EXIT_FAILURE;
}
