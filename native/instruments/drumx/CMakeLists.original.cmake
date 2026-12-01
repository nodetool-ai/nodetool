cmake_minimum_required(VERSION 3.22)

project(DRUMX VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(APPLE)
    set(CMAKE_OSX_DEPLOYMENT_TARGET "12.0" CACHE STRING "Minimum macOS version")
endif()

include(FetchContent)

# Reuse a local JUCE checkout if present, otherwise fetch JUCE 8.0.8 cleanly.
if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/JUCE/CMakeLists.txt")
    add_subdirectory(JUCE)
else()
    FetchContent_Declare(
        JUCE
        GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
        GIT_TAG 8.0.8
        GIT_SHALLOW TRUE
    )
    FetchContent_MakeAvailable(JUCE)
endif()

juce_add_plugin(DRUMX
    COMPANY_NAME "DrumX Audio"
    BUNDLE_ID "com.drumxaudio.drumx"
    IS_SYNTH TRUE
    NEEDS_MIDI_INPUT TRUE
    NEEDS_MIDI_OUTPUT FALSE
    IS_MIDI_EFFECT FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE
    COPY_PLUGIN_AFTER_BUILD FALSE
    PLUGIN_MANUFACTURER_CODE DmxA
    PLUGIN_CODE DrmX
    FORMATS AU VST3 Standalone
    PRODUCT_NAME "DRUMX"
)

target_sources(DRUMX
    PRIVATE
        Source/PluginProcessor.cpp
        Source/UI/PluginEditor.cpp
)

target_include_directories(DRUMX
    PRIVATE
        Source
)

target_compile_definitions(DRUMX
    PUBLIC
        JUCE_WEB_BROWSER=0
        JUCE_USE_CURL=0
        JUCE_VST3_CAN_REPLACE_VST2=0
        JUCE_DISPLAY_SPLASH_SCREEN=0
        JUCE_REPORT_APP_USAGE=0
)

target_link_libraries(DRUMX
    PRIVATE
        juce::juce_audio_utils
        juce::juce_dsp
    PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_lto_flags
        juce::juce_recommended_warning_flags
)

# Standalone offline DSP test & WAV renderer for acoustic verification
add_executable(drumx_render_test
    Tests/RenderTest.cpp
)

target_include_directories(drumx_render_test
    PRIVATE
        Source
)

target_compile_options(drumx_render_test
    PRIVATE
        -O3 -Wall -Wextra
)

# Headless 1280x720 60fps JUCE UI + Audio Demo Video Renderer
juce_add_console_app(drumx_video_renderer
    PRODUCT_NAME "drumx_video_renderer"
)

target_sources(drumx_video_renderer
    PRIVATE
        Tests/VideoRenderer.cpp
        Source/PluginProcessor.cpp
        Source/UI/PluginEditor.cpp
)

target_include_directories(drumx_video_renderer
    PRIVATE
        Source
)

target_compile_definitions(drumx_video_renderer
    PRIVATE
        JUCE_WEB_BROWSER=0
        JUCE_USE_CURL=0
        JUCE_DISPLAY_SPLASH_SCREEN=0
        JUCE_REPORT_APP_USAGE=0
        JucePlugin_Name="DRUMX"
        JucePlugin_Build_Standalone=1
)

target_link_libraries(drumx_video_renderer
    PRIVATE
        juce::juce_audio_utils
        juce::juce_dsp
    PUBLIC
        juce::juce_recommended_config_flags
)
