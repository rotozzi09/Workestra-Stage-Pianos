#include "PluginEditor.h"

#include <algorithm>
#include <cctype>
#include <cstddef>
#include <cstring>
#include <string>
#include <vector>

#include "BinaryData.h"

namespace
{
std::string normaliseZipPath (std::string path)
{
    std::replace (path.begin(), path.end(), '\\', '/');

    // Strip query string and fragment if present
    const auto queryPos = path.find ('?');
    if (queryPos != std::string::npos)
        path.erase (queryPos);

    const auto hashPos = path.find ('#');
    if (hashPos != std::string::npos)
        path.erase (hashPos);

    // Strip leading slashes or "./"
    while (! path.empty() && path.front() == '/')
        path.erase (path.begin());

    while (path.rfind ("./", 0) == 0)
        path.erase (0, 2);

    if (path.empty())
        return "index.html";

    return path;
}

std::string toLowerAscii (std::string value)
{
    std::transform (value.begin(), value.end(), value.begin(),
                    [] (unsigned char c) { return static_cast<char> (std::tolower (c)); });
    return value;
}

juce::File getWebView2UserDataFolder()
{
    return juce::File::getSpecialLocation (juce::File::userApplicationDataDirectory)
        .getChildFile ("Workestra Stage Pianos")
        .getChildFile ("WebView2");
}
} // namespace

WorkestraAudioProcessorEditor::WorkestraAudioProcessorEditor (WorkestraAudioProcessor& p)
    : AudioProcessorEditor (&p)
{
    initialiseWebUiArchive();

    auto options = juce::WebBrowserComponent::Options{}
        .withKeepPageLoadedWhenBrowserIsHidden()
        .withResourceProvider ([this] (const juce::String& url)
                               {
                                   return provideResource (url);
                               });

#if JUCE_WINDOWS
    const auto userDataFolder = getWebView2UserDataFolder();
    userDataFolder.createDirectory();

    options = options
        .withBackend (juce::WebBrowserComponent::Options::Backend::webview2)
        .withWinWebView2Options (
            juce::WebBrowserComponent::Options::WinWebView2{}
                .withUserDataFolder (userDataFolder)
                .withStatusBarDisabled()
                .withBuiltInErrorPageDisabled());
#endif

    webBrowser = std::make_unique<juce::WebBrowserComponent> (options);
    addAndMakeVisible (*webBrowser);

    setResizable (true, true);
    setResizeLimits (960, 600, 3840, 2160);
    setSize (1480, 920);

    webBrowser->goToURL (juce::WebBrowserComponent::getResourceProviderRoot() + "index.html");
}

WorkestraAudioProcessorEditor::~WorkestraAudioProcessorEditor()
{
    // Destroy WebBrowserComponent first so no ResourceProvider call can race with zip destruction.
    webBrowser.reset();
}

void WorkestraAudioProcessorEditor::initialiseWebUiArchive()
{
    const juce::ScopedLock lock (zipLock);

    webUiStream = std::make_unique<juce::MemoryInputStream> (
        BinaryData::webui_zip,
        static_cast<std::size_t> (BinaryData::webui_zipSize),
        false);

    webUiZip = std::make_unique<juce::ZipFile> (*webUiStream);
    zipEntryIndex.clear();

    const int numEntries = webUiZip->getNumEntries();
    zipEntryIndex.reserve (static_cast<std::size_t> (numEntries));

    for (int i = 0; i < numEntries; ++i)
    {
        if (const auto* entry = webUiZip->getEntry (i))
        {
            const auto key = normaliseZipPath (entry->filename.toStdString());
            zipEntryIndex.emplace (key, i);
        }
    }
}

juce::String WorkestraAudioProcessorEditor::getMimeTypeForPath (const std::string& path)
{
    const auto dotPos = path.find_last_of ('.');
    const auto ext = (dotPos != std::string::npos) ? toLowerAscii (path.substr (dotPos)) : std::string{};

    if (ext == ".html" || ext == ".htm")
        return "text/html; charset=utf-8";
    if (ext == ".js" || ext == ".mjs")
        return "text/javascript; charset=utf-8";
    if (ext == ".css")
        return "text/css; charset=utf-8";
    if (ext == ".json" || ext == ".map")
        return "application/json; charset=utf-8";
    if (ext == ".wasm")
        return "application/wasm";
    if (ext == ".svg")
        return "image/svg+xml";
    if (ext == ".png")
        return "image/png";
    if (ext == ".jpg" || ext == ".jpeg")
        return "image/jpeg";
    if (ext == ".gif")
        return "image/gif";
    if (ext == ".webp")
        return "image/webp";
    if (ext == ".ico")
        return "image/x-icon";
    if (ext == ".woff2")
        return "font/woff2";
    if (ext == ".woff")
        return "font/woff";
    if (ext == ".ttf")
        return "font/ttf";
    if (ext == ".otf")
        return "font/otf";
    if (ext == ".wav")
        return "audio/wav";
    if (ext == ".flac")
        return "audio/flac";
    if (ext == ".m4a")
        return "audio/mp4";
    if (ext == ".mp3")
        return "audio/mpeg";
    if (ext == ".ogg")
        return "audio/ogg";
    if (ext == ".xml")
        return "application/xml; charset=utf-8";
    if (ext == ".txt")
        return "text/plain; charset=utf-8";

    return "application/octet-stream";
}

std::optional<juce::WebBrowserComponent::Resource>
WorkestraAudioProcessorEditor::provideResource (const juce::String& url)
{
    const auto cleanUrl = juce::URL::removeEscapeChars (url).toStdString();
    auto lookupPath = normaliseZipPath (cleanUrl);

    const juce::ScopedLock lock (zipLock);
    if (! webUiZip)
        return std::nullopt;

    auto it = zipEntryIndex.find (lookupPath);
    if (it == zipEntryIndex.end())
    {
        // Fallback for SPA navigation routes without a file extension
        if (lookupPath.find_last_of ('.') == std::string::npos ||
            (lookupPath.find_last_of ('/') != std::string::npos &&
             lookupPath.find_last_of ('.') < lookupPath.find_last_of ('/')))
        {
            lookupPath = "index.html";
            it = zipEntryIndex.find (lookupPath);
        }
    }

    if (it == zipEntryIndex.end())
        return std::nullopt;

    std::unique_ptr<juce::InputStream> entryStream (webUiZip->createStreamForEntry (it->second));
    if (! entryStream)
        return std::nullopt;

    std::vector<std::byte> bytes;
    const auto totalLength = entryStream->getTotalLength();
    if (totalLength > 0)
    {
        bytes.resize (static_cast<std::size_t> (totalLength));
        const auto bytesRead = entryStream->read (bytes.data(), static_cast<int> (totalLength));
        if (bytesRead >= 0)
            bytes.resize (static_cast<std::size_t> (bytesRead));
    }
    else
    {
        juce::MemoryBlock block;
        entryStream->readIntoMemoryBlock (block);
        bytes.resize (block.getSize());
        if (! bytes.empty())
            std::memcpy (bytes.data(), block.getData(), block.getSize());
    }

    return juce::WebBrowserComponent::Resource {
        std::move (bytes),
        getMimeTypeForPath (lookupPath)
    };
}

void WorkestraAudioProcessorEditor::paint (juce::Graphics& g)
{
    g.fillAll (juce::Colour (0xff111419));
}

void WorkestraAudioProcessorEditor::resized()
{
    if (webBrowser)
        webBrowser->setBounds (getLocalBounds());
}
