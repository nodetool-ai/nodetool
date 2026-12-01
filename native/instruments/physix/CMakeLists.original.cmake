cmake_minimum_required(VERSION 3.22)

project(PhysixPiano VERSION 0.1.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

include(FetchContent)

# Allow using a pre-existing local JUCE checkout via -DFETCHCONTENT_SOURCE_DIR_JUCE=/path/to/JUCE
FetchContent_Declare(
    JUCE
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG        8.0.4
    GIT_SHALLOW    TRUE
)
FetchContent_MakeAvailable(JUCE)

# Header-only DSP library (also used by headless verification tests)
add_library(physix_dsp INTERFACE)
target_include_directories(physix_dsp INTERFACE
    ${CMAKE_CURRENT_SOURCE_DIR}/src
)

# Main JUCE Plugin + Standalone Application
juce_add_plugin(PhysixPiano
    COMPANY_NAME                "PhysixAudio"
    PLUGIN_MANUFACTURER_CODE    Phyx
    PLUGIN_CODE                 Pno1
    IS_SYNTH                    TRUE
    NEEDS_MIDI_INPUT            TRUE
    NEEDS_MIDI_OUTPUT           FALSE
    IS_MIDI_EFFECT              FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE
    COPY_PLUGIN_AFTER_BUILD     FALSE
    FORMATS                     Standalone VST3 AU
    PRODUCT_NAME                "Physix Piano"
)

target_sources(PhysixPiano PRIVATE
    src/PluginProcessor.h
    src/PluginProcessor.cpp
    src/PluginEditor.h
    src/PluginEditor.cpp
    src/ui/DispersionVisualizer.h
    src/ui/StringVisualizer.h
)

target_compile_definitions(PhysixPiano PUBLIC
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_DISPLAY_SPLASH_SCREEN=0
)

# Embed the offline-generated 2D Orthotropic Spruce Soundboard FDTD IR
# and the 88-String Sympathetic Piano Harp IR into the plugin binary
juce_add_binary_data(PhysixAssets
    SOURCES
        ir/spruce_soundboard_fdtd.wav
        ir/piano_harp_sympathetic.wav
)

target_link_libraries(PhysixPiano
    PRIVATE
        physix_dsp
        PhysixAssets
        juce::juce_audio_utils
        juce::juce_dsp
    PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_lto_flags
        juce::juce_recommended_warning_flags
)

# Headless DSP verification test executable (Piano)
add_executable(physix_tests
    tests/dsp_tests.cpp
)
target_link_libraries(physix_tests PRIVATE physix_dsp)
if(CMAKE_CXX_COMPILER_ID MATCHES "Clang|GNU")
    target_compile_options(physix_tests PRIVATE -Wall -Wextra -O2)
endif()

# Second Instrument: Physix Strings (Elasto-Plastic Bowed Violin/Viola/Cello/Contrabass)
juce_add_plugin(PhysixStrings
    COMPANY_NAME                "PhysixAudio"
    PLUGIN_MANUFACTURER_CODE    Phyx
    PLUGIN_CODE                 Str1
    IS_SYNTH                    TRUE
    NEEDS_MIDI_INPUT            TRUE
    NEEDS_MIDI_OUTPUT           FALSE
    IS_MIDI_EFFECT              FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE
    COPY_PLUGIN_AFTER_BUILD     FALSE
    FORMATS                     Standalone VST3 AU
    PRODUCT_NAME                "Physix Strings"
)

target_sources(PhysixStrings PRIVATE
    strings/src/StringsProcessor.h
    strings/src/StringsProcessor.cpp
    strings/src/StringsEditor.h
    strings/src/StringsEditor.cpp
)

target_compile_definitions(PhysixStrings PUBLIC
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_DISPLAY_SPLASH_SCREEN=0
)

target_link_libraries(PhysixStrings
    PRIVATE
        physix_dsp
        juce::juce_audio_utils
        juce::juce_dsp
    PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_lto_flags
        juce::juce_recommended_warning_flags
)

add_executable(physix_strings_tests
    tests/strings_tests.cpp
)
if(CMAKE_CXX_COMPILER_ID MATCHES "Clang|GNU")
    target_compile_options(physix_strings_tests PRIVATE -Wall -Wextra -O2)
endif()

# Third Instrument: Physix Brass (Webster's Horn + Aeroacoustic Lip/Single Reed + Air Jet)
juce_add_plugin(PhysixBrass
    COMPANY_NAME                "PhysixAudio"
    PLUGIN_MANUFACTURER_CODE    Phyx
    PLUGIN_CODE                 Brs1
    IS_SYNTH                    TRUE
    NEEDS_MIDI_INPUT            TRUE
    NEEDS_MIDI_OUTPUT           FALSE
    IS_MIDI_EFFECT              FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE
    COPY_PLUGIN_AFTER_BUILD     FALSE
    FORMATS                     Standalone VST3 AU
    PRODUCT_NAME                "Physix Brass"
)

target_sources(PhysixBrass PRIVATE
    brass/src/BrassProcessor.h
    brass/src/BrassProcessor.cpp
    brass/src/BrassEditor.h
    brass/src/BrassEditor.cpp
)

target_compile_definitions(PhysixBrass PUBLIC
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_DISPLAY_SPLASH_SCREEN=0
)

target_link_libraries(PhysixBrass
    PRIVATE
        physix_dsp
        juce::juce_audio_utils
        juce::juce_dsp
    PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_lto_flags
        juce::juce_recommended_warning_flags
)

add_executable(physix_brass_tests
    tests/brass_tests.cpp
)
if(CMAKE_CXX_COMPILER_ID MATCHES "Clang|GNU")
    target_compile_options(physix_brass_tests PRIVATE -Wall -Wextra -O2)
endif()

# Fourth Instrument: Physix Percussion (2D Nonlinear von Karman Plates, Bessel Membranes & Bars)
juce_add_plugin(PhysixPercussion
    COMPANY_NAME                "PhysixAudio"
    PLUGIN_MANUFACTURER_CODE    Phyx
    PLUGIN_CODE                 Prc1
    IS_SYNTH                    TRUE
    NEEDS_MIDI_INPUT            TRUE
    NEEDS_MIDI_OUTPUT           FALSE
    IS_MIDI_EFFECT              FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE
    COPY_PLUGIN_AFTER_BUILD     FALSE
    FORMATS                     Standalone VST3 AU
    PRODUCT_NAME                "Physix Percussion"
)

target_sources(PhysixPercussion PRIVATE
    percussion/src/PercussionProcessor.h
    percussion/src/PercussionProcessor.cpp
    percussion/src/PercussionEditor.h
    percussion/src/PercussionEditor.cpp
)

target_compile_definitions(PhysixPercussion PUBLIC
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_DISPLAY_SPLASH_SCREEN=0
)

target_link_libraries(PhysixPercussion
    PRIVATE
        physix_dsp
        juce::juce_audio_utils
        juce::juce_dsp
    PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_lto_flags
        juce::juce_recommended_warning_flags
)

add_executable(physix_percussion_tests
    tests/percussion_tests.cpp
)
if(CMAKE_CXX_COMPILER_ID MATCHES "Clang|GNU")
    target_compile_options(physix_percussion_tests PRIVATE -Wall -Wextra -O2)
endif()

# Fifth Instrument: Physix Plucked (Guitar, Harp, Harpsichord & Slap Bass with Tension Mod & Fret Buzz)
juce_add_plugin(PhysixPlucked
    COMPANY_NAME                "PhysixAudio"
    PLUGIN_MANUFACTURER_CODE    Phyx
    PLUGIN_CODE                 Plk1
    IS_SYNTH                    TRUE
    NEEDS_MIDI_INPUT            TRUE
    NEEDS_MIDI_OUTPUT           FALSE
    IS_MIDI_EFFECT              FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE
    COPY_PLUGIN_AFTER_BUILD     FALSE
    FORMATS                     Standalone VST3 AU
    PRODUCT_NAME                "Physix Plucked"
)

target_sources(PhysixPlucked PRIVATE
    plucked/src/PluckedProcessor.h
    plucked/src/PluckedProcessor.cpp
    plucked/src/PluckedEditor.h
    plucked/src/PluckedEditor.cpp
)

target_compile_definitions(PhysixPlucked PUBLIC
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_DISPLAY_SPLASH_SCREEN=0
)

target_link_libraries(PhysixPlucked
    PRIVATE
        physix_dsp
        juce::juce_audio_utils
        juce::juce_dsp
    PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_lto_flags
        juce::juce_recommended_warning_flags
)

add_executable(physix_plucked_tests
    tests/plucked_tests.cpp
)
if(CMAKE_CXX_COMPILER_ID MATCHES "Clang|GNU")
    target_compile_options(physix_plucked_tests PRIVATE -Wall -Wextra -O2)
endif()
