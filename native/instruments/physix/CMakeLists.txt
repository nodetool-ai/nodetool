# Imported source. Original build recipe: CMakeLists.original.cmake.
set(instrument_sources
    src/PluginEditor.cpp
    src/PluginProcessor.cpp
)
add_library(nt_instrument_physix STATIC ${instrument_sources})
target_include_directories(nt_instrument_physix PRIVATE src)
target_compile_definitions(nt_instrument_physix PRIVATE
    createPluginFilter=nt_create_physix
    JucePlugin_Name="Physix Piano"
    JucePlugin_WantsMidiInput=1 JucePlugin_ProducesMidiOutput=0
    JucePlugin_IsMidiEffect=0 JucePlugin_IsSynth=1)
target_link_libraries(nt_instrument_physix PUBLIC nt_instruments_juce)
juce_add_binary_data(PhysixAssets SOURCES ir/spruce_soundboard_fdtd.wav ir/piano_harp_sympathetic.wav)
target_link_libraries(nt_instrument_physix PRIVATE PhysixAssets)
foreach(variant IN ITEMS strings brass percussion plucked)
    string(SUBSTRING "${variant}" 0 1 initial)
    string(TOUPPER "${initial}" initial)
    string(SUBSTRING "${variant}" 1 -1 rest)
    set(prefix "${initial}${rest}")
    add_library(nt_instrument_physix_${variant} STATIC
        ${variant}/src/${prefix}Processor.cpp ${variant}/src/${prefix}Editor.cpp)
    target_include_directories(nt_instrument_physix_${variant} PRIVATE src)
    target_compile_definitions(nt_instrument_physix_${variant} PRIVATE
        NT_JUCE_IN_PROCESS=1 createPluginFilter=nt_create_physix_${variant}
        JucePlugin_Name="Physix ${prefix}"
        JucePlugin_WantsMidiInput=1 JucePlugin_ProducesMidiOutput=0
        JucePlugin_IsMidiEffect=0 JucePlugin_IsSynth=1)
    target_link_libraries(nt_instrument_physix_${variant} PUBLIC nt_instruments_juce)
endforeach()
if(NT_INSTRUMENTS_PLUGIN_FORMATS)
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
        FORMATS ${nt_plugin_formats}
        PRODUCT_NAME                "Physix Piano"
    )
    target_sources(PhysixPiano PRIVATE PluginEntry.cpp)
    target_link_libraries(PhysixPiano PRIVATE nt_instrument_physix juce::juce_audio_utils juce::juce_dsp)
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
        FORMATS ${nt_plugin_formats}
        PRODUCT_NAME                "Physix Strings"
    )
    target_sources(PhysixStrings PRIVATE strings/src/StringsProcessor.cpp strings/src/StringsEditor.cpp)
    target_include_directories(PhysixStrings PRIVATE src)
    target_link_libraries(PhysixStrings PRIVATE nt_instruments_juce)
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
        FORMATS ${nt_plugin_formats}
        PRODUCT_NAME                "Physix Brass"
    )
    target_sources(PhysixBrass PRIVATE brass/src/BrassEditor.cpp brass/src/BrassProcessor.cpp)
    target_include_directories(PhysixBrass PRIVATE src)
    target_link_libraries(PhysixBrass PRIVATE nt_instruments_juce)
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
        FORMATS ${nt_plugin_formats}
        PRODUCT_NAME                "Physix Percussion"
    )
    target_sources(PhysixPercussion PRIVATE percussion/src/PercussionEditor.cpp percussion/src/PercussionProcessor.cpp)
    target_include_directories(PhysixPercussion PRIVATE src)
    target_link_libraries(PhysixPercussion PRIVATE nt_instruments_juce)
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
        FORMATS ${nt_plugin_formats}
        PRODUCT_NAME                "Physix Plucked"
    )
    target_sources(PhysixPlucked PRIVATE plucked/src/PluckedProcessor.cpp plucked/src/PluckedEditor.cpp)
    target_include_directories(PhysixPlucked PRIVATE src)
    target_link_libraries(PhysixPlucked PRIVATE nt_instruments_juce)
endif()
