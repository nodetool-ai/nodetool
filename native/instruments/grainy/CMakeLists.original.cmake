cmake_minimum_required(VERSION 3.22)
project(Strata VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

enable_testing()

# ---- JUCE ----
# Pass -DJUCE_DIR=/path/to/JUCE to use a local checkout; otherwise fetches JUCE 8.0.4.
if(DEFINED JUCE_DIR AND EXISTS "${JUCE_DIR}/CMakeLists.txt")
    message(STATUS "Using local JUCE at ${JUCE_DIR}")
    add_subdirectory("${JUCE_DIR}" "${CMAKE_BINARY_DIR}/JUCE")
else()
    include(FetchContent)
    FetchContent_Declare(JUCE
        GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
        GIT_TAG 8.0.4
        GIT_SHALLOW TRUE)
    FetchContent_MakeAvailable(JUCE)
endif()

if(APPLE AND CMAKE_CXX_COMPILER_ID MATCHES "Clang")
    set_property(SOURCE
        "${JUCE_SOURCE_DIR}/modules/juce_gui_basics/juce_gui_basics.mm"
        APPEND PROPERTY COMPILE_OPTIONS
        -Wno-unused-but-set-variable
        -Wno-switch-enum)
    set_property(SOURCE
        "${JUCE_SOURCE_DIR}/modules/juce_graphics/juce_graphics_Harfbuzz.cpp"
        APPEND PROPERTY COMPILE_OPTIONS
        -Wno-nontrivial-memcall)
    set_property(SOURCE
        "${JUCE_SOURCE_DIR}/modules/juce_audio_plugin_client/juce_audio_plugin_client_VST3.cpp"
        APPEND PROPERTY COMPILE_OPTIONS
        -Wno-nontrivial-memcall)
endif()

# ---- Shared DSP / Engine Sources ----
set(STRATA_DSP_SOURCES
    Source/DSP/WindowFunctions.h
    Source/DSP/PitchQuantizer.h
    Source/DSP/SampleBank.h
    Source/DSP/SampleBank.cpp
    Source/DSP/GranularEngine.h
    Source/DSP/GranularEngine.cpp
    Source/DSP/ZdfFilter.h
    Source/DSP/Modulation.h
    Source/DSP/CinematicEffects.h
    Source/DSP/CinematicEffects.cpp
    Source/Presets/FactoryPresets.h
    Source/Presets/FactoryPresets.cpp
)

set(STRATA_UI_SOURCES
    Source/UI/StrataLookAndFeel.h
    Source/UI/StrataLookAndFeel.cpp
    Source/UI/WaveformCloudView.h
    Source/UI/WaveformCloudView.cpp
    Source/UI/AtmosphereXYPad.h
    Source/UI/AtmosphereXYPad.cpp
    Source/UI/PulseGridView.h
    Source/UI/PulseGridView.cpp
    Source/UI/StrataKeyboardView.h
    Source/UI/StrataKeyboardView.cpp
    Source/PluginEditor.h
    Source/PluginEditor.cpp
)

set(STRATA_CORE_SOURCES
    Source/Parameters.h
    Source/PluginProcessor.h
    Source/PluginProcessor.cpp
)

# ---- Plugin Target ----
juce_add_plugin(Strata
    COMPANY_NAME "Strata Audio"
    COMPANY_COPYRIGHT "Copyright 2026 Strata Audio"
    IS_SYNTH TRUE
    NEEDS_MIDI_INPUT TRUE
    NEEDS_MIDI_OUTPUT FALSE
    IS_MIDI_EFFECT FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE
    COPY_PLUGIN_AFTER_BUILD FALSE
    PLUGIN_MANUFACTURER_CODE Stra
    PLUGIN_CODE Strg
    FORMATS AU VST3 Standalone
    PRODUCT_NAME "STRATA"
    BUNDLE_ID "com.strataaudio.strata"
)

target_sources(Strata PRIVATE
    ${STRATA_CORE_SOURCES}
    ${STRATA_DSP_SOURCES}
    ${STRATA_UI_SOURCES}
)

target_include_directories(Strata PRIVATE Source)

target_compile_definitions(Strata PUBLIC
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_DISPLAY_SPLASH_SCREEN=0
    JUCE_REPORT_APP_USAGE=0
    JUCE_MODAL_LOOPS_PERMITTED=0
)

target_link_libraries(Strata PRIVATE
    juce::juce_audio_utils
    juce::juce_audio_processors
    juce::juce_dsp
    juce::juce_gui_extra
    PUBLIC
    juce::juce_recommended_config_flags
    juce::juce_recommended_lto_flags
    juce::juce_recommended_warning_flags
)

# ---- Unit Tests & Headless UI Screenshot Runner ----
option(STRATA_BUILD_TESTS "Build DSP tests and headless UI snapshot utility" ON)
if(STRATA_BUILD_TESTS)
    juce_add_console_app(StrataTests
        PRODUCT_NAME "StrataTests"
    )
    target_sources(StrataTests PRIVATE
        Tests/StrataTests.cpp
        ${STRATA_CORE_SOURCES}
        ${STRATA_DSP_SOURCES}
        ${STRATA_UI_SOURCES}
    )
    target_include_directories(StrataTests PRIVATE Source)
    target_compile_definitions(StrataTests PRIVATE
        JUCE_WEB_BROWSER=0
        JUCE_USE_CURL=0
        JUCE_VST3_CAN_REPLACE_VST2=0
        JUCE_DISPLAY_SPLASH_SCREEN=0
        JUCE_REPORT_APP_USAGE=0
        JUCE_MODAL_LOOPS_PERMITTED=0
        STRATA_TEST_MODE=1
    )
    target_link_libraries(StrataTests PRIVATE
        juce::juce_audio_utils
        juce::juce_audio_processors
        juce::juce_dsp
        juce::juce_gui_extra
        PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_warning_flags
    )
    add_test(NAME StrataDSPAndUITests COMMAND StrataTests)
endif()

# ---- Cinematic Demo Video Offline Renderer ----
option(STRATA_BUILD_DEMO_RENDERER "Build offline cinematic demo video renderer" ON)
if(STRATA_BUILD_DEMO_RENDERER)
    juce_add_console_app(StrataDemoRenderer
        PRODUCT_NAME "StrataDemoRenderer"
    )
    target_sources(StrataDemoRenderer PRIVATE
        Tools/DemoRenderer.cpp
        ${STRATA_CORE_SOURCES}
        ${STRATA_DSP_SOURCES}
        ${STRATA_UI_SOURCES}
    )
    target_include_directories(StrataDemoRenderer PRIVATE Source)
    target_compile_definitions(StrataDemoRenderer PRIVATE
        JUCE_WEB_BROWSER=0
        JUCE_USE_CURL=0
        JUCE_VST3_CAN_REPLACE_VST2=0
        JUCE_DISPLAY_SPLASH_SCREEN=0
        JUCE_REPORT_APP_USAGE=0
        JUCE_MODAL_LOOPS_PERMITTED=0
        STRATA_TEST_MODE=1
    )
    target_link_libraries(StrataDemoRenderer PRIVATE
        juce::juce_audio_utils
        juce::juce_audio_processors
        juce::juce_dsp
        juce::juce_gui_extra
        PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_warning_flags
    )
endif()
