#include "PluginProcessor.h"
#include "PluginEditor.h"

WorkestraAudioProcessor::WorkestraAudioProcessor()
    : AudioProcessor (BusesProperties().withOutput ("Output", juce::AudioChannelSet::stereo(), true))
{
}

void WorkestraAudioProcessor::prepareToPlay (double, int)
{
}

void WorkestraAudioProcessor::releaseResources()
{
}

bool WorkestraAudioProcessor::isBusesLayoutSupported (const BusesLayout& layouts) const
{
    return layouts.getMainOutputChannelSet() == juce::AudioChannelSet::stereo()
        || layouts.getMainOutputChannelSet() == juce::AudioChannelSet::mono();
}

void WorkestraAudioProcessor::processBlock (juce::AudioBuffer<float>& buffer,
                                            juce::MidiBuffer&)
{
    juce::ScopedNoDenormals noDenormals;

    // Audio synthesis runs inside the embedded Web Audio engine (WebBrowserComponent).
    // Clear host output buffers so no uninitialized noise reaches the DAW bus.
    const auto totalNumInputChannels  = getTotalNumInputChannels();
    const auto totalNumOutputChannels = getTotalNumOutputChannels();

    for (auto ch = totalNumInputChannels; ch < totalNumOutputChannels; ++ch)
        buffer.clear (ch, 0, buffer.getNumSamples());

    for (auto ch = 0; ch < totalNumInputChannels; ++ch)
        buffer.clear (ch, 0, buffer.getNumSamples());
}

juce::AudioProcessorEditor* WorkestraAudioProcessor::createEditor()
{
    return new WorkestraAudioProcessorEditor (*this);
}

void WorkestraAudioProcessor::getStateInformation (juce::MemoryBlock&)
{
}

void WorkestraAudioProcessor::setStateInformation (const void*, int)
{
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new WorkestraAudioProcessor();
}
