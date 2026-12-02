# Host core

C++20 operations, priority lanes and lease-backed media interfaces. Public
headers use the standard library only. See the [design](../../../docs/plans/native-apps/host-interface-native.md#6-threads).

`Op` and `Task` have one owning thread. Construct a `Receiver` on its callback
thread, or override `callbackThread`. A receiver queues callbacks and drops
queued functions when its destination dies. Destroy `Task` on that thread.
Cancellation delivers `Cancelled`. Destruction silences delivery.

`Lane` synchronizes its queue and active jobs with a mutex. Work uses
`Lane::workThreads()`. Jobs receive a stop token and run as `HostLane`, so they
cannot call `Op::wait` or `ByteReader::read`. Shutdown stops admission and
cancels queued and running operations. Timed waits reserve part of the deadline
for timer wakeup and joining. `TimedOut` retains executor state and
thread objects. Keep a lane owner to retry shutdown and join those threads.
Without a retry, timed-out state remains alive until process exit.

Lease clones and readers independently retain a source. Local sources own one
open descriptor. Scripted sources synchronize chunks without changing acquired
revisions. Release handles outside a realtime callback.

Configure `native/host/fake` to build both core and fake tests. The core can also
build independently with `cmake -S native/host/core -B <build>` and
`cmake --build <build> --target tst_host_media tst_host_operations`.
