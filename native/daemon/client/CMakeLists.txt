# daemon::Client, discovery and on-demand start, and the Documents, Rows and
# Secrets backends over one connection (daemon.md 11.2). Qt-free.
# Split into a lean `nodetool_daemon_client_core` (transport, discovery, Client
# without document/libvips dependencies — linked by `nodetool-daemon` and
# `nodetool-scheduler`) and full `nodetool_daemon_client` (adds document/row/
# generic-store facades for native apps and tests).
if(NOT TARGET nodetool_daemon_client_core)
    # One transport and one launcher interface, with a file per platform.
    if(WIN32)
        set(_daemon_client_platform src/transport_win.cpp src/launch_win.cpp)
    else()
        set(_daemon_client_platform src/transport_posix.cpp src/launch_posix.cpp)
    endif()
    add_library(nodetool_daemon_client_core STATIC
        ${_daemon_client_platform}
        src/transport_common.cpp
        src/discovery.cpp
        src/client.cpp)
    # Documents, Rows, Settings, and Secrets are header-only types in client.h:
    # linking `nodetool_daemon_client_core` pulls in zero libvips/zlib/document code.
    target_include_directories(nodetool_daemon_client_core
        PUBLIC include
               ${CMAKE_CURRENT_LIST_DIR}/../../documents/include
               ${CMAKE_CURRENT_LIST_DIR}/../../rows/include
               ${CMAKE_CURRENT_LIST_DIR}/../../settings/include
               ${CMAKE_CURRENT_LIST_DIR}/../../secrets/include
        PRIVATE src)
    target_compile_features(nodetool_daemon_client_core PUBLIC cxx_std_20)
    target_link_libraries(nodetool_daemon_client_core
        PUBLIC nodetool_daemon_wire nodetool_core
        PRIVATE Threads::Threads)
    if(WIN32)
        # The second detached start path calls Win32_Process.Create through COM (daemon.md 6.2).
        target_link_libraries(nodetool_daemon_client_core PRIVATE wbemuuid ole32 oleaut32 advapi32 shell32)
        target_compile_definitions(nodetool_daemon_client_core PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN)
    endif()
    if(NOT MSVC)
        target_compile_options(nodetool_daemon_client_core PRIVATE -Wall -Wextra)
    endif()
endif()

if(NOT TARGET nodetool_daemon_client)
    add_library(nodetool_daemon_client STATIC
        src/documents.cpp
        src/generic_ops.cpp
        src/text_documents.cpp
        src/document_versions.cpp
        src/rows.cpp
        src/model_call.cpp
        src/secrets.cpp)
    target_include_directories(nodetool_daemon_client PRIVATE src)
    target_compile_features(nodetool_daemon_client PUBLIC cxx_std_20)
    target_link_libraries(nodetool_daemon_client
        PUBLIC nodetool_daemon_client_core nodetool_documents nodetool_rows
        PRIVATE nodetool_protocol_common Threads::Threads)
    if(WIN32)
        target_compile_definitions(nodetool_daemon_client PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN)
    endif()
    if(NOT MSVC)
        target_compile_options(nodetool_daemon_client PRIVATE -Wall -Wextra)
    endif()
endif()
