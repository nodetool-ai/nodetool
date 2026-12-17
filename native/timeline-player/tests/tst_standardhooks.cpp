// The standard preview hooks reach every host that renders timelines.
// tst_standardhooks links the startup registrars, as the timeline app does.
// tst_standardhooks_explicit links none and calls registerStandardHooks(), as
// another host may. A missing effect, blend mode, matte, text source or
// decorator fails one of them.
#include "audio/Mixer.h"
#include "model/TimelineJson.h"
#include "preview/ClipFieldJson.h"
#include "preview/SceneEval.h"
#include "preview/StandardHooks.h"
#include "preview/layers/SceneHooks.h"
#include "preview/effects/BlendModes.h"
#include "render2d/Paint.h"
#include <QImage>
#include <QJsonArray>
#include <QtTest>
#include <algorithm>
#include <array>
#include <cmath>
#include <limits>
#include <string>
#include <type_traits>

using namespace Qt::StringLiterals;

static_assert(!std::is_move_assignable_v<nt::HookRegistrations>);

namespace {
#ifndef NT_EFFECTS_STARTUP_ONLY
// A video clip with a caption and a group with an effect: the effect
// decorators mark the video layer and the group surface, and the render2d
// decorator gives the caption layer its words.
nt::Timeline probeDocument() {
    return *nt::parseTimelineJson(R"({"fps":30,"width":64,"height":32,"durationMs":1000,
      "tracks":[{"id":"v","type":"video"}],"clips":[
        {"id":"g","trackId":"v","mediaType":"group","startMs":0,"durationMs":1000,
         "effects":[{"enabled":true,"type":"invert"}]},
        {"id":"a","trackId":"v","parentId":"g","mediaType":"video","status":"generated",
         "currentAssetId":"fixture","startMs":0,"durationMs":1000,"width":64,"height":32,
         "caption":{"words":[{"text":"hello","startMs":0,"endMs":1000}]}}]})")
                .timeline;
}

#endif

// Synthetic audio PCM and a square output with a two-to-one source.
nt::Timeline playbackDocument() {
    return *nt::parseTimelineJson(R"({"fps":30,"width":64,"height":64,"durationMs":1000,
      "tracks":[{"id":"v","type":"video","automation":[{"target":{"kind":"clip","property":"opacity"},
        "points":[{"timeMs":0,"value":1},{"timeMs":1000,"value":0}]}]},
        {"id":"a","type":"audio","automation":[{"target":{"kind":"mixer","param":"volumeDb"},
        "points":[{"timeMs":0,"value":0},{"timeMs":500,"value":-20}]}]}],
      "clips":[{"id":"v1","trackId":"v","mediaType":"video","status":"generated","currentAssetId":"video",
        "startMs":0,"durationMs":1000,"width":128,"height":64,
        "reframe":{"mode":"center","keyframes":[{"sourceMs":0,"x":0.25,"y":0.5},
                                                {"sourceMs":1000,"x":0.75,"y":0.5}]}},
        {"id":"a1","trackId":"a","mediaType":"audio","status":"generated","audioPath":"synthetic",
         "startMs":0,"durationMs":1000,"timeRemap":{"keyframes":[{"t":0,"sourceMs":0},{"t":1,"sourceMs":2000}]}}]})")
                .timeline;
}

#ifndef NT_EFFECTS_STARTUP_ONLY
// The decorators cannot be listed from the registries, so evaluate a scene.
QStringList missingDecorators() {
    QStringList missing;
    const auto frame = nt::evaluateScene(probeDocument(), 0);
    const auto layer = [&frame](const char* kind) {
        return std::ranges::find_if(frame.layers, [kind](const nt::ActiveLayer& item) { return item.kind == kind; });
    };
    if (const auto video = layer("video"); video == frame.layers.end() || !video->ext.contains("effectSourceRect")) {
        missing.append(QStringLiteral("decorator:effects-layer"));
    }
    if (const auto caption = layer("caption"); caption == frame.layers.end() || !caption->ext.contains("caption")) {
        missing.append(QStringLiteral("decorator:render2d-layer"));
    }
    if (std::ranges::none_of(frame.precomposites, [](const nt::PrecompositeLayer& group) {
            return group.ext.value("effectGroupSurface").toBool();
        })) {
        missing.append(QStringLiteral("decorator:effects-group"));
    }
    return missing;
}

QStringList allMissing() { return nt::missingStandardHooks() + missingDecorators(); }
#endif
}

class TestStandardHooks : public QObject {
    Q_OBJECT
private slots:
    void audioLoopRepeatsSourceWindowsThroughSharedPlaybackHooks() {
        const auto hooks = nt::registerStandardHooks();
        const auto parsed = nt::parseTimelineJson(R"({"fps":30,"width":64,"height":64,
          "tracks":[{"id":"a","type":"audio"}],"clips":[
          {"id":"loop","trackId":"a","mediaType":"audio","status":"generated","audioPath":"synthetic",
           "startMs":0,"durationMs":5500,"inPointMs":250,"loopLengthMs":2000,"speedMultiplier":2}]})");
        if (!parsed.timeline) {
            QFAIL("the loop fixture did not parse");
        }
        const auto plan = nt::audio::buildMixPlan(*parsed.timeline);
        QCOMPARE(plan.voices.size(), size_t(3));
        for (size_t i = 0; i < plan.voices.size(); ++i) {
            const auto& voice = plan.voices[i];
            QCOMPARE(voice.startMs, double(i) * 2000);
            QCOMPARE(voice.durationMs, i == 2 ? 1500.0 : 2000.0);
            QCOMPARE(voice.inPointMs, 250.0);
            QCOMPARE(voice.sourceRate, 2.0);
        }
        QCOMPARE(plan.voices[1].sourceFrameAt(2500, 48000), 60000.0);
    }

    void timeRemapAndMixerAutomation() {
        const auto hooks = nt::registerStandardHooks();
        const auto plan = nt::audio::buildMixPlan(playbackDocument());
        QCOMPARE(plan.voices.size(), std::size_t{1});
        QCOMPARE(plan.voices[0].sourceRate, 2.0);
        // At 500 ms the remap reads source frame 48,000. The track gain
        // is -20 dB, so the impulse arrives at a tenth of its PCM value.
        std::array<float, 2> input{1, -1}, output{};
        nt::audio::VoicePcm pcm{.linear = input.data(), .linearFirst = 48000, .linearCount = 1};
        nt::audio::MixStats stats;
        nt::audio::mixBlock(plan, &pcm, 48000, 500, 1000.0 / 48000, 1, output.data(), stats);
        QCOMPARE(output[0], 0.1f);
        QCOMPARE(output[1], -0.1f);
    }

    void pictureAutomation() {
        const auto hooks = nt::registerStandardHooks();
        const auto frame = nt::evaluateScene(playbackDocument(), 500);
        QCOMPARE(frame.layers.size(), std::size_t{1});
        QCOMPARE(frame.layers[0].opacity, 0.5);
    }

    void dynamicReframe() {
        const auto hooks = nt::registerStandardHooks();
        const auto document = playbackDocument();
        const auto first = nt::evaluateScene(document, 0);
        const auto middle = nt::evaluateScene(document, 500);
        QCOMPARE(first.layers.size(), std::size_t{1});
        QCOMPARE(middle.layers.size(), std::size_t{1});
        const std::array<float, 4> firstCrop{0, 0, 0.5f, 1};
        const std::array<float, 4> middleCrop{0.25f, 0, 0.5f, 1};
        QCOMPARE(first.layers[0].sourceRect, firstCrop);
        QCOMPARE(middle.layers[0].sourceRect, middleCrop);
    }
    void effectsUseTheCroppedSourceRectangle() {
        const auto hooks = nt::registerStandardHooks();
        auto document = playbackDocument();
        nt::preview::setEffectsJson(document.clips.front(), QJsonArray{QJsonObject{{"enabled", true}, {"type", "invert"}}});
        const auto frame = nt::evaluateScene(document, 500);
        QCOMPARE(frame.layers.size(), std::size_t{1});
        QCOMPARE(frame.layers[0].ext.value("effectSourceRect").toArray(), (QJsonArray{0.25, 0, 0.5, 1}));
    }
    void automatedInsertForwardsDeviceBlockFrames() {
        const auto hooks = nt::registerStandardHooks();
        struct BlockProbe final : nt::audio::BlockProcessor {
            double rateSeen = 0.0;
            int blockFramesSeen = -1;
            void prepare(double rate) override { rateSeen = rate; blockFramesSeen = 0; }
            void prepare(double rate, int deviceBlockFrames) override {
                rateSeen = rate;
                blockFramesSeen = deviceBlockFrames;
            }
            void process(std::span<float>, const nt::audio::BlockContext&) noexcept override {}
        };
        auto probe = std::make_shared<BlockProbe>();
        probe->id = "instrument";
        const auto token = nt::audio::registerMixPlanStage(
            "test.automated-insert-probe",
            [probe](const nt::Timeline&, nt::audio::MixPlan& plan) {
                if (!plan.tracks.empty()) {
                    plan.tracks[0].processors.push_back(probe);
                }
            },
            50);
        const auto parsed = nt::parseTimelineJson(R"({"fps":30,"width":64,"height":64,"durationMs":1000,
          "tracks":[{"id":"a","type":"audio","automation":[{"target":{"kind":"device","deviceId":"instrument","param":"cutoffHz"},
            "points":[{"timeMs":0,"value":200},{"timeMs":1000,"value":2000}]}]}],
          "clips":[{"id":"a1","trackId":"a","mediaType":"audio","status":"generated","audioPath":"synthetic",
            "startMs":0,"durationMs":1000}]})");
        QVERIFY(parsed.timeline);
        auto plan = nt::audio::buildMixPlan(*parsed.timeline);
        nt::audio::unregisterMixPlanStage(token);
        QCOMPARE(plan.tracks.size(), std::size_t{1});
        QCOMPARE(plan.tracks[0].processors.size(), std::size_t{1});
        // Wrapped in AutomatedInsert, not the bare probe.
        QVERIFY(plan.tracks[0].processors[0].get() != probe.get());
        nt::audio::prepareMixPlan(plan, 48000.0, 256);
        QCOMPARE(probe->rateSeen, 48000.0);
        QCOMPARE(probe->blockFramesSeen, 256);
    }
    void cameraDuplicateKeyframesAndNonFiniteBlurSigma() {
        const auto parsed = nt::parseTimelineJson(R"({"fps":30,"width":640,"height":360,"durationMs":1000,
          "scene":{"camera":{"x":0,"y":0,"depthPx":0,"focalLengthPx":1000,"keyframes":[
            {"timeMs":0,"x":0,"y":0,"depthPx":0},
            {"timeMs":500,"x":10,"y":20,"depthPx":0},
            {"timeMs":500,"x":30,"y":40,"depthPx":0},
            {"timeMs":1000,"x":100,"y":200,"depthPx":0}
          ]}},
          "tracks":[{"id":"v","type":"video"}],
          "clips":[{"id":"c1","trackId":"v","mediaType":"video","status":"generated","currentAssetId":"v",
            "startMs":0,"durationMs":1000,"width":640,"height":360,
            "transform":{"position":{"x":100,"y":50},"scale":{"x":1,"y":1}}}]})");
        QVERIFY(parsed.timeline);
        const auto frame = nt::evaluateScene(*parsed.timeline, 500.0);
        QCOMPARE(frame.layers.size(), std::size_t{1});
        QVERIFY(frame.layers[0].transform.has_value());
        QVERIFY(std::isfinite(frame.layers[0].transform->position.x));
        QVERIFY(std::isfinite(frame.layers[0].transform->position.y));
        QVERIFY(std::isfinite(frame.layers[0].transform->scale.x));
        QVERIFY(std::isfinite(frame.layers[0].transform->scale.y));

        QImage img(8, 8, QImage::Format_RGBA8888_Premultiplied);
        img.fill(Qt::red);
        for (const double badSigma : {std::numeric_limits<double>::quiet_NaN(),
                                      std::numeric_limits<double>::infinity(),
                                      -std::numeric_limits<double>::infinity(),
                                      0.0, -1.0}) {
            const QImage out = nt::render2d::blurred(img, badSigma);
            QCOMPARE(out.size(), img.size());
            QCOMPARE(out.pixel(0, 0), img.pixel(0, 0));
        }
    }
#ifdef NT_STARTUP_REGISTRARS
    void registrarsRegisterEveryHook() {
        const auto missing = allMissing();
        QVERIFY2(missing.isEmpty(), qPrintable(u"missing: "_s + missing.join(u", ")));
    }
    void explicitCallDoesNotRegisterTwice() {
        const auto layers = nt::sceneHooks().layers.size();
        const auto registrations = nt::registerStandardHooks();
        QVERIFY(registrations.empty());
        QCOMPARE(nt::sceneHooks().layers.size(), layers);
    }
#elif !defined(NT_EFFECTS_STARTUP_ONLY)
    void nothingRegisteredWithoutRegistrars() {
        const auto missing = allMissing();
        QVERIFY(missing.contains(QStringLiteral("mix:clip-loops")));
        for (const auto mode : nt::effects::blendModes) {
            QVERIFY(missing.contains(QStringLiteral("blend:") + QLatin1StringView(mode.data(), qsizetype(mode.size()))));
        }
        QVERIFY(missing.contains(QStringLiteral("layer-source:text")));
        QVERIFY(missing.contains(QStringLiteral("decorator:effects-layer")));
        QVERIFY(missing.contains(QStringLiteral("decorator:render2d-layer")));
    }
    void explicitCallRegistersEveryHook() {
        const auto missingBefore = allMissing();
        const auto layersBefore = nt::sceneHooks().layers.size();
        {
            const auto registrations = nt::registerStandardHooks();
            QVERIFY(!registrations.empty());
            const auto missing = allMissing();
            QVERIFY2(missing.isEmpty(), qPrintable(u"missing: "_s + missing.join(u", ")));
        }
        // Destroying the registrations removes every hook again.
        QCOMPARE(allMissing(), missingBefore);
        QCOMPARE(nt::sceneHooks().layers.size(), layersBefore);
    }
    void singleApplicationOwner() {
        const auto missingBefore = allMissing();
        {
            auto owner = nt::registerStandardHooks();
            const auto layers = nt::sceneHooks().layers.size();
            const auto redundant = nt::registerStandardHooks();
            QVERIFY(redundant.empty());
            const auto moved = std::move(owner);
            QVERIFY(owner.empty());
            QVERIFY(!moved.empty());
            QCOMPARE(nt::sceneHooks().layers.size(), layers);
            QVERIFY(allMissing().isEmpty());
        }
        QCOMPARE(allMissing(), missingBefore);
    }
#endif
};

QTEST_MAIN(TestStandardHooks)
#include "tst_standardhooks.moc"
