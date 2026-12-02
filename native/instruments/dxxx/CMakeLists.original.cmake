cmake_minimum_required(VERSION 3.22)

project(DXXX VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

include(FetchContent)

# Allow local JUCE reuse via -DFETCHCONTENT_SOURCE_DIR_JUCE=/path/to/juce
# Otherwise fetch JUCE 8 automatically.
FetchContent_Declare(
    JUCE
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG        8.0.6
    GIT_SHALLOW    TRUE
)
FetchContent_MakeAvailable(JUCE)

set(DXXX_DSP_SOURCES
    Source/DSP/DX7Tables.cpp
    Source/DSP/DX7Patch.cpp
    Source/DSP/DX7Voice.cpp
    Source/DSP/EffectsChain.cpp
    Source/DSP/SynthEngine.cpp
)

set(DXXX_UI_SOURCES
    Source/UI/DX7LookAndFeel.cpp
    Source/PluginProcessor.cpp
    Source/PluginEditor.cpp
)

# Static core library for plugin, verification suite, and demo video renderer
add_library(DXXX_Core STATIC ${DXXX_DSP_SOURCES})
target_include_directories(DXXX_Core PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/Source)
target_link_libraries(DXXX_Core PUBLIC juce::juce_audio_basics juce::juce_dsp juce::juce_core)
target_compile_definitions(DXXX_Core PUBLIC
    JUCE_REPORT_JUCE_APP_USAGE=0
)

# Main JUCE Audio Plugin (Standalone, AU, VST3)
juce_add_plugin(DXXX
    COMPANY_NAME "DXXX Audio"
    PRODUCT_NAME "DXXX"
    BUNDLE_ID "com.dxxxaudio.dxxx"
    PLUGIN_MANUFACTURER_CODE Dxxx
    PLUGIN_CODE Dxx7
    IS_SYNTH TRUE
    NEEDS_MIDI_INPUT TRUE
    NEEDS_MIDI_OUTPUT FALSE
    IS_MIDI_EFFECT FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE
    COPY_PLUGIN_AFTER_BUILD FALSE
    FORMATS Standalone AU VST3
    MICROPHONE_PERMISSION_ENABLED FALSE
)

target_sources(DXXX PRIVATE ${DXXX_UI_SOURCES})
target_include_directories(DXXX PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/Source)

target_compile_definitions(DXXX PUBLIC
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_REPORT_JUCE_APP_USAGE=0
)

target_link_libraries(DXXX
    PRIVATE
        DXXX_Core
        juce::juce_audio_utils
        juce::juce_audio_processors
        juce::juce_gui_extra
    PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_lto_flags
        juce::juce_recommended_warning_flags
)

# Headless DSP Verification, Offline WAV Renderer & 30fps HD Demo Video Generator
add_executable(dxxx_verify
    Tests/DspTestsAndRender.cpp
    Source/UI/DX7LookAndFeel.cpp
    Source/PluginProcessor.cpp
    Source/PluginEditor.cpp
)
target_include_directories(dxxx_verify PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/Source)
target_compile_definitions(dxxx_verify PRIVATE
    JUCE_STANDALONE_APPLICATION=1
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_REPORT_JUCE_APP_USAGE=0
)
target_link_libraries(dxxx_verify
    PRIVATE
        DXXX_Core
        juce::juce_audio_utils
        juce::juce_audio_processors
        juce::juce_audio_formats
        juce::juce_gui_extra
        juce::juce_recommended_config_flags
)
