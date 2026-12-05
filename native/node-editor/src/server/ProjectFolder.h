#pragma once
#include <ProjectFolder.h>

#include <memory>

namespace nodetool::node_editor {
class EditorHost;
// The tab's project folder model, from native/project-folder (P6).
using ProjectFolder = nodetool::project_folder::ProjectFolder;
// Reads the project list through the host's Rows and sends the other project
// calls through its EditorRpc, for the host's account. Null leaves the folder
// unknown. The call holds the host weakly.
void setProjectFolderHost(ProjectFolder &folder, const std::shared_ptr<EditorHost> &host);
}
