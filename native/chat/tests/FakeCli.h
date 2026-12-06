#pragma once
// A fake agent CLI for the subprocess chat backend tests. The script logs its
// arguments, stdin and environment next to itself, then prints the recorded
// JSONL lines in lines.jsonl. The real CLI never runs.
#include <QFile>
#include <QJsonDocument>
#include <QJsonObject>
#include <QTemporaryDir>
namespace nt::chat::test {
inline const char *kFakeCliScript = R"(#!/bin/sh
dir=$(dirname "$0")
printf '%s\n' "$*" >> "$dir/args.txt"
env > "$dir/env.txt"
cat > "$dir/stdin.txt"
cat "$dir/lines.jsonl"
[ -f "$dir/stderr.txt" ] && cat "$dir/stderr.txt" >&2
[ -f "$dir/hang" ] && exec sleep 30
exit $(cat "$dir/exit" 2>/dev/null || echo 0)
)";

inline QByteArray line(const QJsonObject &object) {
  return QJsonDocument(object).toJson(QJsonDocument::Compact) + '\n';
}

// A folder that holds the fake CLI under `name` and its log files.
// GUI thread only.
class FakeCli {
public:
  bool install(const QString &name) {
    if (!m_dir.isValid() || !write(name, kFakeCliScript)) {
      return false;
    }
    return QFile(path(name)).setPermissions(QFileDevice::ReadOwner | QFileDevice::WriteOwner |
                                            QFileDevice::ExeOwner);
  }
  QString path(const QString &name) const { return m_dir.filePath(name); }
  QString folder() const { return m_dir.path(); }
  bool write(const QString &name, const QByteArray &bytes) {
    QFile file(path(name));
    return file.open(QIODevice::WriteOnly | QIODevice::Truncate) &&
           file.write(bytes) == bytes.size();
  }
  QByteArray read(const QString &name) const {
    QFile file(path(name));
    return file.open(QIODevice::ReadOnly) ? file.readAll() : QByteArray{};
  }
  // Clears the logs and the recorded behaviour of the previous test.
  void reset() {
    for (const auto *name : {"args.txt", "env.txt", "stdin.txt", "stderr.txt", "hang", "exit"}) {
      QFile::remove(path(name));
    }
    write("lines.jsonl", {});
  }
  QStringList argumentLines() const {
    return QString::fromUtf8(read("args.txt")).split('\n', Qt::SkipEmptyParts);
  }

private:
  QTemporaryDir m_dir;
};
} // namespace nt::chat::test
