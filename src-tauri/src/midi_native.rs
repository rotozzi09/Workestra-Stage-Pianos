//! Native OS MIDI Input bridge for Workestra Stage Pianos via `midir`
//! (CoreMIDI on macOS, WinMM on Windows, ALSA on Linux) with hot-plug monitoring.

use midir::{Ignore, MidiInput, MidiInputConnection};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Manager};

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct NativeMidiPortInfo {
    pub id: String,
    pub name: String,
    pub manufacturer: String,
    pub state: String,
    pub connection: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct NativeMidiMessageEvent {
    pub port_id: String,
    pub port_name: String,
    pub bytes: Vec<u8>,
}

struct NativeMidiManager {
    connections: Vec<MidiInputConnection<()>>,
    ports: Vec<NativeMidiPortInfo>,
    last_signature: String,
    monitor_started: bool,
}

impl Default for NativeMidiManager {
    fn default() -> Self {
        Self {
            connections: Vec::new(),
            ports: Vec::new(),
            last_signature: String::new(),
            monitor_started: false,
        }
    }
}

static MIDI_MANAGER: OnceLock<Mutex<NativeMidiManager>> = OnceLock::new();

fn manager() -> &'static Mutex<NativeMidiManager> {
    MIDI_MANAGER.get_or_init(|| Mutex::new(NativeMidiManager::default()))
}

fn os_midi_driver_label() -> &'static str {
    if cfg!(target_os = "macos") {
        "CoreMIDI (macOS)"
    } else if cfg!(target_os = "windows") {
        "WinMM MIDI (Windows)"
    } else {
        "ALSA MIDI (Linux)"
    }
}

fn scan_port_names() -> Result<Vec<String>, String> {
    let midi_scan = MidiInput::new("Workestra-Stage-MIDI-Scan")
        .map_err(|e| format!("Falha ao inicializar CoreMIDI/WinMM: {e}"))?;
    let ports = midi_scan.ports();
    let mut names = Vec::with_capacity(ports.len());
    for (idx, port) in ports.iter().enumerate() {
        let name = midi_scan
            .port_name(port)
            .unwrap_or_else(|_| format!("Controlador MIDI {}", idx + 1));
        names.push(name);
    }
    Ok(names)
}

fn reconnect_all_ports(app: &AppHandle, force: bool) -> Result<Vec<NativeMidiPortInfo>, String> {
    let port_names = scan_port_names()?;
    let signature = port_names.join("||");

    {
        let guard = manager()
            .lock()
            .map_err(|_| "Mutex MIDI nativo indisponível".to_string())?;
        if !force && guard.last_signature == signature && !guard.ports.is_empty() {
            return Ok(guard.ports.clone());
        }
        if !force && guard.last_signature == signature && port_names.is_empty() {
            return Ok(Vec::new());
        }
    }

    // Drop old connections before re-opening ports cleanly
    {
        let mut guard = manager()
            .lock()
            .map_err(|_| "Mutex MIDI nativo indisponível".to_string())?;
        guard.connections.clear();
        guard.ports.clear();
    }

    let mut new_connections: Vec<MidiInputConnection<()>> = Vec::with_capacity(port_names.len());
    let mut new_ports: Vec<NativeMidiPortInfo> = Vec::with_capacity(port_names.len());
    let mut name_counts: HashMap<String, usize> = HashMap::new();
    let driver_label = os_midi_driver_label().to_string();

    for (idx, raw_name) in port_names.iter().enumerate() {
        let count = name_counts.entry(raw_name.clone()).or_insert(0);
        *count += 1;
        let port_id = if *count == 1 {
            format!("native-midi:{raw_name}")
        } else {
            format!("native-midi:{raw_name} #{count}")
        };
        let display_name = if *count == 1 {
            raw_name.clone()
        } else {
            format!("{raw_name} ({count})")
        };

        let mut midi_in = match MidiInput::new("Workestra-Stage-MIDI") {
            Ok(m) => m,
            Err(_) => continue,
        };
        // Filter SysEx, Clock (0xF8..0xFC), and Active Sensing (0xFE) in native driver
        midi_in.ignore(Ignore::All);

        let ports_now = midi_in.ports();
        let Some(port_ref) = ports_now.get(idx) else {
            continue;
        };

        let app_clone = app.clone();
        let cb_port_id = port_id.clone();
        let cb_port_name = display_name.clone();
        let conn_name = format!("workestra-in-{idx}");

        if let Ok(conn) = midi_in.connect(
            port_ref,
            &conn_name,
            move |_stamp, message, _| {
                if message.is_empty() {
                    return;
                }
                let _ = app_clone.emit_all(
                    "native-midi-message",
                    NativeMidiMessageEvent {
                        port_id: cb_port_id.clone(),
                        port_name: cb_port_name.clone(),
                        bytes: message.to_vec(),
                    },
                );
            },
            (),
        ) {
            new_connections.push(conn);
            new_ports.push(NativeMidiPortInfo {
                id: port_id,
                name: display_name,
                manufacturer: driver_label.clone(),
                state: "connected".to_string(),
                connection: "open".to_string(),
            });
        }
    }

    let mut guard = manager()
        .lock()
        .map_err(|_| "Mutex MIDI nativo indisponível".to_string())?;
    guard.connections = new_connections;
    guard.ports = new_ports.clone();
    guard.last_signature = signature;
    drop(guard);

    let _ = app.emit_all("native-midi-devices", new_ports.clone());
    Ok(new_ports)
}

pub fn refresh_native_midi_ports(app: &AppHandle) -> Result<Vec<NativeMidiPortInfo>, String> {
    reconnect_all_ports(app, true)
}

pub fn start_native_midi_monitor(app: &AppHandle) -> Result<Vec<NativeMidiPortInfo>, String> {
    let ports = reconnect_all_ports(app, false)?;

    let should_spawn = {
        let mut guard = manager()
            .lock()
            .map_err(|_| "Mutex MIDI nativo indisponível".to_string())?;
        if guard.monitor_started {
            false
        } else {
            guard.monitor_started = true;
            true
        }
    };

    if should_spawn {
        let app_bg = app.clone();
        std::thread::Builder::new()
            .name("workestra-midi-hotplug".to_string())
            .spawn(move || loop {
                std::thread::sleep(Duration::from_millis(1400));
                let _ = reconnect_all_ports(&app_bg, false);
            })
            .ok();
    }

    Ok(ports)
}
