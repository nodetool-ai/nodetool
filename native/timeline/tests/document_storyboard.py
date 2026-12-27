"""Black-box verification of storyboard edits against independently specified shot orders."""
from contextlib import ExitStack, contextmanager
from copy import deepcopy
import json
from pathlib import Path
import random
import subprocess
import sys
import tempfile

from document_service import Client


def fixture():
    shots = [
        dict(id=key, index=i, scene_id=scene, action="camera " + key,
             clip_versions=[{"asset_id": "take-" + key}], script_line_ids=["line-" + key],
             camera={"lens": "50mm"}, extension={"unknown": [1, False, None]})
        for i, (key, scene) in enumerate(zip("abcd", ["one", "one", "two", "two"]))
    ]
    return {"id": "board", "name": "Film", "document": {
        "shots": shots, "screenplay": {"shots": [{"id": "a", "action": "Original"}]}}}


def rows(board):
    return board.get("document", board)["shots"]


def expected(board, keys, scenes):
    result = deepcopy(board)
    by_id = {shot["id"]: shot for shot in rows(result)}
    rows(result)[:] = [by_id[key] for key in keys]
    for index, shot in enumerate(rows(result)):
        shot["index"] = index
        if shot["id"] in scenes:
            scene = scenes[shot["id"]]
            if scene:
                shot["scene_id"] = scene
            else:
                shot.pop("scene_id", None)
    return result


@contextmanager
def serve(binary, board, invalid=False):
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "storyboard.json"
        original = json.dumps(board).encode()
        path.write_bytes(original)
        cmd = [binary, "--storyboard", str(path)]
        if invalid:
            status = subprocess.run(cmd, capture_output=True, timeout=5)
            assert status.returncode > 0 and not status.stdout, status
            yield None
        else:
            with subprocess.Popen(cmd, stdout=subprocess.PIPE) as process:
                try:
                    yield json.loads(process.stdout.readline())
                finally:
                    process.terminate()
                    process.wait(timeout=5)
        assert path.read_bytes() == original


class BoardClient(Client):
    def apply_delta(self, event):
        assert event["type"] == "changed" and event["kind"] == "storyboard", event
        assert "document" not in event and "take-" not in json.dumps(event)
        assert (event["baseRevision"], event["revision"]) == (self.revision, self.revision + 1)
        shots = rows(self.document)
        by_id = {s["id"]: s for s in shots}
        delta = event["shots"]
        for item in delta.get("order", []):
            assert 0 <= item["at"] < len(shots)
            shots[item["at"]] = by_id[item["id"]]
        assert len({s["id"] for s in shots}) == len(by_id)
        for change in delta.get("fields", []):
            shot = by_id[change["id"]]
            values, removed = change.get("set", {}), change.get("unset", [])
            assert (set(values) | set(removed)) <= {"index", "scene_id"}
            for key in removed:
                del shot[key]
            shot.update(values)
        self.revision += 1
        self.history = event["history"]


def move(key, scene, pos):
    return dict(name="moveShot", payload=dict(shotId=key, sceneId=scene, position=pos))


def exercise(binary, board):
    with serve(binary, board) as endpoint, ExitStack() as stack:
        clients = [BoardClient(stack, endpoint) for _ in range(2)]
        a, b = clients
        assert a.snapshot == b.snapshot and a.document == board
        assert a.snapshot["kind"] == "storyboard"
        a.send(op="commands", format="canonical")
        catalogue = json.dumps(a.receive())
        assert "moveShot" in catalogue and "splitClip" not in catalogue

        def verify(target):
            for peer in clients:
                assert peer.document == target
                peer.send(op="read")
                snapshot = peer.receive()
                assert snapshot["document"] == target
                assert snapshot["revision"] == peer.revision and snapshot["history"] == peer.history

        def commit(peer, target, key, op="edit", **args):
            request = dict(op=op, mutationId=key, expectedRevision=peer.revision, **args)
            peer.send(**request)
            events = [c.receive() for c in clients]
            assert all(event == events[0] for event in events)
            for client in clients:
                client.apply_delta(events[0])
            verify(target)
            return request

        after = expected(board, "bcad", {"a": "two"})
        original = commit(a, after, "first", **move("a", "two", 1))
        b.send(**original)
        assert b.receive()["type"] == "replay"
        b.send(**dict(original, mutationId="stale"))
        assert b.receive()["code"] == "revision_conflict"
        verify(after)
        commit(b, board, "reverse", "undo")
        assert not a.history["canUndo"] and a.history["canRedo"]
        late = BoardClient(stack, endpoint)
        clients.append(late)
        assert late.history == a.history and late.document == board
        for i, bad in enumerate([move("missing", "one", 0), move("a", "one", 0.5),
                                 move("a", "two", True), move("a", None, 1),
                                 dict(name="moveShot", payload={"shotId": "a", "position": 0}),
                                 dict(name="splitClip", payload={})]):
            a.send(op="edit", mutationId=f"bad-{i}", expectedRevision=a.revision, **bad)
            assert a.receive()["type"] == "error"
        b.send(op="edit_batch", mutationId="rollback", expectedRevision=b.revision,
               edits=[move("a", "two", 1), move("missing", "one", 0)])
        err = b.receive()
        assert err["type"] == "error" and err["failedIndex"] == 1, err
        b.send(op="edit_batch", mutationId="cancel", expectedRevision=b.revision,
               edits=[move("a", "two", 1), move("a", "one", 0)])
        assert b.receive()["code"] == "batch_no_change"
        verify(board)
        commit(late, after, "restore", "redo")
        group = expected(board, "dbca", {"a": "two", "d": "one"})
        commit(b, group, "group", "edit_batch", edits=[move("d", "one", 0), move("a", "two", 0),
                                                      move("a", "two", 1)], label="Arrange")
        commit(a, after, "undo-group", "undo")
        commit(b, group, "redo-group", "redo")
        ungrouped = expected(group, "dbca", {"d": ""})
        commit(a, ungrouped, "detach", **move("d", "", 0))
        commit(b, group, "reattach", "undo")


def check_race(binary):
    # The editor may load a board that lacks ordinals. Undo must remove generated
    # indices as well as restoring the old order and the precise scene assignment.
    board = fixture()
    for shot in rows(board):
        del shot["index"]
    with serve(binary, board) as endpoint, ExitStack() as stack:
        peers = [BoardClient(stack, endpoint) for _ in range(2)]
        choices = {"left": expected(board, "bacd", {"a": "two"}),
                   "right": expected(board, "bcda", {"a": "two"})}
        for peer, key, pos in zip(peers, choices, [0, 2]):
            peer.send(op="edit", mutationId=key, expectedRevision=0, **move("a", "two", pos))
        frames = [peer.receive() for peer in peers]
        assert frames[0] == frames[1]
        winner = frames[0]["mutationId"]
        loser = peers[1] if winner == "left" else peers[0]
        assert loser.receive()["code"] == "revision_conflict"
        for peer, event in zip(peers, frames):
            peer.apply_delta(event)
            assert peer.document == choices[winner]
        loser.send(op="undo", mutationId="undo", expectedRevision=1)
        for peer in peers:
            peer.apply_delta(peer.receive())
            assert peer.document == board and not peer.history["canUndo"]


def check_sequence(binary):
    # A single scene isolates insertion semantics from grouping and index repair.
    rng = random.Random(127)
    sample = fixture()
    for shot in rows(sample):
        shot["scene_id"] = "one"
    with serve(binary, sample) as endpoint, ExitStack() as stack:
        peers = [BoardClient(stack, endpoint) for _ in range(2)]
        order = list("abcd")
        for i in range(64):
            source, destination = rng.sample(range(len(order)), 2)
            key = order.pop(source)
            order.insert(destination, key)
            peers[i % 2].send(op="edit", format="canonical", mutationId=str(i),
                              expectedRevision=i, **move(key, "one", destination))
            for peer in peers:
                peer.apply_delta(peer.receive())
                assert peer.document == expected(sample, order, {})
        for peer in peers:
            peer.send(op="read")
            assert peer.receive()["document"] == peer.document


if __name__ == "__main__":
    check_race(sys.argv[1])
    check_sequence(sys.argv[1])
    sample = fixture()
    exercise(sys.argv[1], sample)
    exercise(sys.argv[1], sample["document"])
    for bad in ["a", "", None]:
        broken = fixture()
        rows(broken)[1]["id"] = bad
        with serve(sys.argv[1], broken, invalid=True):
            pass
    print("PASS storyboard orders, field preservation, 3 clients, rollback, replay, stale edits and grouped history")
