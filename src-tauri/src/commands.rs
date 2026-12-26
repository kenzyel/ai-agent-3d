use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};
#[cfg(desktop)]
use tauri::{PhysicalPosition, PhysicalSize};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InteractiveRegion {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

pub struct OverlayState {
    pub regions: Mutex<Vec<InteractiveRegion>>,
    pub dragging: AtomicBool,
    pub avatar_pixel_hit: AtomicBool,
    pub allow_exit: AtomicBool,
    pub auto_hide_fullscreen: AtomicBool,
    pub manually_hidden: AtomicBool,
}

impl Default for OverlayState {
    fn default() -> Self {
        Self {
            regions: Mutex::new(Vec::new()),
            dragging: AtomicBool::new(false),
            avatar_pixel_hit: AtomicBool::new(false),
            allow_exit: AtomicBool::new(false),
            auto_hide_fullscreen: AtomicBool::new(true),
            manually_hidden: AtomicBool::new(false),
        }
    }
}

/// Updates pixel-perfect hit state for the 3D avatar silhouette (transparent pixels stay click-through on desktop).
#[tauri::command]
pub fn set_avatar_pixel_hit(app: AppHandle, state: State<'_, OverlayState>, hit: bool) {
    state.avatar_pixel_hit.store(hit, Ordering::SeqCst);
    #[cfg(desktop)]
    if hit {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.set_ignore_cursor_events(false);
        }
    }
    #[cfg(not(desktop))]
    let _ = app;
}

/// Enables or disables automatic hiding when another Windows app enters fullscreen.
#[tauri::command]
pub fn set_auto_hide_fullscreen(enabled: bool, state: State<'_, OverlayState>) {
    state.auto_hide_fullscreen.store(enabled, Ordering::SeqCst);
}

/// Atomically resizes & repositions the overlay on desktop so the avatar stays pixel-locked on screen.
#[tauri::command]
pub fn resize_overlay(
    app: AppHandle,
    width: u32,
    height: u32,
    anchor_x: Option<String>,
    anchor_y: Option<String>,
) -> Result<(), String> {
    #[cfg(not(desktop))]
    {
        let _ = (app, width, height, anchor_x, anchor_y);
        return Ok(());
    }
    #[cfg(desktop)]
    {
    let clamped_w = width.clamp(160, 1280);
    let clamped_h = height.clamp(180, 1080);
    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };

    let scale = window.scale_factor().unwrap_or(1.0);
    let old_pos = window
        .outer_position()
        .map_err(|e| format!("outer_position error: {}", e))?;
    let old_size = window
        .outer_size()
        .map_err(|e| format!("outer_size error: {}", e))?;

    let new_phys_w = (clamped_w as f64 * scale).round() as u32;
    let new_phys_h = (clamped_h as f64 * scale).round() as u32;
    if new_phys_w == old_size.width && new_phys_h == old_size.height {
        return Ok(());
    }

    let delta_x = new_phys_w as i32 - old_size.width as i32;
    let delta_y = new_phys_h as i32 - old_size.height as i32;

    let ax = anchor_x.as_deref().unwrap_or("right");
    let ay = anchor_y.as_deref().unwrap_or("bottom");

    let mut new_x = match ax {
        "left" => old_pos.x,
        "center" => old_pos.x - delta_x / 2,
        _ => old_pos.x - delta_x,
    };

    let mut new_y = match ay {
        "top" => old_pos.y,
        "center" => old_pos.y - delta_y / 2,
        _ => old_pos.y - delta_y,
    };

    // Keep the entire window strictly inside the active monitor bounds so buttons never go off-screen
    if let Ok(Some(monitor)) = window.current_monitor().or_else(|_| window.primary_monitor()) {
        let m_pos = monitor.position();
        let m_size = monitor.size();
        let max_x = m_pos.x + (m_size.width as i32 - new_phys_w as i32).max(0);
        let max_y = m_pos.y + (m_size.height as i32 - new_phys_h as i32).max(0);
        new_x = new_x.clamp(m_pos.x, max_x);
        new_y = new_y.clamp(m_pos.y, max_y);
    } else {
        new_x = new_x.max(0);
        new_y = new_y.max(0);
    }

    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_NOZORDER,
        };
        if let Ok(hwnd) = window.hwnd() {
            unsafe {
                SetWindowPos(
                    hwnd.0 as _,
                    std::ptr::null_mut(),
                    new_x,
                    new_y,
                    new_phys_w as i32,
                    new_phys_h as i32,
                    SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
                );
            }
            return Ok(());
        }
    }

    let _ = window.set_size(PhysicalSize::new(new_phys_w, new_phys_h));
    let _ = window.set_position(PhysicalPosition::new(new_x, new_y));
    Ok(())
    }
}

/// Frontend calls this whenever interactive UI bounds (avatar canvas hit-area, HUD, chat bubble, modal) change.
#[tauri::command]
pub fn set_interactive_regions(
    regions: Vec<InteractiveRegion>,
    state: State<'_, OverlayState>,
) -> Result<(), String> {
    let mut guard = state
        .regions
        .lock()
        .map_err(|_| "Failed to lock interactive regions".to_string())?;
    *guard = regions;
    Ok(())
}

/// Temporarily disables click-through toggling while the user is actively dragging the overlay.
#[tauri::command]
pub fn set_dragging_state(dragging: bool, state: State<'_, OverlayState>) {
    state.dragging.store(dragging, Ordering::SeqCst);
}

/// Reads a local `.vrm` file as raw binary bytes so Three.js can parse it without CORS/asset-scope issues.
#[tauri::command]
pub fn read_vrm_file(path: String) -> Result<tauri::ipc::Response, String> {
    let file_path = PathBuf::from(&path);
    let ext = file_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());

    if ext.as_deref() != Some("vrm") {
        return Err("Hanya file dengan ekstensi .vrm yang didukung.".to_string());
    }

    let bytes = fs::read(&file_path)
        .map_err(|err| format!("Gagal membaca file VRM ({}): {}", path, err))?;

    Ok(tauri::ipc::Response::new(bytes))
}

/// Reads a local `.vrma` animation file as raw binary bytes for VRMAnimationLoaderPlugin.
#[tauri::command]
pub fn read_vrma_file(path: String) -> Result<tauri::ipc::Response, String> {
    let file_path = PathBuf::from(&path);
    let ext = file_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());

    if ext.as_deref() != Some("vrma") {
        return Err("Hanya file dengan ekstensi .vrma yang didukung.".to_string());
    }

    let bytes = fs::read(&file_path)
        .map_err(|err| format!("Gagal membaca file VRMA ({}): {}", path, err))?;

    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(windows)]
fn find_shortcut_in_dir(dir: &std::path::Path, needle: &str, depth: u8) -> Option<PathBuf> {
    if depth == 0 || !dir.exists() {
        return None;
    }
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_shortcut_in_dir(&path, needle, depth - 1) {
                return Some(found);
            }
        } else if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
            if ext.eq_ignore_ascii_case("lnk") {
                if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                    if stem.to_ascii_lowercase().contains(needle) {
                        return Some(path);
                    }
                }
            }
        }
    }
    None
}

/// Opens a Windows application (supports Store/UWP apps like WhatsApp & Spotify, Start Menu shortcuts, and PATH executables) without popup errors.
#[tauri::command]
pub fn open_app(app_name: String) -> Result<String, String> {
    let trimmed = app_name.trim();
    if trimmed.is_empty() {
        return Err("Nama aplikasi tidak boleh kosong.".to_string());
    }
    if trimmed.contains('&') || trimmed.contains('|') || trimmed.contains(';') || trimmed.contains('\n') {
        return Err("Nama aplikasi mengandung karakter perintah yang tidak diizinkan.".to_string());
    }

    #[cfg(windows)]
    {
        let lower = trimmed.to_ascii_lowercase();
        let launch_target = |target: &str| -> Result<(), String> {
            let mut cmd = Command::new("cmd");
            cmd.args(["/C", "start", "", target])
                .creation_flags(CREATE_NO_WINDOW);
            cmd.spawn()
                .map(|_| ())
                .map_err(|err| format!("Gagal membuka aplikasi '{}': {}", trimmed, err))
        };

        // 1. Direct known Windows UWP protocols & common aliases
        let protocol_or_alias: Option<&str> = match lower.as_str() {
            "whatsapp" | "wa" => Some("whatsapp:"),
            "spotify" => Some("spotify:"),
            "telegram" | "tg" => Some("tg:"),
            "settings" | "pengaturan" | "windows settings" => Some("ms-settings:"),
            "store" | "microsoft store" => Some("ms-windows-store:"),
            "calculator" | "kalkulator" | "calc" => Some("calc.exe"),
            "camera" | "kamera" => Some("microsoft.windows.camera:"),
            "clock" | "jam" | "alarm" => Some("ms-clock:"),
            "notepad" => Some("notepad.exe"),
            "paint" | "mspaint" => Some("mspaint.exe"),
            "explorer" | "file explorer" => Some("explorer.exe"),
            "vscode" | "vs code" | "visual studio code" => Some("code"),
            "chrome" | "google chrome" => Some("chrome"),
            "edge" | "microsoft edge" => Some("msedge"),
            "word" | "microsoft word" => Some("winword"),
            "excel" | "microsoft excel" => Some("excel"),
            "powerpoint" | "microsoft powerpoint" => Some("powerpnt"),
            _ => None,
        };

        if let Some(alias) = protocol_or_alias {
            launch_target(alias)?;
            return Ok(format!("Berhasil membuka aplikasi '{}'.", trimmed));
        }

        // 2. Search Start Menu & Desktop `.lnk` shortcuts
        let mut search_roots: Vec<PathBuf> = Vec::new();
        if let Ok(appdata) = std::env::var("APPDATA") {
            search_roots.push(PathBuf::from(format!(
                "{}\\Microsoft\\Windows\\Start Menu\\Programs",
                appdata
            )));
        }
        search_roots.push(PathBuf::from(
            r"C:\ProgramData\Microsoft\Windows\Start Menu\Programs",
        ));
        if let Ok(profile) = std::env::var("USERPROFILE") {
            search_roots.push(PathBuf::from(format!("{}\\Desktop", profile)));
        }
        for root in &search_roots {
            if let Some(lnk) = find_shortcut_in_dir(root, &lower, 3) {
                if let Some(lnk_str) = lnk.to_str() {
                    launch_target(lnk_str)?;
                    return Ok(format!("Berhasil membuka aplikasi '{}'.", trimmed));
                }
            }
        }

        // 3. Resolve Microsoft Store / UWP AppID via silent PowerShell `Get-StartApps`
        let safe_ps_needle = lower.replace('\'', "''");
        let ps_script = format!(
            "(Get-StartApps | Where-Object {{ $_.Name -like '*{}*' }} | Select-Object -First 1).AppID",
            safe_ps_needle
        );
        if let Ok(out) = Command::new("powershell")
            .args(["-NoProfile", "-Command", &ps_script])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            let app_id = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !app_id.is_empty() {
                let mut cmd = Command::new("explorer.exe");
                cmd.arg(format!("shell:AppsFolder\\{}", app_id))
                    .creation_flags(CREATE_NO_WINDOW);
                cmd.spawn()
                    .map_err(|err| format!("Gagal membuka aplikasi '{}': {}", trimmed, err))?;
                return Ok(format!("Berhasil membuka aplikasi '{}'.", trimmed));
            }
        }

        // 4. Verify executable exists on PATH via `where` before launching (prevents Windows modal error dialog!)
        let exists_on_path = Command::new("where")
            .arg(trimmed)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);

        if exists_on_path || PathBuf::from(trimmed).exists() {
            launch_target(trimmed)?;
            return Ok(format!("Berhasil membuka aplikasi '{}'.", trimmed));
        }

        return Err(format!(
            "Aplikasi '{}' tidak ditemukan di Windows. Pastikan sudah terpasang.",
            trimmed
        ));
    }

    #[cfg(not(windows))]
    {
        Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|err| format!("Gagal membuka aplikasi '{}': {}", trimmed, err))?;
        Ok(format!("Berhasil membuka aplikasi '{}'.", trimmed))
    }
}

/// Opens an HTTP/HTTPS URL in the user's default browser without flashing a CMD window.
#[tauri::command]
pub fn open_url(url: String) -> Result<String, String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
        return Err("URL harus diawali dengan http:// atau https://.".to_string());
    }
    if trimmed.contains('"') || trimmed.contains('\n') || trimmed.contains('\r') {
        return Err("URL mengandung karakter tidak valid.".to_string());
    }

    #[cfg(windows)]
    {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "start", "", trimmed])
            .creation_flags(CREATE_NO_WINDOW);

        cmd.spawn()
            .map_err(|err| format!("Gagal membuka URL '{}': {}", trimmed, err))?;
    }

    #[cfg(not(windows))]
    {
        Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|err| format!("Gagal membuka URL '{}': {}", trimmed, err))?;
    }

    Ok(format!("Berhasil membuka tautan {}.", trimmed))
}

fn config_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|err| format!("Gagal mendapatkan direktori config: {}", err))?;
    fs::create_dir_all(&dir)
        .map_err(|err| format!("Gagal membuat direktori config: {}", err))?;
    Ok(dir.join("agent-config.json"))
}

/// Loads persisted JSON agent profile from app config dir (returns empty string if not created yet).
#[tauri::command]
pub fn load_config(app: AppHandle) -> Result<String, String> {
    let path = config_file_path(&app)?;
    if !path.exists() {
        return Ok(String::new());
    }
    fs::read_to_string(&path)
        .map_err(|err| format!("Gagal membaca config: {}", err))
}

/// Saves JSON agent profile to app config dir.
#[tauri::command]
pub fn save_config(app: AppHandle, content: String) -> Result<(), String> {
    let path = config_file_path(&app)?;
    fs::write(&path, content)
        .map_err(|err| format!("Gagal menyimpan config: {}", err))
}

fn memory_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|err| format!("Gagal mendapatkan direktori memori: {}", err))?;
    fs::create_dir_all(&dir)
        .map_err(|err| format!("Gagal membuat direktori memori: {}", err))?;
    Ok(dir.join("agent-memory.json"))
}

/// Loads persisted long-term memory & chat history JSON.
#[tauri::command]
pub fn load_memory(app: AppHandle) -> Result<String, String> {
    let path = memory_file_path(&app)?;
    if !path.exists() {
        return Ok(String::new());
    }
    fs::read_to_string(&path).map_err(|err| format!("Gagal membaca memori: {}", err))
}

/// Saves long-term memory & chat history JSON.
#[tauri::command]
pub fn save_memory(app: AppHandle, content: String) -> Result<(), String> {
    let path = memory_file_path(&app)?;
    fs::write(&path, content).map_err(|err| format!("Gagal menyimpan memori: {}", err))
}

/// Controls Windows system volume or media playback via Win32 virtual media keys.
#[tauri::command]
pub fn media_control(action: String) -> Result<String, String> {
    let act = action.trim().to_ascii_lowercase();
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
            keybd_event, KEYEVENTF_KEYUP, VK_MEDIA_NEXT_TRACK, VK_MEDIA_PLAY_PAUSE,
            VK_MEDIA_PREV_TRACK, VK_VOLUME_DOWN, VK_VOLUME_MUTE, VK_VOLUME_UP,
        };

        let (vk, repeats, label): (u8, usize, &str) = match act.as_str() {
            "volume_up" | "up" => (VK_VOLUME_UP as u8, 5, "Menaikkan volume (+10%)."),
            "volume_down" | "down" => (VK_VOLUME_DOWN as u8, 5, "Menurunkan volume (-10%)."),
            "mute" | "volume_mute" | "unmute" => {
                (VK_VOLUME_MUTE as u8, 1, "Mengubah status mute/unmute audio.")
            }
            "play_pause" | "play" | "pause" => {
                (VK_MEDIA_PLAY_PAUSE as u8, 1, "Menjalankan Play/Pause media.")
            }
            "next" | "next_track" => (VK_MEDIA_NEXT_TRACK as u8, 1, "Melompat ke lagu berikutnya."),
            "prev" | "prev_track" | "previous" => {
                (VK_MEDIA_PREV_TRACK as u8, 1, "Kembali ke lagu sebelumnya.")
            }
            _ => {
                return Err(format!(
                    "Aksi media '{}' tidak dikenal. Gunakan: volume_up, volume_down, mute, play_pause, next, prev.",
                    action
                ))
            }
        };

        // SAFETY: Standard Win32 virtual key press/release for hardware media/volume keys.
        unsafe {
            for _ in 0..repeats {
                keybd_event(vk, 0, 0, 0);
                keybd_event(vk, 0, KEYEVENTF_KEYUP, 0);
            }
        }
        return Ok(label.to_string());
    }
    #[cfg(not(windows))]
    {
        let _ = act;
        Err("Kontrol media hanya didukung di Windows.".to_string())
    }
}

/// Opens a local folder or file (supports friendly names like `downloads`, `desktop`, `documents`, `pictures`, `videos`).
#[tauri::command]
pub fn open_path(target: String) -> Result<String, String> {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return Err("Path folder/file tidak boleh kosong.".to_string());
    }
    if trimmed.contains('&') || trimmed.contains('|') || trimmed.contains(';') || trimmed.contains('\n') {
        return Err("Path mengandung karakter perintah yang tidak diizinkan.".to_string());
    }

    let user_profile = std::env::var("USERPROFILE").unwrap_or_default();
    let resolved = match trimmed.to_ascii_lowercase().as_str() {
        "desktop" => format!("{}\\Desktop", user_profile),
        "downloads" | "download" | "unduhan" => format!("{}\\Downloads", user_profile),
        "documents" | "document" | "dokumen" => {
            let onedrive_doc = format!("{}\\OneDrive\\Dokumen", user_profile);
            if PathBuf::from(&onedrive_doc).exists() {
                onedrive_doc
            } else {
                format!("{}\\Documents", user_profile)
            }
        }
        "pictures" | "picture" | "gambar" => format!("{}\\Pictures", user_profile),
        "videos" | "video" => format!("{}\\Videos", user_profile),
        "music" | "musik" => format!("{}\\Music", user_profile),
        _ => trimmed.to_string(),
    };

    if !PathBuf::from(&resolved).exists() {
        return Err(format!("Folder atau file '{}' tidak ditemukan.", resolved));
    }

    #[cfg(windows)]
    {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "start", "", &resolved])
            .creation_flags(CREATE_NO_WINDOW);
        cmd.spawn()
            .map_err(|err| format!("Gagal membuka '{}': {}", resolved, err))?;
    }

    Ok(format!("Berhasil membuka '{}'.", resolved))
}

/// Captures the primary Windows desktop screen via GDI, resizes to <=1024px wide JPEG, and returns base64.
#[tauri::command]
pub fn capture_screen_base64() -> Result<String, String> {
    #[cfg(windows)]
    {
        use base64::Engine;
        use image::imageops::FilterType;
        use image::{DynamicImage, ImageBuffer, Rgb};
        use std::io::Cursor;
        use windows_sys::Win32::Graphics::Gdi::{
            BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
            GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
            DIB_RGB_COLORS, SRCCOPY,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN,
        };

        let (width, height, bgra) = unsafe {
            let w = GetSystemMetrics(SM_CXSCREEN);
            let h = GetSystemMetrics(SM_CYSCREEN);
            if w <= 0 || h <= 0 {
                return Err("Gagal membaca resolusi layar.".to_string());
            }

            let screen_dc = GetDC(std::ptr::null_mut());
            if screen_dc.is_null() {
                return Err("Gagal mengambil DC layar.".to_string());
            }
            let mem_dc = CreateCompatibleDC(screen_dc);
            let bmp = CreateCompatibleBitmap(screen_dc, w, h);
            let old_obj = SelectObject(mem_dc, bmp);

            let ok = BitBlt(mem_dc, 0, 0, w, h, screen_dc, 0, 0, SRCCOPY);
            let mut buf = vec![0u8; (w * h * 4) as usize];

            if ok != 0 {
                let mut bmi: BITMAPINFO = std::mem::zeroed();
                bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
                bmi.bmiHeader.biWidth = w;
                bmi.bmiHeader.biHeight = -h; // top-down DIB
                bmi.bmiHeader.biPlanes = 1;
                bmi.bmiHeader.biBitCount = 32;
                bmi.bmiHeader.biCompression = BI_RGB;

                GetDIBits(
                    mem_dc,
                    bmp,
                    0,
                    h as u32,
                    buf.as_mut_ptr() as *mut core::ffi::c_void,
                    &mut bmi,
                    DIB_RGB_COLORS,
                );
            }

            SelectObject(mem_dc, old_obj);
            DeleteObject(bmp);
            DeleteDC(mem_dc);
            ReleaseDC(std::ptr::null_mut(), screen_dc);

            if ok == 0 {
                return Err("Gagal menangkap gambar layar (BitBlt).".to_string());
            }
            (w as u32, h as u32, buf)
        };

        let mut rgb_bytes = Vec::with_capacity((width * height * 3) as usize);
        for chunk in bgra.chunks_exact(4) {
            rgb_bytes.push(chunk[2]); // R
            rgb_bytes.push(chunk[1]); // G
            rgb_bytes.push(chunk[0]); // B
        }

        let img_buf: ImageBuffer<Rgb<u8>, Vec<u8>> =
            ImageBuffer::from_raw(width, height, rgb_bytes)
                .ok_or_else(|| "Gagal membangun buffer gambar layar.".to_string())?;
        let mut dyn_img = DynamicImage::ImageRgb8(img_buf);

        if width > 1024 {
            let new_h = ((height as f64) * (1024.0 / width as f64)).round() as u32;
            dyn_img = dyn_img.resize(1024, new_h.max(1), FilterType::Triangle);
        }

        let mut jpeg_out = Cursor::new(Vec::new());
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg_out, 75);
        encoder
            .encode_image(&dyn_img)
            .map_err(|e| format!("Gagal mengompresi screenshot JPEG: {e}"))?;

        let b64 = base64::engine::general_purpose::STANDARD.encode(jpeg_out.into_inner());
        Ok(b64)
    }

    #[cfg(not(windows))]
    {
        Err("Screen capture hanya didukung di Windows.".to_string())
    }
}

/// Returns the current global Windows cursor coordinates `(x, y)` for VRM lookAt tracking.
#[tauri::command]
pub fn get_cursor_position() -> (i32, i32) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::POINT;
        use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

        let mut pt = POINT { x: 0, y: 0 };
        // SAFETY: `pt` is a valid mutable pointer to a Win32 POINT struct.
        let ok = unsafe { GetCursorPos(&mut pt) };
        if ok != 0 {
            return (pt.x, pt.y);
        }
    }
    (0, 0)
}

/// Checks whether Windows Startup auto-launch (`HKCU\...\Run\AI Agent 3D`) is enabled.
#[tauri::command]
pub fn get_auto_start() -> bool {
    #[cfg(windows)]
    {
        Command::new("reg")
            .args([
                "query",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                "/v",
                "AI Agent 3D",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Enables or disables automatic launch with Windows (`HKCU\...\Run\AI Agent 3D`).
#[tauri::command]
pub fn set_auto_start(enabled: bool) -> Result<bool, String> {
    #[cfg(windows)]
    {
        if enabled {
            let exe_path = std::env::current_exe()
                .map_err(|e| format!("Gagal mendapatkan path aplikasi: {e}"))?;
            let exe_str = format!("\"{}\"", exe_path.to_string_lossy());
            let out = Command::new("reg")
                .args([
                    "add",
                    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                    "/v",
                    "AI Agent 3D",
                    "/t",
                    "REG_SZ",
                    "/d",
                    &exe_str,
                    "/f",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map_err(|e| format!("Gagal mengaktifkan Auto-Start: {e}"))?;
            if !out.status.success() {
                return Err("Gagal menulis registry Auto-Start Windows.".to_string());
            }
            Ok(true)
        } else {
            let _ = Command::new("reg")
                .args([
                    "delete",
                    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                    "/v",
                    "AI Agent 3D",
                    "/f",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
            Ok(false)
        }
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Err("Auto-Start hanya didukung di Windows.".to_string())
    }
}

/// Returns real-time laptop battery, RAM, and CPU usage summary for AI diagnostics.
#[tauri::command]
pub fn get_system_status() -> Result<String, String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
        use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

        let mut parts: Vec<String> = Vec::new();

        unsafe {
            let mut power: SYSTEM_POWER_STATUS = std::mem::zeroed();
            if GetSystemPowerStatus(&mut power) != 0 {
                let pct = power.BatteryLifePercent;
                let charging = power.ACLineStatus == 1;
                if pct <= 100 {
                    parts.push(format!(
                        "Baterai: {}% ({})",
                        pct,
                        if charging { "sedang dicas" } else { "pakai baterai" }
                    ));
                } else {
                    parts.push("Daya: terhubung listrik (tanpa baterai)".to_string());
                }
            }

            let mut mem: MEMORYSTATUSEX = std::mem::zeroed();
            mem.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
            if GlobalMemoryStatusEx(&mut mem) != 0 {
                let total_gb = (mem.ullTotalPhys as f64) / (1024.0 * 1024.0 * 1024.0);
                let avail_gb = (mem.ullAvailPhys as f64) / (1024.0 * 1024.0 * 1024.0);
                let used_gb = (total_gb - avail_gb).max(0.0);
                parts.push(format!(
                    "RAM: {:.1}/{:.1} GB terpakai ({}%)",
                    used_gb, total_gb, mem.dwMemoryLoad
                ));
            }
        }

        // Quick non-blocking CPU load readout via PowerShell CIM
        if let Ok(out) = Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                "(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            let cpu = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !cpu.is_empty() {
                parts.push(format!("CPU: {}%", cpu));
            }
        }

        if parts.is_empty() {
            return Err("Gagal membaca informasi sistem.".to_string());
        }
        return Ok(parts.join(" | "));
    }
    #[cfg(not(windows))]
    {
        Err("Info sistem hanya didukung di Windows.".to_string())
    }
}

/// Immediately locks the Windows workstation screen (`Win+L`).
#[tauri::command]
pub fn lock_screen() -> Result<String, String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Shutdown::LockWorkStation;
        let ok = unsafe { LockWorkStation() };
        if ok != 0 {
            return Ok("Layar Windows berhasil dikunci.".to_string());
        }
        return Err("Gagal mengunci layar Windows.".to_string());
    }
    #[cfg(not(windows))]
    {
        Err("Lock screen hanya didukung di Windows.".to_string())
    }
}

/// Fully exits the application (used by tray menu and AI tool-calling), cleaning up Piper & llama workers too.
#[tauri::command]
pub fn exit_app(app: AppHandle, state: State<'_, OverlayState>) {
    state.allow_exit.store(true, Ordering::SeqCst);
    crate::shutdown_piper_worker();
    crate::local_llm::shutdown_local_llama_server();
    app.exit(0);
}
