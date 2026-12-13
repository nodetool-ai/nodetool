#include "server/blockout/BlockoutSets.h"

#include "assets/ClipMediaResolver.h"
#include "edit/ClipGestureController.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"

#include <nodetool/session/session.h>

#include <QJsonArray>
#include <QJsonDocument>

#include <cmath>

namespace nt::server {
namespace {

// The dynamic property a timeline names its BlockoutSets in.
constexpr const char* kInstanceProperty = "_ntBlockoutSets";

// The name a new set gets: the web's English string for the add-clip entry.
const QString kSetName = QStringLiteral("Blockout set");

}  // namespace

BlockoutSets::BlockoutSets(QObject* parent) : QObject(parent), m_receiver(nodetool::qt::Receiver::create(this)) {}

BlockoutSets::~BlockoutSets() {
    if (m_timeline && forTimeline(m_timeline) == this) m_timeline->setProperty(kInstanceProperty, QVariant());
}

BlockoutSets* BlockoutSets::forTimeline(const TimelineModel* timeline) {
    if (!timeline) return nullptr;
    return qobject_cast<BlockoutSets*>(timeline->property(kInstanceProperty).value<QObject*>());
}

void BlockoutSets::setTimeline(TimelineModel* timeline) {
    if (m_timeline == timeline) return;
    if (m_timeline) {
        disconnect(m_timeline, nullptr, this, nullptr);
        if (forTimeline(m_timeline) == this) m_timeline->setProperty(kInstanceProperty, QVariant());
    }
    m_timeline = timeline;
    if (timeline) {
        timeline->setProperty(kInstanceProperty, QVariant::fromValue<QObject*>(this));
        connect(timeline, &TimelineModel::timelineIdChanged, this, &BlockoutSets::changed);
        connect(timeline, &TimelineModel::readOnlyChanged, this, &BlockoutSets::changed);
    }
    emit timelineChanged();
    emit changed();
}

QString BlockoutSets::timelineId() const {
    return m_timeline ? m_timeline->timeline().document().idOr() : QString();
}

bool BlockoutSets::available() const {
    if (!m_timeline || m_timeline->readOnly() || !m_timeline->sourcePath().isEmpty() || timelineId().isEmpty()) return false;
    const auto host = activeTimelineHost();
    return host && !host->isLocal() && host->session() != nullptr;
}

void BlockoutSets::clearError() {
    if (m_error.isEmpty()) return;
    m_error.clear();
    emit changed();
}

void BlockoutSets::fail(const QString& message) {
    m_error = message;
    emit changed();
}

bool BlockoutSets::addSet(const QString& trackId, double startMs, ClipGestureController* gestures) {
    if (m_busy) return false;
    if (!available()) {
        fail(QStringLiteral("Blockout sets need a timeline stored on a NodeTool server."));
        return false;
    }
    const nt::schema::TimelineTrack* track = nullptr;
    for (const auto& box : m_timeline->timeline().document().tracks) {
        if (box->idOr() == trackId) track = &box.get();
    }
    if (!track || track->lockedOr() || (track->typeOr() != u"video" && track->typeOr() != u"overlay") ||
        !std::isfinite(startMs) || startMs < 0) {
        return false;
    }
    QPointer<ClipGestureController> select(gestures);
    start("timeline.blockout.createSet", {{"timelineId", timelineId()}, {"name", kSetName}},
          [this, trackId, startMs, select](nodetool::Result<QJsonObject> answer) {
              if (!answer) {
                  fail(QStringLiteral("The set was not made: %1").arg(QString::fromStdString(answer.error().message)));
                  return;
              }
              if (!m_timeline) return;
              const auto clip = blockoutSetClip(answer.value(), trackId, startMs, kSetName);
              if (clip.isEmpty()) {
                  fail(QStringLiteral("The server answered without a set asset."));
                  return;
              }
              const auto before = m_timeline->clipsJson();  // json-boundary: commitEdit takes JSON clip arrays
              auto after = before;
              after.append(clip);
              if (m_timeline->commitEdit(QStringLiteral("Add blockout set"), before, after) == 0) {
                  fail(QStringLiteral("The set was made, but the timeline took no edit."));
                  return;
              }
              const auto id = clip.value(u"id").toString();
              if (select) select->setSelection({id});
              emit setAdded(id);
          });
    return true;
}

bool BlockoutSets::addModel(const QString& clipId, const QString& modelId, const QString& modelName,
                            const QList<double>& cameraTarget) {
    if (m_busy || modelId.isEmpty()) return false;
    if (!available()) {
        fail(QStringLiteral("Adding a model to a set needs a timeline stored on a NodeTool server."));
        return false;
    }
    const nt::Clip* clip = m_timeline->findClip(clipId);
    const auto setId = clip ? clip->node.get().currentAssetIdOr() : QString();
    if (!clip || clip->node.get().mediaTypeOr() != u"model3d" || setId.isEmpty()) return false;
    const auto at = groundPointUnder(cameraTarget);
    start("timeline.blockout.addModel",
          {{"setId", setId}, {"modelId", modelId}, {"name", modelName}, {"position", QJsonArray{at[0], at[1], at[2]}}},
          [this, setId](nodetool::Result<QJsonObject> answer) {
              if (!answer) {
                  fail(QStringLiteral("The model was not added: %1").arg(QString::fromStdString(answer.error().message)));
                  return;
              }
              reloadSet(setId);
              emit modelAdded(answer.value().value(u"object").toString());
          });
    return true;
}

bool BlockoutSets::renderReference(const QString& clipId, const QString& pass) {
    if (m_busy) return false;
    if (!available()) {
        fail(QStringLiteral("Reference renders need a timeline stored on a NodeTool server."));
        return false;
    }
    const nt::Clip* clip = m_timeline->findClip(clipId);
    if (!clip || clip->node.get().mediaTypeOr() != u"model3d") return false;
    QJsonObject input{{"timelineId", timelineId()}, {"clipId", clipId}};
    if (pass == u"clay" || pass == u"depth" || pass == u"normal") input.insert(QStringLiteral("pass"), pass);
    start("timeline.blockout.renderReference", input, [this](nodetool::Result<QJsonObject> answer) {
        if (!answer) {
            fail(QStringLiteral("The reference was not rendered: %1").arg(QString::fromStdString(answer.error().message)));
            return;
        }
        emit referenceRendered(answer.value().value(u"rendered").toBool());
    });
    return true;
}

void BlockoutSets::reloadSet(const QString& setId) {
    auto* resolver = ClipMediaResolver::forTimeline(m_timeline);
    if (!resolver) return;
    // Every clip filming the set reads its new bytes.
    for (const auto& row : m_timeline->timeline().clips) {
        if (row.node.get().currentAssetIdOr() == setId) resolver->resolveClip(row.node.get().idOr());
    }
}

void BlockoutSets::start(const char* procedure, const QJsonObject& input,
                         std::function<void(nodetool::Result<QJsonObject>)> done) {
    const auto host = activeTimelineHost();
    m_busy = true;
    m_error.clear();
    emit changed();
    QPointer<BlockoutSets> self(this);
    const auto encoded = QJsonDocument(input).toJson(QJsonDocument::Compact).toStdString();
    m_task = host->session()
                 ->callTrpc(procedure, encoded, true, nodetool::Priority::Interactive)
                 .then(m_receiver, [self, done = std::move(done)](nodetool::Result<std::string> answer) {
                     if (!self) return;
                     self->m_busy = false;
                     done(answer ? nodetool::Result<QJsonObject>(
                                       QJsonDocument::fromJson(QByteArray::fromStdString(answer.value())).object())
                                 : nodetool::Result<QJsonObject>(answer.error()));
                     emit self->changed();
                 });
}

}  // namespace nt::server
