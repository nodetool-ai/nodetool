#include "Preferences.h"
#include "edit/ClipGestureController.h"
#include "audio/LoopbackCapture.h"
#include "playback/PlaybackClock.h"
#include "server/BundledServer.h"
#include <QCoreApplication>
#include <QGuiApplication>
#include <QFileInfo>
#include <QDir>
#include <QKeyEvent>
#include <QJsonArray>
#include <QJsonDocument>
#include <QQuickWindow>
#include <QStyleHints>
#include <QTimer>
#include <algorithm>
#include <cmath>

namespace nt::app {
namespace {
bool validLayout(const QString& layout) {
    return layout == "premiere" || layout == "fcp";
}
bool validDecoder(const QString& mode) {
    return mode == "sw" || mode == "hw" || mode == "auto";
}
bool validTheme(const QString& value) {
    return value == "System" || value == "Dark" || value == "Light";
}
bool validMotion(const QString& value) {
    return value == "System" || value == "Reduce" || value == "Full";
}
double readScale(const QSettings& settings, const QString& key, double minimum, double maximum) {
    bool ok = false;
    const double value = settings.value(key, 1.0).toDouble(&ok);
    return ok && std::isfinite(value) && value >= minimum && value <= maximum ? value : 1.0;
}
}
Preferences::Preferences(QObject* parent) : QObject(parent) {
    m_settings = openTimelinePreferences();
    m_devices.append(QVariantMap{{"label", "System default"}, {"value", ""}});
    if (auto* hints = QGuiApplication::styleHints()) {
        connect(hints, &QStyleHints::colorSchemeChanged, this, &Preferences::systemSchemeChanged);
    }
}
QString Preferences::keyboardLayout() const {
    const QString value = m_settings->value("keyboardLayout", "premiere").toString();
    return validLayout(value) ? value : QStringLiteral("premiere");
}
bool Preferences::keyboardLayoutChosen() const { return m_settings->contains("keyboardLayout"); }
QString Preferences::cacheFolder() const { return m_settings->value("cacheFolder").toString(); }
qint64 Preferences::cacheBudgetMb() const {
    return readCacheBudgetMb(*m_settings);
}
QString Preferences::decoderMode() const {
    const QString value = m_settings->value("decoderMode", "sw").toString();
    return validDecoder(value) ? value : QStringLiteral("sw");
}
QString Preferences::audioDevice() const { return m_settings->value("audioDevice").toString(); }
double Preferences::trackHeaderWidth() const {
    bool ok = false;
    const double value = m_settings->value("layout/trackHeaderWidth", -1).toDouble(&ok);
    return ok && std::isfinite(value) && value > 0 ? value : -1;
}
void Preferences::setTrackHeaderWidth(double value) {
    if (std::isfinite(value) && (value > 0 || value == -1)) { write("layout/trackHeaderWidth", value); }
}
QStringList Preferences::hiddenTransportButtons() const {
    return m_settings->value("monitor/hiddenTransportButtons").toStringList();
}
void Preferences::setHiddenTransportButtons(const QStringList& value) {
    if (value != hiddenTransportButtons()) { write("monitor/hiddenTransportButtons", value); }
}
bool Preferences::scrubAudio() const { return m_settings->value("playback/scrubAudio", true).toBool(); }
bool Preferences::shuttleKeepsPitch() const { return m_settings->value("playback/shuttleKeepsPitch", true).toBool(); }
bool Preferences::stopOnAudioOverload() const { return m_settings->value("playback/stopOnAudioOverload", true).toBool(); }
QString Preferences::themePreference() const {
    const QString value = m_settings->value("appearance/themePreference", "System").toString();
    return validTheme(value) ? value : QStringLiteral("System");
}
double Preferences::uiScale() const { return readScale(*m_settings, "appearance/uiScale", 0.75, 2.0); }
double Preferences::textScale() const { return readScale(*m_settings, "appearance/textScale", 1.0, 2.0); }
QString Preferences::motionPreference() const {
    const QString value = m_settings->value("appearance/motionPreference", "System").toString();
    return validMotion(value) ? value : QStringLiteral("System");
}
QString Preferences::systemScheme() const {
    const auto* hints = QGuiApplication::styleHints();
    if (!hints) return QStringLiteral("Unknown");
    switch (hints->colorScheme()) {
    case Qt::ColorScheme::Dark: return QStringLiteral("Dark");
    case Qt::ColorScheme::Light: return QStringLiteral("Light");
    default: return QStringLiteral("Unknown");
    }
}
bool Preferences::reducedMotion() const { return motionPreference() == "Reduce"; }
void Preferences::write(const QString& key, const QVariant& value) {
    if (m_settings->contains(key) && m_settings->value(key) == value) {
        return;
    }
    m_settings->setValue(key, value);
    m_settings->sync();
    emit changed();
}
void Preferences::setKeyboardLayout(const QString& value) {
    if (validLayout(value)) {
        write("keyboardLayout", value);
    }
}
void Preferences::setCacheFolder(const QString& value) { write("cacheFolder", value); }
void Preferences::setCacheBudgetMb(qint64 value) { write("cacheBudgetMb", std::clamp(value, -kMaxCacheBudgetMb, kMaxCacheBudgetMb)); }
double Preferences::prerollSeconds() const {
    return std::max(0.0, m_settings->value("playback/prerollMs", kDefaultPrerollMs).toDouble()) / 1000;
}
double Preferences::postrollSeconds() const {
    return std::max(0.0, m_settings->value("playback/postrollMs", kDefaultPostrollMs).toDouble()) / 1000;
}
void Preferences::setPrerollSeconds(double value) {
    if (std::isfinite(value) && value >= 0) write("playback/prerollMs", value * 1000);
}
void Preferences::setPostrollSeconds(double value) {
    if (std::isfinite(value) && value >= 0) write("playback/postrollMs", value * 1000);
}
void Preferences::setDecoderMode(const QString& value) {
    if (validDecoder(value)) {
        write("decoderMode", value);
    }
}
void Preferences::setAudioDevice(const QString& value) { write("audioDevice", value); }
void Preferences::setScrubAudio(bool value) { write("playback/scrubAudio", value); }
void Preferences::setShuttleKeepsPitch(bool value) { write("playback/shuttleKeepsPitch", value); }
void Preferences::setStopOnAudioOverload(bool value) { write("playback/stopOnAudioOverload", value); }
void Preferences::setThemePreference(const QString& value) {
    if (validTheme(value)) write("appearance/themePreference", value);
}
void Preferences::setUiScale(double value) {
    if (std::isfinite(value) && value >= 0.75 && value <= 2.0) write("appearance/uiScale", value);
}
void Preferences::setTextScale(double value) {
    if (std::isfinite(value) && value >= 1.0 && value <= 2.0) write("appearance/textScale", value);
}
void Preferences::setMotionPreference(const QString& value) {
    if (validMotion(value)) write("appearance/motionPreference", value);
}
void Preferences::refreshDevices() {
    m_devices = {QVariantMap{{"label", "System default"}, {"value", ""}}};
    std::string error;
    const auto devices = nt::audio::listAudioDevices(&error);
    for (const auto& device : devices.playback) {
        const QString name = QString::fromStdString(device);
        m_devices.append(QVariantMap{{"label", name}, {"value", name}});
    }
    if (!audioDevice().isEmpty() && std::none_of(m_devices.cbegin(), m_devices.cend(), [this](const QVariant& device) {
            return device.toMap().value("value").toString() == audioDevice();
        })) {
        m_devices.append(QVariantMap{{"label", audioDevice() + " (unavailable)"}, {"value", audioDevice()}});
    }
    emit devicesChanged();
}
namespace {
QString safeServerUrl(const QUrl& url) {
    if ((url.scheme() != "http" && url.scheme() != "https") || url.host().isEmpty()) {
        return {};
    }
    return url.adjusted(QUrl::RemoveUserInfo | QUrl::RemoveQuery | QUrl::RemoveFragment).toString(QUrl::FullyEncoded);
}
// The HTTPS origin of a cloud server, or empty: a cloud entry never names a
// path, a plain HTTP address or user info.
QString cloudOrigin(const QUrl& url) {
    if (url.scheme() != "https" || url.host().isEmpty()) {
        return {};
    }
    return url.adjusted(QUrl::RemoveUserInfo | QUrl::RemovePath | QUrl::RemoveQuery | QUrl::RemoveFragment)
        .toString(QUrl::FullyEncoded);
}
struct InteractiveSource { bool interactive = true; QString path; };
InteractiveSource interactiveSource(const QStringList& arguments) {
    const QSet<QString> switches{"--play", "--on-top"};
    const QSet<QString> values{"--size", "--seek", "--decode", "--decoder", "--audio", "--audio-latency-ms",
        "--audio-report", "--server", "--timeline", "--cache-dir", "--token", "--loader-report"};
    InteractiveSource result;
    bool positionalOnly = false;
    for (qsizetype i = 1; i < arguments.size(); ++i) {
        const QString argument = arguments[i];
        if (!positionalOnly && argument == "--") {
            positionalOnly = true;
            continue;
        }
        if (!positionalOnly && argument.startsWith('-')) {
            const QString option = argument.section('=', 0, 0);
            if (switches.contains(argument)) {
                continue;
            }
            if (!values.contains(option)) {
                return {false, {}};
            }
            if (!argument.contains('=')) {
                if (++i >= arguments.size()) {
                    return {false, {}};
                }
            }
        } else if (result.path.isEmpty()) {
            result.path = argument;
        } else {
            return {false, {}};
        }
    }
    return result;
}
}
QVariantList Preferences::recentTimelines() const {
    QVariantList entries;
    const auto array = QJsonDocument::fromJson(m_settings->value("recentTimelines").toByteArray()).array();
    for (const auto& value : array) {
        const QVariantMap entry = value.toObject().toVariantMap();
        if (!recentTimelineArguments(entry).isEmpty()) {
            if (entry.value("kind") == "server") {
                QVariantMap server{{"kind", "server"}, {"label", entry.value("label")},
                    {"server", safeServerUrl(QUrl(entry.value("server").toString()))}, {"timelineId", entry.value("timelineId")}};
                if (entry.value("bundled").toBool()) {
                    server.insert("bundled", true);
                }
                entries.append(server);
            } else if (entry.value("kind") == "cloud") {
                entries.append(QVariantMap{{"kind", "cloud"}, {"label", entry.value("label")},
                    {"server", cloudOrigin(QUrl(entry.value("server").toString()))},
                    {"timelineId", entry.value("timelineId")}, {"role", entry.value("role")}});
            } else {
                entries.append(QVariantMap{{"kind", "file"}, {"label", entry.value("label")}, {"path", entry.value("path")}});
            }
        }
        if (entries.size() == 10) {
            break;
        }
    }
    return entries;
}
void Preferences::writeRecent(const QVariantList& entries) {
    m_settings->setValue("recentTimelines", QJsonDocument(QJsonArray::fromVariantList(entries)).toJson(QJsonDocument::Compact));
    m_settings->sync();
    emit recentTimelinesChanged();
}
void Preferences::addRecent(QVariantMap entry) {
    const auto arguments = recentTimelineArguments(entry);
    if (arguments.isEmpty()) {
        return;
    }
    auto entries = recentTimelines();
    entries.removeIf([&arguments](const QVariant& value) { return recentTimelineArguments(value.toMap()) == arguments; });
    entries.prepend(entry);
    while (entries.size() > 10) {
        entries.removeLast();
    }
    writeRecent(entries);
}
void Preferences::addRecentFile(const QString& label, const QString& path) {
    if (path.isEmpty()) {
        return;
    }
    addRecent({{"kind", "file"}, {"label", label}, {"path", QDir::cleanPath(QFileInfo(path).absoluteFilePath())}});
}
void Preferences::addRecentServer(const QString& label, const nt::server::SaveTarget& target) {
    QVariantMap entry{{"kind", "server"}, {"label", label}, {"server", safeServerUrl(target.server)}, {"timelineId", target.timelineId}};
    // The bundled server listens on a new port at every launch, so the entry names it, not its URL.
    const QString bundled = safeServerUrl(nt::server::bundledServerUrl());
    if (!bundled.isEmpty() && entry.value("server").toString() == bundled) {
        entry.insert("bundled", true);
    }
    addRecent(entry);
}
void Preferences::addRecentCloud(const QString& label, const nt::server::CloudSource& cloud) {
    addRecent({{"kind", "cloud"}, {"label", label}, {"server", cloudOrigin(cloud.origin)},
               {"timelineId", cloud.timelineId}, {"role", cloud.role}});
}
void Preferences::clearRecentTimelines() { writeRecent({}); }
QStringList recentTimelineArguments(const QVariantMap& entry) {
    if (entry.value("kind") == "cloud") {
        const QString server = cloudOrigin(QUrl(entry.value("server").toString()));
        const QString id = entry.value("timelineId").toString();
        const QString role = entry.value("role").toString();
        if (server.isEmpty() || id.isEmpty() || !QStringList{"owner", "editor", "viewer"}.contains(role)) return {};
        return {"--cloud-server", server, "--cloud-timeline", id, "--cloud-role", role};
    }
    if (entry.value("kind") == "server") {
        const QString bundled = entry.value("bundled").toBool() ? safeServerUrl(nt::server::bundledServerUrl()) : QString();
        const QString server = bundled.isEmpty() ? safeServerUrl(QUrl(entry.value("server").toString())) : bundled;
        const QString id = entry.value("timelineId").toString();
        return server.isEmpty() || id.isEmpty() ? QStringList() : QStringList{"--server", server, "--timeline", id};
    }
    const QString path = entry.value("path").toString();
    return entry.value("kind") == "file" && QFileInfo(path).isAbsolute() ? QStringList{path} : QStringList();
}
bool interactiveTimelineRun(const QStringList& arguments) { return interactiveSource(arguments).interactive; }
bool recordOpenedTimeline(Preferences& preferences, const QStringList& arguments, bool active, const QString& label,
                          const std::optional<nt::server::SaveTarget>& target,
                          const std::optional<nt::server::CloudSource>& cloud) {
    const auto source = interactiveSource(arguments);
    if (!active || !source.interactive) {
        return false;
    }
    if (cloud) {
        preferences.addRecentCloud(label, *cloud);
        return !cloudOrigin(cloud->origin).isEmpty();
    }
    if (target && !safeServerUrl(target->server).isEmpty() && !target->timelineId.isEmpty()) {
        preferences.addRecentServer(label, *target);
        return true;
    }
    if (source.path.isEmpty() || !QFileInfo(source.path).isFile()) {
        return false;
    }
    preferences.addRecentFile(label, source.path);
    return true;
}
bool Preferences::hasCacheFolder() const { return !cacheFolder().isEmpty(); }
bool Preferences::hasCacheBudget() const { return m_settings->contains("cacheBudgetMb"); }
void applyCachePreferences(const Preferences& preferences) {
    if (preferences.hasCacheFolder() && !qEnvironmentVariableIsSet("NODETOOL_TIMELINE_CACHE_DIR")) {
        qputenv("NODETOOL_TIMELINE_CACHE_DIR", preferences.cacheFolder().toUtf8());
    }
    if (preferences.hasCacheBudget() && !qEnvironmentVariableIsSet("NODETOOL_TIMELINE_CACHE_BUDGET_MB")) {
        qputenv("NODETOOL_TIMELINE_CACHE_BUDGET_MB", QByteArray::number(preferences.cacheBudgetMb()));
    }
}
ShellPreferences::ShellPreferences(QObject* parent) : QObject(parent) {}
void ShellPreferences::setAnchor(QQuickItem* item) {
    if (m_anchor == item) {
        return;
    }
    if (m_anchor) {
        disconnect(m_anchor, nullptr, this, nullptr);
    }
    for (const auto& controller : std::as_const(m_controllers)) {
        if (controller) {
            disconnect(controller, nullptr, this, nullptr);
        }
    }
    m_controllers.clear();
    m_anchor = item;
    if (item) {
        connect(item, &QQuickItem::windowChanged, this, &ShellPreferences::bind);
    }
    QTimer::singleShot(0, this, &ShellPreferences::bind);
    emit anchorChanged();
}
void ShellPreferences::setStore(Preferences* store) {
    if (m_store == store) {
        return;
    }
    if (m_store) {
        disconnect(m_store, nullptr, this, nullptr);
    }
    m_store = store;
    if (store) {
        connect(store, &Preferences::changed, this, &ShellPreferences::bind);
    }
    bind();
    emit storeChanged();
}
void ShellPreferences::setDialogOpen(bool open) {
    if (m_dialogOpen != open) {
        m_dialogOpen = open;
        emit dialogOpenChanged();
    }
}
bool ShellPreferences::eventFilter(QObject* watched, QEvent* event) {
    if (watched == m_window && m_dialogOpen && event->type() == QEvent::KeyPress &&
        static_cast<QKeyEvent*>(event)->key() == Qt::Key_Escape) {
        emit closePreferencesRequested();
        return true;
    }
    return QObject::eventFilter(watched, event);
}
void ShellPreferences::bind() {
    if (!m_anchor || !m_anchor->window() || !m_store) {
        return;
    }
    auto* window = m_anchor->window();
    if (m_window != window) {
        if (m_window) {
            m_window->removeEventFilter(this);
            disconnect(m_window, nullptr, this, nullptr);
        }
        m_window = window;
        window->installEventFilter(this);
        m_recorded = false;
        connect(window, &QWindow::activeChanged, this, &ShellPreferences::recordActiveTimeline);
    }
    recordActiveTimeline();
    const auto controllers = window->contentItem()->findChildren<ClipGestureController*>();
    for (auto* controller : controllers) {
        if (!m_controllers.contains(controller)) {
            const QPointer<ClipGestureController> guard(controller);
            m_controllers.append(guard);
            connect(controller, &ClipGestureController::optionsChanged, this, [this, guard]() {
                if (guard && m_store && m_store->keyboardLayout() != guard->keyboardPreset()) {
                    m_store->setKeyboardLayout(guard->keyboardPreset());
                }
            });
        }
        controller->setKeyboardPreset(m_store->keyboardLayout());
        if (auto* clock = controller->clock()) {
            clock->setScrubAudio(m_store->scrubAudio());
            clock->setKeepShuttlePitch(m_store->shuttleKeepsPitch());
            clock->setStopOnAudioOverload(m_store->stopOnAudioOverload());
            if (!m_clocks.contains(clock)) {
                m_clocks.append(clock);
                // A key or menu toggles the clock; the store keeps it for the next launch.
                connect(clock, &PlaybackClock::scrubAudioChanged, this, [this, clock]() {
                    if (m_store) m_store->setScrubAudio(clock->scrubAudio());
                });
                connect(clock, &PlaybackClock::keepShuttlePitchChanged, this, [this, clock]() {
                    if (m_store) m_store->setShuttleKeepsPitch(clock->keepShuttlePitch());
                });
                connect(clock, &PlaybackClock::stopOnAudioOverloadChanged, this, [this, clock]() {
                    if (m_store) m_store->setStopOnAudioOverload(clock->stopOnAudioOverload());
                });
            }
        }
    }
}
void ShellPreferences::recordActiveTimeline() {
    if (m_recorded || !m_window || !m_window->isActive() || !m_store) {
        return;
    }
    for (auto* item = m_anchor.data(); item; item = item->parentItem()) {
        const auto timeline = item->property("timeline");
        if (auto* model = qobject_cast<TimelineModel*>(timeline.value<QObject*>())) {
            m_recorded = recordOpenedTimeline(*m_store, QCoreApplication::arguments(), true, model->name(), nt::server::serverSaveTarget(),
                                              nt::server::cloudTimelineSource());
            return;
        }
    }
}
void ShellPreferences::restoreEditorFocus() {
    for (auto* item = m_anchor.data(); item; item = item->parentItem()) {
        if (item->property("timeline").isValid()) {
            item->forceActiveFocus();
            return;
        }
    }
}
}
