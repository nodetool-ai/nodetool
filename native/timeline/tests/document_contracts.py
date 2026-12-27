"""Public operation contract checks. The old registry remains a separate compatibility test."""
from contextlib import ExitStack
from copy import deepcopy
import sys

from document_registry import TwoClients, clip_row, fixture, track_row, test_registry
from document_service import start

TRACK = dict(Name="name", Height="heightPx", Visible="visible",
             Locked="locked", Muted="muted", Solo="solo")
ALIASES = {
    "moveClip": "moveClips", "moveSelectedClips": "moveClips", "nudge": "moveClips",
    "trimClipStart": "trimClip", "trimClipEnd": "trimClip",
    "rippleTrimClipStart": "rippleTrimClip", "rippleTrimClipEnd": "rippleTrimClip",
    "splitClipAtTime": "splitClips", "splitSelectedAtPlayhead": "splitClips",
    "deleteSelected": "deleteClips", "rippleDeleteSelected": "rippleDeleteClips",
    "addTrack": "createTrack", "insertTrack": "createTrack",
    **{"setTrack" + field: "setTrack" for field in TRACK},
    "addMarker": "markers.add", "deleteMarker": "markers.remove",
}


def canonical(name, payload):
    """Independent expected wire requests for the specific registry test fixtures."""
    p = payload.copy()
    if name in ("trimClipStart", "trimClipEnd", "rippleTrimClipStart", "rippleTrimClipEnd"):
        p["edge"] = "start" if name.endswith("Start") else "end"
    elif name == "splitClipAtTime":
        p["scope"] = "clip"
    elif name == "splitSelectedAtPlayhead":
        p["scope"] = "selection" if p.get("selectedIds") else "all"
        p["atMs"] = p.pop("timeMs")
    elif name.startswith("setTrack") and name[8:] in TRACK:
        field = TRACK[name[8:]]
        p = dict(trackId=p["trackId"], property=field, value=p[field])
    elif name == "deleteMarker":
        p = dict(ids=[p["id"]])
    elif name == "moveClip":
        p.pop("selectedIds", None)
    return dict(name=ALIASES.get(name, name), payload=p)


class CanonicalClients(TwoClients):
    def commands(self):
        old = super().commands()
        self.ui.send(op="commands", format="canonical")
        info = self.ui.receive()
        assert info["type"] == "commands"
        assert old == set(info["legacyCommands"])
        expected = {ALIASES.get(n, n) for n in old}
        assert info["commands"] == info["canonicalCommands"] == sorted(expected), info["commands"]
        assert set(info["contracts"]) == expected
        assert info["legacyAliases"] == ALIASES
        for op, contract in info["contracts"].items():
            assert contract["payload"]
            assert contract["legacyNames"] == sorted(n for n in old if ALIASES.get(n, n) == op)
        return expected

    def changed(self, op="edit", **args):
        if op == "edit":
            args = canonical(**args)
        return super().changed(op, **args)

    def refused(self, code, op="edit", failed_index=None, **args):
        if op == "edit":
            if isinstance(args.get("payload"),dict):
                args = canonical(**args)
            else:
                args["name"] = ALIASES.get(args["name"], args["name"])
        # Canonical validation catches malformed types and invalid ranges
        # before invoking the native handler.
        if args.get("name") in ("createTrack", "removeRange"):
            code = "invalid_payload"
        super().refused(code, op, failed_index, **args)

    def send(self, op, **args):
        if op in ("edit", "edit_batch"):
            args["format"] = "canonical"
        return super().send(op, **args)


def invalid(clients, **args):
    before = deepcopy(clients.read())
    history = clients.ui.history.copy()
    sender = clients.ui if clients.ui.revision % 2 == 0 else clients.agent
    request = clients.send(**args)
    error = sender.receive()
    assert error["type"] == "error" and error["revision"] == sender.revision, (request, error)
    assert error["mutationId"] == request["mutationId"]
    assert clients.read() == before and clients.ui.history == history
    return error


def boundaries(binary):
    with start(binary, fixture()) as endpoint, ExitStack() as stack:
        c = CanonicalClients(stack, endpoint)
        # One accepted edit sets up a redo entry. Invalid commands may not destroy it.
        _, moved = c.changed(name="moveClips", payload={"clipId": "right", "frames": 2})
        assert clip_row(moved, "right")["startMs"] == 2080
        c.changed("undo")
        assert c.ui.history["canRedo"]
        checks = [
            ("moveClips", dict(clipId="right", frames=True)),
            ("moveClips", dict(clipId="right", frames=1.5)),
            ("moveClips", dict(clipId="right", frames=1, deltaMs=20)),
            ("moveClips", dict(clipId="right", frames=1, toTrackId="x")),
            ("moveClips", dict(selectedIds=[], deltaMs=10)),
            ("moveClips", dict(selectedIds=["right", 2], deltaMs=10)),
            ("moveClips", dict(clipId="locked", deltaMs=50)),
            ("trimClip", dict(clipId="right", edge="both", deltaMs=100)),
            ("trimClip", dict(clipId="right", edge="start", deltaMs=100, ripple=True)),
            ("splitClips", dict(scope="all", selectedId=["left"], atMs=1000)),
            ("setTrack", dict(trackId="a", property="muted", value=True, solo=True)),
            ("moveClips", dict(clipId="right", selectedIds=["left"], frames=1)),
            ("nudge", dict(clipId="right", frames=1)),
            ("rippleTrimClip", dict(clipId="right", deltaMs=100)),
            ("splitClips", dict(atMs=1000)),
            ("splitClips", dict(scope="selection", selectedIds=[], atMs=1000)),
            ("splitClips", dict(scope="all", clipId="left", atMs=1000)),
            ("createTrack", dict(type="video", atIndex=0.5)),
            ("setTrack", dict(trackId="a", property="id", value="replacement")),
            ("setTrack", dict(trackId="a", property="locked", value="false")),
            ("setTrack", dict(trackId="a", property="heightPx", value=True)),
        ]
        for name, payload in checks:
            invalid(c, op="edit", name=name, payload=payload)
        change = dict(name="setTrack", payload=dict(trackId="a", property="muted", value=True))
        move = dict(name="moveClips", payload=dict(clipId="right", frames=1))
        bad = dict(name="moveClips", payload=dict(clipId="right", frames=1, deltaMs=30))
        assert invalid(c, op="edit_batch", edits=[change, bad])["failedIndex"] == 1
        before = deepcopy(c.read())
        _, both = c.changed("edit_batch", edits=[change, move], label="Mute and move")
        assert track_row(both, "a")["muted"] and clip_row(both, "right")["startMs"] == 2040
        assert c.changed("undo")[1] == before
        assert c.changed("redo")[1] == both
        c.changed("undo")
        _, split = c.check_edit("splitClips", {"scope": "all", "atMs": 1000})
        assert len(split["clips"]) == len(before["clips"]) + 1
        print(f"PASS {len(checks)} rejected inputs, explicit all scope and atomic canonical batches")


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run these checks without Python optimization")
    test_registry(sys.argv[1], CanonicalClients)
    boundaries(sys.argv[1])
