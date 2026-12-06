# daemon::Client, discovery and on-demand start, and the Documents, Rows and
# Secrets backends over one connection (daemon.md 11.2). Qt-free.
if(NOT TARGET nodetool_daemon_client)
    add_library(nodetool_daemon_client STATIC
        src/transport_posix.cpp
        src/discovery.cpp
        src/client.cpp
        src/documents.cpp
        src/rows.cpp
        src/secrets.cpp)
    # Settings and Secrets are header-only uses here: the app links their libraries.
    target_include_directories(nodetool_daemon_client
        PUBLIC include
               ${CMAKE_CURRENT_LIST_DIR}/../../settings/include
               ${CMAKE_CURRENT_LIST_DIR}/../../secrets/include
        PRIVATE src)
    target_compile_features(nodetool_daemon_client PUBLIC cxx_std_20)
    target_link_libraries(nodetool_daemon_client
        PUBLIC nodetool_daemon_wire nodetool_core nodetool_documents nodetool_rows
        PRIVATE Threads::Threads)
    if(NOT MSVC)
        target_compile_options(nodetool_daemon_client PRIVATE -Wall -Wextra)
    endif()
endif()
