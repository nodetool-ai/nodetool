#pragma once

// The Files panel tree of the timeline: a NodeTool.Files ProjectFiles whose
// requests go to the Files group of the open timeline's host
// (nodetool::Files of native/host-files), Remote or Local. It holds no
// server credentials and makes no network request of its own. A local-only
// folder, found by `.nodetool/project.json` with no host, is read by
// ProjectFiles itself.
//
// UI thread only. Each call starts on the UI thread and returns at once. Its
// answer comes back through Op::then on this object's receiver. The Tasks of
// the running calls are members: setGroup() and the destructor drop them,
// which cancels the calls.

#include "ProjectFiles.h"

#include <nodetool/host_files/files.h>
#include <nodetool/qt/receiver.h>

#include <QUrl>

#include <map>
#include <memory>

class FilesGroupModel final : public nodetool::files::ProjectFiles {
    Q_OBJECT
public:
    explicit FilesGroupModel(QObject* parent = nullptr);
    ~FilesGroupModel() override;

    // The group of the open timeline's host, or null. `pictureOrigin` is the
    // server the pictures of a remote folder download from, or empty.
    void setGroup(std::shared_ptr<nodetool::Files> group, const QUrl& pictureOrigin);
    const std::shared_ptr<nodetool::Files>& group() const { return m_group; }

protected:
    bool connected() const override;
    bool canChangeFiles() const override;
    void requestListing(quint64 ticket, const QString& path) override;
    void requestTimeline(quint64 ticket, const QString& path) override;
    void requestMove(const QString& source, bool isDirectory, const QString& directory) override;
    void requestUpload(const QString& localFile, const QString& directory) override;

private:
    // The key of the next call's Task. The answer arrives queued, after the Task is kept.
    quint64 nextKey() { return ++m_nextTask; }
    // Drops the Task of an answered call.
    void answered(quint64 key) { m_tasks.erase(key); }

    // Shared with ProjectFolderState, which builds it for the host.
    std::shared_ptr<nodetool::Files> m_group;
    QUrl m_pictureOrigin;
    // Delivers the answers on this object's thread. Shared with the calls.
    std::shared_ptr<nodetool::qt::Receiver> m_receiver;
    // The running calls. Declared after the receiver, so they are dropped first.
    std::map<quint64, nodetool::Task> m_tasks;
    quint64 m_nextTask = 0;
};
