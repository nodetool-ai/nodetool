#include "backend/AntigravityChatBackend.h"
#include <algorithm>
#include <QFileInfo>
#include <QJsonDocument>
#include <QPointer>
#include <QProcess>
#include <QRegularExpression>
#include <QTimer>
namespace nt::chat {
namespace {
constexpr QLatin1StringView kProvider("antigravity");
constexpr QLatin1StringView kDefaultModel("default");
// How long a finished run may take to exit before it is killed.
constexpr int kResultExitGraceMs = 30000;
// How long `agy models` may run.
constexpr int kModelsTimeoutMs = 20000;
constexpr qsizetype kMaxModelsOutputBytes = qsizetype{4} * 1024 * 1024;

CliChatBackend::Profile agyProfile(AntigravityChatBackend::Options options) {
  if (options.program.isEmpty()) {
    options.program = CliChatBackend::findProgram(
        "AGY_CLI_PATH", QStringLiteral("agy"), CliChatBackend::installFolders());
  }
  if (options.program.isEmpty()) {
    options.program = QStringLiteral("agy");
  }
  return {.provider = kProvider,
          .name = QStringLiteral("Antigravity"),
          .threadTitle = QStringLiteral("Antigravity chat"),
          .program = options.program,
          .workingDirectory = options.workingDirectory,
          .settleGraceMs = kResultExitGraceMs};
}

QString failure(const QString &summary, const QString &detail) {
  static const QRegularExpression signIn(
      QStringLiteral("auth|sign(ed)?[ -]?in|log(ged)?[ -]?in|credential"),
      QRegularExpression::CaseInsensitiveOption);
  if (signIn.match(detail).hasMatch()) {
    return QStringLiteral("Antigravity sign-in required: %1. Run `agy` once in a "
                          "terminal to sign in.")
        .arg(detail);
  }
  return detail.isEmpty() ? summary : summary + ": " + detail;
}

// agy 1.5.3 nests the fields of a step update or result under a key named
// after the event. Earlier versions put them on the event itself.
QJsonObject flatten(const QJsonObject &event) {
  const auto nested = event[event["event"].toString()];
  if (!nested.isObject()) {
    return event;
  }
  auto flat = event;
  const auto fields = nested.toObject();
  for (auto it = fields.begin(); it != fields.end(); ++it) {
    flat[it.key()] = it.value();
  }
  return flat;
}

QString errorText(const QJsonValue &error) {
  return error.isString() ? error.toString() : error.toObject()["message"].toString();
}

QString outputText(const QJsonValue &output) {
  if (output.isString()) {
    return output.toString();
  }
  if (output.isObject()) {
    return QString::fromUtf8(QJsonDocument(output.toObject()).toJson(QJsonDocument::Compact));
  }
  if (output.isArray()) {
    return QString::fromUtf8(QJsonDocument(output.toArray()).toJson(QJsonDocument::Compact));
  }
  return {};
}
} // namespace

AntigravityChatBackend::AntigravityChatBackend(Options options, QObject *parent)
    : CliChatBackend(agyProfile(std::move(options)), parent) {}

AntigravityChatBackend::~AntigravityChatBackend() { cancelModelProcesses(); }

void AntigravityChatBackend::close() {
  cancelModelProcesses();
  CliChatBackend::close();
}

void AntigravityChatBackend::cancelModelProcesses() {
  const auto processes = m_modelOutputs.keys();
  m_modelOutputs.clear();
  for (auto *process : processes) {
    if (!process) {
      continue;
    }
    process->disconnect(this);
    if (process->state() != QProcess::NotRunning) {
      process->kill();
      process->waitForFinished(1000);
    }
    process->deleteLater();
  }
}

QProcessEnvironment
AntigravityChatBackend::childEnvironment(const QProcessEnvironment &parent) {
  auto env = withoutNestedSessions(parent);
  appendInstallFolders(env);
  return env;
}

QProcessEnvironment AntigravityChatBackend::environment() const {
  return childEnvironment(QProcessEnvironment::systemEnvironment());
}

QStringList AntigravityChatBackend::arguments(const QJsonObject &message,
                                              const QString &sessionId) const {
  QStringList args{QStringLiteral("--input-format"), QStringLiteral("stream-json"),
                   QStringLiteral("--output-format"), QStringLiteral("stream-json")};
  static const QRegularExpression slug(QStringLiteral("^[A-Za-z0-9][A-Za-z0-9._-]*$"));
  const auto model = message["model"].toString();
  if (message["provider"].toString() == kProvider && model != kDefaultModel &&
      slug.match(model).hasMatch()) {
    args << QStringLiteral("--model") << model;
  }
  if (!sessionId.isEmpty()) {
    args << QStringLiteral("--conversation") << sessionId;
  }
  return args;
}

QByteArray AntigravityChatBackend::standardInput(const QJsonObject &message) const {
  const QJsonObject event{
      {"event", "user"},
      {"message", QJsonObject{{"content", promptText(message["content"])}}}};
  return QJsonDocument(event).toJson(QJsonDocument::Compact) + '\n';
}

AntigravityChatBackend::ModelRows
AntigravityChatBackend::parseModels(const QByteArray &output) {
  // A model line is a slug with a version number, then its name.
  static const QRegularExpression line(
      QStringLiteral("^\\s*(?:[-*]\\s*)?([A-Za-z][A-Za-z0-9._-]*\\d[A-Za-z0-9._-]*)"
                     "(?:\\s+(.*))?$"));
  ModelRows rows;
  for (const auto &raw : QString::fromUtf8(output).split('\n')) {
    const auto match = line.match(raw.trimmed());
    if (!match.hasMatch()) {
      continue;
    }
    const auto id = match.captured(1);
    const auto name = match.captured(2).trimmed();
    if (std::none_of(rows.cbegin(), rows.cend(),
                     [&](const auto &row) { return row.first == id; })) {
      rows.append({id, name.isEmpty() ? id : name});
    }
  }
  return rows;
}

void AntigravityChatBackend::listModels(Reply reply) {
  // NOLINTNEXTLINE(cppcoreguidelines-owning-memory): parented to this backend
  auto *process = new QProcess(this);
  process->setProgram(program());
  process->setArguments({QStringLiteral("models")});
  process->setProcessEnvironment(environment());
  m_modelOutputs.insert(process, {});
  connect(process, &QProcess::readyReadStandardOutput, this, [this, process] {
    const auto chunk = process->readAllStandardOutput();
    auto it = m_modelOutputs.find(process);
    if (it != m_modelOutputs.end() && it.value().size() < kMaxModelsOutputBytes) {
      it.value().append(chunk.left(kMaxModelsOutputBytes - it.value().size()));
    }
  });
  connect(process, &QProcess::readyReadStandardError, process,
          [process] { (void)process->readAllStandardError(); });
  auto done = [self = QPointer(this), process = QPointer(process),
               generation = generation(), reply = std::move(reply)](bool ok) {
    if (!self || !process) {
      return;
    }
    const auto it = self->m_modelOutputs.find(process.data());
    if (it == self->m_modelOutputs.end()) {
      return;
    }
    QByteArray output = std::move(it.value());
    self->m_modelOutputs.erase(it);
    if (output.size() < kMaxModelsOutputBytes) {
      output.append(process->readAllStandardOutput().left(kMaxModelsOutputBytes - output.size()));
    } else {
      (void)process->readAllStandardOutput();
    }
    (void)process->readAllStandardError();
    ModelRows rows{{kDefaultModel, QStringLiteral("Default")}};
    if (ok) {
      rows.append(parseModels(output));
    }
    process->disconnect(self);
    process->deleteLater();
    if (self->generationIs(generation)) {
      reply(self->modelRows(rows), {});
    }
  };
  connect(process, &QProcess::finished, this,
          [done](int exitCode, QProcess::ExitStatus status) {
            done(exitCode == 0 && status == QProcess::NormalExit);
          });
  connect(
      process, &QProcess::errorOccurred, this,
      [done](QProcess::ProcessError error) {
        if (error == QProcess::FailedToStart) {
          done(false);
        }
      },
      Qt::QueuedConnection);
  QTimer::singleShot(kModelsTimeoutMs, process, [process = QPointer(process)] {
    if (process) {
      process->kill();
    }
  });
  process->start();
  process->closeWriteChannel();
}

void AntigravityChatBackend::readEvent(const QString &threadId,
                                       const QJsonObject &raw) {
  const auto event = flatten(raw);
  const auto name = event["event"].toString();
  setSession(threadId, event["conversation_id"].toString());
  if (name == "step_update") {
    const auto stepType = event["step_type"].toString();
    if (stepType == "agent_response") {
      streamText(threadId, event["text_delta"].toString());
    } else if (stepType == "tool") {
      const auto info = event["tool_info"].toObject();
      const auto tool = event["tool_name"].toString(info["name"].toString());
      const auto index = event["step_index"];
      const QString id = index.isDouble()
                             ? QStringLiteral("step-%1").arg(index.toInteger())
                             : QStringLiteral("step-%1").arg(tool);
      toolCall(threadId, id, tool, info["parameters"]);
      const auto state = event["state"].toString().toUpper();
      if (!state.isEmpty() && state != "ACTIVE" && state != "PENDING" &&
          state != "RUNNING") {
        const bool failed = state.contains("ERROR") || state.contains("FAIL") ||
                            state.contains("CANCEL");
        toolResult(threadId, id, outputText(info["output"]), failed);
      }
    }
  } else if (name == "result") {
    // One prompt went in and stdin is closed, so the first result ends the turn.
    if (event["status"].toString() != "SUCCESS") {
      settle(threadId,
             failure(QStringLiteral("agy returned %1")
                         .arg(event["status"].toString(QStringLiteral("no status"))),
                     errorText(event["error"]).trimmed()),
             {});
    } else {
      // No deltas streamed (an older CLI): the final text is the reply.
      settle(threadId, {}, event["response"].toString());
    }
  }
}

QString AntigravityChatBackend::exitError(const QString & /*threadId*/, int exitCode,
                                          const QString &stderrTail) {
  return failure(QStringLiteral("agy exited with code %1 without a result").arg(exitCode),
                 stderrTail);
}

QString AntigravityChatBackend::startError(const QString &reason) const {
  if (!QFileInfo::exists(program())) {
    return QStringLiteral("Antigravity CLI (agy) not found. Install the Antigravity "
                          "CLI (agy), then run `agy` once in a terminal to sign in.");
  }
  return QStringLiteral("Cannot start %1: %2").arg(program(), reason);
}
} // namespace nt::chat
