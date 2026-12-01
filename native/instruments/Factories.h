#pragma once
#include <juce_audio_processors/juce_audio_processors.h>

// JUCE factory ownership transfers to the caller. Adopt immediately in unique_ptr.
juce::AudioProcessor* JUCE_CALLTYPE nt_create_prophetx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_rhodex();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_hammondx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_grainy();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_dxxx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_dreadx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_junox();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_guitarx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_choirx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_moogx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_bassx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_drumx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_impactx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_physix();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_worldx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_physix_strings();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_physix_brass();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_physix_percussion();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_physix_plucked();
juce::AudioProcessorValueTreeState& nt_parameters_prophetx(juce::AudioProcessor&);
juce::AudioProcessorValueTreeState& nt_parameters_rhodex(juce::AudioProcessor&);
juce::AudioProcessorValueTreeState& nt_parameters_hammondx(juce::AudioProcessor&);
juce::AudioProcessorValueTreeState& nt_parameters_grainy(juce::AudioProcessor&);
juce::AudioProcessorValueTreeState& nt_parameters_dxxx(juce::AudioProcessor&);
juce::AudioProcessorValueTreeState& nt_parameters_dreadx(juce::AudioProcessor&);
juce::AudioProcessorValueTreeState& nt_parameters_junox(juce::AudioProcessor&);
juce::AudioProcessorValueTreeState& nt_parameters_guitarx(juce::AudioProcessor&);
juce::AudioProcessorValueTreeState& nt_parameters_choirx(juce::AudioProcessor&);
juce::AudioProcessorValueTreeState& nt_parameters_moogx(juce::AudioProcessor&);
juce::AudioProcessorValueTreeState& nt_parameters_bassx(juce::AudioProcessor&);
juce::AudioProcessorValueTreeState& nt_parameters_drumx(juce::AudioProcessor&);
juce::AudioProcessorValueTreeState& nt_parameters_impactx(juce::AudioProcessor&);
juce::AudioProcessorValueTreeState& nt_parameters_physix(juce::AudioProcessor&);
juce::AudioProcessorValueTreeState& nt_parameters_worldx(juce::AudioProcessor&);
juce::AudioProcessorValueTreeState& nt_parameters_physix_strings(juce::AudioProcessor&);
juce::AudioProcessorValueTreeState& nt_parameters_physix_brass(juce::AudioProcessor&);
juce::AudioProcessorValueTreeState& nt_parameters_physix_percussion(juce::AudioProcessor&);
juce::AudioProcessorValueTreeState& nt_parameters_physix_plucked(juce::AudioProcessor&);
