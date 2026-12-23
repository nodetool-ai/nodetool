"""Independent temporal postconditions and deterministic multi-client history traces."""
from contextlib import ExitStack
from copy import deepcopy
from random import Random
import sys

from document_registry import TwoClients
from document_service import Client, clip, start


def timeline():
    return {
        "id": "test-history", "fps": 25, "custom": {"untouched": 17},
        "tracks": [{"id": "v", "type": "video"}, {"id": "a", "type": "audio"}],
        "clips": [clip("c", startMs=1000, durationMs=5000, inPointMs=200, outPointMs=5200),
                  clip("outside", startMs=20000, locked=True)],
    }


def split_properties(binary):
    # At unit playback speed an interior cut must partition both time axes.
    # No production split, projection or serialization helper computes expectations.
    rng = Random(45812)
    times = [1001, 5999] + rng.sample(range(1002, 5999), 30)
    for linked in (False, True):
        doc = timeline()
        if linked:
            doc["clips"][0]["linkId"] = "pair"
            doc["clips"].append(clip("sound", mediaType="audio", trackId="a", startMs=1000,
                                     durationMs=5000, inPointMs=900, outPointMs=5900, linkId="pair"))
        with start(binary, doc) as ep, ExitStack() as stack:
            peers = TwoClients(stack, ep)
            before = deepcopy(peers.read())
            def split(at):
                return dict(format="canonical", name="splitClips",
                            payload=dict(scope="clip", clipId="c", atMs=at))
            for invalid in (999, 1000, 6000, 6001):
                peers.refused("edit_refused", **split(invalid))
            for at in times:
                _, after = peers.check_edit(**split(at))
                assert {k:v for k,v in before.items() if k != "clips"} == {
                    k:v for k,v in after.items() if k != "clips"}
                ids = [row["id"] for row in after["clips"]]
                assert len(ids) == len(set(ids)) == (5 if linked else 3)
                assert [c for c in after["clips"] if c["id"] == "outside"] == [before["clips"][1]]
                pairs = []
                for item in before["clips"]:
                    if item["id"] == "outside":
                        continue
                    a, b = sorted((c for c in after["clips"] if c["trackId"] == item["trackId"]
                                   and c["id"] != "outside"), key=lambda c: c["startMs"])
                    assert a["startMs"] == item["startMs"]
                    assert a["startMs"] + a["durationMs"] == at == b["startMs"]
                    assert b["startMs"] + b["durationMs"] == item["startMs"] + item["durationMs"]
                    assert a["inPointMs"] == item["inPointMs"] and b["outPointMs"] == item["outPointMs"]
                    assert a["outPointMs"] == b["inPointMs"] == item["inPointMs"] + at - item["startMs"]
                    pairs.append((a.get("linkId"), b.get("linkId")))
                if linked:
                    assert pairs[0] == pairs[1] and all(pairs[0]) and pairs[0][0] != pairs[0][1]
    print("PASS 64 split postconditions for timeline and source ranges, linked A/V and 8 boundary refusals")


def history_trace(binary, seed, length=128):
    # Use one timeline as the fixture for service-level invariants. The reference
    # state is a position and two Python lists, independent of the service deltas.
    rng = Random(seed)
    with start(binary, timeline()) as endpoint, ExitStack() as stack:
        peers = [Client(stack, endpoint) for _ in range(3)]
        initial = deepcopy(peers[0].document)
        pos, revision = 1000, 0
        past, future = [], []
        receipt = None
        for step in range(length):
            writer = peers[step % len(peers)]
            kind = rng.choice(["edit", "edit", "edit", "batch", "undo", "redo", "stale", "retry", "fail"])
            if not receipt:
                kind = "edit"
            delta = rng.choice([12, 31, 40, 100, -15, -20])
            if pos + delta < 10:
                delta = 80
            req = dict(op=kind, mutationId=f"case-{seed}-{step}", expectedRevision=revision)
            refusal = None
            member = dict(name="moveClips", payload=dict(clipId="c", deltaMs=delta))
            if kind == "edit":
                req.update(format="canonical", **member)
            elif kind in ("batch", "fail"):
                second = "c" if kind == "batch" else "outside"
                req.update(op="edit_batch", format="canonical", edits=[
                    member, dict(name="moveClips", payload=dict(clipId=second, deltaMs=50))])
                delta += 50
                if kind == "fail":
                    refusal = "edit_refused"
            elif kind == "undo" and not past:
                refusal = "no_undo"
            elif kind == "redo" and not future:
                refusal = "no_redo"
            elif kind == "stale":
                req.update(op="edit", format="canonical", expectedRevision=revision-1, **member)
                refusal = "revision_conflict"
            elif kind == "retry":
                req = receipt
            writer.send(**req)
            message = writer.receive()
            context = (seed, step, kind)
            if kind == "retry":
                assert message == dict(type="replay", mutationId=req["mutationId"], revision=revision), context
            elif refusal:
                assert message["type"] == "error" and message["code"] == refusal, (context, message)
                assert message["revision"] == revision and message["mutationId"] == req["mutationId"], context
                if kind == "fail":
                    assert message["failedIndex"] == 1, context
            else:
                assert message["type"] == "changed" and message["mutationId"] == req["mutationId"], (context,message)
                receipt = req
                revision += 1
                if kind == "undo":
                    future.append(pos)
                    pos = past.pop()
                elif kind == "redo":
                    past.append(pos)
                    pos = future.pop()
                else:
                    past.append(pos)
                    past = past[-64:]
                    pos += delta
                    future.clear()
                for peer in peers:
                    assert peer.update(message if peer is writer else None) == message, context
            expected = deepcopy(initial)
            expected["clips"][0]["startMs"] = pos
            for peer in peers:
                assert peer.revision == revision and peer.document == expected, context
                assert peer.history["canUndo"] == bool(past) and peer.history["canRedo"] == bool(future), context
            reader = peers[(step+1) % len(peers)]
            reader.send(op="read")
            assert reader.receive() == dict(type="snapshot", document=expected, revision=revision,
                                            history=reader.history), context
            if step % 32 == 31:
                with ExitStack() as joining:
                    late = Client(joining, endpoint)
                    assert (late.document, late.revision, late.history) == (expected, revision, reader.history), context
        print(f"PASS seed {seed}, {length} actions, {revision} revisions, three clients and fresh joins")


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run these checks without Python optimization")
    split_properties(sys.argv[1])
    for seed in (1, 42, 775, 20261223):
        history_trace(sys.argv[1], seed)
