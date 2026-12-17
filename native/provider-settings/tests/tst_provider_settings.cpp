#include "FakeProviderSettingsSource.h"
#include "ProviderSettings.h"

#include <QMutex>
#include <QMutexLocker>
#include <QSemaphore>
#include <QtTest>

#include <atomic>

// The controller over a fake source: catalog loading, drafts, saves, removal,
// credential tests, model checks, context switches and local mode.
class ProviderSettingsTest : public QObject {
    Q_OBJECT
private:
    using Reply = FakeProviderSettingsSource::Reply;
    struct Fixture {
        QMutex mutex;
        QList<QPair<QString, QJsonObject>> writes, reads;
        bool failSave = false;
        QString validationStatus = "valid";
        bool failValidation = false;
        Reply call(bool write, const QString& procedure, const QJsonObject& input) {
            QMutexLocker lock(&mutex);
            if (write) { writes.append({procedure, input}); }
            else { reads.append({procedure, input}); }
            if (procedure == "settings.list") {
                return {QJsonObject{{"settings", QJsonArray{
                    QJsonObject{{"env_var", "FAKE_KEY"}, {"group", "Fake"}, {"is_secret", true}, {"value", "****"}},
                    QJsonObject{{"env_var", "FAKE_URL"}, {"group", "Fake"}, {"is_secret", false}, {"value", "http://old"}},
                    QJsonObject{{"env_var", "OTHER_KEY"}, {"group", "Other"}, {"is_secret", true}, {"value", "****"}}
                }}}, {}};
            }
            if (procedure == "settings.secrets.list") { return {QJsonObject{{"secrets", QJsonArray{QJsonObject{{"id", "012345678901234567890123456789ab"}, {"key", "FAKE_KEY"}, {"is_configured", true}}, QJsonObject{{"key", "OTHER_KEY"}, {"is_configured", true}}}}}, {}}; }
            if (procedure == "settings.providerCatalog") { return {QJsonArray{QJsonObject{{"provider", "fake"}, {"name", "Fake"}, {"configured", true}, {"keys", QJsonArray{"FAKE_KEY", "FAKE_URL"}}}, QJsonObject{{"provider", "other"}, {"name", "Other"}, {"configured", false}, {"keys", QJsonArray{"OTHER_KEY"}}}}, {}}; }
            if (procedure == "models.llmByProvider") { return {QJsonArray{QJsonObject{{"id", "fake-server-model"}}}, {}}; }
            if ((procedure == "settings.update" || procedure == "settings.secrets.upsert") && failSave) {
                return {{}, nodetool::Error{nodetool::Errc::Internal, "fake-secret-should-never-appear", "FAILED"}};
            }
            if (procedure == "settings.secrets.validate" && failValidation) {
                return {{}, nodetool::Error{nodetool::Errc::Unauthorized, "fake-key-in-error", "UNAUTHORIZED"}};
            }
            if (procedure == "settings.secrets.validate") { return {QJsonObject{{"status", validationStatus}, {"message", "fake-secret-should-never-appear"}}, {}}; }
            return {QJsonObject{}, {}};
        }
    };
    static void load(FakeProviderSettingsSource& source, ProviderSettings& settings, Fixture& fixture) {
        source.handler = [&fixture](bool write, const QString& procedure, const QJsonObject& input) { return fixture.call(write, procedure, input); };
        settings.setSource(&source);
        settings.reload();
    }
private slots:
    void safeMetadataAndPartialSave() {
        Fixture fixture; FakeProviderSettingsSource source; ProviderSettings settings; load(source, settings, fixture);
        QTRY_VERIFY(!settings.busy()); QTRY_COMPARE(settings.fields().size(), 2);
        const auto secret = settings.fields().first().toMap();
        QCOMPARE(secret.value("value").toString(), QString{}); QVERIFY(secret.value("configured").toBool());
        settings.draft("FAKE_URL", "http://new"); QVERIFY(settings.dirty()); settings.save();
        QTRY_VERIFY(!settings.busy()); QTRY_VERIFY(!settings.dirty());
        QMutexLocker lock(&fixture.mutex); QCOMPARE(fixture.writes.size(), 1);
        const auto patch = fixture.writes.first().second;
        QCOMPARE(patch.value("settings").toObject(), QJsonObject({{"FAKE_URL", "http://new"}}));
        QVERIFY(patch.value("secrets").toObject().isEmpty());
    }
    void failureRetainsDraftAndTestDoesNotSave() {
        Fixture fixture; FakeProviderSettingsSource source; ProviderSettings settings; load(source, settings, fixture);
        QTRY_VERIFY(!settings.busy()); settings.draft("FAKE_KEY", "fake-secret-should-never-appear");
        fixture.failSave = true; settings.save(); QTRY_VERIFY(!settings.busy()); QVERIFY(settings.dirty());
        QVERIFY(!settings.message().contains("fake-secret"));
        settings.test("FAKE_KEY"); QTRY_VERIFY(!settings.busy()); QCOMPARE(settings.testMessage(), "Credential accepted."); QVERIFY(settings.dirty());
        fixture.failSave = false; settings.save(); QTRY_VERIFY(!settings.busy()); QTRY_VERIFY(!settings.dirty());
        QMutexLocker lock(&fixture.mutex);
        QCOMPARE(fixture.writes.at(1).first, "settings.secrets.validate");
        QCOMPARE(fixture.writes.at(1).second.value("value").toString(), "fake-secret-should-never-appear");
        QCOMPARE(fixture.writes.at(2).first, "settings.secrets.upsert");
        QCOMPARE(fixture.writes.at(2).second.value("key").toString(), "FAKE_KEY");
        QCOMPARE(fixture.writes.at(2).second.value("value").toString(), "fake-secret-should-never-appear");
    }
    void savedCredentialValidationStates() {
        Fixture fixture; FakeProviderSettingsSource source; ProviderSettings settings; load(source, settings, fixture); QTRY_VERIFY(!settings.busy());
        settings.test("FAKE_KEY"); QTRY_VERIFY(!settings.busy()); QCOMPARE(settings.testMessage(), "Credential accepted.");
        { QMutexLocker lock(&fixture.mutex); QVERIFY(!fixture.writes.last().second.contains("value")); }
        fixture.validationStatus = "invalid"; settings.test("FAKE_KEY"); QTRY_VERIFY(!settings.busy()); QVERIFY(settings.testMessage().contains("rejected"));
        fixture.validationStatus = "unverifiable"; settings.test("FAKE_KEY"); QTRY_VERIFY(!settings.busy()); QVERIFY(settings.testMessage().contains("cannot be verified"));
        fixture.failValidation = true; settings.test("FAKE_KEY"); QTRY_VERIFY(!settings.busy()); QVERIFY(settings.testMessage().isEmpty()); QVERIFY(!settings.message().contains("fake-key"));
        QVERIFY(!settings.dirty());
    }
    void savedModelAvailabilityIsReadOnly() {
        Fixture fixture; FakeProviderSettingsSource source; ProviderSettings settings; load(source, settings, fixture); QTRY_VERIFY(!settings.busy());
        settings.checkModels(); QTRY_VERIFY(!settings.busy()); QVERIFY(settings.testMessage().contains("reports 1 language"));
        QMutexLocker lock(&fixture.mutex); QVERIFY(fixture.writes.isEmpty());
        QCOMPARE(fixture.reads.last().first, "models.llmByProvider");
        QCOMPARE(fixture.reads.last().second.value("provider").toString(), "fake");
    }
    void explicitRemovalAndSwitch() {
        Fixture fixture; FakeProviderSettingsSource source; ProviderSettings settings; load(source, settings, fixture); QTRY_VERIFY(!settings.busy());
        settings.draft("FAKE_KEY", "fake-draft"); settings.selectGroup("Other"); QCOMPARE(settings.selectedGroup(), "Fake");
        settings.remove("FAKE_KEY"); { QMutexLocker lock(&fixture.mutex); QVERIFY(fixture.writes.isEmpty()); }
        settings.discard(); settings.remove("FAKE_KEY"); QTRY_VERIFY(!settings.busy());
        { QMutexLocker lock(&fixture.mutex); QCOMPARE(fixture.writes.first().first, "settings.secrets.delete"); QCOMPARE(fixture.writes.first().second, QJsonObject({{"key", "FAKE_KEY"}})); }
        settings.selectGroup("Other"); QCOMPARE(settings.selectedGroup(), "Other"); QVERIFY(!settings.dirty());
        QVERIFY(settings.fields().first().toMap().value("configured").toBool());
        QVERIFY(!settings.fields().first().toMap().value("removable").toBool());
        settings.remove("OTHER_KEY");
        { QMutexLocker lock(&fixture.mutex); QCOMPARE(fixture.writes.size(), 1); }
    }
    void staleContextCompletion() {
        Fixture fixture; FakeProviderSettingsSource source; ProviderSettings settings; load(source, settings, fixture); QTRY_VERIFY(!settings.busy());
        QSemaphore entered, release;
        std::atomic_bool completed{false};
        source.handler = [&](bool, const QString&, const QJsonObject&) {
            entered.release(); release.acquire();
            completed.store(true);
            return Reply{QJsonObject{{"status", "valid"}}, {}};
        };
        settings.test("FAKE_KEY"); QVERIFY(entered.tryAcquire(1, 2000));
        source.setKey("another-fake-account");
        QVERIFY(settings.fields().isEmpty()); QVERIFY(!settings.dirty()); QVERIFY(!settings.busy());
        QVERIFY(settings.message().contains("Server changed"));
        release.release(); QTRY_VERIFY(completed.load()); QVERIFY(settings.testMessage().isEmpty()); QVERIFY(settings.fields().isEmpty());
    }
    void withoutServicesShowsTheSourceMessage() {
        ProviderSettings settings;
        settings.reload();
        QCOMPARE(settings.message(), ProviderSettingsSource::defaultUnavailableMessage());
        FakeProviderSettingsSource source;
        settings.setSource(&source);
        settings.reload();
        QCOMPARE(settings.message(), ProviderSettingsSource::defaultUnavailableMessage());
        QVERIFY(settings.groups().isEmpty());
    }
    void destroyedSourceDropsTheCatalog() {
        Fixture fixture; ProviderSettings settings;
        auto source = std::make_unique<FakeProviderSettingsSource>();
        load(*source, settings, fixture);
        QTRY_VERIFY(!settings.busy()); QTRY_COMPARE(settings.fields().size(), 2);
        source.reset();
        QVERIFY(!settings.source());
        QVERIFY(settings.fields().isEmpty());
    }
    void localModeUsesTheBuiltInCatalog() {
        auto settingsFacade = std::shared_ptr<nodetool::Settings>(nodetool::settings::memory(nodetool::settings::memoryStore()));
        auto secretsFacade = std::shared_ptr<nodetool::Secrets>(
            nodetool::secrets::local(nodetool::secrets::memoryItems(), {"OPENAI_API_KEY", "HIGGSFIELD_API_KEY_ID", "HIGGSFIELD_API_KEY_SECRET"}));
        FakeProviderSettingsSource source;
        source.setLocal(settingsFacade, secretsFacade);
        ProviderSettings settings;
        settings.setSource(&source);
        settings.reload();
        QTRY_VERIFY(!settings.busy());
        QVERIFY(settings.groups().contains("OpenAI"));
        QVERIFY(settings.groups().contains("Higgsfield"));
        const auto higgsfieldConfigured = [&settings] {
            for (const auto& provider : settings.providers()) {
                if (provider.toMap().value("provider").toString() == u"higgsfield") { return provider.toMap().value("configured").toBool(); }
            }
            return false;
        };
        settings.draft("HIGGSFIELD_API_KEY_ID", "hf-id-123");
        settings.save();
        QTRY_VERIFY(!settings.busy()); QTRY_VERIFY(!settings.dirty());
        QVERIFY(!higgsfieldConfigured());
        settings.draft("HIGGSFIELD_API_KEY_SECRET", "hf-sec-456");
        settings.save();
        QTRY_VERIFY(!settings.busy()); QTRY_VERIFY(!settings.dirty());
        QTRY_VERIFY(higgsfieldConfigured());
        settings.selectGroup("OpenAI");
        settings.checkModels();
        QVERIFY(settings.testMessage().contains("requires a connected server"));
    }
    void saveBreaksRunSecretsReferenceCycle() {
        auto settingsFacade = std::shared_ptr<nodetool::Settings>(nodetool::settings::memory(nodetool::settings::memoryStore()));
        auto secretsFacade = std::shared_ptr<nodetool::Secrets>(
            nodetool::secrets::local(nodetool::secrets::memoryItems(), {"OPENAI_API_KEY"}));
        const std::weak_ptr<nodetool::Secrets> weakSecrets = secretsFacade;
        {
            FakeProviderSettingsSource source;
            source.setLocal(settingsFacade, secretsFacade);
            ProviderSettings ui;
            ui.setSource(&source);
            ui.reload();
            QTRY_VERIFY(!ui.busy());
            QTRY_COMPARE(ui.fields().size(), 1);
            ui.draft("OPENAI_API_KEY", "sk-ephemeral-secret");
            ui.save();
            QTRY_VERIFY(!ui.busy());
            QTRY_VERIFY(!ui.dirty());
        }
        settingsFacade.reset();
        secretsFacade.reset();
        QCoreApplication::processEvents();
        // No strong cycle in runSecrets retains the Secrets backend or plaintext keys.
        QTRY_VERIFY_WITH_TIMEOUT(weakSecrets.expired(), 2000);
    }
};
QTEST_GUILESS_MAIN(ProviderSettingsTest)
#include "tst_provider_settings.moc"
