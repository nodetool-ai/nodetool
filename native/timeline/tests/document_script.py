"""Check script deltas and shared history against two independent clients."""
from contextlib import ExitStack, contextmanager
from copy import deepcopy
import json
import socket
from pathlib import Path
import subprocess
import sys
import tempfile

from document_service import Client


def fixture():
    return {
        "id": "script", "updatedAt": "original-version",
        "document": {
            "setup": {"pace": "slow", "extension": [1, None]},
            "sections": [
                {"id": "a", "title": "Open", "opaque": {"preserve": True}, "lines": [
                    {"id": "line", "text": "Hello there", "speakerId": "actor",
                     "pauseAfterMs": 300, "direction": "whisper",
                     "takes": [{"id": "take", "assetId": "large-audio-asset"}],
                     "currentTakeId": "take"},
                ]},
                {"id": "b", "lines": [{"id": "empty", "text": "", "takes": []}]},
            ],
        },
    }


def content(script):
    return script.get("document", script)


@contextmanager
def serve(binary, script, invalid=False):
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "script.json"
        original = json.dumps(script).encode()
        path.write_bytes(original)
        args = [binary, "--script", str(path)]
        if invalid:
            status = subprocess.run(args, capture_output=True, timeout=5)
            assert status.returncode == 2 and not status.stdout, status
            yield None
        else:
            with subprocess.Popen(args, stdout=subprocess.PIPE) as process:
                try:
                    line = process.stdout.readline()
                    assert line, process.poll()
                    yield json.loads(line)
                finally:
                    process.terminate()
                    process.wait(timeout=5)
        assert path.read_bytes() == original


def apply_fields(rows, changes):
    for identifier in changes.get("removed", []):
        del rows[identifier]
    for field in changes.get("fields", []):
        identifier = field["id"]
        row = rows.setdefault(identifier, {"id": identifier})
        for key in field["unset"]:
            del row[key]
        row.update(field["set"])


class ScriptClient(Client):
    def apply_delta(self, event):
        assert event["type"] == "changed" and event["kind"] == "script", event
        assert "document" not in event and "setup" not in event
        assert (event["baseRevision"], event["revision"]) == (self.revision, self.revision + 1)

        document = content(self.document)
        sections = {section["id"]: section for section in document["sections"]}
        line_ids = {key: [line["id"] for line in row["lines"]] for key, row in sections.items()}
        lines = {line["id"]: line for row in sections.values() for line in row.pop("lines")}
        apply_fields(sections, event.get("sections", {}))
        apply_fields(lines, event.get("lines", {}))
        for order in event.get("lineOrder", []):
            line_ids[order["sectionId"]] = order["ids"]
        assert sorted(lines) == sorted(key for section in sections for key in line_ids[section])
        for key, row in sections.items():
            row["lines"] = [lines[line] for line in line_ids[key]]
        document["sections"] = [sections[key] for key in event.get("sections", {}).get("order", sections)]
        if "cast" in event:
            delta = event["cast"]
            if delta.get("present") is False:
                del document["cast"]
            else:
                cast = {row["id"]: row for row in document.get("cast", [])}
                apply_fields(cast, delta)
                document["cast"] = [cast[key] for key in delta.get("order", cast)]
        self.revision += 1
        self.history = event["history"]


def edit(command, **payload):
    return dict(name=command, payload=payload)


def exercise(binary, script):
    with serve(binary, script) as endpoint, ExitStack() as stack:
        peers = [ScriptClient(stack, endpoint), ScriptClient(stack, endpoint)]
        a, b = peers
        assert a.snapshot == b.snapshot
        assert a.snapshot["kind"] == "script" and a.document == script
        a.send(op="commands", format="canonical")
        catalogue = a.receive()
        assert len(catalogue["commands"]) == 14
        assert set(catalogue["commands"]) == set(catalogue["contracts"])

        def verify(target):
            for peer in peers:
                assert peer.document == target
                peer.send(op="read")
                snapshot = peer.receive()
                assert snapshot["document"] == target
                assert snapshot["revision"] == peer.revision and snapshot["history"] == peer.history

        def commit(peer, target, key, op="edit", **args):
            request = dict(op=op, mutationId=key, expectedRevision=peer.revision, **args)
            peer.send(**request)
            event = a.receive()
            assert all(other.receive() == event for other in peers[1:])
            for client in peers:
                client.apply_delta(event)
            verify(target)
            return request, event

        edited = deepcopy(script)
        content(edited)["sections"][0]["lines"][0]["text"] = "Read slowly"
        original, event = commit(a, edited, "write", **edit("patchScriptLineText", lineId="line", text="Read slowly"))
        assert event["lines"] == {"fields": [{"id": "line", "set": {"text": "Read slowly"}, "unset": []}]}
        assert "sections" not in event and "lineOrder" not in event

        b.send(**original)
        assert b.receive()["type"] == "replay"
        b.send(**dict(original, mutationId="stale"))
        assert b.receive()["code"] == "revision_conflict"

        for i, (code, command) in enumerate([
            ("invalid_payload", edit("patchScriptLineText", lineId="line", text=None)),
            ("invalid_payload", edit("stepScriptLine", lineId="line", delta=True)),
            ("invalid_payload", edit("moveScriptLine", lineId="line", targetSectionId="b")),
            ("invalid_payload", edit("insertScriptLine", sectionId="a", index=0.25)),
            ("invalid_payload", edit("insertScriptLine", sectionId="a", index=1, anchorLineId="line", placement="above")),
            ("invalid_payload", edit("addScriptSection", sectionId="   ")),
            ("invalid_payload", edit("addScriptLine", unknown="value")),
            ("edit_refused", edit("removeScriptLine", lineId="absent")),
            ("edit_refused", edit("addScriptLine", lineId="line")),
            ("unknown_command", edit("moveShot", shotId="line")),
        ]):
            a.send(op="edit", mutationId=f"bad-{i}", expectedRevision=a.revision, **command)
            assert a.receive()["code"] == code

        first = edit("addScriptSpeaker", speakerId="narrator", name="Narrator", lineId="line")
        b.send(op="edit_batch", mutationId="rollback", expectedRevision=b.revision,
               edits=[first, edit("removeScriptSection", sectionId="absent")])
        error = b.receive()
        assert error["code"] == "edit_refused" and error["failedIndex"] == 1
        b.send(op="edit_batch", mutationId="cancel", expectedRevision=b.revision, edits=[
            edit("patchScriptLineText", lineId="line", text="Temporary"),
            edit("patchScriptLineText", lineId="line", text="Read slowly"),
        ])
        assert b.receive()["code"] == "batch_no_change"
        verify(edited)

        moved = deepcopy(edited)
        sections = content(moved)["sections"]
        sections[1]["lines"].insert(0, sections[0]["lines"].pop())
        _, event = commit(a, moved, "move", **edit("moveScriptLine", lineId="line", targetSectionId="b", beforeLineId="empty"))
        assert event["lineOrder"] == [{"sectionId": "a", "ids": []}, {"sectionId": "b", "ids": ["line", "empty"]}]
        assert "lines" not in event and "large-audio-asset" not in json.dumps(event)

        changed = deepcopy(moved)
        document = content(changed)
        document["cast"] = [{"id": "narrator", "name": "Narrator", "voice": None}]
        document["sections"][1]["lines"][0]["speakerId"] = "narrator"
        document["sections"][1]["lines"].pop(1)
        document["sections"].append({"id": "new", "title": "End", "lines": [{"id": "final", "text": "", "takes": []}]})
        _, event = commit(b, changed, "group", "edit_batch", format="canonical", label="Finish reading", edits=[
            first, edit("removeEmptyScriptLine", lineId="empty"),
            edit("addScriptSection", sectionId="new", lineId="final"),
            edit("setScriptSectionTitle", sectionId="new", title="End"),
        ])
        assert event["label"] == "Finish reading"
        _, event = commit(a, moved, "undo-group", "undo")
        assert event["cast"]["present"] is False
        assert event["label"] == "Finish reading" and a.history["redoText"] == "Finish reading"
        late = ScriptClient(stack, endpoint)
        peers.append(late)
        assert late.document == moved and late.history == a.history
        commit(late, changed, "redo-group", "redo")
        commit(b, moved, "undo-again", "undo")
        commit(a, edited, "undo-move", "undo")
        commit(b, script, "undo-write", "undo")
        assert not a.history["canUndo"] and a.history["canRedo"]


def exercise_remaining_commands(binary):
    script = fixture()
    with serve(binary, script) as endpoint, ExitStack() as stack:
        peer = ScriptClient(stack, endpoint)

        def run(command, **payload):
            peer.send(op="edit", mutationId=str(peer.revision), expectedRevision=peer.revision, **edit(command, **payload))
            peer.apply_delta(peer.receive())
            peer.send(op="read")
            assert peer.receive()["document"] == peer.document
            return content(peer.document)

        run("addScriptLine", lineId="appended")
        run("insertScriptLine", anchorLineId="line", placement="above", lineId="inserted")
        doc = run("duplicateScriptLine", lineId="line", newLineId="duplicate")
        assert [row["id"] for row in doc["sections"][0]["lines"]] == ["inserted", "line", "duplicate"]
        assert doc["sections"][0]["lines"][2]["takes"] == []
        doc = run("splitScriptLine", lineId="line", before="Hello", after="there", newLineId="tail")
        _, head, tail, _ = doc["sections"][0]["lines"]
        assert head["text"] == "Hello" and head["currentTakeId"] == "take" and "pauseAfterMs" not in head
        assert tail["text"] == "there" and tail["takes"] == [] and tail["pauseAfterMs"] == 300
        doc = run("stepScriptLine", lineId="duplicate", delta=1)
        assert [row["id"] for row in doc["sections"][1]["lines"]] == ["duplicate", "empty", "appended"]
        run("removeScriptLine", lineId="duplicate")
        run("addScriptSpeaker", speakerId="speaker", name="Reader", lineId="tail")
        doc = run("removeScriptSpeaker", speakerId="speaker")
        assert doc["cast"] == [] and doc["sections"][0]["lines"][-1]["speakerId"] is None
        doc = run("removeScriptSection", sectionId="b")
        assert [section["id"] for section in doc["sections"]] == ["a"]

        doc = run("addScriptLine")
        generated = deepcopy(doc["sections"][0]["lines"][-1])
        assert generated["id"] and generated["text"] == ""
        for op in ("undo", "redo"):
            peer.send(op=op, mutationId=op, expectedRevision=peer.revision)
            peer.apply_delta(peer.receive())
            lines = content(peer.document)["sections"][0]["lines"]
            assert (generated in lines) == (op == "redo")


def check_framing(binary):
    with serve(binary, fixture()) as endpoint:
        address = ("127.0.0.1", endpoint["port"])
        with socket.create_connection(address, 5) as sock:
            # Even a correct token cannot authenticate an oversized opening frame.
            opener = dict(op="open", token=endpoint["token"], padding="x" * 4096)
            sock.sendall(json.dumps(opener).encode() + b"\n")
            try:
                assert sock.recv(1) == b""
            except ConnectionResetError:
                pass
        with socket.create_connection(address, 5) as sock, sock.makefile("rb") as stream:
            opener = dict(op="open", token=endpoint["token"])
            # The next frame is already in transit when authentication raises the limit.
            text = "read " * 2000
            request = dict(op="edit", mutationId="pipeline", expectedRevision=0,
                           **edit("patchScriptLineText", lineId="line", text=text))
            payload = b"".join(json.dumps(frame).encode() + b"\n" for frame in (opener, request))
            sock.sendall(payload)
            assert json.loads(stream.readline())["type"] == "snapshot"
            event = json.loads(stream.readline())
            assert event["type"] == "changed" and event["lines"]["fields"][0]["set"] == {"text": text}


if __name__ == "__main__":
    service = sys.argv[1]
    sample = fixture()
    exercise(service, sample)
    exercise(service, sample["document"])
    exercise_remaining_commands(service)
    check_framing(service)
    for invalid in ("line", "", None):
        sample = fixture()
        content(sample)["sections"][1]["lines"][0]["id"] = invalid
        with serve(service, sample, invalid=True):
            pass
    print("PASS script command dispatch, compact deltas, multiple clients, rollback, replay, and grouped history")
