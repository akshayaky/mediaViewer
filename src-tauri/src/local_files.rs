use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;

#[derive(serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum FileStatus {
    Available,
    Missing,
    Disconnected,
    Unavailable,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FileInspection {
    path: String,
    status: FileStatus,
    filename: Option<String>,
    size: Option<u64>,
    fingerprint: Option<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DiscoveredPath {
    pub(crate) path: String,
    pub(crate) parse_path: Option<String>,
}

fn sample_fingerprint(mut file: File, size: u64) -> io::Result<String> {
    const SAMPLE_SIZE: u64 = 16 * 1024;
    let mut hash = 0xcbf29ce484222325u64;
    for byte in size.to_le_bytes() {
        hash = (hash ^ u64::from(byte)).wrapping_mul(0x100000001b3);
    }
    let mut sample = [0u8; SAMPLE_SIZE as usize];
    let sample_len = size.min(SAMPLE_SIZE) as usize;
    let end = size.saturating_sub(SAMPLE_SIZE);
    let offsets: &[u64] = if end == 0 { &[0] } else { &[0, end / 2, end] };
    for offset in offsets {
        file.seek(SeekFrom::Start(*offset))?;
        file.read_exact(&mut sample[..sample_len])?;
        for byte in &sample[..sample_len] {
            hash = (hash ^ u64::from(*byte)).wrapping_mul(0x100000001b3);
        }
    }
    Ok(format!("sample-v1:{hash:016x}"))
}

fn path_error(path: &Path, error: io::Error) -> FileStatus {
    #[cfg(target_os = "windows")]
    if matches!(error.raw_os_error(), Some(15 | 21 | 53 | 64 | 67 | 1167)) {
        return FileStatus::Disconnected;
    }
    if error.kind() == io::ErrorKind::NotConnected {
        return FileStatus::Disconnected;
    }
    if error.kind() != io::ErrorKind::NotFound {
        return FileStatus::Unavailable;
    }
    let Some(root) = path.ancestors().last().filter(|root| root.has_root()) else {
        return FileStatus::Unavailable;
    };
    match root.metadata() {
        Ok(_) => FileStatus::Missing,
        Err(error) if error.kind() == io::ErrorKind::PermissionDenied => FileStatus::Unavailable,
        Err(_) => FileStatus::Disconnected,
    }
}

fn inspect_path(path: &str, fingerprint: bool) -> FileInspection {
    let mut result = FileInspection {
        path: path.to_owned(),
        status: FileStatus::Unavailable,
        filename: None,
        size: None,
        fingerprint: None,
    };
    let native_path = Path::new(path);
    if !native_path.is_absolute() {
        return result;
    }
    match fs::metadata(native_path) {
        Ok(metadata) if metadata.is_file() => match File::open(native_path) {
            Ok(file) => {
                result.status = FileStatus::Available;
                result.filename = native_path
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned());
                result.size = Some(metadata.len());
                if fingerprint {
                    result.fingerprint = sample_fingerprint(file, metadata.len()).ok();
                }
            }
            Err(error) => result.status = path_error(native_path, error),
        },
        Ok(_) => result.status = FileStatus::Missing,
        Err(error) => result.status = path_error(native_path, error),
    }
    result
}

#[cfg(target_os = "android")]
fn inspect_document(app: &tauri::AppHandle, path: &str, fingerprint: bool) -> FileInspection {
    use tauri_plugin_android_fs::{AndroidFsExt, FsUri, UriPermission};

    let tree = path
        .split_once("/document/")
        .and_then(|(prefix, _)| prefix.contains("/tree/").then(|| prefix.to_owned()));
    let uri = FsUri {
        uri: path.to_owned(),
        document_top_tree_uri: tree.clone(),
    };
    let api = app.android_fs();
    let mut result = FileInspection {
        path: path.to_owned(),
        status: FileStatus::Unavailable,
        filename: None,
        size: None,
        fingerprint: None,
    };
    match api.get_metadata(&uri) {
        Ok(entry) if entry.is_file() => {
            if let Ok(file) = api.open_file_readable(&uri) {
                result.status = FileStatus::Available;
                result.filename = Some(entry.name().to_owned());
                result.size = entry.file_len().filter(|size| *size > 0);
                if fingerprint {
                    result.fingerprint = result
                        .size
                        .and_then(|size| sample_fingerprint(file, size).ok());
                }
            }
        }
        Ok(_) => result.status = FileStatus::Missing,
        Err(error) => {
            let message = error.to_string().to_lowercase();
            let connected_tree = tree
                .as_deref()
                .and_then(|root| {
                    let (_, id) = root.rsplit_once("/tree/")?;
                    let root_uri = FsUri {
                        uri: format!("{root}/document/{id}"),
                        document_top_tree_uri: Some(root.to_owned()),
                    };
                    Some(api.get_metadata(&root_uri).is_ok())
                })
                .unwrap_or(false);
            let storage = path
                .strip_prefix("content://com.android.externalstorage.documents/")
                .and_then(|suffix| {
                    suffix
                        .rsplit_once("/document/")
                        .map(|(_, id)| id)
                        .or_else(|| suffix.strip_prefix("document/"))
                })
                .and_then(|id| id.split_once("%3A").or_else(|| id.split_once("%3a")))
                .map(|(volume, _)| volume);
            let removable_volume = storage.filter(|volume| {
                volume.len() == 9 && volume.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
            });
            let mount =
                removable_volume.map(|volume| fs::metadata(Path::new("/storage").join(volume)));
            let detached = mount.as_ref().is_some_and(|result| {
                result
                    .as_ref()
                    .is_err_and(|error| error.kind() == io::ErrorKind::NotFound)
            });
            let known_connected =
                storage == Some("primary") || mount.as_ref().is_some_and(Result::is_ok);
            let still_granted = known_connected
                && api
                    .picker()
                    .check_persisted_uri_permission(&uri, UriPermission::Read)
                    .unwrap_or(false);
            if detached {
                result.status = FileStatus::Disconnected;
            } else if message.contains("file not found")
                || message.contains("filenotfoundexception")
                || ((connected_tree || still_granted) && message.contains("no permission or entry"))
            {
                result.status = FileStatus::Missing;
            }
        }
    }
    result
}

#[tauri::command]
pub(crate) async fn inspect_local_files(
    app: tauri::AppHandle,
    paths: Vec<String>,
    fingerprint: bool,
) -> Result<Vec<FileInspection>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(not(target_os = "android"))]
        let _ = app;
        paths
            .iter()
            .map(|path| {
                #[cfg(target_os = "android")]
                if path.starts_with("content://") {
                    return inspect_document(&app, path, fingerprint);
                }
                inspect_path(path, fingerprint)
            })
            .collect()
    })
    .await
    .map_err(|error| error.to_string())
}

#[cfg(target_os = "android")]
pub(crate) fn scan_document_tree(
    app: &tauri::AppHandle,
    folder_path: String,
    tree_uri: String,
    extensions: &[String],
) -> Result<Vec<DiscoveredPath>, String> {
    use tauri_plugin_android_fs::{AndroidFsExt, FsUri};

    let api = app.android_fs();
    let root = FsUri {
        uri: folder_path,
        document_top_tree_uri: Some(tree_uri),
    };
    let root_name = api
        .get_metadata(&root)
        .map(|entry| entry.name().to_owned())
        .unwrap_or_default();
    let mut folders = vec![(root, std::path::PathBuf::from(root_name))];
    let mut visited = std::collections::HashSet::new();
    let mut files = Vec::new();
    while let Some((folder, display_path)) = folders.pop() {
        if !visited.insert(folder.uri.clone()) {
            continue;
        }
        for entry in api.read_dir(&folder).map_err(|error| error.to_string())? {
            let entry_path = display_path.join(entry.name());
            if entry.is_dir() {
                folders.push((entry.uri().clone(), entry_path));
            } else if entry.name().rsplit_once('.').is_some_and(|(_, extension)| {
                extensions
                    .iter()
                    .any(|value| value.eq_ignore_ascii_case(extension))
            }) {
                files.push(DiscoveredPath {
                    path: entry.uri().uri.clone(),
                    parse_path: Some(entry_path.to_string_lossy().into_owned()),
                });
            }
        }
    }
    Ok(files)
}
