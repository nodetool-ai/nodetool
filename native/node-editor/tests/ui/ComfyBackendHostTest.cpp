// The Comfy backend in the editor: the target control, the target's node
// catalog in a Comfy workflow and New Comfy Workflow, against a fake server.
#include "ui/EditorWindow.h"
#include "../support/OverlayProbe.h"
#include <QCryptographicHash>
#include <QJsonDocument>
#include <QQuickItem>
#include <QQuickWidget>
#include <QSettings>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTemporaryDir>
#include <QtTest>
#include "server/ComfyBackend.h"
#include <nodetool/secrets/secrets.h>
#include <nodetool/settings/settings.h>
using namespace nodetool;
namespace {
QJsonObject record(const QString &className) {
    return {{"node_type", "comfy." + className}, {"title", className}, {"namespace", "comfy.sampling"},
            {"properties", QJsonArray{}}, {"outputs", QJsonArray{QJsonObject{{"name", "LATENT"}, {"type", QJsonObject{{"type", "comfy.LATENT"}}}}}}};
}

class Server final : public QTcpServer {
public:
    QString target = "server";
    QString serverUrl = "http://127.0.0.1:8188";
    QJsonObject lastUpdate, createdWorkflow, importedPrompt;
    int catalogReads = 0;
    // Worker rental: the RunPod key, the instances, and how many health checks
    // a started worker fails before ComfyUI answers.
    bool runpodKey = true;
    QJsonArray instances;
    int healthChecks = 0, readyAfter = 2;
    QStringList terminated;
    static QJsonObject preset() {
        return {{"id", "minimax-h3"}, {"label", "MiniMax H3"}, {"profileName", "ComfyUI MiniMax H3"},
                {"gpus", QJsonArray{"NVIDIA RTX PRO 4500 Blackwell", "NVIDIA GeForce RTX 5090"}},
                {"hourlyUsd", QJsonObject{{"min", 0.72}, {"max", 1.19}}}, {"maxLifetimeMinutes", 120}};
    }
    Server() {
        listen(QHostAddress::LocalHost);
        connect(this, &QTcpServer::newConnection, this, [this] {
            while (hasPendingConnections()) {
                auto *socket = nextPendingConnection();
                connect(socket, &QTcpSocket::readyRead, this, [this, socket] { read(socket); });
            }
        });
    }
    QUrl url() const { return QUrl(QString("http://127.0.0.1:%1").arg(serverPort())); }
    QJsonObject workflow() const {
        return {{"id", "w1"}, {"name", "New Comfy Workflow"}, {"run_mode", "comfy"}, {"updated_at", "2026-11-13T00:00:00Z"},
                {"graph", QJsonObject{{"nodes", QJsonArray{QJsonObject{{"id", "3"}, {"type", "comfy.KSampler"}, {"data", QJsonObject{}}}}}, {"edges", QJsonArray{}}}}};
    }
private:
    void read(QTcpSocket *socket) {
        const auto bytes = socket->property("bytes").toByteArray() + socket->readAll();
        socket->setProperty("bytes", bytes);
        const auto split = bytes.indexOf("\r\n\r\n");
        if (split < 0 || socket->property("done").toBool()) { return; }
        int contentLength = 0;
        for (const auto &line : bytes.left(split).split('\n')) {
            if (line.toLower().startsWith("content-length:")) { contentLength = line.mid(15).trimmed().toInt(); }
        }
        if (bytes.size() < split + 4 + contentLength) { return; }
        socket->setProperty("done", true);
        if (bytes.toLower().contains("upgrade: websocket")) {
            QByteArray key;
            for (const auto &line : bytes.left(split).split('\n')) {
                if (line.toLower().startsWith("sec-websocket-key:")) { key = line.mid(18).trimmed(); }
            }
            const auto accept = QCryptographicHash::hash(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11", QCryptographicHash::Sha1).toBase64();
            socket->write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
            return;
        }
        const auto method = bytes.split(' ').value(0);
        const auto route = bytes.split(' ').value(1);
        const auto body = QJsonDocument::fromJson(bytes.mid(split + 4)).object();
        if (route.startsWith("/api/nodes/metadata")) {
            send(socket, QJsonObject{{"nodes", QJsonArray{QJsonObject{{"node_type", "fal.image.Test"}, {"title", "Base node"}}}}});
        } else if (route.startsWith("/api/comfy/nodes")) {
            ++catalogReads;
            send(socket, target == "server" ? QJsonArray{record("KSampler"), record("CheckpointLoaderSimple")} : QJsonArray{record("KSampler")});
        } else if (route.startsWith("/api/comfy/server-status")) {
            send(socket, QJsonObject{{"url", serverUrl}, {"version", "0.3.68"}, {"device", "cuda:0 NVIDIA GeForce RTX 4070 : cudaMallocAsync"},
                                     {"models", QJsonObject{{"checkpoints", QJsonArray{"v1-5.safetensors", "sdxl_base.safetensors"}}, {"diffusion_models", QJsonValue::Null}, {"loras", QJsonArray{"a.safetensors"}}}}});
        } else if (route.startsWith("/api/comfy/import-graph")) {
            importedPrompt = body["workflow"].toObject();
            send(socket, workflow()["graph"].toObject());
        } else if (route == "/api/workflows" && method == "POST") {
            createdWorkflow = body;
            send(socket, workflow());
        } else if (route.startsWith("/api/workflows/w1")) {
            send(socket, workflow());
        } else if (route.startsWith("/trpc/workflows.get")) {
            send(socket, trpc(workflow()));
        } else if (route.startsWith("/trpc/settings.list")) {
            send(socket, trpc({{"settings", QJsonArray{
                QJsonObject{{"env_var", "COMFY_TARGET"}, {"value", target}},
                QJsonObject{{"env_var", "COMFY_SERVER_URL"}, {"value", serverUrl}},
                QJsonObject{{"env_var", "COMFY_WORKER_URL"}, {"value", QJsonValue::Null}}}}}));
        } else if (route.startsWith("/trpc/settings.update")) {
            lastUpdate = body;
            const auto settings = body["settings"].toObject();
            target = settings["COMFY_TARGET"].toString(target);
            serverUrl = settings["COMFY_SERVER_URL"].toString(serverUrl);
            send(socket, trpc({{"success", true}}));
        } else if (route.startsWith("/trpc/worker.instances.list")) {
            send(socket, QJsonObject{{"result", QJsonObject{{"data", instances}}}});
        } else if (route.startsWith("/trpc/worker.comfyPresets")) {
            send(socket, QJsonObject{{"result", QJsonObject{{"data", QJsonArray{preset()}}}}});
        } else if (route.startsWith("/trpc/worker.apiKeyStatus")) {
            send(socket, trpc({{"runpod", runpodKey}, {"vast", false}, {"verda", false}}));
        } else if (route.startsWith("/trpc/worker.startComfyPreset")) {
            const QJsonObject instance{{"id", "i1"}, {"profile_name", "ComfyUI MiniMax H3"}, {"target", "runpod"},
                                       {"ws_url", "wss://pod-8188.proxy.runpod.net"}, {"status", "running"}, {"estimated_cost_usd", 0.42}};
            instances.append(instance);
            send(socket, trpc(instance));
        } else if (route.startsWith("/trpc/worker.health")) {
            const bool ready = ++healthChecks > readyAfter;
            send(socket, trpc({{"healthy", ready}, {"comfyEndpoint", "https://pod-8188.proxy.runpod.net"}}));
        } else if (route.startsWith("/trpc/worker.terminate")) {
            const auto id = body["id"].toString();
            terminated.append(id);
            for (qsizetype i = 0; i < instances.size(); ++i) {
                auto instance = instances[i].toObject();
                if (instance["id"].toString() == id) {
                    instance["status"] = "terminated";
                    instances[i] = instance;
                }
            }
            send(socket, trpc({{"id", id}, {"status", "terminated"}}));
        } else if (route.startsWith("/trpc/settings.secrets.list")) {
            send(socket, trpc({{"secrets", QJsonArray{}}, {"next_key", QJsonValue::Null}}));
        } else if (route.startsWith("/trpc/packs.listBuiltins")) {
            send(socket, trpc({{"packs", QJsonArray{}}}));
        } else {
            send(socket, trpc({}));
        }
    }
    static QJsonObject trpc(const QJsonObject &data) { return {{"result", QJsonObject{{"data", data}}}}; }
    static void send(QTcpSocket *socket, const QJsonValue &body, int status = 200) {
        const auto payload = body.isArray() ? QJsonDocument(body.toArray()).toJson(QJsonDocument::Compact) : QJsonDocument(body.toObject()).toJson(QJsonDocument::Compact);
        socket->write("HTTP/1.1 " + QByteArray::number(status) + " OK\r\nContent-Type: application/json\r\nContent-Length: " + QByteArray::number(payload.size()) + "\r\nConnection: close\r\n\r\n" + payload);
        socket->disconnectFromHost();
    }
};

QStringList catalogTypes(EditorWindow &window) {
    QStringList types;
    for (const auto &entry : window.catalog()) { types.append(entry.toMap()["type"].toString()); }
    return types;
}

QJsonObject workflow(const QString &runMode) {
    return {{"name", "Comfy"}, {"run_mode", runMode}, {"graph", QJsonObject{{"nodes", QJsonArray{}}, {"edges", QJsonArray{}}}}};
}

QQuickItem *find(QQuickItem *item, const QString &name) {
    if (item->objectName() == name) { return item; }
    for (auto *child : item->childItems()) {
        if (auto *result = find(child, name)) { return result; }
    }
    return nullptr;
}

QQuickItem *visibleItem(EditorWindow &window, const QString &name) {
    if (auto shared = test::overlay(window, name)) { return shared->rootObject(); }
    for (auto *host : window.findChildren<QQuickWidget *>()) {
        if (!host->isVisible() || !host->rootObject()) { continue; }
        if (auto *item = find(host->rootObject(), name); item && item->isVisible()) { return item; }
    }
    return nullptr;
}
}  // namespace

class ComfyBackendHostTest final : public QObject {
    Q_OBJECT
    QTemporaryDir settings_;
private slots:
    void initTestCase() {
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, settings_.path());
    }
    // The target reads and writes Settings, and a worker's token goes to Secrets.
    void targetOnMemorySettingsAndSecrets() {
        auto store = nodetool::settings::memoryStore();
        std::shared_ptr<nodetool::Settings> settings = nodetool::settings::memory(store);
        auto items = nodetool::secrets::memoryItems();
        std::shared_ptr<nodetool::Secrets> secrets = nodetool::secrets::local(items, {"COMFY_WORKER_TOKEN"});
        const QJsonArray instances{QJsonObject{{"id", "w1"}, {"profile_name", "Bridge"}, {"ws_url", "wss://bridge.example/ws"}, {"token", "worker-secret"}, {"status", "running"}}};
        node_editor::ComfyBackend comfy;
        comfy.setServices(settings, secrets, [instances](const QString &procedure, const QJsonValue &, bool) {
            nodetool::Completion<QJsonValue> completion;
            auto op = completion.operation();
            if (procedure == "worker.instances.list") { completion.complete(QJsonValue(instances)); }
            else if (procedure == "worker.health") { completion.complete(QJsonValue(QJsonObject{{"healthy", false}})); }
            else { completion.complete(nodetool::Error{nodetool::Errc::NotFound, "no worker manager", {}}); }
            return op;
        }, [](const QByteArray &, const QString &, const QByteArray &) {
            nodetool::Completion<QByteArray> completion;
            auto op = completion.operation();
            completion.complete(QByteArray("{}"));
            return op;
        });
        QTRY_VERIFY(comfy.ready());
        comfy.selectServer("http://127.0.0.1:8188");
        QTRY_COMPARE(comfy.serverUrl(), QString("http://127.0.0.1:8188"));
        QCOMPARE(comfy.target(), QString("server"));
        QTRY_COMPARE(comfy.workers().size(), 1);
        comfy.selectWorker("w1");
        QTRY_COMPARE(comfy.target(), QString("worker"));
        QCOMPARE(comfy.workerUrl(), QString("wss://bridge.example/ws"));
        QCOMPARE(items->read("COMFY_WORKER_TOKEN").value_or(""), std::string("worker-secret"));
    }
    void describesTargetsAndServers() {
        using namespace node_editor;
        QCOMPARE(comfyTargetLabel({}, {}, {}), QStringLiteral("Comfy Cloud"));
        QCOMPARE(comfyTargetLabel({}, "http://127.0.0.1:8188", {}), QStringLiteral("Server: 127.0.0.1:8188"));
        QCOMPARE(comfyTargetLabel("server", {}, {}), QStringLiteral("Server: not set"));
        QCOMPARE(comfyTargetLabel("worker", {}, "wss://pod.example:443/ws"), QStringLiteral("Worker: pod.example:443"));
        const QJsonObject status{{"version", "0.3.68"}, {"device", "cuda:0 NVIDIA GeForce RTX 4070 : cudaMallocAsync"},
                                 {"models", QJsonObject{{"checkpoints", QJsonArray{"a"}}, {"diffusion_models", QJsonArray{"b", "c"}}, {"loras", QJsonValue::Null}}}};
        QCOMPARE(describeComfyServer(status), QStringLiteral("ComfyUI 0.3.68 on NVIDIA GeForce RTX 4070"));
        QCOMPARE(describeComfyServer({}), QStringLiteral("ComfyUI"));
        QCOMPARE(describeComfyModels(status), QStringLiteral("1 checkpoint, 2 diffusion models"));
        QCOMPARE(pickStarterCheckpoint({"v1-5.safetensors", "sdxl_refiner.safetensors", "sdxl_base.safetensors"}), QStringLiteral("sdxl_base.safetensors"));
        QCOMPARE(pickStarterCheckpoint({"sdxl_refiner.safetensors", "v1-5.safetensors"}), QStringLiteral("v1-5.safetensors"));
        QCOMPARE(pickStarterCheckpoint({}), QString{});
        const auto prompt = comfyStarterPrompt("sdxl_base.safetensors", 7);
        QCOMPARE(prompt["4"].toObject()["inputs"].toObject()["ckpt_name"].toString(), QStringLiteral("sdxl_base.safetensors"));
        QCOMPARE(prompt["3"].toObject()["inputs"].toObject()["steps"].toInt(), 25);
        QCOMPARE(prompt["3"].toObject()["inputs"].toObject()["seed"].toInt(), 7);
        QCOMPARE(comfyStarterPrompt({}, 1)["4"].toObject()["inputs"].toObject()["ckpt_name"].toString(), QStringLiteral("flux1-schnell-fp8.safetensors"));
    }
    void describesRentalPresets() {
        using namespace node_editor;
        QCOMPARE(comfyEndpointFromWsUrl("wss://pod-8188.proxy.runpod.net"), QStringLiteral("https://pod-8188.proxy.runpod.net"));
        QCOMPARE(comfyEndpointFromWsUrl("ws://10.0.0.2:8188"), QStringLiteral("http://10.0.0.2:8188"));
        QCOMPARE(comfyPresetPrice(Server::preset()), QStringLiteral("$0.72–$1.19/hr"));
        QCOMPARE(comfyPresetPrice({{"hourlyUsd", QJsonObject{{"min", 0.5}, {"max", 0.5}}}}), QStringLiteral("$0.50/hr"));
        QCOMPARE(comfyPresetPrice({}), QString{});
        const auto confirm = comfyRentConfirmText(Server::preset());
        QVERIFY(confirm.contains("GPU: RTX PRO 4500 Blackwell or RTX 5090"));
        QVERIFY(confirm.contains("Price: $0.72–$1.19/hr, billed to your RunPod account"));
        QVERIFY(confirm.contains("after 2 hours"));
        QCOMPARE(comfyRentLabel("MiniMax H3", 20000), QStringLiteral("Starting MiniMax H3 worker…"));
        QCOMPARE(comfyRentLabel("MiniMax H3", 185000), QStringLiteral("Starting MiniMax H3 worker… 3 min"));
    }
    void rentedWorkerBecomesTheTargetAndReleasesBack() {
        Server server;
        EditorWindow window;
        window.show();
        window.session()->connectToServer(server.url(), {}, "one");
        QVERIFY(window.document()->load(workflow("comfy")));
        auto *comfy = window.comfyBackend();
        QTRY_COMPARE(comfy->rentPresets().size(), 1);
        QVERIFY(!comfy->rentKeyMissing());
        QTRY_COMPARE(window.editorCommands()->comfyTarget(), QStringLiteral("Server: 127.0.0.1:8188"));
        comfy->setRentTiming(20, 60000);

        // Starting: the toolbar shows the rent until ComfyUI answers, then the target moves to the pod.
        comfy->rentWorker("minimax-h3");
        QVERIFY(comfy->renting());
        QCOMPARE(window.editorCommands()->comfyTarget(), QStringLiteral("Starting MiniMax H3 worker…"));
        QTRY_COMPARE(server.serverUrl, QStringLiteral("https://pod-8188.proxy.runpod.net"));
        QVERIFY(server.healthChecks > server.readyAfter);
        QVERIFY(!comfy->renting());
        QTRY_COMPARE(window.editorCommands()->comfyTarget(), QStringLiteral("Server: pod-8188.proxy.runpod.net"));
        QTRY_COMPARE(comfy->rentedWorkers().size(), 1);
        const auto rented = comfy->rentedWorkers().first().toMap();
        QCOMPARE(rented["cost"].toString(), QStringLiteral("$0.42"));
        QVERIFY(rented["current"].toBool());
        QCOMPARE(window.notifications().last().toMap()["content"].toString(),
                 QStringLiteral("The MiniMax H3 worker is ready. Comfy workflows now run on it."));
        QCOMPARE(window.notifications().last().toMap()["type"].toString(), QStringLiteral("success"));

        // Releasing terminates the pod and puts the target back where it was.
        comfy->releaseWorker("i1");
        QTRY_COMPARE(server.terminated, QStringList{"i1"});
        QTRY_COMPARE(server.serverUrl, QStringLiteral("http://127.0.0.1:8188"));
        QTRY_COMPARE(window.editorCommands()->comfyTarget(), QStringLiteral("Server: 127.0.0.1:8188"));
        QTRY_VERIFY(comfy->rentedWorkers().isEmpty());
    }
    void cancellingARentReleasesItsWorker() {
        Server server;
        server.readyAfter = 1000;
        EditorWindow window;
        window.show();
        window.session()->connectToServer(server.url(), {}, "one");
        auto *comfy = window.comfyBackend();
        QTRY_COMPARE(comfy->rentPresets().size(), 1);
        comfy->setRentTiming(20, 60000);
        comfy->rentWorker("minimax-h3");
        // Cancelled before the server answered: the worker is released as soon as it exists.
        comfy->cancelRent();
        QTRY_COMPARE(server.terminated, QStringList{"i1"});
        QVERIFY(!comfy->renting());
        QCOMPARE(server.serverUrl, QStringLiteral("http://127.0.0.1:8188"));
    }
    void missingRunPodKeyIsReported() {
        Server server;
        server.runpodKey = false;
        EditorWindow window;
        window.session()->connectToServer(server.url(), {}, "one");
        QTRY_VERIFY(window.comfyBackend()->rentKeyMissing());
    }
    void mergesAndFiltersCatalogs() {
        using namespace node_editor;
        const auto next = nextComfyRecords({record("KSampler"), record("Old")}, {record("KSampler")});
        QCOMPARE(next.size(), 2);
        QVERIFY(!next[0].toObject()["hidden"].toBool());
        QCOMPARE(next[1].toObject()["node_type"].toString(), QStringLiteral("comfy.Old"));
        QVERIFY(next[1].toObject()["hidden"].toBool());
        const QJsonArray base{QJsonObject{{"node_type", "fal.image.Test"}}, record("KSampler")};
        QCOMPARE(mergeComfyCatalog(base, next).size(), 3);
        const auto comfyMenu = comfyMenuMetadata(mergeComfyCatalog(base, next), true);
        QVERIFY(comfyMenu[0].toObject()["hidden"].toBool());
        QVERIFY(!comfyMenu[1].toObject()["hidden"].toBool());
        QVERIFY(comfyMenuMetadata(base, false)[1].toObject()["hidden"].toBool());
    }
    void comfyWorkflowShowsTargetAndItsNodes() {
        Server server;
        EditorWindow window;
        window.resize(1200, 800);
        window.show();
        window.session()->connectToServer(server.url(), {}, "one");
        QTRY_VERIFY(catalogTypes(window).contains("fal.image.Test"));
        QVERIFY(!visibleItem(window, "toolbar-comfy-target"));
        QVERIFY(window.document()->load(workflow("comfy")));
        QTRY_VERIFY(catalogTypes(window).contains("comfy.CheckpointLoaderSimple"));
        QVERIFY(!catalogTypes(window).contains("fal.image.Test"));
        QTRY_COMPARE(window.editorCommands()->comfyTarget(), QStringLiteral("Server: 127.0.0.1:8188"));
        QTRY_VERIFY(visibleItem(window, "toolbar-comfy-target"));
        QTRY_COMPARE(window.comfyBackend()->statusText(), QStringLiteral("Connected to ComfyUI 0.3.68 on NVIDIA GeForce RTX 4070"));
        QCOMPARE(window.comfyBackend()->modelsText(), QStringLiteral("2 checkpoints, 1 LoRA"));

        // Another target: its catalog replaces the old one, whose nodes stay but hide.
        const auto reads = server.catalogReads;
        window.comfyBackend()->selectCloud();
        QTRY_COMPARE(server.lastUpdate["settings"].toObject()["COMFY_TARGET"].toString(), QStringLiteral("cloud"));
        QTRY_COMPARE(window.editorCommands()->comfyTarget(), QStringLiteral("Comfy Cloud"));
        QTRY_VERIFY(server.catalogReads > reads);
        QTRY_VERIFY(!catalogTypes(window).contains("comfy.CheckpointLoaderSimple"));
        QVERIFY(catalogTypes(window).contains("comfy.KSampler"));

        // A plain workflow offers no ComfyUI nodes and hides the control.
        QVERIFY(window.document()->load(workflow("workflow")));
        QTRY_VERIFY(catalogTypes(window).contains("fal.image.Test"));
        QVERIFY(!catalogTypes(window).contains("comfy.KSampler"));
        QCOMPARE(window.editorCommands()->comfyTarget(), QString{});
    }
    void newComfyWorkflowStartsOnAServerCheckpoint() {
        Server server;
        EditorWindow window;
        window.show();
        window.session()->connectToServer(server.url(), {}, "one");
        QTRY_COMPARE(window.comfyBackend()->statusState(), QStringLiteral("connected"));
        window.newComfyWorkflow();
        QTRY_COMPARE(server.createdWorkflow["run_mode"].toString(), QStringLiteral("comfy"));
        QCOMPARE(server.importedPrompt["4"].toObject()["inputs"].toObject()["ckpt_name"].toString(), QStringLiteral("sdxl_base.safetensors"));
        QVERIFY(server.createdWorkflow["graph"].toObject()["nodes"].isArray());
        QTRY_COMPARE(window.document()->snapshot()["id"].toString(), QStringLiteral("w1"));
        QTRY_VERIFY(window.activeEditor()->comfyWorkflowOpen());
        QTRY_VERIFY(catalogTypes(window).contains("comfy.KSampler"));
    }
};

QTEST_MAIN(ComfyBackendHostTest)
#include "ComfyBackendHostTest.moc"
