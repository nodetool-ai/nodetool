"""Exercise the actual service's recoverable drafts and explicit saves."""
import json
import os
import subprocess
import sys
import tempfile
from contextlib import ExitStack, contextmanager
from pathlib import Path

from document_registry import fixture as registry_fixture, track_row
from document_script import fixture as script_fixture
from document_service import Client, fixture
from document_storyboard import fixture as storyboard_fixture


@contextmanager
def start(binary, seed, state, *options):
    with subprocess.Popen(
        [binary, "--state", str(state), *options, str(seed)], stdout=subprocess.PIPE
    ) as process:
        try:
            line = process.stdout.readline()
            assert line, process.poll()
            endpoint = json.loads(line)
            assert endpoint["persistent"] and endpoint["protocolVersion"] == 2
            yield endpoint
        finally:
            # SIGKILL on POSIX. No service shutdown handler can flush these edits.
            process.kill()
            process.wait(timeout=5)


def assert_open_fails(binary, seed, state):
    failed = subprocess.run(
        [binary, "--state", str(state), str(seed)], capture_output=True, timeout=5
    )
    assert failed.returncode == 2 and not failed.stdout, failed


def test(binary):
    with tempfile.TemporaryDirectory() as tmp:
        seed, state = Path(tmp) / "timeline.json", Path(tmp) / "checkpoint.json"
        original = json.dumps(fixture())
        seed.write_text(original, encoding="utf-8")
        assert_open_fails(binary, seed, seed)
        if os.name == "posix":
            alias = seed.with_suffix(".alias")
            os.link(seed, alias)
            assert_open_fails(binary, seed, alias)
            alias.unlink()
        cut = dict(op="split_clip", clipId="c", atMs=2000, expectedRevision=0, mutationId="cut")
        with start(binary, seed, state) as endpoint, ExitStack() as stack:
            editor, agent = Client(stack, endpoint), Client(stack, endpoint)
            assert editor.snapshot["revision"] == editor.snapshot["savedRevision"] == 0
            assert_open_fails(binary, seed, state)
            editor.send(**cut)
            first, second = editor.update(), agent.update()
            assert first == second and first["savedRevision"] == 0
            if os.name == "posix":
                assert state.stat().st_mode & 0o077 == 0
            cut_document = editor.document.copy()
            cut_ids = [row["id"] for row in editor.rows]
            assert len(set(cut_ids)) == len(fixture()["clips"]) + 1
            editor.send(op="read_saved")
            assert editor.receive()["revision"] == 0

        # A recovered draft is visible to both clients, including the allocated split IDs.
        with start(binary, seed, state) as endpoint, ExitStack() as stack:
            editor, agent = Client(stack, endpoint), Client(stack, endpoint)
            assert editor.snapshot == agent.snapshot
            assert editor.revision == 1 and editor.snapshot["savedRevision"] == 0
            assert editor.document == cut_document
            agent.send(**cut)
            assert agent.receive()["type"] == "replay"
            agent.send(op="save", expectedRevision=0, expectedSavedRevision=0, mutationId="stale")
            assert agent.receive()["code"] == "revision_conflict"
            editor.send(op="save", expectedRevision=1, expectedSavedRevision=0, mutationId="save-editor")
            agent.send(op="save", expectedRevision=1, expectedSavedRevision=0, mutationId="save-agent")
            first, second = editor.receive(), agent.receive()
            assert first == second and first["type"] == "saved" and first["savedRevision"] == 1
            winner = first["mutationId"]
            loser = editor if winner == "save-agent" else agent
            assert loser.receive()["code"] == "saved_revision_conflict"
            editor.send(op="undo", expectedRevision=1, mutationId="undo")
            assert editor.update()["savedRevision"] == agent.update()["savedRevision"] == 1
            assert [row["id"] for row in editor.rows] == [row["id"] for row in fixture()["clips"]]

        with start(binary, seed, state) as endpoint, ExitStack() as stack:
            editor, agent = Client(stack, endpoint), Client(stack, endpoint)
            assert editor.snapshot == agent.snapshot
            assert editor.revision == 2 and editor.snapshot["savedRevision"] == 1
            agent.send(op="save", expectedRevision=1, expectedSavedRevision=0, mutationId=winner)
            assert agent.receive()["type"] == "save_replay"
            agent.send(op="read_saved")
            assert agent.receive() == dict(type="saved_snapshot", revision=1, document=cut_document)
            editor.send(op="redo", expectedRevision=2, mutationId="redo")
            assert editor.update() == agent.update()
            assert [row["id"] for row in editor.rows] == cut_ids
            assert editor.document == cut_document

            backup = state.with_suffix(".backup")
            state.rename(backup)
            state.mkdir()
            editor.send(op="undo", expectedRevision=3, mutationId="retry")
            try:
                error = editor.receive()
                assert error["code"] == "checkpoint_write_failed" and error["revision"] == 3
                editor.send(op="read")
                snapshot = editor.receive()
                assert snapshot["revision"] == 3 and snapshot["document"] == cut_document
            finally:
                state.rmdir()
                backup.rename(state)
            editor.send(op="undo", expectedRevision=3, mutationId="retry")
            assert editor.update() == agent.update()

        assert seed.read_text(encoding="utf-8") == original
        seed.write_text(json.dumps(dict(fixture(), id="other")), encoding="utf-8")
        assert_open_fails(binary, seed, state)


def test_recording(binary):
    with tempfile.TemporaryDirectory() as tmp:
        seed, state = Path(tmp) / "recording.json", Path(tmp) / "checkpoint.json"
        seed.write_text(json.dumps(registry_fixture()), encoding="utf-8")
        samples = [{"timeMs": n * 10, "value": -6 - 6 * (n % 2)} for n in range(500)]
        recording = {"op": "edit", "name": "writeTrackAutomationPass", "format": "canonical",
                     "expectedRevision": 1, "mutationId": "recording",
                     "payload": {"trackId": "a", "param": "volumeDb", "wasWrite": True,
                                 "pass": {"startMs": 0, "endMs": 4990, "samples": samples}}}
        with start(binary, seed, state) as endpoint, ExitStack() as stack:
            writer, observer = Client(stack, endpoint), Client(stack, endpoint)
            writer.send(op="edit", name="setTrackAutomationMode", format="canonical",
                        payload={"trackId": "a", "mode": "write"}, expectedRevision=0, mutationId="arm")
            assert writer.update() == observer.update()
            writer.send(**recording)
            event = observer.update()
            assert event["revision"] == 2 and event["savedRevision"] == 0

        with start(binary, seed, state) as endpoint, ExitStack() as stack:
            writer = Client(stack, endpoint)
            assert writer.snapshot["revision"] == 2 and writer.snapshot["savedRevision"] == 0
            lane, = track_row(writer.document, "a")["automation"]
            assert lane["points"][:len(samples)] == samples
            writer.send(**recording)
            assert writer.receive()["type"] == "replay"


def test_wrapped_documents(binary):
    cases = (
        ("storyboard", storyboard_fixture(), "moveShot", {"shotId": "a", "sceneId": "two", "position": 1}),
        ("script", script_fixture(), "patchScriptLineText", {"lineId": "line", "text": "Updated"}),
    )
    for kind, original, command, payload in cases:
        with tempfile.TemporaryDirectory() as tmp:
            seed, state = Path(tmp) / "document.json", Path(tmp) / "checkpoint.json"
            seed.write_text(json.dumps(original), encoding="utf-8")
            with start(binary, seed, state, f"--{kind}") as endpoint, ExitStack() as stack:
                assert endpoint["kind"] == kind
                writer = Client(stack, endpoint)
                writer.send(op="edit", name=command, payload=payload, expectedRevision=0, mutationId="edit")
                assert writer.receive()["type"] == "changed"
                writer.send(op="save", expectedRevision=1, expectedSavedRevision=0, mutationId="save")
                assert writer.receive()["type"] == "saved"
                writer.send(op="read_saved")
                saved = writer.receive()["document"]
                assert saved != original and saved["id"] == original["id"]

            with start(binary, seed, state, f"--{kind}") as endpoint, ExitStack() as stack:
                writer = Client(stack, endpoint)
                assert writer.snapshot["revision"] == writer.snapshot["savedRevision"] == 1
                assert writer.document == saved
                writer.send(op="undo", expectedRevision=1, mutationId="undo")
                assert writer.receive()["type"] == "changed"
                writer.send(op="read")
                assert writer.receive()["document"] == original


if __name__ == "__main__":
    test(sys.argv[1])
    test_recording(sys.argv[1])
    test_wrapped_documents(sys.argv[1])
