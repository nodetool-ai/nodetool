"""A recorded pass with a rejected attempt, a reconnect, and shared undo."""
import socket
import sys
from contextlib import ExitStack
from copy import deepcopy

from document_registry import TwoClients, fixture, track_row
from document_service import Client, start


def run(binary):
    document = fixture()
    with start(binary, document) as endpoint, ExitStack() as stack:
        clients = TwoClients(stack, endpoint)
        name = "writeTrackAutomationPass"
        clients.changed(name="setTrackAutomationMode", payload={"trackId": "a", "mode": "write"}, format="canonical")
        samples = [{"timeMs": t * 10, "value": -6 - 6 * (t % 2)} for t in range(500)]
        payload = {"trackId": "a", "param": "volumeDb", "wasWrite": True,
                   "pass": {"startMs": 0, "endMs": 4990, "samples": samples}}
        malformed = deepcopy(payload)
        malformed["pass"]["samples"][1]["timeMs"] = 0
        clients.refused("invalid_payload", name=name, payload=malformed, format="canonical")

        clients.changed(name="setTrackLocked", payload={"trackId": "a", "locked": True})
        clients.refused("edit_refused", name=name, payload=payload, format="canonical")
        _, before = clients.changed(name="setTrackLocked", payload={"trackId": "a", "locked": False})

        # A writer can lose its receipt after the service commits. The exact
        # retry from a new connection still identifies the original write.
        writer = Client(stack, endpoint)
        request = {"op": "edit", "name": name, "payload": payload, "format": "canonical",
                   "expectedRevision": writer.revision, "mutationId": "recording"}
        writer.send(**request)
        assert clients.ui.update() == clients.agent.update()
        writer.sock.shutdown(socket.SHUT_RDWR)
        reopened = Client(stack, endpoint)
        reopened.send(**request)
        assert reopened.receive() == {
            "type": "replay", "revision": 4, "mutationId": request["mutationId"],
        }
        track = track_row(clients.read(), "a")
        assert track["automationMode"] == "latch"
        lane, = track["automation"]
        assert lane["target"] == {"kind": "mixer", "param": "volumeDb"}
        points = lane["points"]
        assert points[:len(samples)] == samples
        assert points[-1]["timeMs"] == 5190
        assert clients.changed("undo")[1] == before
        track = track_row(clients.changed("redo")[1], "a")
        assert track["automation"] == [lane] and track["automationMode"] == "latch"
        print("PASS: long recording, rejection leaves draft intact, reconnect replay, shared undo and redo")


if __name__ == "__main__":
    run(sys.argv[1])
