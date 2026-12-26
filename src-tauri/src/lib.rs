mod commands;
pub mod local_llm;

use commands::{
    capture_screen_base64, exit_app, get_auto_start, get_cursor_position, get_system_status,
    load_config, load_memory, lock_screen, media_control, open_app, open_path, open_url,
    read_vrm_file, read_vrma_file, resize_overlay, save_config, save_memory, set_auto_hide_fullscreen,
    set_auto_start, set_avatar_pixel_hit, set_dragging_state, set_interactive_regions, OverlayState,
};
use local_llm::{
    delete_gguf_model, download_gguf_model, list_local_gguf_models, start_local_llama_server,
};
use serde::Serialize;
use std::sync::atomic::Ordering;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
#[cfg(desktop)]
use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    PhysicalPosition, WebviewWindow, WindowEvent,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CursorTelemetry {
    norm_x: f64,
    norm_y: f64,
    local_x: f64,
    local_y: f64,
    over_interactive: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct ActiveWindowInfo {
    title: String,
    category: String,
    is_fullscreen: bool,
}

#[cfg(windows)]
fn get_global_cursor_pos() -> Option<(i32, i32)> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

    let mut pt = POINT { x: 0, y: 0 };
    // SAFETY: `pt` is a valid mutable pointer to a Win32 POINT struct.
    let ok = unsafe { GetCursorPos(&mut pt) };
    if ok != 0 {
        Some((pt.x, pt.y))
    } else {
        None
    }
}

#[cfg(not(windows))]
fn get_global_cursor_pos() -> Option<(i32, i32)> {
    None
}

fn classify_window_title(title: &str) -> &'static str {
    let lower = title.to_ascii_lowercase();
    if lower.contains("visual studio")
        || lower.contains("code")
        || lower.contains("cursor")
        || lower.contains("intellij")
        || lower.contains("pycharm")
        || lower.contains("powershell")
        || lower.contains("terminal")
        || lower.contains("cmd.exe")
    {
        "coding"
    } else if lower.contains("youtube")
        || lower.contains("spotify")
        || lower.contains("netflix")
        || lower.contains("vlc")
        || lower.contains("twitch")
        || lower.contains("prime video")
    {
        "media"
    } else if lower.contains("word")
        || lower.contains("notion")
        || lower.contains("obsidian")
        || lower.contains("google docs")
        || lower.contains("notepad")
    {
        "writing"
    } else if lower.contains("chrome")
        || lower.contains("edge")
        || lower.contains("firefox")
        || lower.contains("brave")
        || lower.contains("opera")
    {
        "browser"
    } else {
        "other"
    }
}

#[cfg(windows)]
fn query_active_window() -> Option<ActiveWindowInfo> {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowRect, GetWindowTextW,
    };

    // SAFETY: Standard read-only Win32 queries on the current foreground HWND.
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() {
            return None;
        }

        let mut buf = [0u16; 512];
        let len = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        let title = if len > 0 {
            String::from_utf16_lossy(&buf[..len as usize]).trim().to_string()
        } else {
            String::new()
        };

        // Ignore our own overlay window and Windows desktop shell windows
        if title.is_empty()
            || title == "AI Agent 3D"
            || title == "Program Manager"
            || title == "Windows Input Experience"
        {
            return None;
        }

        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        let mut is_fullscreen = false;

        if GetWindowRect(hwnd, &mut rect) != 0 {
            let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            if !monitor.is_null() {
                let mut info = MONITORINFO {
                    cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                    rcMonitor: RECT {
                        left: 0,
                        top: 0,
                        right: 0,
                        bottom: 0,
                    },
                    rcWork: RECT {
                        left: 0,
                        top: 0,
                        right: 0,
                        bottom: 0,
                    },
                    dwFlags: 0,
                };
                if GetMonitorInfoW(monitor, &mut info) != 0 {
                    let m = info.rcMonitor;
                    let covers_monitor = rect.left <= m.left + 2
                        && rect.top <= m.top + 2
                        && rect.right >= m.right - 2
                        && rect.bottom >= m.bottom - 2;
                    let width = rect.right - rect.left;
                    let height = rect.bottom - rect.top;
                    if covers_monitor && width >= 640 && height >= 480 {
                        is_fullscreen = true;
                    }
                }
            }
        }

        let category = classify_window_title(&title).to_string();
        Some(ActiveWindowInfo {
            title,
            category,
            is_fullscreen,
        })
    }
}

#[cfg(not(windows))]
fn query_active_window() -> Option<ActiveWindowInfo> {
    None
}

#[cfg(desktop)]
fn position_bottom_right(window: &WebviewWindow) {
    if let Ok(Some(monitor)) = window.primary_monitor() {
        let work_size = monitor.size();
        let monitor_pos = monitor.position();
        let scale = monitor.scale_factor();

        if let Ok(win_size) = window.outer_size() {
            let margin_right = (24.0 * scale) as i32;
            let margin_bottom = (56.0 * scale) as i32;

            let x = monitor_pos.x + (work_size.width as i32) - (win_size.width as i32) - margin_right;
            let y = monitor_pos.y + (work_size.height as i32) - (win_size.height as i32) - margin_bottom;

            let _ = window.set_position(PhysicalPosition::new(x, y));
        }
    }
}

#[cfg(desktop)]
fn toggle_window_visibility(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let state = app.state::<OverlayState>();
        if window.is_visible().unwrap_or(false) {
            state.manually_hidden.store(true, Ordering::SeqCst);
            let _ = window.hide();
        } else {
            state.manually_hidden.store(false, Ordering::SeqCst);
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

#[cfg(desktop)]
fn create_fallback_tray_icon() -> Image<'static> {
    let size: u32 = 16;
    let mut rgba = vec![0u8; (size * size * 4) as usize];
    let center = 7.5_f32;
    for y in 0..size {
        for x in 0..size {
            let dx = x as f32 - center;
            let dy = y as f32 - center;
            let dist = (dx * dx + dy * dy).sqrt();
            let idx = ((y * size + x) * 4) as usize;
            if dist <= 7.0 {
                if dist <= 4.2 {
                    rgba[idx] = 56;
                    rgba[idx + 1] = 189;
                    rgba[idx + 2] = 248;
                    rgba[idx + 3] = 255;
                } else {
                    rgba[idx] = 15;
                    rgba[idx + 1] = 23;
                    rgba[idx + 2] = 42;
                    rgba[idx + 3] = 255;
                }
            }
        }
    }
    Image::new_owned(rgba, size, size)
}

#[cfg(desktop)]
fn setup_system_tray(app: &AppHandle) -> tauri::Result<()> {
    let toggle_item =
        MenuItem::with_id(app, "toggle", "Tampilkan / Sembunyikan", true, None::<&str>)?;
    let import_vrm_item =
        MenuItem::with_id(app, "import_vrm", "Impor Avatar (.vrm)...", true, None::<&str>)?;
    let settings_item = MenuItem::with_id(app, "settings", "Pengaturan", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "Keluar Sepenuhnya", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[&toggle_item, &import_vrm_item, &settings_item, &separator, &quit_item],
    )?;

    let icon = app
        .default_window_icon()
        .map(|img| Image::new_owned(img.rgba().to_vec(), img.width(), img.height()))
        .unwrap_or_else(create_fallback_tray_icon);

    TrayIconBuilder::with_id("main-tray")
        .icon(icon)
        .tooltip("AI Agent 3D")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "toggle" => toggle_window_visibility(app),
            "import_vrm" => {
                let state = app.state::<OverlayState>();
                state.manually_hidden.store(false, Ordering::SeqCst);
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.show();
                }
                let _ = app.emit("tray-import-vrm", ());
            }
            "settings" => {
                let state = app.state::<OverlayState>();
                state.manually_hidden.store(false, Ordering::SeqCst);
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.show();
                }
                let _ = app.emit("tray-open-settings", ());
            }
            "quit" => {
                let state = app.state::<OverlayState>();
                state.allow_exit.store(true, Ordering::SeqCst);
                shutdown_piper_worker();
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_window_visibility(tray.app_handle());
            }
        })
        .build(app)?;

    Ok(())
}

/// Polls Windows cursor position every 60 ms to toggle click-through dynamically
/// and stream cursor coordinates for VRM head/eye tracking (`lookAt`).
#[cfg(desktop)]
fn spawn_cursor_poller(app: AppHandle) {
    thread::spawn(move || {
        let mut last_ignore_cursor: Option<bool> = None;
        let mut last_cursor: Option<(i32, i32)> = None;

        loop {
            thread::sleep(Duration::from_millis(60));

            let Some(window) = app.get_webview_window("main") else {
                continue;
            };

            if !window.is_visible().unwrap_or(false) {
                continue;
            }

            let Some((cx, cy)) = get_global_cursor_pos() else {
                continue;
            };

            let state = app.state::<OverlayState>();
            let is_dragging = state.dragging.load(Ordering::SeqCst);

            let (Ok(win_pos), Ok(win_size), Ok(scale)) = (
                window.outer_position(),
                window.outer_size(),
                window.scale_factor(),
            ) else {
                continue;
            };

            let local_x = (cx - win_pos.x) as f64 / scale;
            let local_y = (cy - win_pos.y) as f64 / scale;
            let logical_w = win_size.width as f64 / scale;
            let logical_h = win_size.height as f64 / scale;

            let in_window =
                local_x >= 0.0 && local_x <= logical_w && local_y >= 0.0 && local_y <= logical_h;
            if !in_window {
                state.avatar_pixel_hit.store(false, Ordering::SeqCst);
            }

            let over_ui_region = if in_window {
                state
                    .regions
                    .lock()
                    .map(|regions| {
                        regions.iter().any(|r| {
                            local_x >= r.x
                                && local_x <= r.x + r.width
                                && local_y >= r.y
                                && local_y <= r.y + r.height
                        })
                    })
                    .unwrap_or(false)
            } else {
                false
            };

            let avatar_hit = in_window && state.avatar_pixel_hit.load(Ordering::SeqCst);
            let over_interactive = is_dragging || over_ui_region || avatar_hit;

            let should_ignore = !over_interactive;
            if last_ignore_cursor != Some(should_ignore) {
                if window.set_ignore_cursor_events(should_ignore).is_ok() {
                    last_ignore_cursor = Some(should_ignore);
                }
            }

            if last_cursor != Some((cx, cy)) {
                last_cursor = Some((cx, cy));
                let center_x = logical_w * 0.5;
                let center_y = logical_h * 0.42;
                let norm_x = ((local_x - center_x) / (logical_w * 0.8)).clamp(-2.0, 2.0);
                let norm_y = ((local_y - center_y) / (logical_h * 0.8)).clamp(-2.0, 2.0);

                let _ = app.emit(
                    "cursor-telemetry",
                    CursorTelemetry {
                        norm_x,
                        norm_y,
                        local_x,
                        local_y,
                        over_interactive,
                    },
                );
            }
        }
    });
}

/// Watches the active foreground window every 3 seconds and auto-hides the overlay
/// whenever another application (game/video) enters fullscreen mode.
#[cfg(desktop)]
fn spawn_active_window_watcher(app: AppHandle) {
    thread::spawn(move || {
        let mut last_info: Option<ActiveWindowInfo> = None;
        let mut hidden_by_fullscreen = false;

        loop {
            thread::sleep(Duration::from_secs(3));

            let Some(window) = app.get_webview_window("main") else {
                continue;
            };
            let state = app.state::<OverlayState>();
            let auto_hide_enabled = state.auto_hide_fullscreen.load(Ordering::SeqCst);
            let manually_hidden = state.manually_hidden.load(Ordering::SeqCst);

            let current = query_active_window();
            let is_fullscreen = current.as_ref().map(|c| c.is_fullscreen).unwrap_or(false);

            if auto_hide_enabled && is_fullscreen {
                if window.is_visible().unwrap_or(false) {
                    let _ = window.hide();
                    hidden_by_fullscreen = true;
                }
            } else if hidden_by_fullscreen && !manually_hidden {
                let _ = window.show();
                hidden_by_fullscreen = false;
            }

            if let Some(info) = current {
                if last_info.as_ref() != Some(&info) {
                    last_info = Some(info.clone());
                    let _ = app.emit("active-window-changed", info);
                }
            }
        }
    });
}

/// Registers a global Windows hotkey (`Alt + Space`) to summon the agent and toggle voice input.
#[cfg(windows)]
fn spawn_global_hotkey_listener(app: AppHandle) {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_NOREPEAT, VK_SPACE,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetMessageW, MSG, WM_HOTKEY};

    thread::spawn(move || {
        const HOTKEY_ID: i32 = 1;
        // SAFETY: Registers thread-local hotkey and runs standard Win32 message loop for it.
        unsafe {
            let ok = RegisterHotKey(
                std::ptr::null_mut(),
                HOTKEY_ID,
                MOD_ALT | MOD_NOREPEAT,
                VK_SPACE as u32,
            );
            if ok == 0 {
                return;
            }

            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                if msg.message == WM_HOTKEY && msg.wParam as i32 == HOTKEY_ID {
                    let state = app.state::<OverlayState>();
                    state.manually_hidden.store(false, Ordering::SeqCst);
                    if let Some(win) = app.get_webview_window("main") {
                        let _ = win.show();
                    }
                    let _ = app.emit("hotkey-voice-toggle", ());
                }
            }

            UnregisterHotKey(std::ptr::null_mut(), HOTKEY_ID);
        }
    });
}

#[cfg(not(windows))]
fn spawn_global_hotkey_listener(_app: AppHandle) {}

/// Checks if local Ollama is reachable on port 11434; if not, silently launches `ollama serve`.
fn ensure_ollama_running_blocking() {
    use std::net::{SocketAddr, TcpStream};
    let addr: SocketAddr = "127.0.0.1:11434".parse().unwrap();
    if TcpStream::connect_timeout(&addr, Duration::from_millis(350)).is_ok() {
        return;
    }

    let mut candidates: Vec<String> = vec!["ollama".to_string()];
    if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
        candidates.push(format!("{}\\Programs\\Ollama\\ollama.exe", local_app));
    }

    for exe in candidates {
        let mut cmd = std::process::Command::new(&exe);
        cmd.arg("serve").env("OLLAMA_ORIGINS", "*");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        if cmd.spawn().is_ok() {
            for _ in 0..20 {
                thread::sleep(Duration::from_millis(300));
                if TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok() {
                    return;
                }
            }
            break;
        }
    }
}

fn is_local_ollama_url(url: &str) -> bool {
    let lower = url.to_lowercase();
    lower.starts_with("http://localhost:11434") || lower.starts_with("http://127.0.0.1:11434")
}

/// Zero-CORS HTTP proxy for Ollama JSON endpoints (`/api/tags`, `/v1/chat/completions`).
#[tauri::command]
async fn ollama_proxy_json(
    url: String,
    method: String,
    body: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        if is_local_ollama_url(&url) {
            ensure_ollama_running_blocking();
        }
        let agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .new_agent();
        let mut resp = if method.eq_ignore_ascii_case("POST") {
            agent
                .post(&url)
                .header("Content-Type", "application/json")
                .send(body.unwrap_or_default().as_bytes())
                .map_err(|e| format!("Gagal terhubung ke Ollama: {e}"))?
        } else {
            agent
                .get(&url)
                .header("Accept", "application/json")
                .call()
                .map_err(|e| format!("Gagal terhubung ke Ollama: {e}"))?
        };
        let status = resp.status().as_u16();
        let text = resp
            .body_mut()
            .read_to_string()
            .map_err(|e| format!("Gagal membaca respons Ollama: {e}"))?;
        if status >= 400 {
            return Err(if text.is_empty() {
                format!("Ollama HTTP {status}")
            } else {
                text
            });
        }
        Ok(text)
    })
    .await
    .map_err(|e| format!("Ollama proxy task error: {e}"))?
}

/// Zero-CORS streaming proxy for Ollama `/api/chat` and OpenAI/Cloud/llama-server `/v1/chat/completions` (emits lines via Tauri event).
#[tauri::command]
async fn ollama_proxy_chat_stream(
    app: AppHandle,
    url: String,
    body: String,
    stream_id: String,
    headers: Option<std::collections::HashMap<String, String>>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        use std::io::{BufRead, BufReader};
        #[cfg(desktop)]
        if is_local_ollama_url(&url) {
            ensure_ollama_running_blocking();
        }
        let agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .new_agent();
        let mut req = agent.post(&url).header("Content-Type", "application/json");
        if let Some(extra) = headers {
            for (k, v) in extra {
                req = req.header(k.as_str(), v.as_str());
            }
        }
        let mut resp = req
            .send(body.as_bytes())
            .map_err(|e| format!("Gagal terhubung ke server AI: {e}"))?;
        let status = resp.status().as_u16();
        if status >= 400 {
            let err_text = resp.body_mut().read_to_string().unwrap_or_default();
            return Err(if err_text.is_empty() {
                format!("Ollama HTTP {status}")
            } else {
                err_text
            });
        }
        let reader = BufReader::new(resp.body_mut().as_reader());
        let event_name = format!("ollama-stream-{}", stream_id);
        for line_res in reader.lines() {
            let line = line_res.map_err(|e| format!("Stream baca gagal: {e}"))?;
            let trimmed = line.trim();
            if !trimmed.is_empty() {
                let _ = app.emit(&event_name, trimmed.to_string());
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Ollama stream task error: {e}"))?
}

use std::sync::{Mutex, OnceLock};
use std::time::Instant;

type WarmEdgeSlot = Option<(msedge_tts::tts::client::MSEdgeTTSClient<std::net::TcpStream>, Instant)>;

fn edge_tts_pool() -> &'static Mutex<WarmEdgeSlot> {
    static POOL: OnceLock<Mutex<WarmEdgeSlot>> = OnceLock::new();
    POOL.get_or_init(|| Mutex::new(None))
}

/// Pre-warms the Edge Neural TTS TLS+WebSocket connection while Ollama is thinking (0ms handshake when reply arrives).
#[tauri::command]
async fn warm_edge_tts() -> Result<(), String> {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        // Hold the pool lock during connect so an immediate `synthesize_edge_tts` waits for & reuses this socket
        let mut guard = match edge_tts_pool().lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        if let Some((_, ts)) = guard.as_ref() {
            if ts.elapsed() < Duration::from_secs(35) {
                return;
            }
        }
        *guard = None;
        if let Ok(client) = msedge_tts::tts::client::connect() {
            *guard = Some((client, Instant::now()));
        }
    })
    .await;
    Ok(())
}

struct PiperWorker {
    model_id: String,
    child: std::process::Child,
    stdin: std::process::ChildStdin,
    stdout: std::io::BufReader<std::process::ChildStdout>,
}

fn piper_pool() -> &'static Mutex<Option<PiperWorker>> {
    static PIPER: OnceLock<Mutex<Option<PiperWorker>>> = OnceLock::new();
    PIPER.get_or_init(|| Mutex::new(None))
}

fn piper_base_dir() -> Option<std::path::PathBuf> {
    let local_app = std::env::var("LOCALAPPDATA").ok()?;
    Some(std::path::PathBuf::from(local_app).join("ai-agent-3d").join("piper"))
}

fn resolve_piper_paths(model_id: Option<&str>) -> Option<(std::path::PathBuf, std::path::PathBuf, std::path::PathBuf, String)> {
    let base = piper_base_dir()?;
    let exe_dir = base.join("piper");
    let exe = exe_dir.join("piper.exe");
    let models_dir = base.join("models");
    if !exe.exists() || !models_dir.exists() {
        return None;
    }

    let requested = model_id
        .map(|s| s.trim().trim_end_matches(".onnx"))
        .filter(|s| !s.is_empty() && !s.contains('/') && !s.contains('\\') && !s.contains(".."));

    if let Some(id) = requested {
        let candidate = models_dir.join(format!("{id}.onnx"));
        if candidate.exists() {
            return Some((exe, exe_dir, candidate, id.to_string()));
        }
    }

    let default_id = "id_ID-news_tts-medium";
    let default_path = models_dir.join(format!("{default_id}.onnx"));
    if default_path.exists() {
        return Some((exe, exe_dir, default_path, default_id.to_string()));
    }

    if let Ok(entries) = std::fs::read_dir(&models_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("onnx")).unwrap_or(false) {
                if let Some(stem) = p.file_stem().and_then(|s| s.to_str()) {
                    return Some((exe, exe_dir, p.clone(), stem.to_string()));
                }
            }
        }
    }
    None
}

/// Imports a custom `.onnx` Piper voice model (and matching `.onnx.json` if present) into `%LOCALAPPDATA%\ai-agent-3d\piper\models\`.
#[tauri::command]
fn import_piper_model(onnx_path: String) -> Result<String, String> {
    let src_onnx = std::path::PathBuf::from(onnx_path.trim());
    if !src_onnx.exists() {
        return Err("File model .onnx tidak ditemukan.".to_string());
    }
    let ext_ok = src_onnx
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("onnx"))
        .unwrap_or(false);
    if !ext_ok {
        return Err("Hanya file .onnx yang didukung untuk Piper lokal.".to_string());
    }

    let base = piper_base_dir().ok_or("Direktori LOCALAPPDATA tidak tersedia.")?;
    let models_dir = base.join("models");
    std::fs::create_dir_all(&models_dir)
        .map_err(|e| format!("Gagal membuat folder models Piper: {e}"))?;

    let stem = src_onnx
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or("Nama file .onnx tidak valid.")?
        .to_string();

    let dst_onnx = models_dir.join(format!("{stem}.onnx"));
    if src_onnx != dst_onnx {
        std::fs::copy(&src_onnx, &dst_onnx)
            .map_err(|e| format!("Gagal menyalin file .onnx: {e}"))?;
    }

    // Copy & auto-sanitize matching `.onnx.json` (strips multi-codepoint phoneme keys that crash piper.exe)
    let src_json = std::path::PathBuf::from(format!("{}.json", src_onnx.to_string_lossy()));
    let dst_json = models_dir.join(format!("{stem}.onnx.json"));
    if src_json.exists() {
        if let Ok(raw) = std::fs::read_to_string(&src_json) {
            if let Ok(mut parsed) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(map) = parsed.get_mut("phoneme_id_map").and_then(|v| v.as_object_mut()) {
                    map.retain(|k, _| k.chars().count() == 1);
                }
                if let Ok(pretty) = serde_json::to_string_pretty(&parsed) {
                    let _ = std::fs::write(&dst_json, pretty);
                } else {
                    let _ = std::fs::copy(&src_json, &dst_json);
                }
            } else {
                let _ = std::fs::copy(&src_json, &dst_json);
            }
        }
    }

    Ok(stem)
}

/// Opens the local Piper models folder in Windows Explorer so users can manage `.onnx` voice models.
#[tauri::command]
fn open_piper_models_dir() -> Result<String, String> {
    let base = piper_base_dir().ok_or("Direktori LOCALAPPDATA tidak tersedia.")?;
    let models_dir = base.join("models");
    std::fs::create_dir_all(&models_dir)
        .map_err(|e| format!("Gagal membuat folder models Piper: {e}"))?;
    let path_str = models_dir.to_string_lossy().to_string();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("explorer.exe")
            .arg(&path_str)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Gagal membuka folder models: {e}"))?;
    }
    Ok(path_str)
}

/// Zero-CORS HTTP POST proxy for custom/cloned TTS APIs (VoiceStudio, ElevenLabs, Fish Audio, XTTS-v2, F5-TTS, GPT-SoVITS).
#[tauri::command]
async fn tts_proxy_http(
    url: String,
    headers: std::collections::HashMap<String, String>,
    body: String,
) -> Result<tauri::ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .new_agent();
        let mut req = agent.post(&url);
        for (k, v) in &headers {
            req = req.header(k.as_str(), v.as_str());
        }
        let mut resp = req
            .send(body.as_bytes())
            .map_err(|e| format!("Gagal terhubung ke server TTS ({url}): {e}"))?;
        let status = resp.status().as_u16();
        let data = resp
            .body_mut()
            .read_to_vec()
            .map_err(|e| format!("Gagal membaca audio dari server TTS: {e}"))?;
        if status >= 400 {
            let err_text = String::from_utf8_lossy(&data);
            return Err(if err_text.trim().is_empty() {
                format!("Server TTS merespons HTTP {status}")
            } else {
                format!("HTTP {status}: {}", err_text.chars().take(240).collect::<String>())
            });
        }
        if data.is_empty() {
            return Err("Server TTS mengembalikan audio kosong.".to_string());
        }
        Ok(data)
    })
    .await
    .map_err(|e| format!("TTS proxy task error: {e}"))??;

    Ok(tauri::ipc::Response::new(bytes))
}

/// Reads a local reference voice sample (`.wav`/`.mp3`) as base64 for zero-shot local voice cloning servers.
#[tauri::command]
fn read_audio_sample_base64(path: String) -> Result<String, String> {
    use base64::Engine;
    let p = std::path::PathBuf::from(path.trim());
    if !p.exists() {
        return Err("File sampel suara referensi tidak ditemukan.".to_string());
    }
    let data = std::fs::read(&p).map_err(|e| format!("Gagal membaca sampel suara: {e}"))?;
    if data.len() > 15 * 1024 * 1024 {
        return Err("Ukuran sampel suara maksimal 15 MB (disarankan klip 5–15 detik).".to_string());
    }
    Ok(base64::engine::general_purpose::STANDARD.encode(data))
}

/// Lists all locally downloaded Piper `.onnx` neural voice models in `%LOCALAPPDATA%\ai-agent-3d\piper\models\`.
#[tauri::command]
fn list_piper_models() -> Vec<String> {
    let Some(base) = piper_base_dir() else {
        return Vec::new();
    };
    let models_dir = base.join("models");
    let Ok(entries) = std::fs::read_dir(&models_dir) else {
        return Vec::new();
    };
    let mut ids: Vec<String> = entries
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            let is_onnx = p
                .extension()
                .and_then(|x| x.to_str())
                .map(|x| x.eq_ignore_ascii_case("onnx"))
                .unwrap_or(false);
            if is_onnx {
                p.file_stem().and_then(|s| s.to_str()).map(|s| s.to_string())
            } else {
                None
            }
        })
        .collect();
    ids.sort();
    ids
}

fn spawn_piper_worker(model_id: Option<&str>) -> Result<PiperWorker, String> {
    use std::process::{Command, Stdio};
    let (exe, exe_dir, model, resolved_id) = resolve_piper_paths(model_id)
        .ok_or_else(|| "Piper TTS lokal belum terpasang di %LOCALAPPDATA%\\ai-agent-3d\\piper.".to_string())?;
    let mut cmd = Command::new(&exe);
    cmd.arg("--model")
        .arg(&model)
        .arg("--json-input")
        .current_dir(&exe_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Gagal menjalankan piper.exe: {e}"))?;
    let stdin = child.stdin.take().ok_or("Gagal membuka stdin piper.exe")?;
    let stdout = std::io::BufReader::new(child.stdout.take().ok_or("Gagal membuka stdout piper.exe")?);
    Ok(PiperWorker {
        model_id: resolved_id,
        child,
        stdin,
        stdout,
    })
}

fn warm_piper_blocking() {
    let mut guard = match piper_pool().lock() {
        Ok(g) => g,
        Err(_) => return,
    };
    if guard.is_some() {
        return;
    }
    if let Ok(worker) = spawn_piper_worker(None) {
        *guard = Some(worker);
    }
}

pub(crate) fn shutdown_piper_worker() {
    if let Ok(mut guard) = piper_pool().lock() {
        if let Some(mut worker) = guard.take() {
            drop(worker.stdin);
            let _ = worker.child.kill();
            let _ = worker.child.wait();
        }
    }
}

/// Synthesizes instant offline neural speech (WAV, ~140ms warm) via persistent local Piper worker with multi-model switching.
#[tauri::command]
async fn synthesize_piper_tts(
    text: String,
    rate: f32,
    model_id: Option<String>,
    noise_scale: Option<f32>,
    noise_w: Option<f32>,
) -> Result<tauri::ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        use std::io::{BufRead, Write};
        use std::sync::atomic::{AtomicU64, Ordering as AtomicOrd};
        static REQ_SEQ: AtomicU64 = AtomicU64::new(1);

        let clean_text = text.replace(['\r', '\n'], " ").trim().to_string();
        if clean_text.is_empty() {
            return Ok(Vec::new());
        }

        let (_, _, _, target_model_id) = resolve_piper_paths(model_id.as_deref())
            .ok_or_else(|| "Model Piper lokal tidak ditemukan.".to_string())?;

        let seq = REQ_SEQ.fetch_add(1, AtomicOrd::Relaxed);
        let out_path = std::env::temp_dir().join(format!(
            "ai_agent_piper_{}_{}.wav",
            std::process::id(),
            seq
        ));
        let out_str = out_path.to_string_lossy().to_string();
        let length_scale = (1.0 / rate.clamp(0.5, 2.0)) as f64;
        let ns = noise_scale.unwrap_or(0.667).clamp(0.2, 1.2) as f64;
        let nw = noise_w.unwrap_or(0.8).clamp(0.2, 1.2) as f64;
        let payload = serde_json::json!({
            "text": clean_text,
            "output_file": out_str,
            "length_scale": length_scale,
            "noise_scale": ns,
            "noise_w": nw
        })
        .to_string();

        let mut guard = piper_pool()
            .lock()
            .map_err(|_| "Piper pool mutex poisoned".to_string())?;

        if let Some(existing) = guard.as_ref() {
            if existing.model_id != target_model_id {
                if let Some(mut old) = guard.take() {
                    drop(old.stdin);
                    let _ = old.child.kill();
                    let _ = old.child.wait();
                }
            }
        }

        for attempt in 0..2 {
            if guard.is_none() {
                *guard = Some(spawn_piper_worker(Some(&target_model_id))?);
            }
            let worker = guard.as_mut().unwrap();
            let write_ok = writeln!(worker.stdin, "{}", payload).is_ok()
                && worker.stdin.flush().is_ok();
            let mut line = String::new();
            let read_ok = write_ok && worker.stdout.read_line(&mut line).map(|n| n > 0).unwrap_or(false);

            if read_ok && out_path.exists() {
                let wav = std::fs::read(&out_path)
                    .map_err(|e| format!("Gagal membaca WAV Piper: {e}"))?;
                let _ = std::fs::remove_file(&out_path);
                if !wav.is_empty() {
                    return Ok(wav);
                }
            }

            if let Some(mut broken) = guard.take() {
                let _ = broken.child.kill();
                let _ = broken.child.wait();
            }
            let _ = std::fs::remove_file(&out_path);
            if attempt == 1 {
                return Err("Piper TTS lokal gagal menghasilkan audio.".to_string());
            }
        }
        Err("Piper TTS lokal tidak tersedia.".to_string())
    })
    .await
    .map_err(|e| format!("Piper TTS task error: {e}"))??;

    Ok(tauri::ipc::Response::new(bytes))
}

/// Synthesizes natural neural speech (MP3) via Microsoft Edge Read Aloud, reusing the pre-warmed WebSocket.
#[tauri::command]
async fn synthesize_edge_tts(
    text: String,
    voice_name: String,
    rate: f32,
    pitch: Option<i32>,
) -> Result<tauri::ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let rate_pct = ((rate - 1.0) * 100.0).round().clamp(-50.0, 100.0) as i32;
        let config = msedge_tts::tts::SpeechConfig {
            voice_name,
            audio_format: "audio-24khz-48kbitrate-mono-mp3".to_string(),
            pitch: pitch.unwrap_or(0).clamp(-20, 20),
            rate: rate_pct,
            volume: 0,
        };

        // Take pre-warmed client if fresh (<40s), otherwise connect fresh
        let cached = edge_tts_pool().lock().ok().and_then(|mut g| {
            g.take()
                .filter(|(_, ts)| ts.elapsed() < Duration::from_secs(40))
                .map(|(c, _)| c)
        });

        let mut client = match cached {
            Some(c) => c,
            None => msedge_tts::tts::client::connect()
                .map_err(|e| format!("Edge Neural TTS connect gagal: {e}"))?,
        };

        // Synthesize on warm client; if server closed idle socket, reconnect once cleanly
        let audio = match client.synthesize(&text, &config) {
            Ok(a) => a,
            Err(_) => {
                client = msedge_tts::tts::client::connect()
                    .map_err(|e| format!("Edge Neural TTS reconnect gagal: {e}"))?;
                client
                    .synthesize(&text, &config)
                    .map_err(|e| format!("Edge Neural TTS sintesis gagal: {e}"))?
            }
        };

        // Return live client to pool for instant next sentence
        if let Ok(mut g) = edge_tts_pool().lock() {
            *g = Some((client, Instant::now()));
        }

        Ok(audio.audio_bytes)
    })
    .await
    .map_err(|e| format!("Edge Neural TTS task error: {e}"))??;

    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(desktop)]
fn acquire_single_instance_lock() -> bool {
    match std::net::TcpListener::bind("127.0.0.1:47391") {
        Ok(listener) => {
            std::mem::forget(listener);
            true
        }
        Err(_) => false,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(desktop)]
    if !acquire_single_instance_lock() {
        return;
    }

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(OverlayState::default())
        .invoke_handler(tauri::generate_handler![
            set_interactive_regions,
            set_dragging_state,
            set_avatar_pixel_hit,
            set_auto_hide_fullscreen,
            resize_overlay,
            get_cursor_position,
            read_vrm_file,
            read_vrma_file,
            synthesize_piper_tts,
            list_piper_models,
            import_piper_model,
            open_piper_models_dir,
            tts_proxy_http,
            read_audio_sample_base64,
            synthesize_edge_tts,
            warm_edge_tts,
            ollama_proxy_json,
            ollama_proxy_chat_stream,
            list_local_gguf_models,
            download_gguf_model,
            delete_gguf_model,
            start_local_llama_server,
            capture_screen_base64,
            media_control,
            open_app,
            open_path,
            open_url,
            get_auto_start,
            set_auto_start,
            get_system_status,
            lock_screen,
            load_config,
            save_config,
            load_memory,
            save_memory,
            exit_app
        ])
        .setup(|app| {
            #[cfg(desktop)]
            {
                setup_system_tray(app.handle())?;

                if let Some(window) = app.get_webview_window("main") {
                    position_bottom_right(&window);
                    let _ = window.set_ignore_cursor_events(true);
                }

                spawn_cursor_poller(app.handle().clone());
                spawn_active_window_watcher(app.handle().clone());
                spawn_global_hotkey_listener(app.handle().clone());
                // Auto-start Ollama & pre-warm local Piper neural TTS worker silently in background
                thread::spawn(|| {
                    ensure_ollama_running_blocking();
                });
                thread::spawn(|| {
                    warm_piper_blocking();
                });
            }
            #[cfg(not(desktop))]
            {
                let _ = app;
            }
            Ok(())
        });

    #[cfg(desktop)]
    let builder = builder.on_window_event(|window, event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            let state = window.state::<OverlayState>();
            if !state.allow_exit.load(Ordering::SeqCst) {
                api.prevent_close();
                state.manually_hidden.store(true, Ordering::SeqCst);
                let _ = window.hide();
            }
        }
    });

    builder
        .run(tauri::generate_context!())
        .expect("error while running ai-agent-3d");
}
