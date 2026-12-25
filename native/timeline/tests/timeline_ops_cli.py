"""Regression checks for timeline-ops CLI framing, I/O errors, batching, and --jsonl."""
import json
import os
import signal
import subprocess
import sys
import tempfile
from pathlib import Path


def run_cli(binary, args=(), stdin_bytes=b"", env=None):
    return subprocess.run(
        [binary, *args],
        input=stdin_bytes,
        capture_output=True,
        env=env,
        timeout=10,
    )


def test_cli_flags_and_parse_errors(binary):
    # TOPS-LOCK-4: unexpected CLI arguments return exit 2.
    r = run_cli(binary, ["--help", "/nonexistent/path"], b'{"fn":"snap","args":[100,[95],10,1]}')
    assert r.returncode == 2 and r.stderr, (r.returncode, r.stdout, r.stderr)

    r = run_cli(binary, ["--unknown-flag"], b'{"fn":"snap","args":[100,[95],10,1]}')
    assert r.returncode == 2 and r.stderr, (r.returncode, r.stdout, r.stderr)

    # Empty, malformed, NUL, and non-object JSON return exit 2.
    for bad in (b"", b"   \n", b"{bad", b"\x00\xff\xfe", b"[]", b"42", b'{"fn":123,"args":[]}', b'{"fn":"snap","args":{}}'):
        r = run_cli(binary, [], bad)
        assert r.returncode == 2 and r.stderr, (bad, r.returncode, r.stdout, r.stderr)

    # TOPS-LOCK-4: stdin from a directory (EISDIR) returns exit 2.
    if os.name == "posix":
        with tempfile.TemporaryDirectory() as tmp:
            fd = os.open(tmp, os.O_RDONLY)
            try:
                r = subprocess.run([binary], stdin=fd, capture_output=True, timeout=10)
            finally:
                os.close(fd)
            assert r.returncode == 2 and r.stderr, (r.returncode, r.stdout, r.stderr)

    # TOPS-LOCK-4: args arity & type mismatch returns domain error JSON (not silent coercion).
    r = run_cli(binary, [], json.dumps({"fn": "rateStretchClips", "args": [123, "bad", None, {}, True]}).encode())
    assert r.returncode == 0, (r.returncode, r.stderr)
    body = json.loads(r.stdout)
    assert "error" in body and "result" not in body, body

    r = run_cli(binary, [], json.dumps({"fn": "snap", "args": [100]}).encode())
    assert r.returncode == 0
    body = json.loads(r.stdout)
    assert "error" in body, body

    # ASTRA-R3-CORE-2: sub-epsilon looped clip in storeAction/trimClipStart must not crash or UB.
    sub_eps_clip = {
        "id": "sub-eps-loop",
        "trackId": "v1",
        "name": "sub-eps-loop",
        "startMs": 10.0,
        "durationMs": 0.000001,
        "loopLengthMs": 0.0000005,
        "mediaType": "video",
        "sourceType": "imported",
        "status": "generated",
        "versions": [],
    }
    state = {
        "clips": [sub_eps_clip],
        "tracks": [{"id": "v1", "type": "video", "locked": False}],
        "linkedSelection": False,
    }
    r = run_cli(
        binary,
        [],
        json.dumps({"fn": "storeAction", "args": [state, "trimClipStart", "sub-eps-loop", -0.0000002]}).encode(),
    )
    assert r.returncode == 0, (r.returncode, r.stdout, r.stderr)
    body = json.loads(r.stdout)
    assert body == {"result": [sub_eps_clip]}, body


def test_stdin_cap(binary):
    # TOPS-PERF-6: stdin byte limit is enforced cleanly with exit 2.
    payload = json.dumps({"fn": "snap", "args": [100, [0, 95, 200], 10, 1]}).encode()
    r = run_cli(binary, ["--max-input-bytes", "16"], payload)
    assert r.returncode == 2 and b"maximum input size" in r.stderr, (r.returncode, r.stderr)


def test_stdout_write_failure(binary):
    # TOPS-LOCK-3: EBADF on stdout returns exit 3 + stderr diagnostic.
    if os.name != "posix":
        return
    payload = b'{"fn":"snap","args":[100,[0,95,200],10,1]}'
    with tempfile.TemporaryFile() as ro_src:
        ro_fd = os.open("/dev/null", os.O_RDONLY)
        try:
            r = subprocess.run(
                [binary],
                input=payload,
                stdout=ro_fd,
                stderr=subprocess.PIPE,
                timeout=10,
            )
        finally:
            os.close(ro_fd)
    assert r.returncode == 3 and r.stderr, (r.returncode, r.stderr)

    # EPIPE with SIGPIPE ignored also returns exit 3.
    def ignore_sigpipe():
        signal.signal(signal.SIGPIPE, signal.SIG_IGN)

    r_fd, w_fd = os.pipe()
    os.close(r_fd)
    try:
        r = subprocess.run(
            [binary],
            input=payload,
            stdout=w_fd,
            stderr=subprocess.PIPE,
            preexec_fn=ignore_sigpipe,
            timeout=10,
        )
    finally:
        os.close(w_fd)
    assert r.returncode == 3 and r.stderr, (r.returncode, r.stderr)


def test_batch_and_jsonl(binary):
    # TOPS-PERF-3: {"calls":[...]} batch mode.
    batch = {
        "calls": [
            {"fn": "snap", "args": [100, [0, 95, 200], 10, 1]},
            {"fn": "snap", "args": [150, [0, 95, 200], 10, 1]},
        ]
    }
    r = run_cli(binary, [], json.dumps(batch).encode())
    assert r.returncode == 0, r.stderr
    assert json.loads(r.stdout) == {"result": [95, 150]}, r.stdout

    # TOPS-PERF-3: interactive --jsonl persistent mode responds per line before EOF.
    proc = subprocess.Popen(
        [binary, "--jsonl"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        for t, expected in ((100, 95), (198, 200), (150, 150)):
            req = json.dumps({"fn": "snap", "args": [t, [0, 95, 200], 10, 1]}).encode() + b"\n"
            proc.stdin.write(req)
            proc.stdin.flush()
            line = proc.stdout.readline()
            assert line, proc.stderr.read()
            assert json.loads(line) == {"result": expected}, line
        proc.stdin.close()
        assert proc.wait(timeout=5) == 0, proc.stderr.read()
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=5)


if __name__ == "__main__":
    binary = sys.argv[1]
    test_cli_flags_and_parse_errors(binary)
    test_stdin_cap(binary)
    test_stdout_write_failure(binary)
    test_batch_and_jsonl(binary)
    print("PASS: timeline-ops CLI flags, parse/IO errors, stdin cap, batch, and --jsonl")
