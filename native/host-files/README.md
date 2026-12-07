# native/host-files

`nodetool_host_files` provides the native `Files` service for reading and
modifying files inside a project folder. It gives native apps one interface
across local and remote projects:

- **Local** (`src/local_files.cpp`, `src/local_folder.cpp`) — accesses project
  folders on local disk and checks project root boundaries.
- **Remote** (`src/server_files.cpp`) — forwards file operations over
  `nodetool_server_session` to a NodeTool server.
- **Fake** (`src/fake_files.cpp`) — scripted in-memory implementation for unit
  tests (`include/nodetool/host_files/files_fake.h`).

## Build and test

```bash
cmake -S native/host-files -B native/host-files/build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build native/host-files/build --target tst_host_files
ctest --test-dir native/host-files/build --output-on-failure
```
