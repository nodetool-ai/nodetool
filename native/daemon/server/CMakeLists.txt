# nodetool-daemon: the one owner of a data folder (daemon.md sections 4, 6, 11.1).
# nodetool_daemon_server holds everything but main(), so tests can link the
# scheduler, the feed and the schema check.
# The status channel and the record file have a file per platform (start.h).
if(NOT TARGET nodetool_document_cores_common)
    set(_daemon_dc_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    set(NODETOOL_DOCUMENT_CORES_BUILD_NAPI OFF CACHE BOOL "" FORCE)
    set(NODETOOL_DOCUMENT_CORES_BUILD_CLI OFF CACHE BOOL "" FORCE)
    add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../../document-cores ${CMAKE_CURRENT_BINARY_DIR}/document_cores EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_daemon_dc_saved_build_testing}")
endif()

if(WIN32)
    set(_daemon_server_platform start_win.cpp gap_files_win.cpp migrate_helper_win.cpp)
else()
    set(_daemon_server_platform start_posix.cpp gap_files_posix.cpp migrate_helper_posix.cpp)
endif()
add_library(nodetool_daemon_server STATIC
    scheduler.cpp
    feed.cpp
    schema_check.cpp
    descriptor_registry.cpp
    document_live_store.cpp
    file_batch.cpp
    folder_lock.cpp
    generic_write.cpp
    generic_write_store.cpp
    sql_store.cpp
    start.cpp
    migrate_helper.cpp
    ${_daemon_server_platform}
    daemon.cpp
    asset_directories.cpp
    asset_manage.cpp
    asset_references.cpp
    asset_reference_store.cpp
    gap_store.cpp
    grants.cpp
    read_store.cpp
    row_generic.cpp
    store_common.cpp
    unicode_nfc.cpp
    secrets_store.cpp
    secrets_service.cpp
    trigger_store.cpp
    scheduler_supervisor.cpp
    cli.cpp)
target_include_directories(nodetool_daemon_server PUBLIC ${CMAKE_CURRENT_LIST_DIR})
target_compile_features(nodetool_daemon_server PUBLIC cxx_std_20)
# nodetool_writer_lock is WriterLock alone. The daemon links no Datastore, no
# graph runner, no libvips and no JavaScript engine (Q24, T13).
target_link_libraries(nodetool_daemon_server
    PUBLIC nodetool_daemon_wire nodetool_daemon_client_core nodetool_writer_lock nodetool_core nodetool_trigger_cron nodetool_document_cores_common nodetool_workflow_core nodetool_script_core nodetool_storyboard_core nodetool_timeline_core nodetool_extra_cores
    PRIVATE gr_sqlite nodetool_secret_crypto nodetool_protocol Threads::Threads)
if(APPLE)
    target_link_libraries(nodetool_daemon_server PRIVATE "-framework CoreFoundation")
endif()
if(NODETOOL_DAEMON_TEST_HOOKS)
    target_compile_definitions(nodetool_daemon_server PUBLIC NODETOOL_DAEMON_TEST_HOOKS=1)
endif()
if(WIN32)
    target_compile_definitions(nodetool_daemon_server PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN)
endif()
if(NOT MSVC)
    target_compile_options(nodetool_daemon_server PRIVATE -Wall -Wextra)
endif()

add_executable(nodetool-daemon main.cpp)
target_link_libraries(nodetool-daemon PRIVATE nodetool_daemon_server)
if(NOT MSVC)
    target_compile_options(nodetool-daemon PRIVATE -Wall -Wextra)
endif()
if(UNIX AND NOT APPLE)
    set_target_properties(nodetool-daemon PROPERTIES
        BUILD_RPATH "$ORIGIN/lib"
        INSTALL_RPATH "$ORIGIN/lib"
        BUILD_WITH_INSTALL_RPATH ON)
endif()

# Runtime table descriptors and migration list (T1): staged beside migrate.bin
# without relinking the daemon.
add_custom_target(nodetool_daemon_descriptors
    COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_FILE_DIR:nodetool-daemon>/modules"
    COMMAND ${CMAKE_COMMAND} -E copy_if_different
            "${CMAKE_CURRENT_LIST_DIR}/descriptors.json" "$<TARGET_FILE_DIR:nodetool-daemon>/modules/descriptors.json"
    VERBATIM)
add_dependencies(nodetool-daemon nodetool_daemon_descriptors)

# nodetool-scheduler (T7): standalone trigger scheduler placed beside nodetool-daemon
# so any host that builds or packages nodetool-daemon automatically ships it.
if(TARGET nodetool-scheduler)
    add_custom_target(nodetool_daemon_scheduler_binary
        COMMAND ${CMAKE_COMMAND} -E copy_if_different
                "$<TARGET_FILE:nodetool-scheduler>"
                "$<TARGET_FILE_DIR:nodetool-daemon>/$<TARGET_FILE_NAME:nodetool-scheduler>"
        VERBATIM)
    add_dependencies(nodetool_daemon_scheduler_binary nodetool-scheduler)
    add_dependencies(nodetool-daemon nodetool_daemon_scheduler_binary)
endif()

# nodetool-migrate and its migrate.bin (daemon.md section 8). The daemon starts
# the helper beside its own executable, and the helper reads migrate.bin from
# `modules` beside itself. The copy target runs at every build, so a changed
# bundle reaches the folder without a new link of the daemon.
if(TARGET nodetool-migrate AND TARGET datastore_migrate_bundle)
    set_target_properties(nodetool-migrate PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}")
    add_custom_target(nodetool_daemon_migrate_files
        COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_FILE_DIR:nodetool-daemon>/modules"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different
                "${NODETOOL_DATASTORE_MIGRATE_DIR}/migrate.bin" "$<TARGET_FILE_DIR:nodetool-daemon>/modules/migrate.bin"
        VERBATIM)
    add_dependencies(nodetool_daemon_migrate_files nodetool-migrate datastore_migrate_bundle)
    add_dependencies(nodetool-daemon nodetool_daemon_migrate_files)
endif()
