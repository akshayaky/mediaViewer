use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
    thread,
};
use tauri::Emitter;

const SERVICE: &str = "_veyview._tcp.local.";
#[derive(Clone, PartialEq, Serialize)]
pub struct Endpoint {
    ip: String,
    port: u16,
}
struct Discovery {
    daemon: ServiceDaemon,
    endpoints: Arc<Mutex<HashMap<String, Vec<Endpoint>>>>,
}
static STATE: OnceLock<Mutex<Option<Discovery>>> = OnceLock::new();
fn state() -> &'static Mutex<Option<Discovery>> {
    STATE.get_or_init(|| Mutex::new(None))
}

#[tauri::command]
pub fn sync_discovery_start(
    app: tauri::AppHandle,
    device_id: String,
    port: u16,
) -> Result<(), String> {
    let mut state = state().lock().map_err(|e| e.to_string())?;
    if state.is_some() {
        return Ok(());
    }
    let daemon = ServiceDaemon::new().map_err(|e| e.to_string())?;
    let info = ServiceInfo::new(
        SERVICE,
        &device_id,
        &format!("{device_id}.local."),
        "",
        port,
        None,
    )
    .map_err(|e| e.to_string())?
    .enable_addr_auto();
    daemon.register(info).map_err(|e| e.to_string())?;
    let events = daemon.browse(SERVICE).map_err(|e| e.to_string())?;
    let endpoints = Arc::new(Mutex::new(HashMap::new()));
    let cache = Arc::clone(&endpoints);
    let own_name = format!("{device_id}.{SERVICE}").to_lowercase();
    thread::spawn(move || {
        while let Ok(event) = events.recv() {
            let Ok(mut cache) = cache.lock() else { break };
            match event {
                ServiceEvent::ServiceResolved(info) => {
                    let addresses = info
                        .get_addresses_v4()
                        .into_iter()
                        .map(|ip| Endpoint {
                            ip: ip.to_string(),
                            port: info.get_port(),
                        })
                        .collect();
                    let name = info.get_fullname().to_lowercase();
                    if name != own_name && cache.get(&name) != Some(&addresses) {
                        let _ = app.emit(
                            "sync:peer-address",
                            name.trim_end_matches(SERVICE).trim_end_matches('.'),
                        );
                    }
                    cache.insert(name, addresses);
                }
                ServiceEvent::ServiceRemoved(_, name) => {
                    cache.remove(&name.to_lowercase());
                }
                _ => {}
            }
        }
    });
    *state = Some(Discovery { daemon, endpoints });
    Ok(())
}
#[tauri::command]
pub fn sync_discovery_lookup(device_id: String) -> Vec<Endpoint> {
    let Ok(guard) = state().lock() else {
        return vec![];
    };
    guard
        .as_ref()
        .and_then(|s| {
            s.endpoints
                .lock()
                .ok()?
                .get(&format!("{device_id}.{SERVICE}").to_lowercase())
                .cloned()
        })
        .unwrap_or_default()
}
pub fn stop() {
    if let Ok(mut guard) = state().lock() {
        if let Some(state) = guard.take() {
            let _ = state.daemon.shutdown();
        }
    }
}
