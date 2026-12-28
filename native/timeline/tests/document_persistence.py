"""Exercise the actual service's recoverable drafts and explicit saves."""
import hashlib
import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import ExitStack, contextmanager
from copy import deepcopy
from pathlib import Path

from document_registry import fixture as registry_fixture, track_row
from document_script import fixture as script_fixture
from document_service import Client, fixture
from document_storyboard import fixture as storyboard_fixture


@contextmanager
def start(binary, seed, state, *options, env=None):
    with subprocess.Popen(
        [binary, "--state", str(state), *options, str(seed)], stdout=subprocess.PIPE, env=env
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


def test_compact_delta_checkpoint_and_undo_fidelity(binary):
    """SVC-PERF-1: checkpoints store compact deltas and preserve full 64-deep undo/redo."""
    with tempfile.TemporaryDirectory() as tmp:
        seed, state = Path(tmp) / "large.json", Path(tmp) / "checkpoint.json"
        clips = [
            {
                "id": f"c-{i:03d}",
                "trackId": "v" if i % 2 == 0 else "a",
                "mediaType": "video" if i % 2 == 0 else "audio",
                "startMs": i * 5000,
                "durationMs": 4000,
                "inPointMs": 500,
                "outPointMs": 4500,
                "name": f"Clip {i:03d} " + ("x" * 64),
            }
            for i in range(200)
        ]
        doc = {
            "id": "compact-delta-test",
            "fps": 30,
            "tracks": [{"id": "v", "type": "video"}, {"id": "a", "type": "audio"}],
            "clips": clips,
            "markers": [{"id": "m-0", "timeMs": 1000, "label": "Start"}],
        }
        seed.write_text(json.dumps(doc), encoding="utf-8")

        history_docs = []
        with start(binary, seed, state) as endpoint, ExitStack() as stack:
            client = Client(stack, endpoint)
            history_docs.append(deepcopy(client.document))
            # 68 mutations: exceeds the 64-entry undo cap and exercises moves, markers, split, batch, and save.
            for step in range(1, 69):
                if step == 20:
                    client.send(
                        op="split_clip",
                        clipId="c-010",
                        atMs=clips[10]["startMs"] + 2000,
                        expectedRevision=client.revision,
                        mutationId=f"m-{step}",
                    )
                elif step == 35:
                    client.send(
                        op="edit_batch",
                        format="canonical",
                        label="Batch tweak",
                        edits=[
                            {"name": "markers.update", "payload": {"ids": ["m-0"], "patch": {"label": "Mid"}}},
                            {"name": "moveClips", "payload": {"clipId": "c-001", "frames": 2}},
                        ],
                        expectedRevision=client.revision,
                        mutationId=f"m-{step}",
                    )
                elif step % 7 == 0:
                    client.send(
                        op="edit",
                        format="canonical",
                        name="markers.update",
                        payload={"ids": ["m-0"], "patch": {"label": f"Step {step}"}},
                        expectedRevision=client.revision,
                        mutationId=f"m-{step}",
                    )
                else:
                    client.send(
                        op="edit",
                        format="canonical",
                        name="moveClips",
                        payload={"clipId": f"c-{(step % 200):03d}", "frames": 1},
                        expectedRevision=client.revision,
                        mutationId=f"m-{step}",
                    )
                client.update()
                history_docs.append(deepcopy(client.document))
                if step == 40:
                    client.send(op="save", expectedRevision=client.revision, expectedSavedRevision=0, mutationId="save-40")
                    assert client.receive()["type"] == "saved"
                    saved_doc = deepcopy(client.document)

            # Undo 4 steps so both undo (60 entries) and redo (4 entries) are populated.
            for k in range(4):
                client.send(op="undo", expectedRevision=client.revision, mutationId=f"u-{k}")
                client.update()
            expected_current = deepcopy(client.document)
            expected_rev = client.revision

        raw_ckpt = state.read_bytes()
        parsed = json.loads(raw_ckpt.decode("utf-8"))
        assert parsed["version"] == 1
        session = parsed["session"]
        assert "documentDelta" in session and "document" not in session
        assert len(session["undo"]) == 60 and len(session["redo"]) == 4
        assert all("delta" in row and "document" not in row for row in session["undo"])
        assert all("delta" in row and "document" not in row for row in session["redo"])
        assert parsed.get("savedMode") == "seed_delta" and "savedDelta" in parsed
        # Compact delta checkpoint stays small (well below 10x single seed size; full 64-deep doc would be >3 MB).
        assert len(raw_ckpt) < 250 * 1024, f"checkpoint unexpectedly large: {len(raw_ckpt)} bytes"

        with start(binary, seed, state) as endpoint, ExitStack() as stack:
            client = Client(stack, endpoint)
            assert client.revision == expected_rev
            assert client.snapshot["savedRevision"] == 40
            assert client.document == expected_current
            client.send(op="read_saved")
            assert client.receive() == {"type": "saved_snapshot", "revision": 40, "document": saved_doc}

            # Redo all 4 steps back to step 68.
            for idx in range(65, 69):
                client.send(op="redo", expectedRevision=client.revision, mutationId=f"r-after-{idx}")
                client.update()
                assert client.document == history_docs[idx], f"redo mismatch at step {idx}"

            # Undo all 64 retained steps back to step 4.
            for idx in range(67, 3, -1):
                client.send(op="undo", expectedRevision=client.revision, mutationId=f"u-after-{idx}")
                client.update()
                assert client.document == history_docs[idx], f"undo mismatch at step {idx}"
            assert not client.history["canUndo"]


def test_legacy_v1_checkpoint_recovery(binary):
    """Legacy full-document v1 checkpoints remain recoverable."""
    with tempfile.TemporaryDirectory() as tmp:
        seed, state = Path(tmp) / "timeline.json", Path(tmp) / "checkpoint.json"
        doc = fixture()
        seed_bytes = json.dumps(doc).encode("utf-8")
        seed.write_bytes(seed_bytes)
        digest = hashlib.sha256(seed_bytes).hexdigest()

        # Obtain normalized seed document and a mutated state via an in-memory service.
        with subprocess.Popen([binary, str(seed)], stdout=subprocess.PIPE) as proc:
            try:
                ep = json.loads(proc.stdout.readline())
                with ExitStack() as stack:
                    c = Client(stack, ep)
                    normalized_seed = deepcopy(c.document)
                    req = {
                        "op": "edit",
                        "format": "canonical",
                        "name": "moveClips",
                        "payload": {"clipId": "c", "frames": 1},
                        "expectedRevision": 0,
                        "mutationId": "legacy-move",
                    }
                    c.send(**req)
                    c.update()
                    moved_doc = deepcopy(c.document)
            finally:
                proc.terminate()
                proc.wait(timeout=5)

        legacy_checkpoint = {
            "version": 1,
            "kind": "timeline",
            "seedDigest": digest,
            "savedRevision": 0,
            "savedDocument": normalized_seed,
            "lastSave": {},
            "session": {
                "document": moved_doc,
                "revision": 1,
                "undo": [{"document": normalized_seed, "text": "moveClips"}],
                "redo": [],
                "receipts": [{"request": req, "revision": 1}],
            },
        }
        state.write_text(json.dumps(legacy_checkpoint), encoding="utf-8")

        with start(binary, seed, state) as endpoint, ExitStack() as stack:
            c = Client(stack, endpoint)
            assert c.revision == 1 and c.snapshot["savedRevision"] == 0
            assert c.document == moved_doc
            c.send(op="read_saved")
            assert c.receive() == {"type": "saved_snapshot", "revision": 0, "document": normalized_seed}
            c.send(op="undo", expectedRevision=1, mutationId="undo-legacy")
            c.update()
            assert c.document == normalized_seed


def test_sigterm_clean_cleanup(binary):
    """SVC-LOCK-5: SIGTERM exits cleanly and leaves zero temp or .lock files."""
    if os.name != "posix":
        return
    with tempfile.TemporaryDirectory() as tmp:
        seed = Path(tmp) / "timeline.json"
        seed.write_text(json.dumps(fixture()), encoding="utf-8")
        for cycle in range(6):
            cdir = Path(tmp) / f"cycle_{cycle}"
            cdir.mkdir()
            state = cdir / "checkpoint.json"
            proc = subprocess.Popen([binary, "--state", str(state), str(seed)], stdout=subprocess.PIPE)
            ep = json.loads(proc.stdout.readline())
            stop_ev = threading.Event()

            with ExitStack() as stack:
                c = Client(stack, ep)

                def burst():
                    for k in range(1, 20):
                        if stop_ev.is_set():
                            break
                        try:
                            c.send(
                                op="edit",
                                format="canonical",
                                name="moveClips",
                                payload={"clipId": "c", "frames": 1 if k % 2 else -1},
                                expectedRevision=k - 1,
                                mutationId=f"sig-{cycle}-{k}",
                            )
                        except OSError:
                            break

                t = threading.Thread(target=burst, daemon=True)
                t.start()
                time.sleep(0.01 + (cycle % 3) * 0.005)
                t0 = time.monotonic()
                proc.send_signal(signal.SIGTERM)
                rc = proc.wait(timeout=5)
                elapsed = time.monotonic() - t0
                stop_ev.set()
                t.join(timeout=2)

            assert rc == 0, f"expected clean exit 0 on SIGTERM, got {rc}"
            assert elapsed < 2.0, f"SIGTERM shutdown too slow: {elapsed:.2f}s"
            leftovers = [p.name for p in cdir.iterdir() if p.name != "checkpoint.json"]
            assert leftovers == [], f"leaked files after SIGTERM: {leftovers}"
            if state.exists():
                parsed = json.loads(state.read_text(encoding="utf-8"))
                assert parsed["version"] == 1 and isinstance(parsed["session"], dict)
                with start(binary, seed, state) as ep2, ExitStack() as stack2:
                    c2 = Client(stack2, ep2)
                    assert c2.revision >= 0


def test_batched_commit_preserves_private_reply_order(binary):
    """ASTRA-R2-SVC-15 / ASTRA-R3-CORE-23: deterministically hold commit #1 behind a test gate until
    A, B, and C are all queued in one shared batch, prove batching occurred, and verify private
    conflict reply B arrives strictly before later broadcast C."""
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        seed, state = tmp_path / "batch.json", tmp_path / "checkpoint.json"
        gate_file = tmp_path / "checkpoint.gate"
        entered_file = tmp_path / "checkpoint.entered"
        batch_log = tmp_path / "batch.log"
        doc = {
            "id": "batch-order-test",
            "fps": 30,
            "tracks": [{"id": "v", "type": "video"}],
            "clips": [
                {
                    "id": f"c-{i:04d}",
                    "trackId": "v",
                    "mediaType": "video",
                    "startMs": i * 5000,
                    "durationMs": 4000,
                    "name": f"Clip {i:04d}",
                }
                for i in range(8)
            ],
        }
        seed.write_text(json.dumps(doc), encoding="utf-8")
        gate_file.write_text("hold\n", encoding="utf-8")

        env = os.environ.copy()
        env["NODETOOL_DOCSERVICE_TEST_CHECKPOINT_GATE"] = str(gate_file)
        env["NODETOOL_DOCSERVICE_TEST_CHECKPOINT_ENTERED"] = str(entered_file)
        env["NODETOOL_DOCSERVICE_TEST_BATCH_LOG"] = str(batch_log)

        def wait_for(predicate, description, timeout_s=5.0):
            deadline = time.monotonic() + timeout_s
            while time.monotonic() < deadline:
                if predicate():
                    return
                time.sleep(0.005)
            raise AssertionError(f"Timed out waiting for: {description}")

        def read_log_lines():
            if not batch_log.exists():
                return []
            return [line for line in batch_log.read_text(encoding="utf-8").splitlines() if line]

        try:
            with start(binary, seed, state, env=env) as endpoint, ExitStack() as stack:
                trigger = Client(stack, endpoint)
                peer_a = Client(stack, endpoint)
                peer_b = Client(stack, endpoint)
                peer_c = Client(stack, endpoint)

                # Start checkpoint write #1 (trigger) and wait until Checkpoint::writerLoop
                # deterministically parks on gate_file with m_commitInFlight == true.
                trigger.send(
                    op="split_clip",
                    clipId="c-0000",
                    atMs=2000,
                    expectedRevision=0,
                    mutationId="trig-0",
                )
                wait_for(entered_file.exists, "checkpoint #1 writer to enter test gate")

                # Queue A (valid rev 1), B (stale rev 1 -> conflict), and C (valid rev 2) in
                # deterministic order while commit #1 is held in flight.
                peer_a.send(
                    op="split_clip",
                    clipId="c-0001",
                    atMs=7000,
                    expectedRevision=1,
                    mutationId="a-0",
                )
                wait_for(lambda: "queued a-0 1" in read_log_lines(), "mutation A queued at depth 1")

                peer_b.send(
                    op="split_clip",
                    clipId="c-0002",
                    atMs=12000,
                    expectedRevision=1,
                    mutationId="b-0",
                )
                wait_for(lambda: "queued b-0 2" in read_log_lines(), "mutation B queued at depth 2")

                peer_c.send(
                    op="split_clip",
                    clipId="c-0003",
                    atMs=17000,
                    expectedRevision=2,
                    mutationId="c-0",
                )
                wait_for(lambda: "queued c-0 3" in read_log_lines(), "mutation C queued at depth 3")

                # Release commit #1; onCheckpointWritten(1, true) must evaluate [A, B, C] in
                # one shared staged commit (generation 2, batch size 3, dirty count 2).
                gate_file.unlink()

                def drain_until_rev(client, own_mut, target_rev):
                    msgs = []
                    seen_own = False
                    while not seen_own or client.revision < target_rev:
                        m = client.receive()
                        if m.get("type") == "changed":
                            client.update(m)
                        msgs.append(m)
                        if m.get("mutationId") == own_mut:
                            seen_own = True
                    return msgs

                _ = drain_until_rev(trigger, "trig-0", 3)
                _ = drain_until_rev(peer_a, "a-0", 3)
                b_msgs = drain_until_rev(peer_b, "b-0", 3)
                c_msgs = drain_until_rev(peer_c, "c-0", 3)

                assert any(m.get("mutationId") == "c-0" and m.get("type") == "changed" for m in c_msgs), c_msgs

                commits = [line for line in read_log_lines() if line.startswith("commit ")]
                assert commits == ["commit 1 1 1", "commit 2 3 2"], (
                    f"A, B, and C did not execute in one shared staged commit: {commits}"
                )

                after_trigger = [
                    (m.get("type"), m.get("code"), m.get("revision"))
                    for m in b_msgs
                    if not (m.get("type") == "changed" and m.get("revision") == 1)
                ]
                assert after_trigger == [
                    ("changed", None, 2),
                    ("error", "revision_conflict", 2),
                    ("changed", None, 3),
                ], f"private conflict reply reordered behind later broadcast: {after_trigger}"
        finally:
            if gate_file.exists():
                gate_file.unlink()

        print("PASS: batched commit deterministically batches A/B/C and preserves private conflict reply order")


def test_production_binary_ignores_test_hooks(binary):
    """ASTRA-R4-CORE-15: production timeline-document-service must ignore test gate and log env vars."""
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        seed, state = tmp_path / "prod-hooks.json", tmp_path / "checkpoint.json"
        gate_file = tmp_path / "checkpoint.gate"
        entered_file = tmp_path / "checkpoint.entered"
        batch_log = tmp_path / "batch.log"
        seed.write_text(json.dumps(fixture()), encoding="utf-8")
        gate_file.write_text("hold\n", encoding="utf-8")

        env = os.environ.copy()
        env["NODETOOL_DOCSERVICE_TEST_CHECKPOINT_GATE"] = str(gate_file)
        env["NODETOOL_DOCSERVICE_TEST_CHECKPOINT_ENTERED"] = str(entered_file)
        env["NODETOOL_DOCSERVICE_TEST_BATCH_LOG"] = str(batch_log)

        t0 = time.monotonic()
        with start(binary, seed, state, env=env) as endpoint, ExitStack() as stack:
            client = Client(stack, endpoint)
            client.send(
                op="split_clip",
                clipId="c",
                atMs=2000,
                expectedRevision=0,
                mutationId="prod-cut",
            )
            update = client.update()
            assert update["revision"] == 1
        elapsed = time.monotonic() - t0
        assert elapsed < 3.0, f"production binary appeared to wait on test gate ({elapsed:.2f}s)"
        assert not entered_file.exists(), "production binary created test entered marker"
        assert not batch_log.exists(), "production binary created test batch log"


def test_gate_deadline_and_resource_validation(test_binary):
    """ASTRA-R4-CORE-15: test binary bounds stuck gates and refuses truncation or symlink following."""
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        seed = tmp_path / "gate-bounds.json"
        seed.write_text(json.dumps(fixture()), encoding="utf-8")

        # 1. Stuck gate is bounded by internal deadline and commits cleanly without hanging.
        state_timeout = tmp_path / "checkpoint-timeout.json"
        gate_file = tmp_path / "stuck.gate"
        entered_file = tmp_path / "stuck.entered"
        gate_file.write_text("hold\n", encoding="utf-8")
        env = os.environ.copy()
        env["NODETOOL_DOCSERVICE_TEST_CHECKPOINT_GATE"] = str(gate_file)
        env["NODETOOL_DOCSERVICE_TEST_CHECKPOINT_ENTERED"] = str(entered_file)
        env["NODETOOL_DOCSERVICE_TEST_CHECKPOINT_GATE_TIMEOUT_MS"] = "200"
        with start(test_binary, seed, state_timeout, env=env) as endpoint, ExitStack() as stack:
            client = Client(stack, endpoint)
            t0 = time.monotonic()
            client.send(
                op="split_clip",
                clipId="c",
                atMs=2000,
                expectedRevision=0,
                mutationId="timeout-cut",
            )
            update = client.update()
            elapsed = time.monotonic() - t0
            assert update["revision"] == 1
            assert entered_file.exists(), "test binary did not create entered marker for new path"
            assert 0.15 <= elapsed < 3.0, f"unexpected gate deadline elapsed time: {elapsed:.2f}s"

        # 2. Existing entered-marker file is never truncated, and symlink batch log / gate are rejected.
        state_safe = tmp_path / "checkpoint-safe.json"
        existing_entered = tmp_path / "existing.entered"
        existing_entered.write_text("keep-me\n", encoding="utf-8")
        env2 = os.environ.copy()
        env2["NODETOOL_DOCSERVICE_TEST_CHECKPOINT_GATE"] = str(gate_file)
        env2["NODETOOL_DOCSERVICE_TEST_CHECKPOINT_ENTERED"] = str(existing_entered)
        env2["NODETOOL_DOCSERVICE_TEST_CHECKPOINT_GATE_TIMEOUT_MS"] = "100"
        log_target = tmp_path / "log-target.txt"
        log_target.write_text("untouched\n", encoding="utf-8")
        if os.name == "posix":
            symlink_log = tmp_path / "symlink.log"
            symlink_log.symlink_to(log_target)
            env2["NODETOOL_DOCSERVICE_TEST_BATCH_LOG"] = str(symlink_log)
        with start(test_binary, seed, state_safe, env=env2) as endpoint, ExitStack() as stack:
            client = Client(stack, endpoint)
            client.send(
                op="split_clip",
                clipId="c",
                atMs=2000,
                expectedRevision=0,
                mutationId="safe-cut",
            )
            assert client.update()["revision"] == 1
        assert existing_entered.read_text(encoding="utf-8") == "keep-me\n", (
            "test entered marker truncated or modified an existing file"
        )
        if os.name == "posix":
            assert log_target.read_text(encoding="utf-8") == "untouched\n", (
                "test batch log followed a symlink"
            )

            # 3. Symlink gate file is ignored without waiting or creating the entered marker.
            state_symgate = tmp_path / "checkpoint-symgate.json"
            sym_gate = tmp_path / "symlink.gate"
            sym_gate.symlink_to(gate_file)
            sym_entered = tmp_path / "symgate.entered"
            env3 = os.environ.copy()
            env3["NODETOOL_DOCSERVICE_TEST_CHECKPOINT_GATE"] = str(sym_gate)
            env3["NODETOOL_DOCSERVICE_TEST_CHECKPOINT_ENTERED"] = str(sym_entered)
            env3["NODETOOL_DOCSERVICE_TEST_CHECKPOINT_GATE_TIMEOUT_MS"] = "5000"
            t0 = time.monotonic()
            with start(test_binary, seed, state_symgate, env=env3) as endpoint, ExitStack() as stack:
                client = Client(stack, endpoint)
                client.send(
                    op="split_clip",
                    clipId="c",
                    atMs=2000,
                    expectedRevision=0,
                    mutationId="symgate-cut",
                )
                assert client.update()["revision"] == 1
            elapsed = time.monotonic() - t0
            assert elapsed < 2.0, f"symlink gate caused unexpected wait: {elapsed:.2f}s"
            assert not sym_entered.exists(), "symlink gate unexpectedly created entered marker"


if __name__ == "__main__":
    prod_binary = sys.argv[1]
    test_binary = sys.argv[2] if len(sys.argv) > 2 else sys.argv[1]
    test(prod_binary)
    test_recording(prod_binary)
    test_wrapped_documents(prod_binary)
    test_compact_delta_checkpoint_and_undo_fidelity(prod_binary)
    test_legacy_v1_checkpoint_recovery(prod_binary)
    test_sigterm_clean_cleanup(prod_binary)
    test_production_binary_ignores_test_hooks(prod_binary)
    test_batched_commit_preserves_private_reply_order(test_binary)
    test_gate_deadline_and_resource_validation(test_binary)
