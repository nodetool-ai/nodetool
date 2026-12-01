cmake_minimum_required(VERSION 3.22)
project(HammondX VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

enable_testing()

# ---- JUCE ----
# Point -DJUCE_DIR=/path/to/JUCE to build offline with a local JUCE checkout.
option(HAMMONDX_BUILD_PLUGIN "Build the JUCE AU/VST3/Standalone plugin" ON)
option(HAMMONDX_BUILD_TESTS "Build the DSP test suite and offline WAV verifier" ON)

if(HAMMONDX_BUILD_PLUGIN)
    if(DEFINED JUCE_DIR AND EXISTS "${JUCE_DIR}/CMakeLists.txt")
        message(STATUS "Using local JUCE at ${JUCE_DIR}")
        add_subdirectory("${JUCE_DIR}" "${CMAKE_BINARY_DIR}/JUCE" EXCLUDE_FROM_ALL)
    else()
        include(FetchContent)
        FetchContent_Declare(JUCE
            GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
            GIT_TAG 8.0.4
            GIT_SHALLOW TRUE)
        FetchContent_MakeAvailable(JUCE)
    endif()
endif()

# ---- Pure C++17 DSP Static Library (zero JUCE dependency for fast testing) ----
add_library(hammondx_dsp STATIC
    source/dsp/TonewheelGenerator.cpp
    source/dsp/ScannerVibrato.cpp
    source/dsp/TubePreamp.cpp
    source/dsp/LeslieSimulator.cpp
    source/dsp/SpringReverb.cpp
    source/dsp/HammondEngine.cpp
)

target_include_directories(hammondx_dsp PUBLIC
    "${CMAKE_CURRENT_SOURCE_DIR}/source"
)

if(MSVC)
    target_compile_options(hammondx_dsp PRIVATE /W4 /O2)
else()
    target_compile_options(hammondx_dsp PRIVATE -Wall -Wextra -Wpedantic)
endif()

# ---- JUCE Plugin (VST3, AU on macOS, Standalone) ----
if(HAMMONDX_BUILD_PLUGIN)
    if(APPLE)
        set(HAMMONDX_FORMATS AU VST3 Standalone)
    else()
        set(HAMMONDX_FORMATS VST3 Standalone)
    endif()

    juce_add_plugin(HammondX
        COMPANY_NAME "HammondX Audio"
        PLUGIN_MANUFACTURER_CODE HmdX
        PLUGIN_CODE HmB3
        IS_SYNTH TRUE
        NEEDS_MIDI_INPUT TRUE
        NEEDS_MIDI_OUTPUT FALSE
        IS_MIDI_EFFECT FALSE
        EDITOR_WANTS_KEYBOARD_FOCUS TRUE
        COPY_PLUGIN_AFTER_BUILD FALSE
        FORMATS ${HAMMONDX_FORMATS}
        PRODUCT_NAME "HammondX B-3"
        BUNDLE_ID "com.hammondx.b3"
        MICROPHONE_PERMISSION_ENABLED FALSE
    )

    juce_generate_juce_header(HammondX)

    target_sources(HammondX PRIVATE
        source/PluginProcessor.cpp
        source/PluginEditor.cpp
        source/ui/HammondLookAndFeel.cpp
    )

    target_include_directories(HammondX PRIVATE
        "${CMAKE_CURRENT_SOURCE_DIR}/source"
    )

    target_compile_definitions(HammondX PUBLIC
        JUCE_WEB_BROWSER=0
        JUCE_USE_CURL=0
        JUCE_VST3_CAN_REPLACE_VST2=0
        JUCE_DISPLAY_SPLASH_SCREEN=0
        JUCE_REPORT_APP_USAGE=0
    )

    target_link_libraries(HammondX PRIVATE
        hammondx_dsp
        juce::juce_audio_utils
        juce::juce_dsp
        juce::juce_gui_extra
    )

    target_link_libraries(HammondX PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_lto_flags
    )
endif()

# ---- DSP Unit Tests & Offline WAV Verifier ----
if(HAMMONDX_BUILD_TESTS)
    add_executable(hammondx_tests
        tests/HammondTests.cpp
    )
    target_link_libraries(hammondx_tests PRIVATE hammondx_dsp)
    add_test(NAME HammondX_DSP_Tests COMMAND hammondx_tests)
endif()

# ---- Offline HD Video + Audio Demo Renderer ----
if(HAMMONDX_BUILD_PLUGIN)
    juce_add_console_app(hammondx_video_render
        PRODUCT_NAME "HammondXVideoRender"
    )
    juce_generate_juce_header(hammondx_video_render)
    target_sources(hammondx_video_render PRIVATE
        tools/DemoVideoRenderer.cpp
        source/PluginProcessor.cpp
        source/PluginEditor.cpp
        source/ui/HammondLookAndFeel.cpp
    )
    target_include_directories(hammondx_video_render PRIVATE
        "${CMAKE_CURRENT_SOURCE_DIR}/source"
    )
    target_compile_definitions(hammondx_video_render PRIVATE
        JUCE_WEB_BROWSER=0
        JUCE_USE_CURL=0
        JucePlugin_Name="HammondX B-3"
    )
    target_link_libraries(hammondx_video_render PRIVATE
        hammondx_dsp
        juce::juce_audio_utils
        juce::juce_dsp
        juce::juce_gui_extra
    )
endif()
