#include "app/startup/LocalDocumentSaver.h"

#include "model/TimelineJson.h"
#include "qt-json/DocumentJson.h"

#include <QCoreApplication>
#include <QFile>
#include <QJsonDocument>
#include <QSaveFile>
#include <QThread>
#include <exception>

namespace nt::app {
LocalDocumentSaver::LocalDocumentSaver(TimelineModel& model, QString path, int debounceMs, QObject* parent, int maxDeferMs)
    : QObject(parent), m_model(&model), m_path(std::move(path)) {
    if (QFile file(m_path); file.open(QIODevice::ReadOnly)) {
        const auto root = QJsonDocument::fromJson(file.readAll()).object();
        if (nt::isTimelineFile(root)) {
            // Every save writes the current `document`, so keep only the
            // envelope keys. A fresh object holds none of the old document's bytes.
            for (auto it = root.constBegin(); it != root.constEnd(); ++it) {
                if (it.key() != u"document") { m_timelineFile.insert(it.key(), it.value()); }
            }
        }
    }
    m_timer.setTimerType(Qt::PreciseTimer);
    m_timer.setSingleShot(true);
    m_timer.setInterval(debounceMs);
    m_deadline.setTimerType(Qt::PreciseTimer);
    m_deadline.setSingleShot(true);
    m_deadline.setInterval(maxDeferMs);
    connect(&m_deadline, &QTimer::timeout, this, &LocalDocumentSaver::startSave);
    const auto schedule = [this] {
        if (!m_active) { return; }
        if (!m_model) { return; }
        m_committedSnapshot = m_model->documentSnapshot();
        m_dirty = true;
        if (!m_deadline.isActive()) { m_deadline.start(); }
        m_timer.start();
    };
    connect(model.undoStack(), &QUndoStack::indexChanged, this, schedule);
    connect(&model, &TimelineModel::commandSettled, this, schedule);
    connect(&model, &TimelineModel::documentReplaced, this, [this] {
        m_active = false;
        m_dirty = false;
        m_timer.stop();
        m_deadline.stop();
    });
    m_completion.setInterval(10);
    connect(&m_completion, &QTimer::timeout, this, [this] {
        if (m_pending.valid() && m_pending.wait_for(std::chrono::seconds(0)) == std::future_status::ready) {
            finishSave();
        }
    });
    connect(&m_timer, &QTimer::timeout, this, &LocalDocumentSaver::startSave);
    if (auto* app = QCoreApplication::instance()) {
        connect(app, &QCoreApplication::aboutToQuit, this, [this] { flush(); });
    }
}
LocalDocumentSaver::~LocalDocumentSaver() { flush(); }

void LocalDocumentSaver::startSave() try {
    if (!m_active || !m_dirty || !m_committedSnapshot) { return; }
    if (m_pending.valid()) {
        // One writer per path. A later committed snapshot stays dirty until
        // the preceding write completes, including edits during the debounce.
        m_timer.start();
        return;
    }
    if (!m_jsonCache) { m_jsonCache = std::make_unique<SnapshotJsonCache>(); }
    m_timer.stop();
    m_deadline.stop();
    m_dirty = false;
    m_pending = std::async(std::launch::async,
        [snapshot = m_committedSnapshot, envelope = m_timelineFile, path = m_path,
         source = m_model ? m_model->timeline().sourceJson : QByteArray{}, cache = std::move(m_jsonCache)]() mutable {
            const bool onGuiThread = QThread::isMainThread();
            QByteArray bytes;
            if (!envelope.isEmpty()) {
                // Read the writer order on the worker. Keeping the original project
                // file in the saver would retain the entire previous document.
                QFile previous(path);
                const auto original = previous.open(QIODevice::ReadOnly) ? previous.readAll() : QByteArray{};
                bytes = nt::qtjson::exactJson(nt::timelineFileWithSequence(envelope, snapshot->toJson()), original);
            } else if (!source.isEmpty()) {
                bytes = nt::qtjson::exactJson(snapshot->toJson(), source);
            } else {
                bytes = cache->serialize(snapshot);
            }
            if (bytes.isEmpty()) {
                return SaveResult{QStringLiteral("Could not encode %1.").arg(path), onGuiThread, std::move(cache)};
            }
            QSaveFile file(path);
            if (!file.open(QIODevice::WriteOnly) || file.write(bytes) != bytes.size() || !file.commit()) {
                return SaveResult{QStringLiteral("Cannot save %1: %2").arg(path, file.errorString()), onGuiThread, std::move(cache)};
            }
            return SaveResult{{}, onGuiThread, std::move(cache)};
        });
    m_completion.start();
} catch (const std::exception& error) {
    m_dirty = true;
    m_lastError = QStringLiteral("Cannot start save %1: %2").arg(m_path, QString::fromUtf8(error.what()));
    emit saveFailed(m_lastError);
}

bool LocalDocumentSaver::finishSave() try {
    if (!m_pending.valid()) { return true; }
    auto result = m_pending.get();
    m_jsonCache = std::move(result.cache);
    m_completion.stop();
    emit serialized(result.onGuiThread);
    m_lastError = result.error;
    if (!m_lastError.isEmpty()) {
        if (m_active) { m_dirty = true; }
        emit saveFailed(m_lastError);
        return false;
    }
    return true;
} catch (const std::exception& error) {
    m_completion.stop();
    if (m_active) { m_dirty = true; }
    m_lastError = QStringLiteral("Cannot finish save %1: %2").arg(m_path, QString::fromUtf8(error.what()));
    emit saveFailed(m_lastError);
    return false;
}

int exitCodeAfterLocalSave(LocalDocumentSaver* saver, int rc) {
    return !saver || saver->flush() ? rc : 4;
}

bool LocalDocumentSaver::flush() {
    m_timer.stop();
    m_deadline.stop();
    const bool previous = finishSave();
    if (!m_active || !m_dirty) { return previous; }
    startSave();
    return m_pending.valid() && finishSave();
}
}
