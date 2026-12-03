#pragma once

#include "nodetool/graph_runner.h"

#include <QObject>
#include <QPointer>
#include <QString>
#include <QVariant>
#include <QtQml/qqmlregistration.h>
#include <cstdint>

class HostClient;

// QML-bindable handle for an asynchronous HostClient service call.
//
// Thread affinity: UI thread only. Settled on the UI thread by HostClient when
// the runner worker completes the request.
class HostCallResult : public QObject {
  Q_OBJECT
  QML_ELEMENT
  QML_UNCREATABLE("Created by Host or Db calls")

  Q_PROPERTY(bool done READ done NOTIFY doneChanged)
  Q_PROPERTY(bool ok READ ok NOTIFY okChanged)
  Q_PROPERTY(QVariant value READ value NOTIFY valueChanged)
  Q_PROPERTY(QString rawJson READ rawJson NOTIFY rawJsonChanged)
  Q_PROPERTY(QString error READ error NOTIFY errorChanged)
  Q_PROPERTY(QString errorCode READ errorCode NOTIFY errorCodeChanged)

public:
  explicit HostCallResult(HostClient* client, QObject* parent = nullptr);
  ~HostCallResult() override;
  HostCallResult(const HostCallResult&) = delete;
  HostCallResult& operator=(const HostCallResult&) = delete;

  bool done() const noexcept { return m_done; }
  bool ok() const noexcept { return m_ok; }
  QVariant value() const { return m_value; }
  QString rawJson() const { return m_rawJson; }
  QString error() const { return m_error; }
  QString errorCode() const { return m_errorCode; }

  Q_INVOKABLE void cancel();

  void attachCallId(uint64_t callId) noexcept { m_callId = callId; }
  void settle(const gr::ServiceCallResult& result);

signals:
  void doneChanged();
  void okChanged();
  void valueChanged();
  void rawJsonChanged();
  void errorChanged();
  void errorCodeChanged();
  void finished();

private:
  QPointer<HostClient> m_client;
  uint64_t m_callId = 0;
  bool m_done = false;
  bool m_ok = false;
  QVariant m_value;
  QString m_rawJson;
  QString m_error;
  QString m_errorCode;
};
