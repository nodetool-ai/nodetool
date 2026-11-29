// Headless checks of the instrument editor session: the generic parameter
// list, one commit per gesture, the live queue to the audio instrument and the
// editor lifecycle without a native peer. UI thread only.
#include "JuceEditorSession.h"
#include "JuceInstrument.h"
#include <QGuiApplication>
#include <QSignalSpy>
#include <QTest>

using nt::jucebridge::JuceEditorSession;
using nt::jucebridge::JuceInstrument;
using nt::jucebridge::JuceParameterModel;

class TestJuceEditor : public QObject {
    Q_OBJECT
private slots:
    void unknownDeviceThrows() {
        QVERIFY_THROWS_EXCEPTION(std::invalid_argument, JuceEditorSession(QStringLiteral("nope"), {}));
    }
    void parameterModelListsEveryParameter() {
        JuceEditorSession session(QStringLiteral("prophetx"), {});
        auto* model = session.parameters();
        QVERIFY(model->rowCount() > 0);
        QCOMPARE(model->rowCount(), session.parameterCount());
        const auto first = model->index(0);
        QVERIFY(!model->data(first, JuceParameterModel::NameRole).toString().isEmpty());
        QVERIFY(!model->data(first, JuceParameterModel::TextRole).toString().isEmpty());
        const double v = model->data(first, JuceParameterModel::ValueRole).toDouble();
        QVERIFY(v >= 0 && v <= 1);
        QVERIFY(model->roleNames().values().contains("parameterIndex"));
    }
    void gestureCommitsOnce() {
        JuceEditorSession session(QStringLiteral("prophetx"), {});
        QSignalSpy changed(&session, &JuceEditorSession::parameterChanged);
        QSignalSpy committed(&session, &JuceEditorSession::stateCommitted);
        QSignalSpy rows(session.parameters(), &QAbstractItemModel::dataChanged);
        const double start = session.parameter(0)->getValue();
        session.beginEdit(0);
        session.setParameter(0, start > 0.5 ? 0.1 : 0.9);
        session.setParameter(0, start > 0.5 ? 0.2 : 0.8);
        QCOMPARE(committed.size(), 0);
        session.endEdit(0);
        QCOMPARE(changed.size(), 2);
        QCOMPARE(committed.size(), 1);
        QVERIFY(rows.size() >= 2);
        QCOMPARE(committed.front().front().toString(), session.state());
    }
    void changeOutsideGestureSettles() {
        JuceEditorSession session(QStringLiteral("junox"), {});
        QSignalSpy committed(&session, &JuceEditorSession::stateCommitted);
        session.setParameter(0, session.parameter(0)->getValue() > 0.5 ? 0.0 : 1.0);
        QCOMPARE(committed.size(), 0);
        QVERIFY(committed.wait(2000));
        QCOMPARE(committed.size(), 1);
    }
    void documentStateLoadsSilently() {
        JuceEditorSession source(QStringLiteral("prophetx"), {});
        source.beginEdit(0);
        source.setParameter(0, 0.25);
        source.endEdit(0);
        JuceEditorSession target(QStringLiteral("prophetx"), {});
        QSignalSpy changed(&target, &JuceEditorSession::parameterChanged);
        QSignalSpy committed(&target, &JuceEditorSession::stateCommitted);
        target.setState(source.state());
        QCOMPARE(changed.size(), 0);
        QCOMPARE(committed.size(), 0);
        QVERIFY(std::abs(target.parameter(0)->getValue() - source.parameter(0)->getValue()) < 1e-4f);
        QCOMPARE(target.state(), source.state());
    }
    void editsReachTheAudioInstrument() {
        auto link = std::make_shared<nt::InstrumentParameterLink>();
        JuceEditorSession session(QStringLiteral("prophetx"), {});
        {
            JuceInstrument instrument(QJsonObject{{"type", "juce"}, {"device", "prophetx"}}, {{0, 500, 60, 100}}, link);
            QVERIFY(!link->connected());
            instrument.prepare(48000);
            QVERIFY(link->connected());
            connect(&session, &JuceEditorSession::parameterChanged, this,
                    [&](int index, double value) { QVERIFY(link->send(index, static_cast<float>(value))); });
            session.beginEdit(0);
            session.setParameter(0, 0.3);
            session.endEdit(0);
            std::vector<float> block(2 * 256);
            instrument.process(block, nt::audio::BlockContext{48000.0, 0.0, 1000.0 / 48000.0});
            const auto saved = instrument.document().value("state").toString();
            JuceEditorSession reload(QStringLiteral("prophetx"), saved);
            QVERIFY(std::abs(reload.parameter(0)->getValue() - session.parameter(0)->getValue()) < 1e-4f);
            disconnect(&session, nullptr, this, nullptr);
        }
        QVERIFY(!link->connected());
        QVERIFY(!link->send(0, 0.5f));
    }
    void editorLifecycleWithoutWindow() {
        for (const auto* device : {"prophetx", "junox", "drumx", "physix"}) {
            auto session = std::make_unique<JuceEditorSession>(QString::fromLatin1(device), QString{});
            QVERIFY2(session->hasEditor(), device);
            auto* editor = session->createEditor();
            QVERIFY2(editor != nullptr, device);
            QCOMPARE(session->createEditor(), editor);
            QVERIFY(editor->getPeer() == nullptr);
            QVERIFY(editor->getWidth() > 0 && editor->getHeight() > 0);
            JuceEditorSession::pumpMessages();
            session->destroyEditor();
            QVERIFY(session->editor() == nullptr);
            QVERIFY2(session->createEditor() != nullptr, device);
            // The destructor removes the live editor before the processor.
            session.reset();
        }
    }
};

QTEST_MAIN(TestJuceEditor)
#include "tst_juceeditor.moc"
