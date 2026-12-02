# Imported source. Original build recipe: CMakeLists.original.cmake.
set(instrument_sources
    src/PluginEditor.cpp
    src/PluginProcessor.cpp
    src/ui/ProphetControls.cpp
    src/ui/ProphetKeyboard.cpp
    src/ui/ProphetLookAndFeel.cpp
)
add_library(nt_instrument_prophetx STATIC ${instrument_sources})
target_include_directories(nt_instrument_prophetx PRIVATE src)
target_compile_definitions(nt_instrument_prophetx PRIVATE
    createPluginFilter=nt_create_prophetx
    JucePlugin_Name="PROPHET-X 5"
    JucePlugin_WantsMidiInput=1 JucePlugin_ProducesMidiOutput=0
    JucePlugin_IsMidiEffect=0 JucePlugin_IsSynth=1)
target_link_libraries(nt_instrument_prophetx PUBLIC nt_instruments_juce)
if(NT_INSTRUMENTS_PLUGIN_FORMATS)
    juce_add_plugin(ProphetX
        COMPANY_NAME "ProphetX Audio"
        COMPANY_WEBSITE "https://prophetx.audio"
        BUNDLE_ID "com.prophetxaudio.prophetx5"
        IS_SYNTH TRUE
        NEEDS_MIDI_INPUT TRUE
        NEEDS_MIDI_OUTPUT FALSE
        IS_MIDI_EFFECT FALSE
        EDITOR_WANTS_KEYBOARD_FOCUS TRUE
        COPY_PLUGIN_AFTER_BUILD FALSE
        PLUGIN_MANUFACTURER_CODE PrpX
        PLUGIN_CODE Prp5
        FORMATS ${nt_plugin_formats}
        PRODUCT_NAME "PROPHET-X 5"
    )
    target_sources(ProphetX PRIVATE PluginEntry.cpp)
    target_link_libraries(ProphetX PRIVATE nt_instrument_prophetx juce::juce_audio_utils juce::juce_dsp)
endif()
