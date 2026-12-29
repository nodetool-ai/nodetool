#include "ui/EditorWindow.h"
#include <QDialog>
#include <QJsonArray>
#include <QJsonObject>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickWidget>
#include <QSignalSpy>
#include <QtTest>
#include <limits>

using namespace nodetool;

namespace {

QJsonArray triggerCatalog() {
    return QJsonArray{
        QJsonObject{
            {QStringLiteral("node_type"), QStringLiteral("nodetool.triggers.WebhookTrigger")},
            {QStringLiteral("title"), QStringLiteral("Webhook Trigger")},
            {QStringLiteral("outputs"), QJsonArray{QJsonObject{{QStringLiteral("name"), QStringLiteral("body")},
                                                                {QStringLiteral("type"), QJsonObject{{QStringLiteral("type"), QStringLiteral("any")}}}}}},
        },
    };
}

QJsonObject webhookNode(const QString &id) {
    return QJsonObject{
        {QStringLiteral("id"), id},
        {QStringLiteral("type"), QStringLiteral("nodetool.triggers.WebhookTrigger")},
        {QStringLiteral("data"), QJsonObject{}},
        {QStringLiteral("ui_properties"), QJsonObject{{QStringLiteral("position"), QJsonObject{{QStringLiteral("x"), 0}, {QStringLiteral("y"), 0}}}}},
    };
}

} // namespace

// UI thread only. Verifies recursive finite-number validation in TriggerTestDialog.qml
// and the native boundary guard in TriggerTestDialog.cpp.
class TriggerTestDialogTest final : public QObject {
    Q_OBJECT
private slots:
    void qmlRejectsOverflowAtEveryNestingLevel() {
        QQmlEngine engine;
        QQmlComponent comp(&engine, QUrl(QStringLiteral("qrc:/qt/qml/NodeTool/NodeEditor/TriggerTestDialog.qml")));
        QVERIFY2(comp.isReady(), qPrintable(comp.errorString()));
        QScopedPointer<QObject> dialog(comp.createWithInitialProperties({
            {QStringLiteral("triggerKind"), QStringLiteral("webhook")},
        }));
        QVERIFY2(dialog != nullptr, qPrintable(comp.errorString()));

        auto checkBody = [&](const QString &raw, bool expectedOk) {
            QVariant result;
            QVERIFY(QMetaObject::invokeMethod(
                dialog.get(), "parseBody", Q_RETURN_ARG(QVariant, result), Q_ARG(QVariant, raw)));
            const QVariantMap map = result.toMap();
            QCOMPARE(map.value(QStringLiteral("ok")).toBool(), expectedOk);
            if (!expectedOk) {
                QVERIFY2(map.value(QStringLiteral("error")).toString().contains(QStringLiteral("finite")),
                         qPrintable(map.value(QStringLiteral("error")).toString()));
            }
        };

        checkBody(QStringLiteral("1e400"), false);
        checkBody(QStringLiteral(R"({"x": 1e400})"), false);
        checkBody(QStringLiteral(R"({"a": {"b": 1e400}})"), false);
        checkBody(QStringLiteral(R"([1, 1e400])"), false);
        checkBody(QStringLiteral(R"({"items": [{"v": -1e400}]})"), false);
        checkBody(QStringLiteral(R"({"items": [{"v": 42.5, "ok": true}]})"), true);

        auto checkObject = [&](const QString &raw, bool expectedOk) {
            QVariant result;
            QVERIFY(QMetaObject::invokeMethod(
                dialog.get(), "parseJsonObject", Q_RETURN_ARG(QVariant, result),
                Q_ARG(QVariant, raw), Q_ARG(QVariant, QStringLiteral("Headers"))));
            const QVariantMap map = result.toMap();
            QCOMPARE(map.value(QStringLiteral("ok")).toBool(), expectedOk);
        };

        checkObject(QStringLiteral(R"({"x": 1e400})"), false);
        checkObject(QStringLiteral(R"({"nested": {"arr": [1e400]}})"), false);
        checkObject(QStringLiteral(R"({"x": "ok", "n": 10})"), true);
    }

    void nativeBoundaryRejectsDirectNonFinitePayload() {
        EditorWindow window;
        window.setCatalog(triggerCatalog());
        QVERIFY(window.document()->load({{QStringLiteral("graph"), QJsonObject{
            {QStringLiteral("nodes"), QJsonArray{webhookNode(QStringLiteral("hook"))}},
            {QStringLiteral("edges"), QJsonArray{}},
        }}}));
        window.resize(900, 640);
        window.show();

        window.showTriggerTestDialog(QStringLiteral("hook"));
        auto *dialog = window.findChild<QDialog *>(QStringLiteral("trigger-test-dialog-host"));
        QVERIFY(dialog != nullptr);
        if (!dialog) { return; }
        auto *quick = dialog->findChild<QQuickWidget *>(QStringLiteral("trigger-test-dialog-view"));
        QVERIFY(quick != nullptr);
        if (!quick) { return; }
        QQuickItem *root = quick->rootObject();
        QVERIFY(root != nullptr);
        if (!root) { return; }

        QVariantMap nested;
        nested.insert(QStringLiteral("bad"), std::numeric_limits<double>::infinity());
        QVariantMap payload;
        payload.insert(QStringLiteral("body"), nested);
        QVariantMap draft;
        draft.insert(QStringLiteral("body"), QStringLiteral(R"({"bad":1e400})"));

        // Emitting fireRequested directly with a non-finite number must be rejected by the C++ guard.
        QVERIFY(QMetaObject::invokeMethod(
            root, "fireRequested",
            Q_ARG(QVariant, payload), Q_ARG(QVariant, draft)));
        QCoreApplication::processEvents();
        QVERIFY(dialog->isVisible());
        QCOMPARE(dialog->result(), static_cast<int>(QDialog::Rejected));
        dialog->reject();
    }
};

QTEST_MAIN(TriggerTestDialogTest)
#include "TriggerTestDialogTest.moc"
