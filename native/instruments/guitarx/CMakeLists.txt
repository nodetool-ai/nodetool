# Imported source. Original build recipe: CMakeLists.original.cmake.
set(instrument_sources
    src/PluginEditor.cpp
    src/PluginProcessor.cpp
    src/ui/FretboardView.cpp
    src/ui/GuitarControls.cpp
    src/ui/GuitarKeyboard.cpp
    src/ui/GuitarLookAndFeel.cpp
)
add_library(nt_instrument_guitarx STATIC ${instrument_sources})
target_include_directories(nt_instrument_guitarx PRIVATE src)
target_compile_definitions(nt_instrument_guitarx PRIVATE
    createPluginFilter=nt_create_guitarx
    JucePlugin_Name="GUITARX"
    JucePlugin_WantsMidiInput=1 JucePlugin_ProducesMidiOutput=0
    JucePlugin_IsMidiEffect=0 JucePlugin_IsSynth=1)
target_link_libraries(nt_instrument_guitarx PUBLIC nt_instruments_juce)
if(NT_INSTRUMENTS_PLUGIN_FORMATS)
    juce_add_plugin(GuitarX
        COMPANY_NAME "GuitarX Audio"
        COMPANY_WEBSITE "https://guitarx.audio"
        BUNDLE_ID "com.guitarxaudio.guitarx"
        IS_SYNTH TRUE
        NEEDS_MIDI_INPUT TRUE
        NEEDS_MIDI_OUTPUT FALSE
        IS_MIDI_EFFECT FALSE
        EDITOR_WANTS_KEYBOARD_FOCUS TRUE
        COPY_PLUGIN_AFTER_BUILD FALSE
        PLUGIN_MANUFACTURER_CODE GtrX
        PLUGIN_CODE Gtr1
        FORMATS ${nt_plugin_formats}
        PRODUCT_NAME "GUITARX"
    )
    target_sources(GuitarX PRIVATE PluginEntry.cpp)
    target_link_libraries(GuitarX PRIVATE nt_instrument_guitarx juce::juce_audio_utils juce::juce_dsp)
endif()
