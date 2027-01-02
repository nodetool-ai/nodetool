#include "../../tests/TestAssetCacheRoot.h"
#include "export/FrameCapture.h"
#include "color/ColorMatch.h"
#include "preview/effects/ClipEffects.h"
#include "preview/layers/SceneHooks.h"
#include "export/FrameImage.h"
#include "export/OffscreenFrames.h"
#include "model/TimelineJson.h"
#include "preview/FfmpegSource.h"
#include "preview/hw/HwWindow.h"
#include "model/TimelineModel.h"
#include "app/EditRegistry.h"
#include "midi/MidiNotes.h"
#include "preview/layers/TestStill.h"
#include <QElapsedTimer>
#include <QFile>
#include <QGuiApplication>
#include <QJsonArray>
#include <QJsonDocument>
#include <QProcess>
#include <QProcessEnvironment>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QSignalSpy>
#include <QQuickRenderControl>
#include <QQuickRenderTarget>
#include <QQuickWindow>
#include <QSGRendererInterface>
#include <QScopeGuard>
#include <rhi/qrhi.h>
#include <QTemporaryDir>
#include <QThread>
#include <QTimer>
#include <QtTest>
#include <cmath>
#include <cstdlib>
#include <limits>
#include <map>

namespace {
QString media(const QString& name) { return QStringLiteral(NT_EXPORT_FIXTURES) + "/media/" + name; }
QJsonObject document(const QString& path, int width = 640, int height = 360, double fps = 30,
                     double inPoint = 0, const QString& type = "video") {
    return {{"width", width}, {"height", height}, {"fps", fps}, {"durationMs", 3000},
        {"tracks", QJsonArray{QJsonObject{{"id", "v"}, {"type", "video"}, {"visible", true}}}},
        {"clips", QJsonArray{QJsonObject{{"id", "c"}, {"trackId", "v"}, {"mediaType", type},
            {"sourceType", "imported"}, {"status", "generated"}, {"startMs", 0}, {"durationMs", 3000},
            {"inPointMs", inPoint}, {"width", width}, {"height", height}, {"mediaPath", path}}}}};
}
QJsonObject fixture() {
    auto raw = document(media("seek-360p30.mp4"));
    raw.insert("fps", 30000.0 / 1001);
    auto clips = raw.value("clips").toArray();
    auto clip = clips[0].toObject();
    clip.insert("currentAssetId", QString(32, u'a'));
    clip.insert("originalMediaPath", clip.value("mediaPath"));
    clip.insert("effects", QJsonArray{QJsonObject{{"id", "grade"}, {"type", "color"},
        {"enabled", true}, {"brightness", 0.12}}});
    clip.insert("caption", QJsonObject{{"words", QJsonArray{QJsonObject{{"word", "Frame capture"},
        {"startMs", 0}, {"endMs", 3000}}}}});
    clips[0] = clip;
    raw.insert("clips", clips);
    return raw;
}
double psnr(const QImage& a, const QImage& b) {
    if (a.isNull() || a.size() != b.size()) return 0;
    const auto x = a.convertToFormat(QImage::Format_RGB888);
    const auto y = b.convertToFormat(QImage::Format_RGB888);
    double sum = 0;
    for (int row = 0; row < x.height(); ++row) {
        for (int col = 0; col < x.width() * 3; ++col) {
            const double delta = double(x.constScanLine(row)[col]) - y.constScanLine(row)[col];
            sum += delta * delta;
        }
    }
    return sum == 0 ? std::numeric_limits<double>::infinity()
                    : 10 * std::log10(255.0 * 255 * x.width() * x.height() * 3 / sum);
}
bool load(TimelineModel& model, const QJsonObject& raw) {
    auto parsed = nt::parseTimeline(raw);
    if (!parsed.timeline) return false;
    model.setTimeline(std::move(*parsed.timeline));
    return true;
}
QImage render(QQuickItem& root) {
    QQuickRenderControl control;
    QQuickWindow window(&control);
    nt::hw::prepareWindow(&window);
    const QSize size(200, 120);
    window.resize(size);
    window.setColor(Qt::transparent);
    if (!control.initialize()) return {};
    auto* rhi = control.rhi();
    std::unique_ptr<QRhiTexture> texture(rhi->newTexture(QRhiTexture::RGBA8, size, 1,
        QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
    std::unique_ptr<QRhiRenderBuffer> depth(rhi->newRenderBuffer(QRhiRenderBuffer::DepthStencil, size));
    if (!texture->create() || !depth->create()) return {};
    QRhiTextureRenderTargetDescription description{QRhiColorAttachment(texture.get())};
    description.setDepthStencilBuffer(depth.get());
    std::unique_ptr<QRhiTextureRenderTarget> target(rhi->newTextureRenderTarget(description));
    std::unique_ptr<QRhiRenderPassDescriptor> pass(target->newCompatibleRenderPassDescriptor());
    target->setRenderPassDescriptor(pass.get());
    if (!target->create()) return {};
    window.setRenderTarget(QQuickRenderTarget::fromRhiRenderTarget(target.get()));
    root.setParentItem(window.contentItem());
    const auto detach = qScopeGuard([&] {
        root.setParentItem(nullptr);
        window.setRenderTarget({});
    });
    QImage image;
    QRhiReadbackResult readback;
    readback.completed = [&] {
        image = QImage(reinterpret_cast<const uchar*>(readback.data.constData()), size.width(), size.height(),
            QImage::Format_RGBA8888_Premultiplied).copy();
        if (rhi->isYUpInFramebuffer()) image = image.flipped(Qt::Vertical);
    };
    control.polishItems();
    control.beginFrame();
    control.sync();
    control.render();
    auto* updates = rhi->nextResourceUpdateBatch();
    updates->readBackTexture({texture.get()}, &readback);
    control.commandBuffer()->resourceUpdate(updates);
    control.endFrame();
    rhi->finish();
    return image;
}

}

class FrameCaptureTest : public QObject {
    Q_OBJECT
    TestAssetCacheRoot m_testCache;
    QTemporaryDir m_dir;
    int m_serial = 0;
    QString stills(const QJsonObject& raw, const QString& frames) {
        const QString base = m_dir.filePath(QString::number(++m_serial));
        QFile file(base + ".json");
        if (!file.open(QIODevice::WriteOnly)) return {};
        file.write(QJsonDocument(raw).toJson());
        file.close();
        QProcess process;
        auto env = QProcessEnvironment::systemEnvironment();
        env.remove("QT_QUICK_BACKEND");
        process.setProcessEnvironment(env);
        process.start(QStringLiteral(NT_EXPORT_BINARY), {file.fileName(), "--stills", base,
            "--still-frames", frames, "--decode", "sw"});
        if (!process.waitForFinished(60000) || process.exitStatus() != QProcess::NormalExit || process.exitCode() != 0) {
            qWarning().noquote() << process.readAllStandardError();
            return {};
        }
        return base;
    }
    QImage still(const QString& directory, int frame) {
        return QImage(directory + QStringLiteral("/frame_%1.png").arg(frame, 6, 10, QLatin1Char('0')));
    }
    void configure(FrameCapture& capture, TimelineModel* model = nullptr) {
        capture.setExecutable(QStringLiteral(NT_EXPORT_BINARY));
        capture.setTimeline(model);
    }
private slots:
    void colorMatchWorkingFormat() {
        const auto decorator = nt::registerContextLayerDecorator(
            [](nt::ActiveLayer& layer, const nt::Clip& clip, const nt::SceneDecorationContext& context) {
                nt::effects::decorateEffects(layer.ext, clip, context);
            });
        const auto stage = nt::registerEffectStage([] { return std::make_unique<nt::effects::ClipEffectStage>(); });
        const auto effectsGuard = qScopeGuard([&] {
            nt::unregisterEffectStage(stage);
            nt::unregisterSceneHook(decorator);
        });
        // A small opaque ramp avoids analysis downsampling and isolates pass storage.
        QImage source(64, 32, QImage::Format_RGBA8888);
        for (int y = 0; y < source.height(); ++y) {
            for (int x = 0; x < source.width(); ++x) {
                source.setPixelColor(x, y, QColor(30+x*3, 40+x*2+y, 50+x*2));
            }
        }
        const auto token = nt::registerLayerSource("image", [source](const nt::ActiveLayer&) {
            return std::make_unique<nt::test::PaintSource>(source.convertToFormat(QImage::Format_RGBA8888_Premultiplied));
        });
        const auto guard = qScopeGuard([&] { nt::unregisterLayerSource(token); });
        const QJsonObject wheels{{"type","liftGammaGain"},{"enabled",true},
            {"lift",QJsonArray{.02,-.01,.015}},{"gamma",QJsonArray{1.04,.97,1.02}},
            {"gain",QJsonArray{1.03,1.01,.98}}};
        // Levels and its CDL output remap exercise multiple storage boundaries.
        const QJsonArray chain{QJsonObject{{"type","levels"},{"enabled",true},
            {"gamma",1.1},{"outBlack",.02},{"outWhite",.95}}};
        for (const auto format : {nt::WorkingFormat::Rgba8, nt::WorkingFormat::Rgba16F}) {
            const auto capture = [&](const QJsonArray& effects) {
                auto raw = document({}, 64, 32, 30, 0, "image");
                auto clips = raw["clips"].toArray();
                auto clip = clips[0].toObject();
                clip["effects"] = effects; clips[0] = clip; raw["clips"] = clips;
                TimelineModel model;
                if (!load(model, raw)) { return QImage{}; }
                nt::exporting::OffscreenFrames frames(model, format);
                return frames.captureWorkingAt(0, [] { return false; });
            };
            auto truth = chain; truth.prepend(wheels);
            auto effects = chain;
            auto neutral = wheels;
            neutral["lift"] = QJsonArray{0,0,0};
            neutral["gamma"] = QJsonArray{1,1,1};
            neutral["gain"] = QJsonArray{1,1,1};
            effects.prepend(neutral);
            const auto probe = capture({});
            const auto reference = capture(truth);
            QVERIFY(!probe.isNull() && !reference.isNull());
            nt::color::MatchInput input{probe,reference,effects,false,{}, {}};
            input.workingFormat = format;
            const auto solved = nt::color::solveMatch(input);
            QVERIFY2(solved.ok, qPrintable(solved.error));
            const auto applied = nt::color::applyMatchToEffects(effects,solved,"match");
            const auto actual = capture(applied);
            const auto predicted = nt::color::applyGrade(probe,applied,{},format);
            QVERIFY(!actual.isNull());
            const auto a = actual.convertToFormat(QImage::Format_RGBA32FPx4);
            const auto p = predicted.convertToFormat(QImage::Format_RGBA32FPx4);
            double maximum = 0;
            for (int y = 0; y < a.height(); ++y) {
                const auto* ar = reinterpret_cast<const float*>(a.constScanLine(y));
                const auto* pr = reinterpret_cast<const float*>(p.constScanLine(y));
                for (int x = 0; x < a.width(); ++x) {
                    for (int k = 0; k < 3; ++k) {
                        QVERIFY(std::isfinite(ar[x*4+k]) && std::isfinite(pr[x*4+k]));
                        maximum = std::max(maximum, double(std::abs(ar[x*4+k]-pr[x*4+k])));
                    }
                }
            }
            const double before = nt::color::meanColorDifference(capture(effects), reference);
            const double after = nt::color::meanColorDifference(actual, reference);
            qInfo("match format %d model max %.9g actual difference %.9g -> %.9g",
                int(format), maximum, before, after);
            QVERIFY(maximum <= (format == nt::WorkingFormat::Rgba16F ? .002 : 1.0/255));
            QVERIFY(after < before*.3);
        }
    }
    void offscreenTypedCapture() {
        QImage source(65, 49, QImage::Format_RGBA8888);
        for (int y = 0; y < source.height(); ++y) {
            for (int x = 0; x < source.width(); ++x) {
                source.setPixelColor(x, y, QColor(x * 3, y * 4, 100, 127));
            }
        }
        const auto token = nt::registerLayerSource("image", [source](const nt::ActiveLayer&) {
            return std::make_unique<nt::test::PaintSource>(source.convertToFormat(QImage::Format_RGBA8888_Premultiplied));
        });
        const auto guard = qScopeGuard([&] { nt::unregisterLayerSource(token); });
        TimelineModel model;
        QVERIFY(load(model, document({}, 65, 49, 30, 0, "image")));
        for (const auto format : {nt::WorkingFormat::Rgba8, nt::WorkingFormat::Rgba16F}) {
            nt::exporting::OffscreenFrames frames(model, format);
            QVERIFY(frames.captureWorkingAt(0, [] { return true; }).isNull());
            const auto raw = frames.captureWorkingAt(100, [] { return false; });
            QVERIFY(!raw.isNull());
            QCOMPARE(raw.size(), source.size());
            const bool fp16 = format == nt::WorkingFormat::Rgba16F;
            QCOMPARE(raw.format(), fp16 ? QImage::Format_RGBA16FPx4_Premultiplied
                                        : QImage::Format_RGBA8888_Premultiplied);
            const auto straight = frames.captureAt(100, [] { return false; });
            QCOMPARE(straight.format(), fp16 ? QImage::Format_RGBA32FPx4 : QImage::Format_RGBA8888);
            QCOMPARE(straight, raw.convertToFormat(straight.format()));
            QCOMPARE(straight.pixelColor(20, 20).alphaF(), 1.f);
            QVERIFY(straight.pixelColor(20, 0).greenF() < straight.pixelColor(20, 48).greenF());
            // A later capture neither aliases nor changes the previous owned image.
            QCOMPARE(frames.captureWorkingAt(200, [] { return false; }), raw);
            QCOMPARE(frames.captureAt(0, [] { return false; }), straight);
        }
    }
    void sequencePixelsAndResponsiveness() {
        QVERIFY(m_dir.isValid());
        TimelineModel model;
        const auto raw = fixture();
        QVERIFY(load(model, raw));
        const auto reference = stills(raw, "3,30,60");
        QVERIFY(!reference.isEmpty());
        FrameCapture capture(m_testCache.root());
        configure(capture, &model);
        const auto before = model.documentJson();
        const int undo = model.undoStack()->index();
        QElapsedTimer total, call;
        total.start();
        qint64 last = 0, largest = 0;
        QTimer heartbeat;
        connect(&heartbeat, &QTimer::timeout, this, [&] {
            const auto now = total.elapsed();
            largest = std::max(largest, now - last);
            last = now;
        });
        heartbeat.start(5);
        FrameCaptureResult result;
        bool done = false;
        qint64 completedAt = 0;
        call.start();
        capture.captureSequence(3 * 1000.0 / model.fps(), [&](const auto& r) {
            result = r; completedAt = total.elapsed(); done = true;
        });
        const auto callMs = call.nsecsElapsed() / 1000000.0;
        // Completion must be queued. GUI stalls, including snapshot preparation,
        // are bounded by the heartbeat below, not a scheduler-sensitive call budget.
        QVERIFY2(!done, "captureSequence completed before returning to the caller");
        QCOMPARE(capture.pending(), 1);
        QTRY_VERIFY_WITH_TIMEOUT(done, 65000);
        const auto cold = completedAt;
        largest = std::max(largest, cold - last);
        heartbeat.stop();
        QVERIFY2(result.ok(), qPrintable(result.error));
        qInfo() << "cold ms" << cold << "call ms" << callMs << "largest GUI timer gap ms" << largest;
        QVERIFY(cold >= 50);
        QVERIFY(largest < 250);
        QVERIFY(largest * 2 < cold);
        for (int frame : {3, 30, 60}) {
            if (frame != 3) {
                done = false;
                total.restart();
                capture.captureSequence(frame * 1000.0 / model.fps(), [&](const auto& r) {
                    result = r; completedAt = total.elapsed(); done = true;
                });
                QTRY_VERIFY_WITH_TIMEOUT(done, 65000);
                qInfo() << "warm ms" << completedAt;
            }
            QVERIFY2(result.ok(), qPrintable(result.error));
            QCOMPARE(result.image.format(), QImage::Format_RGBA8888);
            const auto score = psnr(result.image, still(reference, frame));
            qInfo() << "sequence frame" << frame << "PSNR dB" << score;
            QVERIFY(score >= 60);
        }
        const auto wrong = psnr(result.image, still(reference, 3));
        qInfo() << "wrong-time PSNR dB" << wrong;
        QVERIFY(wrong < 40);
        // The fixture's effect and caption reach the picture, so the match above covers them.
        auto plain = raw;
        auto plainClips = plain.value("clips").toArray();
        auto plainClip = plainClips[0].toObject();
        plainClip.remove("effects");
        plainClips[0] = plainClip;
        plain.insert("clips", plainClips);
        const auto noEffect = psnr(result.image, still(stills(plain, "60"), 60));
        qInfo() << "without the effect PSNR dB" << noEffect;
        QVERIFY(noEffect < 40);
        plainClip = raw.value("clips").toArray()[0].toObject();
        plainClip.remove("caption");
        plainClips[0] = plainClip;
        plain.insert("clips", plainClips);
        const auto noCaption = psnr(result.image, still(stills(plain, "60"), 60));
        qInfo() << "without the caption PSNR dB" << noCaption;
        QVERIFY(noCaption < 60);
        QCOMPARE(model.documentJson(), before);
        QCOMPARE(model.undoStack()->index(), undo);
        QCOMPARE(capture.pending(), 0);
    }
    void sourcePixelsAndErrors() {
        FrameCapture capture(m_testCache.root());
        configure(capture);
        const QString path = media("seek-360p30.mp4");
        const auto facts = nt::probeMedia(path.toStdString());
        QVERIFY(facts.usable());
        const auto reference = stills(document(path, facts.width, facts.height, facts.frameRate), "24");
        QVERIFY(!reference.isEmpty());
        FrameCaptureResult result;
        bool done = false;
        capture.captureSource(path, 24 * 1000.0 / facts.frameRate, [&](const auto& r) { result = r; done = true; });
        QTRY_VERIFY_WITH_TIMEOUT(done, 65000);
        QVERIFY2(result.ok(), qPrintable(result.error));
        const auto score = psnr(result.image, still(reference, 24));
        qInfo() << "source video PSNR dB" << score;
        QVERIFY(score >= 60);
        QImage image(80, 60, QImage::Format_RGBA8888);
        image.fill(QColor(17, 90, 210));
        const auto imagePath = m_dir.filePath("source.png");
        QVERIFY(image.save(imagePath));
        const auto imageReference = stills(document(imagePath, 80, 60, 30, 0, "image"), "0");
        QVERIFY(!imageReference.isEmpty());
        done = false;
        capture.captureSource(imagePath, 999999, [&](const auto& r) { result = r; done = true; });
        QTRY_VERIFY_WITH_TIMEOUT(done, 65000);
        QVERIFY2(result.ok(), qPrintable(result.error));
        const auto imageScore = psnr(result.image, still(imageReference, 0));
        qInfo() << "source image PSNR dB" << imageScore;
        QVERIFY(imageScore >= 60);
        QSignalSpy failures(&capture, &FrameCapture::frameFailed);
        capture.captureSource(m_dir.filePath("missing.mp4"), 0);
        capture.captureSource(media("tone-440-48k-mono.wav"), 0);
        QTRY_COMPARE_WITH_TIMEOUT(failures.size(), 2, 65000);
        QCOMPARE(capture.pending(), 0);
        const auto pid = capture.processId();
        done = false;
        capture.captureSource(path, 1000, [&](const auto& r) { result = r; done = true; });
        QTRY_VERIFY_WITH_TIMEOUT(done, 65000);
        QVERIFY2(result.ok(), qPrintable(result.error));
        QCOMPARE(capture.processId(), pid);
        // The same loaded source at another time shows that other frame.
        const int later = qRound(1000 * facts.frameRate / 1000);
        const auto laterReference = stills(document(path, facts.width, facts.height, facts.frameRate), QString::number(later));
        QVERIFY(!laterReference.isEmpty());
        const auto laterScore = psnr(result.image, still(laterReference, later));
        qInfo() << "second source time PSNR dB" << laterScore;
        QVERIFY(laterScore >= 60);
        QVERIFY(psnr(result.image, still(reference, 24)) < 40);
        // A time past the end gives the last frame at once rather than waiting out a timeout.
        const double duration = facts.durationSec * 1000;
        QVERIFY(duration > 0);
        const double lastFrameMs = duration - 1000 / facts.frameRate;
        const auto lastReference = stills(document(path, facts.width, facts.height, facts.frameRate, lastFrameMs), "0");
        QVERIFY(!lastReference.isEmpty());
        done = false;
        QElapsedTimer pastEnd;
        pastEnd.start();
        capture.captureSource(path, duration + 60000, [&](const auto& r) { result = r; done = true; });
        QTRY_VERIFY_WITH_TIMEOUT(done, 65000);
        QVERIFY2(result.ok(), qPrintable(result.error));
        QVERIFY2(pastEnd.elapsed() < 10000, qPrintable(QString::number(pastEnd.elapsed())));
        const auto lastScore = psnr(result.image, still(lastReference, 0));
        qInfo() << "past the end PSNR dB" << lastScore;
        QVERIFY(lastScore >= 60);
    }
#ifdef Q_OS_UNIX
    void snapshotAfterTypedNotePatch() {
        const auto script = m_dir.filePath("read-note-snapshot.py");
        QFile helper(script); QVERIFY(helper.open(QIODevice::WriteOnly));
        helper.write(R"PY(#!/usr/bin/env python3
import sys, json
for line in sys.stdin:
    request = json.loads(line)
    with open(request['snapshot']) as source:
        pitch = json.load(source)['clips'][0]['notes'][0]['pitch']
    print(json.dumps({'id': request['id'], 'error': 'pitch=' + str(pitch)}), flush=True)
)PY");
        helper.close(); QVERIFY(helper.setPermissions(QFile::ReadOwner | QFile::WriteOwner | QFile::ExeOwner));
        auto raw = fixture(); auto clips = raw.value("clips").toArray(); auto clip = clips[0].toObject();
        clip.insert("mediaType", "midi"); clip.remove("currentAssetId");
        clip.insert("notes", QJsonArray{QJsonObject{{"id", "n"}, {"pitch", 60}, {"velocity", 90}, {"startTick", 0}, {"durationTick", 480}}});
        clips[0] = clip; raw.insert("clips", clips);
        TimelineModel model; QVERIFY(load(model, raw));
        FrameCapture capture(m_testCache.root()); capture.setExecutable(script); capture.setTimeline(&model);
        FrameCaptureResult first, second; bool a = false, b = false;
        capture.captureSequence(0, [&](const auto& r) { first = r; a = true; });
        QTRY_VERIFY_WITH_TIMEOUT(a, 10000); QCOMPARE(first.error, QString("pitch=60"));
        const nt::app::Edit edit(nt::app::TypedEdit(
            [](const nt::schema::Root& root, const QJsonObject& payload) {
                return nt::midi::patchTypedNotes("midi.moveNotes", root, payload);
            }));
        QVERIFY(model.applyEdit("midi.moveNotes", {{"clipId", "c"}, {"notes", QJsonArray{QJsonObject{{"id", "n"}, {"pitch", 62}}}}}, edit));
        capture.captureSequence(0, [&](const auto& r) { second = r; b = true; });
        QTRY_VERIFY_WITH_TIMEOUT(b, 10000); QCOMPARE(second.error, QString("pitch=62"));
    }
#endif
    void snapshotAfterEdit() {
        TimelineModel model;
        QVERIFY(load(model, fixture()));
        FrameCapture capture(m_testCache.root());
        configure(capture, &model);
        FrameCaptureResult first, second;
        bool a = false, b = false;
        capture.captureSequence(1000, [&](const auto& r) { first = r; a = true; });
        QVERIFY(model.moveClip("c", 1500));
        const auto edited = model.documentJson();
        const auto undo = model.undoStack()->index();
        capture.captureSequence(1000, [&](const auto& r) { second = r; b = true; });
        QTRY_VERIFY_WITH_TIMEOUT(a && b, 65000);
        QVERIFY2(first.ok(), qPrintable(first.error));
        QVERIFY2(second.ok(), qPrintable(second.error));
        QVERIFY(psnr(first.image, second.image) < 40);
        QCOMPARE(model.documentJson(), edited);
        QCOMPARE(model.undoStack()->index(), undo);
    }
    void originalPixelsAndUnavailableOriginal() {
        auto raw = fixture();
        const auto reference = stills(raw, "30");
        QVERIFY(!reference.isEmpty());
        auto clips = raw.value("clips").toArray();
        auto clip = clips[0].toObject();
        clip.insert("originalMediaPath", clip.value("mediaPath"));
        clip.insert("mediaPath", media("colorbars-bt709-full.mp4"));
        clip.insert("currentAssetId", QString(32, u'a'));
        clips[0] = clip;
        raw.insert("clips", clips);
        TimelineModel model;
        QVERIFY(load(model, raw));
        FrameCapture capture(m_testCache.root());
        configure(capture, &model);
        FrameCaptureResult result;
        bool done = false;
        capture.captureSequence(1001, [&](const auto& r) { result = r; done = true; });
        QTRY_VERIFY_WITH_TIMEOUT(done, 65000);
        QVERIFY2(result.ok(), qPrintable(result.error));
        QCOMPARE(result.image.size(), QSize(640, 360));
        const auto score = psnr(result.image, still(reference, 30));
        qInfo() << "original instead of proxy PSNR dB" << score;
        QVERIFY(score >= 60);
        clip.remove("originalMediaPath");
        clips[0] = clip;
        raw.insert("clips", clips);
        QVERIFY(load(model, raw));
        QSignalSpy failures(&capture, &FrameCapture::frameFailed);
        capture.captureSequence(0);
        QCOMPARE(failures.size(), 0);
        QTRY_COMPARE_WITH_TIMEOUT(failures.size(), 1, 10000);
        QCOMPARE(failures[0][1].toString(), QString("The original media for c is unavailable. Reconnect and reload the timeline before exporting."));
        clip.insert("originalMediaPath", m_dir.filePath("missing-original.mp4"));
        clips[0] = clip;
        raw.insert("clips", clips);
        QVERIFY(load(model, raw));
        capture.captureSequence(0);
        QTRY_COMPARE_WITH_TIMEOUT(failures.size(), 2, 10000);
        QCOMPARE(failures[1][1].toString(), QString("The original media for c is missing from the cache. Reconnect and reload the timeline before exporting."));
    }
    void lifecycle() {
        TimelineModel model;
        QVERIFY(load(model, fixture()));
        FrameCapture capture(m_testCache.root());
        configure(capture, &model);
        std::map<int, int> results;
        const auto record = [&](const auto& r) {
            QCOMPARE(QThread::currentThread(), qApp->thread());
            ++results[r.requestId];
        };
        QSignalSpy ready(&capture, &FrameCapture::frameReady);
        QSignalSpy cancelled(&capture, &FrameCapture::frameCancelled);
        QSignalSpy failed(&capture, &FrameCapture::frameFailed);
        const int before = capture.captureSequence(0, record);
        capture.cancel(before);
        const int during = capture.captureSequence(1000, record);
        QTRY_VERIFY_WITH_TIMEOUT(capture.processId() > 0, 10000);
        QTest::qWait(20);
        capture.cancel(during);
        QTRY_COMPARE(cancelled.size(), 2);
        const int next = capture.captureSequence(2000, record);
        QTRY_COMPARE_WITH_TIMEOUT(ready.size(), 1, 65000);
        QVERIFY(before > 0 && during > before && next > during);
        capture.cancel(next);
        const int killed = capture.captureSequence(500, record);
        capture.killChildForTest();
        QTRY_COMPARE_WITH_TIMEOUT(failed.size(), 1, 10000);
        const int recovered = capture.captureSequence(1000, record);
        QTRY_COMPARE_WITH_TIMEOUT(ready.size(), 2, 65000);
        const int detached = capture.captureSequence(2000, record);
        capture.setTimeline(nullptr);
        QTRY_COMPARE_WITH_TIMEOUT(cancelled.size(), 3, 10000);
        QTRY_COMPARE(capture.pending(), 0);
        QTest::qWait(200);
        for (int id : {before, during, next, killed, recovered, detached}) QCOMPARE(results[id], 1);
        bool called = false;
        {
            FrameCapture doomed(m_testCache.root());
            configure(doomed, &model);
            doomed.captureSequence(0, [&](const auto&) { called = true; });
        }
        QTest::qWait(50);
        QVERIFY(!called);
        {
            FrameCapture doomed(m_testCache.root());
            configure(doomed, &model);
            doomed.captureSequence(0, [&](const auto&) { called = true; });
            QTRY_VERIFY_WITH_TIMEOUT(doomed.processId() > 0, 10000);
        }
        QTest::qWait(50);
        QVERIFY(!called);
        auto dyingModel = std::make_unique<TimelineModel>();
        QVERIFY(load(*dyingModel, fixture()));
        capture.setTimeline(dyingModel.get());
        capture.captureSequence(100);
        dyingModel.reset();
        QTRY_COMPARE(cancelled.size(), 4);
        QCOMPARE(capture.timeline(), nullptr);
    }
    void idleRestart() {
        FrameCapture capture(m_testCache.root());
        configure(capture);
        capture.setIdleInterval(200);
        QSignalSpy ready(&capture, &FrameCapture::frameReady);
        capture.captureSource(media("seek-360p30.mp4"), 0);
        QTRY_COMPARE_WITH_TIMEOUT(ready.size(), 1, 65000);
        QVERIFY(capture.processId() > 0);
        QTRY_VERIFY_WITH_TIMEOUT(capture.processId() == 0, 10000);
        capture.captureSource(media("seek-360p30.mp4"), 1000);
        QTRY_COMPARE_WITH_TIMEOUT(ready.size(), 2, 65000);
    }
    void cancelledBeforeStartStillCloses() {
        FrameCapture capture(m_testCache.root());
        configure(capture);
        capture.setIdleInterval(200);
        QSignalSpy cancelled(&capture, &FrameCapture::frameCancelled);
        const int id = capture.captureSource(media("seek-360p30.mp4"), 0);
        QTRY_VERIFY_WITH_TIMEOUT(capture.processId() > 0, 10000);
        capture.cancel(id);
        QTRY_COMPARE(cancelled.size(), 1);
        // A child started for nothing goes away after the idle time like any other.
        QTRY_VERIFY_WITH_TIMEOUT(capture.processId() == 0, 10000);
    }
    void failedSnapshotIsRetried() {
        const auto original = m_dir.filePath("late-original.mp4");
        auto raw = fixture();
        auto clips = raw.value("clips").toArray();
        auto clip = clips[0].toObject();
        clip.insert("originalMediaPath", original);
        clips[0] = clip;
        raw.insert("clips", clips);
        TimelineModel model;
        QVERIFY(load(model, raw));
        FrameCapture capture(m_testCache.root());
        configure(capture, &model);
        QSignalSpy failures(&capture, &FrameCapture::frameFailed);
        QSignalSpy ready(&capture, &FrameCapture::frameReady);
        capture.captureSequence(0);
        QTRY_COMPARE_WITH_TIMEOUT(failures.size(), 1, 10000);
        // The cache has the file now, with no change to the document.
        QVERIFY(QFile::copy(media("seek-360p30.mp4"), original));
        capture.captureSequence(0);
        QTRY_COMPARE_WITH_TIMEOUT(ready.size(), 1, 65000);
        QCOMPARE(failures.size(), 1);
    }
    void largeDocumentRequestStaysQuick() {
        auto raw = fixture();
        auto clips = raw.value("clips").toArray();
        const auto base = clips[0].toObject();
        clips = {};
        for (int i = 0; i < 2000; ++i) {
            auto clip = base;
            clip.insert("id", QStringLiteral("c%1").arg(i));
            clip.insert("startMs", i * 3000);
            clips.append(clip);
        }
        raw.insert("clips", clips);
        TimelineModel model;
        QVERIFY(load(model, raw));
        FrameCapture capture(m_testCache.root());
        configure(capture, &model);
        QSignalSpy ready(&capture, &FrameCapture::frameReady);
        QElapsedTimer call;
        call.start();
        capture.captureSequence(0);
        const auto first = call.nsecsElapsed() / 1000000.0;
        call.restart();
        capture.captureSequence(0);
        const auto second = call.nsecsElapsed() / 1000000.0;
        qInfo() << "2000 clip request ms: first" << first << "same document" << second;
#if defined(__SANITIZE_ADDRESS__) || defined(__SANITIZE_UNDEFINED__)
        constexpr double kFirstLimitMs = 400.0;
#elif defined(__has_feature)
#if __has_feature(address_sanitizer) || __has_feature(undefined_behavior_sanitizer)
        constexpr double kFirstLimitMs = 400.0;
#else
        constexpr double kFirstLimitMs = 100.0;
#endif
#else
        constexpr double kFirstLimitMs = 100.0;
#endif
        QVERIFY2(first < kFirstLimitMs, qPrintable(QString::number(first)));
        QVERIFY2(second < 1, qPrintable(QString::number(second)));
        QTRY_COMPARE_WITH_TIMEOUT(ready.size(), 2, 65000);
    }
#ifdef Q_OS_UNIX
    void stuckHelperIsKilled() {
        const auto script = m_dir.filePath("stuck.sh");
        QFile file(script);
        QVERIFY(file.open(QIODevice::WriteOnly));
        file.write("#!/bin/sh\nexec sleep 300\n");
        file.close();
        QVERIFY(file.setPermissions(file.permissions() | QFileDevice::ExeOwner));
        FrameCapture capture(m_testCache.root());
        capture.setExecutable(script);
        capture.setWatchdogInterval(300);
        QSignalSpy failures(&capture, &FrameCapture::frameFailed);
        capture.captureSource(media("seek-360p30.mp4"), 0);
        QTRY_COMPARE_WITH_TIMEOUT(failures.size(), 1, 10000);
        QVERIFY2(failures[0][1].toString().contains("stopped responding"), qPrintable(failures[0][1].toString()));
        QCOMPARE(capture.pending(), 0);
        QTRY_COMPARE(capture.processId(), 0);
        // The next request starts a new helper.
        QSignalSpy ready(&capture, &FrameCapture::frameReady);
        configure(capture);
        capture.setWatchdogInterval(60000);
        capture.captureSource(media("seek-360p30.mp4"), 0);
        QTRY_COMPARE_WITH_TIMEOUT(ready.size(), 1, 65000);
    }
#endif
    // A capture abandoned after its read-back must not answer the next request.
    void cancelledReadbackDoesNotAnswerNextCapture() {
        TimelineModel model;
        const auto raw = fixture();
        QVERIFY(load(model, raw));
        const auto reference = stills(raw, "90");
        QVERIFY(!reference.isEmpty());
        nt::exporting::OffscreenFrames frames(model);
        const auto never = [] { return false; };
        const double first = 3 * 1000.0 / model.fps();
        QVERIFY(!frames.captureAt(first, never).isNull());
        // Decoders are warm at this time, so the first render reads back. Cancel right after it.
        int checks = 0;
        const auto image = frames.captureAt(first, [&] { return ++checks > 1; });
        QVERIFY(image.isNull());
        QVERIFY(checks > 1);
        const auto next = frames.captureAt(90 * 1000.0 / model.fps(), never);
        const auto score = psnr(next, still(reference, 90));
        qInfo() << "after an abandoned read-back PSNR dB" << score;
        QVERIFY(score >= 60);
    }
    void asynchronousErrors() {
        FrameCapture capture(m_testCache.root());
        configure(capture);
        QSignalSpy failures(&capture, &FrameCapture::frameFailed);
        const int noTimeline = capture.captureSequence(0);
        const int negative = capture.captureSource("file", -1);
        const int nan = capture.captureSource("file", std::numeric_limits<double>::quiet_NaN());
        const int infinity = capture.captureSequence(std::numeric_limits<double>::infinity());
        const int empty = capture.captureSource({}, 0);
        QCOMPARE(failures.size(), 0);
        QVERIFY(noTimeline > 0 && negative > noTimeline && nan > negative && infinity > nan && empty > infinity);
        QTRY_COMPARE(failures.size(), 5);
        QCOMPARE(capture.pending(), 0);
        capture.setExecutable(m_dir.filePath("no-executable"));
        capture.captureSource(media("seek-360p30.mp4"), 0);
        QTRY_COMPARE_WITH_TIMEOUT(failures.size(), 6, 10000);
        configure(capture);
        QSignalSpy ready(&capture, &FrameCapture::frameReady);
        capture.captureSource(media("seek-360p30.mp4"), 0);
        QTRY_COMPARE_WITH_TIMEOUT(ready.size(), 1, 65000);
    }
    void cancelBeforeQueuedErrorDelivery() {
        FrameCapture capture(m_testCache.root());
        QSignalSpy failures(&capture, &FrameCapture::frameFailed);
        QSignalSpy cancelled(&capture, &FrameCapture::frameCancelled);
        const int id = capture.captureSource({}, 0);
        capture.cancel(id);
        QCOMPARE(failures.size(), 0);
        QCOMPARE(cancelled.size(), 0);
        QTRY_COMPARE(cancelled.size(), 1);
        QCOMPARE(failures.size(), 0);
        QCOMPARE(capture.pending(), 0);
    }
    void mountedQml() {
        QQmlEngine engine;
        m_testCache.install(engine);
        QQmlComponent component(&engine);
        component.setData(R"(import QtQuick
import NodeTool.Timeline
Item {
    width: 200; height: 120
    FrameCapture {
        id: capture; objectName: "capture"
        onFrameReady: (requestId, image, timeMs) => { picture.image = image }
    }
    FrameImage { id: picture; objectName: "picture"; width: 100; height: 100 }
    FrameImage { objectName: "empty"; x: 100; width: 100; height: 100 }
})", QUrl());
        std::unique_ptr<QObject> item(component.create());
        QVERIFY2(item, qPrintable(component.errorString()));
        auto* capture = item->findChild<FrameCapture*>("capture");
        auto* picture = item->findChild<FrameImage*>("picture");
        auto* empty = item->findChild<FrameImage*>("empty");
        QVERIFY(capture && picture && empty);
        configure(*capture);
        QSignalSpy ready(capture, &FrameCapture::frameReady);
        capture->captureSource(media("seek-360p30.mp4"), 500);
        QTRY_COMPARE_WITH_TIMEOUT(ready.size(), 1, 65000);
        QVERIFY(!picture->image().isNull());
        QCOMPARE(picture->implicitWidth(), qreal(picture->image().width()));
        QCOMPARE(picture->implicitHeight(), qreal(picture->image().height()));
        const auto rendered = render(*qobject_cast<QQuickItem*>(item.get()));
        QVERIFY(!rendered.isNull());
        QVERIFY(rendered.pixelColor(50, 50).alpha() > 0);
        QCOMPARE(rendered.pixelColor(50, 0).alpha(), 0);
        QCOMPARE(rendered.pixelColor(150, 50).alpha(), 0);
        QCOMPARE(rendered.pixelColor(50, 110).alpha(), 0);
        // A new scene graph, as when the item moves to another window, still shows the frame.
        const auto again = render(*qobject_cast<QQuickItem*>(item.get()));
        QVERIFY(!again.isNull());
        QCOMPARE(again.pixelColor(50, 50), rendered.pixelColor(50, 50));
    }
    // The headless agent driver runs the app on the offscreen platform. Qt Quick
    // uses the software scene graph there, which shows and grabs windows
    // (ui_screenshot) but cannot drive a QQuickRenderControl. capture_frame and
    // read_scopes capture through the frame server child, which must still
    // render real frames, and the window must still grab after a capture.
    void offscreenPlatformWindowAndCapture() {
        if (QGuiApplication::platformName() != u"offscreen") {
            QSKIP("Runs on the offscreen platform only (tst_framecapture_offscreen)");
        }
        const QColor windowColor(40, 160, 90);
        QQuickWindow window;
        window.setColor(windowColor);
        window.resize(64, 48);
        window.show();
        QVERIFY(QTest::qWaitForWindowExposed(&window));
        QCOMPARE(window.rendererInterface()->graphicsApi(), QSGRendererInterface::Software);
        const auto grabbed = window.grabWindow();
        QVERIFY(!grabbed.isNull());
        QCOMPARE(grabbed.pixelColor(grabbed.width() / 2, grabbed.height() / 2).rgb(), windowColor.rgb());

        const QColor fill(17, 90, 210);
        QImage source(80, 60, QImage::Format_RGBA8888);
        source.fill(fill);
        const auto imagePath = m_dir.filePath("offscreen-platform.png");
        QVERIFY(source.save(imagePath));
        TimelineModel model;
        QVERIFY(load(model, document(imagePath, 80, 60, 30, 0, "image")));
        FrameCapture capture(m_testCache.root());
        configure(capture, &model);
        FrameCaptureResult result;
        bool done = false;
        capture.captureSequence(500, [&](const auto& r) { result = r; done = true; });
        QTRY_VERIFY_WITH_TIMEOUT(done, 65000);
        QVERIFY2(result.ok(), qPrintable(result.error));
        QCOMPARE(result.image.size(), source.size());
        const QColor center = result.image.pixelColor(40, 30);
        qInfo() << "offscreen platform capture" << center << "expected" << fill;
        QVERIFY(std::abs(center.red() - fill.red()) <= 2);
        QVERIFY(std::abs(center.green() - fill.green()) <= 2);
        QVERIFY(std::abs(center.blue() - fill.blue()) <= 2);
        QCOMPARE(center.alpha(), 255);

        const auto after = window.grabWindow();
        QVERIFY(!after.isNull());
        QCOMPARE(after.pixelColor(after.width() / 2, after.height() / 2).rgb(), windowColor.rgb());
    }
};
QTEST_MAIN(FrameCaptureTest)
#include "tst_framecapture.moc"
