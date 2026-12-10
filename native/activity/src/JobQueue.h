#pragma once
#include <QObject>
#include <QString>
#include <QVariantList>

namespace nodetool::activity {

// The job queue a run surface shows (the node editor's QueueOverlay.qml and
// the toolbar's run count): the debounced jobs, why the account's jobs list
// failed, and the cancel, report, open-workflow and open-output requests.
//
// The owner fills the state with the setters and handles the *Requested
// signals. A test can use a plain instance and a QSignalSpy. QML gets a
// non-owning pointer through a required property.
//
// UI thread only.
class JobQueue : public QObject {
    Q_OBJECT
    // One map per job with workflow_id, status, order, queue_position,
    // stopping, terminal, editedSinceError and, for a completed job,
    // outputAssets: the assets it saved.
    Q_PROPERTY(QVariantList queue READ queue NOTIFY queueChanged)
    // Why the account's jobs list failed to load, or empty.
    Q_PROPERTY(QString jobsError READ jobsError NOTIFY jobsErrorChanged)
public:
    explicit JobQueue(QObject *parent = nullptr);
    ~JobQueue() override;

    QVariantList queue() const { return queue_; }
    QString jobsError() const { return jobsError_; }
    void setQueue(const QVariantList &queue);
    void setJobsError(const QString &error);

    // Stops a queued or running job.
    Q_INVOKABLE void cancelJob(const QString &jobId) { emit cancelRequested(jobId); }
    // Opens a bug report for a failed job in the queue history.
    Q_INVOKABLE void reportJob(const QString &jobId) { emit reportJobRequested(jobId); }
    // Opens the workflow a queue job ran, as a web JobItem click does.
    Q_INVOKABLE void openJobWorkflow(const QString &workflowId) { emit openJobWorkflowRequested(workflowId); }
    // Opens a job output's get_url, as a web JobItem thumbnail does.
    Q_INVOKABLE void openJobOutput(const QString &url) { emit openJobOutputRequested(url); }

signals:
    void queueChanged();
    void jobsErrorChanged();
    void cancelRequested(const QString &jobId);
    void reportJobRequested(const QString &jobId);
    void openJobWorkflowRequested(const QString &workflowId);
    void openJobOutputRequested(const QString &url);

private:
    QVariantList queue_;
    QString jobsError_;
};

}  // namespace nodetool::activity
