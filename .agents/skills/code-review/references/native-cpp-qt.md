# Native C++ and Qt Quick checklist

For diffs under `native/`. The rules are in
[native/AGENTS.md](../../../../native/AGENTS.md), the area overlays it links,
[Native UI primitives](../../../../native/ui_primitives/AGENTS.md),
[Qt Quick performance](../../../../native/ui_primitives/PERFORMANCE.md) and
[Native game](../../../../native/game/AGENTS.md). Cite the rule number in a
standards finding. Code that breaks a native rule has a bug even when its
tests pass.

## Ownership (rules 1 to 8)

- Each new heap object has one owner in its type. `std::shared_ptr` carries a
  comment that explains why unique ownership is impossible.
- No naked `new` or `delete`. A Qt object created with `new` has a parent, and
  the parent is documented at the call site.
- One object never has both a Qt parent and a smart pointer owner. Look for
  `std::unique_ptr<QObject subclass>` that later receives `setParent`, or a
  parented object stored in a smart pointer.
- A signature states ownership: `std::unique_ptr<T>` by value takes it, `T&`
  or `T*` borrows it. No function returns a raw pointer the caller must free.
- C resources (FFmpeg, Vulkan, Metal, audio APIs) are wrapped in an RAII type
  at the call site. Frames and GPU handles cross module boundaries only as
  RAII handles. A moved-from frame is not read again.
- A new `// native-rules #N` marker is a finding. Changed code under an old
  marker must conform, and the marker must go.

## Thread affinity and handoff (rules 9 to 12)

- Each new or touched class declares its thread affinity at its top. Compare
  the declaration with the callers: find each call site and name its thread.
- Data crosses threads through a queue, a channel or a queued signal. For each
  member that two threads read, find the mutex and the comment that names it.
  Unsynchronized shared state is a TSan finding. Name both access sites.
- A QObject is touched on its owning thread only. A direct method call from a
  worker, or a `Qt::DirectConnection` across threads, breaks rule 11.
- A lambda that runs later or on another thread captures `QPointer` or
  `std::weak_ptr` and checks it. Check every `connect`, `QTimer::singleShot`,
  `invokeMethod`, `QtConcurrent::run`, `std::thread` and callback registration
  in the diff for a raw `this` or raw pointer capture. A `connect` with a
  context object is safe only when the context is the captured object.
- A `QPointer` is checked on the object's own thread. A check on another
  thread races with destruction.

## Lifetime and destruction order (rules 13, 14 and 16)

- The destructor disconnects or cancels each callback, signal and async task
  that references the object. Trace what still runs after the destructor
  starts: worker threads, timers, pending replies, queued events.
- Members are destroyed in reverse declaration order. A member thread, worker
  or connection declared before the data it uses outlives that data. A thread
  must stop and join before the state it reads is destroyed.
- A QObject child is destroyed in `~QObject`, after the derived class members.
  A child that calls back into a destroyed member crashes on teardown.
- `deleteLater` needs a running event loop on the object's thread. Check
  objects that are released at shutdown or on a thread that has finished.
- No new global or static mutable state. The graph runner lane registry is the
  one exception, and it holds only what rule 14 lists.
- Rule 16: for a change that touches buffers or threads, the summary states
  the owner of each new object, the thread that touches it and how it is
  destroyed. A missing statement is a finding. A statement that the code
  contradicts is a correctness finding.

## QML ownership

- A QObject that a `Q_INVOKABLE` or a slot returns to QML with no parent and
  no `QQmlEngine::setObjectOwnership(..., CppOwnership)` becomes owned by the
  JavaScript garbage collector. C++ then holds a dangling pointer. Property
  values are not affected.
- A QObject that C++ exposes to QML must outlive the engine or the items that
  bind to it. Check the declaration order of the engine, the view and the
  exposed objects.
- State that must survive scrolling lives in the model. A reused delegate
  resets its state in `onPooled` or `onReused`.
- An open shared `Menu` or `Popup` closes when its target row is deleted.
- New types use `QML_ELEMENT` or `QML_SINGLETON`, not `setContextProperty`.

## RTTI and exception boundaries

- An exception must not leave a slot, an event handler, a thread entry
  function, a C callback (FFmpeg, audio device, JUCE, Luau host function) or
  a `noexcept` function. Find the `catch` at each such boundary that new
  throwing code can reach.
- `dynamic_cast` and `typeid` across a shared library or plugin boundary fail
  when the type's key function or visibility differs. Use `qobject_cast` for
  QObjects. Check new casts between modules that are built as separate
  libraries.
- Native game: `LUA_USE_LONGJMP=0` stays. No entity or component reference is
  held across `ScriptHost::invokeTyped` or a structural edit (game rule 6).
- Headless game libraries gain no Qt or graphics dependency, and JSON stays in
  the allowlisted boundary files (game rules 2 and 3).

## Qt Quick performance

Cite the rule number from PERFORMANCE.md.

- **Hidden views**: a hidden or covered item sets `visible: false`.
  `opacity: 0` still renders and runs bindings (rule 21). A hidden panel stops
  its clock and timers (rule 43), and a hidden image does not decode (rule 57).
  Rarely shown parts sit in a `Loader` (rule 26).
- **Images**: `asynchronous: true` and a `sourceSize` that matches the
  displayed size times the device pixel ratio, bucketed so a resize does not
  decode on each frame (rules 18 and 57).
- **Per-row cost**: a growing list uses `ListView`, `GridView` or `TableView`,
  not a `Repeater` (rule 3). A delegate reads its own roles and scans no model
  (rule 35). It has no binding to `contentY` (rule 7), no own `Menu`, `Popup`
  or `ToolTip` (rule 37), and no `clip`, `layer.enabled` or Layouts (rule 6).
- **Models**: a long or changing list is a `QAbstractListModel` that updates
  the changed rows. A `QVariantList` model, or a shared `changed()` signal,
  rebuilds every delegate (rules 9, 10, 31 and 50).
- **Hot paths**: no `QVariantMap`, `QJsonObject` or `QList<T>` index read on a
  tick, scroll, drag or pointer move (rules 30, 52 and 60).
- **Blocking**: no file, network, decode or parse work on the GUI thread, and
  no `processEvents()` or nested event loop (rules 1 and 2).
- **Evidence**: a performance claim comes with numbers measured at a realistic
  row count. A budget gates on counters, not on time (rules 27 and 46).
- Run `npm run check:native-performance` and report a raised count.

## Layering and presentation

- A new QML directory is listed in `ROOTS` in
  [check_design.py](../../../../native/ui_primitives/tools/check_design.py).
  A directory that is not listed is not checked, and the check still passes.
- A new module that must stay independent of feature modules is listed in the
  default roots of
  [check_dependencies.py](../../../../native/ui_primitives/tools/check_dependencies.py).
- Each new or moved QML file has an entry in
  [migration.toml](../../../../native/ui_primitives/tools/migration.toml).
  Check that `test_scope` matches the test: `interaction` needs a test that
  drives the control.
- Feature QML uses `NodeTool.UiPrimitives` for controls, typography, color and
  spacing. See [Native Qt UI](../../../../docs/DEVELOPMENT_STANDARDS.md#23-native-qt-ui).
- Run `python3 native/ui_primitives/tools/check_design.py --strict` and
  `python3 native/ui_primitives/tools/check_dependencies.py` when the diff
  touches QML.

## Verification status

- Report whether the ASan, UBSan and TSan builds ran on the changed code
  (rule 15). When they did not run, say so under "Not verified".
- A new sanitizer suppression, `NOLINT` or `clazy:exclude` needs a reason on
  the line (rule 18). Check that the reason is true.
- CMake, test registration and CI coverage are in [ci-build.md](ci-build.md).
