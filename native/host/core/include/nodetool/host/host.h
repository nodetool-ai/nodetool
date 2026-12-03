#pragma once

#include "documents.h"
#include "lane.h"
#include "media.h"

namespace nodetool::host {

// Value snapshot. Capability flags are fixed at open, session scope is copied on read.
struct Grants {
    std::string ownerId;
    std::string projectId;
    bool readAssetMedia = false;
    bool readPackageMedia = false;
    std::vector<std::filesystem::path> mediaRoots;
    std::vector<DocumentKind> readDocuments, writeDocuments;
    std::vector<Kind> readRows;
};

// Thread-safe. Implementations serialize scope changes and store admission.
class Host {
public:
    virtual ~Host() = default;
    virtual MediaStore& media() = 0;
    virtual Documents& documents() = 0;
    virtual Grants grants() const = 0;
    virtual void setProject(std::string projectId) = 0;
    virtual void grantMediaRoot(std::filesystem::path root) = 0;
    virtual std::string_view backend() const noexcept = 0;
    virtual std::string_view instanceId() const noexcept = 0;
    virtual ShutdownStatus shutdown(std::chrono::steady_clock::time_point deadline) = 0;
};

} // namespace nodetool::host
