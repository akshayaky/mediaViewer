use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

const ACTIVE_CHECK_INTERVAL_SECS: u64 = 5;
const EXTERNAL_SCAN_EVERY_TICKS: u64 = 3; // 3 * 5s = 15s
const HEARTBEAT_INTERVAL_SECS: u64 = 30;
const PENDING_LAUNCH_TTL_SECS: u64 = 120;
const MANIFEST_REFRESH_INTERVAL_SECS: u64 = 60;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveGameSessionDto {
    pub id: String,
    pub media_id: String,
    pub media_title: String,
    pub local_file_id: Option<String>,
    pub executable_path: Option<String>,
    pub process_name: Option<String>,
    pub launch_source: String,
    pub started_at: String,
    pub last_heartbeat: String,
    pub total_duration_seconds: f64,
    pub foreground_duration_seconds: f64,
    pub is_foreground: bool,
    pub device_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameSessionEndedEvent {
    pub id: String,
    pub media_id: String,
    pub status: String,
    pub exit_code: Option<i64>,
    pub total_duration_seconds: f64,
    pub foreground_duration_seconds: f64,
    pub ended_at: String,
}

#[derive(Debug, Clone)]
struct RegisteredGameTarget {
    title: String,
    local_file_id: Option<String>,
}

#[derive(Debug, Clone)]
struct GameRegistry {
    device_id: String,
    external_detection_enabled: bool,
    games: HashMap<String, RegisteredGameTarget>,
    exe_path_to_media: HashMap<String, (String, Option<String>)>,
    exe_name_to_media: HashMap<String, Vec<String>>,
    dir_to_media: Vec<(String, String)>, // (normalized_dir_with_sep, media_id) sorted longest first
}

impl Default for GameRegistry {
    fn default() -> Self {
        Self {
            device_id: String::new(),
            external_detection_enabled: true,
            games: HashMap::new(),
            exe_path_to_media: HashMap::new(),
            exe_name_to_media: HashMap::new(),
            dir_to_media: Vec::new(),
        }
    }
}

#[derive(Debug, Clone)]
struct PendingLaunch {
    media_id: String,
    local_file_id: Option<String>,
    title: String,
    direct_exe_hint: Option<String>,
    spawned_pid: Option<u32>,
    launched_at_100ns: u64,
    expires_at: Instant,
}

#[derive(Debug)]
struct TrackedPid {
    start_time: u64,
    #[cfg(target_os = "windows")]
    handle: windows_platform::SafeProcessHandle,
}

struct ActiveSession {
    id: String,
    media_id: String,
    media_title: String,
    local_file_id: Option<String>,
    executable_path: String,
    process_name: String,
    primary_pid: u32,
    primary_start_time: u64,
    primary_exit_code: Option<i64>,
    tracked_pids: HashMap<u32, TrackedPid>,
    launch_source: String,
    started_at: String,
    last_heartbeat_iso: String,
    total_duration_seconds: f64,
    foreground_duration_seconds: f64,
    is_foreground: bool,
    last_unbiased_100ns: u64,
    last_persisted_at: Instant,
    device_id: String,
}

impl ActiveSession {
    fn to_dto(&self) -> ActiveGameSessionDto {
        ActiveGameSessionDto {
            id: self.id.clone(),
            media_id: self.media_id.clone(),
            media_title: self.media_title.clone(),
            local_file_id: self.local_file_id.clone(),
            executable_path: Some(self.executable_path.clone()),
            process_name: Some(self.process_name.clone()),
            launch_source: self.launch_source.clone(),
            started_at: self.started_at.clone(),
            last_heartbeat: self.last_heartbeat_iso.clone(),
            total_duration_seconds: self.total_duration_seconds,
            foreground_duration_seconds: self.foreground_duration_seconds,
            is_foreground: self.is_foreground,
            device_id: self.device_id.clone(),
        }
    }
}

enum TrackerCommand {
    Init { db_path: PathBuf },
    RefreshRegistry,
    SetExternalDetection(bool),
    RegisterLaunch(PendingLaunch),
    Wake,
    Shutdown(mpsc::Sender<()>),
}

pub struct GameTrackerState {
    quitting: Arc<AtomicBool>,
    registry: Arc<Mutex<GameRegistry>>,
    active_snapshots: Arc<Mutex<Vec<ActiveGameSessionDto>>>,
    cmd_tx: Mutex<Option<mpsc::Sender<TrackerCommand>>>,
    worker_started: AtomicBool,
}

impl GameTrackerState {
    pub fn new() -> Self {
        Self {
            quitting: Arc::new(AtomicBool::new(false)),
            registry: Arc::new(Mutex::new(GameRegistry::default())),
            active_snapshots: Arc::new(Mutex::new(Vec::new())),
            cmd_tx: Mutex::new(None),
            worker_started: AtomicBool::new(false),
        }
    }

    pub fn is_quitting(&self) -> bool {
        self.quitting.load(Ordering::SeqCst)
    }

    pub fn begin_quit(&self) -> bool {
        !self.quitting.swap(true, Ordering::SeqCst)
    }

    pub fn start_worker_if_needed(&self, app: AppHandle, fallback_db_path: Option<PathBuf>) {
        if self.worker_started.swap(true, Ordering::SeqCst) {
            return;
        }
        let (tx, rx) = mpsc::channel::<TrackerCommand>();
        if let Ok(mut guard) = self.cmd_tx.lock() {
            *guard = Some(tx.clone());
        }

        let registry_ref = Arc::clone(&self.registry);
        let snapshots_ref = Arc::clone(&self.active_snapshots);

        thread::spawn(move || {
            run_tracker_loop(app, rx, tx, fallback_db_path, registry_ref, snapshots_ref);
        });
    }

    pub fn shutdown_and_flush(&self) {
        let tx = self.cmd_tx.lock().ok().and_then(|g| g.clone());
        if let Some(tx) = tx {
            let (done_tx, done_rx) = mpsc::channel();
            if tx.send(TrackerCommand::Shutdown(done_tx)).is_ok() {
                // Allow outstanding SQLite busy waits to finish off the event loop.
                if done_rx.recv_timeout(Duration::from_secs(12)).is_err() {
                    eprintln!("Game tracker shutdown was not acknowledged");
                }
            }
        }
    }

    fn send_cmd(&self, cmd: TrackerCommand) {
        if let Ok(guard) = self.cmd_tx.lock() {
            if let Some(ref tx) = *guard {
                let _ = tx.send(cmd);
            }
        }
    }
}

// ==========================================
// TIME & STRING UTILITIES
// ==========================================

fn civil_from_days(days_since_epoch: i64) -> (i64, u32, u32) {
    // Howard Hinnant's civil-from-days algorithm (UTC 1970-01-01 = day 0)
    let z = days_since_epoch + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let year = y + if m <= 2 { 1 } else { 0 };
    (year, m, d)
}

pub fn format_system_time_iso(time: SystemTime) -> String {
    let dur = time.duration_since(UNIX_EPOCH).unwrap_or_default();
    let total_secs = dur.as_secs() as i64;
    let millis = dur.subsec_millis();
    let days = total_secs.div_euclid(86_400);
    let secs_of_day = total_secs.rem_euclid(86_400);
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;
    let (year, month, day) = civil_from_days(days);
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        year, month, day, hour, minute, second, millis
    )
}

fn now_iso_utc() -> String {
    format_system_time_iso(SystemTime::now())
}

pub fn normalize_windows_path(raw: &str) -> String {
    let mut s = raw.trim().trim_matches('"').to_string();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        s = format!(r"\\{}", rest);
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        s = rest.to_string();
    }
    let replaced = s.replace('/', "\\");
    let collapsed = replaced.trim_end_matches('\\').to_lowercase();
    if collapsed.len() == 2 && collapsed.ends_with(':') {
        format!("{}\\", collapsed)
    } else {
        collapsed
    }
}

fn normalize_dir_prefix(dir: &str) -> String {
    let norm = normalize_windows_path(dir);
    if norm.is_empty() {
        norm
    } else if norm.ends_with('\\') {
        norm
    } else {
        format!("{}\\", norm)
    }
}

// Windows process creation times are FILETIME ticks since 1601, in 100 ns units.
fn windows_filetime(time: SystemTime) -> u64 {
    const UNIX_EPOCH_TICKS: u64 = 116_444_736_000_000_000;
    UNIX_EPOCH_TICKS + (time.duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos() / 100) as u64
}

fn filename_lower(path: &str) -> String {
    Path::new(path)
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_lowercase())
        .unwrap_or_default()
}

fn is_known_launcher_exe(exe_name_lower: &str) -> bool {
    matches!(
        exe_name_lower,
        "steam.exe"
            | "steamwebhelper.exe"
            | "steamservice.exe"
            | "gameoverlayui.exe"
            | "epicgameslauncher.exe"
            | "epicwebhelper.exe"
            | "epicgameslauncher-win64-shipping.exe"
            | "eosoverlayrenderer-win64-shipping.exe"
            | "eadesktop.exe"
            | "eabackgroundservice.exe"
            | "ealocalhostsvc.exe"
            | "origin.exe"
            | "upc.exe"
            | "ubisoftconnect.exe"
            | "uplaywebcore.exe"
            | "galaxyclient.exe"
            | "galaxyclientservice.exe"
            | "battle.net.exe"
            | "agent.exe"
            | "riotclientservices.exe"
            | "riotclientux.exe"
            | "riotclientuxrender.exe"
            | "playnite.desktopapp.exe"
            | "playnite.fullscreenapp.exe"
            | "heroic.exe"
            | "xboxpcapp.exe"
            | "gamingservices.exe"
            | "cmd.exe"
            | "conhost.exe"
            | "powershell.exe"
            | "pwsh.exe"
            | "wscript.exe"
            | "cscript.exe"
            | "explorer.exe"
            | "rundll32.exe"
            | "werfault.exe"
    )
}

fn is_auxiliary_or_system_exe(exe_name_lower: &str) -> bool {
    if is_known_launcher_exe(exe_name_lower) {
        return true;
    }
    if matches!(
        exe_name_lower,
        "unins000.exe"
            | "uninstall.exe"
            | "setup.exe"
            | "dxsetup.exe"
            | "vcredist_x64.exe"
            | "vcredist_x86.exe"
            | "vc_redist.x64.exe"
            | "vc_redist.x86.exe"
            | "crashreporter.exe"
            | "crashreportclient.exe"
            | "crashpad_handler.exe"
            | "unitycrashhandler32.exe"
            | "unitycrashhandler64.exe"
            | "ueprereqsetup_x64.exe"
            | "ue4prereqsetup_x64.exe"
            | "easyanticheat_setup.exe"
            | "battleye_installer.exe"
            | "cefprocess.exe"
            | "msedgewebview2.exe"
            | "svchost.exe"
            | "csrss.exe"
            | "wininit.exe"
            | "services.exe"
            | "lsass.exe"
            | "smss.exe"
            | "dwm.exe"
            | "taskhostw.exe"
            | "sihost.exe"
            | "ctfmon.exe"
            | "fontdrvhost.exe"
            | "runtimebroker.exe"
            | "searchhost.exe"
            | "shellexperiencehost.exe"
            | "startmenuexperiencehost.exe"
            | "applicationframehost.exe"
            | "audiodg.exe"
            | "spoolsv.exe"
            | "chrome.exe"
            | "msedge.exe"
            | "firefox.exe"
            | "discord.exe"
            | "code.exe"
            | "veyview.exe"
            | "tauri-app.exe"
    ) {
        return true;
    }
    exe_name_lower.contains("crashhandler")
        || exe_name_lower.contains("crashreport")
        || exe_name_lower.contains("unins")
        || exe_name_lower.contains("prereq")
        || exe_name_lower.contains("redist")
}

fn is_generic_parent_dir(norm_dir: &str) -> bool {
    if norm_dir.is_empty() {
        return true;
    }
    // Drive root like "d:" or "d:\"
    let trimmed = norm_dir.trim_end_matches('\\');
    if trimmed.len() <= 2 {
        return true;
    }
    let last_seg = trimmed.rsplit('\\').next().unwrap_or("");
    matches!(
        last_seg,
        "games"
            | "desktop"
            | "downloads"
            | "documents"
            | "program files"
            | "program files (x86)"
            | "steam"
            | "common"
            | "epic games"
            | "windows"
            | "system32"
    )
}

// ==========================================
// LAUNCHER & SHORTCUT PARSERS
// ==========================================

#[derive(Debug, Default, PartialEq, Eq)]
pub struct ShortcutTargetInfo {
    pub exe_path: Option<String>,
    pub steam_app_id: Option<String>,
    pub epic_app_name: Option<String>,
}

pub fn extract_steam_app_id(text: &str) -> Option<String> {
    let lower = text.to_lowercase();
    for marker in ["steam://rungameid/", "steam://launch/"] {
        if let Some(idx) = lower.find(marker) {
            let after = &text[idx + marker.len()..];
            let digits: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
            if !digits.is_empty() {
                return Some(digits);
            }
        }
    }
    if let Some(idx) = lower.find("-applaunch") {
        let after = text[idx + "-applaunch".len()..].trim_start();
        let digits: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
        if !digits.is_empty() {
            return Some(digits);
        }
    }
    None
}

pub fn extract_epic_app_name(text: &str) -> Option<String> {
    let lower = text.to_lowercase();
    let marker = "com.epicgames.launcher://apps/";
    if let Some(idx) = lower.find(marker) {
        let after = &text[idx + marker.len()..];
        let segment = after.split(&['?', '&', '/', '"', ' '][..]).next().unwrap_or("");
        if !segment.is_empty() {
            // Epic URIs may look like <Namespace>%3A<CatalogItemId>%3A<AppName> or <AppName>
            let decoded = segment.replace("%3A", ":").replace("%3a", ":");
            let app_part = decoded.rsplit(':').next().unwrap_or(&decoded).trim();
            if !app_part.is_empty() {
                return Some(app_part.to_string());
            }
        }
    }
    None
}

pub fn parse_url_shortcut_content(content: &str) -> ShortcutTargetInfo {
    let mut info = ShortcutTargetInfo::default();
    let mut icon_file: Option<String> = None;

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if let Some((key, val)) = line.split_once('=') {
            let k = key.trim().to_ascii_lowercase();
            let v = val.trim();
            if k == "url" {
                if let Some(app_id) = extract_steam_app_id(v) {
                    info.steam_app_id = Some(app_id);
                }
                if let Some(epic) = extract_epic_app_name(v) {
                    info.epic_app_name = Some(epic);
                }
            } else if k == "iconfile" && v.to_ascii_lowercase().ends_with(".exe") {
                icon_file = Some(v.to_string());
            }
        }
    }

    if let Some(icon) = icon_file {
        let name = filename_lower(&icon);
        if !is_known_launcher_exe(&name) {
            info.exe_path = Some(icon);
        }
    }
    info
}

fn read_cstr_ansi(bytes: &[u8], offset: usize) -> Option<String> {
    if offset >= bytes.len() {
        return None;
    }
    let slice = &bytes[offset..];
    let end = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
    let s = String::from_utf8_lossy(&slice[..end]).into_owned();
    if s.is_empty() { None } else { Some(s) }
}

fn read_cstr_utf16(bytes: &[u8], offset: usize) -> Option<String> {
    if offset + 1 >= bytes.len() {
        return None;
    }
    let mut units = Vec::new();
    let mut pos = offset;
    while pos + 1 < bytes.len() {
        let u = u16::from_le_bytes([bytes[pos], bytes[pos + 1]]);
        if u == 0 {
            break;
        }
        units.push(u);
        pos += 2;
    }
    if units.is_empty() {
        None
    } else {
        Some(String::from_utf16_lossy(&units))
    }
}

fn read_lnk_string_data(bytes: &[u8], cursor: &mut usize, is_unicode: bool) -> Option<String> {
    if *cursor + 2 > bytes.len() {
        return None;
    }
    let char_count = u16::from_le_bytes([bytes[*cursor], bytes[*cursor + 1]]) as usize;
    *cursor += 2;
    let byte_len = if is_unicode { char_count * 2 } else { char_count };
    if *cursor + byte_len > bytes.len() {
        *cursor = bytes.len();
        return None;
    }
    let slice = &bytes[*cursor..*cursor + byte_len];
    *cursor += byte_len;
    if is_unicode {
        let units: Vec<u16> = slice
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        Some(String::from_utf16_lossy(&units))
    } else {
        Some(String::from_utf8_lossy(slice).into_owned())
    }
}

pub fn parse_lnk_bytes(data: &[u8]) -> ShortcutTargetInfo {
    let mut info = ShortcutTargetInfo::default();
    if data.len() < 76 {
        return info;
    }
    let header_size = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
    if header_size != 0x4C {
        return info;
    }
    let flags = u32::from_le_bytes([data[20], data[21], data[22], data[23]]);
    let has_id_list = (flags & 0x01) != 0;
    let has_link_info = (flags & 0x02) != 0;
    let has_name = (flags & 0x04) != 0;
    let has_relative_path = (flags & 0x08) != 0;
    let has_working_dir = (flags & 0x10) != 0;
    let has_arguments = (flags & 0x20) != 0;
    let is_unicode = (flags & 0x80) != 0;

    let mut cursor = 76usize;
    if has_id_list {
        if cursor + 2 > data.len() {
            return info;
        }
        let id_list_size = u16::from_le_bytes([data[cursor], data[cursor + 1]]) as usize;
        cursor += 2 + id_list_size;
    }

    if has_link_info && cursor + 28 <= data.len() {
        let link_info_start = cursor;
        let link_info_size = u32::from_le_bytes([
            data[cursor],
            data[cursor + 1],
            data[cursor + 2],
            data[cursor + 3],
        ]) as usize;
        let link_info_header_size = u32::from_le_bytes([
            data[cursor + 4],
            data[cursor + 5],
            data[cursor + 6],
            data[cursor + 7],
        ]) as usize;
        let link_info_flags = u32::from_le_bytes([
            data[cursor + 8],
            data[cursor + 9],
            data[cursor + 10],
            data[cursor + 11],
        ]);
        let volume_id_and_local = (link_info_flags & 0x01) != 0;
        if volume_id_and_local && link_info_start + link_info_size <= data.len() {
            let local_base_off = u32::from_le_bytes([
                data[cursor + 16],
                data[cursor + 17],
                data[cursor + 18],
                data[cursor + 19],
            ]) as usize;
            let common_suffix_off = u32::from_le_bytes([
                data[cursor + 24],
                data[cursor + 25],
                data[cursor + 26],
                data[cursor + 27],
            ]) as usize;

            let mut resolved: Option<String> = None;
            if link_info_header_size >= 0x24 && cursor + 36 <= data.len() {
                let local_uni_off = u32::from_le_bytes([
                    data[cursor + 28],
                    data[cursor + 29],
                    data[cursor + 30],
                    data[cursor + 31],
                ]) as usize;
                let suffix_uni_off = u32::from_le_bytes([
                    data[cursor + 32],
                    data[cursor + 33],
                    data[cursor + 34],
                    data[cursor + 35],
                ]) as usize;
                if local_uni_off > 0 {
                    let base = read_cstr_utf16(data, link_info_start + local_uni_off);
                    let suf = if suffix_uni_off > 0 {
                        read_cstr_utf16(data, link_info_start + suffix_uni_off)
                    } else {
                        None
                    };
                    if let Some(b) = base {
                        resolved = Some(match suf {
                            Some(s) if !s.is_empty() => format!("{}{}", b, s),
                            _ => b,
                        });
                    }
                }
            }

            if resolved.is_none() && local_base_off > 0 {
                let base = read_cstr_ansi(data, link_info_start + local_base_off);
                let suf = if common_suffix_off > 0 {
                    read_cstr_ansi(data, link_info_start + common_suffix_off)
                } else {
                    None
                };
                if let Some(b) = base {
                    resolved = Some(match suf {
                        Some(s) if !s.is_empty() => format!("{}{}", b, s),
                        _ => b,
                    });
                }
            }

            if let Some(path) = resolved {
                info.exe_path = Some(path);
            }
        }
        cursor = link_info_start + link_info_size;
    }

    if has_name {
        let _ = read_lnk_string_data(data, &mut cursor, is_unicode);
    }
    if has_relative_path {
        let _ = read_lnk_string_data(data, &mut cursor, is_unicode);
    }
    if has_working_dir {
        let _ = read_lnk_string_data(data, &mut cursor, is_unicode);
    }
    if has_arguments {
        if let Some(args) = read_lnk_string_data(data, &mut cursor, is_unicode) {
            if let Some(app_id) = extract_steam_app_id(&args) {
                info.steam_app_id = Some(app_id);
            }
            if let Some(epic) = extract_epic_app_name(&args) {
                info.epic_app_name = Some(epic);
            }
        }
    }

    if let Some(ref exe) = info.exe_path {
        if is_known_launcher_exe(&filename_lower(exe)) {
            info.exe_path = None;
        }
    }
    info
}

fn parse_vdf_quoted_pairs(content: &str) -> Vec<(String, String)> {
    let mut pairs = Vec::new();
    let mut pending_key: Option<String> = None;
    let mut chars = content.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '{' || c == '}' {
            pending_key = None;
        } else if c == '"' {
            let mut val = String::new();
            while let Some(inner) = chars.next() {
                if inner == '\\' {
                    if let Some(escaped) = chars.next() {
                        val.push(escaped);
                    }
                } else if inner == '"' {
                    break;
                } else {
                    val.push(inner);
                }
            }
            if let Some(key) = pending_key.take() {
                pairs.push((key, val));
            } else {
                pending_key = Some(val);
            }
        } else if c == '/' && chars.peek() == Some(&'/') {
            for ch in chars.by_ref() {
                if ch == '\n' {
                    break;
                }
            }
        }
    }
    pairs
}

pub fn parse_steam_library_paths(vdf_content: &str) -> Vec<String> {
    parse_vdf_quoted_pairs(vdf_content)
        .into_iter()
        .filter(|(k, _)| k.eq_ignore_ascii_case("path"))
        .map(|(_, v)| v)
        .collect()
}

pub fn parse_steam_appmanifest_installdir(acf_content: &str) -> Option<String> {
    parse_vdf_quoted_pairs(acf_content)
        .into_iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("installdir"))
        .map(|(_, v)| v)
        .filter(|v| !v.trim().is_empty())
}

#[derive(Debug, Clone)]
struct EpicManifestEntry {
    install_location: String,
    launch_executable: Option<String>,
}

#[derive(Debug, Default)]
struct LauncherManifestIndex {
    steam_install_dirs: HashMap<String, String>, // app_id -> normalized dir
    epic_manifests: HashMap<String, EpicManifestEntry>, // lowercase app_name / catalog_id -> entry
}

fn parse_epic_manifest_json(json_str: &str) -> Option<(Vec<String>, EpicManifestEntry)> {
    let val: serde_json::Value = serde_json::from_str(json_str).ok()?;
    let install_location = val.get("InstallLocation")?.as_str()?.trim().to_string();
    if install_location.is_empty() {
        return None;
    }
    let launch_executable = val
        .get("LaunchExecutable")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let mut keys = Vec::new();
    for field in ["AppName", "CatalogItemId"] {
        if let Some(k) = val.get(field).and_then(|v| v.as_str()) {
            let clean = k.trim().to_lowercase();
            if !clean.is_empty() {
                keys.push(clean);
            }
        }
    }
    if keys.is_empty() {
        return None;
    }
    Some((
        keys,
        EpicManifestEntry {
            install_location,
            launch_executable,
        },
    ))
}

fn load_launcher_manifests() -> LauncherManifestIndex {
    let mut index = LauncherManifestIndex::default();

    // 1. Steam library folders & app manifests
    let mut steam_roots = Vec::new();
    #[cfg(target_os = "windows")]
    {
        if let Some(p) = windows_platform::read_steam_registry_path() {
            steam_roots.push(PathBuf::from(p));
        }
    }
    steam_roots.push(PathBuf::from(r"C:\Program Files (x86)\Steam"));
    steam_roots.push(PathBuf::from(r"C:\Program Files\Steam"));

    let mut library_roots = Vec::new();
    let mut seen_libs = HashSet::new();
    for root in steam_roots {
        let vdf = root.join("steamapps").join("libraryfolders.vdf");
        if vdf.is_file() {
            if let Ok(text) = std::fs::read_to_string(&vdf) {
                for p in parse_steam_library_paths(&text) {
                    let norm = normalize_windows_path(&p);
                    if seen_libs.insert(norm) {
                        library_roots.push(PathBuf::from(p));
                    }
                }
            }
        }
        let norm_root = normalize_windows_path(&root.to_string_lossy());
        if root.join("steamapps").is_dir() && seen_libs.insert(norm_root) {
            library_roots.push(root);
        }
    }

    for lib in library_roots {
        let steamapps = lib.join("steamapps");
        if let Ok(entries) = std::fs::read_dir(&steamapps) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_lowercase();
                if name.starts_with("appmanifest_") && name.ends_with(".acf") {
                    let app_id = name
                        .trim_start_matches("appmanifest_")
                        .trim_end_matches(".acf")
                        .to_string();
                    if let Ok(acf) = std::fs::read_to_string(entry.path()) {
                        if let Some(install_dir) = parse_steam_appmanifest_installdir(&acf) {
                            let full_dir = steamapps.join("common").join(install_dir);
                            index.steam_install_dirs.insert(
                                app_id,
                                normalize_dir_prefix(&full_dir.to_string_lossy()),
                            );
                        }
                    }
                }
            }
        }
    }

    // 2. Epic Games manifests
    let program_data =
        std::env::var("ProgramData").unwrap_or_else(|_| r"C:\ProgramData".to_string());
    let epic_dir = PathBuf::from(program_data)
        .join("Epic")
        .join("EpicGamesLauncher")
        .join("Data")
        .join("Manifests");
    if let Ok(entries) = std::fs::read_dir(&epic_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()).map(|s| s.eq_ignore_ascii_case("item"))
                == Some(true)
            {
                if let Ok(text) = std::fs::read_to_string(&path) {
                    if let Some((keys, manifest_entry)) = parse_epic_manifest_json(&text) {
                        for k in keys {
                            index.epic_manifests.insert(k, manifest_entry.clone());
                        }
                    }
                }
            }
        }
    }

    index
}

// ==========================================
// WINDOWS PLATFORM API FFI
// ==========================================

#[derive(Debug, Clone)]
struct ProcessSnapshotEntry {
    pid: u32,
    ppid: u32,
    exe_name_lower: String,
}

#[cfg(target_os = "windows")]
mod windows_platform {
    use super::ProcessSnapshotEntry;
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::Arc;

    type Handle = *mut c_void;
    type Hwnd = *mut c_void;
    type Hkey = *mut c_void;
    type Bool = i32;
    type Dword = u32;

    const INVALID_HANDLE_VALUE: Handle = -1isize as Handle;
    const TH32CS_SNAPPROCESS: Dword = 0x00000002;
    const PROCESS_QUERY_LIMITED_INFORMATION: Dword = 0x1000;
    const SYNCHRONIZE: Dword = 0x00100000;
    const WAIT_OBJECT_0: Dword = 0x00000000;
    const STILL_ACTIVE: Dword = 259;
    const DEVICE_NOTIFY_CALLBACK: Dword = 2;
    const PBT_APMSUSPEND: usize = 0x0004;
    const PBT_APMRESUMESUSPEND: usize = 0x0007;
    const PBT_APMRESUMEAUTOMATIC: usize = 0x0012;
    const HKEY_CURRENT_USER: isize = -2147483647;
    const HKEY_LOCAL_MACHINE: isize = -2147483646;
    const KEY_READ: Dword = 0x20019;

    #[repr(C)]
    struct FileTime {
        dw_low_date_time: Dword,
        dw_high_date_time: Dword,
    }

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: Dword,
        cnt_usage: Dword,
        th32_process_id: Dword,
        th32_default_heap_id: usize,
        th32_module_id: Dword,
        cnt_threads: Dword,
        th32_parent_process_id: Dword,
        pc_pri_class_base: i32,
        dw_flags: Dword,
        sz_exe_file: [u16; 260],
    }

    #[repr(C)]
    struct DeviceNotifySubscribeParameters {
        callback: unsafe extern "system" fn(*mut c_void, Dword, *mut c_void) -> Dword,
        context: *mut c_void,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateToolhelp32Snapshot(dwFlags: Dword, th32ProcessID: Dword) -> Handle;
        fn Process32FirstW(hSnapshot: Handle, lppe: *mut ProcessEntry32W) -> Bool;
        fn Process32NextW(hSnapshot: Handle, lppe: *mut ProcessEntry32W) -> Bool;
        fn OpenProcess(dwDesiredAccess: Dword, bInheritHandle: Bool, dwProcessId: Dword) -> Handle;
        fn CloseHandle(hObject: Handle) -> Bool;
        fn QueryFullProcessImageNameW(
            hProcess: Handle,
            dwFlags: Dword,
            lpExeName: *mut u16,
            lpdwSize: *mut Dword,
        ) -> Bool;
        fn GetProcessTimes(
            hProcess: Handle,
            lpCreationTime: *mut FileTime,
            lpExitTime: *mut FileTime,
            lpKernelTime: *mut FileTime,
            lpUserTime: *mut FileTime,
        ) -> Bool;
        fn GetExitCodeProcess(hProcess: Handle, lpExitCode: *mut Dword) -> Bool;
        fn WaitForSingleObject(hHandle: Handle, dwMilliseconds: Dword) -> Dword;
        fn QueryUnbiasedInterruptTime(UnbiasedTime: *mut u64) -> Bool;
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetForegroundWindow() -> Hwnd;
        fn GetWindowThreadProcessId(hWnd: Hwnd, lpdwProcessId: *mut Dword) -> Dword;
    }

    #[link(name = "powrprof")]
    extern "system" {
        fn PowerRegisterSuspendResumeNotification(
            Flags: Dword,
            Recipient: *const DeviceNotifySubscribeParameters,
            RegistrationHandle: *mut Handle,
        ) -> Dword;
        fn PowerUnregisterSuspendResumeNotification(RegistrationHandle: Handle) -> Dword;
    }

    #[link(name = "advapi32")]
    extern "system" {
        fn RegOpenKeyExW(
            hKey: Hkey,
            lpSubKey: *const u16,
            ulOptions: Dword,
            samDesired: Dword,
            phkResult: *mut Hkey,
        ) -> i32;
        fn RegQueryValueExW(
            hKey: Hkey,
            lpValueName: *const u16,
            lpReserved: *mut Dword,
            lpType: *mut Dword,
            lpData: *mut u8,
            lpcbData: *mut Dword,
        ) -> i32;
        fn RegCloseKey(hKey: Hkey) -> i32;
    }

    #[derive(Debug)]
    pub struct SafeProcessHandle(Handle);

    unsafe impl Send for SafeProcessHandle {}
    unsafe impl Sync for SafeProcessHandle {}

    impl SafeProcessHandle {
        pub fn open(pid: u32) -> Option<Self> {
            let h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, 0, pid) };
            if !h.is_null() && h != INVALID_HANDLE_VALUE {
                return Some(Self(h));
            }
            let h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
            if !h.is_null() && h != INVALID_HANDLE_VALUE {
                Some(Self(h))
            } else {
                None
            }
        }

        pub fn query_exe_path(&self) -> Option<String> {
            let mut buf = vec![0u16; 1024];
            let mut size = buf.len() as Dword;
            let ok = unsafe { QueryFullProcessImageNameW(self.0, 0, buf.as_mut_ptr(), &mut size) };
            if ok != 0 && size > 0 {
                Some(String::from_utf16_lossy(&buf[..size as usize]))
            } else {
                None
            }
        }

        pub fn query_creation_time(&self) -> Option<u64> {
            let mut c = FileTime { dw_low_date_time: 0, dw_high_date_time: 0 };
            let mut e = FileTime { dw_low_date_time: 0, dw_high_date_time: 0 };
            let mut k = FileTime { dw_low_date_time: 0, dw_high_date_time: 0 };
            let mut u = FileTime { dw_low_date_time: 0, dw_high_date_time: 0 };
            let ok = unsafe { GetProcessTimes(self.0, &mut c, &mut e, &mut k, &mut u) };
            if ok != 0 {
                Some(((c.dw_high_date_time as u64) << 32) | (c.dw_low_date_time as u64))
            } else {
                None
            }
        }

        /// Returns None if still running, or Some(exit_code) if exited.
        pub fn check_exited(&self, expected_start_time: u64) -> Option<Option<i64>> {
            // Check creation time first to guarantee PID was not reused
            if expected_start_time > 0 {
                if let Some(actual_start) = self.query_creation_time() {
                    if actual_start != expected_start_time {
                        return Some(None);
                    }
                }
            }

            let wait = unsafe { WaitForSingleObject(self.0, 0) };
            if wait == WAIT_OBJECT_0 {
                let mut code: Dword = 0;
                let ok = unsafe { GetExitCodeProcess(self.0, &mut code) };
                if ok != 0 {
                    return Some(Some(code as i32 as i64));
                }
                return Some(None);
            }

            let mut code: Dword = STILL_ACTIVE;
            let ok = unsafe { GetExitCodeProcess(self.0, &mut code) };
            if ok != 0 && code != STILL_ACTIVE {
                return Some(Some(code as i32 as i64));
            }
            None
        }
    }

    impl Drop for SafeProcessHandle {
        fn drop(&mut self) {
            if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    pub fn query_unbiased_time_100ns() -> u64 {
        let mut t = 0u64;
        let ok = unsafe { QueryUnbiasedInterruptTime(&mut t) };
        if ok != 0 { t } else { 0 }
    }

    pub fn get_foreground_pid() -> Option<u32> {
        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd.is_null() {
            return None;
        }
        let mut pid: Dword = 0;
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut pid);
        }
        if pid > 0 { Some(pid) } else { None }
    }

    pub fn list_process_snapshot() -> Vec<ProcessSnapshotEntry> {
        let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snap.is_null() || snap == INVALID_HANDLE_VALUE {
            return Vec::new();
        }
        let mut results = Vec::with_capacity(256);
        let mut entry = ProcessEntry32W {
            dw_size: std::mem::size_of::<ProcessEntry32W>() as Dword,
            cnt_usage: 0,
            th32_process_id: 0,
            th32_default_heap_id: 0,
            th32_module_id: 0,
            cnt_threads: 0,
            th32_parent_process_id: 0,
            pc_pri_class_base: 0,
            dw_flags: 0,
            sz_exe_file: [0u16; 260],
        };

        let mut ok = unsafe { Process32FirstW(snap, &mut entry) };
        while ok != 0 {
            let pid = entry.th32_process_id;
            if pid > 4 {
                let len = entry
                    .sz_exe_file
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.sz_exe_file.len());
                let exe_name_lower = String::from_utf16_lossy(&entry.sz_exe_file[..len]).to_lowercase();
                results.push(ProcessSnapshotEntry {
                    pid,
                    ppid: entry.th32_parent_process_id,
                    exe_name_lower,
                });
            }
            ok = unsafe { Process32NextW(snap, &mut entry) };
        }
        unsafe {
            CloseHandle(snap);
        }
        results
    }

    pub fn read_steam_registry_path() -> Option<String> {
        for (root, subkey, value_name) in [
            (HKEY_CURRENT_USER as Hkey, r"Software\Valve\Steam", "SteamPath"),
            (HKEY_LOCAL_MACHINE as Hkey, r"SOFTWARE\WOW6432Node\Valve\Steam", "InstallPath"),
            (HKEY_LOCAL_MACHINE as Hkey, r"SOFTWARE\Valve\Steam", "InstallPath"),
        ] {
            if let Some(val) = read_reg_sz(root, subkey, value_name) {
                if Path::new(&val).exists() {
                    return Some(val);
                }
            }
        }
        None
    }

    fn to_wide_null(s: &str) -> Vec<u16> {
        Path::new(s)
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn read_reg_sz(root: Hkey, subkey: &str, value_name: &str) -> Option<String> {
        let sub_w = to_wide_null(subkey);
        let val_w = to_wide_null(value_name);
        let mut hkey: Hkey = std::ptr::null_mut();
        let rc = unsafe { RegOpenKeyExW(root, sub_w.as_ptr(), 0, KEY_READ, &mut hkey) };
        if rc != 0 || hkey.is_null() {
            return None;
        }
        let mut buf = vec![0u8; 2048];
        let mut size = buf.len() as Dword;
        let mut ty: Dword = 0;
        let rc2 = unsafe {
            RegQueryValueExW(
                hkey,
                val_w.as_ptr(),
                std::ptr::null_mut(),
                &mut ty,
                buf.as_mut_ptr(),
                &mut size,
            )
        };
        unsafe {
            RegCloseKey(hkey);
        }
        if rc2 != 0 || size < 2 {
            return None;
        }
        let units: Vec<u16> = buf[..size as usize]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .take_while(|&u| u != 0)
            .collect();
        let res = String::from_utf16_lossy(&units).trim().to_string();
        if res.is_empty() { None } else { Some(res) }
    }

    pub struct PowerSuspendContext {
        pub is_suspended: Arc<AtomicBool>,
        pub suspend_seq: Arc<AtomicU64>,
        pub wake_tx: std::sync::mpsc::Sender<super::TrackerCommand>,
    }

    unsafe extern "system" fn power_callback(
        context: *mut c_void,
        power_type: Dword,
        _setting: *mut c_void,
    ) -> Dword {
        if context.is_null() {
            return 0;
        }
        let ctx = &*(context as *const PowerSuspendContext);
        let pt = power_type as usize;
        if pt == PBT_APMSUSPEND {
            ctx.is_suspended.store(true, Ordering::SeqCst);
            ctx.suspend_seq.fetch_add(1, Ordering::SeqCst);
            let _ = ctx.wake_tx.send(super::TrackerCommand::Wake);
        } else if pt == PBT_APMRESUMESUSPEND || pt == PBT_APMRESUMEAUTOMATIC {
            ctx.is_suspended.store(false, Ordering::SeqCst);
            ctx.suspend_seq.fetch_add(1, Ordering::SeqCst);
            let _ = ctx.wake_tx.send(super::TrackerCommand::Wake);
        }
        0
    }

    pub struct PowerNotificationGuard {
        handle: Handle,
        _ctx: Box<PowerSuspendContext>,
    }

    impl PowerNotificationGuard {
        pub fn register(ctx: PowerSuspendContext) -> Option<Self> {
            let boxed = Box::new(ctx);
            let params = DeviceNotifySubscribeParameters {
                callback: power_callback,
                context: (&*boxed) as *const PowerSuspendContext as *mut c_void,
            };
            let mut reg_handle: Handle = std::ptr::null_mut();
            let rc = unsafe {
                PowerRegisterSuspendResumeNotification(
                    DEVICE_NOTIFY_CALLBACK,
                    &params,
                    &mut reg_handle,
                )
            };
            if rc == 0 && !reg_handle.is_null() {
                Some(Self {
                    handle: reg_handle,
                    _ctx: boxed,
                })
            } else {
                None
            }
        }
    }

    impl Drop for PowerNotificationGuard {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe {
                    PowerUnregisterSuspendResumeNotification(self.handle);
                }
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod windows_platform {
    use super::ProcessSnapshotEntry;

    pub fn query_unbiased_time_100ns() -> u64 {
        0
    }

    pub fn get_foreground_pid() -> Option<u32> {
        None
    }

    pub fn list_process_snapshot() -> Vec<ProcessSnapshotEntry> {
        Vec::new()
    }
}

// ==========================================
// SQLITE PERSISTENCE & REGISTRY LOADING
// ==========================================

// An OS lock releases automatically on crash. Only its owner may recover and track.
struct TrackerDatabase {
    path: PathBuf,
    registry_conn: Connection,
    _lock: std::fs::File,
}

impl TrackerDatabase {
    fn acquire(path: &Path) -> Result<Option<Self>, String> {
        let mut lock_path = path.as_os_str().to_owned();
        lock_path.push(".tracker.lock");
        let lock = std::fs::File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(lock_path)
            .map_err(|e| e.to_string())?;
        match lock.try_lock() {
            Ok(()) => {}
            Err(std::fs::TryLockError::WouldBlock) => return Ok(None),
            Err(e) => return Err(e.to_string()),
        }
        let conn = open_db(path)?;
        ensure_game_sessions_table(&conn)?;
        let device_id = resolve_or_create_device_id(&conn);
        recover_interrupted_sessions_in_conn(&conn, &device_id)?;
        Ok(Some(Self {
            path: path.to_owned(),
            registry_conn: conn,
            _lock: lock,
        }))
    }

    // SQLite data_version is only comparable across reads on the same connection.
    fn data_version(&self) -> Option<i64> {
        self.registry_conn
            .query_row("PRAGMA data_version", [], |row| row.get(0))
            .ok()
    }
}

fn open_db(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
    )
    .map_err(|e| format!("Failed to open SQLite DB: {e}"))?;
    let _ = conn.busy_timeout(Duration::from_secs(5));
    let _ = conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    Ok(conn)
}

fn ensure_game_sessions_table(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS game_sessions (
          id TEXT PRIMARY KEY,
          media_id TEXT NOT NULL,
          local_file_id TEXT,
          executable_path TEXT,
          process_name TEXT,
          pid INTEGER,
          process_start_time INTEGER,
          launch_source TEXT NOT NULL DEFAULT 'external',
          started_at TEXT NOT NULL,
          ended_at TEXT,
          last_heartbeat TEXT NOT NULL,
          total_duration_seconds REAL NOT NULL DEFAULT 0,
          foreground_duration_seconds REAL NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'active',
          exit_code INTEGER,
          device_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT,
          FOREIGN KEY(media_id) REFERENCES media(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_game_sessions_media_started ON game_sessions(media_id, started_at DESC);
        CREATE INDEX IF NOT EXISTS idx_game_sessions_status ON game_sessions(status, device_id);
        CREATE INDEX IF NOT EXISTS idx_sync_game_sessions_updated ON game_sessions(updated_at, deleted_at);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_game_sessions_natural ON game_sessions(device_id, media_id, started_at) WHERE deleted_at IS NULL AND device_id IS NOT NULL;
        "#,
    )
    .map_err(|e| format!("Failed to ensure game_sessions table: {e}"))
}

fn resolve_or_create_device_id(conn: &Connection) -> String {
    if let Ok(existing) = conn.query_row(
        "SELECT value FROM settings WHERE key = 'sync_device_id' LIMIT 1",
        [],
        |row| row.get::<_, String>(0),
    ) {
        if !existing.trim().is_empty() {
            return existing;
        }
    }
    let generated = format!("dev_{}", uuid::Uuid::new_v4());
    let _ = conn.execute(
        "INSERT OR IGNORE INTO settings (key, value) VALUES ('sync_device_id', ?1)",
        params![generated],
    );
    conn.query_row(
        "SELECT value FROM settings WHERE key = 'sync_device_id' LIMIT 1",
        [],
        |row| row.get::<_, String>(0),
    )
    .unwrap_or(generated)
}

pub fn recover_interrupted_sessions_in_conn(
    conn: &Connection,
    local_device_id: &str,
) -> Result<usize, String> {
    let now = now_iso_utc();
    let updated = conn
        .execute(
            "UPDATE game_sessions
             SET status = 'interrupted',
                 ended_at = COALESCE(last_heartbeat, started_at),
                 updated_at = ?1,
                 pid = NULL
             WHERE status = 'active'
               AND deleted_at IS NULL
               AND (device_id = ?2 OR device_id IS NULL OR device_id = '')",
            params![now, local_device_id],
        )
        .map_err(|e| format!("Failed to recover interrupted sessions: {e}"))?;
    Ok(updated)
}

fn load_registry_from_conn(
    conn: &Connection,
    manifests: &LauncherManifestIndex,
) -> Result<GameRegistry, String> {
    let device_id = resolve_or_create_device_id(conn);

    let external_detection_enabled = conn
        .query_row(
            "SELECT value FROM settings WHERE key = 'external_game_detection_enabled' LIMIT 1",
            [],
            |row| row.get::<_, String>(0),
        )
        .ok()
        .and_then(|v| serde_json::from_str::<bool>(&v).ok().or_else(|| v.parse::<bool>().ok()))
        .unwrap_or(true);

    let games_folder_norm = conn
        .query_row(
            "SELECT value FROM settings WHERE key = 'games_folder' LIMIT 1",
            [],
            |row| row.get::<_, String>(0),
        )
        .ok()
        .map(|s| {
            let trimmed = s.trim_matches('"');
            normalize_windows_path(trimmed)
        })
        .unwrap_or_default();

    let mut games: HashMap<String, RegisteredGameTarget> = HashMap::new();
    let mut dir_owners: HashMap<String, HashSet<String>> = HashMap::new();

    // Load all VideoGame media rows first so Steam external_ids can also register install dirs
    {
        let mut stmt = conn
            .prepare("SELECT id, title FROM media WHERE type = 'VideoGame' AND deleted_at IS NULL")
            .map_err(|e| format!("Query media failed: {e}"))?;
        let rows = stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(|e| format!("Map media failed: {e}"))?;
        for row in rows.flatten() {
            let (media_id, title) = row;
            games.insert(
                media_id,
                RegisteredGameTarget {
                    title,
                    local_file_id: None,
                },
            );
        }
    }

    // Load Steam external IDs for library games
    {
        let mut stmt = conn
            .prepare(
                "SELECT e.media_id, e.external_id FROM external_ids e
                 JOIN media m ON m.id = e.media_id
                 WHERE m.type = 'VideoGame' AND m.deleted_at IS NULL AND e.deleted_at IS NULL
                   AND LOWER(e.provider) = 'steam'",
            )
            .map_err(|e| format!("Query external_ids failed: {e}"))?;
        let rows = stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(|e| format!("Map external_ids failed: {e}"))?;
        for row in rows.flatten() {
            let (media_id, ext_id) = row;
            if let Some(dir) = manifests.steam_install_dirs.get(&ext_id) {
                if games.contains_key(&media_id) {
                    dir_owners.entry(dir.clone()).or_default().insert(media_id);
                }
            }
        }
    }

    // Load registered local_file entries for VideoGame media
    let mut exe_path_to_media: HashMap<String, (String, Option<String>)> = HashMap::new();
    let mut exe_name_to_media: HashMap<String, Vec<String>> = HashMap::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT lf.id, lf.media_id, lf.path, lf.launch_info, lf.file_exists
                 FROM local_file lf
                 JOIN media m ON m.id = lf.media_id
                 WHERE m.type = 'VideoGame' AND m.deleted_at IS NULL",
            )
            .map_err(|e| format!("Query local_file failed: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, i64>(4)?,
                ))
            })
            .map_err(|e| format!("Map local_file failed: {e}"))?;

        for row in rows.flatten() {
            let (file_id, media_id, path, launch_info, file_exists) = row;
            let Some(target) = games.get_mut(&media_id) else {
                continue;
            };
            if target.local_file_id.is_none() {
                target.local_file_id = Some(file_id.clone());
            }

            let mut candidate_paths = vec![path.clone()];
            if let Some(ref li) = launch_info {
                if !li.trim().is_empty() && li.trim() != path.trim() {
                    candidate_paths.push(li.clone());
                }
            }

            for candidate in candidate_paths {
                if let Some(app_id) = extract_steam_app_id(&candidate) {
                    if let Some(dir) = manifests.steam_install_dirs.get(&app_id) {
                        dir_owners.entry(dir.clone()).or_default().insert(media_id.clone());
                    }
                    continue;
                }
                if let Some(epic_app) = extract_epic_app_name(&candidate) {
                    if let Some(epic) = manifests.epic_manifests.get(&epic_app.to_lowercase()) {
                        let dir = normalize_dir_prefix(&epic.install_location);
                        dir_owners.entry(dir).or_default().insert(media_id.clone());
                        if let Some(ref launch_exe) = epic.launch_executable {
                            let full_exe = Path::new(&epic.install_location).join(launch_exe);
                            let norm_exe = normalize_windows_path(&full_exe.to_string_lossy());
                            let name = filename_lower(&norm_exe);
                            if !is_known_launcher_exe(&name) {
                                exe_path_to_media.insert(norm_exe, (media_id.clone(), Some(file_id.clone())));
                                exe_name_to_media.entry(name).or_default().push(media_id.clone());
                            }
                        }
                    }
                    continue;
                }

                let lower = candidate.to_lowercase();
                if lower.ends_with(".exe") {
                    if file_exists == 0 && !Path::new(&candidate).is_file() {
                        continue;
                    }
                    let norm_exe = normalize_windows_path(&candidate);
                    let name = filename_lower(&norm_exe);
                    if !is_known_launcher_exe(&name) {
                        exe_path_to_media.insert(norm_exe, (media_id.clone(), Some(file_id.clone())));
                        exe_name_to_media.entry(name).or_default().push(media_id.clone());
                    }
                    if let Some(parent) = Path::new(&candidate).parent() {
                        let norm_parent = normalize_windows_path(&parent.to_string_lossy());
                        if !norm_parent.is_empty()
                            && norm_parent != games_folder_norm
                            && !is_generic_parent_dir(&norm_parent)
                        {
                            let prefix = normalize_dir_prefix(&norm_parent);
                            dir_owners.entry(prefix).or_default().insert(media_id.clone());
                        }
                    }
                } else if lower.ends_with(".url") {
                    if let Ok(content) = std::fs::read_to_string(&candidate) {
                        let parsed = parse_url_shortcut_content(&content);
                        if let Some(app_id) = parsed.steam_app_id {
                            if let Some(dir) = manifests.steam_install_dirs.get(&app_id) {
                                dir_owners.entry(dir.clone()).or_default().insert(media_id.clone());
                            }
                        }
                        if let Some(epic_app) = parsed.epic_app_name {
                            if let Some(epic) = manifests.epic_manifests.get(&epic_app.to_lowercase()) {
                                let dir = normalize_dir_prefix(&epic.install_location);
                                dir_owners.entry(dir).or_default().insert(media_id.clone());
                            }
                        }
                        if let Some(exe) = parsed.exe_path {
                            let norm_exe = normalize_windows_path(&exe);
                            let name = filename_lower(&norm_exe);
                            exe_path_to_media.insert(norm_exe, (media_id.clone(), Some(file_id.clone())));
                            exe_name_to_media.entry(name).or_default().push(media_id.clone());
                        }
                    }
                } else if lower.ends_with(".lnk") {
                    if let Ok(bytes) = std::fs::read(&candidate) {
                        let parsed = parse_lnk_bytes(&bytes);
                        if let Some(app_id) = parsed.steam_app_id {
                            if let Some(dir) = manifests.steam_install_dirs.get(&app_id) {
                                dir_owners.entry(dir.clone()).or_default().insert(media_id.clone());
                            }
                        }
                        if let Some(epic_app) = parsed.epic_app_name {
                            if let Some(epic) = manifests.epic_manifests.get(&epic_app.to_lowercase()) {
                                let dir = normalize_dir_prefix(&epic.install_location);
                                dir_owners.entry(dir).or_default().insert(media_id.clone());
                            }
                        }
                        if let Some(exe) = parsed.exe_path {
                            let norm_exe = normalize_windows_path(&exe);
                            let name = filename_lower(&norm_exe);
                            exe_path_to_media.insert(norm_exe, (media_id.clone(), Some(file_id.clone())));
                            exe_name_to_media.entry(name).or_default().push(media_id.clone());
                            if let Some(parent) = Path::new(&exe).parent() {
                                let norm_parent = normalize_windows_path(&parent.to_string_lossy());
                                if !norm_parent.is_empty()
                                    && norm_parent != games_folder_norm
                                    && !is_generic_parent_dir(&norm_parent)
                                {
                                    let prefix = normalize_dir_prefix(&norm_parent);
                                    dir_owners.entry(prefix).or_default().insert(media_id.clone());
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Only keep unique, non-shared game directories
    let mut dir_to_media: Vec<(String, String)> = Vec::new();
    for (dir_prefix, owners) in dir_owners {
        if owners.len() == 1 {
            if let Some(owner_id) = owners.into_iter().next() {
                dir_to_media.push((dir_prefix, owner_id));
            }
        }
    }
    dir_to_media.sort_by(|a, b| b.0.len().cmp(&a.0.len()));

    Ok(GameRegistry {
        device_id,
        external_detection_enabled,
        games,
        exe_path_to_media,
        exe_name_to_media,
        dir_to_media,
    })
}

fn insert_session_db(conn: &Connection, session: &ActiveSession) -> Result<(), String> {
    conn.execute(
        "INSERT INTO game_sessions (
            id, media_id, local_file_id, executable_path, process_name,
            pid, process_start_time, launch_source, started_at, ended_at,
            last_heartbeat, total_duration_seconds, foreground_duration_seconds,
            status, exit_code, device_id, created_at, updated_at, deleted_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, ?10, ?11, ?12, 'active', NULL, ?13, ?14, ?15, NULL)",
        params![
            session.id,
            session.media_id,
            session.local_file_id,
            session.executable_path,
            session.process_name,
            session.primary_pid as i64,
            session.primary_start_time as i64,
            session.launch_source,
            session.started_at,
            session.last_heartbeat_iso,
            session.total_duration_seconds,
            session.foreground_duration_seconds,
            session.device_id,
            session.started_at,
            session.started_at,
        ],
    )
    .map_err(|e| format!("Failed to insert game session: {e}"))?;
    Ok(())
}

fn persist_heartbeat_db(conn: &Connection, session: &ActiveSession) -> Result<(), String> {
    conn.execute(
        "UPDATE game_sessions
         SET last_heartbeat = ?1,
             total_duration_seconds = ?2,
             foreground_duration_seconds = ?3,
             executable_path = ?4,
             process_name = ?5,
             pid = ?6,
             process_start_time = ?7,
             updated_at = ?8
         WHERE id = ?9 AND deleted_at IS NULL",
        params![
            session.last_heartbeat_iso,
            session.total_duration_seconds,
            session.foreground_duration_seconds,
            session.executable_path,
            session.process_name,
            session.primary_pid as i64,
            session.primary_start_time as i64,
            session.last_heartbeat_iso,
            session.id,
        ],
    )
    .map_err(|e| format!("Failed to persist session heartbeat: {e}"))?;
    Ok(())
}

struct FinishedSession {
    session: ActiveSession,
    event: GameSessionEndedEvent,
}

fn record_primary_exit(previous: &mut Option<i64>, code: Option<i64>) {
    // A later clean exit from a surviving process cannot undo a crash.
    if previous.unwrap_or(0) == 0 && code.is_some() {
        *previous = code;
    }
}

impl FinishedSession {
    fn new(session: ActiveSession, ended_at: &str, interrupted: bool) -> Self {
        let exit_code = session.primary_exit_code;
        let status = if exit_code.unwrap_or(0) != 0 {
            "crashed"
        } else if interrupted {
            "interrupted"
        } else {
            "normal"
        };
        let event = GameSessionEndedEvent {
            id: session.id.clone(),
            media_id: session.media_id.clone(),
            status: status.to_string(),
            exit_code,
            total_duration_seconds: session.total_duration_seconds,
            foreground_duration_seconds: session.foreground_duration_seconds,
            ended_at: ended_at.to_owned(),
        };
        Self { session, event }
    }
}

fn persist_finished(
    conn: &Connection,
    pending: &mut Vec<FinishedSession>,
    mut on_saved: impl FnMut(&GameSessionEndedEvent),
) {
    pending.retain(|item| {
        let e = &item.event;
        match finalize_session_db(conn, &item.session, &e.status, e.exit_code, &e.ended_at) {
            Ok(updated) => {
                if updated {
                    on_saved(e);
                }
                false
            }
            Err(err) => {
                eprintln!("{err}");
                true
            }
        }
    });
}

fn flush_finished(app: &AppHandle, path: &Path, pending: &mut Vec<FinishedSession>) {
    if pending.is_empty() {
        return;
    }
    match open_db(path) {
        Ok(conn) => persist_finished(&conn, pending, |event| {
            let _ = app.emit("game-session-ended", event);
        }),
        Err(err) => eprintln!("{err}"),
    }
}

fn finalize_session_db(
    conn: &Connection,
    session: &ActiveSession,
    status: &str,
    exit_code: Option<i64>,
    ended_at: &str,
) -> Result<bool, String> {
    conn.execute(
        "UPDATE game_sessions
         SET status = ?1,
             exit_code = ?2,
             ended_at = ?3,
             last_heartbeat = ?4,
             total_duration_seconds = ?5,
             foreground_duration_seconds = ?6,
             executable_path = ?7,
             process_name = ?8,
             pid = NULL,
             updated_at = ?9
         WHERE id = ?10 AND deleted_at IS NULL",
        params![
            status,
            exit_code,
            ended_at,
            ended_at,
            session.total_duration_seconds,
            session.foreground_duration_seconds,
            session.executable_path,
            session.process_name,
            ended_at,
            session.id,
        ],
    )
    .map(|updated| updated > 0)
    .map_err(|e| format!("Failed to finalize game session: {e}"))
}

// ==========================================
// BACKGROUND MONITOR ENGINE
// ==========================================

fn match_process_to_registry(
    norm_exe_path: &str,
    exe_name_lower: &str,
    registry: &GameRegistry,
) -> Option<(String, Option<String>)> {
    if is_auxiliary_or_system_exe(exe_name_lower) {
        return None;
    }
    if let Some((media_id, file_id)) = registry.exe_path_to_media.get(norm_exe_path) {
        return Some((media_id.clone(), file_id.clone()));
    }
    for (dir_prefix, media_id) in &registry.dir_to_media {
        if norm_exe_path.starts_with(dir_prefix) {
            let file_id = registry
                .games
                .get(media_id)
                .and_then(|g| g.local_file_id.clone());
            return Some((media_id.clone(), file_id));
        }
    }
    None
}

// Exact targets outrank a process from a uniquely registered installation directory.
// A similar title or a parent PID alone is never sufficient proof of ownership.
fn launch_match_rank(
    pending: &PendingLaunch,
    registry: &GameRegistry,
    process: &ProcessSnapshotEntry,
    path: &str,
    started: u64,
) -> Option<u8> {
    if started < pending.launched_at_100ns || is_auxiliary_or_system_exe(&process.exe_name_lower) {
        return None;
    }
    let direct = pending.direct_exe_hint.as_deref() == Some(path);
    let owner = match_process_to_registry(path, &process.exe_name_lower, registry);
    if owner
        .as_ref()
        .is_some_and(|(id, _)| id != &pending.media_id)
    {
        return None;
    }
    if direct {
        return Some(if Some(process.pid) == pending.spawned_pid {
            5
        } else {
            4
        });
    }
    owner?;
    if registry.exe_path_to_media.contains_key(path) {
        Some(3)
    } else if Some(process.ppid) == pending.spawned_pid {
        Some(2)
    } else {
        Some(1)
    }
}

fn can_handoff(
    registry: &GameRegistry,
    media_id: &str,
    parent_start: u64,
    child_start: u64,
    path: &str,
    name: &str,
) -> bool {
    child_start >= parent_start
        && match_process_to_registry(&normalize_windows_path(path), name, registry)
            .is_some_and(|(owner, _)| owner == media_id)
}

fn sync_snapshots_and_tray(
    app: &AppHandle,
    active_sessions: &HashMap<String, ActiveSession>,
    snapshots_ref: &Arc<Mutex<Vec<ActiveGameSessionDto>>>,
) {
    let dtos: Vec<ActiveGameSessionDto> = active_sessions.values().map(ActiveSession::to_dto).collect();
    if let Ok(mut guard) = snapshots_ref.lock() {
        if guard.is_empty() && dtos.is_empty() {
            return;
        }
        *guard = dtos.clone();
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        if let Some(tray) = app.tray_by_id("main-tray") {
            let tooltip = if dtos.is_empty() {
                "Veyview".to_string()
            } else if dtos.len() == 1 {
                let mins = (dtos[0].total_duration_seconds / 60.0).floor() as u64;
                format!("Veyview — Playing {} ({}m)", dtos[0].media_title, mins)
            } else {
                format!("Veyview — Tracking {} active games", dtos.len())
            };
            let _ = tray.set_tooltip(Some(&tooltip));
        }
    }
}

fn run_tracker_loop(
    app: AppHandle,
    rx: mpsc::Receiver<TrackerCommand>,
    tx: mpsc::Sender<TrackerCommand>,
    fallback_db_path: Option<PathBuf>,
    registry_ref: Arc<Mutex<GameRegistry>>,
    snapshots_ref: Arc<Mutex<Vec<ActiveGameSessionDto>>>,
) {
    let is_suspended = Arc::new(AtomicBool::new(false));
    let suspend_seq = Arc::new(AtomicU64::new(0));

    #[cfg(target_os = "windows")]
    let _power_guard =
        windows_platform::PowerNotificationGuard::register(windows_platform::PowerSuspendContext {
            is_suspended: Arc::clone(&is_suspended),
            suspend_seq: Arc::clone(&suspend_seq),
            wake_tx: tx.clone(),
        });

    let mut manifests = load_launcher_manifests();
    let mut last_manifest_refresh = Instant::now();
    let mut active_sessions: HashMap<String, ActiveSession> = HashMap::new();
    let mut pending_launches: Vec<PendingLaunch> = Vec::new();
    let mut tick_count: u64 = 0;
    let mut last_seen_suspend_seq = suspend_seq.load(Ordering::SeqCst);
    let mut was_suspended = is_suspended.load(Ordering::SeqCst);

    let mut requested_db = fallback_db_path.filter(|path| path.is_file());
    let mut database: Option<TrackerDatabase> = None;
    let mut registry_version = None;
    let mut finished = Vec::new();

    loop {
        let cmd = rx.recv_timeout(Duration::from_secs(ACTIVE_CHECK_INTERVAL_SECS));
        let mut force_scan = false;

        match cmd {
            Ok(TrackerCommand::Init { db_path }) => {
                // Reloading a WebView must not interrupt live sessions.
                if database.is_none() {
                    requested_db = Some(db_path);
                }
                force_scan = true;
            }
            Ok(TrackerCommand::RefreshRegistry) => force_scan = true,
            Ok(TrackerCommand::SetExternalDetection(enabled)) => {
                if let Ok(mut guard) = registry_ref.lock() {
                    guard.external_detection_enabled = enabled;
                }
                if enabled {
                    force_scan = true;
                }
            }
            Ok(TrackerCommand::RegisterLaunch(launch)) => {
                pending_launches.retain(|p| p.media_id != launch.media_id);
                pending_launches.push(launch);
                force_scan = true;
            }
            Ok(TrackerCommand::Wake) => {}
            Ok(TrackerCommand::Shutdown(done_tx)) => {
                let now_iso = now_iso_utc();
                let now_unbiased = windows_platform::query_unbiased_time_100ns();
                if let Some(db) = &database {
                    for (_, mut session) in active_sessions.drain() {
                        if !was_suspended && now_unbiased > session.last_unbiased_100ns {
                            let delta =
                                (now_unbiased - session.last_unbiased_100ns) as f64 / 10_000_000.0;
                            if delta <= 60.0 {
                                session.total_duration_seconds += delta;
                                if session.is_foreground {
                                    session.foreground_duration_seconds += delta;
                                }
                            }
                        }
                        finished.push(FinishedSession::new(session, &now_iso, true));
                    }
                    flush_finished(&app, &db.path, &mut finished);
                    if !finished.is_empty() {
                        thread::sleep(Duration::from_millis(100));
                        flush_finished(&app, &db.path, &mut finished);
                    }
                    if !finished.is_empty() {
                        eprintln!("Game tracker could not flush all sessions. Recovery will use their last heartbeat.");
                    }
                }
                // Never wait for a tray update before acknowledging shutdown.
                let _ = done_tx.send(());
                return;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        }

        if database.is_none() {
            let Some(path) = &requested_db else { continue };
            match TrackerDatabase::acquire(path) {
                Ok(Some(db)) => {
                    database = Some(db);
                    force_scan = true;
                }
                Ok(None) => continue, // Another instance owns the tracker. Retry on the next tick.
                Err(err) => {
                    eprintln!("Game tracker initialization failed: {err}");
                    continue;
                }
            }
        }
        let Some(db) = &database else {
            continue;
        };
        let db_path = &db.path;

        // Handle system suspend/resume transitions
        let current_suspended = is_suspended.load(Ordering::SeqCst);
        let current_seq = suspend_seq.load(Ordering::SeqCst);
        let now_unbiased = windows_platform::query_unbiased_time_100ns();
        let now_iso = now_iso_utc();

        if current_seq != last_seen_suspend_seq || current_suspended != was_suspended {
            if current_suspended && !was_suspended {
                // Entering sleep: flush active duration up to suspend and persist heartbeat
                if let Ok(conn) = open_db(db_path) {
                    for session in active_sessions.values_mut() {
                        if now_unbiased > session.last_unbiased_100ns {
                            let delta =
                                (now_unbiased - session.last_unbiased_100ns) as f64 / 10_000_000.0;
                            if delta <= 60.0 {
                                session.total_duration_seconds += delta;
                                if session.is_foreground {
                                    session.foreground_duration_seconds += delta;
                                }
                            }
                        }
                        session.last_unbiased_100ns = now_unbiased;
                        session.last_heartbeat_iso = now_iso.clone();
                        session.is_foreground = false;
                        let _ = persist_heartbeat_db(&conn, session);
                        session.last_persisted_at = Instant::now();
                    }
                }
            } else if !current_suspended && was_suspended {
                // Resuming from sleep/hibernation: reset unbiased baseline without adding sleep gap
                for session in active_sessions.values_mut() {
                    session.last_unbiased_100ns = now_unbiased;
                    session.last_heartbeat_iso = now_iso.clone();
                }
            }
            last_seen_suspend_seq = current_seq;
            was_suspended = current_suspended;
            if current_suspended {
                continue;
            }
        }

        if current_suspended {
            continue;
        }

        tick_count += 1;

        if last_manifest_refresh.elapsed() >= Duration::from_secs(MANIFEST_REFRESH_INTERVAL_SECS) {
            manifests = load_launcher_manifests();
            last_manifest_refresh = Instant::now();
            // Recheck shortcuts and local files even if SQLite did not change.
            registry_version = None;
        }

        // 1. Check active game sessions (every 5s)
        #[cfg(target_os = "windows")]
        {
            let fg_pid = windows_platform::get_foreground_pid();
            let mut exited_media_ids = Vec::new();
            let mut snapshot_cache: Option<Vec<ProcessSnapshotEntry>> = None;
            let mut claimed: HashSet<u32> = active_sessions
                .values()
                .flat_map(|s| s.tracked_pids.keys().copied())
                .collect();

            for (media_id, session) in active_sessions.iter_mut() {
                let delta_secs = if now_unbiased > session.last_unbiased_100ns {
                    let raw = (now_unbiased - session.last_unbiased_100ns) as f64 / 10_000_000.0;
                    // Guard against anomalous jumps if sleep notification was delayed (S0ix)
                    if raw > 60.0 {
                        ACTIVE_CHECK_INTERVAL_SECS as f64
                    } else {
                        raw
                    }
                } else {
                    0.0
                };
                session.last_unbiased_100ns = now_unbiased;
                session.total_duration_seconds += delta_secs;

                let is_fg = fg_pid
                    .map(|p| session.tracked_pids.contains_key(&p))
                    .unwrap_or(false);
                if is_fg {
                    session.foreground_duration_seconds += delta_secs;
                }
                session.is_foreground = is_fg;

                // Validate each tracked PID
                let mut dead_pids = Vec::new();
                for (&pid, tp) in session.tracked_pids.iter() {
                    if let Some(exit_code) = tp.handle.check_exited(tp.start_time) {
                        dead_pids.push(pid);
                        if pid == session.primary_pid {
                            record_primary_exit(&mut session.primary_exit_code, exit_code);
                        }
                    }
                }

                if !dead_pids.is_empty() {
                    // Before removing dead PIDs, check if any alive child process was spawned by them
                    let snap =
                        snapshot_cache.get_or_insert_with(windows_platform::list_process_snapshot);
                    let registry = registry_ref.lock().unwrap_or_else(|e| e.into_inner());
                    for child in snap {
                        if claimed.contains(&child.pid)
                            || is_auxiliary_or_system_exe(&child.exe_name_lower)
                        {
                            continue;
                        }
                        let Some(parent) = session.tracked_pids.get(&child.ppid) else {
                            continue;
                        };
                        let Some(handle) = windows_platform::SafeProcessHandle::open(child.pid)
                        else {
                            continue;
                        };
                        let (Some(path), Some(start_time)) =
                            (handle.query_exe_path(), handle.query_creation_time())
                        else {
                            continue;
                        };
                        if !can_handoff(
                            &registry,
                            media_id,
                            parent.start_time,
                            start_time,
                            &path,
                            &child.exe_name_lower,
                        ) {
                            continue;
                        }
                        claimed.insert(child.pid);
                        session
                            .tracked_pids
                            .insert(child.pid, TrackedPid { start_time, handle });
                    }

                    for pid in dead_pids {
                        session.tracked_pids.remove(&pid);
                    }
                    // A surviving child may already have been registered by the external scan.
                    if !session.tracked_pids.contains_key(&session.primary_pid) {
                        if let Some((&pid, next)) = session
                            .tracked_pids
                            .iter()
                            .min_by_key(|(_, p)| p.start_time)
                        {
                            session.primary_pid = pid;
                            session.primary_start_time = next.start_time;
                            if let Some(path) = next.handle.query_exe_path() {
                                session.process_name = filename_lower(&path);
                                session.executable_path = path;
                            }
                        }
                    }
                }

                if session.tracked_pids.is_empty() {
                    exited_media_ids.push(media_id.clone());
                }
            }

            // Freeze ended sessions so retries never add playtime or lose the exit code.
            let had_exits = !exited_media_ids.is_empty();
            for media_id in exited_media_ids {
                if let Some(session) = active_sessions.remove(&media_id) {
                    finished.push(FinishedSession::new(session, &now_iso, false));
                }
            }
            flush_finished(&app, db_path, &mut finished);
            if had_exits && active_sessions.is_empty() {
                let _ = app.emit("game-session-updated", Vec::<ActiveGameSessionDto>::new());
            }

            // Persist heartbeats every 30 seconds for active sessions
            if !active_sessions.is_empty() {
                let needs_heartbeat = active_sessions.values().any(|s| {
                    s.last_persisted_at.elapsed() >= Duration::from_secs(HEARTBEAT_INTERVAL_SECS)
                });
                if needs_heartbeat {
                    if let Ok(conn) = open_db(db_path) {
                        for session in active_sessions.values_mut() {
                            if session.last_persisted_at.elapsed()
                                >= Duration::from_secs(HEARTBEAT_INTERVAL_SECS)
                            {
                                session.last_heartbeat_iso = now_iso.clone();
                                if persist_heartbeat_db(&conn, session).is_ok() {
                                    session.last_persisted_at = Instant::now();
                                }
                            }
                        }
                    }
                }
                let dtos: Vec<ActiveGameSessionDto> = active_sessions
                    .values()
                    .map(ActiveSession::to_dto)
                    .collect();
                let _ = app.emit("game-session-updated", &dtos);
            }

            // 2. Scan for pending Veyview launches (every 5s while pending) and external games (every 15s)
            pending_launches.retain(|p| p.expires_at > Instant::now());
            let should_scan_external = tick_count % EXTERNAL_SCAN_EVERY_TICKS == 0 || force_scan;
            let should_scan = !pending_launches.is_empty() || should_scan_external;

            if should_scan {
                // Keep detecting external games every 15s, but avoid repeatedly
                // reading every registered game and parsing the same shortcuts.
                if should_scan_external {
                    let version = db.data_version();
                    if force_scan || version.is_none() || version != registry_version {
                        registry_version = None;
                        if let Ok(reg) = load_registry_from_conn(&db.registry_conn, &manifests) {
                            if let Ok(mut guard) = registry_ref.lock() {
                                *guard = reg;
                                registry_version = version;
                            }
                        }
                    }
                }

                let registry = registry_ref.lock().map(|g| g.clone()).unwrap_or_default();

                let can_detect_external = registry.external_detection_enabled
                    && (!registry.exe_path_to_media.is_empty()
                        || !registry.dir_to_media.is_empty());

                if !pending_launches.is_empty() || (should_scan_external && can_detect_external) {
                    let snap =
                        snapshot_cache.unwrap_or_else(windows_platform::list_process_snapshot);
                    // 2A. Match pending Veyview launches first
                    if !pending_launches.is_empty() {
                        let mut resolved_pending_media = HashSet::new();
                        for pending in pending_launches.iter() {
                            if active_sessions.contains_key(&pending.media_id) {
                                resolved_pending_media.insert(pending.media_id.clone());
                                continue;
                            }

                            let candidate = snap
                                .iter()
                                .filter_map(|proc_entry| {
                                    if claimed.contains(&proc_entry.pid)
                                        || is_auxiliary_or_system_exe(&proc_entry.exe_name_lower)
                                    {
                                        return None;
                                    }
                                    let handle =
                                        windows_platform::SafeProcessHandle::open(proc_entry.pid)?;
                                    let start_time = handle.query_creation_time()?;
                                    if start_time < pending.launched_at_100ns {
                                        return None;
                                    }
                                    let exe_path = handle.query_exe_path()?;
                                    let rank = launch_match_rank(
                                        pending,
                                        &registry,
                                        proc_entry,
                                        &normalize_windows_path(&exe_path),
                                        start_time,
                                    )?;
                                    Some((rank, proc_entry, handle, start_time, exe_path))
                                })
                                .max_by_key(|(rank, _, _, _, _)| *rank);
                            let Some((_, proc_entry, handle, start_time, exe_path)) = candidate
                            else {
                                continue;
                            };
                            let session_id = format!("gsess_{}", uuid::Uuid::new_v4());
                            let exe_name = filename_lower(&exe_path);
                            let mut tracked_pids = HashMap::new();
                            tracked_pids.insert(proc_entry.pid, TrackedPid { start_time, handle });
                            let is_fg = fg_pid == Some(proc_entry.pid);
                            let session = ActiveSession {
                                id: session_id,
                                media_id: pending.media_id.clone(),
                                media_title: pending.title.clone(),
                                local_file_id: pending.local_file_id.clone(),
                                executable_path: exe_path,
                                process_name: exe_name,
                                primary_pid: proc_entry.pid,
                                primary_start_time: start_time,
                                primary_exit_code: None,
                                tracked_pids,
                                launch_source: "veyview".to_string(),
                                started_at: now_iso.clone(),
                                last_heartbeat_iso: now_iso.clone(),
                                total_duration_seconds: 0.0,
                                foreground_duration_seconds: 0.0,
                                is_foreground: is_fg,
                                last_unbiased_100ns: now_unbiased,
                                last_persisted_at: Instant::now(),
                                device_id: registry.device_id.clone(),
                            };
                            if let Ok(conn) = open_db(db_path) {
                                if insert_session_db(&conn, &session).is_ok() {
                                    let dto = session.to_dto();
                                    active_sessions.insert(pending.media_id.clone(), session);
                                    let _ = app.emit("game-session-started", &dto);
                                    resolved_pending_media.insert(pending.media_id.clone());
                                    claimed.insert(proc_entry.pid);
                                }
                            }
                        }
                        pending_launches.retain(|p| !resolved_pending_media.contains(&p.media_id));
                    }

                    // 2B. External detection scan
                    if should_scan_external && can_detect_external {
                        let has_game_dirs = !registry.dir_to_media.is_empty();

                        for proc_entry in snap.iter() {
                            if claimed.contains(&proc_entry.pid)
                                || is_auxiliary_or_system_exe(&proc_entry.exe_name_lower)
                            {
                                continue;
                            }
                            if !has_game_dirs
                                && !registry
                                    .exe_name_to_media
                                    .contains_key(&proc_entry.exe_name_lower)
                            {
                                continue;
                            }

                            let Some(handle) =
                                windows_platform::SafeProcessHandle::open(proc_entry.pid)
                            else {
                                continue;
                            };
                            let (Some(exe_path), Some(start_time)) =
                                (handle.query_exe_path(), handle.query_creation_time())
                            else {
                                continue;
                            };
                            let norm_exe = normalize_windows_path(&exe_path);
                            let Some((media_id, file_id)) = match_process_to_registry(
                                &norm_exe,
                                &proc_entry.exe_name_lower,
                                &registry,
                            ) else {
                                continue;
                            };

                            // Prevent duplicate sessions for the same game
                            if let Some(existing) = active_sessions.get_mut(&media_id) {
                                existing
                                    .tracked_pids
                                    .entry(proc_entry.pid)
                                    .or_insert_with(|| TrackedPid { start_time, handle });
                                continue;
                            }

                            let target_info = registry.games.get(&media_id);
                            let title = target_info
                                .map(|g| g.title.clone())
                                .unwrap_or_else(|| proc_entry.exe_name_lower.clone());
                            let session_id = format!("gsess_{}", uuid::Uuid::new_v4());
                            let mut tracked_pids = HashMap::new();
                            tracked_pids.insert(proc_entry.pid, TrackedPid { start_time, handle });

                            let is_fg = fg_pid == Some(proc_entry.pid);
                            let session = ActiveSession {
                                id: session_id,
                                media_id: media_id.clone(),
                                media_title: title,
                                local_file_id: file_id,
                                executable_path: exe_path,
                                process_name: proc_entry.exe_name_lower.clone(),
                                primary_pid: proc_entry.pid,
                                primary_start_time: start_time,
                                primary_exit_code: None,
                                tracked_pids,
                                launch_source: "external".to_string(),
                                started_at: now_iso.clone(),
                                last_heartbeat_iso: now_iso.clone(),
                                total_duration_seconds: 0.0,
                                foreground_duration_seconds: 0.0,
                                is_foreground: is_fg,
                                last_unbiased_100ns: now_unbiased,
                                last_persisted_at: Instant::now(),
                                device_id: registry.device_id.clone(),
                            };

                            if let Ok(conn) = open_db(db_path) {
                                if insert_session_db(&conn, &session).is_ok() {
                                    let dto = session.to_dto();
                                    active_sessions.insert(media_id, session);
                                    let _ = app.emit("game-session-started", &dto);
                                }
                            }
                        }
                    }
                }
            }
        }

        sync_snapshots_and_tray(&app, &active_sessions, &snapshots_ref);
    }
}

// ==========================================
// TAURI COMMANDS
// ==========================================

#[tauri::command]
pub fn game_tracker_init(
    app: AppHandle,
    state: State<'_, GameTrackerState>,
    db_path: Option<String>,
) -> Result<(), String> {
    let resolved = match db_path {
        Some(p) if !p.trim().is_empty() => PathBuf::from(p),
        _ => app
            .path()
            .app_config_dir()
            .map(|d| d.join("test.db"))
            .map_err(|e| format!("Failed to resolve DB directory: {e}"))?,
    };
    state.start_worker_if_needed(app, Some(resolved.clone()));
    state.send_cmd(TrackerCommand::Init { db_path: resolved });
    Ok(())
}

#[tauri::command]
pub fn game_tracker_refresh_registry(state: State<'_, GameTrackerState>) -> Result<(), String> {
    state.send_cmd(TrackerCommand::RefreshRegistry);
    Ok(())
}

#[tauri::command]
pub fn game_tracker_set_external_detection(
    state: State<'_, GameTrackerState>,
    enabled: bool,
) -> Result<(), String> {
    state.send_cmd(TrackerCommand::SetExternalDetection(enabled));
    Ok(())
}

#[tauri::command]
pub fn game_tracker_get_active_sessions(
    state: State<'_, GameTrackerState>,
) -> Vec<ActiveGameSessionDto> {
    state
        .active_snapshots
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

#[tauri::command]
pub fn game_tracker_launch_game(
    app: AppHandle,
    state: State<'_, GameTrackerState>,
    media_id: String,
    local_file_id: Option<String>,
    launch_target: String,
) -> Result<(), String> {
    let target = launch_target.trim().to_string();
    if target.is_empty() {
        return Err("Launch target is empty.".to_string());
    }

    let is_uri = target.contains("://");
    if !is_uri && !Path::new(&target).exists() {
        return Err(format!("Game executable or shortcut not found: {target}"));
    }

    let reg_snapshot = state.registry.lock().map(|g| g.clone()).unwrap_or_default();
    let media_info = reg_snapshot.games.get(&media_id);
    let title = media_info
        .map(|m| m.title.clone())
        .unwrap_or_else(|| "Game".to_string());
    let mut direct_exe_hint: Option<String> = None;
    let lower = target.to_lowercase();
    if lower.ends_with(".exe") {
        direct_exe_hint = Some(target.clone());
    } else if lower.ends_with(".lnk") {
        if let Ok(bytes) = std::fs::read(&target) {
            let parsed = parse_lnk_bytes(&bytes);
            if let Some(exe) = parsed.exe_path {
                direct_exe_hint = Some(exe);
            }
        }
    } else if lower.ends_with(".url") {
        if let Ok(content) = std::fs::read_to_string(&target) {
            let parsed = parse_url_shortcut_content(&content);
            if let Some(exe) = parsed.exe_path {
                direct_exe_hint = Some(exe);
            }
        }
    }

    // Capture before spawn, since the child can start before spawn() returns.
    let launched_at_100ns = windows_filetime(SystemTime::now());
    let mut spawned_pid: Option<u32> = None;
    if lower.ends_with(".exe") && !is_known_launcher_exe(&filename_lower(&target)) {
        let mut cmd = std::process::Command::new(&target);
        if let Some(parent) = Path::new(&target).parent() {
            cmd.current_dir(parent);
        }
        match cmd.spawn() {
            Ok(child) => {
                spawned_pid = Some(child.id());
            }
            Err(_) => {
                use tauri_plugin_opener::OpenerExt;
                app.opener()
                    .open_path(&target, None::<&str>)
                    .map_err(|e| format!("Failed to launch game: {e}"))?;
            }
        }
    } else {
        use tauri_plugin_opener::OpenerExt;
        if is_uri {
            app.opener()
                .open_url(&target, None::<&str>)
                .map_err(|e| format!("Failed to launch game URI: {e}"))?;
        } else {
            app.opener()
                .open_path(&target, None::<&str>)
                .map_err(|e| format!("Failed to launch game: {e}"))?;
        }
    }

    state.send_cmd(TrackerCommand::RegisterLaunch(PendingLaunch {
        media_id,
        local_file_id,
        title,
        direct_exe_hint: direct_exe_hint.map(|path| normalize_windows_path(&path)),
        spawned_pid,
        launched_at_100ns,
        expires_at: Instant::now() + Duration::from_secs(PENDING_LAUNCH_TTL_SECS),
    }));

    Ok(())
}

// ==========================================
// UNIT TESTS
// ==========================================

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "windows")]
    #[test]
    fn process_creation_and_exit_use_the_same_identity_as_the_launch() {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};

        let exe = std::env::current_exe().unwrap();
        let launch = windows_filetime(SystemTime::now());
        let mut child = Command::new(&exe)
            .arg("--list")
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let handle = windows_platform::SafeProcessHandle::open(child.id()).unwrap();
        let start = handle.query_creation_time().unwrap();
        assert!(child.wait().unwrap().success());
        assert!(
            start >= launch,
            "process timestamp {start} predates launch {launch}"
        );
        assert_eq!(handle.check_exited(start), Some(Some(0)));
        assert_eq!(handle.check_exited(start + 1), Some(None));
    }

    #[test]
    fn launch_and_handoff_require_recent_registered_processes() {
        let mut registry = GameRegistry::default();
        registry
            .dir_to_media
            .push((r"d:\games\one\".into(), "one".into()));
        let path = r"d:\games\one\game.exe";
        let before = windows_filetime(UNIX_EPOCH);
        let pending = PendingLaunch {
            media_id: "one".into(),
            title: "Game".into(),
            local_file_id: None,
            direct_exe_hint: Some(path.into()),
            spawned_pid: Some(123),
            launched_at_100ns: before,
            expires_at: Instant::now(),
        };
        let process = ProcessSnapshotEntry {
            pid: 124,
            ppid: 123,
            exe_name_lower: "game.exe".into(),
        };
        let rank = |path, start| launch_match_rank(&pending, &registry, &process, path, start);
        assert_eq!(rank(path, before - 1), None);
        assert_eq!(rank(r"d:\elsewhere\game.exe", before), None);
        let exact = rank(path, before).unwrap();
        assert!(exact > rank(r"d:\games\one\child.exe", before + 1).unwrap());
        assert!(can_handoff(&registry, "one", 10, 11, path, "game.exe"));
        assert!(!can_handoff(&registry, "one", 10, 9, path, "game.exe"));
        assert!(!can_handoff(
            &registry,
            "one",
            10,
            11,
            r"d:\other\tool.exe",
            "tool.exe"
        ));
        assert!(!can_handoff(&registry, "two", 10, 11, path, "game.exe"));
    }

    fn test_session() -> ActiveSession {
        ActiveSession {
            id: "s1".into(),
            media_id: "g1".into(),
            media_title: "Game".into(),
            local_file_id: None,
            executable_path: "game.exe".into(),
            process_name: "game.exe".into(),
            primary_pid: 123,
            primary_start_time: 100,
            primary_exit_code: None,
            tracked_pids: HashMap::new(),
            launch_source: "external".into(),
            started_at: "2026-12-10T10:00:00Z".into(),
            last_heartbeat_iso: "2026-12-10T10:00:30Z".into(),
            total_duration_seconds: 30.0,
            foreground_duration_seconds: 15.0,
            is_foreground: false,
            last_unbiased_100ns: 0,
            last_persisted_at: Instant::now(),
            device_id: "local".into(),
        }
    }

    #[test]
    fn one_tracker_owns_recovery_until_its_lock_is_released() {
        let path = std::env::temp_dir().join(format!("veyview-{}.db", uuid::Uuid::new_v4()));
        let conn = open_db(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE media(id TEXT PRIMARY KEY);
            INSERT INTO media VALUES ('g1');
            CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT);
            INSERT INTO settings VALUES ('sync_device_id','local');",
        )
        .unwrap();
        let owner = TrackerDatabase::acquire(&path).unwrap().unwrap();
        let before = owner.data_version().unwrap();
        assert_eq!(owner.data_version(), Some(before));
        insert_session_db(&conn, &test_session()).unwrap();
        assert_ne!(owner.data_version().unwrap(), before);
        assert!(TrackerDatabase::acquire(&path).unwrap().is_none());
        let status = || {
            conn.query_row("SELECT status FROM game_sessions", [], |r| {
                r.get::<_, String>(0)
            })
            .unwrap()
        };
        assert_eq!(status(), "active");
        drop(owner);
        let successor = TrackerDatabase::acquire(&path).unwrap().unwrap();
        assert_eq!(status(), "interrupted");
        drop(successor);
        drop(conn);
        std::fs::remove_file(path.with_extension("db.tracker.lock")).unwrap();
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn retries_preserve_the_first_crash_and_frozen_duration() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE media(id TEXT PRIMARY KEY); INSERT INTO media VALUES ('g1');",
        )
        .unwrap();
        ensure_game_sessions_table(&conn).unwrap();
        let mut session = test_session();
        insert_session_db(&conn, &session).unwrap();
        record_primary_exit(&mut session.primary_exit_code, Some(0));
        record_primary_exit(&mut session.primary_exit_code, Some(-7));
        record_primary_exit(&mut session.primary_exit_code, Some(0));
        session.total_duration_seconds = 42.0;
        let end = "2026-12-10T10:00:42Z";
        let mut pending = vec![FinishedSession::new(session, end, false)];
        conn.execute_batch(
            "CREATE TRIGGER fail_update BEFORE UPDATE ON game_sessions
            BEGIN SELECT RAISE(ABORT,'temporary failure'); END;",
        )
        .unwrap();
        persist_finished(&conn, &mut pending, |_| panic!("premature end event"));
        assert_eq!(pending.len(), 1);
        conn.execute_batch("DROP TRIGGER fail_update").unwrap();
        let mut events = Vec::new();
        persist_finished(&conn, &mut pending, |event| events.push(event.clone()));
        assert!(pending.is_empty());
        assert_eq!(events.len(), 1);
        let row: (String, i64, String, f64) = conn
            .query_row(
                "SELECT status,exit_code,ended_at,total_duration_seconds FROM game_sessions",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(row, ("crashed".into(), -7, end.into(), 42.0));
    }

    #[test]
    fn normalizes_windows_paths_consistently() {
        assert_eq!(
            normalize_windows_path(r"\\?\D:/Games/Hollow Knight\hollow_knight.exe"),
            r"d:\games\hollow knight\hollow_knight.exe"
        );
        assert_eq!(
            normalize_dir_prefix(r"C:\Program Files (x86)\Steam\steamapps\common\Hades\"),
            r"c:\program files (x86)\steam\steamapps\common\hades\"
        );
    }

    #[test]
    fn parses_url_shortcuts_for_steam_and_epic() {
        let steam_url = "[InternetShortcut]\nURL=steam://rungameid/1145360\nIconFile=D:\\Steam\\steam\\games\\icon.ico\n";
        let parsed = parse_url_shortcut_content(steam_url);
        assert_eq!(parsed.steam_app_id.as_deref(), Some("1145360"));
        assert_eq!(parsed.epic_app_name, None);

        let epic_url = "[InternetShortcut]\nURL=com.epicgames.launcher://apps/fn%3A4fe75bbc5a674f4f9b356b5c90567da5%3AFortnite?action=launch&silent=true\n";
        let parsed_epic = parse_url_shortcut_content(epic_url);
        assert_eq!(parsed_epic.epic_app_name.as_deref(), Some("Fortnite"));
    }

    #[test]
    fn parses_steam_vdf_and_acf_and_epic_manifests() {
        let vdf = r#"
        "libraryfolders"
        {
            "0" { "path" "C:\\Program Files (x86)\\Steam" }
            "1" { "path" "D:\\SteamLibrary" }
        }"#;
        assert_eq!(
            parse_steam_library_paths(vdf),
            vec![r"C:\Program Files (x86)\Steam", r"D:\SteamLibrary"]
        );

        let acf = r#"
        "AppState"
        {
            "appid" "1245620"
            "installdir" "ELDEN RING"
        }"#;
        assert_eq!(
            parse_steam_appmanifest_installdir(acf).as_deref(),
            Some("ELDEN RING")
        );

        let epic_json = r#"{
            "AppName": "Sugar",
            "CatalogItemId": "abc123",
            "InstallLocation": "D:\\Epic\\RocketLeague",
            "LaunchExecutable": "Binaries\\Win64\\RocketLeague.exe"
        }"#;
        let (keys, entry) = parse_epic_manifest_json(epic_json).unwrap();
        assert!(keys.contains(&"sugar".to_string()));
        assert!(keys.contains(&"abc123".to_string()));
        assert_eq!(entry.install_location, r"D:\Epic\RocketLeague");
        assert_eq!(
            entry.launch_executable.as_deref(),
            Some(r"Binaries\Win64\RocketLeague.exe")
        );
    }

    #[test]
    fn parses_synthetic_lnk_header_and_link_info() {
        let mut data = vec![0u8; 76];
        data[0..4].copy_from_slice(&0x4Cu32.to_le_bytes()); // HeaderSize
        let flags: u32 = 0x02 | 0x20; // HasLinkInfo | HasArguments (ANSI)
        data[20..24].copy_from_slice(&flags.to_le_bytes());

        let local_base = b"D:\\Games\\Celeste\\Celeste.exe\0";
        let suffix = b"\0";
        let link_info_header_size = 28u32;
        let local_base_off = link_info_header_size;
        let suffix_off = local_base_off + local_base.len() as u32;
        let link_info_size = suffix_off + suffix.len() as u32;

        let mut link_info = vec![0u8; link_info_size as usize];
        link_info[0..4].copy_from_slice(&link_info_size.to_le_bytes());
        link_info[4..8].copy_from_slice(&link_info_header_size.to_le_bytes());
        link_info[8..12].copy_from_slice(&1u32.to_le_bytes()); // VolumeIDAndLocalBasePath
        link_info[16..20].copy_from_slice(&local_base_off.to_le_bytes());
        link_info[24..28].copy_from_slice(&suffix_off.to_le_bytes());
        link_info[local_base_off as usize..suffix_off as usize].copy_from_slice(local_base);
        link_info[suffix_off as usize..].copy_from_slice(suffix);
        data.extend_from_slice(&link_info);

        // StringData CommandLineArguments (empty)
        data.extend_from_slice(&0u16.to_le_bytes());

        let parsed = parse_lnk_bytes(&data);
        assert_eq!(
            parsed.exe_path.as_deref(),
            Some(r"D:\Games\Celeste\Celeste.exe")
        );
    }

    #[test]
    fn filters_launchers_and_matches_registered_library_games() {
        assert!(is_auxiliary_or_system_exe("steam.exe"));
        assert!(is_auxiliary_or_system_exe("epicgameslauncher.exe"));
        assert!(is_auxiliary_or_system_exe("UnityCrashHandler64.exe".to_lowercase().as_str()));

        let mut registry = GameRegistry::default();
        registry.exe_path_to_media.insert(
            r"d:\games\celeste\celeste.exe".to_string(),
            ("game_1".to_string(), Some("lf_1".to_string())),
        );
        registry.dir_to_media.push((
            r"d:\steamlibrary\steamapps\common\hades\".to_string(),
            "game_2".to_string(),
        ));

        assert_eq!(
            match_process_to_registry(r"d:\games\celeste\celeste.exe", "celeste.exe", &registry),
            Some(("game_1".to_string(), Some("lf_1".to_string())))
        );
        assert_eq!(
            match_process_to_registry(
                r"d:\steamlibrary\steamapps\common\hades\x64\hades.exe",
                "hades.exe",
                &registry
            ),
            Some(("game_2".to_string(), None))
        );
        assert_eq!(
            match_process_to_registry(r"d:\games\unregistered\other.exe", "other.exe", &registry),
            None
        );
    }

    #[test]
    fn recovers_interrupted_sessions_without_counting_unmonitored_time() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE media (id TEXT PRIMARY KEY, type TEXT NOT NULL, title TEXT NOT NULL, deleted_at TEXT);
             CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
        )
        .unwrap();
        ensure_game_sessions_table(&conn).unwrap();

        conn.execute(
            "INSERT INTO media (id, type, title) VALUES ('g1', 'VideoGame', 'Hades')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO game_sessions (
                id, media_id, launch_source, started_at, ended_at, last_heartbeat,
                total_duration_seconds, foreground_duration_seconds, status,
                device_id, created_at, updated_at
             ) VALUES (
                's1', 'g1', 'veyview', '2026-12-10T10:00:00.000Z', NULL, '2026-12-10T10:45:30.000Z',
                2730.0, 2500.0, 'active', 'dev_local', '2026-12-10T10:00:00.000Z', '2026-12-10T10:45:30.000Z'
             )",
            [],
        )
        .unwrap();
        // Remote active session from another device must NOT be closed by local recovery
        conn.execute(
            "INSERT INTO game_sessions (
                id, media_id, launch_source, started_at, ended_at, last_heartbeat,
                total_duration_seconds, foreground_duration_seconds, status,
                device_id, created_at, updated_at
             ) VALUES (
                's2', 'g1', 'external', '2026-12-10T11:00:00.000Z', NULL, '2026-12-10T11:10:00.000Z',
                600.0, 600.0, 'active', 'dev_other', '2026-12-10T11:00:00.000Z', '2026-12-10T11:10:00.000Z'
             )",
            [],
        )
        .unwrap();

        let count = recover_interrupted_sessions_in_conn(&conn, "dev_local").unwrap();
        assert_eq!(count, 1);

        let (status, ended_at, total, fg): (String, Option<String>, f64, f64) = conn
            .query_row(
                "SELECT status, ended_at, total_duration_seconds, foreground_duration_seconds FROM game_sessions WHERE id = 's1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(status, "interrupted");
        assert_eq!(ended_at.as_deref(), Some("2026-12-10T10:45:30.000Z"));
        assert_eq!(total, 2730.0);
        assert_eq!(fg, 2500.0);

        let remote_status: String = conn
            .query_row("SELECT status FROM game_sessions WHERE id = 's2'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(remote_status, "active");
    }
}
