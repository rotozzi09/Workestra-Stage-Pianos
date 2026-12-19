// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod midi_native;
mod simd_dsp;

use midi_native::{refresh_native_midi_ports, start_native_midi_monitor, NativeMidiPortInfo};
use serde::{Deserialize, Serialize};
use simd_dsp::{
    detect_simd_capabilities, generate_reverb_ir_simd, decode_npno_batch_simd, run_simd_dsp_benchmark,
    NpnoStrokeDecodeJob, NpnoStrokeDecodeResult, SimdBenchmarkResult, SimdCapabilities,
    SimdReverbIrResponse,
};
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
#[serde(rename_all = "camelCase")]
pub struct NativeCommandAck {
    pub available: bool,
    pub backend_engine: String,
    pub driver_name: String,
    pub sample_rate: u32,
    pub buffer_frames: u32,
    pub simd: SimdCapabilities,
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
fn native_audio_cmd(app: AppHandle, payload: NativeAudioCommand) -> Result<NativeCommandAck, String> {
    let caps = detect_simd_capabilities();
    let (sample_rate, buffer_frames) = match &payload {
        NativeAudioCommand::Hello {
            sample_rate,
            buffer_frames,
            ..
        } => (*sample_rate, *buffer_frames),
        NativeAudioCommand::ConfigureAudio {
            sample_rate,
            buffer_frames,
            ..
        } => (*sample_rate, *buffer_frames),
        _ => (48_000, 128),
    };

    let backend_engine = format!("Tauri {} + Rust {}", caps.os_audio_driver, caps.simd_isa);
    let driver_name = caps.os_audio_driver.clone();

    if matches!(payload, NativeAudioCommand::Hello { .. }) {
        let _ = app.emit_all(
            "native-audio-telemetry",
            NativeTelemetryEvent::Status {
                backend_engine: backend_engine.clone(),
                driver_name: driver_name.clone(),
                sample_rate,
                buffer_frames,
            },
        );
    }

    // `available: false` keeps WKWebView CoreAudio / WebView2 WASAPI audio graph active
    // while Rust SIMD DSP accelerates Reverb IR & multi-core Nord decoding natively.
    Ok(NativeCommandAck {
        available: false,
        backend_engine,
        driver_name,
        sample_rate,
        buffer_frames,
        simd: caps,
    })
}

#[tauri::command]
fn simd_get_capabilities() -> SimdCapabilities {
    detect_simd_capabilities()
}

#[tauri::command]
fn simd_generate_reverb_ir(
    sample_rate: u32,
    duration_sec: f32,
    decay: f32,
    reverb_type: String,
) -> SimdReverbIrResponse {
    generate_reverb_ir_simd(sample_rate, duration_sec, decay, &reverb_type)
}

#[tauri::command]
fn simd_decode_npno_strokes(
    jobs: Vec<NpnoStrokeDecodeJob>,
) -> Result<Vec<NpnoStrokeDecodeResult>, String> {
    decode_npno_batch_simd(jobs)
}

#[tauri::command]
fn simd_run_benchmark() -> SimdBenchmarkResult {
    run_simd_dsp_benchmark()
}

#[tauri::command]
fn midi_start_monitor(app: AppHandle) -> Result<Vec<NativeMidiPortInfo>, String> {
    start_native_midi_monitor(&app)
}

#[tauri::command]
fn midi_list_ports(app: AppHandle) -> Result<Vec<NativeMidiPortInfo>, String> {
    refresh_native_midi_ports(&app)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeHttpResponse {
    pub status: u16,
    pub ok: bool,
    pub body: String,
}

#[tauri::command]
async fn native_http_get(
    url: String,
    headers: Option<std::collections::HashMap<String, String>>,
) -> Result<NativeHttpResponse, String> {
    use tauri::api::http::{ClientBuilder, HttpRequestBuilder, ResponseType};
    let client = ClientBuilder::new()
        .max_redirections(5)
        .build()
        .map_err(|e| format!("Falha ao inicializar cliente HTTP: {e}"))?;
    let mut req = HttpRequestBuilder::new("GET", &url)
        .map_err(|e| format!("URL inválida: {e}"))?
        .response_type(ResponseType::Text);
    if let Some(hdrs) = headers {
        for (k, v) in hdrs {
            req = req
                .header(k.as_str(), v.as_str())
                .map_err(|e| format!("Cabeçalho HTTP inválido: {e}"))?;
        }
    }
    let resp = client
        .send(req)
        .await
        .map_err(|e| format!("Erro de rede: {e}"))?;
    let data = resp
        .read()
        .await
        .map_err(|e| format!("Erro ao ler resposta HTTP: {e}"))?;
    let body = match data.data {
        serde_json::Value::String(s) => s,
        other => other.to_string(),
    };
    Ok(NativeHttpResponse {
        status: data.status,
        ok: (200..300).contains(&data.status),
        body,
    })
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            native_audio_cmd,
            simd_get_capabilities,
            simd_generate_reverb_ir,
            simd_decode_npno_strokes,
            simd_run_benchmark,
            midi_start_monitor,
            midi_list_ports,
            native_http_get
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
