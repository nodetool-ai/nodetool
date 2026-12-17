// Headless checks of the FableSynth device editors over the native fable
// instruments. No window gets a native peer.
#include "FableDeviceWindow.h"
#include "JuceEditorWindows.h"
#include "midi/InstrumentEdits.h"
#include "model/TimelineJson.h"

#include <QGuiApplication>
#include <QJsonArray>
#include <QJsonDocument>
#include <QUndoStack>
#include <QtTest>
#include "audio/NodeJson.h"
#include <cmath>
#include <set>

namespace {
nt::Timeline timelineWith(const QJsonObject& instrument) {
    const QJsonObject raw{{"id", "tl"}, {"name", "T"}, {"fps", 30}, {"width", 1920}, {"height", 1080},
        {"durationMs", 4000}, {"clips", QJsonArray{}},
        {"tracks", QJsonArray{QJsonObject{{"id", "m1"}, {"name", "Synth"}, {"type", "midi"}, {"index", 0},
                                          {"instrument", instrument}}}}};
    auto parsed = nt::parseTimelineJson(QJsonDocument(raw).toJson(QJsonDocument::Compact));
    return std::move(*parsed.timeline);
}

QJsonObject instrumentOf(const TimelineModel& model) {
    return nt::audio::nodejson::instrumentJson(model.timeline().findTrack("m1")->node.get());  // json-boundary: the test compares the instrument JSON
}

bool near(const fui::Parameter& p, double a, double b) {
    const auto& i = p.info();
    const double tol = i.curve == fui::Curve::Log ? std::max(std::abs(b) * 1e-3, 1e-4) : (i.max - i.min) * 1e-3 + 1e-6;
    return std::abs(a - b) <= tol;
}

// Every control in the editor, for every drum pad, as the pad that shows it
// and its parameter id. Selecting a pad rebuilds the drum strip and deletes
// the previous pad's controls, so callers look a control up again with
// controlOn() instead of keeping its pointer.
std::vector<std::pair<int, std::string>> allControls(FableDeviceWindow& window, std::set<std::string>& seen) {
    std::vector<std::pair<int, std::string>> out;
    auto* drum = dynamic_cast<fui::DrumEditor*>(&window.editor());
    const int pages = drum ? 16 : 1;
    for (int page = 0; page < pages; ++page) {
        if (drum) { drum->selectPad(page); }
        for (auto* c : window.editor().controls()) {
            auto pid = c->parameterId().toStdString();
            if (seen.insert(pid).second) { out.emplace_back(page, std::move(pid)); }
        }
    }
    return out;
}

// The live control for `pid` after showing `page`, or null.
fui::BoundControl* controlOn(FableDeviceWindow& window, int page, const std::string& pid) {
    if (auto* drum = dynamic_cast<fui::DrumEditor*>(&window.editor())) { drum->selectPad(page); }
    for (auto* c : window.editor().controls()) {
        if (c->parameterId().toStdString() == pid) { return c; }
    }
    return nullptr;
}
} // namespace

class TestFableEditor : public QObject {
    Q_OBJECT
public:
    explicit TestFableEditor(QString type) : type_(std::move(type)) {}

private slots:
    void initTestCase() { juce_ = std::make_unique<juce::ScopedJuceInitialiser_GUI>(); }
    void cleanupTestCase() { juce_.reset(); }

    void editorWindowWithoutPeer() {
        TimelineModel model;
        model.setTimeline(timelineWith(nt::midi::builtinInstrument(type_)));
        nt::jucebridge::JuceEditorWindows windows(false);
        auto content = FableDeviceWindow::create(model, "m1");
        QVERIFY(content);
        QVERIFY(content->getWidth() > 0 && content->getHeight() > 0);
        QVERIFY(windows.openContent("m1", type_, std::move(content), "m1"));
        QVERIFY(windows.isOpen("m1"));
        QVERIFY(windows.window("m1"));
        QVERIFY(windows.window("m1")->getPeer() == nullptr);
        QVERIFY(windows.content("m1")->getPeer() == nullptr);
        // Reopen raises the open window.
        QVERIFY(windows.openContent("m1", type_, FableDeviceWindow::create(model, "m1"), "m1"));
        QCOMPARE(windows.count(), 1);
        // A different instrument type closes the window.
        windows.sync({{"m1", {QStringLiteral("subtractive"), {}}}});
        QVERIFY(!windows.isOpen("m1"));
        QVERIFY(windows.openContent("m1", type_, FableDeviceWindow::create(model, "m1"), "m1"));
        windows.sync({});
        QVERIFY(!windows.isOpen("m1"));
        QVERIFY(!FableDeviceWindow::create(model, "missing"));
    }

    // Every control maps to a native parameter. A gesture is one undo step
    // that changes the document, and undo brings the control back.
    void everyControlEditsTheNativeInstrument() {
        TimelineModel model;
        model.setTimeline(timelineWith(nt::midi::builtinInstrument(type_)));
        auto window = FableDeviceWindow::create(model, "m1");
        QVERIFY(window);
        const auto& device = window->device();
        std::set<std::string> seen;
        const auto controls = allControls(*window, seen);
        QVERIFY(!controls.empty());
        for (const auto& [page, pid] : controls) {
            auto* control = controlOn(*window, page, pid);
            QVERIFY2(control != nullptr, pid.c_str());
            QVERIFY2(control->boundParameter() != nullptr, pid.c_str());
            QVERIFY2(device.find(pid) != nullptr, pid.c_str());
        }
        int gestures = 0;
        for (const auto& [page, pid] : controls) {
            if (pid == "kit") { continue; } // resets the kit; checked below
            auto* control = controlOn(*window, page, pid);
            QVERIFY2(control != nullptr, pid.c_str());
            auto& p = *control->boundParameter();
            auto* undo = model.undoStack();
            const int before = undo->index();
            const float original = p.real();
            const float target = p.getValue() < 0.5f ? 0.8f : 0.2f;
            p.beginChangeGesture();
            p.setValueNotifyingHost(0.5f);
            p.setValueNotifyingHost(target * 0.9f + 0.05f);
            p.setValueNotifyingHost(target);
            const float wanted = p.real();
            QVERIFY2(undo->index() == before, pid.c_str()); // no edit during the gesture
            p.endChangeGesture();
            QVERIFY2(undo->index() == before + 1, pid.c_str());
            const auto stored = nt::fable::readValues(device, instrumentOf(model)).at(pid);
            QVERIFY2(near(p, stored, wanted), qPrintable(QStringLiteral("%1 stored %2 wanted %3")
                                                          .arg(QString::fromStdString(pid)).arg(stored).arg(wanted)));
            undo->undo();
            QVERIFY2(near(p, p.real(), original), qPrintable(QStringLiteral("%1 after undo %2 wanted %3")
                                                             .arg(QString::fromStdString(pid)).arg(p.real()).arg(original)));
            ++gestures;
        }
        qInfo("%s: %d controls, %d gestures", qPrintable(type_), static_cast<int>(controls.size()), gestures);
    }

    // An edit from outside the window (agent, panel) updates the control.
    void documentEditUpdatesControl() {
        TimelineModel model;
        model.setTimeline(timelineWith(nt::midi::builtinInstrument(type_)));
        auto window = FableDeviceWindow::create(model, "m1");
        QVERIFY(window);
        const auto pid = type_ == u"drum" ? std::string("pad0.level") : std::string("resonance");
        auto* p = window->bank().parameter(pid);
        QVERIFY(p);
        const double value = 0.5;
        const auto edit = nt::fable::fableEdit(window->device(), "m1", instrumentOf(model), *window->device().find(pid), value);
        QVERIFY(model.applyEdit(edit.action, edit.payload));
        QVERIFY(near(*p, p->real(), value));
    }

    void kitChangeIsOneStep() {
        if (type_ != u"drum") { QSKIP("drum only"); }
        TimelineModel model;
        model.setTimeline(timelineWith(nt::midi::builtinInstrument(type_)));
        auto window = FableDeviceWindow::create(model, "m1");
        auto* kit = window->bank().parameter("kit");
        QVERIFY(kit);
        const int before = model.undoStack()->index();
        kit->beginChangeGesture();
        kit->setValueNotifyingHost(1.0f);
        kit->endChangeGesture();
        QCOMPARE(model.undoStack()->index(), before + 1);
        QCOMPARE(instrumentOf(model).value(u"kit").toString(), QStringLiteral("uzu"));
        model.undoStack()->undo();
        QCOMPARE(kit->getIndex(), 0);
    }

private:
    QString type_;
    std::unique_ptr<juce::ScopedJuceInitialiser_GUI> juce_;
};

int main(int argc, char** argv) {
    QGuiApplication app(argc, argv);
    const QString type = argc > 1 ? QString::fromLocal8Bit(argv[1]) : QStringLiteral("bass");
    TestFableEditor test(type);
    char* args[] = {argv[0]};
    return QTest::qExec(&test, 1, args);
}

#include "tst_fableeditor.moc"
