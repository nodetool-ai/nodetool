cmake_minimum_required(VERSION 3.28)
project(nodetool_graph_runner LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
# A parent project (the node editor) may turn on Qt's moc for its targets.
set(CMAKE_AUTOMOC OFF)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()
find_package(Threads REQUIRED)

# The native job core (native/jobs): jobs, executors, run mailboxes, the
# admission ledger and resource control. A parent project, such as the node
# editor, may have added it already.
if(NOT TARGET nodetool_jobs)
  add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../jobs ${CMAKE_CURRENT_BINARY_DIR}/jobs)
endif()

# The buffer kernel library (native/kernels) behind the kernels capability
# (src/host/kernels.cpp).
if(NOT TARGET nodetool_kernels)
  add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../kernels ${CMAKE_CURRENT_BINARY_DIR}/kernels)
endif()

# The shared HTTP / egress client (native/net) behind the http capability
# (src/host/http.cpp). Optional: when libcurl is absent or HTTP is disabled,
# the runner builds cleanly with the disabled-fetch implementation in http.cpp.
option(NODETOOL_GRAPH_RUNNER_ENABLE_HTTP "Enable HTTP host capability via nodetool_net" ON)
set(GR_HTTP_ENABLED OFF)
if(NODETOOL_GRAPH_RUNNER_ENABLE_HTTP)
  find_package(CURL QUIET)
  if(CURL_FOUND)
    if(NOT TARGET nodetool_net)
      if(DEFINED BUILD_TESTING)
        set(_gr_saved_build_testing "${BUILD_TESTING}")
      endif()
      set(BUILD_TESTING OFF)
      add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../net ${CMAKE_CURRENT_BINARY_DIR}/net EXCLUDE_FROM_ALL)
      if(DEFINED _gr_saved_build_testing)
        set(BUILD_TESTING "${_gr_saved_build_testing}")
        unset(_gr_saved_build_testing)
      else()
        unset(BUILD_TESTING)
      endif()
    endif()
    set(GR_HTTP_ENABLED ON)
  endif()
endif()

# QuickJS, SQLite, gr_js and the image adapter gr_host_image: the libraries a
# program links without the kernel (cmake/base-libs.cmake).
include(cmake/base-libs.cmake)

# The gpu host capability: wgpu-native unless NODETOOL_GRAPH_RUNNER_GPU is OFF.
include(cmake/host-image-gpu.cmake)

# The kernel: graph, correlation analysis, inboxes, actors, runner, and the
# guest protocol. Depends on src/js/engine.h only.
add_library(gr_kernel STATIC
  src/kernel/execution_state.cpp
  src/kernel/public_supervisor.cpp
  src/kernel/subgraph.cpp
  src/kernel/state_executor.cpp
  src/kernel/durable_delivery.cpp
  src/kernel/task.cpp
  src/kernel/cancel_state.cpp
  src/kernel/async_jobs.cpp
  src/kernel/host_lanes.cpp
  src/kernel/job_inputs.cpp
  src/kernel/destination_queue.cpp
  src/kernel/inbox.cpp
  src/kernel/graph.cpp
  src/kernel/correlation.cpp
  src/kernel/actor.cpp
  src/host/intl.cpp
  src/host/image_jobs.cpp
  src/host/context.cpp
  src/host/context_async.cpp
  src/host/sandbox.cpp
  src/host/sandbox_session.cpp
  src/kernel/quiescence.cpp
  src/kernel/catalog_support.cpp
  src/kernel/actor_control.cpp
  src/kernel/runner.cpp
  src/kernel/guest.cpp
  src/kernel/wire.cpp
  src/kernel/normalize.cpp
  src/kernel/output_node.cpp
  src/kernel/slot_write_node.cpp
  src/live_audio_decode.cpp
  src/host/capabilities.cpp
  src/host/sqlite.cpp
  src/host/sqlite_schema_guard.cpp
  src/host/paths.cpp
  src/host/files.cpp
  src/host/folders.cpp
  src/host/module_hash.cpp
  src/host/file_jobs.cpp
  src/host/assets.cpp
  src/host/asset_destinations.cpp
  src/host/secrets.cpp
  src/host/http.cpp
  src/host/process.cpp
  src/host/exec.cpp
  src/host/timers.cpp
  src/host/kernels.cpp)
target_include_directories(gr_kernel PUBLIC src include)
# nodetool::FolderRoots (native/core/include/nodetool/core/folder_roots.h),
# which nodetool/module_runtime.h names gr::FolderRoots. The header is
# standard library only, so the include path is enough and nodetool_core is
# not linked.
set(GR_CORE_INCLUDE_DIR ${CMAKE_CURRENT_LIST_DIR}/../core/include)
target_include_directories(gr_kernel PUBLIC ${GR_CORE_INCLUDE_DIR})
if(NOT WIN32)
  target_sources(gr_kernel PRIVATE src/host/folders_posix.cpp)
endif()
if(WIN32)
  target_sources(gr_kernel PRIVATE src/host/platform_fs_windows.cpp src/host/folders_windows.cpp)
  target_compile_definitions(gr_kernel PUBLIC NOMINMAX WIN32_LEAN_AND_MEAN)
  target_link_libraries(gr_kernel PRIVATE ntdll bcrypt ws2_32)
  if(BUILD_TESTING)
    add_subdirectory(unittests/windows)
  endif()
endif()
include(cmake/host-media.cmake)
include(cmake/host-code-media.cmake)
target_link_libraries(gr_kernel PUBLIC nodetool_jobs nlohmann_json::nlohmann_json Threads::Threads)
include(src/host/canvas.cmake)
if(APPLE AND NOT ICU_ROOT)
  foreach(_gr_icu_prefix IN ITEMS "/opt/homebrew/opt/icu4c" "/usr/local/opt/icu4c")
    if(EXISTS "${_gr_icu_prefix}/include/unicode/uversion.h")
      set(ICU_ROOT "${_gr_icu_prefix}")
      list(PREPEND CMAKE_PREFIX_PATH "${_gr_icu_prefix}")
      break()
    endif()
  endforeach()
endif()
find_package(ICU REQUIRED COMPONENTS i18n uc)
target_link_libraries(gr_kernel PRIVATE ICU::i18n ICU::uc)
target_link_libraries(gr_kernel PRIVATE qjs gr_sqlite nodetool_kernels ${CMAKE_DL_LIBS})
include(cmake/host-wasm.cmake)
include(cmake/host-ocr.cmake)
include(cmake/webassembly.cmake)
include(cmake/runtime-assets.cmake)

# nodetool_net backs the http capability (src/host/http.cpp) when enabled and libcurl is found.
if(GR_HTTP_ENABLED)
  target_compile_definitions(gr_kernel PRIVATE GR_HAVE_CURL)
  target_link_libraries(gr_kernel PRIVATE nodetool_net)
endif()
target_link_libraries(gr_kernel PUBLIC nlohmann_json::nlohmann_json gr_host_gpu)

option(NODETOOL_GRAPH_RUNNER_REALTIME "Enable provisional offline realtime plan exports" OFF)
# Realtime engine (native/realtime): LiveSession runner API (WP19).
if(NOT TARGET nodetool_realtime_live)
  set(NT_REALTIME_BUILD_SPIKES OFF CACHE BOOL "" FORCE)
  if(PROJECT_IS_TOP_LEVEL AND NODETOOL_GRAPH_RUNNER_REALTIME)
    set(NT_REALTIME_BUILD_TESTS ON CACHE BOOL "" FORCE)
  else()
    set(NT_REALTIME_BUILD_TESTS OFF CACHE BOOL "" FORCE)
  endif()
  if(NODETOOL_GRAPH_RUNNER_GPU)
    set(NT_REALTIME_OFFLINE_GPU ON CACHE BOOL "" FORCE)
  else()
    set(NT_REALTIME_OFFLINE_GPU OFF CACHE BOOL "" FORCE)
  endif()
  if(PROJECT_IS_TOP_LEVEL AND NODETOOL_GRAPH_RUNNER_REALTIME)
    add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../realtime ${CMAKE_CURRENT_BINARY_DIR}/realtime)
  else()
    add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../realtime ${CMAKE_CURRENT_BINARY_DIR}/realtime EXCLUDE_FROM_ALL)
  endif()
endif()

# The library hosts link: one worker thread with a loaded guest. Its public
# header (include/nodetool/graph_runner.h) exposes no engine or JSON types.
add_library(nodetool_graph_runner STATIC
  src/graph_runner.cpp
  src/live_session.cpp
  src/provider_bridge.cpp
  src/provider_jobs.cpp
  src/python_bridge.cpp
  src/python_executor.cpp
  src/python_framing.cpp
  src/python_transport.cpp
  src/module_runtime.cpp)
target_include_directories(nodetool_graph_runner PUBLIC include ${GR_CORE_INCLUDE_DIR})
target_link_libraries(nodetool_graph_runner PRIVATE gr_kernel gr_js nodetool_realtime_live Threads::Threads)
if(NODETOOL_GRAPH_RUNNER_GPU)
  target_compile_definitions(nodetool_graph_runner PRIVATE NODETOOL_GRAPH_RUNNER_GPU=1)
endif()
if(GR_HTTP_ENABLED)
  target_compile_definitions(nodetool_graph_runner PRIVATE GR_HAVE_CURL)
  target_link_libraries(nodetool_graph_runner PRIVATE nodetool_net)
endif()

# The CLI and the tests build only when this is the top-level project.
if(PROJECT_IS_TOP_LEVEL)
  add_executable(nodetool-graph-runner src/main.cpp)
  nodetool_stage_graph_runner_runtime(nodetool-graph-runner)
  target_link_libraries(nodetool-graph-runner PRIVATE nodetool_graph_runner
                        nlohmann_json::nlohmann_json)
  # Ensure sanitizer builds (including custom GCC UBSan-only build types and
  # multi-config sanitizer configurations) always disable the CLI std::_Exit()
  # shortcut (ASTRA-R2-GR-21, ASTRA-R3-GR-16).
  option(NODETOOL_GRAPH_RUNNER_SANITIZER_BUILD
    "Disable CLI std::_Exit() shortcut for sanitizer builds" OFF)
  set(_gr_sanitizer_cfgs DEBUG RELEASE RELWITHDEBINFO MINSIZEREL)
  if(CMAKE_BUILD_TYPE)
    list(APPEND _gr_sanitizer_cfgs "${CMAKE_BUILD_TYPE}")
  endif()
  if(CMAKE_CONFIGURATION_TYPES)
    list(APPEND _gr_sanitizer_cfgs ${CMAKE_CONFIGURATION_TYPES})
  endif()
  list(REMOVE_DUPLICATES _gr_sanitizer_cfgs)
  foreach(_gr_cfg IN LISTS _gr_sanitizer_cfgs)
    string(TOUPPER "${_gr_cfg}" _gr_cfg_upper)
    set(_gr_cfg_flags "${CMAKE_CXX_FLAGS_${_gr_cfg_upper}} ${CMAKE_C_FLAGS_${_gr_cfg_upper}} ${CMAKE_EXE_LINKER_FLAGS_${_gr_cfg_upper}}")
    if(_gr_cfg_flags MATCHES "-fsanitize")
      target_compile_definitions(nodetool-graph-runner PRIVATE
        $<$<CONFIG:${_gr_cfg}>:GR_CLI_SANITIZER_BUILD=1>)
    endif()
  endforeach()
  get_directory_property(_gr_dir_compile_opts COMPILE_OPTIONS)
  if(NODETOOL_GRAPH_RUNNER_SANITIZER_BUILD OR
     "${CMAKE_CXX_FLAGS} ${CMAKE_C_FLAGS} ${CMAKE_EXE_LINKER_FLAGS} ${_gr_dir_compile_opts}" MATCHES "-fsanitize")
    target_compile_definitions(nodetool-graph-runner PRIVATE GR_CLI_SANITIZER_BUILD=1)
  endif()
  # --data-dir (and the default data folder): the runner reaches a NodeTool
  # daemon through the client library (docs/plans/native-apps/daemon.md,
  # section 10). The client needs the service interfaces only, so their local
  # and server backends stay off.
  option(NODETOOL_GRAPH_RUNNER_DAEMON "Let nodetool-graph-runner use a NodeTool daemon" ON)
  if(NODETOOL_GRAPH_RUNNER_DAEMON)
    set(_gr_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    if(NOT TARGET nodetool_core)
      add_subdirectory(../core nodetool-core EXCLUDE_FROM_ALL)
    endif()
    if(NOT TARGET nodetool_documents)
      set(NODETOOL_DOCUMENTS_BUILD_LOCAL OFF CACHE BOOL "" FORCE)
      set(NODETOOL_DOCUMENTS_BUILD_SERVER OFF CACHE BOOL "" FORCE)
      add_subdirectory(../documents nodetool-documents EXCLUDE_FROM_ALL)
    endif()
    if(NOT TARGET nodetool_rows)
      set(NODETOOL_ROWS_BUILD_LOCAL OFF CACHE BOOL "" FORCE)
      set(NODETOOL_ROWS_BUILD_SERVER OFF CACHE BOOL "" FORCE)
      add_subdirectory(../rows nodetool-rows EXCLUDE_FROM_ALL)
    endif()
    if(NOT TARGET nodetool_daemon_wire)
      add_subdirectory(../daemon/wire nodetool-daemon-wire EXCLUDE_FROM_ALL)
    endif()
    add_subdirectory(../daemon/client nodetool-daemon-client EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_gr_saved_build_testing}")
    target_link_libraries(nodetool-graph-runner PRIVATE nodetool_daemon_client)
    target_compile_definitions(nodetool-graph-runner PRIVATE NODETOOL_GRAPH_RUNNER_DAEMON=1)
    if(GR_HTTP_ENABLED)
      target_sources(nodetool-graph-runner PRIVATE src/sidecar_supervisor.cpp)
      target_link_libraries(nodetool-graph-runner PRIVATE nodetool_net)
      if(WIN32)
        target_link_libraries(nodetool-graph-runner PRIVATE bcrypt ws2_32)
      endif()
      target_compile_definitions(nodetool-graph-runner PRIVATE NODETOOL_GRAPH_RUNNER_SIDECAR=1)
    endif()
  endif()
  if(NODETOOL_GRAPH_RUNNER_REALTIME)
    target_link_libraries(nodetool-graph-runner PRIVATE nodetool_realtime_offline nodetool_realtime_live)
    target_compile_definitions(nodetool-graph-runner PRIVATE NODETOOL_GRAPH_RUNNER_REALTIME=1)
    add_dependencies(nodetool-graph-runner realtime-gpu-catalog)
  endif()

  enable_testing()
  # Native C++ Python worker protocol v4/v5 bridge and PythonNodeExecutor suite.
  find_program(GR_PYTHON3_EXECUTABLE NAMES python3 python)
  find_program(GR_NODE_FOR_PYTHON_E2E node REQUIRED)
  set(GR_PYTHON_E2E_GUEST "${CMAKE_CURRENT_BINARY_DIR}/python-e2e-guest.js")
  add_custom_command(
    OUTPUT "${GR_PYTHON_E2E_GUEST}"
    COMMAND "${CMAKE_COMMAND}" -E env NODE_OPTIONS=--max-old-space-size=1024
            "${GR_NODE_FOR_PYTHON_E2E}" "${CMAKE_CURRENT_SOURCE_DIR}/guest/build.mjs"
            "${GR_PYTHON_E2E_GUEST}" --profile core
    DEPENDS
      "${CMAKE_CURRENT_SOURCE_DIR}/guest/build.mjs"
      "${CMAKE_CURRENT_SOURCE_DIR}/guest/entry.mjs"
      "${CMAKE_CURRENT_SOURCE_DIR}/guest/module-contract.mjs"
      "${CMAKE_CURRENT_SOURCE_DIR}/guest/host/python.mjs"
      "${CMAKE_CURRENT_SOURCE_DIR}/guest/host/runtime.mjs"
      "${CMAKE_CURRENT_SOURCE_DIR}/guest/host/context.mjs"
    VERBATIM)
  add_custom_target(gr_python_e2e_guest ALL DEPENDS "${GR_PYTHON_E2E_GUEST}")
  add_executable(test_python_bridge tests/test_python_bridge.cpp)
  target_include_directories(test_python_bridge PRIVATE src include)
  target_link_libraries(test_python_bridge PRIVATE nodetool_graph_runner gr_kernel
                        nlohmann_json::nlohmann_json Threads::Threads)
  target_compile_definitions(test_python_bridge PRIVATE
    GR_MOCK_PYTHON_WORKER_SCRIPT="${CMAKE_CURRENT_SOURCE_DIR}/tests/mock_python_worker.py"
    GR_PYTHON3_EXECUTABLE="${GR_PYTHON3_EXECUTABLE}")
  add_dependencies(test_python_bridge gr_python_e2e_guest)
  add_test(NAME test_python_bridge COMMAND test_python_bridge "${GR_PYTHON_E2E_GUEST}")
  set_tests_properties(test_python_bridge PROPERTIES TIMEOUT 120)

  if(NOT WIN32)
    # CLI --control-stdin and --check-only / can-run tests (POSIX subprocess harness, ASTRA-F-CPP-17).
    add_executable(test_cli_control tests/test_cli_control.cpp)
    target_link_libraries(test_cli_control PRIVATE nlohmann_json::nlohmann_json Threads::Threads)
    add_dependencies(test_cli_control nodetool-graph-runner)
    target_compile_definitions(test_cli_control PRIVATE GR_RUNNER_CLI_PATH="$<TARGET_FILE:nodetool-graph-runner>")
    add_test(NAME test_cli_control COMMAND test_cli_control)
    set_tests_properties(test_cli_control PROPERTIES TIMEOUT 120)
  endif()

  # The kernel library's own tests (native/kernels), so every runner build,
  # the sanitizer builds of CI included, runs them.
  add_executable(gr_kernels_tests ${CMAKE_CURRENT_LIST_DIR}/../kernels/tests/kernels_tests.cpp)
  target_link_libraries(gr_kernels_tests PRIVATE nodetool_kernels)
  add_test(NAME gr_kernels_tests COMMAND gr_kernels_tests)
  add_executable(gr_cancel_listener_tests unittests/cancel-listeners.cpp)
  target_link_libraries(gr_cancel_listener_tests PRIVATE gr_kernel gr_js)
  add_test(NAME gr_cancel_listener_tests COMMAND gr_cancel_listener_tests)
  add_executable(gr_subgraph_workflow_app_tests unittests/subgraph_workflow_app.cpp)
  target_link_libraries(gr_subgraph_workflow_app_tests PRIVATE gr_kernel gr_js)
  add_test(NAME gr_subgraph_workflow_app_tests COMMAND gr_subgraph_workflow_app_tests)
  add_executable(gr_state_tests unittests/execution_state.cpp)
  target_link_libraries(gr_state_tests PRIVATE gr_kernel gr_js)
  add_executable(gr_unittests unittests/main.cpp)
  target_link_libraries(gr_unittests PRIVATE nodetool_graph_runner gr_kernel gr_js)
  add_test(NAME gr_unittests COMMAND gr_unittests)
  # The run mailbox, settlers, cancellation snapshot and scheduling modes
  # (docs/plans/graph-runner-async-host.md, rollout step 1).
  add_executable(gr_async_tests unittests/async_host.cpp)
  target_link_libraries(gr_async_tests PRIVATE gr_kernel gr_js Threads::Threads)
  add_test(NAME gr_async_tests COMMAND gr_async_tests)
  # The process lanes, submission snapshots and timed shutdown (rollout
  # step 2).
  add_executable(gr_lanes_tests unittests/host_lanes.cpp)
  target_link_libraries(gr_lanes_tests PRIVATE gr_kernel gr_js Threads::Threads)
  add_test(NAME gr_lanes_tests COMMAND gr_lanes_tests)
  # Resource control blocks, serial queues and session stop bridges
  # (rollout step 5 infrastructure).
  add_executable(gr_resource_tests unittests/resource_control.cpp)
  target_link_libraries(gr_resource_tests PRIVATE gr_kernel gr_js nodetool_jobs_test_support Threads::Threads)
  add_test(NAME gr_resource_tests COMMAND gr_resource_tests)
  # The asset destination queue: ordered commits, cancellation and
  # confinement at commit (rollout step 5 infrastructure).
  add_executable(gr_asset_destination_tests unittests/asset_destinations.cpp)
  target_link_libraries(gr_asset_destination_tests PRIVATE gr_kernel gr_js nodetool_jobs_test_support
                        Threads::Threads)
  add_test(NAME gr_asset_destination_tests COMMAND gr_asset_destination_tests)
  # fs/promises, file handles, asset writes and fetches as native jobs
  # (rollout step 5). Fetches reach only a loopback server of the test.
  add_executable(gr_files_async_tests unittests/files_async.cpp)
  target_link_libraries(gr_files_async_tests PRIVATE nodetool_graph_runner gr_kernel gr_js nodetool_jobs_test_support Threads::Threads)
  if(GR_HTTP_ENABLED)
    target_compile_definitions(gr_files_async_tests PRIVATE GR_HAVE_CURL)
  endif()
  add_test(NAME gr_files_async_tests COMMAND gr_files_async_tests)
  set_tests_properties(gr_files_async_tests PROPERTIES TIMEOUT 300)
  # The asynchronous context transport and shared grant rules (rollout
  # step 3). The runner cases load the guest bundle when it is passed.
  add_executable(gr_async_context_tests unittests/async_context.cpp)
  target_link_libraries(gr_async_context_tests PRIVATE nodetool_graph_runner gr_kernel gr_js
                        nlohmann_json::nlohmann_json Threads::Threads)
  # The admission ledger and the JavaScript external-byte ledger (rollout
  # step 7).
  add_executable(gr_admission_tests unittests/admission.cpp)
  target_link_libraries(gr_admission_tests PRIVATE nodetool_graph_runner gr_kernel gr_js
                        nlohmann_json::nlohmann_json Threads::Threads)
  add_test(NAME gr_admission_tests COMMAND gr_admission_tests)
  set_tests_properties(gr_admission_tests PROPERTIES TIMEOUT 300)
  # Worker thread ownership checks (invariant I5), compiled into this test
  # only, so a release build can exercise them.
  add_executable(gr_thread_check_tests unittests/thread_checks.cpp
    src/kernel/task.cpp src/kernel/async_jobs.cpp src/js/quickjs_engine.cpp)
  target_include_directories(gr_thread_check_tests PRIVATE src include)
  target_compile_definitions(gr_thread_check_tests PRIVATE GR_THREAD_CHECKS=1)
  target_link_libraries(gr_thread_check_tests PRIVATE nodetool_jobs qjs Threads::Threads)
  add_test(NAME gr_thread_check_tests COMMAND gr_thread_check_tests)

  # The host capabilities (src/host/), called from JavaScript.
  add_executable(gr_host_tests unittests/host.cpp)
  target_link_libraries(gr_host_tests PRIVATE nodetool_graph_runner gr_kernel gr_js nodetool_kernels)
  # The address table fixture shared with packages/runtime-core/src/safe-url.ts.
  target_compile_definitions(gr_host_tests PRIVATE
    GR_IP_LITERAL_FIXTURE="${CMAKE_CURRENT_SOURCE_DIR}/../../packages/runtime-core/tests/fixtures/ip-literals.json")
  if(GR_HTTP_ENABLED)
    target_compile_definitions(gr_host_tests PRIVATE GR_HAVE_CURL)
  endif()
  add_test(NAME gr_host_tests COMMAND gr_host_tests)

  # Runs the library against a real guest bundle (node guest/build.mjs).
  set(NODETOOL_GUEST_BUNDLE "${CMAKE_CURRENT_SOURCE_DIR}/build/guest.js"
      CACHE FILEPATH "Guest bundle the library tests load")
  add_test(NAME gr_state_tests COMMAND gr_state_tests "${NODETOOL_GUEST_BUNDLE}" "${CMAKE_CURRENT_BINARY_DIR}")

  add_executable(gr_public_run unittests/public-run.cpp)
  target_link_libraries(gr_public_run PRIVATE nodetool_graph_runner nlohmann_json::nlohmann_json)
  add_executable(gr_public_state_tests unittests/public_state.cpp)
  target_link_libraries(gr_public_state_tests PRIVATE nodetool_graph_runner gr_sqlite nlohmann_json::nlohmann_json)
  add_test(NAME gr_public_state_tests COMMAND gr_public_state_tests "${NODETOOL_GUEST_BUNDLE}" "${CMAKE_CURRENT_BINARY_DIR}")
  add_executable(gr_public_subgraph_durable_tests unittests/public_subgraph_durable.cpp)
  target_link_libraries(gr_public_subgraph_durable_tests PRIVATE nodetool_graph_runner gr_sqlite nlohmann_json::nlohmann_json)
  add_test(NAME gr_public_subgraph_durable_tests
    COMMAND gr_public_subgraph_durable_tests "${NODETOOL_GUEST_BUNDLE}" "${CMAKE_CURRENT_BINARY_DIR}")
  set_tests_properties(gr_public_subgraph_durable_tests PROPERTIES TIMEOUT 300)
  add_executable(gr_public_control_supervisor_tests unittests/public_control_supervisor.cpp)
  target_link_libraries(gr_public_control_supervisor_tests PRIVATE nodetool_graph_runner gr_kernel gr_js)
  add_test(NAME gr_public_control_supervisor_tests
    COMMAND gr_public_control_supervisor_tests "${NODETOOL_GUEST_BUNDLE}")
  set_tests_properties(gr_public_control_supervisor_tests PROPERTIES TIMEOUT 180)
  add_executable(gr_public_invocation_occurrence_tests unittests/public_invocation_occurrence.cpp)
  target_link_libraries(gr_public_invocation_occurrence_tests PRIVATE nodetool_graph_runner nlohmann_json::nlohmann_json)
  add_test(NAME gr_public_invocation_occurrence_tests
    COMMAND gr_public_invocation_occurrence_tests "${NODETOOL_GUEST_BUNDLE}")
  set_tests_properties(gr_public_invocation_occurrence_tests PROPERTIES TIMEOUT 180)
  add_executable(gr_invocation_occurrence_tests unittests/invocation_occurrence.cpp)
  target_link_libraries(gr_invocation_occurrence_tests PRIVATE gr_kernel gr_js)
  add_test(NAME gr_invocation_occurrence_tests COMMAND gr_invocation_occurrence_tests)
  find_program(GR_NODE_EXECUTABLE node REQUIRED)
  add_test(NAME gr_public_runtime_tests
    COMMAND "${GR_NODE_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/check-public-runtime.mjs"
      "$<TARGET_FILE:gr_public_run>" "${NODETOOL_GUEST_BUNDLE}")
  set_tests_properties(gr_public_runtime_tests PROPERTIES TIMEOUT 300)
  add_test(NAME gr_audio_render_tests
    COMMAND "${GR_NODE_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/check-audio-render.mjs"
      "$<TARGET_FILE:gr_public_run>" "${NODETOOL_GUEST_BUNDLE}")
  set_tests_properties(gr_audio_render_tests PROPERTIES TIMEOUT 240)
  add_executable(gr_library_tests unittests/library.cpp)
  target_link_libraries(gr_library_tests PRIVATE nodetool_graph_runner
                        nlohmann_json::nlohmann_json)
  add_test(NAME gr_library_tests COMMAND gr_library_tests "${NODETOOL_GUEST_BUNDLE}")

  # The sqlite capability. When the repository's esbuild is installed, the
  # test also runs the better-sqlite3 wrapper tests, bundled at build time.
  add_executable(gr_sqlite_tests unittests/sqlite.cpp)
  target_link_libraries(gr_sqlite_tests PRIVATE nodetool_graph_runner gr_kernel gr_js)
  # Shared SQLite schema version guard (Decision D4).
  add_executable(gr_sqlite_schema_guard_tests unittests/sqlite_schema_guard.cpp)
  target_link_libraries(gr_sqlite_schema_guard_tests PRIVATE gr_kernel gr_js gr_sqlite)
  add_test(NAME gr_sqlite_schema_guard_tests COMMAND gr_sqlite_schema_guard_tests)
  # GraphRunner::call / callAsync / cancelCall outside a workflow job (Step S5).
  add_executable(gr_runner_call_tests unittests/runner_call.cpp)
  target_link_libraries(gr_runner_call_tests PRIVATE nodetool_graph_runner gr_sqlite
                        nlohmann_json::nlohmann_json Threads::Threads)
  add_test(NAME gr_runner_call_tests COMMAND gr_runner_call_tests)
  # gr::ModuleRuntime: manifest, grants, query_only, cancel and shutdown.
  add_executable(tst_module_runtime unittests/module_runtime.cpp)
  target_link_libraries(tst_module_runtime PRIVATE nodetool_graph_runner gr_sqlite nlohmann_json::nlohmann_json Threads::Threads)
  add_dependencies(tst_module_runtime nodetool-graph-runner)
  target_compile_definitions(tst_module_runtime PRIVATE GR_RUNNER_CLI_PATH="$<TARGET_FILE:nodetool-graph-runner>")
  foreach(case IN ITEMS mismatch hash grant queryonly cancel shutdown serial folders jobguest passthrough afterreply settled reentrant moduleserve)
    add_test(NAME module_runtime_${case} COMMAND tst_module_runtime ${case})
    set_tests_properties(module_runtime_${case} PROPERTIES TIMEOUT 60)
  endforeach()
  # gr::FolderRoots and the root cache of the files and folders capabilities
  # (daemon.md D13): generations, confinement, replace against snapshot.
  add_executable(tst_folder_roots unittests/folder_roots.cpp src/host/paths.cpp)
  target_include_directories(tst_folder_roots PRIVATE include src ${GR_CORE_INCLUDE_DIR})
  target_link_libraries(tst_folder_roots PRIVATE Threads::Threads)
  foreach(case IN ITEMS basic confine reserved threads)
    add_test(NAME folder_roots_${case} COMMAND tst_folder_roots ${case})
    set_tests_properties(folder_roots_${case} PROPERTIES TIMEOUT 60)
  endforeach()
  # QuickJS FolderLockOps adapter and module-serve save/settings/sketch checks.
  if(GR_NODE_EXECUTABLE)
    add_test(NAME gr_documents_folder_lock_ops_tests
      COMMAND "${GR_NODE_EXECUTABLE}" --test
        "${CMAKE_CURRENT_SOURCE_DIR}/guest/modules/documents/folder-lock-ops.test.mjs")
    set_tests_properties(gr_documents_folder_lock_ops_tests PROPERTIES
      ENVIRONMENT "NODETOOL_GRAPH_RUNNER=$<TARGET_FILE:nodetool-graph-runner>;NODETOOL_GRAPH_RUNNER_BIN=$<TARGET_FILE:nodetool-graph-runner>"
      TIMEOUT 180)
  endif()
  find_program(GR_ESBUILD esbuild
    HINTS "${CMAKE_CURRENT_SOURCE_DIR}/../../node_modules/.bin" NO_DEFAULT_PATH)
  if(GR_ESBUILD)
    set(GR_SQLITE_WRAPPER_TEST "${CMAKE_CURRENT_BINARY_DIR}/sqlite-wrapper-test.js")
    add_custom_command(OUTPUT "${GR_SQLITE_WRAPPER_TEST}"
      COMMAND "${GR_ESBUILD}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/sqlite-wrapper.test.mjs"
              --bundle --format=iife --platform=neutral --target=es2022 --log-level=warning
              "--outfile=${GR_SQLITE_WRAPPER_TEST}"
      DEPENDS unittests/sqlite-wrapper.test.mjs guest/host/sqlite.mjs guest/host/node-sqlite.mjs guest/host/sqlite-vec.mjs
      VERBATIM)
    add_custom_target(gr_sqlite_wrapper_test ALL DEPENDS "${GR_SQLITE_WRAPPER_TEST}")
    add_test(NAME gr_sqlite_tests COMMAND gr_sqlite_tests "${GR_SQLITE_WRAPPER_TEST}")
  else()
    message(STATUS "esbuild not found: gr_sqlite_tests runs without the wrapper tests")
    add_test(NAME gr_sqlite_tests COMMAND gr_sqlite_tests)
  endif()
  # The guest's JavaScript environment: modules, timers, Intl, structuredClone.
  add_executable(gr_env_tests unittests/env.cpp)
  target_link_libraries(gr_env_tests PRIVATE nodetool_graph_runner gr_kernel gr_js
                        nlohmann_json::nlohmann_json Threads::Threads)
  if(GR_ESBUILD)
    find_program(GR_NODE node REQUIRED)
    add_test(NAME gr_public_trigger_tests
      COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/verify-public-trigger.mjs"
        "$<TARGET_FILE:gr_public_run>" "${NODETOOL_GUEST_BUNDLE}")
    set(GR_PROCESS_TEST "${CMAKE_CURRENT_BINARY_DIR}/process-memfs-test.js")
    add_custom_target(gr_process_test_bundle ALL
      COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/build-process-memfs.mjs" "${GR_PROCESS_TEST}"
      VERBATIM)
    add_dependencies(gr_env_tests gr_process_test_bundle)
    add_test(NAME gr_env_tests COMMAND gr_env_tests "${NODETOOL_GUEST_BUNDLE}" "${GR_PROCESS_TEST}")
  else()
    add_test(NAME gr_env_tests COMMAND gr_env_tests "${NODETOOL_GUEST_BUNDLE}")
  endif()
  include(cmake/image-codec-tests.cmake)
  include(cmake/url-tests.cmake)
  include(cmake/intl-icu-tests.cmake)
  set(GR_CONTEXT_TEST "${CMAKE_CURRENT_BINARY_DIR}/context-test.mjs")
  add_custom_target(gr_context_test_bundle ALL
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/build-context.mjs" "${GR_CONTEXT_TEST}"
    VERBATIM)
  add_executable(gr_context_tests unittests/context.cpp)
  target_link_libraries(gr_context_tests PRIVATE nodetool_graph_runner gr_kernel gr_js)
  # The installed tesseract's language data, wherever its prefix is.
  set(GR_TEST_TESSDATA "${GR_TESSERACT_PREFIX}/share/tessdata" CACHE PATH "Tesseract data the context tests grant")
  target_compile_definitions(gr_context_tests PRIVATE GR_TEST_TESSDATA="${GR_TEST_TESSDATA}")
  add_dependencies(gr_context_tests gr_context_test_bundle)
  add_test(NAME gr_context_tests COMMAND gr_context_tests "${GR_CONTEXT_TEST}")
  # It times a 5 MB bridge crossing against a wall-clock budget, so it must not
  # share the machine with another test under `ctest -j`.
  set_tests_properties(gr_context_tests PROPERTIES RUN_SERIAL TRUE)
  # A parity bundle of the image module: the default bundle does not admit
  # nodetool.image.TextToImage, whose prediction grant the runner cases use.
  set(GR_ASYNC_CONTEXT_GUEST "${CMAKE_CURRENT_BINARY_DIR}/async-context-guest.js")
  add_custom_target(gr_async_context_guest ALL
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/guest/build.mjs" "${GR_ASYNC_CONTEXT_GUEST}"
            --profile parity --modules @nodetool-ai/image-nodes/nodes/image
    VERBATIM)
  add_dependencies(gr_async_context_tests gr_async_context_guest)
  add_test(NAME gr_async_context_tests COMMAND gr_async_context_tests "${GR_ASYNC_CONTEXT_GUEST}")
  set_tests_properties(gr_async_context_tests PROPERTIES TIMEOUT 300)
  set(GR_PROVIDER_JOBS_TEST "${CMAKE_CURRENT_BINARY_DIR}/provider-jobs-test.mjs")
  add_custom_target(gr_provider_jobs_test_bundle ALL
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/build-context.mjs" "${GR_PROVIDER_JOBS_TEST}"
            "${CMAKE_CURRENT_SOURCE_DIR}/unittests/provider-jobs.test.mjs"
    VERBATIM)
  add_executable(gr_provider_jobs_tests unittests/provider_jobs.cpp)
  target_link_libraries(gr_provider_jobs_tests PRIVATE nodetool_graph_runner gr_kernel gr_js)
  add_dependencies(gr_provider_jobs_tests gr_provider_jobs_test_bundle)
  add_test(NAME gr_provider_jobs_tests COMMAND gr_provider_jobs_tests "${GR_PROVIDER_JOBS_TEST}")
  # Job states and next() waiters, with workers on the process network lane.
  add_executable(gr_provider_job_state_tests unittests/provider_job_state.cpp)
  target_link_libraries(gr_provider_job_state_tests PRIVATE nodetool_graph_runner gr_kernel gr_js
                        nlohmann_json::nlohmann_json Threads::Threads)
  add_test(NAME gr_provider_job_state_tests COMMAND gr_provider_job_state_tests)
  # Provider next() through the asynchronous context transport, the network
  # lane and the public runner (rollout step 4). The runner cases load a
  # parity bundle of the MiniMax nodes, whose endpoint calls run as jobs, and
  # of the image module, whose TextToImage runs on a fake provider.
  add_executable(gr_provider_next_tests unittests/provider_next.cpp)
  target_link_libraries(gr_provider_next_tests PRIVATE nodetool_graph_runner gr_kernel gr_js
                        nlohmann_json::nlohmann_json Threads::Threads)
  set(GR_PROVIDER_NEXT_GUEST "${CMAKE_CURRENT_BINARY_DIR}/provider-next-guest.js")
  add_custom_target(gr_provider_next_guest ALL
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/guest/build.mjs" "${GR_PROVIDER_NEXT_GUEST}"
            --profile parity --modules @nodetool-ai/minimax-nodes,@nodetool-ai/image-nodes/nodes/image
    VERBATIM)
  add_dependencies(gr_provider_next_tests gr_provider_next_guest)
  add_test(NAME gr_provider_next_tests COMMAND gr_provider_next_tests "${GR_PROVIDER_NEXT_GUEST}")
  set_tests_properties(gr_provider_next_tests PROPERTIES TIMEOUT 300)
  set(GR_FAKE_PROVIDERS_TEST "${CMAKE_CURRENT_BINARY_DIR}/fake-providers-test.mjs")
  add_custom_target(gr_fake_providers_test_bundle ALL
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/build-context.mjs" "${GR_FAKE_PROVIDERS_TEST}"
            "${CMAKE_CURRENT_SOURCE_DIR}/unittests/fake-providers.test.mjs"
    VERBATIM)
  add_executable(gr_fake_providers_tests unittests/fake_providers.cpp)
  target_link_libraries(gr_fake_providers_tests PRIVATE nodetool_graph_runner gr_kernel gr_js)
  add_dependencies(gr_fake_providers_tests gr_fake_providers_test_bundle)
  add_test(NAME gr_fake_providers_tests COMMAND gr_fake_providers_tests "${GR_FAKE_PROVIDERS_TEST}")
  set(GR_NODE_CONTEXT_TEST "${CMAKE_CURRENT_BINARY_DIR}/node-context-test.mjs")
  add_custom_target(gr_node_context_test_bundle ALL
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/build-context.mjs" "${GR_NODE_CONTEXT_TEST}"
            "${CMAKE_CURRENT_SOURCE_DIR}/unittests/node-context.test.mjs"
    VERBATIM)
  add_executable(gr_node_context_tests unittests/node_context.cpp)
  target_link_libraries(gr_node_context_tests PRIVATE nodetool_graph_runner gr_kernel gr_js)
  add_dependencies(gr_node_context_tests gr_node_context_test_bundle)
  add_test(NAME gr_node_context_tests COMMAND gr_node_context_tests "${GR_NODE_CONTEXT_TEST}")
  set(GR_HOST_CONTRACT_TEST "${CMAKE_CURRENT_BINARY_DIR}/host-contract-test.mjs")
  add_custom_target(gr_host_contract_test_bundle ALL
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/build-context.mjs" "${GR_HOST_CONTRACT_TEST}"
            "${CMAKE_CURRENT_SOURCE_DIR}/unittests/host-contract.test.mjs"
    VERBATIM)
  add_executable(gr_host_contract_tests unittests/host_contract.cpp)
  target_link_libraries(gr_host_contract_tests PRIVATE nodetool_graph_runner gr_kernel gr_js nlohmann_json::nlohmann_json)
  add_dependencies(gr_host_contract_tests gr_host_contract_test_bundle)
  add_test(NAME gr_host_contract_tests COMMAND gr_host_contract_tests "${GR_HOST_CONTRACT_TEST}")
  set(GR_CONTEXT_MESSAGE_TEST "${CMAKE_CURRENT_BINARY_DIR}/context-message-test.mjs")
  add_custom_target(gr_context_message_test_bundle ALL
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/build-context-messages.mjs" "${GR_CONTEXT_MESSAGE_TEST}"
    VERBATIM)
  add_executable(gr_context_message_tests unittests/context_messages.cpp)
  target_link_libraries(gr_context_message_tests PRIVATE nodetool_graph_runner gr_kernel gr_js)
  add_dependencies(gr_context_message_tests gr_context_message_test_bundle)
  add_test(NAME gr_context_message_tests COMMAND gr_context_message_tests "${GR_CONTEXT_MESSAGE_TEST}")
  set(GR_BLOB_VALUE_TEST "${CMAKE_CURRENT_BINARY_DIR}/blob-value-test.mjs")
  add_custom_target(gr_blob_value_test_bundle ALL
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/build-blob-values.mjs" "${GR_BLOB_VALUE_TEST}"
    VERBATIM)
  add_executable(gr_blob_value_tests unittests/blob_values.cpp)
  target_link_libraries(gr_blob_value_tests PRIVATE nodetool_graph_runner nodetool_jobs nlohmann_json::nlohmann_json)
  add_dependencies(gr_blob_value_tests gr_blob_value_test_bundle)
  add_test(NAME gr_blob_value_tests COMMAND gr_blob_value_tests "${GR_BLOB_VALUE_TEST}")
  include(cmake/context-av-tests.cmake)
  # The asynchronous media and track staging hosts (rollout step 5).
  add_executable(gr_media_async_tests unittests/media_async.cpp)
  target_link_libraries(gr_media_async_tests PRIVATE gr_kernel gr_js nodetool_jobs_test_support PkgConfig::GR_MEDIA
                        Threads::Threads)
  add_test(NAME gr_media_async_tests COMMAND gr_media_async_tests)
  set_tests_properties(gr_media_async_tests PROPERTIES TIMEOUT 600)
  add_executable(gr_media_native_tests unittests/media-native.cpp)
  target_link_libraries(gr_media_native_tests PRIVATE gr_kernel gr_js PkgConfig::GR_MEDIA)
  add_executable(gr_media_native_reference unittests/media-native-reference.cpp)
  target_link_libraries(gr_media_native_reference PRIVATE PkgConfig::GR_MEDIA)
  set(GR_MEDIA_TEST "${CMAKE_CURRENT_BINARY_DIR}/media-native-test.js")
  set(GR_MEDIA_RENDER_TEST "${CMAKE_CURRENT_BINARY_DIR}/media-native-render-test.js")
  set(GR_MEDIA_RENDER_MEDIA_TEST "${CMAKE_CURRENT_BINARY_DIR}/media-native-render-media-test.js")
  add_custom_target(gr_media_native_bundles ALL
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/media-native-build.mjs" "${GR_MEDIA_TEST}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/media-native.test.mjs"
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/media-native-build.mjs" "${GR_MEDIA_RENDER_TEST}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/media-native-render.test.mjs"
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/media-native-build.mjs" "${GR_MEDIA_RENDER_MEDIA_TEST}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/media-native-render-media.test.mjs"
    VERBATIM)
  add_dependencies(gr_media_native_tests gr_media_native_bundles)
  add_test(NAME gr_media_native_tests COMMAND gr_media_native_tests "${GR_MEDIA_TEST}")
  add_test(NAME gr_media_native_render_tests
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/verify-media-render.mjs"
      "$<TARGET_FILE:gr_media_native_tests>" "$<TARGET_FILE:gr_media_native_reference>" "${GR_MEDIA_RENDER_TEST}" still)
  add_test(NAME gr_media_native_render_media_tests
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/verify-media-render.mjs"
      "$<TARGET_FILE:gr_media_native_tests>" "$<TARGET_FILE:gr_media_native_reference>" "${GR_MEDIA_RENDER_MEDIA_TEST}" mixed)
  set(GR_MEDIA_PUBLIC_TEST "${CMAKE_CURRENT_BINARY_DIR}/media-native-public.js")
  add_custom_target(gr_media_native_public_bundle ALL
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/media-native-public-build.mjs" "${GR_MEDIA_PUBLIC_TEST}"
    VERBATIM)
  add_executable(gr_media_native_public_tests unittests/media-native-public.cpp)
  target_link_libraries(gr_media_native_public_tests PRIVATE nodetool_graph_runner nlohmann_json::nlohmann_json)
  add_dependencies(gr_media_native_public_tests gr_media_native_public_bundle)
  add_test(NAME gr_media_native_public_tests
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/media-native-public-verify.mjs"
      "$<TARGET_FILE:gr_media_native_public_tests>" "$<TARGET_FILE:gr_media_native_reference>"
      "${GR_MEDIA_PUBLIC_TEST}" "${CMAKE_CURRENT_BINARY_DIR}/media-native-public-results" image)
  add_executable(gr_timeline_process_tests unittests/timeline-process.cpp)
  target_link_libraries(gr_timeline_process_tests PRIVATE gr_kernel gr_js)
  add_test(NAME gr_timeline_process_tests
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/timeline-process-verify.mjs"
      "$<TARGET_FILE:gr_timeline_process_tests>" "${CMAKE_CURRENT_BINARY_DIR}/timeline-process-parity")
  set(GR_FILE_HANDLE_TEST "${CMAKE_CURRENT_BINARY_DIR}/file-handle-test.js")
  add_custom_target(gr_file_handle_test_bundle ALL
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/file-handle-build.mjs" "${GR_FILE_HANDLE_TEST}"
    VERBATIM)
  add_executable(gr_file_handle_tests unittests/file-handle.cpp)
  target_link_libraries(gr_file_handle_tests PRIVATE gr_kernel gr_js)
  if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
    target_compile_definitions(gr_file_handle_tests PRIVATE GR_FILE_HANDLE_WRAP_IO)
    target_link_options(gr_file_handle_tests PRIVATE -Wl,--wrap=read -Wl,--wrap=pread)
  endif()
  add_dependencies(gr_file_handle_tests gr_file_handle_test_bundle)
  add_test(NAME gr_file_handle_tests COMMAND gr_file_handle_tests "${GR_FILE_HANDLE_TEST}")
  add_executable(gr_models_tests unittests/models.cpp)
  target_link_libraries(gr_models_tests PRIVATE gr_kernel gr_js Threads::Threads)
  set(GR_MODELS_TEST "${CMAKE_CURRENT_BINARY_DIR}/models-test.js")
  set(GR_MODELS_IMPORT_TEST "${CMAKE_CURRENT_BINARY_DIR}/models-import-test.js")
  add_custom_target(gr_models_test_bundle ALL
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/models-build.mjs" "${GR_MODELS_TEST}"
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/models-build.mjs" "${GR_MODELS_IMPORT_TEST}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/models-import.test.mjs"
    VERBATIM)
  add_dependencies(gr_models_tests gr_models_test_bundle)
  add_test(NAME gr_models_tests COMMAND gr_models_tests "${GR_MODELS_TEST}")
  add_test(NAME gr_models_import_tests COMMAND gr_models_tests "${GR_MODELS_IMPORT_TEST}" --no-sqlite)
  # The image and gpu capabilities against the shader catalog
  # (node guest/host/gpu-catalog.mjs build/gpu-catalog.json). GPU cases use
  # lavapipe when it is installed, so they need no hardware GPU.
  set(NODETOOL_GPU_CATALOG "${CMAKE_CURRENT_SOURCE_DIR}/build/gpu-catalog.json"
      CACHE FILEPATH "Shader catalog the gpu tests load")
  add_custom_target(gr_gpu_catalog ALL
    COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/guest/host/gpu-catalog.mjs" "${NODETOOL_GPU_CATALOG}"
    VERBATIM)
  add_executable(gr_gpu_tests unittests/gpu.cpp)
  target_link_libraries(gr_gpu_tests PRIVATE nodetool_graph_runner gr_kernel gr_js nlohmann_json::nlohmann_json)
  add_dependencies(gr_gpu_tests gr_gpu_catalog)
  if(GR_ESBUILD)
    set(GR_RENDER_TEST "${CMAKE_CURRENT_BINARY_DIR}/render-test.js")
    add_custom_target(gr_render_test_bundle ALL
      COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/build-render.mjs" "${GR_RENDER_TEST}"
      VERBATIM)
    add_dependencies(gr_gpu_tests gr_render_test_bundle)
  endif()
  add_test(NAME gr_gpu_tests COMMAND gr_gpu_tests "${NODETOOL_GPU_CATALOG}" "${GR_RENDER_TEST}")
  # Realtime LiveSession runner API, slots and SlotWrite node integration suite (WP19 #7410).
  add_executable(gr_live_session_tests unittests/live_session.cpp)
  target_include_directories(gr_live_session_tests PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
  target_link_libraries(gr_live_session_tests PRIVATE nodetool_graph_runner gr_kernel gr_js nodetool_realtime_live
                        nlohmann_json::nlohmann_json Threads::Threads)
  add_dependencies(gr_live_session_tests gr_gpu_catalog)
  if(GR_ESBUILD)
    set(GR_LIVE_SESSION_BUNDLE "${CMAKE_CURRENT_BINARY_DIR}/live-session-test.js")
    add_custom_command(
      OUTPUT "${GR_LIVE_SESSION_BUNDLE}"
      COMMAND "${GR_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/unittests/build-live-session.mjs" "${GR_LIVE_SESSION_BUNDLE}"
      DEPENDS
        "${CMAKE_CURRENT_SOURCE_DIR}/unittests/build-live-session.mjs"
        "${CMAKE_CURRENT_SOURCE_DIR}/unittests/live-session-nodes.mjs"
        "${CMAKE_CURRENT_SOURCE_DIR}/guest/entry.mjs"
        "${CMAKE_CURRENT_SOURCE_DIR}/guest/realtime-compiler.mjs"
      VERBATIM)
    add_custom_target(gr_live_session_bundle ALL DEPENDS "${GR_LIVE_SESSION_BUNDLE}")
    add_dependencies(gr_live_session_tests gr_live_session_bundle)
    add_test(NAME gr_live_session_tests COMMAND gr_live_session_tests "${GR_LIVE_SESSION_BUNDLE}" "${NODETOOL_GPU_CATALOG}")
    set_tests_properties(gr_live_session_tests PROPERTIES TIMEOUT 180)
  endif()
  set(_lavapipe /usr/share/vulkan/icd.d/lvp_icd.json)
  if(EXISTS ${_lavapipe})
    set_tests_properties(gr_gpu_tests PROPERTIES
      ENVIRONMENT "VK_ICD_FILENAMES=${_lavapipe};VK_DRIVER_FILES=${_lavapipe}")
  endif()
  # Texture sharing (src/host/gpu_share.h): the frame ring, and shareable
  # textures on the device. The build's sharing backend must work where
  # there is one. Without one, or without GPU support, the device must
  # refuse with a reason.
  add_executable(gr_gpu_share_tests unittests/gpu_share.cpp)
  target_link_libraries(gr_gpu_share_tests PRIVATE gr_gpu_device)
  set(_share_args "")
  if(NOT NODETOOL_GRAPH_RUNNER_GPU)
    set(_share_args --no-gpu)
  elseif(NOT NODETOOL_GPU_SHARE_BACKEND STREQUAL "none")
    set(_share_args --require-sharing)
  endif()
  add_test(NAME gr_gpu_share_tests COMMAND gr_gpu_share_tests ${_share_args})
  if(EXISTS ${_lavapipe})
    set_tests_properties(gr_gpu_share_tests PROPERTIES
      ENVIRONMENT "VK_ICD_FILENAMES=${_lavapipe};VK_DRIVER_FILES=${_lavapipe}")
    # The same run under the Vulkan validation layer, which checks the image
    # layouts and queue family transfers of publish() and reclaim().
    set(_validation /usr/share/vulkan/explicit_layer.d/VkLayer_khronos_validation.json)
    if(EXISTS ${_validation} AND NODETOOL_GPU_SHARE_BACKEND STREQUAL "vulkan" AND NOT CMAKE_CXX_FLAGS MATCHES "-fsanitize")
      add_test(NAME gr_gpu_share_validation_tests COMMAND gr_gpu_share_tests ${_share_args})
      set_tests_properties(gr_gpu_share_validation_tests PROPERTIES
        ENVIRONMENT "VK_ICD_FILENAMES=${_lavapipe};VK_DRIVER_FILES=${_lavapipe};VK_INSTANCE_LAYERS=VK_LAYER_KHRONOS_validation"
        FAIL_REGULAR_EXPRESSION "Validation Error")
    endif()
  endif()
  include(unittests/canvas.cmake)
  include(unittests/webassembly.cmake)

  # Sanitizer builds run the guest significantly slower (a bundle load takes
  # ~25 s under ASan and ~35 s under TSan), so each test's TIMEOUT is scaled.
  # ctest's --timeout does not override a test's own TIMEOUT property.
  if(CMAKE_CXX_FLAGS MATCHES "-fsanitize=thread")
    set(_gr_timeout_scale 4)
  elseif(CMAKE_CXX_FLAGS MATCHES "-fsanitize=")
    set(_gr_timeout_scale 2)
  else()
    set(_gr_timeout_scale 1)
  endif()
  if(_gr_timeout_scale GREATER 1)
    get_property(_gr_tests DIRECTORY PROPERTY TESTS)
    foreach(_gr_test IN LISTS _gr_tests)
      get_test_property(${_gr_test} TIMEOUT _gr_timeout)
      if(_gr_timeout)
        math(EXPR _gr_timeout "${_gr_timeout} * ${_gr_timeout_scale}")
        set_tests_properties(${_gr_test} PROPERTIES TIMEOUT ${_gr_timeout})
      endif()
    endforeach()
  endif()
endif()
