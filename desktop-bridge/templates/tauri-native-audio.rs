// Template de referência para backend Tauri (Rust) conectando ao NativeAudioBridge.ts
// Registre este comando no src-tauri/src/main.rs (ou lib.rs):
//   .invoke_handler(tauri::generate_handler![native_audio_cmd])

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum NativeAudioCommand {
    Hello {
        #[serde(rename = "sampleRate")]
        sample_rate: u32,
        #[serde(rename = "bufferFrames")]
        buffer_frames: u32,
        #[serde(rename = "deviceId")]
        device_id: String,
    },
    ConfigureAudio {
        #[serde(rename = "sampleRate")]
        sample_rate: u32,
        #[serde(rename = "bufferFrames")]
        buffer_frames: u32,
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "masterVolume")]
        master_volume: f32,
        #[serde(rename = "reverbMix")]
        reverb_mix: f32,
        #[serde(rename = "reverbDecay")]
        reverb_decay: f32,
        #[serde(rename = "reverbType")]
        reverb_type: String,
        #[serde(rename = "compressorEnabled")]
        compressor_enabled: bool,
    },
    LoadTimbre {
        #[serde(rename = "timbreId")]
        timbre_id: String,
        name: String,
        format: String,
        #[serde(rename = "folderId")]
        folder_id: String,
        #[serde(rename = "presetIndex")]
        preset_index: u32,
        #[serde(rename = "binaryBase64")]
        binary_base64: Option<String>,
    },
    SelectPreset {
        #[serde(rename = "timbreId")]
        timbre_id: String,
        #[serde(rename = "presetIndex")]
        preset_index: u32,
    },
    UnloadTimbre {
        #[serde(rename = "timbreId")]
        timbre_id: String,
    },
    SyncState {
        #[serde(flatten)]
        state: serde_json::Value,
    },
    NoteOn {
        module: String,
        midi: u8,
        velocity: f32,
        #[serde(rename = "midiChannel")]
        midi_channel: u8,
    },
    NoteOff {
        module: String,
        midi: u8,
    },
    Sustain {
        down: bool,
    },
    PitchBend {
        semitones: f32,
    },
    ModWheel {
        value: f32,
    },
    StartPad {
        key: String,
        #[serde(rename = "timbreId")]
        timbre_id: String,
        #[serde(rename = "addFifth")]
        add_fifth: bool,
        #[serde(rename = "addOctave")]
        add_octave: bool,
    },
    StopPad,
    TriggerDrumPad {
        #[serde(rename = "padId")]
        pad_id: u32,
        #[serde(rename = "timbreId")]
        timbre_id: Option<String>,
        velocity: f32,
        level: f32,
        pitch: f32,
        pan: f32,
        r#loop: bool,
        #[serde(rename = "loopTempo")]
        loop_tempo: f32,
    },
    StopDrumLoops,
    Panic,
    #[serde(other)]
    Other,
}

#[derive(Debug, Serialize, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum NativeTelemetryEvent {
    Status {
        #[serde(rename = "backendEngine")]
        backend_engine: String,
        #[serde(rename = "driverName")]
        driver_name: String,
        #[serde(rename = "sampleRate")]
        sample_rate: u32,
        #[serde(rename = "bufferFrames")]
        buffer_frames: u32,
    },
}

#[tauri::command]
pub fn native_audio_cmd(app: AppHandle, payload: NativeAudioCommand) -> Result<(), String> {
    match payload {
        NativeAudioCommand::Hello {
            sample_rate,
            buffer_frames,
            device_id: _,
        } => {
            // Inicialize aqui seu sintetizador FluidSynth (oxisynth / fluidsynth-sys)
            // usando ASIO/WASAPI no Windows ou CoreAudio no macOS.
            let _ = app.emit_all(
                "native-audio-telemetry",
                NativeTelemetryEvent::Status {
                    backend_engine: "FluidSynth + Nord Native (Tauri Rust)".into(),
                    driver_name: if cfg!(target_os = "macos") {
                        "CoreAudio".into()
                    } else {
                        "ASIO / WASAPI".into()
                    },
                    sample_rate,
                    buffer_frames,
                },
            );
        }
        NativeAudioCommand::ConfigureAudio { .. } => {}
        NativeAudioCommand::LoadTimbre { .. } => {}
        NativeAudioCommand::SelectPreset { .. } => {}
        NativeAudioCommand::UnloadTimbre { .. } => {}
        NativeAudioCommand::SyncState { .. } => {}
        NativeAudioCommand::NoteOn { .. } => {
            // Encaminhar para synth.note_on(...)
        }
        NativeAudioCommand::NoteOff { .. } => {
            // Encaminhar para synth.note_off(...)
        }
        NativeAudioCommand::Sustain { .. } => {
            // Encaminhar CC 64
        }
        NativeAudioCommand::PitchBend { .. } => {}
        NativeAudioCommand::ModWheel { .. } => {}
        NativeAudioCommand::StartPad { .. } => {}
        NativeAudioCommand::StopPad => {}
        NativeAudioCommand::TriggerDrumPad { .. } => {}
        NativeAudioCommand::StopDrumLoops => {}
        NativeAudioCommand::Panic => {
            // synth.system_reset()
        }
        NativeAudioCommand::Other => {}
    }
    Ok(())
}
