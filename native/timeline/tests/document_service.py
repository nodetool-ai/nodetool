"""Run two independent clients against the actual headless native process."""
import json
import socket
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import ExitStack, contextmanager
from pathlib import Path


def clip(key, **overrides):
    return dict({"id": key, "trackId": "v", "mediaType": "video", "startMs": 0,
                 "durationMs": 4000, "name": key}, **overrides)


def fixture():
    return {"id": "test", "tracks": [{"id": "v", "type": "video"},
                                     {"id": "a", "type": "audio"}],
            "clips": [clip("c", inPointMs=500), clip("other", startMs=5000),
                      clip("v1", linkId="av", startMs=10000),
                      clip("a1", linkId="av", startMs=10000, trackId="a", mediaType="audio"),
                      clip("blocked", startMs=16000, locked=True)]}


@contextmanager
def start(binary, document):
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "timeline.json"
        path.write_text(json.dumps(document), encoding="utf-8")
        with subprocess.Popen([binary, str(path)], stdout=subprocess.PIPE) as process:
            try:
                line = process.stdout.readline()
                if not line:
                    raise RuntimeError(f"Service exited with status {process.wait()}")
                yield json.loads(line)
            finally:
                process.terminate()
                process.wait(timeout=5)
        assert json.loads(path.read_text(encoding="utf-8")) == document


class Client:
    def __init__(self, stack, endpoint):
        sock = stack.enter_context(socket.create_connection(("127.0.0.1", endpoint["port"]), 5))
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.stream = stack.enter_context(sock.makefile("rb"))
        self.sock = sock
        self.send(op="open", token=endpoint["token"])
        self.snapshot = self.receive()
        assert self.snapshot["type"] == "snapshot"
        self.revision = self.snapshot["revision"]
        self.history = self.snapshot["history"]
        assert set(self.history) == {"canUndo", "canRedo", "undoText", "redoText"}
        self.document = self.snapshot["document"].copy()

    @property
    def rows(self):
        return self.document["clips"]

    def send(self, **request):
        self.sock.sendall(json.dumps(request).encode() + b"\n")

    def receive(self):
        return json.loads(self.stream.readline())

    def update(self, event=None):
        if event is None:
            event = self.receive()
        assert event["type"] == "changed" and "document" not in event, event
        assert event["baseRevision"] == self.revision
        assert event["revision"] == self.revision + 1
        self.revision += 1
        self.history = event["history"]
        clips = {"removed": event["removed"], "inserted": event["inserted"]}
        if "clipOrder" in event:
            clips["order"] = event["clipOrder"]
        if "clipsPresent" in event:
            clips["present"] = event["clipsPresent"]
        self.apply_rows("clips", "clip", clips)
        for key, singular in (("tracks", "track"), ("markers", "marker"), ("mediaTracks", "mediaTrack")):
            if key in event:
                self.apply_rows(key, singular, event[key])
        if "metadata" in event:
            for key in event["metadata"]["unset"]:
                del self.document[key]
            self.document.update(event["metadata"]["set"])
        return event

    def apply_rows(self, key, singular, patch):
        removed = set(patch["removed"])
        original = self.document.get(key, [])
        assert len(removed) == len(patch["removed"])
        assert removed <= {row["id"] for row in original}
        retained = [row for row in original if row["id"] not in removed]
        if "order" in patch:
            by_id = {row["id"]: row for row in retained}
            assert len(patch["order"]) == len(retained) and set(patch["order"]) == by_id.keys()
            retained = [by_id[row_id] for row_id in patch["order"]]
        last_index = -1
        for item in patch["inserted"]:
            assert last_index < item["index"] <= len(retained)
            retained.insert(item["index"], item[singular])
            last_index = item["index"]
        assert len({row["id"] for row in retained}) == len(retained)
        if patch.get("present", key in self.document):
            self.document[key] = retained
        else:
            assert not retained
            self.document.pop(key, None)


def test(binary):
    with start(binary, fixture()) as endpoint, ExitStack() as stack:
        ui, agent = Client(stack, endpoint), Client(stack, endpoint)
        assert ui.snapshot == agent.snapshot and agent.revision == 0
        original = ui.rows.copy()
        request = dict(op="split_clip", clipId="c", atMs=2000, expectedRevision=0, mutationId="cut")
        ui.send(**request)
        agent.send(**dict(request, mutationId="race"))
        first, second = ui.receive(), agent.receive()
        assert first == second and first["type"] == "changed", (first, second)
        assert first["revision"] == 1 and first["removed"] == ["c"]
        assert len(first["inserted"]) == 2 and "document" not in first
        left, right = [row["clip"] for row in first["inserted"]]
        assert [left["durationMs"], right["durationMs"], right["startMs"]] == [2000] * 3
        assert left["outPointMs"] == right["inPointMs"] == 2500
        assert left["id"] != right["id"]
        loser = agent if first["mutationId"] == "cut" else ui
        assert loser.receive()["code"] == "revision_conflict"
        ui.update(first)
        agent.update(second)
        assert ui.rows == agent.rows == [left, right, *original[1:]]
        assert ui.rows[2] is original[1]
        cut = ui.rows.copy()
        winner = dict(request, mutationId=first["mutationId"])
        ui.send(**winner)
        assert ui.receive() == {"type": "replay", "revision": 1, "mutationId": first["mutationId"]}
        ui.send(**dict(winner, atMs=1500))
        assert ui.receive()["code"] == "mutation_id_reused"
        for key, at in (("blocked", 17000), ("other", 5000), ("unknown", 12000)):
            agent.send(op="split_clip", clipId=key, atMs=at, expectedRevision=1, mutationId=key)
            refusal = agent.receive()
            assert refusal["code"] == "split_refused" and refusal["revision"] == 1
        agent.send(op="split_clip", clipId="v1", atMs=12000, expectedRevision=1, mutationId="linked")
        event = agent.update()
        assert ui.update() == event and set(event["removed"]) == {"a1", "v1"}
        assert len(event["inserted"]) == 4
        linked = ui.rows.copy()
        assert linked[3]["linkId"] == linked[5]["linkId"]
        assert linked[4]["linkId"] == linked[6]["linkId"] != linked[3]["linkId"]
        for op, expected in (("undo", cut), ("undo", original), ("redo", cut), ("redo", linked)):
            ui.send(op=op, mutationId=f"edit-{ui.revision}", expectedRevision=ui.revision)
            assert ui.update() == agent.update()
            assert ui.rows == agent.rows == expected
        reconnect = Client(stack, endpoint)
        assert reconnect.revision == 6 and reconnect.rows == agent.rows
        agent.send(op="read")
        assert agent.receive() == reconnect.snapshot
        agent.send(op="undo", mutationId="undo-linked", expectedRevision=6)
        assert ui.update() == agent.update() == reconnect.update()
        agent.send(op="split_clip", clipId="other", atMs=6000, mutationId="branch", expectedRevision=7)
        assert agent.update() == ui.update() == reconnect.update()
        assert agent.rows == ui.rows == reconnect.rows
        ui.send(op="redo", mutationId="redo-invalid", expectedRevision=8)
        assert ui.receive()["code"] == "no_redo"
        ui.send(op="read")
        assert ui.receive()["document"]["clips"] == agent.rows
        print("PASS: split, competing writes, replay, locks, linked A/V, undo, redo, reconnect, branch")


def test_isolation(binary):
    with start(binary, fixture()) as endpoint, ExitStack() as stack:
        ui = Client(stack, endpoint)
        with socket.create_connection(("127.0.0.1", endpoint["port"]), 5) as peer:
            peer.sendall(b'{"op":"open","token":"invalid"}\n')
            assert peer.recv(1) == b""
        with socket.create_connection(("127.0.0.1", endpoint["port"]), 5) as peer:
            peer.sendall(b"x" * 4096)
            assert peer.recv(1) == b""
        ui.send(op="read")
        assert ui.receive() == ui.snapshot
        print("PASS: unauthenticated and oversized connections isolated")


def test_native_fixtures(binary, directory):
    documents = accepted = refused = 0
    for path in sorted(directory.glob("*.json")):
        doc = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(doc, dict) or not doc.get("clips") or not doc.get("tracks"):
            continue
        with start(binary, doc) as endpoint, ExitStack() as stack:
            ui, agent = Client(stack, endpoint), Client(stack, endpoint)
            original = ui.rows.copy()
            documents += 1
            for row in original:
                key = row["id"]
                midpoint = row.get("startMs", 0) + row["durationMs"] / 2
                ui.send(op="split_clip", clipId=key, atMs=midpoint,
                        expectedRevision=ui.revision, mutationId="cut-" + key)
                event = ui.receive()
                if row["mediaType"] == "group":
                    assert event.get("code") == "split_refused", (path, key, event)
                    assert event["revision"] == ui.revision
                    refused += 1
                    continue
                assert key in event.get("removed", []), (path, key, event)
                ui.update(event)
                assert agent.update() == event
                agent.send(op="read")
                assert agent.receive()["document"]["clips"] == ui.rows == agent.rows, (path, key)
                agent.send(op="undo", expectedRevision=agent.revision, mutationId="undo-" + key)
                assert ui.update() == agent.update()
                assert ui.rows == agent.rows == original, (path, key)
                accepted += 1
    assert documents and accepted and refused
    print(f"PASS: {documents} fixtures, {accepted} splits with undo, {refused} group refusals")


def test_drain_fairness_and_fast_pipelined_reader(binary):
    """SVC-PERF-3: bounded drain() prevents peer starvation and avoids aborting fast pipelined readers."""
    large_doc = {
        "id": "fairness-test",
        "fps": 30,
        "tracks": [{"id": "v", "type": "video"}, {"id": "a", "type": "audio"}],
        "clips": [
            clip(f"c-{i:04d}", startMs=i * 5000, durationMs=4000, name=f"Clip {i:04d} " + ("x" * 64))
            for i in range(600)
        ],
        "markers": [{"id": "m0", "timeMs": 1000, "label": "Init"}],
    }
    with start(binary, large_doc) as endpoint, ExitStack() as stack:
        victim = Client(stack, endpoint)
        reader = Client(stack, endpoint)
        read_count = 60
        reader_aborted = False
        snapshots_received = 0

        def consume():
            nonlocal reader_aborted, snapshots_received
            try:
                while snapshots_received < read_count:
                    msg = reader.receive()
                    if msg.get("type") == "snapshot":
                        snapshots_received += 1
            except (EOFError, json.JSONDecodeError, OSError):
                reader_aborted = True

        consumer = threading.Thread(target=consume)
        consumer.start()
        reader.sock.sendall((json.dumps({"op": "read"}) + "\n").encode() * read_count)

        victim_latencies = []
        for i in range(6):
            t0 = time.monotonic()
            victim.send(
                op="edit",
                format="canonical",
                name="markers.update",
                payload={"ids": ["m0"], "patch": {"label": f"v-{i}"}},
                expectedRevision=victim.revision,
                mutationId=f"fair-{i}",
            )
            victim.update()
            victim_latencies.append((time.monotonic() - t0) * 1000.0)

        consumer.join(timeout=15)
        assert not reader_aborted, "fast pipelined reader must not be aborted"
        assert snapshots_received == read_count, f"expected {read_count} snapshots, got {snapshots_received}"
        assert max(victim_latencies) < 100.0, f"victim edit starved: {victim_latencies}"
        print(f"PASS: drain fairness (victim max={max(victim_latencies):.2f} ms) and 60 pipelined reads")


def test_slow_subscriber_write_stall_timeout(binary):
    """SVC-PERF-4: stalled subscriber with bytesToWrite() > 0 is aborted after the 5s stall timeout."""
    bulk_doc = {
        "id": "stall-test",
        "fps": 30,
        "tracks": [{"id": "v", "type": "video"}],
        "clips": [
            clip(f"c-{i:03d}", startMs=i * 5000, durationMs=4000, name=f"Clip {i:03d} " + ("x" * 128))
            for i in range(200)
        ],
    }
    with start(binary, bulk_doc) as endpoint, ExitStack() as stack:
        active = Client(stack, endpoint)
        stalled_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        stack.enter_context(stalled_sock)
        # Clamp SO_RCVBUF before connect so TCP window negotiation reflects the small buffer.
        stalled_sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4096)
        stalled_sock.settimeout(5.0)
        stalled_sock.connect(("127.0.0.1", endpoint["port"]))
        stalled_sock.sendall((json.dumps({"op": "open", "token": endpoint["token"]}) + "\n").encode())
        # Read initial snapshot line, then stop reading completely.
        buf = bytearray()
        while b"\n" not in buf:
            chunk = stalled_sock.recv(65536)
            assert chunk
            buf.extend(chunk)

        # Push ~2.87 MiB of deltas (above macOS/Linux loopback kernel send+recv buffers,
        # well below the 4 MiB maxQueue cap) so bytesToWrite() > 0 without hitting overflow.
        all_ids = [f"c-{i:03d}" for i in range(200)]
        pushed_bytes = 0
        for step in range(45):
            active.send(
                op="edit",
                format="canonical",
                name="moveClips",
                payload={"selectedIds": all_ids, "frames": 1 if step % 2 == 0 else -1},
                expectedRevision=active.revision,
                mutationId=f"stall-{step}",
            )
            ev = active.update()
            pushed_bytes += len(json.dumps(ev, separators=(",", ":"))) + 1

        # Wait past the 5s write-stall timeout without sending more traffic.
        time.sleep(6.0)

        # Drain kernel buffer; server must have aborted the stalled connection before delivering all bytes.
        stalled_sock.settimeout(1.0)
        closed = False
        drained = 0
        try:
            for _ in range(500):
                data = stalled_sock.recv(65536)
                if not data:
                    closed = True
                    break
                drained += len(data)
        except (socket.timeout, TimeoutError) as exc:
            raise AssertionError(
                f"stalled subscriber socket remained open (recv timed out after {drained}/{pushed_bytes} B)"
            ) from exc
        except (ConnectionResetError, BrokenPipeError, ConnectionAbortedError):
            closed = True
        assert closed, "stalled subscriber was not aborted after write-stall timeout"
        assert drained < pushed_bytes, (
            f"expected stalled subscriber to be evicted before receiving all {pushed_bytes} B (got {drained} B)"
        )

        # Active peer stays completely healthy.
        active.send(op="read")
        assert active.receive()["revision"] == active.revision
        print("PASS: stalled subscriber aborted by write-stall timeout; active peer healthy")


def test_large_snapshot_survives_concurrent_edit(binary):
    """ASTRA-R2-SVC-6: an opening subscriber draining a >4 MiB snapshot survives concurrent edits."""
    pad = "x" * 1024
    large_doc = {
        "id": "large-snapshot-test",
        "fps": 30,
        "tracks": [{"id": "v", "type": "video"}],
        "clips": [
            clip(f"c-{i:04d}", startMs=i * 5000, durationMs=4000, name=f"Clip {i:04d} {pad}")
            for i in range(5200)
        ],
        "markers": [{"id": "m0", "timeMs": 1000, "label": "Init"}],
    }
    with start(binary, large_doc) as endpoint, ExitStack() as stack:
        active = Client(stack, endpoint)
        assert len(json.dumps(active.snapshot).encode("utf-8")) > 5 * 1024 * 1024

        opening = stack.enter_context(socket.create_connection(("127.0.0.1", endpoint["port"]), 5))
        opening.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 16384)
        opening.settimeout(10.0)
        opening.sendall((json.dumps({"op": "open", "token": endpoint["token"]}) + "\n").encode())

        # Read the first small chunk so the server starts draining the >5 MiB snapshot
        # while >4 MiB still sits in its Qt socket write queue.
        buf = bytearray()
        first = opening.recv(16384)
        assert first, "opening client disconnected immediately"
        buf.extend(first)

        # Commit small marker updates while the opening client's large snapshot drains.
        for i in range(5):
            active.send(
                op="edit",
                format="canonical",
                name="markers.update",
                payload={"ids": ["m0"], "patch": {"label": f"live-{i}"}},
                expectedRevision=active.revision,
                mutationId=f"large-snap-{i}",
            )
            active.update()

        # Finish reading the full snapshot plus all 5 broadcast events.
        lines = []
        while len(lines) < 6:
            while b"\n" in buf:
                nl = buf.index(b"\n")
                lines.append(bytes(buf[:nl]))
                del buf[:nl + 1]
                if len(lines) == 6:
                    break
            if len(lines) == 6:
                break
            chunk = opening.recv(65536)
            assert chunk, f"opening client was disconnected after {len(lines)} frames and {len(buf)} buffered bytes"
            buf.extend(chunk)

        snap = json.loads(lines[0])
        assert snap["type"] == "snapshot" and snap["revision"] == 0
        assert len(lines[0]) > 5 * 1024 * 1024
        for idx, raw in enumerate(lines[1:], start=1):
            ev = json.loads(raw)
            assert ev["type"] == "changed" and ev["revision"] == idx, ev
        print(f"PASS: opening subscriber drained {len(lines[0])} B snapshot across 5 concurrent edits")


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run these checks without Python optimization")
    test(sys.argv[1])
    test_isolation(sys.argv[1])
    test_native_fixtures(sys.argv[1], Path(__file__).resolve().parents[1] / "fixtures")
    test_drain_fairness_and_fast_pipelined_reader(sys.argv[1])
    test_slow_subscriber_write_stall_timeout(sys.argv[1])
    test_large_snapshot_survives_concurrent_edit(sys.argv[1])
