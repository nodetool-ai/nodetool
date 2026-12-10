#pragma once

// SIGTERM and SIGINT as a normal quit of a host app on macOS and Linux.
//
// The signal handler only writes one byte to a pipe. A QSocketNotifier on the
// UI thread reads it and ends the event loop with QCoreApplication::exit(0).
// So aboutToQuit runs, the provider sidecar stops (sidecar.h), and the code
// after exec() runs, such as the save of unsaved edits. A second signal of the
// same kind takes the default action and ends the process at once.

class QCoreApplication;

namespace nodetool::app {

// UI thread only. Call once after the application object exists and before
// exec(). A second call for the same application does nothing. The notifier
// is a child of `app`. On Windows it does nothing.
void quitOnTerminationSignals(QCoreApplication& app);

}  // namespace nodetool::app
