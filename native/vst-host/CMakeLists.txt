cmake_minimum_required(VERSION 3.22)
# Windows: link the C++ runtime statically, so the helper needs no VC++ redistributable.
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")

project(NodeToolVstHost VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
enable_testing()

include(${CMAKE_CURRENT_LIST_DIR}/../cmake/Juce.cmake)

set(VSTHOST_DEFS
    JUCE_PLUGINHOST_VST3=1 JUCE_PLUGINHOST_AU=$<BOOL:${APPLE}> JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0
    NODETOOL_VSTHOST_VERSION="${PROJECT_VERSION}")
if(WIN32)
    list(APPEND VSTHOST_DEFS NOMINMAX)
endif()
set(VSTHOST_LIBS
    juce::juce_audio_processors
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags)

if(APPLE)
    list(APPEND VSTHOST_LIBS "-framework AudioUnit" "-framework CoreAudioKit")
endif()

juce_add_console_app(NodeToolVstHost PRODUCT_NAME "NodeToolVstHost")
target_sources(NodeToolVstHost PRIVATE source/VstHostMain.cpp source/VstHost.cpp)
if(APPLE)
    enable_language(OBJCXX)
    target_sources(NodeToolVstHost PRIVATE source/MacApplication.mm source/NativeSnapshot.mm)
endif()
target_compile_definitions(NodeToolVstHost PRIVATE ${VSTHOST_DEFS})
target_link_libraries(NodeToolVstHost PRIVATE ${VSTHOST_LIBS})

option(VSTHOST_BUILD_TESTS "Build vst_host_test and its test instrument" ON)
if(VSTHOST_BUILD_TESTS)
    option(VSTHOST_BUILD_TEST_PLUGINS "Build bundled test fixtures" ON)
    set(VSTHOST_TEST_FIXTURE_DIR "${CMAKE_CURRENT_BINARY_DIR}" CACHE PATH "Existing test fixture build directory")
    if(VSTHOST_BUILD_TEST_PLUGINS)
        # A sine instrument the test loads, so CI needs no third-party plug-in.
        juce_add_plugin(ToneInstrument
            PRODUCT_NAME "NodeTool Test Tone"
            COMPANY_NAME "NodeTool"
            PLUGIN_MANUFACTURER_CODE Ndtl
            PLUGIN_CODE Tone
            FORMATS VST3
            IS_SYNTH TRUE
            NEEDS_MIDI_INPUT TRUE
            COPY_PLUGIN_AFTER_BUILD FALSE)
        set_target_properties(ToneInstrument PROPERTIES OBJCXX_VISIBILITY_PRESET hidden)
        target_sources(ToneInstrument PRIVATE test/tone/ToneInstrument.cpp)
        target_compile_definitions(ToneInstrument PUBLIC
            JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0 JUCE_VST3_CAN_REPLACE_VST2=0)
        target_link_libraries(ToneInstrument PRIVATE
            juce::juce_audio_utils
            juce::juce_recommended_config_flags
            juce::juce_recommended_warning_flags)

        # A stereo gain audio effect the test loads, so CI needs no third-party plug-in.
        juce_add_plugin(GainEffect
            PRODUCT_NAME "NodeTool Test Gain"
            COMPANY_NAME "NodeTool"
            PLUGIN_MANUFACTURER_CODE Ndtl
            PLUGIN_CODE Gain
            FORMATS VST3
            IS_SYNTH FALSE
            NEEDS_MIDI_INPUT FALSE
            COPY_PLUGIN_AFTER_BUILD FALSE)
        set_target_properties(GainEffect PROPERTIES OBJCXX_VISIBILITY_PRESET hidden)
        target_sources(GainEffect PRIVATE test/gain/GainEffect.cpp)
        target_compile_definitions(GainEffect PUBLIC
            JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0 JUCE_VST3_CAN_REPLACE_VST2=0)
        target_link_libraries(GainEffect PRIVATE
            juce::juce_audio_utils
            juce::juce_recommended_config_flags
            juce::juce_recommended_warning_flags)

    endif()

    # Compile the JSON-line server for protocol tests without building the application target.
    juce_add_console_app(tst_vsthostprotocol PRODUCT_NAME "tst_vsthostprotocol")
    target_sources(tst_vsthostprotocol PRIVATE source/VstHostMain.cpp source/VstHost.cpp)
    if(APPLE)
        target_sources(tst_vsthostprotocol PRIVATE source/MacApplication.mm source/NativeSnapshot.mm)
    endif()
    target_compile_definitions(tst_vsthostprotocol PRIVATE ${VSTHOST_DEFS})
    target_link_libraries(tst_vsthostprotocol PRIVATE ${VSTHOST_LIBS})

    juce_add_console_app(vst_host_test PRODUCT_NAME "vst_host_test")
    target_sources(vst_host_test PRIVATE test/vst_host_test.cpp source/VstHost.cpp)
    target_compile_definitions(vst_host_test PRIVATE ${VSTHOST_DEFS} JUCE_MODAL_LOOPS_PERMITTED=1)
    target_link_libraries(vst_host_test PRIVATE ${VSTHOST_LIBS})
    add_dependencies(vst_host_test tst_vsthostprotocol)
    if(VSTHOST_BUILD_TEST_PLUGINS)
        add_dependencies(vst_host_test ToneInstrument_VST3 GainEffect_VST3)
    endif()
    set(VSTHOST_TEST_PLUGIN "${VSTHOST_TEST_FIXTURE_DIR}/ToneInstrument_artefacts/$<CONFIG>/VST3/NodeTool Test Tone.vst3")
    set(VSTHOST_TEST_EFFECT "${VSTHOST_TEST_FIXTURE_DIR}/GainEffect_artefacts/$<CONFIG>/VST3/NodeTool Test Gain.vst3")
    set(VSTHOST_TEST_STATE "${CMAKE_BINARY_DIR}/nondefault-state.txt")
    add_test(NAME vst_host_test
        COMMAND vst_host_test "${VSTHOST_TEST_PLUGIN}" "${VSTHOST_TEST_STATE}" "${VSTHOST_TEST_EFFECT}")
    set_tests_properties(vst_host_test PROPERTIES FIXTURES_SETUP vst_nondefault_state
        ENVIRONMENT "NT_VST_TEST_TMPDIR=${CMAKE_BINARY_DIR}")
    find_program(NODE_EXECUTABLE node REQUIRED)
    add_test(NAME vst_editor_state
        COMMAND "${NODE_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/test/editor-state.test.mjs"
            "$<TARGET_FILE:NodeToolVstHost>" "${VSTHOST_TEST_PLUGIN}" "${VSTHOST_TEST_STATE}")
    add_test(NAME vst_plugins
        COMMAND "${NODE_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/test/plugins.test.mjs"
            "$<TARGET_FILE:tst_vsthostprotocol>" "${VSTHOST_TEST_PLUGIN}")
    add_test(NAME vst_scanner_lifetime
        COMMAND "${NODE_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/test/scanner-lifetime.test.mjs"
            "$<TARGET_FILE:tst_vsthostprotocol>" "${VSTHOST_TEST_PLUGIN}")
    add_test(NAME vst_stress_regressions
        COMMAND "${NODE_EXECUTABLE}" "${CMAKE_CURRENT_SOURCE_DIR}/test/stress-regressions.test.mjs"
            "$<TARGET_FILE:tst_vsthostprotocol>" "${VSTHOST_TEST_PLUGIN}" "${VSTHOST_TEST_EFFECT}")
    set_tests_properties(vst_scanner_lifetime PROPERTIES TIMEOUT 40)
    set_tests_properties(vst_stress_regressions PROPERTIES TIMEOUT 60)
    set_tests_properties(vst_plugins PROPERTIES TIMEOUT 40)
    set_tests_properties(vst_editor_state PROPERTIES FIXTURES_REQUIRED vst_nondefault_state TIMEOUT 40)
endif()
