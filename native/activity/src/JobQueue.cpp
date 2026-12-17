#include "JobQueue.h"

namespace nodetool::activity {

JobQueue::JobQueue(QObject *parent) : QObject(parent) {}

JobQueue::~JobQueue() = default;

void JobQueue::setQueue(const QVariantList &queue) {
    if (queue_ == queue) { return; }
    queue_ = queue;
    emit queueChanged();
}

void JobQueue::setJobsError(const QString &error) {
    if (jobsError_ == error) { return; }
    jobsError_ = error;
    emit jobsErrorChanged();
}

}  // namespace nodetool::activity
