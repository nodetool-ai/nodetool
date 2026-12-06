# nodetool-daemon: the one owner of a data folder (daemon.md sections 4, 6, 11.1).
# nodetool_daemon_server holds everything but main(), so tests can link the
# scheduler, the feed and the schema check.
# The status channel and the record file have a file per platform (start.h).
if(WIN32)
    set(_daemon_server_platform start_win.cpp gap_files_win.cpp migrate_helper_win.cpp)
else()
    set(_daemon_server_platform start_posix.cpp gap_files_posix.cpp migrate_helper_posix.cpp)
endif()
add_library(nodetool_daemon_server STATIC
    scheduler.cpp
    feed.cpp
    schema_check.cpp
    start.cpp
    migrate_helper.cpp
    ${_daemon_server_platform}
    daemon.cpp
    gap_store.cpp
    grants.cpp
    lifecycle_store.cpp
    read_store.cpp
    row_write_entities.cpp
    row_write_projects.cpp
    row_write_store.cpp
    rows_write.cpp
    save_files.cpp
    save_json.cpp
    save_kinds.cpp
    save_store.cpp
    settings_store.cpp
    store_common.cpp
    text_versions.cpp
    secrets_store.cpp
    secrets_service.cpp
    cli.cpp)
target_include_directories(nodetool_daemon_server PUBLIC ${CMAKE_CURRENT_LIST_DIR})
target_compile_features(nodetool_daemon_server PUBLIC cxx_std_20)
# nodetool_graph_runner: gr::FolderRoots of nodetool/module_runtime.h.
target_link_libraries(nodetool_daemon_server
    PUBLIC nodetool_daemon_wire nodetool_daemon_client nodetool_datastore nodetool_graph_runner
    PRIVATE gr_sqlite nodetool_secret_crypto nodetool_protocol Threads::Threads)
# The sketch project file (sketch_file.h). libvips decodes the layer images,
# rasterizes an SVG and encodes the PNG, and zlib packs the zip. The graph
# runner links both already. gr_host_image has the one libvips start of the
# process (host/image_vips.h).
target_sources(nodetool_daemon_server PRIVATE sketch_file.cpp sketch_render.cpp sketch_zip.cpp)
find_package(PkgConfig REQUIRED)
pkg_check_modules(NODETOOL_DAEMON_VIPS REQUIRED IMPORTED_TARGET vips>=8.18.7)
find_package(ZLIB REQUIRED)
target_link_libraries(nodetool_daemon_server PRIVATE gr_host_image PkgConfig::NODETOOL_DAEMON_VIPS ZLIB::ZLIB)
if(NODETOOL_DAEMON_TEST_HOOKS)
    target_compile_definitions(nodetool_daemon_server PUBLIC NODETOOL_DAEMON_TEST_HOOKS=1)
endif()
if(NOT MSVC)
    target_compile_options(nodetool_daemon_server PRIVATE -Wall -Wextra)
endif()

add_executable(nodetool-daemon main.cpp)
target_link_libraries(nodetool-daemon PRIVATE nodetool_daemon_server)
if(NOT MSVC)
    target_compile_options(nodetool-daemon PRIVATE -Wall -Wextra)
endif()

# The daemon finds its service modules in `modules` beside its executable (6.2).
if(TARGET datastore_write_module_bundle)
    add_dependencies(nodetool-daemon datastore_write_module_bundle datastore_read_module_bundle)
    add_custom_command(TARGET nodetool-daemon POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_FILE_DIR:nodetool-daemon>/modules"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different
                "${NODETOOL_DATASTORE_MODULE_DIR}/documents.bin" "${NODETOOL_DATASTORE_MODULE_DIR}/documents.manifest.json"
                "${NODETOOL_DATASTORE_MODULE_DIR}/reads.bin" "${NODETOOL_DATASTORE_MODULE_DIR}/reads.manifest.json"
                "$<TARGET_FILE_DIR:nodetool-daemon>/modules"
        VERBATIM)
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
