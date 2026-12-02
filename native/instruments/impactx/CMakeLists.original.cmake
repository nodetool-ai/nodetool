cmake_minimum_required(VERSION 3.22)

project(ImpactX VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(APPLE)
    set(CMAKE_OSX_DEPLOYMENT_TARGET "12.0" CACHE STRING "Minimum macOS version")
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

# Pure C++20 DSP & Synth Engine library (zero JUCE dependency, shared across targets)
add_library(impactx_dsp INTERFACE)
target_include_directories(impactx_dsp INTERFACE "${CMAKE_CURRENT_SOURCE_DIR}/src")

# Main Plugin Target (AU, VST3, Standalone)
juce_add_plugin(ImpactX
    COMPANY_NAME "ImpactX Audio"
    COMPANY_WEBSITE "https://impactx.audio"
    BUNDLE_ID "com.impactxaudio.impactx"
    IS_SYNTH TRUE
    NEEDS_MIDI_INPUT TRUE
    NEEDS_MIDI_OUTPUT FALSE
    IS_MIDI_EFFECT FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE
    COPY_PLUGIN_AFTER_BUILD FALSE
    PLUGIN_MANUFACTURER_CODE ImpX
    PLUGIN_CODE Imp1
    FORMATS AU VST3 Standalone
    PRODUCT_NAME "IMPACTX"
)

target_sources(ImpactX PRIVATE
    src/PluginProcessor.cpp
    src/PluginEditor.cpp
    src/ui/ImpactLookAndFeel.cpp
    src/ui/ImpactComponents.cpp
)

target_include_directories(ImpactX PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
)

target_compile_definitions(ImpactX PUBLIC
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_DISPLAY_SPLASH_SCREEN=0
    JUCE_REPORT_APP_USAGE=0
    JUCE_STRICT_REFCOUNTEDPOINTER=1
)

target_link_libraries(ImpactX
    PRIVATE
        impactx_dsp
        juce::juce_audio_utils
        juce::juce_dsp
        juce::juce_gui_extra
    PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_lto_flags
        juce::juce_recommended_warning_flags
)

# Automated DSP verification suite + cinematic demo WAV renderer
add_executable(impactx_tests
    tests/DspTests.cpp
)
target_include_directories(impactx_tests PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
)
target_link_libraries(impactx_tests PRIVATE
    impactx_dsp
    juce::juce_audio_formats
    juce::juce_dsp
)
target_compile_definitions(impactx_tests PRIVATE
    JUCE_STANDALONE_APPLICATION=1
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
)
if(NOT MSVC)
    target_compile_options(impactx_tests PRIVATE -O3 -Wall -Wextra)
endif()

# Offscreen 2x HiDPI UI screenshot renderer for visual verification
add_executable(impactx_ui_capture
    tests/UiCapture.cpp
    src/PluginProcessor.cpp
    src/PluginEditor.cpp
    src/ui/ImpactLookAndFeel.cpp
    src/ui/ImpactComponents.cpp
)
target_include_directories(impactx_ui_capture PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
)
target_link_libraries(impactx_ui_capture PRIVATE
    impactx_dsp
    juce::juce_audio_utils
    juce::juce_dsp
    juce::juce_gui_extra
)
target_compile_definitions(impactx_ui_capture PRIVATE
    JUCE_STANDALONE_APPLICATION=1
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_DISPLAY_SPLASH_SCREEN=0
    JUCE_REPORT_APP_USAGE=0
    JucePlugin_Name="IMPACTX"
    JucePlugin_WantsMidiInput=1
    JucePlugin_ProducesMidiOutput=0
    JucePlugin_IsMidiEffect=0
    JucePlugin_IsSynth=1
)

# Synchronized 1080p 30fps HD Studio Showcase Demo Video Renderer
add_executable(impactx_demo_video
    tests/DemoVideo.cpp
    src/PluginProcessor.cpp
    src/PluginEditor.cpp
    src/ui/ImpactLookAndFeel.cpp
    src/ui/ImpactComponents.cpp
)
target_include_directories(impactx_demo_video PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
)
target_link_libraries(impactx_demo_video PRIVATE
    impactx_dsp
    juce::juce_audio_utils
    juce::juce_dsp
    juce::juce_gui_extra
)
target_compile_definitions(impactx_demo_video PRIVATE
    JUCE_STANDALONE_APPLICATION=1
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_DISPLAY_SPLASH_SCREEN=0
    JUCE_REPORT_APP_USAGE=0
    JucePlugin_Name="IMPACTX"
    JucePlugin_WantsMidiInput=1
    JucePlugin_ProducesMidiOutput=0
    JucePlugin_IsMidiEffect=0
    JucePlugin_IsSynth=1
)
