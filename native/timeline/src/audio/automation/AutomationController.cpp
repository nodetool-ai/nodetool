#include <cmath>
#include "AutomationController.h"
#include <QMetaMethod>
#include "audio/NodeJson.h"
#include "model/DocumentFields.h"
#include "Automation.h"
#include "AutomationRecorder.h"
#include <QUuid>
#include <algorithm>

namespace {
QString trackInstrumentPluginName(const nt::schema::TimelineTrack& track) {
    if (!track.instrument) {
        return track.extras.value(u"instrument").toObject().value(u"plugin").toObject().value(u"name").toString();
    }
    if (const auto* vst = std::get_if<nt::schema::VstMidiInstrument>(&track.instrument->get())) {
        return vst->plugin ? vst->plugin->get().nameOr()
                           : vst->extras.value(u"plugin").toObject().value(u"name").toString();
    }
    if (const auto* raw = std::get_if<QJsonValue>(&track.instrument->get())) {
        return raw->toObject().value(u"plugin").toObject().value(u"name").toString();
    }
    return {};
}

QString trackInstrumentLabel(const QString& trackType, const QString& instType, const QString& pluginName) {
    if (trackType != u"midi") { return {}; }
    if (instType == u"vst") { return pluginName.isEmpty() ? QStringLiteral("VST3 Instrument") : pluginName; }
    const QString effective = instType.isEmpty() ? QStringLiteral("subtractive") : instType;
    if (effective == u"subtractive") { return QStringLiteral("Synth"); }
    if (effective == u"wavetable") { return QStringLiteral("WT-1 Wavetable"); }
    if (effective == u"bass") { return QStringLiteral("BL-1 Bass"); }
    if (effective == u"drum") { return QStringLiteral("DR-1 Drums"); }
    if (effective == u"sampler") { return QStringLiteral("Sampler"); }
    return QStringLiteral("Instrument");
}

QString effectPluginName(const nt::schema::TrackEffect& effect) {
    if (const auto* vst = std::get_if<nt::schema::TrackVstEffect>(&effect)) {
        return vst->plugin ? vst->plugin->get().nameOr()
                           : vst->extras.value(u"plugin").toObject().value(u"name").toString();
    }
    if (const auto* raw = std::get_if<QJsonValue>(&effect)) {
        return raw->toObject().value(u"plugin").toObject().value(u"name").toString();
    }
    return {};
}

QList<MixerEffectRow> buildEffectRows(const nt::schema::List<nt::schema::TrackEffect>& effects, bool& anyEnabled) {
    QList<MixerEffectRow> rows;
    rows.reserve(static_cast<qsizetype>(effects.size()));
    for (const auto& effect : effects) {
        const auto info = nt::audio::nodejson::effectRead(effect);
        if (info.enabled) { anyEnabled = true; }
        rows.append(MixerEffectRow(info.id, info.type, info.kind, info.enabled, effectPluginName(effect)));
    }
    return rows;
}
}  // namespace

MixerChannelRow MixerChannelRow::fromTrack(const nt::schema::TimelineTrack& track) {
    MixerChannelRow row;
    row.m_id = track.idOr();
    row.m_name = track.nameOr();
    row.m_type = track.typeOr();
    row.m_color = track.extras.value(u"color").toString();
    row.m_volumeDb = track.volumeDbOr(0.0);
    row.m_pan = track.panOr(0.0);
    row.m_muted = track.mutedOr(false);
    row.m_solo = track.soloOr(false);
    row.m_locked = track.lockedOr(false);
    row.m_automationMode = track.automationModeOr(QStringLiteral("read"));
    row.m_hasAutomation = !nt::audio::nodejson::automationLanes(track).empty();
    const QString instType = nt::audio::nodejson::instrumentType(track);
    const QString pluginName = trackInstrumentPluginName(track);
    row.m_instrument = MixerInstrumentRow(instType, pluginName);
    row.m_instrumentLabel = trackInstrumentLabel(row.m_type, instType, pluginName);
    row.m_effects = buildEffectRows(nt::audio::nodejson::trackEffects(track), row.m_hasEnabledEffects);
    return row;
}

MixerChannelRow MixerChannelRow::fromMaster(const nt::schema::Document& doc) {
    MixerChannelRow row;
    if (doc.master) {
        const auto& m = doc.master->get();
        row.m_volumeDb = m.volumeDbOr(0.0);
        row.m_pan = m.panOr(0.0);
        row.m_muted = m.extras.value(u"muted").toBool(false);
        row.m_solo = m.extras.value(u"solo").toBool(false);
        row.m_automationMode = m.extras.value(u"automationMode").toString(QStringLiteral("read"));
        row.m_hasAutomation = !m.extras.value(u"automation").toArray().isEmpty();
        if (m.effects) {
            row.m_effects = buildEffectRows(*m.effects, row.m_hasEnabledEffects);
        }
    } else {
        const auto m = doc.extras.value(u"master").toObject();
        row.m_volumeDb = m.value(u"volumeDb").toDouble(0.0);
        row.m_pan = m.value(u"pan").toDouble(0.0);
        row.m_muted = m.value(u"muted").toBool(false);
        row.m_solo = m.value(u"solo").toBool(false);
        row.m_automationMode = m.value(u"automationMode").toString(QStringLiteral("read"));
        row.m_hasAutomation = !m.value(u"automation").toArray().isEmpty();
        const auto effects = m.value(u"effects").toArray();
        row.m_effects.reserve(effects.size());
        for (const auto& val : effects) {
            const auto o = val.toObject();
            const bool en = o.value(u"enabled").toBool(false);
            if (en) { row.m_hasEnabledEffects = true; }
            row.m_effects.append(MixerEffectRow(o.value(u"id").toString(), o.value(u"type").toString(),
                                                o.value(u"kind").toString(), en,
                                                o.value(u"plugin").toObject().value(u"name").toString()));
        }
    }
    return row;
}

AutomationController::AutomationController(QObject* parent) : QObject(parent) {
    connect(this,&AutomationController::changed,this,&AutomationController::refresh);
}
AutomationController::~AutomationController() { cancelDevices(); }
void AutomationController::cancelDevices() {
    const auto devices=previewDevices_;
    for (const auto& device:devices) { cancelDevice(device); }
    if (timeline_) {
        for (const auto& param:previewMixerParams_) { timeline_->setMixerOverride(trackId,param,std::nullopt,master); }
    }
    previewMixerParams_.clear();
    syncExternalEditConnection();
}
void AutomationController::syncExternalEditConnection() {
    const bool wanted = timeline_ && (!previewDevices_.isEmpty() || !previewMixerParams_.isEmpty());
    if (wanted && !externalEditConnection_) {
        externalEditConnection_ = connect(timeline_, &TimelineModel::externalEdit, this, [this] {
            cancelDevices();
            if (timeline_) { seenExternalEdit_ = timeline_->externalEditGeneration(); }
            ++gestureGeneration_;
        });
    } else if (!wanted && externalEditConnection_) {
        disconnect(externalEditConnection_);
        externalEditConnection_ = {};
    }
}
void AutomationController::previewDevice(const QString& deviceId,const QJsonObject& patch) {
    if (!timeline_ || timeline_->readOnly()) { return; }
    const auto* track=timeline_->timeline().findTrack(trackId.toStdString());
    if (!master && (!track || track->locked)) { return; }
    previewDevices_.insert(deviceId);
    syncExternalEditConnection();
    auto* recorder=timeline_->automationRecorder();
    if (!master && recorder->consumes(trackId)) {
        const auto values=patch.contains("params") ? patch["params"].toObject() : patch;
        for (auto it=values.begin();it!=values.end();++it) {
            if (it.value().isDouble()) {
                const auto key=deviceId+QChar(0x1f)+it.key();
                recordingDeviceParams_[deviceId].insert(key);
                recorder->record(trackId,key,it.value().toDouble());
            }
        }
        return;
    }
    timeline_->setDeviceOverride(master ? QString{} : trackId,deviceId,patch);
}
void AutomationController::cancelDevice(const QString& deviceId) {
    const auto recorded=recordingDeviceParams_.take(deviceId);
    if (timeline_) {
        for (const auto& key:recorded) { timeline_->automationRecorder()->gestureCancel(trackId,key); }
    }
    if (timeline_ && previewDevices_.remove(deviceId)) { timeline_->setDeviceOverride(master ? QString{} : trackId,deviceId,{}); }
}
void AutomationController::commitDevice(const QString& deviceId,const QJsonObject& patch,const QString& action,QJsonObject payload) {
    if (!timeline_ || timeline_->readOnly()) { cancelDevice(deviceId); return; }
    auto* recorder=timeline_->automationRecorder();
    const auto values=patch.contains("params") ? patch["params"].toObject() : patch;
    if (!master && recorder->consumes(trackId)) {
        previewDevices_.remove(deviceId);
        for (auto it=values.begin();it!=values.end();++it) {
            if (!it.value().isDouble()) { continue; }
            const auto key=deviceId+QChar(0x1f)+it.key();
            recordingDeviceParams_[deviceId].insert(key);
            recorder->record(trackId,key,it.value().toDouble());
        }
        for (const auto& key:recordingDeviceParams_.take(deviceId)) { recorder->gestureEnd(trackId,key); }
        return;
    }
    const auto snapshot=timeline_->snapshot();
    const auto* track=snapshot->findTrack(trackId.toStdString());
    // The lanes and the mode of the channel. The master channel keeps both as unknown keys.
    std::vector<nt::schema::AutomationLane> lanes;
    bool off=false;
    if (master) {
        const auto& document=snapshot->document();
        const QJsonObject extras=document.master ? document.master->get().extras : document.extras.value(u"master").toObject();
        off=extras.value(u"automationMode").toString()==u"off";
        for (const auto& value:extras.value(u"automation").toArray()) { lanes.push_back(nt::schema::AutomationLane::fromJson(value.toObject())); }
    } else if (track) {
        off=track->node.get().automationModeOr()==u"off";
        for (const auto& lane:nt::audio::nodejson::automationLanes(track->node.get())) { lanes.push_back(lane); }
    }
    bool changed=false, driven=false;
    const auto& parameters=master ? snapshot->masterDeviceParameters : track ? track->deviceParameters : snapshot->masterDeviceParameters;
    for (const auto& p:parameters) {
        const auto name=QString::fromStdString(p.name);
        if (p.deviceId==deviceId.toStdString() && values[name].isDouble() && values[name].toDouble()!=p.base) { changed=true; }
    }
    if (!off) {
        for (const auto& lane:lanes) {
            const auto target=nt::audio::nodejson::laneTarget(lane);
            if (nt::audio::nodejson::laneEnabled(lane) && target.kind==u"device" && target.deviceId==deviceId && values.contains(target.param)) { driven=true; }
        }
    }
    if (previewDevices_.remove(deviceId)) { timeline_->setDeviceOverride(master ? QString{} : trackId,deviceId,changed && !driven ? patch : QJsonObject{},changed && !driven); }
    if (!master) { payload["trackId"]=trackId; }
    if (!timeline_->applyEdit(action,payload)) { timeline_->setDeviceOverride(master ? QString{} : trackId,deviceId,{}); }
}
void AutomationController::connectNotify(const QMetaMethod& signal) {
    if (signal == QMetaMethod::fromSignal(&AutomationController::tracksChanged) && !m_tracksConnected) {
        m_tracksConnected = true;
        syncTrackConnection();
        refreshTracks();
    }
}
void AutomationController::syncTrackConnection() {
    disconnect(trackChangedConnection_);
    disconnect(trackPreviewedConnection_);
    trackChangedConnection_ = {};
    trackPreviewedConnection_ = {};
    if (!timeline_) { return; }
    const bool needsList = master || m_channelsUsed || m_tracksConnected || trackId.isEmpty();
    auto* notifier = needsList ? timeline_->trackListNotifier() : timeline_->trackNotifier(trackId);
    trackChangedConnection_ = connect(notifier, &ChangeKeyNotifier::changed, this, &AutomationController::refresh);
    trackPreviewedConnection_ = connect(notifier, &ChangeKeyNotifier::previewed, this, &AutomationController::refresh);
}
void AutomationController::refresh() {
    bool channelDidChange = (cachedTrackId_ != trackId || cachedMaster_ != master);
    cachedTrackId_ = trackId;
    cachedMaster_ = master;
    if (!timeline_ || !timeline_->root()) {
        if (trackNode_ || masterNode_ || !masterExtras_.isEmpty() || hasMasterChannel_) {
            trackNode_.reset();
            masterNode_.reset();
            masterExtras_ = {};
            hasMasterChannel_ = false;
            channelDidChange = true;
        }
    } else if (master) {
        const auto& doc = *timeline_->root();
        const bool sameNode = doc.master && masterNode_ && &doc.master->get() == &masterNode_->get();
        const bool sameExtras = !doc.master && !masterNode_ && hasMasterChannel_ &&
            doc.extras.value(u"master").toObject() == masterExtras_;
        if (!sameNode && !sameExtras) {
            trackNode_.reset();
            masterNode_ = doc.master;
            masterExtras_ = doc.master ? QJsonObject{} : doc.extras.value(u"master").toObject();
            hasMasterChannel_ = true;
            channelDidChange = true;
        }
    } else {
        const auto* track = timeline_->timeline().findTrack(trackId.toStdString());
        if (track) {
            if (!trackNode_ || &trackNode_->get() != &track->node.get() || hasMasterChannel_) {
                trackNode_ = track->node;
                masterNode_.reset();
                masterExtras_ = {};
                hasMasterChannel_ = false;
                channelDidChange = true;
            }
        } else if (trackNode_ || hasMasterChannel_) {
            trackNode_.reset();
            masterNode_.reset();
            masterExtras_ = {};
            hasMasterChannel_ = false;
            channelDidChange = true;
        }
    }
    if (channelDidChange) {
        channelMapCache_.reset();
        channelRowCache_.reset();
        emit channelChanged();
    }
    refreshTracks();
}
// The track list feeds the mixer channels and tracksChanged. Most controllers serve one
// track header and use neither, so they skip the list: a track edit reaches every
// controller, and the list work per controller was the largest cost of that edit.
void AutomationController::refreshTracks() {
    if (!m_channelsUsed && !m_tracksConnected && !isSignalConnected(QMetaMethod::fromSignal(&AutomationController::tracksChanged))) { return; }
    if (!timeline_ || !timeline_->root()) {
        if (hasTracksState_) {
            hasTracksState_ = false;
            tracksState_ = {};
            m_channels.apply(tracksState_);
            emit tracksChanged();
        }
        return;
    }
    const auto& next = timeline_->root()->tracks;
    if (!hasTracksState_ || next.identity() != tracksState_.identity()) {
        hasTracksState_ = true;
        tracksState_ = next;
        m_channels.apply(tracksState_);
        emit tracksChanged();
    }
}
MixerChannelModel* AutomationController::channels() {
    if (!m_channelsUsed) {
        m_channelsUsed = true;
        syncTrackConnection();
        refreshTracks();
    }
    return &m_channels;
}
void AutomationController::setTimeline(TimelineModel* timeline) {
    if (timeline_ == timeline) { return; }
    cancelDevices();
    if (timeline_) {
        disconnect(timeline_, nullptr, this, nullptr);
    }
    disconnect(trackChangedConnection_);
    disconnect(trackPreviewedConnection_);
    trackChangedConnection_ = {};
    trackPreviewedConnection_ = {};
    if (history_) { disconnect(history_, nullptr, this, nullptr); }
    externalEditConnection_ = {};
    timeline_ = timeline;
    history_ = timeline ? timeline->undoStack() : nullptr;
    seenExternalEdit_ = timeline ? timeline->externalEditGeneration() : 0;
    ++gestureGeneration_;
    if (timeline_) {
        const QPointer<AutomationController> self(this);
        connect(timeline_, &TimelineModel::documentReplaced, this, [self] { if (self) { self->cancelDevices(); ++self->gestureGeneration_; } });
        connect(timeline_, &QObject::destroyed, this, [self] {
            if (!self) { return; }
            self->history_ = nullptr;
            self->externalEditConnection_ = {};
            self->trackChangedConnection_ = {};
            self->trackPreviewedConnection_ = {};
            ++self->gestureGeneration_;
            emit self->changed();
        });
        syncTrackConnection();
    }
    emit changed();
}
void AutomationController::setTrackId(const QString& value) {
    if (trackId == value) { return; }
    cancelDevices();
    trackId = value;
    ++gestureGeneration_;
    syncTrackConnection();
    emit changed();
}
void AutomationController::setMaster(bool value) {
    if (master == value) { return; }
    cancelDevices();
    master = value;
    ++gestureGeneration_;
    syncTrackConnection();
    emit changed();
}
quint64 AutomationController::gestureGeneration() {
    // C++ callers can also assign the public channel fields directly.
    if (gestureTrackId_ != trackId || gestureMaster_ != master) {
        gestureTrackId_ = trackId;
        gestureMaster_ = master;
        ++gestureGeneration_;
    }
    // An edit that the editor did not push (undo, redo, a sync, a preview)
    // makes every earlier gesture token stale.
    if (timeline_ && timeline_->externalEditGeneration() != seenExternalEdit_) {
        seenExternalEdit_ = timeline_->externalEditGeneration();
        ++gestureGeneration_;
    }
    return gestureGeneration_;
}
void AutomationController::setGesturePoints(const QString& laneId, const QJsonArray& points, quint64 token) {
    if (!timeline_ || token != gestureGeneration()) { return; }
    setPoints(laneId, points, generation());
}
void AutomationController::createWithGesturePoints(const QJsonObject& target, const QJsonArray& points, quint64 token) {
    if (!timeline_ || token != gestureGeneration()) { return; }
    createWithPoints(target, points, generation());
}
QVariantMap AutomationController::channel() const {
    if (!timeline_ || !timeline_->root()) { return {}; }
    if (cachedTrackId_ != trackId || cachedMaster_ != master) {
        // Direct member write from C++ test without setter: read live without mutating cache.
        if (master) { return nt::doc::masterJson(*timeline_->root()).toVariantMap(); }
        const auto* track = timeline_->timeline().findTrack(trackId.toStdString());
        return track ? track->node.get().toJson().toVariantMap() : QVariantMap{};  // json-boundary: QML property channel
    }
    if (!channelMapCache_) {
        if (master) {
            channelMapCache_ = nt::doc::masterJson(*timeline_->root()).toVariantMap();
        } else if (trackNode_) {
            channelMapCache_ = trackNode_->get().toJson().toVariantMap();  // json-boundary: QML property channel
        } else {
            channelMapCache_ = QVariantMap{};
        }
    }
    return *channelMapCache_;
}
MixerChannelRow AutomationController::channelRow() const {
    if (!timeline_ || !timeline_->root()) { return {}; }
    if (cachedTrackId_ != trackId || cachedMaster_ != master) {
        if (master) { return MixerChannelRow::fromMaster(*timeline_->root()); }
        const auto* track = timeline_->timeline().findTrack(trackId.toStdString());
        return track ? MixerChannelRow::fromTrack(track->node.get()) : MixerChannelRow{};
    }
    if (!channelRowCache_) {
        if (master) {
            channelRowCache_ = MixerChannelRow::fromMaster(*timeline_->root());
        } else if (trackNode_) {
            channelRowCache_ = MixerChannelRow::fromTrack(trackNode_->get());
        } else {
            channelRowCache_ = MixerChannelRow{};
        }
    }
    return *channelRowCache_;
}
bool AutomationController::hasChannel() const {
    if (!timeline_ || !timeline_->root()) { return false; }
    if (master) { return true; }
    if (cachedTrackId_ == trackId && cachedMaster_ == master) { return trackNode_.has_value(); }
    return timeline_->timeline().findTrack(trackId.toStdString()) != nullptr;
}
QVariantList AutomationController::tracks() const {
    if (!timeline_ || !timeline_->root()) { return {}; }
    QVariantList result;
    result.reserve(static_cast<qsizetype>(timeline_->root()->tracks.size()));
    for (const auto& box : timeline_->root()->tracks) {
        result.append(box->toJson().toVariantMap());  // json-boundary: QML property tracks
    }
    return result;
}
bool AutomationController::hasLane(const QString& laneId) const {
    if (!timeline_ || !timeline_->root() || master) { return false; }
    const nt::schema::TimelineTrack* track = (cachedTrackId_ == trackId && !cachedMaster_ && trackNode_)
        ? &trackNode_->get()
        : timeline_->findSchemaTrack(trackId);
    if (!track) { return false; }
    for (const auto& lane : nt::audio::nodejson::automationLanes(*track)) {
        if (lane.idOr() == laneId) { return true; }
    }
    return false;
}
QVariant AutomationController::call(const QString& name, const QJsonArray& args) const {
    if (name==u"moveAutomationPoint") { ++pointMoveCalls_; }
    return nt::automation::call(name, args).toVariant();
}
QString AutomationController::newId() const { return QUuid::createUuid().toString(QUuid::Id128); }
quint64 AutomationController::generation() const { return timeline_ ? timeline_->documentGeneration() : 0; }
void AutomationController::edit(const QString& action, QJsonObject payload) {
    if (!timeline_) { return; }
    if (!master) { payload["trackId"] = trackId; }
    timeline_->applyEdit(action, payload);
}
void AutomationController::previewMixer(const QString& param, double value) {
    if (!timeline_ || (master && param!="volumeDb")) { return; }
    if (std::isnan(value)) { previewMixerParams_.remove(param); timeline_->setMixerOverride(trackId,param,std::nullopt,master); return; }
    if (timeline_->readOnly() || !std::isfinite(value) || (param!="volumeDb" && param!="pan")) { return; }
    previewMixerParams_.insert(param);
    syncExternalEditConnection();
    timeline_->setMixerOverride(trackId,param,std::clamp(value,param=="pan" ? -1. : -120.,param=="pan" ? 1. : 24.),master);
}
void AutomationController::commitMixer(const QString& param,double value) {
    if (!timeline_ || timeline_->readOnly() || !std::isfinite(value) || (param!="volumeDb" && param!="pan")) {
        previewMixer(param,std::numeric_limits<double>::quiet_NaN());
        return;
    }
    value=std::clamp(value,param=="pan" ? -1. : -120.,param=="pan" ? 1. : 24.);
    // Publish before edit observers can compile a plan containing the committed value.
    previewMixerParams_.remove(param);
    timeline_->holdMixerOverride(trackId,param,value,master);
    QJsonObject payload{{param=="pan" ? "pan" : "db",value}};
    if (!master) { payload.insert("trackId",trackId); }
    const bool written=timeline_->applyEdit(master ? (param=="pan" ? "setMasterPan" : "setMasterVolume") : param=="pan" ? "setTrackPan" : "setTrackVolume",payload);
    if (!written) { previewMixer(param,std::numeric_limits<double>::quiet_NaN()); }
}
void AutomationController::setPoints(const QString& laneId, const QJsonArray& points, quint64 generation) {
    if (!timeline_ || generation != this->generation()) { return; }
    patchLane(laneId, {{"points", points}});
}
void AutomationController::addLane(const QJsonObject& target) {
    const auto track = QJsonObject::fromVariantMap(channel());
    if (!nt::automation::trackAcceptsAutomationTarget(track, target)) { return; }
    auto lanes = track["automation"].toArray();
    for (const auto& lane : lanes) {
        if (nt::automation::automationTargetKey(lane.toObject()["target"].toObject()) == nt::automation::automationTargetKey(target)) { return; }
    }
    lanes.append(QJsonObject{{"id",newId()},{"target",target},{"points",QJsonArray{}}});
    edit("setTrackAutomation", {{"automation",lanes}});
}
void AutomationController::patchLane(const QString& laneId, const QJsonObject& patch, bool remove) {
    QJsonArray lanes;
    for (const auto& value : QJsonObject::fromVariantMap(channel())["automation"].toArray()) {
        auto lane = value.toObject();
        if (lane["id"] == laneId) {
            if (remove) { continue; }
            for (auto it = patch.begin(); it != patch.end(); ++it) { lane[it.key()] = it.value(); }
        }
        lanes.append(lane);
    }
    edit("setTrackAutomation", {{"automation",lanes}});
}

#include "MeterReadings.h"
bool AutomationMeters::hasSignal() const { return nt::automation::metersHaveSignal(); }

const std::array<float,2>& AutomationMeters::read(const QString& channelId) const {
    constexpr qint64 kFrameMs = 16;
    const qint64 now=clock_.elapsed();
    if (now-lastPrunedMs_>=kFrameMs) {
        for (auto i=readings_.begin();i!=readings_.end();) {
            if (!nt::automation::hasMeter(i.key().toStdString())) { i=readings_.erase(i); } else { ++i; }
        }
        lastPrunedMs_=now;
    }
    if (!nt::automation::hasMeter(channelId.toStdString())) {
        readings_.remove(channelId);
        static const std::array<float,2> empty{};
        return empty;
    }
    Reading& last=readings_[channelId];
    if (now - last.atMs >= kFrameMs) {
        const auto peaks=nt::automation::takeMeter(channelId.toStdString());
        last.peaks = {peaks[0],peaks[1]};
        last.atMs = now;
    }
    return last.peaks;
}

double AutomationMeters::peak(const QString& channelId, int channel) const {
    return read(channelId)[channel==1 ? 1 : 0];
}

QVariantList AutomationMeters::take(const QString& channelId) const {
    const auto& frame=read(channelId);
    return {frame[0],frame[1]};
}

bool AutomationController::clipNameAt(double timeMs, double minimumDurationMs) const {
    if (!timeline_) { return false; }
    const auto id=trackId.toStdString();
    for (const auto& clip : timeline_->timeline().clips) {
        if (clip.trackId==id && clip.startMs<=timeMs && clip.startMs+std::max(clip.durationMs,minimumDurationMs)>=timeMs) { return true; }
    }
    return false;
}
void AutomationController::createWithPoints(const QJsonObject& target, const QJsonArray& points, quint64 generation) {
    if (!timeline_ || generation!=this->generation()) { return; }
    const auto t=QJsonObject::fromVariantMap(channel());
    if (!nt::automation::trackAcceptsAutomationTarget(t,target)) { return; }
    auto lanes=t["automation"].toArray();
    for (const auto& v : lanes) { if (nt::automation::automationTargetKey(v.toObject()["target"].toObject())==nt::automation::automationTargetKey(target)) { return; } }
    lanes.append(QJsonObject{{"id",newId()},{"target",target},{"points",points}});
    edit("setTrackAutomation",{{"automation",lanes}});
}

#include "scene/Animation.h"
void AutomationReadout::setTimeline(TimelineModel* next) {
    if (timeline_==next) { return; }
    if (timeline_) { disconnect(timeline_,nullptr,this,nullptr); }
    timeline_=next;
    if (timeline_) {
        connect(timeline_,&TimelineModel::mixerOverrideChanged,this,&AutomationReadout::overrideChanged);
    }
    connectTrack();
    compile(); emit sourceChanged();
}
void AutomationReadout::connectTrack() {
    disconnect(trackChanged_);
    disconnect(trackPreviewed_);
    trackChanged_ = {};
    trackPreviewed_ = {};
    if (!timeline_) { return; }
    // A settled or previewed edit of this track, or a document replacement.
    auto* notifier = timeline_->trackNotifier(trackId_);
    trackChanged_ = connect(notifier, &ChangeKeyNotifier::changed, this, &AutomationReadout::compile);
    trackPreviewed_ = connect(notifier, &ChangeKeyNotifier::previewed, this, &AutomationReadout::compile);
}
void AutomationReadout::setClock(PlaybackClock* next) {
    if (clock_==next) { return; }
    if (clock_) { disconnect(clock_,nullptr,this,nullptr); }
    clock_=next;
    if (clock_) { connect(clock_,&PlaybackClock::timeChanged,this,&AutomationReadout::update); }
    update(); emit sourceChanged();
}
void AutomationReadout::setTrackId(const QString& next) { if (trackId_!=next) { trackId_=next; trackNode_.reset(); connectTrack(); compile(); emit sourceChanged(); } }
void AutomationReadout::setTarget(const QJsonObject& next) { if (target_!=next) { target_=next; trackNode_.reset(); compile(); emit sourceChanged(); } }
void AutomationReadout::compile() {
    const auto* track=timeline_ ? timeline_->timeline().findTrack(trackId_.toStdString()) : nullptr;
    if (track && trackNode_ && *trackNode_==track->node) { update(); return; }
    trackNode_=track ? std::optional(track->node) : std::nullopt;
    points_.clear(); base_=0;
    if (!track) { update(); return; }
    const auto& node=track->node.get();
    const auto kind=target_["kind"].toString(), param=target_["param"].toString();
    if (kind=="mixer") { base_=param==u"volumeDb" ? node.volumeDbOr() : param==u"pan" ? node.panOr() : node.extras.value(param).toDouble(); }
    else if (kind=="device" && target_["deviceId"]=="instrument") {
        // json-boundary: instrumentAutomationSpecs takes the instrument JSON
        for (const auto& item:nt::automation::instrumentAutomationSpecs(nt::audio::nodejson::instrumentJson(node))) {
            const auto spec=item.toObject();
            if (spec["target"].toObject()["param"]==param) { base_=spec["value"].toDouble(); break; }
        }
    } else if (kind=="device") {
        for (const auto& effect : nt::audio::nodejson::trackEffects(node)) {
            const auto info=nt::audio::nodejson::effectIdType(effect);
            if (info.id!=target_["deviceId"].toString()) { continue; }
            // json-boundary: the parameter name is a runtime key into a per-type effect object
            const auto e=nt::schema::toJson_TrackEffect(effect).toObject();
            base_=e[param].toDouble(nt::automation::trackEffectDefaults(info.type)[param].toDouble());
        }
    } else {
        const auto property=target_["property"].toString();
        base_=(property=="opacity" || property=="scale" || property=="contrast" || property=="saturation") ? 1 : 0;
    }
    if (node.automationModeOr()!="off") {
        for (const auto& lane : nt::audio::nodejson::automationLanes(node)) {
            if (!nt::audio::nodejson::laneEnabled(lane)) { continue; }
            const auto laneTarget=nt::audio::nodejson::laneTarget(lane);
            // json-boundary: automationTargetKey takes the target JSON
            if (nt::automation::automationTargetKey(nt::schema::toJson_AutomationTarget(lane.target).toObject())!=nt::automation::automationTargetKey(target_)) { continue; }
            for (const auto& p : lane.points) {
                points_.push_back({p.timeMsOr(),p.valueOr(),p.easing.value_or(p.extras.value(u"easing").toString(QStringLiteral("linear"))).toStdString()});
            }
            break;
        }
    }
    update();
}
void AutomationReadout::update() {
    double next=base_;
    const auto live=timeline_ && target_["kind"]=="mixer" ? timeline_->mixerOverrideValue(trackId_,target_["param"].toString()) : std::nullopt;
    if (live) { next=*live; }
    else if (!points_.empty()) {
        const double time=clock_ ? clock_->currentTimeMs() : 0;
        const auto b=std::lower_bound(points_.begin(),points_.end(),time,[](const Point& p,double t) { return p.time<t; });
        if (time<=points_.front().time) { next=points_.front().value; }
        else if (time>=points_.back().time || b==points_.end()) { next=points_.back().value; }
        else { const auto& a=*(b-1); next=a.value+(b->value-a.value)*nt::scene::ease(b->easing,(time-a.time)/(b->time-a.time)); }
    }
    if (next!=value_) { value_=next; emit valueChanged(); }
}
void AutomationReadout::overrideChanged(const QString& trackId, const QString& param) {
    if (trackId==trackId_ && target_["kind"]=="mixer" && target_["param"]==param) { update(); }
}

double AutomationController::laneValueAt(const QString& laneId, double timeMs, double fallback) const {
    if (!timeline_ || !timeline_->root()) { return fallback; }
    if (master) {
        const auto m = nt::doc::masterJson(*timeline_->root());
        for (const auto& value : m.value(u"automation").toArray()) {
            const auto lane = value.toObject();
            if (lane.value(u"id") == laneId) { return nt::automation::automationValueAt(lane.value(u"points").toArray(), timeMs, fallback); }
        }
        return fallback;
    }
    const nt::schema::TimelineTrack* track = (cachedTrackId_ == trackId && !cachedMaster_ && trackNode_)
        ? &trackNode_->get()
        : timeline_->findSchemaTrack(trackId);
    if (!track) { return fallback; }
    for (const auto& lane : nt::audio::nodejson::automationLanes(*track)) {
        if (lane.idOr() == laneId) {
            return nt::automation::automationValueAt(nt::audio::nodejson::lanePointsJson(lane), timeMs, fallback);
        }
    }
    return fallback;
}

QJsonArray AutomationParameters::instrumentTargets(const QJsonObject& instrument) const { return nt::automation::instrumentAutomationSpecs(instrument); }
QJsonObject AutomationParameters::effectDefaults(const QString& type) const { return nt::automation::trackEffectDefaults(type); }

void MixerChannelModel::apply(const nt::schema::Rows<nt::schema::TimelineTrack>& tracks) {
    QStringList next;
    for (const auto& box : tracks) {
        const auto type = box->typeOr();
        if (type == u"audio" || type == u"midi") { next.append(box->idOr()); }
    }
    if (next==m_ids) { return; }
    const QSet<QString> wanted(next.begin(),next.end());
    for (int i=static_cast<int>(m_ids.size())-1; i>=0;) {
        if (wanted.contains(m_ids[i])) { --i; continue; }
        int first=i;
        while (first>0 && !wanted.contains(m_ids[first-1])) { --first; }
        beginRemoveRows({},first,i); m_ids.remove(first,i-first+1); endRemoveRows(); i=first-1;
    }
    QSet<QString> existing(m_ids.begin(),m_ids.end());
    QStringList added;
    for (const auto& id : next) { if (!existing.contains(id)) { added.append(id); } }
    if (!added.isEmpty()) {
        const int start=static_cast<int>(m_ids.size());
        beginInsertRows({},start,start+static_cast<int>(added.size())-1);
        m_ids.append(added); endInsertRows();
    }
    if (m_ids==next) { return; }
    // Qt Quick preserves the viewport and delegates for row moves.
    for (int i=0;i<next.size();++i) {
        if (m_ids[i]==next[i]) { continue; }
        const int from=static_cast<int>(m_ids.indexOf(next[i],i+1));
        int count=1;
        while (from+count<m_ids.size() && i+count<next.size() && m_ids[from+count]==next[i+count]) { ++count; }
        beginMoveRows({},from,from+count-1,{},i);
        std::rotate(m_ids.begin()+i,m_ids.begin()+from,m_ids.begin()+from+count);
        endMoveRows();
        i+=count-1;
    }
}
