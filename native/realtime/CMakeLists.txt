cmake_minimum_required(VERSION 3.24)
project(NodeToolRealtime LANGUAGES C CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
include(CTest)
find_package(Threads REQUIRED)
include(FetchContent)
# The audio device layer and the allocation counter of the realtime tests.
if(NOT TARGET nodetool_audio_io)
  add_subdirectory(../audio-io ${CMAKE_CURRENT_BINARY_DIR}/audio-io)
endif()
if(NOT TARGET nlohmann_json::nlohmann_json)
  FetchContent_Declare(nlohmann_json
    URL https://github.com/nlohmann/json/releases/download/v3.11.3/json.tar.xz
    URL_HASH SHA256=d6c65aca6b1ed68e7a182f4757257b107ae403032760ed6ef121c9d55e81757d)
  FetchContent_MakeAvailable(nlohmann_json)
endif()
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS schema/plan-v1.schema.json)
file(READ ${CMAKE_CURRENT_SOURCE_DIR}/schema/plan-v1.schema.json NT_PLAN_SCHEMA)
# MSVC limits each literal token. Adjacent raw literals preserve the same JSON.
string(REPLACE "\n" ")nt_schema\"\nR\"nt_schema(" NT_PLAN_SCHEMA "${NT_PLAN_SCHEMA}")
configure_file(src/plan_schema.h.in generated/plan_schema.h @ONLY)
add_library(nodetool_realtime STATIC src/plan.cpp src/control.cpp src/math.cpp src/audio.cpp src/dsp.cpp src/render.cpp src/offline_clock.cpp src/analysis.cpp)
target_include_directories(nodetool_realtime PUBLIC include PRIVATE ${CMAKE_CURRENT_BINARY_DIR}/generated)
target_link_libraries(nodetool_realtime PUBLIC nlohmann_json::nlohmann_json Threads::Threads)
add_library(nodetool_realtime_offline STATIC src/offline.cpp src/offline_cli.cpp src/offline_slots.cpp)
target_link_libraries(nodetool_realtime_offline PUBLIC nodetool_realtime)
add_executable(nodetool-realtime src/offline_main.cpp)
target_link_libraries(nodetool-realtime PRIVATE nodetool_realtime_offline)
option(NT_REALTIME_OFFLINE_GPU "Build the provisional private-device offline renderer" OFF)
add_executable(realtime-plan-test tests/plan_test.cpp)
target_link_libraries(realtime-plan-test PRIVATE nodetool_realtime)
target_compile_definitions(realtime-plan-test PRIVATE NT_FIXTURES="${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures")
add_test(NAME realtime-plan-loader COMMAND realtime-plan-test)
set_tests_properties(realtime-plan-loader PROPERTIES TIMEOUT 60)
add_executable(realtime-control-test tests/control_test.cpp)
target_link_libraries(realtime-control-test PRIVATE nodetool_realtime)
target_link_libraries(realtime-control-test PRIVATE nodetool_audio_io_test_support)
add_test(NAME realtime-control COMMAND realtime-control-test)
set_tests_properties(realtime-control PROPERTIES TIMEOUT 60)
add_executable(realtime-audio-test tests/audio_test.cpp)
target_link_libraries(realtime-audio-test PRIVATE nodetool_realtime)
target_link_libraries(realtime-audio-test PRIVATE nodetool_audio_io_test_support)
add_test(NAME realtime-audio-executor COMMAND realtime-audio-test)
set_tests_properties(realtime-audio-executor PROPERTIES TIMEOUT 120)
add_executable(realtime-wasm-audio-bridge-test tests/wasm_audio_bridge_test.cpp wasm/audio_wasm.cpp)
target_link_libraries(realtime-wasm-audio-bridge-test PRIVATE nodetool_realtime nodetool_audio_io_test_support)
add_test(NAME realtime-wasm-audio-bridge COMMAND realtime-wasm-audio-bridge-test)
set_tests_properties(realtime-wasm-audio-bridge PROPERTIES TIMEOUT 60)
add_executable(realtime-dsp-c-test tests/dsp_c_test.c)
target_link_libraries(realtime-dsp-c-test PRIVATE nodetool_realtime)
add_test(NAME realtime-dsp-c-abi COMMAND realtime-dsp-c-test)
add_executable(realtime-render-test tests/render_test.cpp)
target_link_libraries(realtime-render-test PRIVATE nodetool_realtime)
target_link_libraries(realtime-render-test PRIVATE nodetool_audio_io_test_support)
add_test(NAME realtime-render-schedule COMMAND realtime-render-test)
set_tests_properties(realtime-render-schedule PROPERTIES TIMEOUT 120)
add_executable(realtime-offline-clock-test tests/offline_clock_test.cpp)
target_link_libraries(realtime-offline-clock-test PRIVATE nodetool_realtime)
add_test(NAME realtime-offline-clock COMMAND realtime-offline-clock-test)
set_tests_properties(realtime-offline-clock PROPERTIES TIMEOUT 60)
add_executable(realtime-offline-test tests/offline_test.cpp)
target_link_libraries(realtime-offline-test PRIVATE nodetool_realtime_offline)
target_compile_definitions(realtime-offline-test PRIVATE NT_FIXTURES="${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures")
add_test(NAME realtime-offline-driver COMMAND realtime-offline-test)
set_tests_properties(realtime-offline-driver PROPERTIES TIMEOUT 60)
# WP12 live session core: the prepare and audio render threads, the
# buffered driver and the playback device.
add_library(nodetool_realtime_live STATIC src/live_session.cpp src/params.cpp src/continuity.cpp src/visual_clock.cpp src/submit_gate.cpp src/render_loop.cpp src/live_bench.cpp)
target_link_libraries(nodetool_realtime_live PUBLIC nodetool_realtime nodetool_audio_io Threads::Threads ${CMAKE_DL_LIBS})
if(WIN32)
  target_compile_definitions(nodetool_realtime_live PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN)
  target_link_libraries(nodetool_realtime_live PRIVATE avrt)
elseif(APPLE)
  target_link_libraries(nodetool_realtime_live PRIVATE
    "-framework CoreAudio" "-framework AudioToolbox" "-framework CoreFoundation")
endif()
# `live bench` in the CLI (WP15).
target_link_libraries(nodetool-realtime PRIVATE nodetool_realtime_live)
target_compile_definitions(nodetool-realtime PRIVATE NT_REALTIME_LIVE_BENCH=1)
if(NT_REALTIME_OFFLINE_GPU)
  include(cmake/offline-gpu.cmake)
endif()
# Section 15 stall test: the worker sleeps 500 ms during a null-device
# session, and the run meets the section 13 audio and frame budgets.
add_test(NAME realtime-live-stall COMMAND nodetool-realtime live bench
  ${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/offline-audio.json --profile stall --seconds 6 --null-audio --null-gpu
  --budget ${CMAKE_CURRENT_SOURCE_DIR}/budgets/live-null.json)
add_test(NAME realtime-live-bench-swap COMMAND nodetool-realtime live bench
  ${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/offline-audio.json --profile swap --seconds 3 --null-audio --null-gpu
  --budget ${CMAKE_CURRENT_SOURCE_DIR}/budgets/live-null.json)
add_test(NAME realtime-live-bench-gpu-null COMMAND nodetool-realtime live bench
  ${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/offline-audio.json --profile gpu --seconds 2 --null-audio --null-gpu
  --budget ${CMAKE_CURRENT_SOURCE_DIR}/budgets/live-null.json)
# The budget check fails on a budget no run meets (audio and frame proof).
add_test(NAME realtime-live-bench-budget-check COMMAND nodetool-realtime live bench
  ${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/offline-audio.json --profile idle --seconds 1 --null-audio --null-gpu
  --budget ${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/budget-unreachable.json)
add_test(NAME realtime-live-bench-frame-budget-check COMMAND nodetool-realtime live bench
  ${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/offline-audio.json --profile idle --seconds 1 --null-audio --null-gpu
  --budget ${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/budget-frame-unreachable.json)
set_tests_properties(realtime-live-stall realtime-live-bench-swap realtime-live-bench-gpu-null PROPERTIES TIMEOUT 60)
set_tests_properties(realtime-live-bench-budget-check PROPERTIES TIMEOUT 60
  PASS_REGULAR_EXPRESSION "budget miss: minimum ring fill")
set_tests_properties(realtime-live-bench-frame-budget-check PROPERTIES TIMEOUT 60
  PASS_REGULAR_EXPRESSION "budget miss: mean frame interval")
add_executable(realtime-live-test tests/live_test.cpp)
target_link_libraries(realtime-live-test PRIVATE nodetool_realtime_live nodetool_audio_io_test_support)
add_test(NAME realtime-live COMMAND realtime-live-test)
set_tests_properties(realtime-live PROPERTIES TIMEOUT 120)
add_executable(realtime-params-test tests/params_test.cpp)
target_link_libraries(realtime-params-test PRIVATE nodetool_realtime_live)
add_test(NAME realtime-params COMMAND realtime-params-test)
add_executable(realtime-swap-state-test tests/swap_state_test.cpp)
target_link_libraries(realtime-swap-state-test PRIVATE nodetool_realtime_live nodetool_audio_io_test_support)
add_test(NAME realtime-swap-state COMMAND realtime-swap-state-test)
set_tests_properties(realtime-params PROPERTIES TIMEOUT 120)
add_executable(realtime-render-loop-test tests/render_loop_test.cpp)
target_link_libraries(realtime-render-loop-test PRIVATE nodetool_realtime_live nodetool_audio_io_test_support)
add_test(NAME realtime-render-loop COMMAND realtime-render-loop-test)
set_tests_properties(realtime-render-loop PROPERTIES TIMEOUT 120)
add_executable(realtime-analysis-test tests/analysis_test.cpp)
target_link_libraries(realtime-analysis-test PRIVATE nodetool_realtime_live nodetool_realtime_offline nodetool_audio_io_test_support)
target_compile_definitions(realtime-analysis-test PRIVATE NT_FIXTURES="${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures")
add_test(NAME realtime-analysis COMMAND realtime-analysis-test)
set_tests_properties(realtime-analysis PROPERTIES TIMEOUT 120)
foreach(target nodetool_realtime nodetool_realtime_offline nodetool-realtime nodetool_realtime_live realtime-live-test realtime-params-test realtime-swap-state-test realtime-render-loop-test realtime-analysis-test realtime-plan-test realtime-control-test realtime-audio-test realtime-wasm-audio-bridge-test realtime-dsp-c-test realtime-render-test realtime-offline-clock-test realtime-offline-test)
  if(MSVC)
    target_compile_options(${target} PRIVATE /W4 /fp:strict)
  else()
    target_compile_options(${target} PRIVATE -Wall -Wextra -fno-fast-math -ffp-contract=off)
  endif()
endforeach()

option(NT_REALTIME_BUILD_SPIKES "Build the standalone M0 preparation programs" ON)
if(NT_REALTIME_BUILD_SPIKES)
find_program(NODE_EXECUTABLE node REQUIRED)
add_test(NAME realtime-worklet-timing COMMAND ${NODE_EXECUTABLE} --test
  ${CMAKE_CURRENT_SOURCE_DIR}/spike/audio-worklet/timing.test.mjs)
add_test(NAME realtime-sync-analysis COMMAND ${NODE_EXECUTABLE} --test
  ${CMAKE_CURRENT_SOURCE_DIR}/spike/sync/analyze.test.mjs)

add_executable(realtime-audio-core-test spike/buffered-audio/core_test.cpp)
target_link_libraries(realtime-audio-core-test PRIVATE nodetool_audio_io Threads::Threads)
add_test(NAME realtime-audio-core COMMAND realtime-audio-core-test)
add_executable(realtime-visual-clock-test spike/visual-clock/clock_test.cpp)
add_test(NAME realtime-visual-clock COMMAND realtime-visual-clock-test)

add_executable(realtime-audio-spike spike/buffered-audio/driver.cpp)
add_executable(realtime-audio-conversion spike/buffered-audio/conversion.cpp)
target_link_libraries(realtime-audio-conversion PRIVATE nodetool_audio_io Threads::Threads ${CMAKE_DL_LIBS})
add_test(NAME realtime-audio-conversion COMMAND realtime-audio-conversion)
target_link_libraries(realtime-audio-spike PRIVATE nodetool_audio_io nodetool_audio_io_test_support Threads::Threads ${CMAKE_DL_LIBS})
if(WIN32)
  target_compile_definitions(realtime-audio-spike PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN)
  target_link_libraries(realtime-audio-spike PRIVATE avrt)
elseif(APPLE)
  target_link_libraries(realtime-audio-conversion PRIVATE
    "-framework CoreAudio" "-framework AudioToolbox" "-framework CoreFoundation")
  target_link_libraries(realtime-audio-spike PRIVATE
    "-framework CoreAudio" "-framework AudioToolbox" "-framework CoreFoundation")
endif()
foreach(target realtime-visual-clock-test realtime-audio-core-test realtime-audio-spike realtime-audio-conversion)
  if(MSVC)
    target_compile_options(${target} PRIVATE /W4 /fp:strict)
  else()
    target_compile_options(${target} PRIVATE -Wall -Wextra -fno-fast-math -ffp-contract=off)
  endif()
endforeach()
add_test(NAME realtime-audio-null COMMAND realtime-audio-spike --seconds 2 --profile swap)
add_test(NAME realtime-audio-stall COMMAND realtime-audio-spike --seconds 6 --profile stall)
add_test(NAME realtime-audio-invalid-duration COMMAND realtime-audio-spike --seconds nan)
set_tests_properties(realtime-audio-invalid-duration PROPERTIES WILL_FAIL TRUE)
set_tests_properties(realtime-visual-clock realtime-audio-conversion realtime-audio-core realtime-audio-null realtime-audio-stall
  realtime-audio-invalid-duration realtime-worklet-timing realtime-sync-analysis PROPERTIES TIMEOUT 30)

option(NT_REALTIME_BUILD_MACOS_SURFACE_SPIKE "Build macOS Qt+wgpu M0 surface and sync spikes (WP01/WP04)" OFF)
if(APPLE AND NT_REALTIME_BUILD_MACOS_SURFACE_SPIKE)
  if(NOT TARGET nt_realtime_wgpu)
    message(FATAL_ERROR "NT_REALTIME_BUILD_MACOS_SURFACE_SPIKE requires -DNT_REALTIME_OFFLINE_GPU=ON for wgpu-native and the shader catalog")
  endif()
  enable_language(OBJCXX)
  find_package(Qt6 REQUIRED COMPONENTS Widgets)
  add_executable(realtime-wp01-surface-spike
    spike/qt-wgpu-surface/wp01_surface.cpp
    spike/qt-wgpu-surface/metal_layer.mm)
  target_link_libraries(realtime-wp01-surface-spike PRIVATE
    nodetool_realtime_live nt_realtime_wgpu Qt6::Widgets
    "-framework AppKit" "-framework QuartzCore" "-framework Metal" "-framework Foundation")
  target_compile_definitions(realtime-wp01-surface-spike PRIVATE NT_GPU_CATALOG="${NT_GPU_CATALOG}")
  target_compile_options(realtime-wp01-surface-spike PRIVATE -Wall -Wextra -fno-fast-math -ffp-contract=off)
  set_source_files_properties(spike/qt-wgpu-surface/metal_layer.mm PROPERTIES COMPILE_OPTIONS "-fobjc-arc")
  add_dependencies(realtime-wp01-surface-spike realtime-gpu-catalog)

  add_executable(realtime-wp04-sync-spike
    spike/sync/wp04_sync.cpp
    spike/qt-wgpu-surface/metal_layer.mm)
  target_link_libraries(realtime-wp04-sync-spike PRIVATE
    nodetool_realtime_live nodetool_audio_io nt_realtime_wgpu Qt6::Widgets
    "-framework AppKit" "-framework QuartzCore" "-framework Metal" "-framework Foundation"
    "-framework CoreAudio" "-framework AudioToolbox" "-framework CoreFoundation")
  target_compile_options(realtime-wp04-sync-spike PRIVATE -Wall -Wextra -fno-fast-math -ffp-contract=off)
endif()
endif()
