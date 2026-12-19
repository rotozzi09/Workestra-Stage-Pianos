#pragma once

#include <cstddef>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_extra/juce_gui_extra.h>

#include "PluginProcessor.h"

class WorkestraAudioProcessorEditor final : public juce::AudioProcessorEditor
{
public:
    explicit WorkestraAudioProcessorEditor (WorkestraAudioProcessor& processor);
    ~WorkestraAudioProcessorEditor() override;

    void paint (juce::Graphics& g) override;
    void resized() override;

private:
    std::optional<juce::WebBrowserComponent::Resource> provideResource (const juce::String& url);
    static juce::String getMimeTypeForPath (const std::string& path);

    void initialiseWebUiArchive();

    // Archive members are declared before webBrowser so they outlive its ResourceProvider callback.
    juce::CriticalSection zipLock;
    std::unique_ptr<juce::MemoryInputStream> webUiStream;
    std::unique_ptr<juce::ZipFile> webUiZip;
    std::unordered_map<std::string, int> zipEntryIndex;

    std::unique_ptr<juce::WebBrowserComponent> webBrowser;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (WorkestraAudioProcessorEditor)
};
