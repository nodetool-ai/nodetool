"""Warm two-client round trips on equivalent synthetic single-track timelines."""
import argparse
import math
import statistics
import time
from contextlib import ExitStack

from document_service import Client, clip, start


def run(binary, count, repeats, legacy=False):
    doc = {"tracks": [{"id": "v", "type": "video"}],
           "clips": [clip(f"clip-{i}", startMs=i * 4000) for i in range(count)]}
    middle = count // 2
    with start(binary, doc) as endpoint, ExitStack() as stack:
        ui, agent = Client(stack, endpoint), Client(stack, endpoint)
        times = []
        for i in range(10 + repeats):
            payload = dict(clipId=f"clip-{middle}", atMs=middle * 4000 + 2000)
            request = (dict(op="split_clip", **payload) if legacy
                       else dict(op="edit", name="splitClipAtTime", payload=payload))
            before = time.perf_counter_ns()
            ui.send(**request, mutationId=f"split-{i}", expectedRevision=i * 2)
            a, b = ui.receive(), agent.receive()
            elapsed = (time.perf_counter_ns() - before) / 1e6
            assert a == b and a["revision"] == 2 * i + 1 and len(a["inserted"]) == 2
            if i >= 10:
                times.append(elapsed)
            agent.send(op="undo", mutationId=f"undo-{i}", expectedRevision=i * 2 + 1)
            a, b = ui.receive(), agent.receive()
            assert a == b and a["revision"] == 2 * i + 2 and a["inserted"][0]["clip"]["id"] == f"clip-{middle}"
        times.sort()
        print(f"{count} clips, {repeats} splits, ms: median={statistics.median(times):.3f}, "
              f"p95={times[math.ceil(0.95 * repeats) - 1]:.3f}, p99={times[math.ceil(0.99 * repeats) - 1]:.3f}",
              flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary")
    parser.add_argument("repeats", type=int, nargs="?", default=100)
    parser.add_argument("--legacy", action="store_true", help="use the original split_clip request")
    options = parser.parse_args()
    for size in (100, 1000, 10000):
        run(options.binary, size, options.repeats, options.legacy)
