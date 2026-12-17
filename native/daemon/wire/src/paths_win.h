#pragma once

#include "nodetool/daemon/wire/paths.h"

// The Windows half of paths.cpp (daemon.md 4.1), in paths_win.cpp.
#if defined(_WIN32)
namespace nodetool::daemon::wire::detail {

// The volume serial number and the file index from GetFileInformationByHandle.
Result<FolderIdentity> readFolderIdentityWin(const std::filesystem::path& dbDir);
std::optional<FolderIdentity> existingFolderIdentityWin(const std::filesystem::path& dir) noexcept;
Result<std::string> currentUserSidWin();
std::string envUtf8Win(const char* name);
// %LOCALAPPDATA%\nodetool-daemon, from the shell known folder or LOCALAPPDATA.
Result<std::filesystem::path> userRuntimeDirWin();
// The ordinal compare without case that NTFS applies to names.
bool sameFileNameFoldWin(std::string_view a, std::string_view b) noexcept;

} // namespace nodetool::daemon::wire::detail
#endif
