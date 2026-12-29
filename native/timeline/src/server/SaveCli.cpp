#include "server/SaveCli.h"

#include "model/TimelineModel.h"
#include "server/AutosaveController.h"
#include "server/ServerSource.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"

#include <QCommandLineParser>
#include <QCoreApplication>
#include <QDir>
#include <QElapsedTimer>
#include <QEventLoop>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QSaveFile>
#include <QScopeGuard>
#include <QThread>
#include <QTimer>
#include <QUndoStack>

#include <chrono>
#include <cstdio>
#include <cstring>
#include <optional>

namespace nt::server {
namespace {

void printLine(const QJsonObject& o) {
    std::printf("%s\n", QJsonDocument(o).toJson(QJsonDocument::Compact).constData());
    std::fflush(stdout);
}

// `CLIP:KEY=JSON`: one field of one clip, as one undo command.
bool setClipField(TimelineModel& model, const QString& spec, QString* error) {
    const int colon = spec.indexOf(u':');
    const int eq = spec.indexOf(u'=', colon + 1);
    if (colon <= 0 || eq <= colon + 1) {
        *error = QStringLiteral("--set-clip-field wants CLIP:KEY=JSON, got %1").arg(spec);
        return false;
    }
    const QString clipId = spec.left(colon);
    const QString key = spec.mid(colon + 1, eq - colon - 1);
    QJsonParseError perr{};
    const QJsonDocument value = QJsonDocument::fromJson("[" + spec.mid(eq + 1).toUtf8() + "]", &perr);
    if (perr.error != QJsonParseError::NoError) {
        *error = QStringLiteral("--set-clip-field: %1 is not JSON").arg(spec.mid(eq + 1));
        return false;
    }
    const QJsonArray before = model.clipsJson();
    QJsonArray after = before;
    for (int i = 0; i < after.size(); ++i) {
        QJsonObject c = after.at(i).toObject();
        if (c.value(u"id").toString() != clipId) continue;
        c.insert(key, value.array().at(0));
        after.replace(i, c);
        model.commitEdit(QStringLiteral("Set %1").arg(key), before, after);
        return true;
    }
    *error = QStringLiteral("no clip %1").arg(clipId);
    return false;
}

constexpr char kLocalTimelinePrefix[] = "local://timeline/";

bool hasLocalSource(int argc, char** argv) {
    for (int i = 1; i < argc; ++i) {
        if (std::strncmp(argv[i], kLocalTimelinePrefix, sizeof(kLocalTimelinePrefix) - 1) == 0) { return true; }
    }
    return false;
}

}  // namespace

int saveCli(int argc, char** argv, const LocalSaveOpener& openLocal) {
    QCoreApplication app(argc, argv);
    // The local form: the startup factory opens the host before the parser
    // reads argv, because a folder that a server owns changes the source there.
    // Declared before the AutosaveController below, which must go first.
    std::shared_ptr<TimelineHost> localHost;
    const auto closeLocalHost = qScopeGuard([&localHost] {
        if (!localHost) { return; }
        (void)localHost->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(5));
        clearActiveTimelineHost();
    });
    LocalSaveHost localOpen;
    const bool localSource = openLocal && hasLocalSource(argc, argv);
    if (localSource) {
        localOpen = openLocal();
        localHost = localOpen.host;
        if (localHost) { setActiveTimelineHost(localHost); }
    }
    QCommandLineParser parser;
    parser.addPositionalArgument(QStringLiteral("source"), QStringLiteral("--server URL --timeline ID"));
    const QCommandLineOption saveOpt(QStringLiteral("save"), QStringLiteral("Load, edit, save, print JSON"));
    const QCommandLineOption moveOpt(QStringLiteral("move-clip"), QStringLiteral("Move a clip: CLIP:MS"),
                                     QStringLiteral("CLIP:MS"));
    const QCommandLineOption fieldOpt(QStringLiteral("set-clip-field"), QStringLiteral("Set a clip field: CLIP:KEY=JSON"),
                                      QStringLiteral("CLIP:KEY=JSON"));
    const QCommandLineOption waitOpt(QStringLiteral("wait-before-save"),
                                     QStringLiteral("Print the load and wait until FILE exists"), QStringLiteral("FILE"));
    const QCommandLineOption autoOpt(QStringLiteral("autosave"), QStringLiteral("Wait for the debounced autosave"));
    const QCommandLineOption reportOpt(QStringLiteral("save-report"), QStringLiteral("Also write the JSON to FILE"),
                                       QStringLiteral("FILE"));
    const QCommandLineOption writeWaitOpt("wait-before-write", "After identity proof, wait until FILE exists", "FILE");
    parser.addOptions({saveOpt, moveOpt, fieldOpt, waitOpt, autoOpt, reportOpt, writeWaitOpt});
    parser.process(app);
    if (parser.positionalArguments().size() != 1) {
        std::fprintf(stderr, "usage: nodetool-timeline --server URL --timeline ID --save [edits]\n"
                             "       nodetool-timeline --data-dir DIR --timeline ID --save [edits]\n");
        return 2;
    }
    const QString source = parser.positionalArguments().first();
    auto target = serverSaveTarget();
    if (!target && !localSource) {
        std::fprintf(stderr, "usage: nodetool-timeline --server URL --timeline ID --save [edits]\n");
        return 2;
    }
    QJsonObject out;
    const auto finish = [&](int code) {
        printLine(out);
        if (parser.isSet(reportOpt)) {
            QSaveFile f(parser.value(reportOpt));
            if (f.open(QIODevice::WriteOnly)) {
                f.write(QJsonDocument(out).toJson(QJsonDocument::Compact));
                f.commit();
            }
        }
        return code;
    };

    if (localSource && !localHost && !localOpen.retargeted) {
        out.insert(QStringLiteral("error"), localOpen.error);
        out.insert(QStringLiteral("code"), localOpen.code);
        std::fprintf(stderr, "error: %s: %s\n", qPrintable(localOpen.code), qPrintable(localOpen.error));
        return finish(1);
    }
    const AssetCacheRoot assetCache(timelineCacheDirectory());
    const auto loaded = loadTimelineSource(source, assetCache);
    if (!loaded.timeline) {
        out.insert(QStringLiteral("error"), loaded.error);
        return finish(1);
    }
    const auto localDocuments = localHost ? localHost->documents() : nullptr;
    if (localHost) {
        // The target TimelineSession builds for a local host.
        SaveTarget local;
        local.timelineId = source.sliced(qsizetype(sizeof(kLocalTimelinePrefix) - 1));
        local.backupDir = QDir(assetCache.path()).filePath(localAutosaveSubdir(*localHost) + QStringLiteral("/timelines"));
        local.host = localHost;
        target = std::move(local);
        if (localDocuments) {
            const auto instance = localDocuments->instanceId();
            out.insert(QStringLiteral("instance"), QString::fromUtf8(instance.data(), qsizetype(instance.size())));
        }
        out.insert(QStringLiteral("daemon"), localHost->appHost()->usesDaemon());
    } else if (!target) {
        // A server that owns the folder: the load made its label the save target.
        target = serverSaveTarget();
        if (!target) {
            out.insert(QStringLiteral("error"), QStringLiteral("no save target for %1").arg(source));
            return finish(1);
        }
    }
    const QString base = loaded.timeline->document().updatedAtOr();
    TimelineModel model;
    model.setTimeline(*loaded.timeline);
    AutosaveController save(assetCache, *target, model.undoStack(), [&model]() { return model.root(); }, base,
                            model.timeline().sourceJson);
    save.setAutosave(parser.isSet(autoOpt));
    out.insert(QStringLiteral("baseUpdatedAt"), base);

    QString error;
    for (const QString& spec : parser.values(moveOpt)) {
        const int colon = spec.lastIndexOf(u':');
        bool ok = false;
        const double ms = spec.mid(colon + 1).toDouble(&ok);
        if (colon <= 0 || !ok || !model.moveClip(spec.left(colon), ms)) {
            out.insert(QStringLiteral("error"), QStringLiteral("--move-clip %1 did not apply").arg(spec));
            return finish(1);
        }
    }
    for (const QString& spec : parser.values(fieldOpt)) {
        if (!setClipField(model, spec, &error)) {
            out.insert(QStringLiteral("error"), error);
            return finish(1);
        }
    }
    out.insert(QStringLiteral("dirtyBefore"), save.dirty());
    out.insert(QStringLiteral("edits"), model.undoStack()->count());

    if (parser.isSet(waitOpt)) {
        printLine(QJsonObject{{QStringLiteral("loaded"), base}, {QStringLiteral("instance"), out.value(u"instance")}});
        QElapsedTimer waited;
        waited.start();
        while (!QFileInfo::exists(parser.value(waitOpt))) {
            if (waited.elapsed() > 120000) {
                out.insert(QStringLiteral("error"), QStringLiteral("timed out waiting for %1").arg(parser.value(waitOpt)));
                return finish(1);
            }
            QThread::msleep(20);
        }
    }

    SaveResult r;
    if (parser.isSet(autoOpt)) {
        // The debounced save: the edits above started the 750 ms timer.
        QEventLoop loop;
        QObject::connect(&save, &AutosaveController::saved, &loop, [&](const QString& updatedAt) {
            r.ok = true;
            r.updatedAt = updatedAt;
            loop.quit();
        });
        QObject::connect(&save, &AutosaveController::conflictDetected, &loop, [&]() {
            r.conflict = true;
            loop.quit();
        });
        QElapsedTimer t;
        t.start();
        QTimer::singleShot(10000, &loop, &QEventLoop::quit);
        loop.exec();
        out.insert(QStringLiteral("autosaveAfterMs"), static_cast<double>(t.elapsed()));
        r.unknownFields = save.unknownFields();
        if (!r.ok && !r.conflict) r.error = save.lastError().isEmpty() ? QStringLiteral("no autosave") : save.lastError();
    } else {
        r = save.saveNow();
    }
    out.insert(QStringLiteral("ok"), r.ok);
    out.insert(QStringLiteral("conflict"), r.conflict);
    out.insert(QStringLiteral("updatedAt"), r.updatedAt);
    out.insert(QStringLiteral("unknownFields"), QJsonArray::fromStringList(r.unknownFields));
    out.insert(QStringLiteral("dirtyAfter"), save.dirty());
    if (!r.error.isEmpty()) out.insert(QStringLiteral("error"), r.error);
    if (!r.keptCopy.isEmpty()) out.insert(QStringLiteral("keptCopy"), r.keptCopy);
    if (r.conflict && localDocuments) {
        // SaveResult carries no revision of the other writer, so the row is
        // read once more. The main thread is not a backend thread.
        const auto current = localDocuments
                                 ->load(nodetool::documents::DocumentKind::Timeline, target->timelineId.toStdString())
                                 .wait();
        if (current) {
            out.insert(QStringLiteral("currentUpdatedAt"), QString::fromStdString(current.value().revision.updatedAt));
        }
    }
    // The document as this client holds it now, for the round-trip check.
    out.insert(QStringLiteral("document"), documentForSave(model.root()));
    return finish(r.ok ? 0 : r.conflict ? 3 : 1);
}

}  // namespace nt::server
