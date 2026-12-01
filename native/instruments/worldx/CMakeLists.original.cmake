cmake_minimum_required(VERSION 3.22)

project(WorldX VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(APPLE)
    set(CMAKE_OSX_DEPLOYMENT_TARGET "12.0" CACHE STRING "Minimum macOS deployment version")
endif()

# Allow passing a local JUCE checkout via -DJUCE_PATH=... for fast offline builds,
# otherwise fetch JUCE 8.0.7 automatically via FetchContent.
set(JUCE_PATH "" CACHE PATH "Optional path to local JUCE directory")

if(JUCE_PATH AND EXISTS "${JUCE_PATH}/CMakeLists.txt")
    message(STATUS "Using local JUCE from: ${JUCE_PATH}")
    add_subdirectory("${JUCE_PATH}" "${CMAKE_BINARY_DIR}/juce_build" EXCLUDE_FROM_ALL)
else()
    include(FetchContent)
    FetchContent_Declare(
        JUCE
        GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
        GIT_TAG 8.0.7
        GIT_SHALLOW TRUE
    )
    FetchContent_MakeAvailable(JUCE)
endif()

# Pure C++20 DSP & Synth Engine library (zero external samples, shared between plugin & tests)
add_library(worldx_dsp INTERFACE)
target_include_directories(worldx_dsp INTERFACE "${CMAKE_CURRENT_SOURCE_DIR}/src")

# Main Plugin Target (AU, VST3, Standalone)
juce_add_plugin(WorldX
    COMPANY_NAME "WorldX Audio"
    COMPANY_WEBSITE "https://worldx.audio"
    BUNDLE_ID "com.worldxaudio.worldx"
    IS_SYNTH TRUE
    NEEDS_MIDI_INPUT TRUE
    NEEDS_MIDI_OUTPUT FALSE
    IS_MIDI_EFFECT FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE
    COPY_PLUGIN_AFTER_BUILD FALSE
    PLUGIN_MANUFACTURER_CODE WldX
    PLUGIN_CODE Wld1
    FORMATS AU VST3 Standalone
    PRODUCT_NAME "WORLDX"
)

target_sources(WorldX PRIVATE
    src/PluginProcessor.cpp
    src/PluginEditor.cpp
    src/ui/WorldLookAndFeel.cpp
    src/ui/WorldControls.cpp
    src/ui/WorldKeyboard.cpp
)

target_include_directories(WorldX PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
)

target_compile_definitions(WorldX PUBLIC
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_DISPLAY_SPLASH_SCREEN=0
    JUCE_STRICT_REFCOUNTEDPOINTER=1
)

target_link_libraries(WorldX
    PRIVATE
        worldx_dsp
        juce::juce_audio_utils
        juce::juce_dsp
        juce::juce_gui_extra
    PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_lto_flags
        juce::juce_recommended_warning_flags
)

# Automated DSP verification test suite + cinema demo WAV renderer
add_executable(worldx_tests
    tests/DspTests.cpp
)
target_include_directories(worldx_tests PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
)
target_link_libraries(worldx_tests PRIVATE
    worldx_dsp
    juce::juce_audio_formats
    juce::juce_dsp
)
target_compile_definitions(worldx_tests PRIVATE
    JUCE_STANDALONE_APPLICATION=1
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
)

# Offscreen UI screenshot renderer for visual verification
add_executable(worldx_ui_capture
    tests/UiCapture.cpp
    src/PluginProcessor.cpp
    src/PluginEditor.cpp
    src/ui/WorldLookAndFeel.cpp
    src/ui/WorldControls.cpp
    src/ui/WorldKeyboard.cpp
)
target_include_directories(worldx_ui_capture PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
)
target_link_libraries(worldx_ui_capture PRIVATE
    worldx_dsp
    juce::juce_audio_utils
    juce::juce_dsp
    juce::juce_gui_extra
)
target_compile_definitions(worldx_ui_capture PRIVATE
    JUCE_STANDALONE_APPLICATION=1
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_DISPLAY_SPLASH_SCREEN=0
    JucePlugin_Name="WORLDX"
    JucePlugin_WantsMidiInput=1
    JucePlugin_ProducesMidiOutput=0
    JucePlugin_IsMidiEffect=0
    JucePlugin_IsSynth=1
)

# Synchronized 1080p 30fps HD Showcase Demo Video Renderer (frames + 48kHz stereo audio)
# Links directly against WorldX shared static library to avoid duplicating JUCE object files.
add_executable(worldx_demo_video
    tests/DemoVideo.cpp
)
target_include_directories(worldx_demo_video PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
    $<TARGET_PROPERTY:WorldX,INCLUDE_DIRECTORIES>
)
target_compile_definitions(worldx_demo_video PRIVATE
    $<TARGET_PROPERTY:WorldX,COMPILE_DEFINITIONS>
)
target_link_libraries(worldx_demo_video PRIVATE
    WorldX
)
