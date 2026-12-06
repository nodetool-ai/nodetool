# Frame codec, message structs, error codes, endpoint and record paths.
# No sockets and no threads. Depends on nodetool_core and nlohmann_json only.
if(NOT TARGET nodetool_daemon_wire)
    add_library(nodetool_daemon_wire STATIC
        src/frame.cpp
        src/errors.cpp
        src/messages.cpp
        src/paths.cpp
        src/paths_win.cpp
        src/sha256.cpp)
    target_include_directories(nodetool_daemon_wire PUBLIC include PRIVATE src)
    target_compile_features(nodetool_daemon_wire PUBLIC cxx_std_20)
    target_link_libraries(nodetool_daemon_wire PUBLIC nodetool_core nlohmann_json::nlohmann_json)
    if(APPLE)
        # The Unicode case fold of sameFileName (paths.cpp).
        target_link_libraries(nodetool_daemon_wire PRIVATE "-framework CoreFoundation")
    endif()
    if(NOT MSVC)
        target_compile_options(nodetool_daemon_wire PRIVATE -Wall -Wextra)
    endif()
endif()
