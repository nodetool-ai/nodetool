#!/usr/bin/env python3
"""Mock Python 3 stdio worker speaking the NodeTool bridge protocol v4/v5.

Wire format: [4-byte big-endian unsigned length][MsgPack payload] on stdin/stdout.
Readiness: prints "NODETOOL_STDIO_READY" on stderr.
Zero third-party dependencies (includes a minimal stdlib MsgPack codec).
"""

import argparse
import hashlib
import os
import struct
import subprocess
import sys
import threading
import time

# ---------------------------------------------------------------------------
# Minimal pure-Python MsgPack codec (supports all bridge frame types)
# ---------------------------------------------------------------------------


def packb(obj) -> bytes:
    out = bytearray()
    _pack_into(obj, out)
    return bytes(out)


def _pack_into(obj, out: bytearray) -> None:
    if obj is None:
        out.append(0xC0)
    elif isinstance(obj, bool):
        out.append(0xC3 if obj else 0xC2)
    elif isinstance(obj, int):
        if 0 <= obj <= 0x7F:
            out.append(obj)
        elif -32 <= obj < 0:
            out.append(obj & 0xFF)
        elif 0 <= obj <= 0xFF:
            out.extend(struct.pack(">BB", 0xCC, obj))
        elif 0 <= obj <= 0xFFFF:
            out.extend(struct.pack(">BH", 0xCD, obj))
        elif 0 <= obj <= 0xFFFFFFFF:
            out.extend(struct.pack(">BI", 0xCE, obj))
        elif 0 <= obj <= 0xFFFFFFFFFFFFFFFF:
            out.extend(struct.pack(">BQ", 0xCF, obj))
        elif -128 <= obj < 0:
            out.extend(struct.pack(">Bb", 0xD0, obj))
        elif -32768 <= obj < 0:
            out.extend(struct.pack(">Bh", 0xD1, obj))
        elif -2147483648 <= obj < 0:
            out.extend(struct.pack(">Bi", 0xD2, obj))
        else:
            out.extend(struct.pack(">Bq", 0xD3, obj))
    elif isinstance(obj, float):
        out.extend(struct.pack(">Bd", 0xCB, obj))
    elif isinstance(obj, (bytes, bytearray, memoryview)):
        raw = bytes(obj)
        n = len(raw)
        if n <= 0xFF:
            out.extend(struct.pack(">BB", 0xC4, n))
        elif n <= 0xFFFF:
            out.extend(struct.pack(">BH", 0xC5, n))
        else:
            out.extend(struct.pack(">BI", 0xC6, n))
        out.extend(raw)
    elif isinstance(obj, str):
        raw = obj.encode("utf-8")
        n = len(raw)
        if n <= 31:
            out.append(0xA0 | n)
        elif n <= 0xFF:
            out.extend(struct.pack(">BB", 0xD9, n))
        elif n <= 0xFFFF:
            out.extend(struct.pack(">BH", 0xDA, n))
        else:
            out.extend(struct.pack(">BI", 0xDB, n))
        out.extend(raw)
    elif isinstance(obj, (list, tuple)):
        n = len(obj)
        if n <= 15:
            out.append(0x90 | n)
        elif n <= 0xFFFF:
            out.extend(struct.pack(">BH", 0xDC, n))
        else:
            out.extend(struct.pack(">BI", 0xDD, n))
        for item in obj:
            _pack_into(item, out)
    elif isinstance(obj, dict):
        n = len(obj)
        if n <= 15:
            out.append(0x80 | n)
        elif n <= 0xFFFF:
            out.extend(struct.pack(">BH", 0xDE, n))
        else:
            out.extend(struct.pack(">BI", 0xDF, n))
        for k, v in obj.items():
            _pack_into(k, out)
            _pack_into(v, out)
    else:
        raise TypeError(f"Unsupported MsgPack type: {type(obj)!r}")


def unpackb(data: bytes):
    val, _ = _unpack_at(memoryview(data), 0)
    return val


def _unpack_at(buf: memoryview, pos: int):
    b = buf[pos]
    pos += 1
    if b <= 0x7F:
        return b, pos
    if b >= 0xE0:
        return b - 0x100, pos
    if 0x80 <= b <= 0x8F:
        return _unpack_map(buf, pos, b & 0x0F)
    if 0x90 <= b <= 0x9F:
        return _unpack_array(buf, pos, b & 0x0F)
    if 0xA0 <= b <= 0xBF:
        n = b & 0x1F
        return bytes(buf[pos : pos + n]).decode("utf-8"), pos + n
    if b == 0xC0:
        return None, pos
    if b == 0xC2:
        return False, pos
    if b == 0xC3:
        return True, pos
    if b == 0xC4:
        n = buf[pos]
        pos += 1
        return bytes(buf[pos : pos + n]), pos + n
    if b == 0xC5:
        (n,) = struct.unpack_from(">H", buf, pos)
        pos += 2
        return bytes(buf[pos : pos + n]), pos + n
    if b == 0xC6:
        (n,) = struct.unpack_from(">I", buf, pos)
        pos += 4
        return bytes(buf[pos : pos + n]), pos + n
    if b == 0xCA:
        (val,) = struct.unpack_from(">f", buf, pos)
        return val, pos + 4
    if b == 0xCB:
        (val,) = struct.unpack_from(">d", buf, pos)
        return val, pos + 8
    if b == 0xCC:
        return buf[pos], pos + 1
    if b == 0xCD:
        (val,) = struct.unpack_from(">H", buf, pos)
        return val, pos + 2
    if b == 0xCE:
        (val,) = struct.unpack_from(">I", buf, pos)
        return val, pos + 4
    if b == 0xCF:
        (val,) = struct.unpack_from(">Q", buf, pos)
        return val, pos + 8
    if b == 0xD0:
        (val,) = struct.unpack_from(">b", buf, pos)
        return val, pos + 1
    if b == 0xD1:
        (val,) = struct.unpack_from(">h", buf, pos)
        return val, pos + 2
    if b == 0xD2:
        (val,) = struct.unpack_from(">i", buf, pos)
        return val, pos + 4
    if b == 0xD3:
        (val,) = struct.unpack_from(">q", buf, pos)
        return val, pos + 8
    if b == 0xD9:
        n = buf[pos]
        pos += 1
        return bytes(buf[pos : pos + n]).decode("utf-8"), pos + n
    if b == 0xDA:
        (n,) = struct.unpack_from(">H", buf, pos)
        pos += 2
        return bytes(buf[pos : pos + n]).decode("utf-8"), pos + n
    if b == 0xDB:
        (n,) = struct.unpack_from(">I", buf, pos)
        pos += 4
        return bytes(buf[pos : pos + n]).decode("utf-8"), pos + n
    if b == 0xDC:
        (n,) = struct.unpack_from(">H", buf, pos)
        return _unpack_array(buf, pos + 2, n)
    if b == 0xDD:
        (n,) = struct.unpack_from(">I", buf, pos)
        return _unpack_array(buf, pos + 4, n)
    if b == 0xDE:
        (n,) = struct.unpack_from(">H", buf, pos)
        return _unpack_map(buf, pos + 2, n)
    if b == 0xDF:
        (n,) = struct.unpack_from(">I", buf, pos)
        return _unpack_map(buf, pos + 4, n)
    raise ValueError(f"Unsupported MsgPack lead byte: 0x{b:02x}")


def _unpack_array(buf: memoryview, pos: int, n: int):
    items = []
    for _ in range(n):
        v, pos = _unpack_at(buf, pos)
        items.append(v)
    return items, pos


def _unpack_map(buf: memoryview, pos: int, n: int):
    d = {}
    for _ in range(n):
        k, pos = _unpack_at(buf, pos)
        v, pos = _unpack_at(buf, pos)
        d[k] = v
    return d, pos


# ---------------------------------------------------------------------------
# Mock Worker Implementation
# ---------------------------------------------------------------------------

NODES = [
    {
        "node_type": "test.echo_node",
        "title": "Echo Node",
        "description": "Echoes inputs, blobs, identity, and secrets",
        "properties": [],
        "outputs": [{"name": "output", "type": {"type": "any"}}],
        "required_settings": ["API_KEY"],
        "requires_vram_gb": 1.5,
    },
    {
        "node_type": "test.image_invert",
        "title": "Image Invert",
        "description": "Inverts input image bytes and returns chunked blob",
        "properties": [],
        "outputs": [{"name": "image", "type": {"type": "ImageRef"}}],
        "required_settings": [],
    },
    {
        "node_type": "test.nested_blobs",
        "title": "Nested Blobs",
        "description": "Returns nested blob:// references and forbidden keys",
        "properties": [],
        "outputs": [{"name": "items", "type": {"type": "list"}}],
        "required_settings": [],
    },
    {
        "node_type": "test.progress_and_updates",
        "title": "Progress and Updates",
        "description": "Emits progress, log_update, and binary_update events",
        "properties": [],
        "outputs": [{"name": "text", "type": {"type": "str"}}],
        "required_settings": [],
    },
    {
        "node_type": "test.stream_node",
        "title": "Stream Node",
        "description": "Streams multiple chunks over execute.stream",
        "properties": [],
        "outputs": [{"name": "chunk", "type": {"type": "str"}}],
        "required_settings": [],
        "is_streaming_output": True,
    },
    {
        "node_type": "test.cancellable_node",
        "title": "Cancellable Node",
        "description": "Waits until cancelled",
        "properties": [],
        "outputs": [{"name": "text", "type": {"type": "str"}}],
        "required_settings": [],
    },
    {
        "node_type": "huggingface.gated_node",
        "title": "HuggingFace Gated Node",
        "description": "Verifies implicit HF_TOKEN injection",
        "properties": [],
        "outputs": [{"name": "secrets_seen", "type": {"type": "dict"}}],
        "required_settings": ["CUSTOM_SETTING"],
    },
    {
        "node_type": "test.inspect_state",
        "title": "Inspect State",
        "description": "Returns recorded worker lifecycle events",
        "properties": [],
        "outputs": [{"name": "state", "type": {"type": "dict"}}],
        "required_settings": [],
    },
    {
        "node_type": "test.inactivity_node",
        "title": "Inactivity Timeout Node",
        "description": "Tests inactivity-reset vs silent timeout",
        "properties": [],
        "outputs": [{"name": "ok", "type": {"type": "bool"}}],
        "required_settings": [],
    },
    {
        "node_type": "huggingface.echo_image",
        "title": "Echo Image",
        "description": "Reads an image ref, verifies HF_TOKEN, emits progress/log, outputs processed image",
        "properties": [
            {"name": "image", "type": {"type": "ImageRef"}},
            {"name": "prompt", "type": {"type": "str"}, "default": ""},
        ],
        "outputs": [
            {"name": "image", "type": {"type": "ImageRef"}},
            {"name": "summary", "type": {"type": "str"}},
        ],
        "required_settings": [],
    },
    {
        "node_type": "test.bad_blob_digest",
        "title": "Bad Blob Digest",
        "description": "Tests missing/empty/mismatched SHA-256 and max result blob bytes",
        "properties": [],
        "outputs": [{"name": "image", "type": {"type": "ImageRef"}}],
        "required_settings": [],
    },
    {
        "node_type": "test.burst_stream",
        "title": "Burst Stream",
        "description": "Emits many chunks/events rapidly to test stream queue capacity",
        "properties": [],
        "outputs": [{"name": "chunk", "type": {"type": "str"}}],
        "required_settings": [],
        "is_streaming_output": True,
    },
    {
        "node_type": "test.traceback_error",
        "title": "Traceback Error",
        "description": "Returns an error frame with a Python traceback",
        "properties": [],
        "outputs": [{"name": "text", "type": {"type": "str"}}],
        "required_settings": [],
    },
    {
        "node_type": "test.crash_worker",
        "title": "Crash Worker",
        "description": "Abruptly exits or closes stdin to test disconnect and reaping",
        "properties": [],
        "outputs": [{"name": "text", "type": {"type": "str"}}],
        "required_settings": [],
    },
    {
        "node_type": "test.block_until_cancelled",
        "title": "Block Until Cancelled",
        "description": "Blocks silently until cancelled or worker exits",
        "properties": [],
        "outputs": [{"name": "text", "type": {"type": "str"}}],
        "required_settings": [],
    },
]

WORKER_TAG = ""
STATUS_MODE = "v5"
DISCOVER_DELAY_MS = 0
HANG_STDIN = False
SPAWN_PIPE_HOLDER = False

stdout_lock = threading.Lock()
state_lock = threading.Lock()
state = {
    "job_starts": [],
    "job_ends": [],
    "cancelled_ids": [],
    "evicted_requests": [],
    "seen_execute_ids": set(),
    "cancel_before_execute": [],
}
cancel_events: dict[str, threading.Event] = {}


def send_frame(msg: dict) -> None:
    payload = packb(msg)
    header = struct.pack(">I", len(payload))
    with stdout_lock:
        sys.stdout.buffer.write(header)
        sys.stdout.buffer.write(payload)
        sys.stdout.buffer.flush()


def send_chunked_blob(req_id: str, name: str, data: bytes, chunk_size: int = 7) -> None:
    send_frame({"type": "blob.start", "request_id": req_id, "data": {"name": name, "size": len(data)}})
    offset = 0
    while offset < len(data):
        part = data[offset : offset + chunk_size]
        send_frame(
            {
                "type": "blob.chunk",
                "request_id": req_id,
                "data": {"name": name, "offset": offset, "bytes": part},
            }
        )
        offset += len(part)
    digest = hashlib.sha256(data).hexdigest()
    send_frame(
        {
            "type": "blob.end",
            "request_id": req_id,
            "data": {"name": name, "size": len(data), "sha256": digest},
        }
    )


def handle_execute(req_id: str, data: dict, is_stream: bool, cancel_ev: threading.Event) -> None:
    try:
        node_type = data.get("node_type", "")
        fields = data.get("fields", {})
        secrets = data.get("secrets", {})
        blobs = data.get("blobs", {})
        use_chunked = data.get("blob_transfer") == "chunked-v1"

        if node_type == "test.echo_node":
            blob_sizes = {}
            for k, v in blobs.items():
                if isinstance(v, list):
                    blob_sizes[k] = [len(item) for item in v]
                else:
                    blob_sizes[k] = len(v)
            send_frame(
                {
                    "type": "result",
                    "request_id": req_id,
                    "data": {
                        "outputs": {
                            "fields": fields,
                            "secrets": secrets,
                            "blob_sizes": blob_sizes,
                            "blob_transfer": data.get("blob_transfer"),
                            "worker_tag": WORKER_TAG,
                            "pid": os.getpid(),
                            "identity": {
                                "node_id": data.get("node_id"),
                                "job_id": data.get("job_id"),
                                "workflow_id": data.get("workflow_id"),
                                "user_id": data.get("user_id"),
                                "requires_vram_gb": data.get("requires_vram_gb"),
                            },
                        },
                        "blobs": {},
                    },
                }
            )
            return

        if node_type == "test.image_invert":
            raw = blobs.get("image", b"")
            inverted = bytes((b ^ 0xFF) for b in raw)
            if use_chunked:
                send_chunked_blob(req_id, "image", inverted, chunk_size=5)
                out_blobs = {}
            else:
                out_blobs = {"image": inverted}
            send_frame(
                {
                    "type": "result",
                    "request_id": req_id,
                    "data": {
                        "outputs": {
                            "image": {
                                "type": "image",
                                "format": "webp",
                                "width": 4,
                                "height": 4,
                            }
                        },
                        "blobs": out_blobs,
                    },
                }
            )
            return

        if node_type == "test.nested_blobs":
            send_frame(
                {
                    "type": "result",
                    "request_id": req_id,
                    "data": {
                        "outputs": {
                            "items": [
                                {"type": "image", "uri": "blob://nested_0", "format": "png", "label": "first"},
                                {"type": "audio", "uri": "blob://nested_1", "label": "second"},
                            ],
                            "__proto__": {"polluted": True},
                            "constructor": "bad",
                            "prototype": "bad",
                        },
                        "blobs": {
                            "nested_0": b"PNG_BYTES_0",
                            "nested_1": b"WAV_BYTES_1",
                            "__proto__": b"BAD_BLOB",
                        },
                    },
                }
            )
            return

        if node_type == "test.progress_and_updates":
            send_frame({"type": "progress", "request_id": req_id, "data": {"progress": 1, "total": 3}})
            send_frame(
                {
                    "type": "update",
                    "request_id": req_id,
                    "data": {
                        "type": "log_update",
                        "node_name": "ProgressNode",
                        "content": "step one",
                        "severity": "info",
                    },
                }
            )
            send_frame(
                {
                    "type": "update",
                    "request_id": req_id,
                    "data": {
                        "type": "binary_update",
                        "output_name": "preview",
                        "binary": b"\x01\x02\x03\x04",
                    },
                }
            )
            send_frame({"type": "progress", "request_id": req_id, "data": {"progress": 3, "total": 3}})
            send_frame(
                {
                    "type": "result",
                    "request_id": req_id,
                    "data": {"outputs": {"text": "finished"}, "blobs": {}},
                }
            )
            return

        if node_type == "test.stream_node":
            count = int(fields.get("count", 3))
            send_frame({"type": "progress", "request_id": req_id, "data": {"progress": 0, "total": count}})
            for idx in range(count):
                if cancel_ev.is_set():
                    send_frame({"type": "error", "request_id": req_id, "data": {"error": "cancelled"}})
                    return
                send_frame(
                    {
                        "type": "chunk",
                        "request_id": req_id,
                        "data": {"outputs": {"chunk": f"part-{idx}", "index": idx}, "blobs": {}},
                    }
                )
                send_frame({"type": "progress", "request_id": req_id, "data": {"progress": idx + 1, "total": count}})
            send_frame({"type": "result", "request_id": req_id, "data": {"outputs": {}, "blobs": {}}})
            return

        if node_type == "test.cancellable_node":
            step = 0
            while not cancel_ev.is_set() and step < 200:
                step += 1
                send_frame({"type": "progress", "request_id": req_id, "data": {"progress": step, "total": 200}})
                cancel_ev.wait(0.025)
            if cancel_ev.is_set():
                send_frame({"type": "error", "request_id": req_id, "data": {"error": "cancelled by host"}})
            else:
                send_frame({"type": "result", "request_id": req_id, "data": {"outputs": {"text": "done"}, "blobs": {}}})
            return

        if node_type == "huggingface.gated_node":
            send_frame(
                {
                    "type": "result",
                    "request_id": req_id,
                    "data": {"outputs": {"secrets_seen": secrets}, "blobs": {}},
                }
            )
            return

        if node_type == "test.inspect_state":
            with state_lock:
                snapshot = {
                    "job_starts": list(state["job_starts"]),
                    "job_ends": list(state["job_ends"]),
                    "cancelled_ids": list(state["cancelled_ids"]),
                    "evicted_requests": list(state["evicted_requests"]),
                    "cancel_before_execute": list(state["cancel_before_execute"]),
                }
            send_frame(
                {
                    "type": "result",
                    "request_id": req_id,
                    "data": {"outputs": {"state": snapshot}, "blobs": {}},
                }
            )
            return

        if node_type == "test.bad_blob_digest":
            mode = str(fields.get("mode", "missing"))
            payload_bytes = b"0123456789abcdef"
            declared_size = int(fields.get("size", len(payload_bytes)))
            send_frame({"type": "blob.start", "request_id": req_id, "data": {"name": "image", "size": declared_size}})
            if mode == "oversized":
                # Wait briefly for host to reject blob.start and send cancel.
                cancel_ev.wait(1.0)
                return
            send_frame(
                {
                    "type": "blob.chunk",
                    "request_id": req_id,
                    "data": {"name": "image", "offset": 0, "bytes": payload_bytes},
                }
            )
            end_data = {"name": "image", "size": len(payload_bytes)}
            if mode == "empty":
                end_data["sha256"] = ""
            elif mode == "mismatch":
                end_data["sha256"] = "0" * 64
            elif mode == "non_string":
                end_data["sha256"] = 12345
            # mode == "missing" omits sha256 entirely
            send_frame({"type": "blob.end", "request_id": req_id, "data": end_data})
            send_frame(
                {
                    "type": "result",
                    "request_id": req_id,
                    "data": {"outputs": {"image": {"type": "image", "format": "png"}}, "blobs": {}},
                }
            )
            return

        if node_type == "test.burst_stream":
            count = int(fields.get("count", 10))
            payload_bytes = int(fields.get("payload_bytes", 16))
            event_count = int(fields.get("event_count", 0))
            for i in range(event_count):
                if cancel_ev.is_set():
                    return
                send_frame({"type": "progress", "request_id": req_id, "data": {"progress": i, "total": event_count}})
            chunk_str = "x" * max(1, payload_bytes)
            for idx in range(count):
                if cancel_ev.is_set():
                    return
                send_frame(
                    {
                        "type": "chunk",
                        "request_id": req_id,
                        "data": {"outputs": {"chunk": f"{idx}:{chunk_str}"}, "blobs": {}},
                    }
                )
            if not cancel_ev.is_set():
                send_frame({"type": "result", "request_id": req_id, "data": {"outputs": {}, "blobs": {}}})
            return

        if node_type == "test.traceback_error":
            send_frame(
                {
                    "type": "error",
                    "request_id": req_id,
                    "data": {
                        "error": "ValueError: bad input",
                        "traceback": (
                            'Traceback (most recent call last):\n'
                            '  File "mock_node.py", line 99, in run\n'
                            '    raise ValueError("bad input")\n'
                            'ValueError: bad input\n'
                        ),
                    },
                }
            )
            return

        if node_type == "test.crash_worker":
            action = str(fields.get("action", "exit"))
            if action == "close_stdin_only":
                # Close stdin fd while keeping stdout open so a subsequent host
                # write hits EPIPE before stdout sees EOF!
                os.close(0)
                time.sleep(5.0)
                os._exit(1)
            else:
                os._exit(2)

        if node_type == "test.block_until_cancelled":
            delay_s = float(fields.get("delay_s", 5.0))
            cancel_ev.wait(delay_s)
            if cancel_ev.is_set():
                send_frame({"type": "error", "request_id": req_id, "data": {"error": "cancelled"}})
            else:
                send_frame({"type": "result", "request_id": req_id, "data": {"outputs": {"text": "done"}, "blobs": {}}})
            return

        if node_type == "test.inactivity_node":
            mode = fields.get("behavior", "heartbeat")
            if mode == "heartbeat":
                # Emit 4 progress frames spaced 60ms apart (total ~240ms > 180ms timeout)
                for i in range(4):
                    if cancel_ev.is_set():
                        send_frame({"type": "error", "request_id": req_id, "data": {"error": "cancelled"}})
                        return
                    send_frame({"type": "progress", "request_id": req_id, "data": {"progress": i + 1, "total": 4}})
                    cancel_ev.wait(0.06)
                send_frame({"type": "result", "request_id": req_id, "data": {"outputs": {"ok": True}, "blobs": {}}})
            else:
                # Stay silent until cancelled or 2s passes
                cancel_ev.wait(2.0)
                if not cancel_ev.is_set():
                    send_frame({"type": "result", "request_id": req_id, "data": {"outputs": {"ok": True}, "blobs": {}}})
            return

        if node_type == "huggingface.echo_image":
            raw = blobs.get("image", b"")
            prompt = str(fields.get("prompt", ""))
            hf_token = secrets.get("HF_TOKEN", "")
            send_frame({"type": "progress", "request_id": req_id, "data": {"progress": 1, "total": 2}})
            send_frame(
                {
                    "type": "update",
                    "request_id": req_id,
                    "data": {
                        "type": "log_update",
                        "node_name": "huggingface.echo_image",
                        "content": f"processing {len(raw)} bytes for prompt={prompt}",
                        "severity": "info",
                    },
                }
            )
            transformed = bytes((b ^ 0x5A) for b in raw)
            if use_chunked:
                send_chunked_blob(req_id, "image", transformed, chunk_size=4)
                out_blobs = {}
            else:
                out_blobs = {"image": transformed}
            send_frame({"type": "progress", "request_id": req_id, "data": {"progress": 2, "total": 2}})
            send_frame(
                {
                    "type": "result",
                    "request_id": req_id,
                    "data": {
                        "outputs": {
                            "image": {"type": "image", "format": "png"},
                            "summary": f"prompt={prompt}|bytes={len(raw)}|hf={hf_token}",
                        },
                        "blobs": out_blobs,
                    },
                }
            )
            return

        send_frame(
            {
                "type": "error",
                "request_id": req_id,
                "data": {"error": f"Unknown test node_type: {node_type}"},
            }
        )
    except Exception as exc:
        send_frame({"type": "error", "request_id": req_id, "data": {"error": str(exc)}})
    finally:
        with state_lock:
            cancel_events.pop(req_id, None)


def read_exact(n: int) -> bytes | None:
    buf = bytearray()
    while len(buf) < n:
        chunk = sys.stdin.buffer.read(n - len(buf))
        if not chunk:
            return None
        buf.extend(chunk)
    return bytes(buf)


def main() -> int:
    global WORKER_TAG, STATUS_MODE, DISCOVER_DELAY_MS, HANG_STDIN, SPAWN_PIPE_HOLDER
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--tag", default="")
    parser.add_argument("--status-mode", default="v5")
    parser.add_argument("--discover-delay-ms", type=int, default=0)
    parser.add_argument("--hang-stdin", action="store_true")
    parser.add_argument("--spawn-pipe-holder", action="store_true")
    parsed, _ = parser.parse_known_args()
    WORKER_TAG = parsed.tag
    STATUS_MODE = parsed.status_mode
    DISCOVER_DELAY_MS = parsed.discover_delay_ms
    HANG_STDIN = parsed.hang_stdin
    SPAWN_PIPE_HOLDER = parsed.spawn_pipe_holder

    if SPAWN_PIPE_HOLDER:
        # Spawn a descendant inheriting stdout and stderr that sleeps for 30s
        # so parent shutdown must not hang waiting for EOF from the descendant.
        subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(30)"],
            stdin=subprocess.DEVNULL,
            stdout=sys.stdout,
            stderr=sys.stderr,
        )

    sys.stderr.write("mock_python_worker starting\n")
    sys.stderr.write("NODETOOL_STDIO_READY\n")
    sys.stderr.flush()

    workers: list[threading.Thread] = []
    status_answered = False
    while True:
        if HANG_STDIN and status_answered:
            # Stop reading stdin completely while remaining alive so host writes
            # fill the pipe buffer and block unless writes are interruptible.
            time.sleep(30.0)
            break
        hdr = read_exact(4)
        if hdr is None:
            break
        (length,) = struct.unpack(">I", hdr)
        payload = read_exact(length)
        if payload is None:
            break
        msg = unpackb(payload)
        msg_type = msg.get("type")
        req_id = msg.get("request_id", "")
        data = msg.get("data", {})

        if msg_type == "discover":
            if DISCOVER_DELAY_MS > 0:
                time.sleep(DISCOVER_DELAY_MS / 1000.0)
            send_frame(
                {
                    "type": "discover",
                    "request_id": req_id,
                    "data": {
                        "protocol_version": 5,
                        "nodes": NODES,
                        "load_errors": [],
                    },
                }
            )
        elif msg_type == "worker.status":
            status_answered = True
            if STATUS_MODE == "fail":
                send_frame(
                    {
                        "type": "error",
                        "request_id": req_id,
                        "data": {"error": "worker.status unsupported"},
                    }
                )
            elif STATUS_MODE == "v4":
                send_frame(
                    {
                        "type": "result",
                        "request_id": req_id,
                        "data": {
                            "protocol_version": 4,
                            "node_count": len(NODES),
                            "provider_count": 0,
                            "namespaces": ["test", "huggingface"],
                            "load_errors": [],
                            "transport": "stdio",
                            "max_frame_size": 256 * 1024 * 1024,
                            "model_prepare_backends": [],
                        },
                    }
                )
            else:
                send_frame(
                    {
                        "type": "result",
                        "request_id": req_id,
                        "data": {
                            "protocol_version": 5,
                            "node_count": len(NODES),
                            "provider_count": 0,
                            "namespaces": ["test", "huggingface"],
                            "load_errors": [],
                            "transport": "stdio",
                            "max_frame_size": 256 * 1024 * 1024,
                            "model_prepare_backends": [],
                        },
                    }
                )
        elif msg_type == "job.start":
            with state_lock:
                state["job_starts"].append(data)
            send_frame({"type": "result", "request_id": req_id, "data": {"ok": True}})
        elif msg_type == "job.end":
            with state_lock:
                state["job_ends"].append(data)
            send_frame({"type": "result", "request_id": req_id, "data": {"ok": True}})
        elif msg_type == "models.evict":
            if data.get("job_id") == "__trigger_traceback_error__":
                send_frame(
                    {
                        "type": "error",
                        "request_id": req_id,
                        "data": {
                            "error": "RuntimeError: evict failed",
                            "traceback": 'Traceback (most recent call last):\n  File "evict.py", line 12\nRuntimeError: evict failed\n',
                        },
                    }
                )
                continue
            with state_lock:
                state["evicted_requests"].append(data)
            send_frame(
                {
                    "type": "result",
                    "request_id": req_id,
                    "data": {"evicted": ["model-a", "model-b"], "freed_vram_gb": 4.5},
                }
            )
        elif msg_type == "cancel":
            with state_lock:
                if req_id not in state["seen_execute_ids"]:
                    state["cancel_before_execute"].append(req_id)
                state["cancelled_ids"].append(req_id)
                ev = cancel_events.get(req_id)
            if ev is not None:
                ev.set()
        elif msg_type in ("execute", "execute.stream"):
            ev = threading.Event()
            with state_lock:
                state["seen_execute_ids"].add(req_id)
                cancel_events[req_id] = ev
            t = threading.Thread(
                target=handle_execute,
                args=(req_id, data, msg_type == "execute.stream", ev),
                daemon=True,
            )
            workers.append(t)
            t.start()
        else:
            send_frame(
                {
                    "type": "error",
                    "request_id": req_id,
                    "data": {"error": f"Unknown message type: {msg_type}"},
                }
            )

    for ev in list(cancel_events.values()):
        ev.set()
    for t in workers:
        t.join(timeout=1.0)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
