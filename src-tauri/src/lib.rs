mod extension_server;
mod game_tracker;
mod local_files;
mod listener;
mod native_player;
mod stream_server;
mod sync_server;
mod discovery;

use std::path::Path;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri::{
    menu::{MenuBuilder, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, WindowEvent,
};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_fs::FsExt;
use walkdir::WalkDir;

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
fn select_folder(app: AppHandle) -> Option<String> {
    app.dialog()
        .file()
        .blocking_pick_folder()
        .and_then(|file_path| file_path.into_path().ok())
        .map(|path| path.to_string_lossy().into_owned())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
fn select_folder() -> Result<Option<String>, String> {
    Err("Folder selection is unavailable on mobile. Select media files instead.".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
fn select_subtitle_file(app: AppHandle) -> Option<String> {
    app.dialog()
        .file()
        .add_filter("Subtitles", &["srt", "vtt", "ass", "ssa", "sub", "txt"])
        .blocking_pick_file()
        .and_then(|file_path| file_path.into_path().ok())
        .map(|path| path.to_string_lossy().into_owned())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
fn select_subtitle_file() -> Result<Option<String>, String> {
    Err("Desktop file picker is unavailable on mobile.".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
fn select_local_file(app: AppHandle, media_type: Option<String>) -> Option<String> {
    let mut dialog = app.dialog().file();
    if media_type.as_deref() == Some("VideoGame") {
        dialog = dialog.add_filter("Executables & Shortcuts", &["exe", "lnk", "bat", "cmd", "url"]);
    } else {
        dialog = dialog.add_filter(
            "Video Files",
            &["mkv", "mp4", "avi", "mov", "wmv", "flv", "webm", "m4v", "ts", "m2ts", "mpg", "mpeg"],
        );
    }
    dialog
        .add_filter("All Files", &["*"])
        .blocking_pick_file()
        .and_then(|file_path| file_path.into_path().ok())
        .map(|path| path.to_string_lossy().into_owned())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
fn select_local_file() -> Result<Option<String>, String> {
    Err("Desktop file picker is unavailable on mobile.".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
async fn select_local_files(app: AppHandle, extensions: Vec<String>, multiple: bool) -> Vec<String> {
    let filters = extensions.iter().map(String::as_str).collect::<Vec<_>>();
    let dialog = app.dialog().file().add_filter("Media files", &filters);
    let selected = if multiple {
        dialog.blocking_pick_files().unwrap_or_default()
    } else {
        dialog.blocking_pick_file().into_iter().collect()
    };
    selected.into_iter().filter_map(|file| file.into_path().ok())
        .map(|path| path.to_string_lossy().into_owned()).collect()
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
fn select_local_files() -> Result<Vec<String>, String> {
    Err("Use the system document picker on mobile.".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
async fn select_image_file(app: AppHandle) -> Option<String> {
    app.dialog()
        .file()
        .add_filter("Image Files", &["png", "jpg", "jpeg", "webp", "avif", "bmp", "gif"])
        .blocking_pick_file()
        .and_then(|file_path| file_path.into_path().ok())
        .map(|path| path.to_string_lossy().into_owned())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
fn select_image_file() -> Result<Option<String>, String> {
    Err("Use the system document picker on mobile.".to_string())
}

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((triple >> 6) & 0x3F) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(triple & 0x3F) as usize] as char } else { '=' });
    }
    out
}

#[tauri::command]
async fn read_local_image_data_url(app: tauri::AppHandle, path: String) -> Result<String, String> {
    const MAX_IMAGE_BYTES: u64 = 25 * 1024 * 1024;

    if path.starts_with("content://") {
        #[cfg(target_os = "android")]
        {
            use std::io::Read;
            use tauri_plugin_android_fs::AndroidFsExt;
            let uri = tauri_plugin_android_fs::FsUri::from_uri(&path);
            let mut file = app
                .android_fs()
                .open_file_readable(&uri)
                .map_err(|e| format!("Failed to open Android image URI: {e}"))?;
            let mut bytes = Vec::new();
            file.by_ref()
                .take(MAX_IMAGE_BYTES + 1)
                .read_to_end(&mut bytes)
                .map_err(|e| format!("Failed to read Android image: {e}"))?;
            if bytes.len() as u64 > MAX_IMAGE_BYTES {
                return Err("Selected image is too large (max 25 MB).".to_string());
            }
            let mime = app
                .android_fs()
                .get_mime_type(&uri)
                .ok()
                .filter(|m| m.starts_with("image/"))
                .unwrap_or_else(|| "image/jpeg".to_string());
            return Ok(format!("data:{};base64,{}", mime, encode_base64(&bytes)));
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = app;
            return Err("Android content URIs are not supported on this platform.".to_string());
        }
    }

    let _ = app;
    let file_path = Path::new(&path);
    if !file_path.is_file() {
        return Err("Selected image file does not exist.".to_string());
    }
    let ext = file_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .unwrap_or_default();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "gif" => "image/gif",
        _ => return Err("Unsupported image format.".to_string()),
    };
    let metadata = std::fs::metadata(file_path)
        .map_err(|e| format!("Failed to inspect image file: {e}"))?;
    if metadata.len() > MAX_IMAGE_BYTES {
        return Err("Selected image is too large (max 25 MB).".to_string());
    }
    let bytes = std::fs::read(file_path)
        .map_err(|e| format!("Failed to read image file: {e}"))?;
    Ok(format!("data:{};base64,{}", mime, encode_base64(&bytes)))
}

#[tauri::command]
async fn scan_directory(
    app: tauri::AppHandle,
    folder_path: String,
    extensions: Vec<String>,
    document_top_tree_uri: Option<String>,
) -> Result<Vec<local_files::DiscoveredPath>, String> {
    #[cfg(target_os = "android")]
    if let Some(tree_uri) = document_top_tree_uri {
        return tauri::async_runtime::spawn_blocking(move || {
            local_files::scan_document_tree(&app, folder_path, tree_uri, &extensions)
        }).await.map_err(|error| error.to_string())?;
    }
    #[cfg(not(target_os = "android"))]
    let _ = (app, document_top_tree_uri);
    let mut results = Vec::new();
    let ext_set: Vec<String> = extensions.iter().map(|e| e.to_lowercase()).collect();
    let root = Path::new(&folder_path);

    if !root.is_dir() {
        return Err(format!(
            "The folder does not exist or is not a directory: {folder_path}"
        ));
    }

    for entry in WalkDir::new(root) {
        let entry = entry.map_err(|error| {
            let path = error
                .path()
                .map(|path| path.display().to_string())
                .unwrap_or_else(|| folder_path.clone());
            format!("Failed to scan {path}: {error}")
        })?;

        if entry.file_type().is_file() {
            let path = entry.path();
            if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
                if ext_set.contains(&ext.to_lowercase()) {
                    results.push(local_files::DiscoveredPath {
                        path: path.to_string_lossy().into_owned(),
                        parse_path: None,
                    });
                }
            }
        }
    }

    Ok(results)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct StreamTokenInfo {
    port: u16,
    token: String,
}

#[tauri::command]
fn register_stream_token(
    app: tauri::AppHandle,
    file_path: String,
    ttl_secs: Option<u64>,
    recipient: Option<String>,
) -> Result<StreamTokenInfo, String> {
    stream_server::init_app_handle(app);
    let (port, token) = stream_server::register_stream_token(file_path, ttl_secs, recipient);
    Ok(StreamTokenInfo { port, token })
}

#[tauri::command]
fn get_video_stream_url(app: tauri::AppHandle, file_path: String) -> Result<String, String> {
    stream_server::init_app_handle(app);
    let port = stream_server::ensure_stream_server_running();
    let encoded = urlencoding::encode(&file_path);
    Ok(format!("http://127.0.0.1:{}/stream?path={}", port, encoded))
}

#[tauri::command]
fn get_subtitle_url(app: tauri::AppHandle, file_path: String) -> Result<String, String> {
    stream_server::init_app_handle(app);
    let port = stream_server::ensure_stream_server_running();
    let encoded = urlencoding::encode(&file_path);
    Ok(format!(
        "http://127.0.0.1:{}/subtitle?path={}",
        port, encoded
    ))
}

fn find_subtitle_files(video: &Path) -> Result<Vec<std::path::PathBuf>, String> {
    let parent = video.parent().ok_or_else(|| {
        format!(
            "Could not determine the video directory: {}",
            video.display()
        )
    })?;
    let video_stem = video
        .file_stem()
        .and_then(|stem| stem.to_str())
        .ok_or_else(|| {
            format!(
                "Could not determine the video filename: {}",
                video.display()
            )
        })?;
    let lower_video_stem = video_stem.to_lowercase();
    let prefix = format!("{lower_video_stem}.");

    let entries = std::fs::read_dir(parent)
        .map_err(|error| format!("Could not scan for subtitle files: {error}"))?;
    let mut subtitle_paths = Vec::new();

    for entry in entries {
        let entry = entry.map_err(|error| format!("Could not read directory entry: {error}"))?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }

        let extension = path
            .extension()
            .and_then(|extension| extension.to_str())
            .unwrap_or_default();
        if !matches!(extension.to_ascii_lowercase().as_str(), "srt" | "vtt") {
            continue;
        }

        let stem = path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or_default()
            .to_lowercase();
        if stem == lower_video_stem || stem.starts_with(&prefix) {
            subtitle_paths.push(path);
        }
    }

    subtitle_paths.sort();
    Ok(subtitle_paths)
}

#[tauri::command]
fn list_subtitle_files(video_path: String) -> Result<Vec<String>, String> {
    find_subtitle_files(Path::new(&video_path)).map(|paths| {
        paths
            .into_iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect()
    })
}

#[tauri::command]
fn grant_video_files_access(app: tauri::AppHandle, video_path: String) -> Result<(), String> {
    let video = Path::new(&video_path);
    if !video.is_file() {
        return Err(format!("The video file does not exist: {video_path}"));
    }

    let scope = app.fs_scope();
    scope
        .allow_file(video)
        .map_err(|error| format!("Could not grant access to the video file: {error}"))?;
    for subtitle_path in find_subtitle_files(video)? {
        scope
            .allow_file(subtitle_path)
            .map_err(|error| format!("Could not grant access to a subtitle file: {error}"))?;
    }

    Ok(())
}

pub mod urlencoding {
    pub fn encode(s: &str) -> String {
        let mut result = String::new();
        for b in s.bytes() {
            match b {
                b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                    result.push(b as char);
                }
                _ => {
                    result.push_str(&format!("%{:02X}", b));
                }
            }
        }
        result
    }
}



#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
fn set_fullscreen(window: tauri::Window, fullscreen: bool) -> Result<(), String> {
    window.set_fullscreen(fullscreen).map_err(|e| e.to_string())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
fn set_fullscreen(_window: tauri::Window, _fullscreen: bool) -> Result<(), String> {
    Ok(())
}

#[tauri::command]
fn is_fullscreen(window: tauri::Window) -> Result<bool, String> {
    window.is_fullscreen().map_err(|e| e.to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
fn minimize_window(window: tauri::Window) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
fn minimize_window(_window: tauri::Window) -> Result<(), String> {
    Ok(())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
fn toggle_maximize_window(window: tauri::Window) -> Result<(), String> {
    if window.is_maximized().map_err(|e| e.to_string())? {
        window.unmaximize().map_err(|e| e.to_string())
    } else {
        window.maximize().map_err(|e| e.to_string())
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
fn toggle_maximize_window(_window: tauri::Window) -> Result<(), String> {
    Ok(())
}

#[tauri::command]
fn close_window(window: tauri::Window) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
fn is_window_maximized(window: tauri::Window) -> Result<bool, String> {
    window.is_maximized().map_err(|e| e.to_string())
}

#[tauri::command]
fn is_tv_device() -> bool {
    #[cfg(target_os = "android")]
    {
        let vm_ptr = ndk_context::android_context().vm();
        let ctx_ptr = ndk_context::android_context().context();
        if !vm_ptr.is_null() && !ctx_ptr.is_null() {
            unsafe {
                if let Ok(vm) = jni::JavaVM::from_raw(vm_ptr as *mut _) {
                    if let Ok(mut env) = vm.attach_current_thread() {
                        let ctx = jni::objects::JObject::from_raw(ctx_ptr as jni::sys::jobject);
                        let is_tv = (|| -> Result<bool, jni::errors::Error> {
                            let ui_mode_service = env.new_string("uimode")?;
                            let ui_mode_mgr = env
                                .call_method(
                                    &ctx,
                                    "getSystemService",
                                    "(Ljava/lang/String;)Ljava/lang/Object;",
                                    &[(&ui_mode_service).into()],
                                )?
                                .l()?;
                            if !ui_mode_mgr.is_null() {
                                let mode_type = env
                                    .call_method(&ui_mode_mgr, "getCurrentModeType", "()I", &[])?
                                    .i()?;
                                // Configuration.UI_MODE_TYPE_TELEVISION == 4
                                if mode_type == 4 {
                                    return Ok(true);
                                }
                            }
                            let pm = env
                                .call_method(
                                    &ctx,
                                    "getPackageManager",
                                    "()Landroid/content/pm/PackageManager;",
                                    &[],
                                )?
                                .l()?;
                            if !pm.is_null() {
                                let leanback = env.new_string("android.software.leanback")?;
                                if env
                                    .call_method(
                                        &pm,
                                        "hasSystemFeature",
                                        "(Ljava/lang/String;)Z",
                                        &[(&leanback).into()],
                                    )?
                                    .z()?
                                {
                                    return Ok(true);
                                }
                                let leanback_only = env.new_string("android.software.leanback_only")?;
                                if env
                                    .call_method(
                                        &pm,
                                        "hasSystemFeature",
                                        "(Ljava/lang/String;)Z",
                                        &[(&leanback_only).into()],
                                    )?
                                    .z()?
                                {
                                    return Ok(true);
                                }
                            }
                            Ok(false)
                        })();
                        std::mem::forget(ctx);
                        if let Ok(val) = is_tv {
                            return val;
                        }
                    }
                }
            }
        }
        false
    }
    #[cfg(not(target_os = "android"))]
    {
        false
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn perform_app_quit(app: &AppHandle) {
    if app.state::<game_tracker::GameTrackerState>().begin_quit() {
        // The worker may already be waiting for the event loop to update the tray.
        let app = app.clone();
        std::thread::spawn(move || {
            app.state::<game_tracker::GameTrackerState>().shutdown_and_flush();
            app.exit(0);
        });
    }
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        perform_app_quit(&app);
        Ok(())
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = app;
        Ok(())
    }
}

#[tauri::command]
fn tv_exit_app(app: tauri::AppHandle, window: tauri::Window) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        let _ = (app, window);
        let vm_ptr = ndk_context::android_context().vm();
        if !vm_ptr.is_null() {
            unsafe {
                let vm = jni::JavaVM::from_raw(vm_ptr as *mut _).map_err(|e| e.to_string())?;
                let mut env = vm.attach_current_thread().map_err(|e| e.to_string())?;
                if let Some(raw_cls) = native_player::get_main_activity_class_raw() {
                    let class = std::mem::ManuallyDrop::new(jni::objects::JClass::from_raw(raw_cls));
                    env.call_static_method(&*class, "exitTvApp", "()V", &[])
                        .map_err(|e| e.to_string())?;
                } else {
                    let class = env
                        .find_class("com/akymaster/veyview/MainActivity")
                        .map_err(|e| e.to_string())?;
                    env.call_static_method(class, "exitTvApp", "()V", &[])
                        .map_err(|e| e.to_string())?;
                }
            }
        }
        Ok(())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = window;
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        perform_app_quit(&app);
        Ok(())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(native_player::PlayerManager::new())
        .manage(sync_server::SyncServerState::new())
        .manage(extension_server::ExtensionServerState::new())
        .manage(game_tracker::GameTrackerState::new())
        .plugin(tauri_plugin_sql::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_android_fs::builder().build())
        .setup(|app| {
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                let app_handle = app.handle().clone();
                let fallback_db = app.path().app_config_dir().ok().map(|d| d.join("test.db"));
                app.state::<game_tracker::GameTrackerState>()
                    .start_worker_if_needed(app_handle.clone(), fallback_db);

                let show_item = MenuItemBuilder::with_id("tray_show", "Open Veyview").build(app)?;
                let quit_item = MenuItemBuilder::with_id("tray_quit", "Quit Veyview").build(app)?;
                let tray_menu = MenuBuilder::new(app)
                    .item(&show_item)
                    .separator()
                    .item(&quit_item)
                    .build()?;

                let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                    .menu(&tray_menu)
                    .tooltip("Veyview")
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, event| match event.id().as_ref() {
                        "tray_show" => show_main_window(app),
                        "tray_quit" => perform_app_quit(app),
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } = event
                        {
                            show_main_window(tray.app_handle());
                        }
                    });

                if let Some(icon) = app.default_window_icon().cloned() {
                    tray_builder = tray_builder.icon(icon);
                }
                let _ = tray_builder.build(app)?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    let quitting = window
                        .app_handle()
                        .state::<game_tracker::GameTrackerState>()
                        .is_quitting();
                    if !quitting {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            greet,
            select_folder,
            select_subtitle_file,
            select_local_file,
            select_local_files,
            select_image_file,
            read_local_image_data_url,
            scan_directory,
            local_files::inspect_local_files,
            get_video_stream_url,
            register_stream_token,
            stream_server::revoke_stream_grants,
            get_subtitle_url,
            list_subtitle_files,
            grant_video_files_access,
            native_player::native_player_init,
            native_player::native_player_load_file,
            native_player::native_player_play,
            native_player::native_player_pause,
            native_player::native_player_toggle_pause,
            native_player::native_player_seek,
            native_player::native_player_set_volume,
            native_player::native_player_set_mute,
            native_player::native_player_set_speed,
            native_player::native_player_set_audio_track,
            native_player::native_player_set_subtitle_track,
            native_player::native_player_add_subtitle_file,
            native_player::native_player_set_property,
            native_player::native_player_get_state,
            native_player::native_player_stop,
            native_player::native_player_destroy,
            native_player::set_screen_orientation,
            set_fullscreen,
            is_fullscreen,
            minimize_window,
            toggle_maximize_window,
            close_window,
            is_window_maximized,
            is_tv_device,
            tv_exit_app,
            quit_app,
            game_tracker::game_tracker_init,
            game_tracker::game_tracker_refresh_registry,
            game_tracker::game_tracker_set_external_detection,
            game_tracker::game_tracker_get_active_sessions,
            game_tracker::game_tracker_launch_game,
            sync_server::sync_server_get_local_ips,
            discovery::sync_discovery_lookup,
            discovery::sync_discovery_start,
            sync_server::sync_server_start,
            sync_server::sync_server_stop,
            sync_server::sync_server_respond,
            sync_server::sync_http_request,
            extension_server::extension_server_start,
            extension_server::extension_server_set_token,
            extension_server::extension_server_stop,
            extension_server::extension_server_respond,
            extension_server::extension_focus_main_window
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
