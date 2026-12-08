#include <nodetool/app_host/quit_signals.h>

#include <QCoreApplication>

#if !defined(Q_OS_WIN)
#include <QLatin1StringView>
#include <QSocketNotifier>
#include <QtGlobal>

#include <array>
#include <cerrno>
#include <csignal>

#include <fcntl.h>
#include <unistd.h>
#endif

namespace nodetool::app {

#if defined(Q_OS_WIN)

void quitOnTerminationSignals(QCoreApplication&) {}

#else

namespace {

constexpr QLatin1StringView kNotifierName("nt-quit-signals");

struct QuitPipe {
    int readEnd = -1;
    int writeEnd = -1;
};

// Both ends close on exec, so no child inherits them, and neither blocks: the
// handler never waits on a full pipe, and the reader stops when it is empty.
// A new pipe has no other status flag, so F_SETFL sets O_NONBLOCK alone.
QuitPipe openQuitPipe() {
    std::array<int, 2> fds{-1, -1};
    if (::pipe(fds.data()) != 0) return {};
    for (const int fd : fds) {
        (void)::fcntl(fd, F_SETFD, FD_CLOEXEC);
        (void)::fcntl(fd, F_SETFL, O_NONBLOCK);
    }
    return {fds[0], fds[1]};
}

// The pipe from the signal handler to the UI thread. A signal handler can
// reach nothing but static storage, so this is static. It is made once,
// before the handler is installed, and never changes or closes: it lives as
// long as the process.
const QuitPipe& quitPipe() {
    static const QuitPipe pipe = openQuitPipe();
    return pipe;
}

}  // namespace

extern "C" {
// Runs on any thread, inside the signal. Only async-signal-safe calls: one
// write() to the nonblocking pipe, with errno kept for the interrupted code.
static void nodetoolQuitSignal(int /*signal*/) {
    const int saved = errno;
    const char byte = 1;
    (void)::write(quitPipe().writeEnd, &byte, 1);
    errno = saved;
}
}

void quitOnTerminationSignals(QCoreApplication& app) {
    if (app.findChild<QSocketNotifier*>(kNotifierName, Qt::FindDirectChildrenOnly)) return;
    const QuitPipe& pipe = quitPipe();
    if (pipe.readEnd < 0) {
        qWarning("SIGTERM and SIGINT end the app at once: no pipe for the quit signals (errno %d)", errno);
        return;
    }
    // NOLINTNEXTLINE(cppcoreguidelines-owning-memory): parented to the application
    auto* notifier = new QSocketNotifier(static_cast<qintptr>(pipe.readEnd), QSocketNotifier::Read, &app);
    notifier->setObjectName(kNotifierName);
    QObject::connect(notifier, &QSocketNotifier::activated, notifier, [] {
        std::array<char, 64> drained{};
        while (::read(quitPipe().readEnd, drained.data(), drained.size()) > 0) {
        }
        // exit(), not quit(): a window cannot refuse it. The event loop ends,
        // aboutToQuit runs, and so does the code after exec().
        QCoreApplication::exit(0);
    });
    struct sigaction action {};
    action.sa_handler = nodetoolQuitSignal;
    sigemptyset(&action.sa_mask);
    // SA_RESETHAND: the next signal of the same kind takes the default action,
    // so a second SIGTERM ends an app whose quit hangs. SA_RESTART: a system
    // call that the signal interrupts on another thread resumes.
    action.sa_flags = SA_RESETHAND | SA_RESTART;
    (void)::sigaction(SIGTERM, &action, nullptr);
    (void)::sigaction(SIGINT, &action, nullptr);
}

#endif

}  // namespace nodetool::app
