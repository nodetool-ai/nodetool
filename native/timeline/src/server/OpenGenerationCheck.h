#pragma once

// The recovery of paid generations when a local project opens
// (docs/plans/native-apps/sidecar.md, section 4.4). Only the provider sidecar
// recovers a generation, and a feature starts the sidecar at its first AI call
// (rule R3). So the open asks the daemon for an attempt that recovery must
// finish, and starts the sidecar when one exists. The open never waits for
// the answer.

#include <functional>

class QObject;

namespace nt::server {

class TimelineHost;

// UI thread only. Sends one `rows.list` of generation_attempt rows whose
// provider_status is unknown, queued or running, with limit 1, on the daemon
// connection of `host`. When that answer is empty, sends a second one for
// rows whose provider_status is succeeded and whose next_check_at is set: the
// save of their output is still due. Both lists take only fal attempts with an
// open submission, the attempts the sidecar's recovery polls. When an answer
// has a row, starts the provider sidecar for the host's data folder
// (requestSidecar). Returns at once.
//
// Returns false, sends nothing and never calls `answered` when `host` is not
// local, when the daemon does not own its database, when the daemon lacks
// rows.generic.v1, or when the session is not trusted (no manifest grants
// generation_attempt).
//
// `answered` runs once on the UI thread: true when an attempt of either list
// exists and the start was requested, false for no attempt or a failed list.
// A failed list and a failed start go to the log. `context` must not be null:
// the check is a child of it, and it is dropped when `context` is destroyed
// first.
bool checkOpenGenerations(const TimelineHost& host, QObject* context, std::function<void(bool open)> answered = {});

}  // namespace nt::server
