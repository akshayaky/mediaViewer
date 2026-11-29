use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::Duration;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri::Manager;
use tauri::{AppHandle, Emitter, State};

const DEFAULT_EXTENSION_PORT: u16 = 47891;
const MAX_EXTENSION_HEADER_BYTES: usize = 32 * 1024;
const MAX_EXTENSION_BODY_BYTES: usize = 1024 * 1024;
const REQUEST_BRIDGE_TIMEOUT_SECS: u64 = 30;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionIncomingRequestEvent {
    pub request_id: String,
    pub method: String,
    pub path: String,
    pub query: String,
    pub headers: HashMap<String, String>,
    pub body: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionHttpResponsePayload {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body: String,
}

pub struct ExtensionServerState {
    running: Arc<AtomicBool>,
    port: Arc<AtomicU16>,
    token: Arc<Mutex<String>>,
    next_id: AtomicU64,
    pending: Arc<Mutex<HashMap<String, mpsc::Sender<ExtensionHttpResponsePayload>>>>,
}

impl ExtensionServerState {
    pub fn new() -> Self {
        Self {
            running: Arc::new(AtomicBool::new(false)),
            port: Arc::new(AtomicU16::new(0)),
            token: Arc::new(Mutex::new(String::new())),
            next_id: AtomicU64::new(1),
            pending: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.is_empty() || ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn is_valid_extension_origin(origin: &str) -> bool {
    let trimmed = origin.trim();
    if let Some(ext_id) = trimmed.strip_prefix("chrome-extension://") {
        return !ext_id.is_empty()
            && ext_id.len() <= 128
            && ext_id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    }
    false
}

fn is_allowed_route(method: &str, path: &str) -> bool {
    matches!(
        (method, path),
        ("GET", "/api/status")
            | ("GET", "/api/media/search")
            | ("GET", "/api/media/item")
            | ("POST", "/api/media/resolve")
            | ("POST", "/api/media/check")
            | ("POST", "/api/media/add")
            | ("POST", "/api/media/wishlist")
            | ("POST", "/api/media/open")
    )
}

#[tauri::command]
pub fn extension_server_start(
    app: AppHandle,
    state: State<'_, ExtensionServerState>,
    token: String,
    preferred_port: Option<u16>,
) -> Result<u16, String> {
    let clean_token = token.trim().to_string();
    if clean_token.len() < 16 {
        return Err("Extension API token must be at least 16 characters".to_string());
    }

    if let Ok(mut guard) = state.token.lock() {
        *guard = clean_token;
    } else {
        return Err("Extension token lock poisoned".to_string());
    }

    if state.running.load(Ordering::SeqCst) {
        let current = state.port.load(Ordering::SeqCst);
        if current > 0 {
            return Ok(current);
        }
    }

    let bind_port = preferred_port.unwrap_or(DEFAULT_EXTENSION_PORT);
    let listener = TcpListener::bind(("127.0.0.1", bind_port))
        .or_else(|_| TcpListener::bind(("127.0.0.1", 0)))
        .map_err(|e| format!("Failed to bind local extension listener on 127.0.0.1: {e}"))?;

    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Failed to configure nonblocking extension listener: {e}"))?;

    let actual_port = listener
        .local_addr()
        .map_err(|e| format!("Failed to inspect extension listener address: {e}"))?
        .port();

    state.running.store(true, Ordering::SeqCst);
    state.port.store(actual_port, Ordering::SeqCst);

    let running = Arc::clone(&state.running);
    let port_ref = Arc::clone(&state.port);
    let token_ref = Arc::clone(&state.token);
    let pending = Arc::clone(&state.pending);
    let next_id_base = state.next_id.fetch_add(1, Ordering::SeqCst);
    let local_counter = Arc::new(AtomicU64::new(next_id_base * 100_000));

    thread::spawn(move || {
        while running.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((mut stream, addr)) => {
                    let app_clone = app.clone();
                    let token_clone = Arc::clone(&token_ref);
                    let pending_clone = Arc::clone(&pending);
                    let req_num = local_counter.fetch_add(1, Ordering::SeqCst);
                    let req_id = format!("ext_req_{req_num}");
                    thread::spawn(move || {
                        handle_extension_connection(
                            &mut stream,
                            addr,
                            req_id,
                            &app_clone,
                            &token_clone,
                            &pending_clone,
                        );
                    });
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(40));
                }
                Err(_) => {
                    thread::sleep(Duration::from_millis(100));
                }
            }
        }
        port_ref.store(0, Ordering::SeqCst);
    });

    Ok(actual_port)
}

#[tauri::command]
pub fn extension_server_set_token(
    state: State<'_, ExtensionServerState>,
    token: String,
) -> Result<(), String> {
    let clean_token = token.trim().to_string();
    if clean_token.len() < 16 {
        return Err("Extension API token must be at least 16 characters".to_string());
    }
    let mut guard = state
        .token
        .lock()
        .map_err(|_| "Extension token lock poisoned".to_string())?;
    *guard = clean_token;
    Ok(())
}

#[tauri::command]
pub fn extension_server_stop(state: State<'_, ExtensionServerState>) -> Result<(), String> {
    state.running.store(false, Ordering::SeqCst);
    state.port.store(0, Ordering::SeqCst);
    if let Ok(mut map) = state.pending.lock() {
        map.clear();
    }
    Ok(())
}

#[tauri::command]
pub fn extension_server_respond(
    state: State<'_, ExtensionServerState>,
    request_id: String,
    status: u16,
    body: String,
    headers: Option<HashMap<String, String>>,
) -> Result<(), String> {
    let sender = {
        let mut map = state
            .pending
            .lock()
            .map_err(|_| "Extension response map poisoned".to_string())?;
        map.remove(&request_id)
    };

    if let Some(tx) = sender {
        let _ = tx.send(ExtensionHttpResponsePayload {
            status,
            headers: headers.unwrap_or_default(),
            body,
        });
    }
    Ok(())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn extension_focus_main_window(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
    Ok(())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn extension_focus_main_window(_app: AppHandle) -> Result<(), String> {
    Ok(())
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn parse_headers_map(lines: &[&str]) -> (HashMap<String, String>, usize) {
    let mut headers = HashMap::new();
    let mut content_length = 0usize;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            let key = name.trim().to_ascii_lowercase();
            let val = value.trim().to_string();
            if key == "content-length" {
                if let Ok(len) = val.parse::<usize>() {
                    content_length = len;
                }
            }
            headers.insert(key, val);
        }
    }
    (headers, content_length)
}

fn read_http_stream(stream: &mut TcpStream) -> Result<(String, HashMap<String, String>, String), String> {
    let mut buffer = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];

    let header_end = loop {
        let n = stream
            .read(&mut chunk)
            .map_err(|e| format!("HTTP read error: {e}"))?;
        if n == 0 {
            return Err("Connection closed before HTTP headers completed".to_string());
        }
        buffer.extend_from_slice(&chunk[..n]);
        if let Some(pos) = find_header_end(&buffer) {
            break pos;
        }
        if buffer.len() > MAX_EXTENSION_HEADER_BYTES {
            return Err("HTTP headers exceeded 32KB limit".to_string());
        }
    };

    let header_bytes = &buffer[..header_end];
    let header_text = String::from_utf8_lossy(header_bytes);
    let mut lines = header_text.split("\r\n");
    let start_line = lines.next().unwrap_or_default().to_string();
    let header_lines: Vec<&str> = lines.collect();
    let (headers, content_length) = parse_headers_map(&header_lines);

    if content_length > MAX_EXTENSION_BODY_BYTES {
        return Err("Request payload exceeds 1MB limit".to_string());
    }

    let body_start = header_end + 4;
    let mut body_bytes = buffer[body_start..].to_vec();

    while body_bytes.len() < content_length {
        let n = stream
            .read(&mut chunk)
            .map_err(|e| format!("HTTP body read error: {e}"))?;
        if n == 0 {
            break;
        }
        if body_bytes.len() + n > MAX_EXTENSION_BODY_BYTES {
            return Err("Request payload exceeds 1MB limit".to_string());
        }
        body_bytes.extend_from_slice(&chunk[..n]);
    }
    if content_length > 0 && body_bytes.len() > content_length {
        body_bytes.truncate(content_length);
    }

    let body = String::from_utf8(body_bytes)
        .map_err(|_| "Request body must be valid UTF-8".to_string())?;
    Ok((start_line, headers, body))
}

fn status_reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        201 => "Created",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        408 => "Request Timeout",
        413 => "Payload Too Large",
        500 => "Internal Server Error",
        503 => "Service Unavailable",
        _ => "OK",
    }
}

fn write_http_response(
    stream: &mut TcpStream,
    status: u16,
    body: &str,
    allowed_origin: Option<&str>,
) {
    let reason = status_reason(status);
    let bytes = body.as_bytes();
    let mut header = format!("HTTP/1.1 {status} {reason}\r\n");

    if let Some(origin) = allowed_origin {
        let clean_origin = origin.replace(['\r', '\n'], "");
        header.push_str(&format!(
            "Access-Control-Allow-Origin: {clean_origin}\r\n\
             Vary: Origin\r\n\
             Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
             Access-Control-Allow-Headers: Content-Type, Authorization, X-Veyview-Token\r\n\
             Access-Control-Allow-Private-Network: true\r\n\
             Access-Control-Max-Age: 600\r\n"
        ));
    }

    if status != 204 {
        header.push_str("Content-Type: application/json; charset=utf-8\r\n");
    }
    header.push_str(&format!(
        "X-Content-Type-Options: nosniff\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        bytes.len()
    ));

    let _ = stream.write_all(header.as_bytes());
    if !bytes.is_empty() && status != 204 {
        let _ = stream.write_all(bytes);
    }
    let _ = stream.flush();
}

fn extract_auth_token(headers: &HashMap<String, String>) -> Option<String> {
    if let Some(tok) = headers.get("x-veyview-token") {
        let clean = tok.trim();
        if !clean.is_empty() {
            return Some(clean.to_string());
        }
    }
    if let Some(auth) = headers.get("authorization") {
        let trimmed = auth.trim();
        if let Some(rest) = trimmed
            .strip_prefix("Bearer ")
            .or_else(|| trimmed.strip_prefix("bearer "))
        {
            let clean = rest.trim();
            if !clean.is_empty() {
                return Some(clean.to_string());
            }
        }
    }
    None
}

fn handle_extension_connection(
    stream: &mut TcpStream,
    addr: SocketAddr,
    request_id: String,
    app: &AppHandle,
    token_ref: &Arc<Mutex<String>>,
    pending: &Arc<Mutex<HashMap<String, mpsc::Sender<ExtensionHttpResponsePayload>>>>,
) {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));

    if !addr.ip().is_loopback() {
        write_http_response(stream, 403, r#"{"error":"Loopback connections only"}"#, None);
        return;
    }

    let (start_line, headers, body) = match read_http_stream(stream) {
        Ok(parsed) => parsed,
        Err(err) => {
            let status = if err.contains("1MB") { 413 } else { 400 };
            write_http_response(
                stream,
                status,
                &format!(r#"{{"error":"{}"}}"#, err.replace('"', "'")),
                None,
            );
            return;
        }
    };

    // Validate Origin header whenever supplied by a browser or extension context.
    let origin_header = headers.get("origin").cloned();
    let allowed_origin_owned: Option<String> = match origin_header {
        Some(origin) => {
            if is_valid_extension_origin(&origin) {
                Some(origin)
            } else {
                write_http_response(
                    stream,
                    403,
                    r#"{"error":"Origin not permitted"}"#,
                    None,
                );
                return;
            }
        }
        None => None,
    };
    let allowed_origin = allowed_origin_owned.as_deref();

    let mut parts = start_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_uppercase();
    let raw_target = parts.next().unwrap_or("/");
    let (path, query) = match raw_target.split_once('?') {
        Some((p, q)) => (p.to_string(), q.to_string()),
        None => (raw_target.to_string(), String::new()),
    };

    if method == "OPTIONS" {
        write_http_response(stream, 204, "", allowed_origin);
        return;
    }

    if !is_allowed_route(&method, &path) {
        write_http_response(stream, 404, r#"{"error":"Unknown API route"}"#, allowed_origin);
        return;
    }

    let expected_token = token_ref
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let provided_token = extract_auth_token(&headers).unwrap_or_default();
    let is_authenticated = !expected_token.is_empty() && constant_time_eq(&expected_token, &provided_token);

    if !is_authenticated {
        let payload = if path == "/api/status" {
            r#"{"running":true,"authenticated":false,"error":"Invalid or missing extension token"}"#
        } else {
            r#"{"error":"Unauthorized: valid X-Veyview-Token required"}"#
        };
        write_http_response(stream, 401, payload, allowed_origin);
        return;
    }

    if method == "POST" && !body.trim().is_empty() {
        if let Some(ct) = headers.get("content-type") {
            let ct_lower = ct.to_ascii_lowercase();
            if !ct_lower.contains("application/json") {
                write_http_response(
                    stream,
                    400,
                    r#"{"error":"Content-Type must be application/json"}"#,
                    allowed_origin,
                );
                return;
            }
        }
    }

    let (tx, rx) = mpsc::channel();
    {
        if let Ok(mut map) = pending.lock() {
            map.insert(request_id.clone(), tx);
        } else {
            write_http_response(stream, 500, r#"{"error":"Extension bridge lock poisoned"}"#, allowed_origin);
            return;
        }
    }

    // Do not forward auth credentials inside the JS event headers.
    let mut sanitized_headers = headers;
    sanitized_headers.remove("authorization");
    sanitized_headers.remove("x-veyview-token");

    let event = ExtensionIncomingRequestEvent {
        request_id: request_id.clone(),
        method,
        path,
        query,
        headers: sanitized_headers,
        body,
    };

    if app.emit("extension:incoming-request", event).is_err() {
        if let Ok(mut map) = pending.lock() {
            map.remove(&request_id);
        }
        write_http_response(
            stream,
            500,
            r#"{"error":"Failed to dispatch extension request"}"#,
            allowed_origin,
        );
        return;
    }

    match rx.recv_timeout(Duration::from_secs(REQUEST_BRIDGE_TIMEOUT_SECS)) {
        Ok(resp) => write_http_response(stream, resp.status, &resp.body, allowed_origin),
        Err(_) => {
            if let Ok(mut map) = pending.lock() {
                map.remove(&request_id);
            }
            write_http_response(
                stream,
                408,
                r#"{"error":"Extension handler timed out"}"#,
                allowed_origin,
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_constant_time_token_comparison() {
        assert!(constant_time_eq("abcdef1234567890", "abcdef1234567890"));
        assert!(!constant_time_eq("abcdef1234567890", "abcdef1234567891"));
        assert!(!constant_time_eq("short", "longer"));
        assert!(!constant_time_eq("", ""));
    }

    #[test]
    fn validates_chrome_extension_origins_strictly() {
        assert!(is_valid_extension_origin("chrome-extension://abcdefghijklmnopabcdefghijklmnop"));
        assert!(!is_valid_extension_origin("https://example.com"));
        assert!(!is_valid_extension_origin("http://localhost:1420"));
        assert!(!is_valid_extension_origin("chrome-extension://"));
        assert!(!is_valid_extension_origin("chrome-extension://bad/path"));
    }

    #[test]
    fn enforces_route_and_method_allowlist() {
        assert!(is_allowed_route("GET", "/api/status"));
        assert!(is_allowed_route("GET", "/api/media/search"));
        assert!(is_allowed_route("POST", "/api/media/add"));
        assert!(is_allowed_route("POST", "/api/media/wishlist"));
        assert!(is_allowed_route("POST", "/api/media/check"));
        assert!(!is_allowed_route("GET", "/api/media/add"));
        assert!(!is_allowed_route("DELETE", "/api/media/item"));
        assert!(!is_allowed_route("GET", "/sqlite/test.db"));
    }
}
