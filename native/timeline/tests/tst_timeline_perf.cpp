#include "app/startup/QmlGcStep.h"
#include "audio/automation/Automation.h"
#include "edit/keyframes/ClipInspectorController.h"
#include "measure/StressDocument.h"
#include "DockLayoutStore.h"
#include "measure/ObjectCreations.h"
#include "measure/ValueWriteBacks.h"
#include "app/startup/LocalDocumentSaver.h"
#include "server/AutosaveController.h"
#include "measure/OffscreenRhi.h"
#include "preview/hw/HwWindow.h"
#include <QAbstractItemModel>
#include <QAbstractAnimation>
#include <QSignalSpy>
#include <QStandardItemModel>
#include "midi/PianoRollController.h"
#include "midi/NoteLayerItem.h"
// UI-thread-only stress driver. QPA stays offscreen in both render modes.
// Counter/profiler and timing passes run in separate fresh processes.
#include "app/EditRegistry.h"
#include "aiassist/AssistantCommands.h"
#include "edit/ClipGestureController.h"
#include "model/TimelineJson.h"
#include "model/TimelineModel.h"
#include "model/LaneClipModel.h"
#include "markers/MarkerWindowModel.h"
#include "playback/PlaybackClock.h"
#include "server/AssetCache.h"
#include "server/TimelineAssetCacheContext.h"
#include "ui/TimelineGestureArea.h"
#include "ui/TimelineViewState.h"

#include <QCommandLineParser>
#include <QCoreApplication>
#include <QCryptographicHash>
#include <QDir>
#include <QElapsedTimer>
#include <QFile>
#include <QGuiApplication>
#include <QStyleHints>
#include <QImage>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QMouseEvent>
#include <QMetaMethod>
#include <QNativeGestureEvent>
#include <QPointingDevice>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQmlExpression>
#include <QQuickItem>
#include <QQuickStyle>
#include <QQuickWindow>
#include <QSGRendererInterface>
#include <QTemporaryDir>
#include <QTest>
#include <QWheelEvent>
#include <qpa/qwindowsysteminterface.h>

#include <private/qqmlengine_p.h>
#include <private/qqmlprofiler_p.h>
#include <private/qv4engine_p.h>
#include <private/qv4profiling_p.h>

#ifdef __APPLE__
#include <malloc/malloc.h>
#endif

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <exception>
#include <map>
#include <memory>
#include <numeric>
#include <string>
#include <tuple>
#include <vector>

// UI thread only. Visual comparisons advance animations by frames rather than
// wall time, so a slower diagnostic pass cannot change an animation boundary.
class FrameAnimationDriver final : public QAnimationDriver {
public:
    FrameAnimationDriver() { install(); }
    FrameAnimationDriver(const FrameAnimationDriver&) = delete;
    FrameAnimationDriver& operator=(const FrameAnimationDriver&) = delete;
    FrameAnimationDriver(FrameAnimationDriver&&) = delete;
    FrameAnimationDriver& operator=(FrameAnimationDriver&&) = delete;
    ~FrameAnimationDriver() override { uninstall(); }
    qint64 elapsed() const override { return m_elapsed; }
    void advance() override { m_elapsed += 16; advanceAnimation(); }
private:
    qint64 m_elapsed = 0;
};

// UI thread only. Counts active subscriptions dispatched by model notifications,
// including C++ lambdas, queued deliveries and QML Connections. Cascaded signals
// on other objects are outside this counter. The monitor excludes itself.
class MeasuredTimelineModel final : public TimelineModel {
public:
    MeasuredTimelineModel() {
        watch(&TimelineModel::changed);
        watch(&TimelineModel::timelineChanged);
        watch(&TimelineModel::clipsChanged);
        watch(&TimelineModel::markersChanged);
        watch(&TimelineModel::sourceChanged);
        watch(&TimelineModel::previewChanged);
        watch(&TimelineModel::timelineIdChanged);
        watch(&TimelineModel::projectIdChanged);
        watch(&TimelineModel::sourcePathChanged);
        watch(&TimelineModel::nameChanged);
        watch(&TimelineModel::fpsChanged);
        watch(&TimelineModel::dropFrameChanged);
        watch(&TimelineModel::durationMsChanged);
        watch(&TimelineModel::canvasWidthChanged);
        watch(&TimelineModel::canvasHeightChanged);
        watch(&TimelineModel::contentEndMsChanged);
        watch(&TimelineModel::clipCountChanged);
        watch(&TimelineModel::beforeCommand);
    }
    template<class Signal, class Callback>
    void countSignal(Signal signal, QObject& context, Callback callback) {
        const auto signature = QByteArray("2") + QMetaMethod::fromSignal(signal).methodSignature();
        ++m_counterReceivers[signature];
        connect(this, signal, &context, std::move(callback));
        connect(&context, &QObject::destroyed, this, [this, signature] { --m_counterReceivers[signature]; });
    }
    qint64 listenersCalled = 0;
    // Receivers of the watched signals plus the receivers that keyed notifiers reached.
    qint64 listeners() const { return listenersCalled + keyedListenerCalls() - m_keyedBase; }
    void resetListeners() { listenersCalled = 0; m_keyedBase = keyedListenerCalls(); }
private:
    qint64 m_keyedBase = 0;
    QHash<QByteArray, int> m_counterReceivers;
    // The model's own connections, made in its constructor, are not listeners.
    QHash<QByteArray, int> m_internalReceivers;
    template<class Signal> void watch(Signal signal) {
        const auto signature = QByteArray("2") + QMetaMethod::fromSignal(signal).methodSignature();
        m_internalReceivers.insert(signature, receivers(signature.constData()));
        const QPointer<MeasuredTimelineModel> self(this);
        connect(this, signal, this, [self, signature] {
            if (self) {
                self->listenersCalled += self->receivers(signature.constData()) - 1 - self->m_internalReceivers.value(signature) -
                                         self->m_counterReceivers.value(signature);
            }
        });
    }
};

// UI thread only. A real gadget setter proves that field writes reach C++.
class ValueWriteProbe : public QObject {
    Q_OBJECT
    Q_PROPERTY(NoteDragValue value READ value WRITE setValue NOTIFY valueChanged)
public:
    using QObject::QObject;
    NoteDragValue value() const { return m_value; }
    void setValue(const NoteDragValue& value) { m_value = value; ++setterCalls; emit valueChanged(); }
    int setterCalls = 0;
signals:
    void valueChanged();
private:
    NoteDragValue m_value;
};

namespace {

double nowMs() {
    using namespace std::chrono;
    return duration<double, std::milli>(steady_clock::now().time_since_epoch()).count();
}

std::uint64_t mallocBytesInUse() {
#ifdef __APPLE__
    malloc_statistics_t st{};
    malloc_zone_statistics(nullptr, &st);
    return static_cast<std::uint64_t>(st.size_in_use);
#else
    return 0;
#endif
}

QQuickItem* findItemByName(QQuickItem* root, const QString& name) {
    if (!root) return nullptr;
    if (root->objectName() == name) return root;
    for (QQuickItem* c : root->childItems()) {
        if (auto* f = findItemByName(c, name)) return f;
    }
    return nullptr;
}

QQuickItem* findFirstVisibleClip(QQuickItem* root) {
    if (!root) return nullptr;
    if (root->objectName().startsWith(QLatin1String("clip-")) && root->isVisible() && root->width() >= 24 && root->height() >= 10) {
        return root;
    }
    for (QQuickItem* c : root->childItems()) {
        if (auto* f = findFirstVisibleClip(c)) return f;
    }
    return nullptr;
}

int countItemsPrefix(QQuickItem* root, const QString& prefix) {
    if (!root) return 0;
    int n = root->objectName().startsWith(prefix) ? 1 : 0;
    for (QQuickItem* c : root->childItems()) n += countItemsPrefix(c, prefix);
    return n;
}

QJsonObject statsOf(std::vector<double> v) {
    if (v.empty()) return {};
    std::sort(v.begin(), v.end());
    double sum = std::accumulate(v.begin(), v.end(), 0.0);
    auto pct = [&](double p) {
        size_t idx = static_cast<size_t>(std::min<double>(v.size() - 1, std::floor(p * (v.size() - 1))));
        return v[idx];
    };
    return {
        {QStringLiteral("count"), static_cast<int>(v.size())},
        {QStringLiteral("mean"), sum / v.size()},
        {QStringLiteral("p50"), pct(0.50)},
        {QStringLiteral("p95"), pct(0.95)},
        {QStringLiteral("max"), v.back()},
        {QStringLiteral("totalMs"), sum},
    };
}

struct SiteStats {
    QString kind;      // "Binding", "HandlingSignal", "Creating", "JavaScript"
    QString file;
    int line = 0;
    int column = 0;
    QString detail;
    qint64 count = 0;
    qint64 totalNs = 0;
    qint64 selfNs = 0;
    qint64 maxNs = 0;
    qint64 allocBytes = 0;
};

struct Interval {
    qint64 start = 0;
    qint64 end = 0;
    std::string key;
};

// UI-thread-only adapter. Registration exposes only const noexcept callbacks.
class PerfObserver final : public TimelineModel::MeasurementObserver {
public:
    std::function<void(const char*, bool)> onPhase;
    std::function<void(const char*, const QJsonValue&)> onCrossing;
    void phase(const char* name, bool begin) const noexcept override { // NOLINT(bugprone-exception-escape): harness callbacks are noexcept, allocation failure terminates the run.
        if (onPhase) { onPhase(name, begin); }
    }
    void crossing(const char* name, const QJsonValue& value) const noexcept override { // NOLINT(bugprone-exception-escape): harness callbacks are noexcept, allocation failure terminates the run.
        if (onCrossing) { onCrossing(name, value); }
    }
};

// Run without constructing the editor or showing any window.
int measurementChecks() {
    // Each failed check names its condition, so a red ctest says what broke.
    const auto fail = [](int code, const char* condition) {
        std::fprintf(stderr, "selfcheck %d failed: %s\n", code, condition);
        return code;
    };
    MeasuredTimelineModel model;
    QObject listenerContext;
    int delivered = 0;
    const auto firstListener = QObject::connect(&model, &TimelineModel::nameChanged, &listenerContext, [&] { ++delivered; });
    QObject::connect(&model, &TimelineModel::nameChanged, &listenerContext, [&] { ++delivered; });
    emit model.nameChanged();
    if (model.listenersCalled != 2 || delivered != 2) { return fail(49, "model.listenersCalled != 2 || delivered != 2"); }
    QObject::disconnect(firstListener);
    emit model.nameChanged();
    if (model.listenersCalled != 3 || delivered != 3) { return fail(50, "model.listenersCalled != 3 || delivered != 3"); }
    int measurements = 0, consumers = 0;
    model.countSignal(&TimelineModel::sourceChanged, listenerContext, [&] { ++measurements; });
    const auto consumer = QObject::connect(&model, &TimelineModel::sourceChanged, &listenerContext, [&] { ++consumers; });
    const auto fanoutBefore = model.listenersCalled;
    emit model.sourceChanged();
    if (measurements != 1 || consumers != 1 || model.listenersCalled - fanoutBefore != 1) { return fail(54, "measurements != 1 || consumers != 1 || model.listenersCalled - fanoutBefore != 1"); }
    QObject::disconnect(consumer);
    // Keyed notifier deliveries count as listeners too.
    int keyed = 0;
    QObject::connect(model.trackListNotifier(), &ChangeKeyNotifier::changed, &listenerContext, [&] { ++keyed; });
    const auto keyedBefore = model.listeners() - model.listenersCalled;
    model.setTimeline(nt::Timeline{});
    if (keyed != 1 || model.listeners() - model.listenersCalled - keyedBefore != 1) { return fail(55, "keyed != 1 || model.listeners() - model.listenersCalled - keyedBefore != 1"); }
    bool evaluated = false;
    model.crossing("disabled", [&] { evaluated = true; return QJsonValue{}; });
    if (evaluated) { return fail(20, "evaluated"); }
    auto observer = std::make_shared<PerfObserver>();
    int enters = 0, exits = 0;
    bool refused = false;
    observer->onPhase = [&](const char*, bool begin) noexcept {
        if (begin) { ++enters; refused = !model.clearMeasurementObserver(); }
        else { ++exits; }
    };
    model.setMeasurementObserver(observer);
    { const TimelineModel::Measurement scope(model, "test"); }
    if (!refused || enters != 1 || exits != 1) { return fail(21, "!refused || enters != 1 || exits != 1"); }
    model.setReadOnly(true);
    enters = exits = 0;
    model.commitEdit("noop", {}, {});
    model.applyEdit("noop", {}, {});
    if (enters || exits) { return fail(22, "enters || exits"); }
    model.clearMeasurementObserver();
    observer->onPhase = [&](const char*, bool begin) noexcept { begin ? ++enters : ++exits; };
    auto dying = std::make_unique<TimelineModel>();
    dying->setMeasurementObserver(observer);
    { const TimelineModel::Measurement scope(*dying, "delete"); dying.reset(); }
    if (enters != 1 || exits != 1) { return fail(23, "enters != 1 || exits != 1"); }

    QQuickItem root, outside;
    QQuickItem existing(&outside);
    ObjectCreations creations;
    creations.delegateNames.insert("delegate");
    creations.observe(root);
    creations.observe(outside);
    existing.setParentItem(&root);
    if (creations.objects) { return fail(24, "creations.objects"); }
    {
        QQuickItem transient;
        transient.setObjectName("delegate");
        transient.setParentItem(&root);
    }
    if (creations.delegates != 1) { return fail(25, "creations.delegates != 1"); }
    QQmlEngine engine;
    QQmlComponent subscription(&engine);
    subscription.setData(R"(import QtQml
        QtObject {
            id: root
            required property var model
            property int deliveries: 0
            property Connections observer: Connections {
                target: root.model
                function onNameChanged() { root.deliveries++ }
            }
        })", QUrl());
    std::unique_ptr<QObject> qmlListener(subscription.createWithInitialProperties({{"model", QVariant::fromValue<TimelineModel*>(&model)}}));
    if (!qmlListener) { return fail(52, "!qmlListener"); }
    const auto listenersBefore = model.listenersCalled;
    emit model.nameChanged();
    if (model.listenersCalled - listenersBefore != 2 || qmlListener->property("deliveries").toInt() != 1) { return fail(53, "model.listenersCalled - listenersBefore != 2 || qmlListener->property(\"deliveries\").toInt() != 1"); }
    QQmlComponent menu(&engine);
    menu.setData("import QtQuick.Controls.Basic; MenuItem {}", QUrl());
    std::unique_ptr<QObject> item(menu.create());
    auto* quick = qobject_cast<QQuickItem*>(item.get());
    if (!quick) { return fail(26, "!quick"); }
    quick->setParentItem(&root);
    item.reset();
    if (creations.menus != 1) { return fail(27, "creations.menus != 1"); }
    auto stale = std::make_unique<QObject>();
    QChildEvent staleEvent(QEvent::ChildAdded, stale.get());
    stale.reset();
    QCoreApplication::sendEvent(&root, &staleEvent);
    const auto before = creations.objects;
    std::vector<std::unique_ptr<QQuickItem>> children;
    children.reserve(5000);
    for (int i = 0; i < 5000; ++i) {
        auto child = std::make_unique<QQuickItem>();
        child->setParentItem(&root);
        children.push_back(std::move(child));
    }
    if (creations.objects - before != 5000) { return fail(28, "creations.objects - before != 5000"); }
    qmlRegisterType<ValueWriteProbe>("VC1", 1, 0, "ValueWriteProbe");
    QQmlComponent probe(&engine);
    probe.setData("import VC1; ValueWriteProbe {}", QUrl());
    std::unique_ptr<QObject> probeObject(probe.create());
    if (!probeObject) { return fail(29, "!probeObject"); }
    ValueWriteBacks writeBacks;
    writeBacks.observe(*probeObject);
    QQmlExpression fieldWrite(qmlContext(probeObject.get()), probeObject.get(), "value.pitch = 3");
    fieldWrite.evaluate();
    const bool invoked = !fieldWrite.hasError();
    if (!invoked || writeBacks.writes != 1
        || qobject_cast<ValueWriteProbe*>(probeObject.get())->value().pitch != 3
        || qobject_cast<ValueWriteProbe*>(probeObject.get())->setterCalls != 1) { return fail(30, "!invoked || writeBacks.writes != 1 || qobject_cast<ValueWriteProbe*>(probeObject.get())->value().pitch != 3 || qobject_cast<ValueWriteProbe*>(probeObject.get())->setterCalls != 1"); }
    int regressionFailures = 0;
    QObject seededRoot;
    QObject seededChild(&seededRoot);
    // GUI-thread filter counts queued work even when notify() deduplicates it.
    struct ObserverEvents : QObject {
        int metaCalls = 0;
        bool eventFilter(QObject*, QEvent* event) override {
            if (event->type() == QEvent::MetaCall) { ++metaCalls; }
            return false;
        }
    } events;
    ObjectCreations seeded;
    seeded.installEventFilter(&events);
    int seededVisits = 0;
    seeded.onObject = [&](QObject&) { ++seededVisits; };
    seeded.observe(seededRoot);
    const int visitsBeforeEvents = seededVisits;
    QCoreApplication::sendPostedEvents(&seeded, QEvent::MetaCall);
    if (events.metaCalls != 0 || seededVisits != visitsBeforeEvents || seededVisits == 0) {
        std::fprintf(stderr, "A7 seeded observer queued redundant construction retries\n");
        ++regressionFailures;
    }
    StressStats checkStress;
    model.setReadOnly(false);
    model.setTimeline(*nt::parseTimeline(buildStressDocument(checkStress)).timeline);
    PianoRollController piano;
    piano.setTimeline(&model);
    piano.setClipId("clip-midi-hero");
    int incomingCrossings = 0;
    const auto incomingNotes = piano.notes();
    bool incomingPayloadMatches = false;
    observer->onCrossing = [&](const char* site, const QJsonValue& value) {
        if (QString::fromLatin1(site) == "PianoRoll.patchNotes") {
            ++incomingCrossings;
            incomingPayloadMatches = value == QJsonArray::fromVariantList(incomingNotes);
        }
    };
    model.setMeasurementObserver(observer);
    piano.patchNotes(incomingNotes);
    if (incomingCrossings != 1 || !incomingPayloadMatches) { std::fprintf(stderr, "F3 incoming crossings: %d, expected 1\n", incomingCrossings); ++regressionFailures; }
    model.clearMeasurementObserver();
    ObjectCreations lateModels;
    QObject modelRoot;
    QObject modelConnections;
    QSet<QAbstractItemModel*> observedModels;
    int changedRows = 0;
    lateModels.onObject = [&](QObject& object) {
        auto* rows = qobject_cast<QAbstractItemModel*>(&object);
        if (!rows || observedModels.contains(rows)) { return; }
        observedModels.insert(rows);
        QObject::connect(rows, &QAbstractItemModel::dataChanged, &modelConnections,
            [&](const QModelIndex& first, const QModelIndex& last) { changedRows += last.row() - first.row() + 1; });
    };
    lateModels.observe(modelRoot);
    QStandardItemModel lateModel(1, 1, &modelRoot);
    QCoreApplication::processEvents();
    lateModels.classify();
    lateModel.setData(lateModel.index(0, 0), "changed");
    if (changedRows != 1) { std::fprintf(stderr, "F3 late model rows: %d, expected 1\n", changedRows); ++regressionFailures; }
    QTemporaryDir saveDir;
    nt::server::AssetCacheRoot saveCache(saveDir.path());
    auto hashDocument = model.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
    const auto originalHashDocument = hashDocument;
    nt::server::AutosaveController autosave(saveCache, {}, model.undoStack(),
        [&] { return nt::server::rootFromJson(hashDocument); }, "base");
    autosave.setExternalSync(false);
    autosave.setAutosave(false);
    QSignalSpy hashes(&autosave, &nt::server::AutosaveController::contentHashed);
    autosave.documentChanged();
    autosave.dirty();
    autosave.dirty();
    if (hashes.count() > 1) { std::fprintf(stderr, "F7 hashes for unchanged content: %d, expected <=1\n", int(hashes.count())); ++regressionFailures; }
    hashes.clear();
    hashDocument.insert("width", originalHashDocument.value("width").toInt() + 1);
    if (!autosave.dirty()) { return fail(40, "!autosave.dirty()"); }
    hashDocument = originalHashDocument;
    if (autosave.dirty() || hashes.count() != 0) { return fail(41, "autosave.dirty() || hashes.count() != 0"); }
    int serializations = 0;
    observer->onPhase = [&](const char* phase, bool begin) {
        if (begin && QString::fromLatin1(phase) == "local_serialize") { ++serializations; }
    };
    model.setMeasurementObserver(observer);
    nt::app::LocalDocumentSaver localSaver(model, saveDir.filePath("local.json"), 100000);
    QSignalSpy serialized(&localSaver, &nt::app::LocalDocumentSaver::serialized);
    model.addMarker(123, "test");
    const auto committedDocument = model.documentObject();  // json-boundary: whole-document JSON equals the expected JSON
    const int serializationsDuringEdit = serializations;
    model.replaceClips(QJsonArray{}); // A preview must never replace the committed save snapshot.
    const bool flushed = localSaver.flush();
    QFile localFile(saveDir.filePath("local.json"));
    const bool savedCommitted = localFile.open(QIODevice::ReadOnly)
        && QJsonDocument::fromJson(localFile.readAll()).object() == committedDocument;
    if (serializationsDuringEdit != 0 || !flushed || !savedCommitted || serializations != 0 || serialized.size() != 1 || serialized[0][0].toBool()) {
        std::fprintf(stderr, "F7 local serializations during edit: %d, expected 0\n", serializationsDuringEdit);
        ++regressionFailures;
    }
    model.clearMeasurementObserver();
    QQmlComponent lateDelegates(&engine);
    lateDelegates.setData(R"(import QtQuick
import VC1
Item {
    property int count: 0
    Repeater {
        model: parent.count
        delegate: Item {
            objectName: "lateDelegate"
            property alias probe: writer
            ValueWriteProbe { id: writer }
        }
    }
})", QUrl());
    std::unique_ptr<QObject> lateRoot(lateDelegates.create());
    if (!lateRoot) { return fail(38, "!lateRoot"); }
    writeBacks.observe(*lateRoot);
    lateRoot->setProperty("count", 1);
    QCoreApplication::processEvents();
    auto* delegate = findItemByName(qobject_cast<QQuickItem*>(lateRoot.get()), "lateDelegate");
    auto* lateProbe = delegate ? delegate->property("probe").value<QObject*>() : nullptr;
    if (!lateProbe) { return fail(39, "!lateProbe"); }
    QQmlExpression lateWrite(qmlContext(lateProbe), lateProbe, "value.pitch = 7");
    lateWrite.evaluate();
    if (lateWrite.hasError() || writeBacks.writes != 2
        || qobject_cast<ValueWriteProbe*>(lateProbe)->setterCalls != 1
        || qobject_cast<ValueWriteProbe*>(lateProbe)->value().pitch != 7) { std::fprintf(stderr, "F21 late writes: %lld, expected 2 total\n", writeBacks.writes); ++regressionFailures; }
    QQmlComponent repeatedLane(&engine);
    repeatedLane.setData(R"(import QtQuick
import NodeTool.Timeline
Item {
    Repeater {
        model: 1
        delegate: Item {
            objectName: "legacyLane"
            property alias clipModel: rows
            LaneClipModel { id: rows }
        }
    }
})", QUrl());
    std::unique_ptr<QObject> repeatedRoot(repeatedLane.create());
    auto* repeatedItem = qobject_cast<QQuickItem*>(repeatedRoot.get());
    auto* lane = findItemByName(repeatedItem, QStringLiteral("legacyLane"));
    auto* laneModel = lane ? lane->property("clipModel").value<LaneClipModel*>() : nullptr;
    if (!laneModel) { return fail(31, "!laneModel"); }
    const bool discovered = repeatedRoot->findChildren<LaneClipModel*>().contains(laneModel);
    std::printf("declarative lane model discovered by QObject traversal: %d\n", discovered);
    if (discovered) { return fail(32, "discovered"); }
    laneModel->setParent(repeatedRoot.get());
    if (!repeatedRoot->findChildren<LaneClipModel*>().contains(laneModel)) { return fail(33, "!repeatedRoot->findChildren<LaneClipModel*>().contains(laneModel)"); }
    if (regressionFailures) { return fail(34, "regressionFailures"); }
    std::printf("measurement checks passed\n");
    return 0;
}

}  // namespace

int main(int argc, char* argv[]) try {
    qputenv("QT_QPA_PLATFORM", "offscreen");
    const bool gpu = qEnvironmentVariableIntValue("NT_TIMELINE_PERF_GPU") == 1;
    if (!gpu) {
        qputenv("QT_QUICK_BACKEND", "software");
        QQuickWindow::setGraphicsApi(QSGRendererInterface::Software);
    } else {
        // Offscreen QPA advertises no RHI capability; request the default RHI adaptation explicitly.
        qputenv("QT_QUICK_BACKEND", "rhi");
        if (qEnvironmentVariableIsEmpty("QSG_RHI_BACKEND")) {
#ifdef Q_OS_MACOS
            QQuickWindow::setGraphicsApi(QSGRendererInterface::Metal);
#elif defined(Q_OS_WIN)
            QQuickWindow::setGraphicsApi(QSGRendererInterface::Direct3D11);
#endif
        }
    }
    qputenv("QSG_RENDER_LOOP", "basic");
    // The app limits each QML garbage collection step. Measure the same configuration.
    nt::app::limitQmlGcStep();
    QTemporaryDir preferences;
    qputenv("NODETOOL_TIMELINE_PREFERENCES", QFile::encodeName(preferences.filePath("Timeline.ini")));
    QQuickStyle::setStyle(QStringLiteral("Basic"));

    QGuiApplication app(argc, argv);
    auto touchpadDevice = std::make_unique<QPointingDevice>(QStringLiteral("perf touchpad"), 4244,
        QInputDevice::DeviceType::TouchPad, QPointingDevice::PointerType::Finger,
        QPointingDevice::Capability::Position, 2, 0);
    // QPA borrows the device, which outlives the window and unregisters on destruction.
    QWindowSystemInterface::registerInputDevice(touchpadDevice.get());
    app.setOrganizationName(QStringLiteral("NodeToolF6Measure"));
    app.setApplicationName(QStringLiteral("NodeToolTimelineF6"));

    QCommandLineParser parser;
    parser.addOption({QStringLiteral("scenario"), QStringLiteral("playback|scroll|zoom|clip_drag|note_drag|model_change|note_patch|trim_drag|ripple_trim|keyframe_drag|effect_param_drag|fader_drag|split|paste|note_nudge|note_nudge_all"), QStringLiteral("name"), QStringLiteral("playback")});
    parser.addOption({QStringLiteral("frames"), QStringLiteral("Measured frames"), QStringLiteral("n"), QStringLiteral("90")});
    parser.addOption({QStringLiteral("warmup"), QStringLiteral("Warmup frames"), QStringLiteral("n"), QStringLiteral("15")});
    parser.addOption({QStringLiteral("width"), QStringLiteral("Viewport width"), QStringLiteral("px"), QStringLiteral("1920")});
    parser.addOption({QStringLiteral("height"), QStringLiteral("Viewport height"), QStringLiteral("px"), QStringLiteral("1080")});
    parser.addOption({QStringLiteral("capture-state"), QStringLiteral("Hash each rendered frame for coarse-notification parity")});
    parser.addOption({QStringLiteral("refresh-oracle"), QStringLiteral("Force full typed invalidation before each reference capture")});
    parser.addOption({QStringLiteral("selfcheck"), QStringLiteral("Test observer lifetimes and counting boundaries")});
    parser.addOption({QStringLiteral("history"), QStringLiteral("Undo and redo each note patch")});
    parser.addOption({QStringLiteral("agent"), QStringLiteral("Use registered assistant edits")});
    parser.addOption({QStringLiteral("profile"), QStringLiteral("Enable in-process QQmlProfiler + QV4::Profiler")});
    parser.addOption({QStringLiteral("prof-out"), QStringLiteral("Write detailed profiler JSON to path"), QStringLiteral("path")});
    parser.addOption({QStringLiteral("check-retained-memory"), QStringLiteral("Tear down the window and editor after the run and report retained heap bytes")});
    parser.process(app);
    if (parser.isSet(QStringLiteral("selfcheck"))) { return measurementChecks(); }

    const QString scenario = parser.value(QStringLiteral("scenario"));
    const int frames = parser.value(QStringLiteral("frames")).toInt();
    const int warmup = parser.value(QStringLiteral("warmup")).toInt();
    const bool enableProfile = parser.isSet(QStringLiteral("profile"));
    const QString profOutPath = parser.value(QStringLiteral("prof-out"));
    auto animations = parser.isSet("capture-state") ? std::make_unique<FrameAnimationDriver>() : nullptr;
    if (parser.isSet(QStringLiteral("capture-state"))) {
        QGuiApplication::styleHints()->setCursorFlashTime(0);
    }
    const QSize viewSize(parser.value(QStringLiteral("width")).toInt(), parser.value(QStringLiteral("height")).toInt());

    StressStats stress;
    auto stressDocument = buildStressDocument(stress);
    if (scenario == "effect_param_drag") {
        // The parameter drag needs one effect on the first video clip.
        auto clips = stressDocument["clips"].toArray();
        auto first = clips[0].toObject();
        if (first["id"].toString() != "clip-v-0-0") { return 2; }
        first.insert("effects", QJsonArray{QJsonObject{{"id", "perf-blur"}, {"type", "blur"}, {"enabled", true}, {"radius", 4}}});
        clips[0] = first;
        stressDocument.insert("clips", clips);
    }
    const auto parsed = nt::parseTimeline(stressDocument);
    if (!parsed.timeline || stress.tracks != 64 || stress.clips != 2000 || stress.midiNotes != 20000 || stress.markers != 500) { return 2; }

    // The app registers the mixer edits at startup (src/audio/automation/Registrations.cpp).
    nt::automation::registerEdits();
    MeasuredTimelineModel model;
    model.setTimeline(*parsed.timeline);

    std::int64_t virtualNowNs = 1'000'000'000LL;
    PlaybackClock clock;
    clock.setNowSource([&]() { return virtualNowNs; });
    clock.setDurationMs(model.contentEndMs());
    clock.setFps(30.0);

    QTemporaryDir tempCacheDir;
    nt::server::AssetCacheRoot cacheRoot(tempCacheDir.path());
    nt::app::LocalDocumentSaver localSaver(model, tempCacheDir.filePath("local.json"));
    nt::server::AutosaveController autosave(cacheRoot, {}, model.undoStack(),
        [&] { return model.root(); }, "base");
    autosave.setExternalSync(false);
    autosave.setAutosave(false);
    QObject::connect(&model, &TimelineModel::commandSettled, &autosave,
        &nt::server::AutosaveController::documentChanged);

    std::unique_ptr<QQuickRenderControl> renderControl;
    if (gpu) { renderControl = std::make_unique<QQuickRenderControl>(); }
    QQuickWindow window(renderControl.get());
    std::unique_ptr<OffscreenRhi> rhiTarget;
    if (gpu) { rhiTarget = std::make_unique<OffscreenRhi>(*renderControl, window); }
    window.resize(viewSize);
#ifdef Q_OS_LINUX
    if (gpu) { nt::hw::prepareWindow(&window); }
#endif

    QQmlEngine engine;
    nt::server::TimelineAssetCacheContext::install(engine, cacheRoot);

    // Optional in-process QML & V4 profilers (only attached in --profile pass)
    QElapsedTimer profTimer;
    profTimer.start();
    QQmlProfiler* qmlProf = nullptr;
    QV4::Profiling::Profiler* v4Prof = nullptr;

    std::map<std::string, SiteStats> siteMap;
    std::vector<Interval> v4Intervals;
    qint64 v4HeapPageBytes = 0;
    qint64 v4LargeItemBytes = 0;
    qint64 v4RegularItemBytes = 0;
    qint64 v4AllocEvents = 0;
    QList<QV4::Profiling::MemoryAllocationProperties> memAllocsCaptured;
    QObject profilerContext;

    if (enableProfile) {
        auto* enginePriv = QQmlEnginePrivate::get(&engine);
        auto profiler = std::make_unique<QQmlProfiler>();
        qmlProf = profiler.get();
        qmlProf->setTimer(profTimer);
        // QQmlEnginePrivate owns this pointer and deletes it. QObject parenting
        // would delete it twice during engine teardown.
        enginePriv->profiler = profiler.release();

        auto* v4Engine = engine.handle();
        auto jsProfiler = std::make_unique<QV4::Profiling::Profiler>(v4Engine);
        v4Prof = jsProfiler.get();
        v4Prof->setTimer(profTimer);
        v4Engine->setProfiler(jsProfiler.release()); // V4 owns it through QScopedPointer.

        QObject::connect(qmlProf, &QQmlProfiler::dataReady, &profilerContext,
                         [&](const QList<QQmlProfilerData>& data, const QQmlProfiler::LocationHash& locations) {
                             // Stack per RangeType: (startTime, locationId, childNs)
                             struct Frame { qint64 start; quintptr locId; qint64 childNs; };
                             std::map<int, std::vector<Frame>> stacks;
                             for (const auto& d : data) {
                                 const int rtype = static_cast<int>(d.detailType);
                                 auto& st = stacks[rtype];
                                 const auto messages = static_cast<quint32>(d.messageType);
                                 if (messages & (1U << QQmlProfilerDefinitions::RangeStart)) {
                                     st.push_back({d.time, d.locationId, 0});
                                 } else if (messages & (1U << QQmlProfilerDefinitions::RangeEnd)) {
                                     if (st.empty()) continue;
                                     const Frame fr = st.back();
                                     st.pop_back();
                                     const qint64 dur = std::max<qint64>(0, d.time - fr.start);
                                     const qint64 self = std::max<qint64>(0, dur - fr.childNs);
                                     if (!st.empty()) st.back().childNs += dur;

                                     const auto loc = locations.value(fr.locId);
                                     QString kind = QStringLiteral("Other");
                                     if (d.detailType == QQmlProfilerDefinitions::Binding) kind = QStringLiteral("Binding");
                                     else if (d.detailType == QQmlProfilerDefinitions::HandlingSignal) kind = QStringLiteral("HandlingSignal");
                                     else if (d.detailType == QQmlProfilerDefinitions::Creating) kind = QStringLiteral("Creating");

                                     QString file = loc.url.isEmpty() ? loc.location.sourceFile : loc.url.toString();
                                     if (file.isEmpty()) file = loc.location.sourceFile;
                                     const int line = loc.location.line;
                                     const int col = loc.location.column;
                                     QString detail = (d.detailType == QQmlProfilerDefinitions::Creating) ? loc.location.sourceFile : QString();

                                     const std::string key = (kind + "|" + file + ":" + QString::number(line) + ":" + QString::number(col)).toStdString();
                                     auto& s = siteMap[key];
                                     if (s.count == 0) {
                                         s.kind = kind;
                                         s.file = file;
                                         s.line = line;
                                         s.column = col;
                                         s.detail = detail;
                                     }
                                     s.count += 1;
                                     s.totalNs += dur;
                                     s.selfNs += self;
                                     if (dur > s.maxNs) s.maxNs = dur;
                                     v4Intervals.push_back({fr.start, d.time, key});
                                 }
                             }
                         });

        QObject::connect(v4Prof, &QV4::Profiling::Profiler::dataReady, &profilerContext,
                         [&](const QV4::Profiling::FunctionLocationHash& locs,
                             const QList<QV4::Profiling::FunctionCallProperties>& calls,
                             const QList<QV4::Profiling::MemoryAllocationProperties>& mems) {
                             for (const auto& c : calls) {
                                 const qint64 dur = std::max<qint64>(0, c.end - c.start);
                                 const auto loc = locs.value(c.id);
                                 const std::string key = ("JavaScript|" + loc.file + ":" + QString::number(loc.line) + ":" + QString::number(loc.column) + "|" + loc.name).toStdString();
                                 auto& s = siteMap[key];
                                 if (s.count == 0) {
                                     s.kind = QStringLiteral("JavaScript");
                                     s.file = loc.file;
                                     s.line = loc.line;
                                     s.column = loc.column;
                                     s.detail = loc.name;
                                 }
                                 s.count += 1;
                                 s.totalNs += dur;
                                 s.selfNs += dur;
                                 if (dur > s.maxNs) s.maxNs = dur;
                                 v4Intervals.push_back({c.start, c.end, key});
                             }
                             for (const auto& m : mems) {
                                 if (m.size > 0) {
                                     v4AllocEvents += 1;
                                     if (m.type == QV4::Profiling::HeapPage) v4HeapPageBytes += m.size;
                                     else if (m.type == QV4::Profiling::LargeItem) v4LargeItemBytes += m.size;
                                     else v4RegularItemBytes += m.size;
                                     memAllocsCaptured.append(m);
                                 }
                             }
                         });
    }

    const std::uint64_t memBeforeWindow = mallocBytesInUse();
    QQmlComponent component(&engine);
    component.loadFromModule("NodeTool.Timeline", "TimelineEditor");
    std::unique_ptr<QObject> rootObj(component.createWithInitialProperties({
        {QStringLiteral("timeline"), QVariant::fromValue(&model)},
        {QStringLiteral("clock"), QVariant::fromValue(&clock)},
    }));
    auto* root = qobject_cast<QQuickItem*>(rootObj.get());
    if (!root) {
        std::fprintf(stderr, "error: TimelineEditor failed: %s\n", qPrintable(component.errorString()));
        return 2;
    }
    root->setParentItem(window.contentItem());
    root->setSize(QSizeF(viewSize));
    if (gpu) {
        if (!rhiTarget->initialize(viewSize)) {
            std::fprintf(stderr, "error: no real offscreen RHI backend available\n");
            // Profilers were attached during component creation. Flush their
            // references while the QML component is still alive.
            if (enableProfile) {
                qmlProf->stopProfiling(); v4Prof->stopProfiling();
                qmlProf->reportData(); v4Prof->reportData();
            }
            return 6;
        }
    } else { window.show(); } // Offscreen QPA only.

    QImage visibleFrame;
    auto renderScene = [&]() {
        if (animations) { animations->advance(); }
        if (gpu) { rhiTarget->render(); }
        else { visibleFrame = window.grabWindow(); }
    };
    auto renderFrame = [&]() {
        QCoreApplication::processEvents();
        renderScene();
    };

    auto* dockStore = root->findChild<DockLayoutStore*>(QStringLiteral("dockLayoutStore"));
    if (!dockStore) { return 2; }
    dockStore->dispatch({{"type", "reveal"}, {"panelId", "markers"}});
    dockStore->dispatch({{"type", "reveal"}, {"panelId", "effectControls"}});
    if (scenario == "fader_drag") {
        dockStore->dispatch({{"type", "reveal"}, {"panelId", "mixer"}});
    }
    if (scenario == "model_change") {
        dockStore->dispatch({{"type", "reveal"}, {"panelId", "inspector"}});
        dockStore->dispatch({{"type", "reveal"}, {"panelId", "mixer"}});
    }
    const bool noteNudge = scenario == "note_nudge" || scenario == "note_nudge_all";
    if (scenario == "note_drag" || scenario == "model_change" || scenario == "note_patch" || noteNudge) {
        dockStore->dispatch({{"type", "reveal"}, {"panelId", "pianoRoll"}});
    }

    for (int i = 0; i < 8; ++i) {
        renderFrame();
        QCoreApplication::processEvents();
    }

    auto* area = root->findChild<TimelineGestureArea*>(QStringLiteral("timelineGestureArea"));
    auto* view = root->findChild<TimelineViewState*>(QStringLiteral("timelineViewState"));
    auto* gestures = root->findChild<ClipGestureController*>(QStringLiteral("clipGestures"));
    auto* markerLane = findItemByName(root, QStringLiteral("markerLane"));
    auto* pianoRoll = findItemByName(root, QStringLiteral("pianoRollPanel"));

    if (markerLane) QMetaObject::invokeMethod(markerLane, "attach");
    if (pianoRoll) {
        pianoRoll->setProperty("clipId", QStringLiteral("clip-midi-hero"));
        QMetaObject::invokeMethod(pianoRoll, "attach");
    }
    for (int i = 0; i < 6; ++i) {
        renderFrame();
        QCoreApplication::processEvents();
    }

    if (!area || !view || !gestures) {
        std::fprintf(stderr, "error: missing core timeline items\n");
        return 2;
    }

    const int clipItemCount = countItemsPrefix(root, QStringLiteral("clip-"));
    const int markerFlagCount = countItemsPrefix(root, QStringLiteral("timelineMarker"));
    const int markerBlockCount = countItemsPrefix(root, QStringLiteral("markerBlock"));
    const bool markerLaneShown = markerLane ? markerLane->property("shown").toBool() : false;
    auto* pianoController = pianoRoll ? pianoRoll->property("noteController").value<PianoRollController*>() : nullptr;
    const int pianoRollNotesCount = pianoController ? static_cast<int>(pianoController->typedNotes().size()) : 0;

    view->zoomTo(15.0, 0.0);
    view->setScrollLeftPx(0);
    view->setScrollTopPx(0);
    gestures->setSelection({(scenario == "model_change" || scenario == "note_patch") ? QStringLiteral("clip-midi-hero") : scenario == "keyframe_drag" ? QStringLiteral("clip-v-0-1") : QStringLiteral("clip-v-0-0")});
    for (int i = 0; i < warmup; ++i) renderFrame();
    if (!gpu && window.grabWindow().isNull()) { return 6; }

    auto sendMouse = [&](QPointF scenePos, Qt::MouseButtons buttons, Qt::MouseButton button, QEvent::Type type) {
        QMouseEvent ev(type, scenePos, scenePos, button, buttons, Qt::NoModifier);
        QCoreApplication::sendEvent(&window, &ev);
    };
    auto sendWheel = [&](QPointF scenePos, QPoint pixelDelta, Qt::KeyboardModifiers mods) {
        QWheelEvent ev(scenePos, scenePos, pixelDelta, QPoint(), Qt::NoButton, mods, Qt::NoScrollPhase, false);
        QCoreApplication::sendEvent(&window, &ev);
    };
    // A key press and release as the platform delivers them: the shortcut override first, then
    // the key events. QTest::keyClick also runs processEvents, which would render inside the action.
    ulong keyStamp = 0;
    auto sendKey = [&](Qt::Key key, Qt::KeyboardModifiers mods) {
        keyStamp += 10;
        if (!qt_sendShortcutOverrideEvent(&window, keyStamp, key, mods)) {
            qt_handleKeyEvent(&window, QEvent::KeyPress, key, mods);
        }
        qt_handleKeyEvent(&window, QEvent::KeyRelease, key, mods);
    };
    auto sendPinch = [&](QPointF scenePos, double value) {
        QNativeGestureEvent ev(Qt::ZoomNativeGesture, touchpadDevice.get(), 2, scenePos, scenePos, scenePos, value, {}, 0);
        QCoreApplication::sendEvent(&window, &ev);
    };

    const QPointF lanesCenter = area->mapToScene(QPointF(area->lanesLeft() + 400, area->rowsTop() + 80));

    QPointF dragStart;
    QPointF releaseOffset(80, 0);
    bool dragActive = false;
    QQuickItem* pianoGrid = pianoRoll ? findItemByName(pianoRoll, QStringLiteral("pianoRollGrid")) : nullptr;

    if (scenario == QLatin1String("playback")) {
        clock.seek(0.0);
        clock.play();
    } else if (scenario == QLatin1String("clip_drag")) {
        if (auto* clipItem = findFirstVisibleClip(root)) {
            dragStart = clipItem->mapToScene(QPointF(clipItem->width() * 0.5, clipItem->height() * 0.5));
            sendMouse(dragStart, Qt::LeftButton, Qt::LeftButton, QEvent::MouseButtonPress);
            renderFrame();
            dragActive = true;
        } else {
            std::fprintf(stderr, "error: no visible clip found for clip_drag\n");
            return 2;
        }
    } else if (scenario == "trim_drag" || scenario == "ripple_trim") {
        gestures->setRippleMode(scenario == "ripple_trim");
        auto* clipItem = findItemByName(root, QStringLiteral("clip-clip-v-0-0"));
        auto* handle = clipItem ? findItemByName(clipItem, QStringLiteral("clipTrimEnd")) : nullptr;
        if (!handle || !handle->isVisible()) {
            std::fprintf(stderr, "error: no visible trim handle for %s\n", qPrintable(scenario));
            return 2;
        }
        dragStart = handle->mapToScene(QPointF(handle->width() * 0.5, handle->height() * 0.5));
        sendMouse(dragStart, Qt::LeftButton, Qt::LeftButton, QEvent::MouseButtonPress);
        renderFrame();
        dragActive = true;
    } else if (scenario == "keyframe_drag") {
        // clip-v-0-1 has no preset animation. Two opacity keys at 0 and 1000 ms clip time,
        // and the loop moves the second one.
        const auto stopwatch = model.applyEdit("keyframes.stopwatch", {{"clipId", "clip-v-0-1"}, {"row", "opacity"}, {"atMs", 0.0}});
        const auto input = model.applyEdit("keyframes.input", {{"clipId", "clip-v-0-1"}, {"row", "opacity"}, {"input", 0}, {"value", 0.5}, {"atMs", 1000.0}});
        if (stopwatch == 0 || input == 0) {
            std::fprintf(stderr, "error: keyframe_drag setup failed (stopwatch %d, input %d)\n", stopwatch != 0, input != 0);
            return 2;
        }
        model.undoStack()->clear();
        renderFrame();
    } else if (scenario == "paste") {
        // Copy edits the clipboard only, and leaves the document and the undo stack.
        model.applyEdit("copy", {{"selectedIds", QJsonArray{"clip-v-0-0"}}});
    } else if (noteNudge) {
        // Option-Up and Option-Down on the focused piano roll, with 200 or all 2000 notes selected.
        if (!pianoRoll || pianoRollNotesCount != 2000) {
            std::fprintf(stderr, "error: pianoRoll not ready for %s\n", qPrintable(scenario));
            return 2;
        }
        QVariantList sel;
        const int selected = scenario == "note_nudge_all" ? 2000 : 200;
        for (int i = 0; i < selected; ++i) { sel.append(QStringLiteral("clip-midi-hero-n%1").arg(i)); }
        pianoRoll->setProperty("selectedIds", sel);
        window.requestActivate();
        pianoRoll->forceActiveFocus();
        renderFrame();
        if (!pianoRoll->hasActiveFocus()) {
            std::fprintf(stderr, "error: pianoRoll has no active focus\n");
            return 2;
        }
    } else if (scenario == QLatin1String("note_drag")) {
        if (!pianoRoll || !pianoGrid || pianoRollNotesCount == 0) {
            std::fprintf(stderr, "error: pianoRoll not ready for note_drag\n");
            return 2;
        }
        pianoRoll->setProperty("pxPerTick", 0.15);
        pianoRoll->setProperty("scrollTick", 0.0);
        pianoRoll->setProperty("topPitch", 51);
        pianoRoll->setProperty("snapOn", false);
        renderFrame();

        const double pxPerTick = pianoRoll->property("pxPerTick").toDouble();
        const double scrollTick = pianoRoll->property("scrollTick").toDouble();
        const double rowHeight = pianoRoll->property("rowHeight").toDouble();
        const int topPitch = pianoRoll->property("topPitch").toInt();
        const double localX = (90.0 - scrollTick) * pxPerTick;
        const double localY = (topPitch - 48 + 0.5) * rowHeight;
        dragStart = pianoGrid->mapToScene(QPointF(localX, localY));

        QVariantList sel;
        for (int i = 0; i < 25; ++i) sel.append(QStringLiteral("clip-midi-hero-n%1").arg(i));
        pianoRoll->setProperty("selectedIds", sel);
        renderFrame();

        if (!pianoRoll->isVisible() || pianoGrid->height() < localY || pianoGrid->width() < localX) { return 2; }
        sendMouse(dragStart, Qt::LeftButton, Qt::LeftButton, QEvent::MouseButtonPress);
        renderFrame();
        dragActive = true;
    }

    QJsonObject copyMetrics;

    // basic render loop keeps these callbacks on the GUI thread. These are
    // CPU scene-graph phases, not GPU execution timings.
    std::atomic<double> renderBegin{0}, renderCpuMs{0}, syncBegin{0}, syncMs{0};
    QObject renderContext;
    QObject::connect(&window, &QQuickWindow::beforeRendering, &renderContext, [&] { renderBegin = nowMs(); }, Qt::DirectConnection);
    QObject::connect(&window, &QQuickWindow::afterRendering, &renderContext, [&] { renderCpuMs += nowMs() - renderBegin.load(); }, Qt::DirectConnection);
    QObject::connect(&window, &QQuickWindow::beforeSynchronizing, &renderContext, [&] { syncBegin = nowMs(); }, Qt::DirectConnection);
    QObject::connect(&window, &QQuickWindow::afterSynchronizing, &renderContext, [&] { syncMs += nowMs() - syncBegin.load(); }, Qt::DirectConnection);
    std::vector<double> frameMs, inputMs, polishMs, actionMs, deferredEventsMs;
    frameMs.reserve(frames);
    inputMs.reserve(frames);
    polishMs.reserve(frames);
    actionMs.reserve(frames);
    deferredEventsMs.reserve(frames);

    const std::uint64_t memBefore = mallocBytesInUse();

    // Start in-process profiling right before measured loop!
    if (enableProfile) {
        qmlProf->startProfiling((1ULL << QQmlProfilerDefinitions::ProfileBinding)
                                | (1ULL << QQmlProfilerDefinitions::ProfileHandlingSignal)
                                | (1ULL << QQmlProfilerDefinitions::ProfileCreating));
        if (scenario != "model_change") {
            v4Prof->startProfiling((1ULL << QV4::Profiling::FeatureFunctionCall)
                                   | (1ULL << QV4::Profiling::FeatureMemoryAllocation));
        }
    }

    ValueWriteBacks valueWriteBacks;
    valueWriteBacks.observe(*root);
    valueWriteBacks.observe(model);
    QJsonObject phases, crossingSites;
    QJsonObject counters{{"jsonParses", 0}, {"listenersCalled", 0}, {"crossings", 0}, {"payloadBytes", 0},
        {"localSerializations", 0}, {"saveHashes", 0}, {"timelineSignals", 0}, {"clipSignals", 0}, {"markerSignals", 0}, {"sourceSignals", 0}, {"dataChangedRows", 0}};
    int playbackCrossingsThisFrame = 0;
    if (scenario == "playback") { counters["crossingCallsPerPlaybackFrame"] = 0; }
    struct PhaseFrame { QString name; double start; double children = 0; };
    std::vector<PhaseFrame> phaseStack;
    QObject counterContext;
    QHash<QString, std::pair<QJsonValue, qint64>> payloadSizes;
    struct ResetMeasurements {
        TimelineModel& model;
        explicit ResetMeasurements(TimelineModel& value) : model(value) {}
        ResetMeasurements(const ResetMeasurements&) = delete;
        ResetMeasurements& operator=(const ResetMeasurements&) = delete;
        ResetMeasurements(ResetMeasurements&&) = delete;
        ResetMeasurements& operator=(ResetMeasurements&&) = delete;
        ~ResetMeasurements() { model.clearMeasurementObserver(); }
    } resetMeasurements{model};
    // Shared with scopes that may outlive synchronous model signal delivery.
    auto observer = std::make_shared<PerfObserver>();
    observer->onPhase = [&](const char* name, bool begin) noexcept { // NOLINT(bugprone-exception-escape): allocation failure in the observer terminates the measurement.
        if (begin) {
            phaseStack.push_back({QString::fromLatin1(name), nowMs(), 0});
            if (QString::fromLatin1(name) == "local_serialize") { counters["localSerializations"] = counters["localSerializations"].toInteger() + 1; }
            if (QString::fromLatin1(name) == "parse") { counters["jsonParses"] = counters["jsonParses"].toInteger() + 1; }
        } else {
            const auto frame = phaseStack.back(); phaseStack.pop_back();
            const double elapsed = nowMs() - frame.start;
            phases[frame.name] = phases[frame.name].toDouble() + elapsed - frame.children;
            if (!phaseStack.empty()) { phaseStack.back().children += elapsed; }
        }
    };
    observer->onCrossing = [&](const char* site, const QJsonValue& value) noexcept {
        if (scenario == "playback") {
            ++playbackCrossingsThisFrame;
            counters["crossingCallsPerPlaybackFrame"] = std::max(counters["crossingCallsPerPlaybackFrame"].toInt(), playbackCrossingsThisFrame);
        }
        const auto key = QString::fromLatin1(site);
        if (key == "EffectControlRowState.lookup") {
            // A QObject borrow is a call, but does not marshal JSON payload bytes.
            crossingSites[key] = crossingSites[key].toInteger() + 1;
            return;
        }
        auto cached = payloadSizes.find(key);
        if (cached == payloadSizes.end() || cached->first != value) {
            cached = payloadSizes.insert(key, {value, QJsonDocument(QJsonArray{value}).toJson(QJsonDocument::Compact).size() - 2});
        }
        const auto bytes = cached->second;
        counters["crossings"] = counters["crossings"].toInteger() + 1;
        counters["payloadBytes"] = counters["payloadBytes"].toInteger() + bytes;
        crossingSites[key] = crossingSites[key].toInteger() + 1;
    };
    model.setMeasurementObserver(observer);
    QObject::connect(&localSaver, &nt::app::LocalDocumentSaver::serialized, &counterContext,
        [&](bool onGuiThread) { if (onGuiThread) { counters["localSerializations"] = counters["localSerializations"].toInteger() + 1; } });
    QObject::connect(&autosave, &nt::server::AutosaveController::contentHashed, &counterContext,
        [&] { counters["saveHashes"] = counters["saveHashes"].toInteger() + 1; });
    model.countSignal(&TimelineModel::timelineChanged, counterContext, [&] { counters["timelineSignals"] = counters["timelineSignals"].toInteger() + 1; });
    model.countSignal(&TimelineModel::clipsChanged, counterContext, [&] { counters["clipSignals"] = counters["clipSignals"].toInteger() + 1; });
    qint64 reboundClipRows = 0;
    qint64 reboundTrackRows = 0;
    qint64 reboundMarkerRows = 0;
    QJsonObject dataChangedRowsByModel;
    QSet<QAbstractItemModel*> observedRowModels;
    QSet<EffectControlRowState*> observedEffectControlRowStates;
    ObjectCreations rowModelObservations;
    rowModelObservations.onObject = [&](QObject& object) {
        if (auto* row = qobject_cast<EffectControlRowState*>(&object)) { observedEffectControlRowStates.insert(row); }
        auto* rows = qobject_cast<QAbstractItemModel*>(&object);
        if (!rows || observedRowModels.contains(rows)) { return; }
        observedRowModels.insert(rows);
        QObject::connect(rows, &QObject::destroyed, &counterContext,
            [&, rows] { observedRowModels.remove(rows); });
        QObject::connect(rows, &QAbstractItemModel::dataChanged, &counterContext,
            [&, clipRows = qobject_cast<LaneClipModel*>(rows), trackRows = qobject_cast<TrackWindowModel*>(rows),
             markerRows = qobject_cast<MarkerWindowModel*>(rows)](const QModelIndex& first, const QModelIndex& last, const QList<int>& roles) {
                // Pooled presentation slots rebind during scrolling, independently of edits.
                if (clipRows && roles.contains(LaneClipModel::ClipIdRole)) {
                    reboundClipRows += last.row() - first.row() + 1;
                    return;
                }
                if (trackRows && roles.contains(TrackWindowModel::SourceRowRole)) {
                    reboundTrackRows += last.row() - first.row() + 1;
                    return;
                }
                if (markerRows && roles.contains(MarkerWindowModel::SlotRole)) {
                    reboundMarkerRows += last.row() - first.row() + 1;
                    return;
                }
                const auto count = last.row() - first.row() + 1;
                const auto modelName = QString::fromLatin1(first.model()->metaObject()->className());
                dataChangedRowsByModel[modelName] = dataChangedRowsByModel[modelName].toInteger() + count;
                counters["dataChangedRows"] = counters["dataChangedRows"].toInteger() + count;
            });
    };
    rowModelObservations.observe(*root);
    rowModelObservations.observe(model);
    rowModelObservations.observe(window);
    rowModelObservations.observe(engine);
    model.countSignal(&TimelineModel::markersChanged, counterContext, [&] { counters["markerSignals"] = counters["markerSignals"].toInteger() + 1; });
    model.countSignal(&TimelineModel::sourceChanged, counterContext, [&] { counters["sourceSignals"] = counters["sourceSignals"].toInteger() + 1; });
    if (scenario == "playback" && observedEffectControlRowStates.isEmpty()) {
        std::fprintf(stderr, "A9: playback inspected no typed effect-control rows\n");
        return 52;
    }
    const auto beforeDocument = model.documentJson();
    const auto beforeSnapshot = model.snapshot();

    if (gpu && (window.rendererInterface()->graphicsApi() == QSGRendererInterface::Software
        || window.rendererInterface()->graphicsApi() == QSGRendererInterface::Unknown)) { return 6; }
    nt::aiassist::AssistantCommands assistant(model, clock);
    assistant.setEditor(root);
    const auto agentCommand = [&](const QString& name, const QVariantMap& params = QVariantMap{}) {
        const auto result = assistant.execute("ui_timeline_run_command", {{"timeline_id", QString::fromStdString(model.timeline().id)},
            {"command", name}, {"params", params}});
        return result.value("ok").toBool();
    };
    auto move = [&](const QString& id, double startMs) {
        if (parser.isSet("agent")) { return agentCommand("move_clip", {{"clipId", id}, {"startMs", startMs}}); }
        return model.moveClip(id, startMs);
    };
    const auto patchNotes = [&](const QString& name, const QJsonObject& payload) {
        if (!parser.isSet("agent")) { return model.applyEdit(name, payload) != 0; }
        auto params = payload;
        params.remove("clipId");
        params.insert("clip_id", "clip-midi-hero");
        const auto result = assistant.execute("ui_timeline_run_command", {{"timeline_id", QString::fromStdString(model.timeline().id)},
            {"command", name}, {"params", params.toVariantMap()}});
        return !result.contains("error");
    };
    ObjectCreations creations;
    const QPointer<ObjectCreations> measuredCreations(&creations);
    valueWriteBacks.interceptorCreated = [measuredCreations](QObject& object) {
        if (measuredCreations) { measuredCreations->excludeFromCount(object); }
    };
    {
        for (const auto& clip : model.timeline().clips) {
            creations.delegateNames.insert(QStringLiteral("clip-") + QString::fromStdString(clip.id));
        }
        creations.observe(*root);
        creations.observe(model);
        creations.observe(window);
        creations.observe(engine);
    }
    auto* noteLayer = pianoRoll ? qobject_cast<NoteLayerItem*>(findItemByName(pianoRoll, "pianoRollNoteLayer")) : nullptr;
    if (scenario == "note_drag" && !noteLayer) { return 10; }
    const int noteBuildsBefore = noteLayer ? noteLayer->contentBuildCount() : 0;
    int workloadError = 0;
    const auto measuredEdit = [&](const char* name, const QJsonObject& payload, int frame) {
        if (model.applyEdit(QString::fromLatin1(name), payload) == 0) {
            std::fprintf(stderr, "error: %s changed nothing at frame %d\n", name, frame);
            workloadError = 3;
        }
    };
    QJsonArray operations, visibleStates;
    std::vector<double> undoMs, redoMs;
    std::vector<QImage> diagnosticFrames;
    const double clockStartMs = clock.time();
    int zoomInFrames = 0;
    int zoomOutFrames = 0;
    if (scenario == "model_change" || scenario == "note_patch") {
        sendMouse(QPointF(viewSize.width() / 2.0, viewSize.height() / 3.0), Qt::NoButton, Qt::NoButton, QEvent::MouseMove);
        QCoreApplication::processEvents();
    }
    model.resetListeners();
    if (gpu) { rhiTarget->resetStageTotals(); }
    const qint64 jsonEncodesBefore = model.jsonViewEncodes();
    const int undoCountBefore = model.undoStack()->count();
    const double tWall0 = nowMs();

    for (int fIdx = 0; fIdx < frames; ++fIdx) {
        playbackCrossingsThisFrame = 0;
        const auto priorPhases = phases;
        const auto priorRows = counters["dataChangedRows"].toInteger();
        const auto priorParses = counters["jsonParses"].toInteger();
        const auto priorListeners = model.listeners();
        const double f0 = nowMs();
        double checkMs = 0;  // Harness checks inside the action, left out of the GUI times.
        const double priorClockMs = clock.time();
        const double priorScale = view->msPerPx();
        if (scenario == "note_patch") {
            QString name;
            QJsonObject payload{{"clipId", "clip-midi-hero"}};
            const QString noteId = "clip-midi-hero-n0";
            switch (fIdx % 5) {
            case 0: name = "midi.moveNotes"; payload.insert("notes", QJsonArray{QJsonObject{{"id", noteId}, {"startTick", 120 + fIdx * 10}, {"pitch", 60 + fIdx % 12}}}); break;
            case 1: name = "midi.resizeNotes"; payload.insert("notes", QJsonArray{QJsonObject{{"id", noteId}, {"durationTick", 120 + fIdx}}}); break;
            case 2: name = "midi.setNoteVelocities"; payload.insert("notes", QJsonArray{QJsonObject{{"id", noteId}, {"velocity", 32 + fIdx}}}); break;
            case 3: name = "midi.addNotes"; payload.insert("notes", QJsonArray{QJsonObject{{"id", "perf-added"}, {"pitch", 64}, {"startTick", 240}, {"durationTick", 120}, {"velocity", 90}}}); break;
            case 4: name = "midi.removeNotes"; payload.insert("noteIds", QJsonArray{"perf-added"}); break;
            default: workloadError = 3; break;
            }
            if (!patchNotes(name, payload)) { workloadError = 3; }
            if (parser.isSet("history")) {
                // Compare the typed document root before and after undo+redo.
                double start = nowMs();
                const auto beforeUndo = model.root();
                checkMs += nowMs() - start;
                start = nowMs();
                model.undoStack()->undo();
                undoMs.push_back(nowMs() - start);
                start = nowMs();
                model.undoStack()->redo();
                redoMs.push_back(nowMs() - start);
                start = nowMs();
                if (!beforeUndo || !model.root() || *model.root() != *beforeUndo) { workloadError = 3; }
                checkMs += nowMs() - start;
            }
        } else if (scenario == QLatin1String("model_change")) {
            switch (fIdx % 5) {
            case 0: if (!move(QStringLiteral("clip-v-0-0"), 100.0 + fIdx * 50.0)) { workloadError = 3; } break;
            case 1: {
                if (parser.isSet("agent")) {
                    if (!agentCommand("markers.add", {{"timeMs", 500.0 + fIdx * 250.0}, {"label", QStringLiteral("Live %1").arg(fIdx)}})) { workloadError = 3; }
                    if (fIdx > 10) {
                        const auto& markers = model.timeline().document().markers;
                        const auto id = markers.back().idOr();
                        if (!agentCommand("markers.remove", {{"marker_ids", QVariantList{id}}})) { workloadError = 3; }
                    }
                    break;
                }
                const auto id = model.addMarker(500.0 + fIdx * 250.0, QStringLiteral("Live %1").arg(fIdx));
                if (!id.isEmpty() && fIdx > 10) { model.deleteMarker(id); }
                break;
            }
            case 2:
                if (parser.isSet("agent")) {
                    if (!agentCommand("setTrackName", {{"track_id", "track-v-0"}, {"name", QStringLiteral("Video Renamed %1").arg(fIdx)}})) { workloadError = 3; }
                    break;
                }
                if (!model.applyEdit(QStringLiteral("setTrackName"), {{"trackId", "track-v-0"}, {"name", QStringLiteral("Video Renamed %1").arg(fIdx)}})) { workloadError = 3; }
                break;
            case 3: if (!move(QStringLiteral("clip-midi-hero"), 50.0 + fIdx * 20.0)) { workloadError = 3; } break;
            case 4:
                if (parser.isSet("agent")) { if (!agentCommand("undo")) { workloadError = 3; } }
                else { model.undoStack()->undo(); }
                break;
            default: workloadError = 3; break;
            }
        } else if (scenario == QLatin1String("playback")) {
            virtualNowNs += 16'666'667LL;  // 60 Hz frame step
            clock.tick();
        } else if (scenario == QLatin1String("scroll")) {
            const QPoint delta = fIdx < 60 ? QPoint(0, -56) : QPoint(-110, 0);
            sendWheel(lanesCenter, delta, Qt::NoModifier);
            sendWheel(lanesCenter, delta, Qt::NoModifier);
        } else if (scenario == QLatin1String("zoom")) {
            const double dz = fIdx < frames / 2 ? 0.03 : -0.03;
            sendPinch(lanesCenter, dz);
        } else if (scenario == QLatin1String("clip_drag")) {
            const double dx = 6.0 + (fIdx * 3.0);
            const double dy = (fIdx % 20 < 10) ? 0.0 : 48.0;
            sendMouse(dragStart + QPointF(dx, dy), Qt::LeftButton, Qt::NoButton, QEvent::MouseMove);
        } else if (scenario == QLatin1String("note_drag")) {
            const double dx = 8.0 + (fIdx * 2.5);
            const double dy = ((fIdx % 16) - 8) * 1.5;
            sendMouse(dragStart + QPointF(dx, dy), Qt::LeftButton, Qt::NoButton, QEvent::MouseMove);
        } else if (scenario == "trim_drag" || scenario == "ripple_trim") {
            releaseOffset = QPointF(-(6.0 + fIdx * 1.5), 0.0);
            sendMouse(dragStart + releaseOffset, Qt::LeftButton, Qt::NoButton, QEvent::MouseMove);
        } else if (scenario == "keyframe_drag") {
            measuredEdit("keyframes.move", {{"clipId", "clip-v-0-1"}, {"row", "opacity"},
                    {"fromMs", 1000.0 + fIdx * 20.0}, {"toMs", 1020.0 + fIdx * 20.0}}, fIdx);
        } else if (scenario == "effect_param_drag") {
            measuredEdit("keyframes.input", {{"clipId", "clip-v-0-0"}, {"row", "effect:perf-blur:radius"},
                    {"input", 0}, {"value", 2.0 + fIdx % 17}, {"atMs", QJsonValue::Null}}, fIdx);
        } else if (scenario == "fader_drag") {
            measuredEdit("setTrackVolume", {{"trackId", "track-a-0"}, {"db", -20.0 + fIdx * 0.2}}, fIdx);
        } else if (scenario == "split") {
            // One audio clip each frame, cut at its middle.
            const int track = fIdx % 16;
            const int column = fIdx / 16;
            measuredEdit("splitClipAtTime", {{"clipId", QStringLiteral("clip-a-%1-%2").arg(track).arg(column)},
                    {"atMs", column * 5600.0 + 2450.0}}, fIdx);
        } else if (scenario == "paste") {
            measuredEdit("paste", {{"atMs", 1000.0 + fIdx * 1750.0}}, fIdx);
        } else if (noteNudge) {
            // Up, Up, Down: each press is one edit, and the selection rises one semitone per cycle.
            sendKey(fIdx % 3 == 2 ? Qt::Key_Down : Qt::Key_Up, Qt::AltModifier);
        }
        if (parser.isSet("refresh-oracle")) {
            ChangeSet refresh;
            refresh.fullReplacement = true;
            emit model.changed(refresh);
        }
        const double actionEnd = nowMs();
        QCoreApplication::processEvents();
        const double f1 = nowMs();
        renderScene();
        const double f2 = nowMs();
        if (parser.isSet("capture-state")) {
            // Drain multi-hop deferred bindings and 0 ms timers (SlotItems loadLater,
            // reportLater, poolCleanup, ClipBody finishReset) before comparing settled frames.
            for (int settle = 0; settle < 4; ++settle) {
                QCoreApplication::sendPostedEvents(nullptr, QEvent::DeferredDelete);
                QCoreApplication::processEvents();
                renderScene();
            }
            const auto image = (gpu ? rhiTarget->capture() : visibleFrame).convertToFormat(QImage::Format_RGBA8888);
            if (image.isNull()) { return 51; }
            const auto frameDirectory = qEnvironmentVariable("NT_TIMELINE_PERF_FRAMES");
            if (!frameDirectory.isEmpty()) { diagnosticFrames.push_back(image); }
            visibleStates.append(QString::fromLatin1(QCryptographicHash::hash(
                QByteArrayView(reinterpret_cast<const char*>(image.constBits()), image.sizeInBytes()), QCryptographicHash::Sha256).toHex()));
        }
        if (scenario == "playback" && clock.time() <= priorClockMs) {
            std::fprintf(stderr, "error: playback clock did not advance at frame %d\n", fIdx);
            return 11;
        }
        if (scenario == "zoom") {
            const bool zoomIn = fIdx < frames / 2;
            const bool changedScale = zoomIn ? view->msPerPx() < priorScale : view->msPerPx() > priorScale;
            if (changedScale) {
                if (zoomIn) { ++zoomInFrames; } else { ++zoomOutFrames; }
            }
        }

        actionMs.push_back(actionEnd - f0 - checkMs);
        deferredEventsMs.push_back(f1 - actionEnd);
        inputMs.push_back(f1 - f0 - checkMs);
        polishMs.push_back(f2 - f1);
        creations.classify();
        frameMs.push_back(f2 - f0 - checkMs);
        if (scenario == "model_change" || scenario == "note_patch" || noteNudge) {
            QJsonObject delta;
            for (auto it = phases.begin(); it != phases.end(); ++it) {
                delta[it.key()] = it.value().toDouble() - priorPhases[it.key()].toDouble();
            }
            operations.append(QJsonObject{{"operation", fIdx % 5}, {"wallMs", f2 - f0 - checkMs},
                {"actionMs", actionEnd - f0 - checkMs}, {"checkMs", checkMs}, {"deferredEventsMs", f1 - actionEnd},
                {"captureMs", f2 - f1}, {"phasesMs", delta},
                {"dataChangedRows", counters["dataChangedRows"].toInteger() - priorRows},
                {"jsonParses", counters["jsonParses"].toInteger() - priorParses},
                {"listenersCalled", model.listeners() - priorListeners}});
        }
    }

    const int liveNoteCount = pianoController && scenario == "note_drag" ? static_cast<int>(pianoController->typedNotes().size()) : 0;
    if (scenario == "note_drag") {
        const auto* controller = pianoRoll ? pianoRoll->findChild<PianoRollController*>() : nullptr;
        if (!controller || !controller->noteDragActive() || model.snapshot() != beforeSnapshot) { return 9; }
    }
    if (scenario == "note_drag") {
        counters["noteLayerRebuildsDuringDrag"] = noteLayer->contentBuildCount() - noteBuildsBefore;
    }
    if (noteNudge) {
        // Each press is one undo entry. A selected note rises one semitone per three presses, an unselected one stays.
        const auto before = *parsed.timeline->findClip("clip-midi-hero")->node.get().notes;
        const auto after = *model.findSchemaClip(QStringLiteral("clip-midi-hero"))->notes;
        const int lastSelected = scenario == "note_nudge_all" ? 1999 : 199;
        const auto rise = [&](int row) { return after[static_cast<std::size_t>(row)].pitch - before[static_cast<std::size_t>(row)].pitch; };
        if (model.undoStack()->count() - undoCountBefore != frames || rise(0) != frames / 3 || rise(lastSelected) != frames / 3
            || (lastSelected < 1999 && rise(lastSelected + 1) != 0)) {
            std::fprintf(stderr, "error: %s moved the wrong notes (entries %d, rise %lld)\n", qPrintable(scenario),
                model.undoStack()->count() - undoCountBefore, static_cast<long long>(rise(0)));
            workloadError = 3;
        }
    }
    double releaseMs = 0;
    if (dragActive) {
        const double releaseStart = nowMs();
        sendMouse(dragStart + releaseOffset, Qt::NoButton, Qt::LeftButton, QEvent::MouseButtonRelease);
        renderFrame();
        releaseMs = nowMs() - releaseStart;
    }
    if (scenario == "zoom" && (zoomInFrames == 0 || zoomOutFrames == 0)) {
        std::fprintf(stderr, "error: zoom scale must change in both directions\n");
        return 12;
    }
    if (scenario == QLatin1String("playback")) clock.pause();

    if (gpu) { rhiTarget->finish(); }
    // Include deferred persistence in the work budget, including flush failures.
    if (!localSaver.flush()) { return 11; }
    const double tWall1 = nowMs();
    // JSON objects that the model's JSON views encoded for the edits, the gestures and the
    // panels during the timed work. The JSON adapter's decode counts as jsonParses.
    counters["editJsonConversions"] = model.jsonViewEncodes() - jsonEncodesBefore;
    // Diagnostics encode retained entities outside the measured work interval.
    counters["bytesKeptPerUndoStep"] = model.undoRetainedEntityBytes();
    counters["snapshotClipsKeptPerUndoStep"] = model.undoRetainedSnapshotClips();
    model.clearMeasurementObserver();
    const bool changed = model.documentJson() != beforeDocument;

    if (enableProfile) {
        qmlProf->stopProfiling();
        v4Prof->stopProfiling();
        qmlProf->reportData();
        v4Prof->reportData();
        // Attribute V4 allocations to innermost enclosing interval via binary search on sorted intervals.
        std::sort(v4Intervals.begin(), v4Intervals.end(), [](const Interval& a, const Interval& b) {
            return a.start < b.start || (a.start == b.start && (a.end - a.start) > (b.end - b.start));
        });
        for (const auto& m : memAllocsCaptured) {
            // Find narrowest interval containing m.timestamp (upper_bound on start, scan back a small window)
            auto it = std::upper_bound(v4Intervals.begin(), v4Intervals.end(), m.timestamp,
                                       [](qint64 ts, const Interval& iv) { return ts < iv.start; });
            const Interval* best = nullptr;
            int scanned = 0;
            while (it != v4Intervals.begin() && scanned < 64) {
                --it;
                ++scanned;
                if (it->start <= m.timestamp && m.timestamp <= it->end) {
                    if (!best || (it->end - it->start) < (best->end - best->start)) {
                        best = &(*it);
                    }
                }
            }
            if (best) {
                siteMap[best->key].allocBytes += m.size;
            }
        }
    }

    counters["listenersCalled"] = model.listeners();
    const std::uint64_t memAfter = mallocBytesInUse();
    if (!diagnosticFrames.empty()) {
        const auto directory = qEnvironmentVariable("NT_TIMELINE_PERF_FRAMES");
        QDir().mkpath(directory);
        for (size_t i = 0; i < diagnosticFrames.size(); ++i) {
            diagnosticFrames[i].save(QDir(directory).filePath(QString::number(i) + ".png"));
        }
    }

    const int liveNotesDuringDrag = liveNoteCount;

    QJsonArray frameSamples;
    for (size_t frame = 0; frame < frameMs.size(); ++frame) {
        frameSamples.append(QJsonObject{{"frame", static_cast<int>(frame)}, {"totalMs", frameMs[frame]},
            {"actionMs", actionMs[frame]}, {"deferredMs", deferredEventsMs[frame]}, {"captureMs", polishMs[frame]}});
    }
    QJsonObject out{
        {"stress", QJsonObject{{"tracks", stress.tracks}, {"clips", stress.clips}, {"notes", stress.midiNotes}, {"markers", stress.markers}}},
        {"undoMs", statsOf(undoMs)}, {"redoMs", statsOf(redoMs)},
        {"gpu", gpu}, {"releaseMs", releaseMs}, {"operations", operations}, {"visibleStates", visibleStates},
        {"refreshOracle", parser.isSet("refresh-oracle") ? "full-invalidation" : "none"},
        {"renderCpuMs", renderCpuMs.load()}, {"syncMs", syncMs.load()},
        {"guiAndReadbackMs", tWall1 - tWall0 - renderCpuMs.load() - syncMs.load()}, {"phasesExclusiveMs", phases}, {"counters", counters}, {"crossingSites", crossingSites},
        {QStringLiteral("scenario"), scenario},
        {QStringLiteral("motion"), QJsonObject{{"clockAdvanceMs", clock.time() - clockStartMs},
            {"zoomInFrames", zoomInFrames}, {"zoomOutFrames", zoomOutFrames}}},
        {QStringLiteral("reboundClipRows"), reboundClipRows},
        {QStringLiteral("reboundTrackRows"), reboundTrackRows},
        {QStringLiteral("reboundMarkerRows"), reboundMarkerRows},
        {QStringLiteral("dataChangedRowsByModel"), dataChangedRowsByModel},
        {QStringLiteral("profiled"), enableProfile},
        {QStringLiteral("frames"), frames},
        {QStringLiteral("wallTotalMs"), tWall1 - tWall0},
        {QStringLiteral("fpsAchieved"), frames / std::max(0.001, (tWall1 - tWall0) / 1000.0)},
        {QStringLiteral("frameMs"), statsOf(frameMs)},
        {QStringLiteral("frameSamplesMs"), frameSamples},
        {QStringLiteral("guiActionEventsMs"), statsOf(inputMs)},
        {QStringLiteral("guiActionMs"), statsOf(actionMs)},
        {QStringLiteral("deferredEventsMs"), statsOf(deferredEventsMs)},
        {QStringLiteral("renderSyncReadbackMs"), statsOf(polishMs)},
        {QStringLiteral("rhiStagesMs"), gpu ? QJsonObject{
            {QStringLiteral("polishMs"), rhiTarget->stageTotals().polishMs},
            {QStringLiteral("beginFrameMs"), rhiTarget->stageTotals().beginFrameMs},
            {QStringLiteral("syncMs"), rhiTarget->stageTotals().syncMs},
            {QStringLiteral("renderMs"), rhiTarget->stageTotals().renderMs},
            {QStringLiteral("endFrameMs"), rhiTarget->stageTotals().endFrameMs},
            {QStringLiteral("frames"), rhiTarget->stageTotals().frames},
        } : QJsonObject{}},
        {QStringLiteral("mallocInUseBeforeWindow"), static_cast<qint64>(memBeforeWindow)},
        {QStringLiteral("mallocInUseBefore"), static_cast<qint64>(memBefore)},
        {QStringLiteral("mallocInUseAfter"), static_cast<qint64>(memAfter)},
        {QStringLiteral("scene"), QJsonObject{
            {QStringLiteral("tracks"), static_cast<int>(model.timeline().tracks.size())},
            {QStringLiteral("clips"), static_cast<int>(model.timeline().clips.size())},
            {QStringLiteral("markers"), model.markersJson().size()},
            {QStringLiteral("clipItemsInstantiated"), clipItemCount},
            {QStringLiteral("markerFlagsInstantiated"), markerFlagCount},
            {QStringLiteral("markerBlocksInstantiated"), markerBlockCount},
            {QStringLiteral("markerLaneShown"), markerLaneShown},
            {QStringLiteral("pianoRollNotesCount"), pianoRollNotesCount},
            {QStringLiteral("liveNotesDuringDrag"), liveNotesDuringDrag},
            {QStringLiteral("clipLiveUpdates"), gestures->liveUpdates()},
            {QStringLiteral("clipWindowUpdates"), view->clipWindowUpdates()},
        }},
        {QStringLiteral("copyMetrics"), copyMetrics},
    };

    if (enableProfile) {
        std::vector<SiteStats> list;
        list.reserve(siteMap.size());
        qint64 totalBindingCount = 0, totalBindingNs = 0;
        qint64 totalJsCount = 0, totalJsNs = 0;
        qint64 totalSignalCount = 0, totalSignalNs = 0;
        qint64 totalCreateCount = 0, totalCreateNs = 0;
        qint64 menuCreationRanges = 0;
        for (const auto& [k, v] : siteMap) {
            list.push_back(v);
            if (v.kind == "Creating" && (v.detail == "MenuItem" || v.detail.endsWith("/MenuItem"))) { menuCreationRanges += v.count; }
            if (v.kind == QLatin1String("Binding")) { totalBindingCount += v.count; totalBindingNs += v.totalNs; }
            else if (v.kind == QLatin1String("JavaScript")) { totalJsCount += v.count; totalJsNs += v.totalNs; }
            else if (v.kind == QLatin1String("HandlingSignal")) { totalSignalCount += v.count; totalSignalNs += v.totalNs; }
            else if (v.kind == QLatin1String("Creating")) { totalCreateCount += v.count; totalCreateNs += v.totalNs; }
        }
        std::sort(list.begin(), list.end(), [](const SiteStats& a, const SiteStats& b) {
            return a.totalNs > b.totalNs;
        });

        QJsonArray sitesArr;
        for (size_t i = 0; i < std::min<size_t>(list.size(), 80); ++i) {
            const auto& s = list[i];
            sitesArr.append(QJsonObject{
                {QStringLiteral("kind"), s.kind},
                {QStringLiteral("file"), s.file},
                {QStringLiteral("line"), s.line},
                {QStringLiteral("column"), s.column},
                {QStringLiteral("detail"), s.detail},
                {QStringLiteral("count"), s.count},
                {QStringLiteral("totalMs"), s.totalNs / 1e6},
                {QStringLiteral("selfMs"), s.selfNs / 1e6},
                {QStringLiteral("meanUs"), (s.totalNs / double(std::max<qint64>(1, s.count))) / 1e3},
                {QStringLiteral("maxMs"), s.maxNs / 1e6},
                {QStringLiteral("allocBytes"), s.allocBytes},
            });
        }
        creations.classify();
        counters["objectCreations"] = creations.objects;
        counters["delegateCreations"] = creations.delegates;
        counters["menuItemCreations"] = creations.menus;
        counters["menuCreationRanges"] = menuCreationRanges;
        counters["valueTypeWriteBacks"] = valueWriteBacks.writes;
        out["counters"] = counters;
        QJsonObject profJson{
            {QStringLiteral("uniqueSites"), static_cast<int>(siteMap.size())},
            {QStringLiteral("bindingCount"), totalBindingCount},
            {QStringLiteral("bindingTotalMs"), totalBindingNs / 1e6},
            {QStringLiteral("jsCount"), totalJsCount},
            {QStringLiteral("jsTotalMs"), totalJsNs / 1e6},
            {QStringLiteral("signalCount"), totalSignalCount},
            {QStringLiteral("signalTotalMs"), totalSignalNs / 1e6},
            {QStringLiteral("createCount"), totalCreateCount},
            {QStringLiteral("createTotalMs"), totalCreateNs / 1e6},
            {QStringLiteral("v4AllocEvents"), v4AllocEvents},
            {QStringLiteral("v4HeapPageBytes"), v4HeapPageBytes},
            {QStringLiteral("v4LargeItemBytes"), v4LargeItemBytes},
            {QStringLiteral("v4RegularItemBytes"), v4RegularItemBytes},
            {QStringLiteral("v4TotalAllocBytes"), v4HeapPageBytes + v4LargeItemBytes + v4RegularItemBytes},
            {QStringLiteral("sites"), sitesArr},
        };
        if (!profOutPath.isEmpty()) {
            QFile pf(profOutPath);
            if (pf.open(QIODevice::WriteOnly)) {
                pf.write(QJsonDocument(QJsonObject{{QStringLiteral("meta"), out}, {QStringLiteral("profile"), profJson}}).toJson(QJsonDocument::Indented));
            }
        }
        out.insert(QStringLiteral("profileSummary"), QJsonObject{
            {QStringLiteral("uniqueSites"), static_cast<int>(siteMap.size())},
            {QStringLiteral("bindingCount"), totalBindingCount},
            {QStringLiteral("bindingsPerStep"), static_cast<qint64>(std::ceil(double(totalBindingCount) / std::max(1, frames)))},
            {QStringLiteral("bindingTotalMs"), totalBindingNs / 1e6},
            {QStringLiteral("jsCount"), totalJsCount},
            {QStringLiteral("jsTotalMs"), totalJsNs / 1e6},
            {QStringLiteral("signalCount"), totalSignalCount},
            {QStringLiteral("signalTotalMs"), totalSignalNs / 1e6},
            {QStringLiteral("v4TotalAllocBytes"), v4HeapPageBytes + v4LargeItemBytes + v4RegularItemBytes},
        });
    }

    creations.classify();
    counters["objectCreations"] = creations.objects;
    counters["delegateCreations"] = creations.delegates;
    counters["menuItemCreations"] = creations.menus;
    // Profiler-only creation ranges are diagnostic, outside the work gate.
    counters.remove("menuCreationRanges");
    counters["valueTypeWriteBacks"] = valueWriteBacks.writes;
    out["counters"] = counters;
    QObject::disconnect(&model, nullptr, &counterContext, nullptr);
    QObject::disconnect(&window, nullptr, &renderContext, nullptr);
    if (qmlProf) { QObject::disconnect(qmlProf, nullptr, &profilerContext, nullptr); }
    if (v4Prof) { QObject::disconnect(v4Prof, nullptr, &profilerContext, nullptr); }
    if (parser.isSet(QStringLiteral("check-retained-memory"))) {
        assistant.setEditor(nullptr);
        rootObj.reset();
        rhiTarget.reset();
        window.destroy();
        QCoreApplication::sendPostedEvents(nullptr, QEvent::DeferredDelete);
        QCoreApplication::processEvents();
        engine.collectGarbage();
        QCoreApplication::sendPostedEvents(nullptr, QEvent::DeferredDelete);
        QCoreApplication::processEvents();
        model.undoStack()->clear();
        QCoreApplication::processEvents();
        const std::uint64_t memAfterTeardown = mallocBytesInUse();
        out.insert(QStringLiteral("mallocInUseAfterTeardown"), static_cast<qint64>(memAfterTeardown));
        out.insert(QStringLiteral("retainedBytesVsBeforeWindow"),
                   static_cast<qint64>(memAfterTeardown) - static_cast<qint64>(memBeforeWindow));
        out.insert(QStringLiteral("retainedBytesVsBeforeLoop"),
                   static_cast<qint64>(memAfterTeardown) - static_cast<qint64>(memBefore));
    }
    if (!profOutPath.isEmpty() && !enableProfile) {
        QFile output(profOutPath);
        if (!output.open(QIODevice::WriteOnly)) { return 5; }
        output.write(QJsonDocument(out).toJson());
    }
    std::printf("PERF_RESULT=%s\n", QJsonDocument(out).toJson(QJsonDocument::Compact).constData());
    std::fflush(stdout);
    if (scenario == "scroll" && (reboundClipRows == 0 || reboundTrackRows == 0)) { return 7; }
    if (scenario == "note_drag" && (liveNoteCount != 2000 || model.findClip(QStringLiteral("clip-midi-hero"))->node.get().notes == parsed.timeline->findClip("clip-midi-hero")->node.get().notes)) { return 8; }
    if (workloadError) { return workloadError; }
    return (scenario != "playback" && scenario != "scroll" && scenario != "zoom" && !changed) ? 4 : 0;
} catch (const std::exception& error) {
    std::fprintf(stderr, "measurement failed: %s\n", error.what());
    return 2;
}

#include "tst_timeline_perf.moc"
