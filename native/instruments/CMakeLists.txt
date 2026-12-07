cmake_minimum_required(VERSION 3.22)
project(NodeToolInstruments VERSION 1.0.0 LANGUAGES C CXX)
if(APPLE)
    enable_language(OBJCXX)
endif()
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)
enable_testing()
include(../cmake/Juce.cmake)
option(NT_INSTRUMENTS_PLUGIN_FORMATS "Add original VST3/AU/Standalone targets" OFF)
set(nt_plugin_formats VST3 Standalone)
if(APPLE)
    list(APPEND nt_plugin_formats AU)
endif()
add_library(nt_instruments_juce STATIC)
target_link_libraries(nt_instruments_juce PRIVATE
    juce::juce_audio_utils juce::juce_dsp juce::juce_gui_extra)
# Share headers/configuration without compiling JUCE modules in every synth.
target_include_directories(nt_instruments_juce PUBLIC
    ${JUCE_MODULES_DIR} ${CMAKE_CURRENT_SOURCE_DIR}/include)
target_compile_definitions(nt_instruments_juce PUBLIC
    JUCE_GLOBAL_MODULE_SETTINGS_INCLUDED=1 JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0 JUCE_DISPLAY_SPLASH_SCREEN=0
    JUCE_REPORT_APP_USAGE=0 JUCE_MODAL_LOOPS_PERMITTED=0)
add_subdirectory(prophetx)
add_subdirectory(rhodex)
add_subdirectory(hammondx)
add_subdirectory(grainy)
add_subdirectory(dxxx)
add_subdirectory(dreadx)
add_subdirectory(junox)
add_subdirectory(guitarx)
add_subdirectory(choirx)
add_subdirectory(moogx)
add_subdirectory(bassx)
add_subdirectory(drumx)
add_subdirectory(impactx)
add_subdirectory(physix)
add_subdirectory(worldx)
add_subdirectory(fablesynth-ui)

foreach(device IN ITEMS prophetx rhodex hammondx grainy dxxx dreadx junox guitarx choirx moogx bassx drumx impactx physix worldx)
    target_compile_definitions(nt_instrument_${device} PRIVATE NT_JUCE_IN_PROCESS=1)
endforeach()

# Timeline adds this directory EXCLUDE_FROM_ALL for the instrument libraries
# and covers them with juce_instrument_* tests, so tst_instruments and its
# tests exist only in a standalone instruments build.
if(PROJECT_IS_TOP_LEVEL)
    juce_add_console_app(tst_instruments PRODUCT_NAME "tst_instruments")
    target_sources(tst_instruments PRIVATE tests/tst_instruments.cpp)
    target_link_libraries(tst_instruments PRIVATE
        nt_instrument_prophetx
        nt_instrument_rhodex
        nt_instrument_hammondx
        nt_instrument_grainy
        nt_instrument_dxxx
        nt_instrument_dreadx
        nt_instrument_junox
        nt_instrument_guitarx
        nt_instrument_choirx
        nt_instrument_moogx
        nt_instrument_bassx
        nt_instrument_drumx
        nt_instrument_impactx
        nt_instrument_physix
        nt_instrument_worldx
    )
    add_test(NAME instrument_prophetx COMMAND tst_instruments prophetx)
    set_tests_properties(instrument_prophetx PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME instrument_rhodex COMMAND tst_instruments rhodex)
    set_tests_properties(instrument_rhodex PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME instrument_hammondx COMMAND tst_instruments hammondx)
    set_tests_properties(instrument_hammondx PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME instrument_grainy COMMAND tst_instruments grainy)
    set_tests_properties(instrument_grainy PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME instrument_dxxx COMMAND tst_instruments dxxx)
    set_tests_properties(instrument_dxxx PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME instrument_dreadx COMMAND tst_instruments dreadx)
    set_tests_properties(instrument_dreadx PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME instrument_junox COMMAND tst_instruments junox)
    set_tests_properties(instrument_junox PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME instrument_guitarx COMMAND tst_instruments guitarx)
    set_tests_properties(instrument_guitarx PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME instrument_choirx COMMAND tst_instruments choirx)
    set_tests_properties(instrument_choirx PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME instrument_moogx COMMAND tst_instruments moogx)
    set_tests_properties(instrument_moogx PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME instrument_bassx COMMAND tst_instruments bassx)
    set_tests_properties(instrument_bassx PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME instrument_drumx COMMAND tst_instruments drumx)
    set_tests_properties(instrument_drumx PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME instrument_impactx COMMAND tst_instruments impactx)
    set_tests_properties(instrument_impactx PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME instrument_physix COMMAND tst_instruments physix)
    set_tests_properties(instrument_physix PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME instrument_worldx COMMAND tst_instruments worldx)
    set_tests_properties(instrument_worldx PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME editor_prophetx COMMAND tst_instruments prophetx --editor)
    set_tests_properties(editor_prophetx PROPERTIES SKIP_RETURN_CODE 77 ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME editor_rhodex COMMAND tst_instruments rhodex --editor)
    set_tests_properties(editor_rhodex PROPERTIES SKIP_RETURN_CODE 77 ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME editor_hammondx COMMAND tst_instruments hammondx --editor)
    set_tests_properties(editor_hammondx PROPERTIES SKIP_RETURN_CODE 77 ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME editor_grainy COMMAND tst_instruments grainy --editor)
    set_tests_properties(editor_grainy PROPERTIES SKIP_RETURN_CODE 77 ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME editor_dxxx COMMAND tst_instruments dxxx --editor)
    set_tests_properties(editor_dxxx PROPERTIES SKIP_RETURN_CODE 77 ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME editor_dreadx COMMAND tst_instruments dreadx --editor)
    set_tests_properties(editor_dreadx PROPERTIES SKIP_RETURN_CODE 77 ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME editor_junox COMMAND tst_instruments junox --editor)
    set_tests_properties(editor_junox PROPERTIES SKIP_RETURN_CODE 77 ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME editor_guitarx COMMAND tst_instruments guitarx --editor)
    set_tests_properties(editor_guitarx PROPERTIES SKIP_RETURN_CODE 77 ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME editor_choirx COMMAND tst_instruments choirx --editor)
    set_tests_properties(editor_choirx PROPERTIES SKIP_RETURN_CODE 77 ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME editor_moogx COMMAND tst_instruments moogx --editor)
    set_tests_properties(editor_moogx PROPERTIES SKIP_RETURN_CODE 77 ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME editor_bassx COMMAND tst_instruments bassx --editor)
    set_tests_properties(editor_bassx PROPERTIES SKIP_RETURN_CODE 77 ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME editor_drumx COMMAND tst_instruments drumx --editor)
    set_tests_properties(editor_drumx PROPERTIES SKIP_RETURN_CODE 77 ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME editor_impactx COMMAND tst_instruments impactx --editor)
    set_tests_properties(editor_impactx PROPERTIES SKIP_RETURN_CODE 77 ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME editor_physix COMMAND tst_instruments physix --editor)
    set_tests_properties(editor_physix PROPERTIES SKIP_RETURN_CODE 77 ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    add_test(NAME editor_worldx COMMAND tst_instruments worldx --editor)
    set_tests_properties(editor_worldx PROPERTIES SKIP_RETURN_CODE 77 ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
endif()

# Host tests share the JUCE instance. Reuse prebuilt fixtures for bundle-free runs.
option(NT_INSTRUMENTS_HOST_TESTS "Include VST host tests" OFF)
if(NT_INSTRUMENTS_HOST_TESTS)
    set(VSTHOST_BUILD_TEST_PLUGINS OFF CACHE BOOL "Build bundled test fixtures")
    set(VSTHOST_TEST_FIXTURE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../vst-host/build" CACHE PATH "Existing fixture build")
    add_subdirectory(../vst-host vst-host EXCLUDE_FROM_ALL)
endif()
