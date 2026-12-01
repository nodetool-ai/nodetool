cmake_minimum_required(VERSION 3.22)

project(DreadX VERSION 1.0.0 LANGUAGES C CXX)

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

# Pure C++ DSP & Synth Engine library (shared between plugin, tests, and UI capture)
add_library(dreadx_dsp INTERFACE)
target_include_directories(dreadx_dsp INTERFACE "${CMAKE_CURRENT_SOURCE_DIR}/src")

# Main Plugin Target (AU, VST3, Standalone)
juce_add_plugin(DreadX
    COMPANY_NAME "DreadX Audio"
    COMPANY_WEBSITE "https://dreadx.audio"
    BUNDLE_ID "com.dreadxaudio.dreadx"
    IS_SYNTH TRUE
    NEEDS_MIDI_INPUT TRUE
    NEEDS_MIDI_OUTPUT FALSE
    IS_MIDI_EFFECT FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE
    COPY_PLUGIN_AFTER_BUILD FALSE
    PLUGIN_MANUFACTURER_CODE DrdX
    PLUGIN_CODE Drd1
    FORMATS AU VST3 Standalone
    PRODUCT_NAME "DREADX"
)

target_sources(DreadX PRIVATE
    src/PluginProcessor.cpp
    src/PluginEditor.cpp
    src/ui/DreadLookAndFeel.cpp
    src/ui/DreadControls.cpp
    src/ui/DreadKeyboard.cpp
)

target_include_directories(DreadX PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
)

target_compile_definitions(DreadX PUBLIC
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_DISPLAY_SPLASH_SCREEN=0
    JUCE_STRICT_REFCOUNTEDPOINTER=1
)

target_link_libraries(DreadX
    PRIVATE
        dreadx_dsp
        juce::juce_audio_utils
        juce::juce_dsp
        juce::juce_gui_extra
    PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_lto_flags
        juce::juce_recommended_warning_flags
)

# Automated DSP verification test suite + demo WAV renderer
add_executable(dreadx_tests
    tests/DspTests.cpp
)
target_include_directories(dreadx_tests PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
)
target_link_libraries(dreadx_tests PRIVATE
    dreadx_dsp
    juce::juce_audio_formats
    juce::juce_dsp
)
target_compile_definitions(dreadx_tests PRIVATE
    JUCE_STANDALONE_APPLICATION=1
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
)

# Offscreen UI screenshot renderer for visual verification
add_executable(dreadx_ui_capture
    tests/UiCapture.cpp
    src/PluginProcessor.cpp
    src/PluginEditor.cpp
    src/ui/DreadLookAndFeel.cpp
    src/ui/DreadControls.cpp
    src/ui/DreadKeyboard.cpp
)
target_include_directories(dreadx_ui_capture PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
)
target_link_libraries(dreadx_ui_capture PRIVATE
    dreadx_dsp
    juce::juce_audio_utils
    juce::juce_dsp
    juce::juce_gui_extra
)
target_compile_definitions(dreadx_ui_capture PRIVATE
    JUCE_STANDALONE_APPLICATION=1
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_DISPLAY_SPLASH_SCREEN=0
    JucePlugin_Name="DREADX"
    JucePlugin_WantsMidiInput=1
    JucePlugin_ProducesMidiOutput=0
    JucePlugin_IsMidiEffect=0
    JucePlugin_IsSynth=1
)

# Synchronized 1080p 30fps HD Showcase Demo Video Renderer
add_executable(dreadx_demo_video
    tests/DemoVideo.cpp
    src/PluginProcessor.cpp
    src/PluginEditor.cpp
    src/ui/DreadLookAndFeel.cpp
    src/ui/DreadControls.cpp
    src/ui/DreadKeyboard.cpp
)
target_include_directories(dreadx_demo_video PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
)
target_link_libraries(dreadx_demo_video PRIVATE
    dreadx_dsp
    juce::juce_audio_utils
    juce::juce_dsp
    juce::juce_gui_extra
)
target_compile_definitions(dreadx_demo_video PRIVATE
    JUCE_STANDALONE_APPLICATION=1
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_DISPLAY_SPLASH_SCREEN=0
    JucePlugin_Name="DREADX"
    JucePlugin_WantsMidiInput=1
    JucePlugin_ProducesMidiOutput=0
    JucePlugin_IsMidiEffect=0
    JucePlugin_IsSynth=1
)
