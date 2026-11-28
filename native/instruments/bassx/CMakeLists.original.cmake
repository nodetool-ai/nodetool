cmake_minimum_required(VERSION 3.22)

project(BassX VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(APPLE)
    set(CMAKE_OSX_DEPLOYMENT_TARGET "12.0" CACHE STRING "Minimum macOS deployment target")
endif()

include(FetchContent)

FetchContent_Declare(
    JUCE
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG        8.0.17-security
    GIT_SHALLOW    TRUE
)

FetchContent_MakeAvailable(JUCE)

set(BASSX_DSP_HEADERS
    Source/DSP/DspUtils.h
    Source/DSP/BassModelParams.h
    Source/DSP/StringExciter.h
    Source/DSP/PhysicalString.h
    Source/DSP/PickupModel.h
    Source/DSP/BodyResonator.h
    Source/DSP/BassVoiceEngine.h
    Source/DSP/BassCompressor.h
    Source/DSP/TubeAmpModel.h
    Source/DSP/CabinetModel.h
    Source/DSP/StudioEffects.h
)

set(BASSX_UI_HEADERS
    Source/UI/BassLookAndFeel.h
    Source/UI/FretboardVisualizer.h
    Source/UI/OscilloscopeView.h
    Source/UI/PresetBar.h
)

juce_add_plugin(BassX
    COMPANY_NAME "BassX Audio"
    BUNDLE_ID "com.bassxaudio.bassx"
    IS_SYNTH TRUE
    NEEDS_MIDI_INPUT TRUE
    NEEDS_MIDI_OUTPUT FALSE
    IS_MIDI_EFFECT FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE
    COPY_PLUGIN_AFTER_BUILD FALSE
    PLUGIN_MANUFACTURER_CODE BsxA
    PLUGIN_CODE Bsx1
    FORMATS AU VST3 Standalone
    PRODUCT_NAME "BassX"
)

target_sources(BassX
    PRIVATE
        Source/PluginProcessor.h
        Source/PluginProcessor.cpp
        Source/PluginEditor.h
        Source/PluginEditor.cpp
        ${BASSX_DSP_HEADERS}
        ${BASSX_UI_HEADERS}
)

target_include_directories(BassX
    PRIVATE
        Source
)

target_compile_definitions(BassX
    PUBLIC
        JUCE_WEB_BROWSER=0
        JUCE_USE_CURL=0
        JUCE_VST3_CAN_REPLACE_VST2=0
        JUCE_DISPLAY_SPLASH_SCREEN=0
        JUCE_REPORT_APP_USAGE=0
)

target_link_libraries(BassX
    PRIVATE
        juce::juce_audio_utils
        juce::juce_dsp
    PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_lto_flags
        juce::juce_recommended_warning_flags
)

# Standalone CLI DSP verification, audio renderer & UI snapshot tool
juce_add_console_app(BassXTest
    PRODUCT_NAME "BassXTest"
)

target_sources(BassXTest
    PRIVATE
        Tests/BassRenderer.cpp
        Source/PluginProcessor.h
        Source/PluginProcessor.cpp
        Source/PluginEditor.h
        Source/PluginEditor.cpp
        ${BASSX_DSP_HEADERS}
        ${BASSX_UI_HEADERS}
)

target_include_directories(BassXTest
    PRIVATE
        Source
)

target_compile_definitions(BassXTest
    PRIVATE
        JUCE_WEB_BROWSER=0
        JUCE_USE_CURL=0
        JUCE_DISPLAY_SPLASH_SCREEN=0
        JUCE_REPORT_APP_USAGE=0
        JucePlugin_Name="BassX"
        JucePlugin_IsSynth=1
        JucePlugin_WantsMidiInput=1
        JucePlugin_ProducesMidiOutput=0
        JucePlugin_IsMidiEffect=0
)

target_link_libraries(BassXTest
    PRIVATE
        juce::juce_audio_utils
        juce::juce_dsp
    PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_warning_flags
)
