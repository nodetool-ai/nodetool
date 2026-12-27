"""Exercise every exposed native registry command through two TCP clients."""
import socket
import sys
from contextlib import ExitStack
from itertools import count

from document_service import Client, clip, start


def fixture():
    return {
        "id": "registry", "fps": 25, "custom": {"untouched": True},
        "tracks": [{"id": "v", "type": "video", "index": 0, "name": "Video"},
                   {"id": "a", "type": "audio", "index": 1, "name": "Audio"},
                   {"id": "x", "type": "video", "index": 2, "name": "Extra"}],
        "clips": [
            clip("left", startMs=0, durationMs=2000, inPointMs=1000, outPointMs=3000),
            clip("right", startMs=2000, durationMs=2000, inPointMs=500, outPointMs=2500,
                 transitionIn={"type": "crossfade", "durationMs": 100}),
            clip("gap", startMs=6000, durationMs=2000, inPointMs=1000, outPointMs=3000),
            clip("audio", trackId="a", mediaType="audio", startMs=6000, durationMs=2000),
            clip("locked", trackId="x", startMs=12000, durationMs=2000, locked=True),
            clip("to-drop", startMs=6500, durationMs=800, inPointMs=300, outPointMs=1100),
        ],
        "markers": [{"id": "cue", "label": "Cue", "timeMs": 120},
                    {"id": "next-cue", "label": "Next", "timeMs": 240}],
    }


def row(document, key, row_id):
    return next(row for row in document[key] if row["id"] == row_id)


def clip_row(document, row_id):
    return row(document, "clips", row_id)


def track_row(document, row_id):
    return row(document, "tracks", row_id)


class TwoClients:
    def __init__(self, stack, endpoint):
        self.ui, self.agent = Client(stack, endpoint), Client(stack, endpoint)
        assert self.ui.snapshot == self.agent.snapshot
        self.ids = count(1)
        self.accepted = set()

    def read(self):
        for client in (self.ui, self.agent):
            client.send(op="read")
            assert client.receive() == {
                "type": "snapshot", "revision": client.revision, "document": client.document,
                "history": client.history,
            }
        assert self.ui.document == self.agent.document
        assert self.ui.history == self.agent.history
        return self.ui.document.copy()

    def commands(self):
        self.ui.send(op="commands")
        response = self.ui.receive()
        assert response["type"] == "commands" and response["revision"] == self.ui.revision
        names = response["commands"]
        assert names == sorted(set(names))
        return set(names)

    def send(self, op, **args):
        sender = self.ui if self.ui.revision % 2 == 0 else self.agent
        request = dict(op=op, expectedRevision=sender.revision,
                       mutationId=f"edit-{next(self.ids)}", **args)
        sender.send(**request)
        return request

    def changed(self, op="edit", **args):
        request = self.send(op, **args)
        sender = self.ui if self.ui.revision % 2 == 0 else self.agent
        peer = self.agent if sender is self.ui else self.ui
        event = sender.receive()
        assert event["type"] == "changed", (request, event)
        first = sender.update(event)
        assert first == peer.update(), (request, first)
        assert first["mutationId"] == request["mutationId"] and first["op"] == op
        if op == "edit":
            self.accepted.add(args["name"])
        return first, self.read()

    def check_edit(self, name, payload, **options):
        before = self.read()
        event, after = self.changed(name=name, payload=payload, **options)
        assert before != after, (name, event)
        assert self.changed("undo")[1] == before, name
        assert self.changed("redo")[1] == after, name
        assert self.changed("undo")[1] == before, name
        return event, after

    def refused(self, code, op="edit", failed_index=None, **args):
        before = self.read()
        sender = self.ui if self.ui.revision % 2 == 0 else self.agent
        request = self.send(op, **args)
        expected = {
            "type": "error", "code": code, "revision": self.ui.revision,
            "mutationId": request["mutationId"],
        }
        if failed_index is not None:
            expected["failedIndex"] = failed_index
        response = sender.receive()
        assert response == expected, (request, response, expected)
        assert self.read() == before


def test_registry(binary, client_type=TwoClients):
    with start(binary, fixture()) as endpoint, ExitStack() as stack:
        clients = client_type(stack, endpoint)
        advertised = clients.commands()
        assert advertised and "exportMarkersCsv" not in advertised
        for name, payload in {
            "splitClipAtTime": {"clipId": "left", "atMs": 1000},
            "splitSelectedAtPlayhead": {"selectedIds": ["right"], "timeMs": 3000},
            "moveClip": {"clipId": "right", "deltaMs": 600},
            "moveSelectedClips": {"selectedIds": ["left", "right"], "deltaMs": 400},
            "nudge": {"clipId": "right", "frames": 2},
            "trimClipStart": {"clipId": "right", "deltaMs": 300},
            "trimClipEnd": {"clipId": "right", "deltaMs": -300},
            "rippleTrimClipStart": {"clipId": "right", "deltaMs": 300,
                                    "untargetedTrackIds": [], "syncLockOffTrackIds": ["a"]},
            "rippleTrimClipEnd": {"clipId": "left", "deltaMs": -300},
            "rollClipEdge": {"clipId": "left", "edge": "end", "deltaMs": 300},
            "rateStretchClip": {"clipId": "left", "durationMs": 1500, "edge": "end"},
            "slideClip": {"clipId": "right", "deltaMs": 300},
            "slipClip": {"clipId": "left", "sourceDeltaMs": 300},
            "resolveDropAction": {"selectedIds": ["to-drop"], "mode": "overwrite"},
            "setClipTransition": {"clipId": "right", "mode": "wipe"},
            "setTransitionDuration": {"clipId": "right", "durationMs": 200},
            "removeTransition": {"clipId": "right"},
            "setTrackAutomationMode": {"trackId": "a", "mode": "touch"},
            "writeTrackAutomationPass": {"trackId": "a", "param": "volumeDb",
                                         "pass": {"startMs": 0, "endMs": 200, "samples": [
                                             {"timeMs": 0, "value": -12}, {"timeMs": 200, "value": -8},
                                         ]}},
            "frameHold.add": {"clipIds": ["left"], "atMs": 1000},
            "frameHold.options": {"clipIds": ["left"], "holdOn": "out"},
        }.items():
            clients.check_edit(name, payload)

        _, after = clients.check_edit("frameHold.insertSegment", {
            "clipId": "left", "atMs": 1000, "durationMs": 500, "syncLockOffTrackIds": ["a"],
        })
        assert clip_row(after, "audio")["startMs"] == 6000
        assert any(c.get("timeRemap") and c["durationMs"] == 500 for c in after["clips"])

        before_group = clients.read()
        _, grouped = clients.changed(name="groupClips", payload={"selectedIds": ["left", "right"]})
        group = next(c for c in grouped["clips"] if c["mediaType"] == "group")
        group_id = group["id"]
        assert clip_row(grouped, "left")["parentId"] == clip_row(grouped, "right")["parentId"] == group_id
        assert clients.changed("undo")[1] == before_group
        assert clients.changed("redo")[1] == grouped
        _, moved = clients.check_edit("moveClip", {"clipId": group_id, "deltaMs": 500})
        assert [clip_row(moved, key)["startMs"] for key in (group_id, "left", "right")] == [500, 500, 2500]
        for name in ("ungroupClips", "deleteSelected", "rippleDeleteSelected"):
            _, after = clients.check_edit(name, {"selectedIds": [group_id], "syncLockOffTrackIds": ["a"]})
            assert not any(c["id"] == group_id for c in after["clips"])
            assert "parentId" not in clip_row(after, "left")
        assert clients.changed("undo")[1] == before_group

        _, after = clients.check_edit("closeGapAt", {"trackId": "v", "timeMs": 5000,
                                                   "syncLockOffTrackIds": ["a"]})
        assert clip_row(after, "gap")["startMs"] == 4000
        assert clip_row(after, "audio")["startMs"] == 6000
        _, after = clients.check_edit("removeRange", {"startMs": 6500, "endMs": 7000,
                                                     "untargetedTrackIds": ["a", "x"]})
        assert clip_row(after, "audio") == clip_row(before_group, "audio")
        assert not any(c["id"] == "gap" for c in after["clips"])

        event, after = clients.check_edit("addTrack", {"type": "midi", "name": "Piano"})
        assert after["tracks"][-1]["name"] == "Piano" and after["tempo"]["bpm"] == 120
        assert event["metadata"] == {"set": {"tempo": after["tempo"]}, "unset": []}
        assert event["inserted"] == event["removed"] == []
        _, after = clients.check_edit("insertTrack", {"type": "video", "name": "First", "atIndex": 0})
        assert [track["index"] for track in after["tracks"]] == list(range(4))
        assert after["tracks"][0]["name"] == "First"
        _, after = clients.check_edit("duplicateTrack", {"trackId": "a"})
        copied = after["tracks"][2]
        assert copied["name"] == "Audio copy"
        assert any(c["trackId"] == copied["id"] and c["name"] == "audio" for c in after["clips"])
        event, after = clients.check_edit("removeTrack", {"trackId": "a"})
        assert event["tracks"]["removed"] == ["a", "x"]
        assert event["removed"] == ["audio"]
        assert len(after["tracks"]) == 2 and "mediaTracks" in after
        _, after = clients.check_edit("addTextOnTop", {"atMs": 9000, "durationMs": 500, "text": "Caption"})
        assert any(c["mediaType"] == "text" and c["durationMs"] == 500 for c in after["clips"])
        _, after = clients.check_edit("reorderTracks", {"orderedIds": ["x", "v", "a"]})
        assert [track["id"] for track in after["tracks"]] == ["x", "v", "a"]
        for name, field, value in (("Name", "name", "Renamed"), ("Height", "heightPx", 90),
                                   ("Visible", "visible", False), ("Locked", "locked", True),
                                   ("Muted", "muted", True), ("Solo", "solo", True)):
            event, after = clients.check_edit(f"setTrack{name}", {"trackId": "a", field: value})
            assert track_row(after, "a")[field] == value
            assert event["tracks"]["removed"] == ["a"] and event["inserted"] == event["removed"] == []

        for name, payload in {
            "addMarker": {"id": "legacy", "timeMs": 451, "label": "Legacy"},
            "deleteMarker": {"id": "cue"},
            "markers.add": {"id": "new", "timeMs": 500, "label": "New", "durationMs": 150},
            "markers.update": {"ids": ["cue", "next-cue"], "patch": {"color": "#ff0000"}},
            "markers.remove": {"ids": ["cue", "next-cue"]},
        }.items():
            event, after = clients.check_edit(name, payload)
            assert "markers" in event and after["clips"] == before_group["clips"]
            assert "tracks" not in event and "metadata" not in event
        clients.refused("unknown_command", name="exportMarkersCsv", payload={})
        clients.refused("invalid_payload", name="moveClip", payload=[])
        clients.refused("edit_refused", name="moveClip", payload={"clipId": "locked", "deltaMs": 500})
        clients.refused("edit_refused", name="addTrack", payload={"type": "bogus"})
        clients.refused("edit_refused", name="markers.add", payload={"id": "cue", "timeMs": 300, "label": "Duplicate"})
        clients.refused("edit_refused", name="removeRange", payload={"startMs": 1000, "endMs": 1000})
        assert clients.accepted | test_gesture_commands(binary, client_type) == advertised
        assert clients.commands() == advertised
        print(f"PASS: {len(advertised)} registry commands accepted, replayed through undo/redo and verified by both clients")


def test_gesture_commands(binary, client_type=TwoClients):
    doc = fixture()
    doc["tracks"].append({"id": "m", "type": "midi", "index": 3})
    note = {"id": "n", "pitch": 60, "startTick": 120, "durationTick": 120, "velocity": 100}
    doc["clips"].append(clip("midi", trackId="m", mediaType="midi", startMs=0, durationMs=2000, notes=[note]))
    doc["clips"][0]["currentAssetId"] = "source-a"
    doc["mediaTracks"] = [
        {"id": "removed-tracking", "clipId": "gap", "samples": []},
        {"id": "retained-tracking", "clipId": "left", "samples": []},
    ]
    doc["clips"][1]["trackBinding"] = {"trackId": "removed-tracking", "mode": "position"}
    with start(binary, doc) as endpoint, ExitStack() as stack:
        clients = client_type(stack, endpoint)
        clients.check_edit("keyframes.field", {"clipId": "left", "field": "perspective", "value": 500})
        clients.check_edit("keyframes.stopwatch", {"clipId": "left", "row": "rotation", "atMs": 0})
        clients.changed(name="keyframes.stopwatch", payload={"clipId": "left", "row": "rotation", "atMs": 0})
        clients.changed(name="keyframes.input", payload={"clipId": "left", "row": "rotation",
                           "input": 0, "value": 25, "atMs": 500})
        key = {"clipId": "left", "row": "rotation", "atMs": 500}
        keys = {"clipId": "left", "keys": [{"row": "rotation", "atMs": 500}]}
        for name, payload in {
            "keyframes.toggle": {**key, "atMs": 750},
            "keyframes.delete": key,
            "keyframes.key": {"clipId": "left", "rows": ["rotation"], "atMs": 750},
            "keyframes.move": {**key, "fromMs": 500, "toMs": 800},
            "keyframes.easing": {**key, "easing": "hold"},
            "keyframes.animations": {"clipId": "left", "animations": []},
            "keyframes.moveMany": {**keys, "deltaMs": 200},
            "keyframes.easingMany": {**keys, "easing": "hold"},
            "keyframes.deleteMany": keys,
            "keyframes.bypass": {"clipId": "left", "group": "motion", "enabled": False},
            "midi.setNotes": {"clipId": "midi", "notes": []},
            "midi.setControllers": {"clipId": "midi", "controllers": [{"kind": "cc", "cc": 1, "points": [{"tick": 100, "value": 64}]}]},
            "midi.setEvents": {"clipId": "midi", "notes": [], "controllers": []},
            "midi.moveNotes": {"clipId": "midi", "noteIds": ["n"], "deltaTick": 12, "deltaPitch": 1},
            "midi.resizeNotes": {"clipId": "midi", "noteIds": ["n"], "deltaTick": 12, "minTick": 1},
            "midi.setNoteVelocities": {"clipId": "midi", "notes": [{"id": "n", "velocity": 80}]},
            "midi.addNotes": {"clipId": "midi", "notes": [{**note, "id": "other"}]},
            "midi.removeNotes": {"clipId": "midi", "noteIds": ["n"]},
            "midi.patchNotes": {"clipId": "midi", "notes": [{**note, "velocity": 60}]},
            "paste": {"clips": [doc["clips"][0]], "atMs": 12000},
            "pasteInsert": {"clips": [doc["clips"][0]], "atMs": 12000},
            "pasteAttributes": {"selectedIds": ["left"], "groups": ["volume"], "source": {"id": "other", "volumeDb": -5}},
            "duplicate": {"selectedIds": ["left"], "mode": "overlap"},
            "duplicateWithGap": {"selectedIds": ["left"], "mode": "overlap"},
            "altDragCopy": {"clipId": "left", "deltaMs": 500, "mode": "overlap"},
        }.items():
            clients.check_edit(name, payload)
        observed = clip_row(clients.read(), "left")
        transcript = {"clipId": "left", "expectedClip": observed,
                      "words": [{"word": "Hello", "startMs": 0, "endMs": 180}]}
        _, captioned = clients.check_edit("assist.applyTranscription", transcript)
        assert clip_row(captioned, "left")["caption"]["words"] == transcript["words"]
        clients.changed(name="moveClip", payload={"clipId": "left", "deltaMs": 100})
        clients.refused("edit_refused", name="assist.applyTranscription", payload=transcript)
        clients.changed("undo")
        clients.refused("invalid_payload", name="paste", payload={"atMs": 1500})
        event, after = clients.check_edit("deleteSelected", {"selectedIds": ["gap"]})
        assert event["mediaTracks"] == {"removed": ["removed-tracking"], "inserted": []}
        assert after["mediaTracks"] == [doc["mediaTracks"][1]]
        assert "trackBinding" not in clip_row(after, "right")
        return clients.accepted


def test_order_and_marker_presence(binary):
    document = fixture()
    del document["markers"]
    document["tracks"] = [document["tracks"][2], *document["tracks"][:2]]
    with start(binary, document) as endpoint, ExitStack() as stack:
        clients = TwoClients(stack, endpoint)
        event, after = clients.check_edit("reorderTracks", {"orderedIds": ["v", "a", "x"]})
        assert event["tracks"] == {"removed": [], "inserted": [], "order": ["v", "a", "x"]}
        assert [track["id"] for track in after["tracks"]] == ["v", "a", "x"]
        assert "markers" not in clients.read()
        event, after = clients.check_edit("markers.add", {"id": "new", "timeMs": 500, "label": "New"})
        assert event["markers"]["present"] is True and after["markers"][0]["id"] == "new"
        assert "markers" not in clients.read()
        with socket.create_connection(("127.0.0.1", endpoint["port"]), 5) as peer:
            peer.sendall(b'{"op":"commands"}\n')
            assert peer.recv(1) == b""
        print("PASS: ordering-only delta, omitted marker collection, authenticated discovery")


def test_media_track_delta(binary):
    document = fixture()
    document["mediaTracks"] = [{
        "id": "motion", "clipId": "left", "sourceAssetId": "asset", "name": "face",
        "kind": "point", "sourceStartMs": 0, "sourceEndMs": 5000, "status": "ready",
        "samples": [{"tMs": 0, "x": 0.1, "y": 0.3}, {"tMs": 3000, "x": 0.4, "y": 0.6}],
    }]
    with start(binary, document) as endpoint, ExitStack() as stack:
        clients = TwoClients(stack, endpoint)
        event, after = clients.check_edit("removeRange", {
            "startMs": 400, "endMs": 1200, "untargetedTrackIds": ["a", "x"],
        })
        pieces = {item["clip"]["id"] for item in event["inserted"]}
        assert event["removed"] == ["left"] and len(pieces) == 2
        media = after["mediaTracks"]
        assert len(media) == len(pieces) == 2
        assert {track["clipId"] for track in media} == pieces
        assert event["mediaTracks"]["removed"] == ["motion"]
        assert [item["mediaTrack"] for item in event["mediaTracks"]["inserted"]] == media
        assert "mediaTracks" not in event.get("metadata", {}).get("set", {})
        assert clients.read()["mediaTracks"] == document["mediaTracks"]
        print("PASS: range edit sends only surviving tracking rows and undo restores the originals")


def test_concurrent_registry_mutations(binary):
    with start(binary, fixture()) as endpoint, ExitStack() as stack:
        clients = TwoClients(stack, endpoint)
        ui, agent = clients.ui, clients.agent
        original = clients.read()
        left = dict(op="edit", name="markers.add", payload={"id": "race", "timeMs": 42},
                    mutationId="marker", expectedRevision=0)
        right = dict(op="edit", name="setTrackName", payload={"trackId": "v", "name": "Race"},
                     mutationId="track", expectedRevision=0)
        ui.send(**left)
        agent.send(**right)
        committed = ui.update()
        assert agent.update() == committed
        winner = left if committed["mutationId"] == left["mutationId"] else right
        loser = agent if winner is left else ui
        assert loser.receive()["code"] == "revision_conflict"
        committed_doc = clients.read()
        reconnect = Client(stack, endpoint)
        assert reconnect.revision == 1 and reconnect.document == committed_doc
        reconnect.send(**winner)
        assert reconnect.receive() == {"type": "replay", "revision": 1, "mutationId": winner["mutationId"]}
        loser.send(**dict(winner, payload={}))
        assert loser.receive()["code"] == "mutation_id_reused"
        assert clients.changed("undo")[1] == original
        reconnect.update()
        assert reconnect.document == original
        assert clients.changed("redo")[1] == committed_doc
        reconnect.update()
        assert reconnect.document == committed_doc
        print("PASS: competing registry writes, reconnect-safe receipts, rejected mutation ID reuse")


def member(command, **payload):
    return {"name": command, "payload": payload}


def test_atomic_batch(binary):
    with start(binary, fixture()) as endpoint, ExitStack() as stack:
        clients = TwoClients(stack, endpoint)
        original = clients.read()
        edits = [member("markers.add", id="batch-marker", timeMs=300, label="Draft"),
                 member("markers.update", ids=["batch-marker"], patch={"label": "Final"}),
                 member("moveClip", clipId="left", deltaMs=500),
                 member("splitClipAtTime", clipId="left", atMs=2200)]
        label = "Move, cut and mark"
        event, after = clients.changed("edit_batch", edits=edits, label=label)
        assert event["revision"] == 1 and event["label"] == label
        assert event["history"] == {"canUndo": True, "canRedo": False, "undoText": label, "redoText": ""}
        assert event["removed"] == ["left"] and len(event["inserted"]) == 2
        pieces = [item["clip"] for item in event["inserted"]]
        assert [c["startMs"] for c in pieces] == [500, 2200]
        assert len({c["id"] for c in pieces}) == 2
        assert event["markers"]["removed"] == []
        assert [item["marker"]["label"] for item in event["markers"]["inserted"]] == ["Final"]
        assert row(after, "markers", "batch-marker")["label"] == "Final"

        retry = dict(op="edit_batch", edits=edits, label=label,
                     expectedRevision=0, mutationId=event["mutationId"])
        clients.agent.send(**retry)
        assert clients.agent.receive() == {
            "type": "replay", "revision": 1, "mutationId": retry["mutationId"],
        }
        clients.agent.send(**dict(retry, label="Another label"))
        assert clients.agent.receive()["code"] == "mutation_id_reused"
        assert clients.read() == after

        undo, restored = clients.changed("undo")
        assert restored == original and undo["label"] == label and undo["revision"] == 2
        assert undo["history"] == {"canUndo": False, "canRedo": True, "undoText": "", "redoText": label}
        with ExitStack() as reconnect_stack:
            reconnect = Client(reconnect_stack, endpoint)
            assert reconnect.revision == 2 and reconnect.document == original and reconnect.history == undo["history"]
        clients.refused("no_undo", op="undo")
        redo, restored = clients.changed("redo")
        assert restored == after and redo["label"] == label and redo["revision"] == 3
        assert redo["inserted"] == event["inserted"] and redo["history"] == event["history"]
        one, _ = clients.changed(name="moveClip", payload={"clipId": "right", "deltaMs": 40})
        assert "label" not in one
        assert "label" not in clients.changed("undo")[0]
        assert clients.changed("undo")[0]["label"] == label
        assert clients.read() == original
        print("PASS: dependent edits, one net broadcast, one labelled undo, exact redo and batch retry")


def test_batch_rollback_and_limits(binary):
    with start(binary, fixture()) as endpoint, ExitStack() as stack:
        clients = TwoClients(stack, endpoint)
        original = clients.read()
        _, previous = clients.changed(name="setTrackName", payload={"trackId": "a", "name": "History"})
        assert clients.changed("undo")[1] == original
        valid = member("moveClip", clipId="right", deltaMs=40)
        first = member("markers.add", id="discard", label="Discard", timeMs=400)
        for code, failing in (
            ("edit_refused", member("moveClip", clipId="locked", deltaMs=500)),
            ("edit_refused", member("addTrack", type="bogus")),
            ("edit_refused", member("setTrackName", trackId="v", name="Video")),
            ("unknown_command", member("unavailable")),
            ("unknown_command", member("edit_batch", edits=[valid])),
            ("unknown_command", member("undo")),
            ("invalid_payload", {"name": "moveClip", "payload": []}),
            ("invalid_batch_member", {"op": "undo"}),
        ):
            clients.refused(code, "edit_batch", failed_index=1, edits=[first, failing, valid])
        clients.refused("batch_no_change", "edit_batch", edits=[
            member("setTrackName", trackId="v", name="Temp"),
            member("setTrackName", trackId="v", name="Video"),
        ])
        for edits in ([], {}, [valid] * 33):
            clients.refused("invalid_batch", "edit_batch", edits=edits)
        for label in (42, "a" * 129):
            clients.refused("invalid_batch_label", "edit_batch", edits=[valid], label=label)
        assert clients.changed("redo")[1] == previous
        assert clients.changed("undo")[1] == original
        clients.refused("no_undo", op="undo")

        event, after = clients.changed("edit_batch", edits=[valid] * 20, label="a" * 128)
        assert event["label"] == "a" * 128
        assert event["removed"] == ["right"] and len(event["inserted"]) == 1
        assert clip_row(after, "right")["startMs"] == clip_row(original, "right")["startMs"] + 20 * 40
        assert clients.changed("undo")[1] == original
        oversized = Client(stack, endpoint)
        try:
            oversized.send(op="edit_batch", expectedRevision=oversized.revision, mutationId="oversized", edits=[
                member("markers.add", id="too-big", label="z" * (1024 * 1024), timeMs=500),
            ])
            assert oversized.stream.readline() == b""
        except (BrokenPipeError, ConnectionResetError):
            pass
        assert clients.read() == original
        print("PASS: failed batches preserve revision and redo, no-op declined, 20 edits fit, limits enforced")


def test_batch_conflict(binary):
    with start(binary, fixture()) as endpoint, ExitStack() as stack:
        clients = TwoClients(stack, endpoint)
        ui, agent = clients.ui, clients.agent
        batch = dict(op="edit_batch", mutationId="batch-race", expectedRevision=0, label="Race group",
                     edits=[member("markers.add", id="race", label="Race", timeMs=10),
                            member("setTrackName", trackId="v", name="Group")])
        single = dict(op="edit", mutationId="single-race", expectedRevision=0,
                      **member("setTrackName", trackId="a", name="Single"))
        ui.send(**batch)
        agent.send(**single)
        first = ui.update()
        assert agent.update() == first
        loser = ui if first["op"] == "edit" else agent
        assert loser.receive()["code"] == "revision_conflict"
        after_first = clients.read()
        if first["op"] == "edit":
            assert "race" not in {marker["id"] for marker in after_first["markers"]}
            assert track_row(after_first, "v")["name"] == "Video"
            ui.send(**dict(batch, expectedRevision=1))
            committed = ui.update()
            assert agent.update() == committed and committed["revision"] == 2
            after_batch = clients.read()
            assert clients.changed("undo")[1] == after_first
        else:
            assert track_row(after_first, "a")["name"] == "Audio"
            after_batch = after_first
        assert row(after_batch, "markers", "race")["label"] == "Race"
        assert track_row(after_batch, "v")["name"] == "Group"
        print("PASS: batch and single edit race yields one winner with atomic retry")


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run these checks without Python optimization")
    test_registry(sys.argv[1])
    test_order_and_marker_presence(sys.argv[1])
    test_media_track_delta(sys.argv[1])
    test_concurrent_registry_mutations(sys.argv[1])
    test_atomic_batch(sys.argv[1])
    test_batch_rollback_and_limits(sys.argv[1])
    test_batch_conflict(sys.argv[1])
