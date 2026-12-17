#pragma once

#include <nodetool/legacy/compat/ServerClient.h>
#include <QString>
#include <functional>
#include <stop_token>

namespace nt::server::identity {
using BeforeWriteHook = std::function<QString()>;
void setBeforeWriteHook(BeforeWriteHook hook);
QString beforeWrite();
struct WriteResult {
    HttpResponse response;
    QString code;
    QString error;
};
// The optional file is streamed between body and tail, after proof succeeds.
WriteResult write(QNetworkRequest request, const QByteArray& secret, const QByteArray& body, QIODevice* file,
                  const QByteArray& tail, int timeoutMs, int deadlineMs);
// The same, and a stop ends the wait within 5 ms of a socket wakeup.
WriteResult write(QNetworkRequest request, const QByteArray& secret, const QByteArray& body, QIODevice* file,
                  const QByteArray& tail, int timeoutMs, int deadlineMs, std::stop_token stop);
}  // namespace nt::server::identity
