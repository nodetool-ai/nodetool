# nodetool-scheduler: standalone trigger scheduler, file-watcher, and job dispatcher
# (docs/plans/native-apps/daemon-generic-store.md section 4, T7).
# Links nodetool_daemon_client and ZERO SQLite libraries: all persistence runs
# through the daemon's generic row operations.

add_library(nodetool_trigger_cron STATIC
    trigger_cron.cpp)
target_include_directories(nodetool_trigger_cron PUBLIC ${CMAKE_CURRENT_LIST_DIR})
target_compile_features(nodetool_trigger_cron PUBLIC cxx_std_20)
target_link_libraries(nodetool_trigger_cron PUBLIC nlohmann_json::nlohmann_json)
if(NOT MSVC)
    target_compile_options(nodetool_trigger_cron PRIVATE -Wall -Wextra)
endif()

add_library(nodetool_scheduler_core STATIC
    scheduler_store.cpp
    scheduler_service.cpp)
target_include_directories(nodetool_scheduler_core PUBLIC ${CMAKE_CURRENT_LIST_DIR})
target_compile_features(nodetool_scheduler_core PUBLIC cxx_std_20)
target_link_libraries(nodetool_scheduler_core
    PUBLIC nodetool_trigger_cron nodetool_daemon_client_core nodetool_daemon_wire nodetool_core
    PRIVATE Threads::Threads)
if(NODETOOL_DAEMON_TEST_HOOKS)
    target_compile_definitions(nodetool_scheduler_core PUBLIC NODETOOL_DAEMON_TEST_HOOKS=1)
endif()
if(WIN32)
    target_compile_definitions(nodetool_scheduler_core PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN)
endif()
if(NOT MSVC)
    target_compile_options(nodetool_scheduler_core PRIVATE -Wall -Wextra)
endif()

add_executable(nodetool-scheduler main.cpp)
target_link_libraries(nodetool-scheduler PRIVATE nodetool_scheduler_core Threads::Threads)
if(WIN32)
    target_compile_definitions(nodetool-scheduler PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN)
    target_link_libraries(nodetool-scheduler PRIVATE shell32)
endif()
if(NOT MSVC)
    target_compile_options(nodetool-scheduler PRIVATE -Wall -Wextra)
endif()
if(UNIX AND NOT APPLE)
    set_target_properties(nodetool-scheduler PROPERTIES
        BUILD_RPATH "$ORIGIN/lib"
        INSTALL_RPATH "$ORIGIN/lib"
        BUILD_WITH_INSTALL_RPATH ON)
endif()
