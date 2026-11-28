# Imported source. Original build recipe: CMakeLists.original.cmake.
set(instrument_sources
    src/PluginEditor.cpp
    src/PluginProcessor.cpp
    src/ui/MoogControls.cpp
    src/ui/MoogKeyboard.cpp
    src/ui/MoogLookAndFeel.cpp
)
add_library(nt_instrument_moogx STATIC ${instrument_sources})
target_include_directories(nt_instrument_moogx PRIVATE src)
target_compile_definitions(nt_instrument_moogx PRIVATE
    createPluginFilter=nt_create_moogx
    JucePlugin_Name="MOOGX D"
    JucePlugin_WantsMidiInput=1 JucePlugin_ProducesMidiOutput=0
    JucePlugin_IsMidiEffect=0 JucePlugin_IsSynth=1)
target_link_libraries(nt_instrument_moogx PUBLIC nt_instruments_juce)
if(NT_INSTRUMENTS_PLUGIN_FORMATS)
    juce_add_plugin(MoogX
        COMPANY_NAME "MoogX DSP"
        COMPANY_WEBSITE "https://moogx.audio"
        BUNDLE_ID "com.moogxdsp.moogx"
        IS_SYNTH TRUE
        NEEDS_MIDI_INPUT TRUE
        NEEDS_MIDI_OUTPUT FALSE
        IS_MIDI_EFFECT FALSE
        EDITOR_WANTS_KEYBOARD_FOCUS TRUE
        COPY_PLUGIN_AFTER_BUILD FALSE
        PLUGIN_MANUFACTURER_CODE MgdX
        PLUGIN_CODE Mgd1
        FORMATS ${nt_plugin_formats}
        PRODUCT_NAME "MOOGX D"
    )
    target_sources(MoogX PRIVATE PluginEntry.cpp)
    target_link_libraries(MoogX PRIVATE nt_instrument_moogx juce::juce_audio_utils juce::juce_dsp)
endif()
