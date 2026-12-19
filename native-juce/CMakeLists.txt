cmake_minimum_required(VERSION 3.22)

if(APPLE AND NOT DEFINED CMAKE_OSX_ARCHITECTURES)
    set(CMAKE_OSX_ARCHITECTURES "arm64;x86_64" CACHE STRING "macOS Universal Binary architectures" FORCE)
endif()

if(APPLE AND NOT DEFINED CMAKE_OSX_DEPLOYMENT_TARGET)
    set(CMAKE_OSX_DEPLOYMENT_TARGET "11.0" CACHE STRING "Minimum macOS deployment target" FORCE)
endif()

project(WorkestraStagePianos VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

include(FetchContent)

# JUCE 8.0.13
FetchContent_Declare(
    JUCE
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG        8.0.13
    GIT_SHALLOW    TRUE
)
FetchContent_MakeAvailable(JUCE)

# Ensure compiled web UI bundle exists before generating BinaryData
set(WEBUI_ZIP_PATH "${CMAKE_CURRENT_SOURCE_DIR}/webui.zip")
if(NOT EXISTS "${WEBUI_ZIP_PATH}")
    message(FATAL_ERROR
        "native-juce/webui.zip not found!\n"
        "Run 'npm install --no-audit --no-fund --legacy-peer-deps && npm run build', "
        "remove unused assets from dist/, and zip the contents of dist/ into native-juce/webui.zip "
        "with index.html at the archive root."
    )
endif()

if(APPLE)
    set(WORKESTRA_FORMATS AU VST3 Standalone)
else()
    set(WORKESTRA_FORMATS VST3 Standalone)
endif()

juce_add_plugin(WorkestraStagePianos
    COMPANY_NAME                "Workestra"
    COMPANY_WEBSITE             "https://workestra.local"
    BUNDLE_ID                   "com.workestra.stagepianos"
    PLUGIN_MANUFACTURER_CODE    Wkst
    PLUGIN_CODE                 WkSP
    PRODUCT_NAME                "Workestra Stage Pianos"
    FORMATS                     ${WORKESTRA_FORMATS}
    IS_SYNTH                    TRUE
    NEEDS_MIDI_INPUT            TRUE
    NEEDS_MIDI_OUTPUT           TRUE
    IS_MIDI_EFFECT              FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE
    COPY_PLUGIN_AFTER_BUILD     FALSE
    NEEDS_WEBVIEW2              TRUE
)

# Embed dist/ archive (index.html at zip root) as BinaryData::webui_zip
juce_add_binary_data(WorkestraWebUI
    HEADER_NAME "BinaryData.h"
    NAMESPACE   BinaryData
    SOURCES     "${WEBUI_ZIP_PATH}"
)
set_target_properties(WorkestraWebUI PROPERTIES POSITION_INDEPENDENT_CODE ON)

target_sources(WorkestraStagePianos
    PRIVATE
        Source/PluginProcessor.h
        Source/PluginProcessor.cpp
        Source/PluginEditor.h
        Source/PluginEditor.cpp
)

target_compile_definitions(WorkestraStagePianos
    PUBLIC
        JUCE_WEB_BROWSER=1
        JUCE_USE_CURL=0
        JUCE_VST3_CAN_REPLACE_VST2=0
        JUCE_MODAL_LOOPS_PERMITTED=0
        JUCE_DISPLAY_SPLASH_SCREEN=0
        $<$<PLATFORM_ID:Windows>:JUCE_USE_WIN_WEBVIEW2_WITH_STATIC_LINKING=1>
)

target_link_libraries(WorkestraStagePianos
    PRIVATE
        WorkestraWebUI
        juce::juce_audio_utils
        juce::juce_gui_extra
    PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_lto_flags
        juce::juce_recommended_warning_flags
)
