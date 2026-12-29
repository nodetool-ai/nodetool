// WorkerFleet and WorkersPanel.qml on their own, with a scripted transport in
// place of the server: the web's useWorkers and WorkersPanel.
#include "WorkerFleet.h"
#include "FakeWorkerServer.h"

#include <QJsonArray>
#include <QJsonDocument>
#include <QQuickItem>
#include <QQuickView>
#include <QSignalSpy>
#include <QtQml/QQmlExtensionPlugin>
#include <QtTest>

Q_IMPORT_QML_PLUGIN(NodeTool_WorkersPlugin)

using namespace nodetool::workers;

namespace {

QQuickItem *named(QObject *root, const QString &name) {
    if (root->objectName() == name) { return qobject_cast<QQuickItem *>(root); }
    if (auto *item = qobject_cast<QQuickItem *>(root)) {
        for (auto *child : item->childItems()) {
            if (auto *found = named(child, name)) { return found; }
        }
    }
    for (auto *child : root->children()) {
        if (auto *found = named(child, name)) { return found; }
    }
    return nullptr;
}

void click(QQuickView &view, QQuickItem *item) {
    QVERIFY(item);
    QVERIFY(item->isVisible());
    QTest::mouseClick(&view, Qt::LeftButton, Qt::NoModifier, item->mapToScene({item->width() / 2, item->height() / 2}).toPoint());
}

QJsonObject instance(const QString &id, const QString &status, double cost = 0.5) {
    return {{"id", id}, {"profile_name", "RunPod A40"}, {"target", "runpod"}, {"status", status},
            {"created_at", "2026-11-14T10:00:00.000Z"}, {"estimated_cost_usd", cost}};
}

qint64 noon() { return QDateTime::fromString("2026-11-14T12:00:00.000Z", Qt::ISODateWithMs).toMSecsSinceEpoch(); }

}  // namespace

class WorkersTest : public QObject {
    Q_OBJECT
private slots:
    void instancesShowStatusUptimeAndTheBillingRate() {
        FakeWorkerServer server;
        server.answers["worker.instances.list"] = QJsonArray{instance("a", "attached", 0.4), instance("b", "stopped", 0.1),
                                                             instance("c", "terminated", 9), instance("d", "provisioning", 0.2)};
        WorkerFleet fleet;
        fleet.setTransport(server.transport());
        fleet.setClock(noon);
        fleet.refresh();
        const auto shown = fleet.instances();
        // A terminated pod is a tombstone and stays hidden.
        QCOMPARE(shown.size(), 3);
        QCOMPARE(shown[0].toMap()["statusLabel"].toString(), QString("Attached"));
        QCOMPARE(shown[0].toMap()["uptime"].toString(), QString("2 hours"));
        QCOMPARE(shown[1].toMap()["statusLabel"].toString(), QString("Paused"));
        QCOMPARE(shown[2].toMap()["hint"].toString(), QString("Renting the GPU. This can take a few minutes."));
        // A paused pod does not count toward the GPU rate.
        QCOMPARE(fleet.rateText(), QString("$0.60/hr"));
    }

    void aWorkerStartedHereAttachesOnceItAnswers() {
        FakeWorkerServer server;
        server.answers["worker.provision"] = instance("w1", "provisioning");
        server.answers["worker.instances.list"] = QJsonArray{instance("w1", "running")};
        server.answers["worker.health"] = QJsonObject{{"healthy", false}};
        WorkerFleet fleet;
        fleet.setTransport(server.transport());
        QSignalSpy finished(&fleet, &WorkerFleet::provisionFinished);
        fleet.provision("RunPod A40");
        QCOMPARE(finished.size(), 1);
        QVERIFY(finished[0][0].toBool());
        auto row = fleet.instances()[0].toMap();
        QCOMPARE(row["statusLabel"].toString(), QString("Booting"));
        QCOMPARE(row["hint"].toString(), QString("GPU is up. The worker is loading and attaches when it is ready."));
        QVERIFY(!server.procedures().contains("worker.attach"));

        // The next probe answers, so the fleet attaches and reloads the list.
        server.answers["worker.health"] = QJsonObject{{"healthy", true}};
        server.answers["worker.attach"] = QJsonObject{{"wsUrl", "ws://pod"}};
        fleet.refresh();
        QCOMPARE(server.procedures().count("worker.attach"), 1);
        server.answers["worker.instances.list"] = QJsonArray{instance("w1", "attached")};
        fleet.refresh();
        QCOMPARE(fleet.instances()[0].toMap()["statusLabel"].toString(), QString("Attached"));
    }

    void aComfyPodShowsItsUrlAndIsNeverAttached() {
        FakeWorkerServer server;
        server.answers["worker.instances.list"] = QJsonArray{instance("c1", "running")};
        server.answers["worker.health"] = QJsonObject{{"healthy", true}, {"comfyEndpoint", "https://pod/comfy"}};
        server.answers["worker.provision"] = instance("c1", "provisioning");
        WorkerFleet fleet;
        fleet.setTransport(server.transport());
        fleet.provision("Comfy");
        const auto row = fleet.instances()[0].toMap();
        QCOMPARE(row["comfyEndpoint"].toString(), QString("https://pod/comfy"));
        QCOMPARE(row["statusLabel"].toString(), QString("Ready"));
        QVERIFY(!server.procedures().contains("worker.attach"));
    }

    void failuresAndOrphansReachTheBanners() {
        FakeWorkerServer server;
        server.errors["worker.stop"] = "pod is gone";
        server.answers["worker.reconcile"] = QJsonObject{{"orphans", QJsonArray{QJsonObject{}, QJsonObject{}}},
                                                         {"liveCount", 3}, {"estimatedCostUsd", 1.5}};
        WorkerFleet fleet;
        fleet.setTransport(server.transport());
        fleet.stop("x");
        QCOMPARE(fleet.error(), QString("Worker action failed: pod is gone"));
        QVERIFY(fleet.stoppingId().isEmpty());
        fleet.reconcile();
        QVERIFY(fleet.error().isEmpty());
        QCOMPARE(fleet.orphanWarning()["title"].toString(),
                 QString("2 orphaned workers may still be billing — stop them in your provider console"));
        QCOMPARE(fleet.orphanWarning()["details"].toString(), QString("3 live, ~$1.50/hr"));
    }

    void profileFormBuildsTheCreateInput() {
        FakeWorkerServer server;
        server.answers["worker.profiles.list"] = QJsonArray{QJsonObject{{"name", "RunPod CPU"}}};
        WorkerFleet fleet;
        fleet.setTransport(server.transport());
        fleet.refresh();
        QCOMPARE(fleet.suggestProfileName("RunPod CPU"), QString("RunPod CPU 2"));
        QSignalSpy finished(&fleet, &WorkerFleet::profileFinished);
        fleet.createProfile({{"name", "Box"}, {"target", "runpod"}, {"image", "img"}, {"gpu", ""}, {"vcpu", "8"},
                             {"disk", "100"}, {"token_policy", "generate"}, {"idle_timeout_minutes", "30"},
                             {"max_lifetime_minutes", ""}},
                            true);
        QCOMPARE(finished.size(), 1);
        QVERIFY(finished[0][0].toString().isEmpty());
        QVERIFY(finished[0][1].toBool());
        const auto create = std::find_if(server.calls.begin(), server.calls.end(),
                                         [](const auto &call) { return call.first == "worker.profiles.create"; });
        QVERIFY(create != server.calls.end());
        // A RunPod pod with no GPU is a CPU pod with a vCPU count. A blank lifetime is left out.
        QCOMPARE(create->second["spec"].toObject(), (QJsonObject{{"vcpu", 8}, {"disk", 100}}));
        QCOMPARE(create->second["idle_timeout_minutes"].toInt(), 30);
        QVERIFY(!create->second.contains("max_lifetime_minutes"));
        QVERIFY(server.procedures().contains("worker.provision"));
    }

    void anInvalidApiKeyIsNotStored() {
        FakeWorkerServer server;
        server.answers["settings.secrets.validate"] = QJsonObject{{"status", "invalid"}};
        WorkerFleet fleet;
        fleet.setTransport(server.transport());
        fleet.setApiKeyStore(WorkerFleet::trpcApiKeyStore(server.transport()));
        QSignalSpy finished(&fleet, &WorkerFleet::apiKeyFinished);
        fleet.saveApiKey("runpod", " key ", false);
        QCOMPARE(finished[0][1].toString(), QString("rejected"));
        QVERIFY(!server.procedures().contains("settings.secrets.upsert"));
        fleet.saveApiKey("runpod", "key", true);
        QCOMPARE(finished[1][1].toString(), QString("saved"));
        QCOMPARE(server.calls[1].second["value"].toString(), QString("key"));
    }

    void panelStopsAndTerminatesAfterConfirmation() {
        FakeWorkerServer server;
        server.answers["worker.instances.list"] = QJsonArray{instance("a", "attached")};
        server.answers["worker.profiles.list"] = QJsonArray{QJsonObject{{"name", "RunPod A40"}, {"target", "runpod"}}};
        WorkerFleet fleet;
        fleet.setTransport(server.transport());
        QQuickView view;
        view.setInitialProperties({{"fleet", QVariant::fromValue(&fleet)}});
        view.setResizeMode(QQuickView::SizeRootObjectToView);
        view.setSource(QUrl("qrc:/qt/qml/NodeTool/Workers/WorkersPanel.qml"));
        QVERIFY2(view.rootObject(), qPrintable(view.errors().isEmpty() ? QString() : view.errors().first().toString()));
        view.resize(1100, 500);
        view.show();
        QVERIFY(QTest::qWaitForWindowExposed(&view));
        auto *root = view.rootObject();
        QTRY_VERIFY(named(root, "workers-instance-a"));
        QCOMPARE(named(root, "workers-primary-a")->property("text").toString(), QString("Detach"));
        click(view, named(root, "workers-stop-a"));
        QVERIFY(server.procedures().contains("worker.stop"));

        click(view, named(root, "workers-terminate-a"));
        QVERIFY(!server.procedures().contains("worker.terminate"));
        QTRY_VERIFY(named(root, "workers-terminate-confirm") && named(root, "workers-terminate-confirm")->isVisible());
        click(view, named(root, "workers-terminate-confirm"));
        QVERIFY(server.procedures().contains("worker.terminate"));
    }

    void anInjectedKeyStoreReceivesTheSecretName() {
        FakeWorkerServer server;
        WorkerFleet fleet;
        fleet.setTransport(server.transport());
        QSignalSpy finished(&fleet, &WorkerFleet::apiKeyFinished);
        // No store: the save fails and nothing goes to the transport.
        fleet.saveApiKey("vast", "key", false);
        QCOMPARE(finished.size(), 1);
        QCOMPARE(finished[0][1].toString(), QString("failed"));
        QStringList stored;
        fleet.setApiKeyStore([&stored](const QString &name, const QString &value, bool verify, WorkerFleet::ApiKeyReply reply) {
            stored << QStringLiteral("%1=%2:%3").arg(name, value, verify ? "verify" : "force");
            reply("saved");
        });
        fleet.saveApiKey("vast", " key ", false);
        fleet.saveApiKey("runpod", "other", true);
        QCOMPARE(stored, (QStringList{"VAST_API_KEY=key:verify", "RUNPOD_API_KEY=other:force"}));
        QCOMPARE(finished[2][1].toString(), QString("saved"));
        QVERIFY(server.procedures().contains("worker.apiKeyStatus"));
        QVERIFY(!server.procedures().contains("settings.secrets.upsert"));
    }

    void aNewTransportDropsRepliesOfTheOldOne() {
        WorkerFleet fleet;
        WorkerFleet::Reply pending;
        fleet.setTransport([&pending](const QString &, const QJsonObject &, bool, WorkerFleet::Reply reply) { pending = std::move(reply); });
        QVERIFY(fleet.available());
        fleet.refresh();
        QVERIFY(pending);
        fleet.setTransport({});
        QVERIFY(!fleet.available());
        pending(QJsonArray{instance("a", "running")}, {});
        QVERIFY(fleet.instances().isEmpty());
    }

    void repliesAfterTheFleetIsGoneAreDropped() {
        WorkerFleet::Reply pending;
        WorkerFleet::ApiKeyReply pendingKey;
        {
            WorkerFleet fleet;
            fleet.setTransport([&pending](const QString &, const QJsonObject &, bool, WorkerFleet::Reply reply) { pending = std::move(reply); });
            fleet.setApiKeyStore([&pendingKey](const QString &, const QString &, bool, WorkerFleet::ApiKeyReply reply) { pendingKey = std::move(reply); });
            fleet.refresh();
            fleet.saveApiKey("runpod", "key", true);
        }
        QVERIFY(pending);
        QVERIFY(pendingKey);
        pending(QJsonArray{}, {});
        pendingKey("saved");
    }

    void aNewKeyStoreDropsTheOldSave() {
        FakeWorkerServer server;
        WorkerFleet::Reply validated;
        QStringList procedures;
        auto oldTransport = [&](const QString &procedure, const QJsonObject &, bool, WorkerFleet::Reply reply) {
            procedures << procedure;
            if (procedure == "settings.secrets.validate") { validated = std::move(reply); } else { reply(QJsonObject{}, {}); }
        };
        WorkerFleet fleet;
        fleet.setTransport(server.transport());
        fleet.setApiKeyStore(WorkerFleet::trpcApiKeyStore(oldTransport));
        QSignalSpy finished(&fleet, &WorkerFleet::apiKeyFinished);
        fleet.saveApiKey("runpod", "key", false);
        QVERIFY(validated);
        fleet.setApiKeyStore({});
        validated(QJsonObject{{"status", "valid"}}, {});
        QVERIFY(!procedures.contains("settings.secrets.upsert"));
        QCOMPARE(finished.size(), 0);
    }

    void panelWithoutAServerExplainsWhy() {
        WorkerFleet fleet;
        QQuickView view;
        view.setInitialProperties({{"fleet", QVariant::fromValue(&fleet)}});
        view.setResizeMode(QQuickView::SizeRootObjectToView);
        view.setSource(QUrl("qrc:/qt/qml/NodeTool/Workers/WorkersPanel.qml"));
        QVERIFY(view.rootObject());
        view.resize(900, 400);
        view.show();
        QVERIFY(QTest::qWaitForWindowExposed(&view));
        auto *empty = named(view.rootObject(), "workers-empty");
        QVERIFY(empty && empty->isVisible());
        QCOMPARE(empty->property("title").toString(), QString("No server connected"));
        QVERIFY(!named(view.rootObject(), "workers-start")->isEnabled());
    }

    // ASTRA-NAT-RT-10: A worker that becomes healthy while another lifecycle op (reconcile/detach)
    // holds busy_ must auto-attach once that operation clears busy_.
    void workerHealthyDuringLifecycleOpAutoAttachesAfterwards() {
        // Case A: worker becomes healthy during reconcile().
        {
            WorkerFleet::Reply pendingHealth;
            WorkerFleet::Reply pendingReconcile;
            QStringList attachedIds;
            QJsonArray listed{instance("w1", "running")};

            WorkerFleet fleet;
            fleet.setTransport([&](const QString &procedure, const QJsonObject &input, bool, WorkerFleet::Reply reply) {
                if (procedure == "worker.provision") {
                    reply(instance("w1", "provisioning"), {});
                } else if (procedure == "worker.instances.list") {
                    reply(listed, {});
                } else if (procedure == "worker.health") {
                    pendingHealth = std::move(reply);
                } else if (procedure == "worker.reconcile") {
                    pendingReconcile = std::move(reply);
                } else if (procedure == "worker.attach") {
                    attachedIds << input["id"].toString();
                    listed = QJsonArray{instance("w1", "attached")};
                    reply(QJsonObject{{"wsUrl", "ws://pod"}}, {});
                } else {
                    reply(QJsonObject{}, {});
                }
            });

            fleet.provision("RunPod A40");
            QVERIFY(pendingHealth);
            fleet.reconcile();
            QVERIFY(fleet.busy());
            QVERIFY(pendingReconcile);

            // Health returns healthy while reconcile() holds busy_.
            pendingHealth(QJsonObject{{"healthy", true}}, {});
            QVERIFY(attachedIds.isEmpty());

            // Completing reconcile() clears busy_ and triggers auto-attach of w1.
            pendingReconcile(QJsonObject{{"orphans", QJsonArray{}}, {"liveCount", 1}, {"estimatedCostUsd", 0.5}}, {});
            QCOMPARE(attachedIds, QStringList{"w1"});
        }

        // Case B: worker becomes healthy during detach() while another worker was attached.
        {
            WorkerFleet::Reply pendingHealth;
            WorkerFleet::Reply pendingDetach;
            QStringList attachedIds;
            QJsonArray listed{instance("w0", "attached"), instance("w1", "running")};

            WorkerFleet fleet;
            fleet.setTransport([&](const QString &procedure, const QJsonObject &input, bool, WorkerFleet::Reply reply) {
                if (procedure == "worker.provision") {
                    reply(instance("w1", "provisioning"), {});
                } else if (procedure == "worker.instances.list") {
                    reply(listed, {});
                } else if (procedure == "worker.health") {
                    pendingHealth = std::move(reply);
                } else if (procedure == "worker.detach") {
                    pendingDetach = std::move(reply);
                } else if (procedure == "worker.attach") {
                    attachedIds << input["id"].toString();
                    listed = QJsonArray{instance("w0", "running"), instance("w1", "attached")};
                    reply(QJsonObject{{"wsUrl", "ws://pod"}}, {});
                } else {
                    reply(QJsonObject{}, {});
                }
            });

            fleet.provision("RunPod A40");
            QVERIFY(pendingHealth);
            fleet.detach();
            QVERIFY(fleet.busy());
            QVERIFY(pendingDetach);

            // Health returns healthy while detach() holds busy_.
            pendingHealth(QJsonObject{{"healthy", true}}, {});
            QVERIFY(attachedIds.isEmpty());

            // Detach completes and server now reports w0 as running (not attached); w1 auto-attaches.
            listed = QJsonArray{instance("w0", "running"), instance("w1", "running")};
            pendingDetach(QJsonObject{}, {});
            QCOMPARE(attachedIds, QStringList{"w1"});
        }
    }

    // ASTRA-R2-NAT-7: A successful manual or automatic attach must not immediately trigger a
    // second auto-attach using stale pre-refresh instances_ state.
    void successfulAttachDoesNotTriggerCompetingAutoAttach() {
        WorkerFleet::Reply pendingAttach;
        WorkerFleet::Reply pendingPostAttachList;
        WorkerFleet::Reply w1Health;
        QStringList attachedIds;
        QJsonArray listed{instance("w1", "running"), instance("w2", "running")};
        bool deferList = false;

        WorkerFleet fleet;
        fleet.setTransport([&](const QString &procedure, const QJsonObject &input, bool, WorkerFleet::Reply reply) {
            if (procedure == "worker.provision") {
                reply(instance("w1", "provisioning"), {});
            } else if (procedure == "worker.instances.list") {
                if (deferList) {
                    pendingPostAttachList = std::move(reply);
                } else {
                    reply(listed, {});
                }
            } else if (procedure == "worker.health") {
                if (input["id"].toString() == "w1") {
                    w1Health = std::move(reply);
                } else {
                    reply(QJsonObject{{"healthy", true}}, {});
                }
            } else if (procedure == "worker.attach") {
                attachedIds << input["id"].toString();
                pendingAttach = std::move(reply);
            } else {
                reply(QJsonObject{}, {});
            }
        });

        // Provision w1 (pending auto-attach); w1's health probe stays in flight.
        fleet.provision("RunPod A40");
        QVERIFY(w1Health);

        // User manually attaches w2 while w1 is still pending auto-attach.
        deferList = true;
        fleet.attach("w2");
        QCOMPARE(attachedIds, QStringList{"w2"});
        QVERIFY(pendingAttach);

        // w1 becomes healthy while w2's attach is in flight.
        w1Health(QJsonObject{{"healthy", true}}, {});
        QCOMPARE(attachedIds, QStringList{"w2"});

        // w2's attach succeeds; post-attach instances.list has NOT replied yet.
        // Cached state must prevent auto-attaching w1 over w2.
        pendingAttach(QJsonObject{{"wsUrl", "ws://w2"}}, {});
        QVERIFY(!fleet.busy());
        QCOMPARE(attachedIds, QStringList{"w2"});
        QVERIFY(pendingPostAttachList);

        // Authoritative list confirms w2 is attached; still no competing attach of w1.
        pendingPostAttachList(QJsonArray{instance("w1", "running"), instance("w2", "attached")}, {});
        QCOMPARE(attachedIds, QStringList{"w2"});
    }

    // ASTRA-R2-NAT-8: An older in-flight instances.list response arriving after provisioning
    // must not prune the newly provisioned worker's auto-attach intent, and superseded
    // out-of-order responses must be discarded.
    void staleInstanceListDoesNotCancelNewAutoAttach() {
        QList<WorkerFleet::Reply> pendingLists;
        QHash<QString, WorkerFleet::Reply> pendingHealth;
        QStringList attachedIds;

        WorkerFleet fleet;
        fleet.setTransport([&](const QString &procedure, const QJsonObject &input, bool, WorkerFleet::Reply reply) {
            if (procedure == "worker.instances.list") {
                pendingLists.append(std::move(reply));
            } else if (procedure == "worker.provision") {
                reply(instance("wNew", "provisioning"), {});
            } else if (procedure == "worker.health") {
                pendingHealth.insert(input["id"].toString(), std::move(reply));
            } else if (procedure == "worker.attach") {
                attachedIds << input["id"].toString();
                reply(QJsonObject{{"wsUrl", "ws://wNew"}}, {});
            } else {
                reply(QJsonObject{}, {});
            }
        });

        // Start a periodic refresh BEFORE provisioning finishes.
        fleet.refresh();
        QCOMPARE(pendingLists.size(), 1);
        auto olderListReply = pendingLists.takeFirst();

        // Provision succeeds and triggers a newer instances.list request.
        fleet.provision("RunPod A40");
        QCOMPARE(pendingLists.size(), 1);
        auto newerListReply = pendingLists.takeFirst();

        // Older snapshot returns first without wNew: must NOT cancel wNew's auto-attach intent.
        olderListReply(QJsonArray{instance("wOld", "stopped")}, {});

        // Newer snapshot discovers wNew running; health returns healthy -> wNew auto-attaches!
        newerListReply(QJsonArray{instance("wOld", "stopped"), instance("wNew", "running")}, {});
        QVERIFY(pendingHealth.contains("wNew"));
        pendingHealth.take("wNew")(QJsonObject{{"healthy", true}}, {});
        QCOMPARE(attachedIds, QStringList{"wNew"});
    }
};

QTEST_MAIN(WorkersTest)
#include "tst_workers.moc"
