#pragma once

#include <string>

// The process facts and the three file calls of the `folders` capability that
// have no portable form. folders_posix.cpp and folders_windows.cpp define
// them. A function that returns int returns 0, or -1 with errno set, as the
// fsapi calls of platform_fs.h do. `fd` is a descriptor from fsapi::open.
namespace gr::host::folders {

int processId();
// The value of Node's process.platform: "darwin", "linux" or "win32".
const char* platformName();
// True when a process with this id exists, also one of another user.
bool processAlive(double pid);
std::string hostName();
// Seconds since the machine started.
double bootUptime();

int syncFile(int fd);
// Sets the modification time of the open file to now.
int touchFile(int fd);
int linkFile(const std::string& from, const std::string& to);
// The target of a symbolic link, as the link stores it.
int readLink(const std::string& path, std::string& target);

}  // namespace gr::host::folders
