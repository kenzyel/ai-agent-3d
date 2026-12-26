use serde::Serialize;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalGgufModel {
    pub filename: String,
    pub size_bytes: u64,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct GgufDownloadProgress {
    filename: String,
    downloaded_bytes: u64,
    total_bytes: u64,
    percent: f64,
}

struct LlamaServerState {
    model_filename: String,
    child: Child,
}

fn llama_server_pool() -> &'static Mutex<Option<LlamaServerState>> {
    static POOL: OnceLock<Mutex<Option<LlamaServerState>>> = OnceLock::new();
    POOL.get_or_init(|| Mutex::new(None))
}

fn gguf_models_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Gagal membaca direktori app_data_dir: {e}"))?
        .join("models");
    fs::create_dir_all(&dir).map_err(|e| format!("Gagal membuat folder models: {e}"))?;
    Ok(dir)
}

/// Lists all locally downloaded `.gguf` models inside `<app_data_dir>/models/`.
#[tauri::command]
pub fn list_local_gguf_models(app: AppHandle) -> Result<Vec<LocalGgufModel>, String> {
    let dir = gguf_models_dir(&app)?;
    let entries = fs::read_dir(&dir).map_err(|e| format!("Gagal membaca folder models: {e}"))?;
    let mut models = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        let is_gguf = p
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("gguf"))
            .unwrap_or(false);
        if is_gguf {
            if let (Some(name), Ok(meta)) = (p.file_name().and_then(|n| n.to_str()), p.metadata()) {
                models.push(LocalGgufModel {
                    filename: name.to_string(),
                    size_bytes: meta.len(),
                    path: p.to_string_lossy().to_string(),
                });
            }
        }
    }
    models.sort_by(|a, b| a.filename.cmp(&b.filename));
    Ok(models)
}

/// Streams a `.gguf` model download from HuggingFace (or any HTTPS URL) to `<app_data_dir>/models/<filename>`
/// while emitting live progress events (`gguf-download-<download_id>`).
#[tauri::command]
pub async fn download_gguf_model(
    app: AppHandle,
    url: String,
    filename: String,
    download_id: String,
) -> Result<LocalGgufModel, String> {
    let safe_name = filename
        .trim()
        .replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_");
    if safe_name.is_empty() || !safe_name.to_ascii_lowercase().ends_with(".gguf") {
        return Err("Nama file harus berakhiran .gguf".to_string());
    }
    let dir = gguf_models_dir(&app)?;
    let final_path = dir.join(&safe_name);
    let temp_path = dir.join(format!("{}.part", safe_name));
    let event_name = format!("gguf-download-{}", download_id);

    tauri::async_runtime::spawn_blocking(move || -> Result<LocalGgufModel, String> {
        let agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .new_agent();
        let mut resp = agent
            .get(&url)
            .header("User-Agent", "AI-Agent-3D/0.1")
            .call()
            .map_err(|e| format!("Gagal mengunduh model: {e}"))?;

        let status = resp.status().as_u16();
        if status >= 400 {
            return Err(format!("Server model merespons HTTP {status}"));
        }

        let total_bytes: u64 = resp
            .headers()
            .get("content-length")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0);

        let mut reader = resp.body_mut().as_reader();
        let mut out_file =
            fs::File::create(&temp_path).map_err(|e| format!("Gagal membuat file sementara: {e}"))?;

        let mut buf = vec![0u8; 64 * 1024];
        let mut downloaded: u64 = 0;
        let mut last_emit_bytes: u64 = 0;

        loop {
            let n = reader
                .read(&mut buf)
                .map_err(|e| format!("Koneksi terputus saat mengunduh: {e}"))?;
            if n == 0 {
                break;
            }
            out_file
                .write_all(&buf[..n])
                .map_err(|e| format!("Gagal menulis file model: {e}"))?;
            downloaded += n as u64;

            // Emit progress every ~512 KB so WebView stays smooth
            if downloaded - last_emit_bytes >= 512 * 1024 {
                last_emit_bytes = downloaded;
                let pct = if total_bytes > 0 {
                    ((downloaded as f64 / total_bytes as f64) * 100.0).min(99.9)
                } else {
                    0.0
                };
                let _ = app.emit(
                    &event_name,
                    GgufDownloadProgress {
                        filename: safe_name.clone(),
                        downloaded_bytes: downloaded,
                        total_bytes,
                        percent: pct,
                    },
                );
            }
        }

        out_file.flush().map_err(|e| format!("Flush gagal: {e}"))?;
        drop(out_file);

        if final_path.exists() {
            let _ = fs::remove_file(&final_path);
        }
        fs::rename(&temp_path, &final_path)
            .map_err(|e| format!("Gagal menyelesaikan file model: {e}"))?;

        let _ = app.emit(
            &event_name,
            GgufDownloadProgress {
                filename: safe_name.clone(),
                downloaded_bytes: downloaded,
                total_bytes: total_bytes.max(downloaded),
                percent: 100.0,
            },
        );

        Ok(LocalGgufModel {
            filename: safe_name,
            size_bytes: downloaded,
            path: final_path.to_string_lossy().to_string(),
        })
    })
    .await
    .map_err(|e| format!("Download task error: {e}"))?
}

/// Deletes a downloaded `.gguf` model from `<app_data_dir>/models/`.
#[tauri::command]
pub fn delete_gguf_model(app: AppHandle, filename: String) -> Result<(), String> {
    let safe_name = filename.trim();
    if safe_name.is_empty() || safe_name.contains('/') || safe_name.contains('\\') || safe_name.contains("..") {
        return Err("Nama file model tidak valid.".to_string());
    }
    let dir = gguf_models_dir(&app)?;
    let path = dir.join(safe_name);
    if path.exists() {
        fs::remove_file(&path).map_err(|e| format!("Gagal menghapus model: {e}"))?;
    }
    Ok(())
}

fn find_llama_server_binary(app: &AppHandle) -> Option<PathBuf> {
    // 1. Android: bundled native executable inside app's nativeLibraryDir as `libllama_server.so`
    #[cfg(target_os = "android")]
    {
        if let Ok(native_dir) = std::env::var("AI_AGENT_NATIVE_LIB_DIR") {
            let candidate = PathBuf::from(native_dir).join("libllama_server.so");
            if candidate.exists() {
                return Some(candidate);
            }
        }
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                let candidate = dir.join("libllama_server.so");
                if candidate.exists() {
                    return Some(candidate);
                }
            }
        }
        if let Ok(data_dir) = app.path().app_data_dir() {
            let candidate = data_dir.join("bin").join("llama-server");
            if candidate.exists() {
                return Some(candidate);
            }
        }
    }

    // 2. Desktop Windows/Linux/macOS: check `%LOCALAPPDATA%\ai-agent-3d\llama\llama-server.exe` or PATH
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
            let win_bin = PathBuf::from(local_app)
                .join("ai-agent-3d")
                .join("llama")
                .join("llama-server.exe");
            if win_bin.exists() {
                return Some(win_bin);
            }
        }
        let path_bin = PathBuf::from(if cfg!(windows) { "llama-server.exe" } else { "llama-server" });
        if Command::new(&path_bin)
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok()
        {
            return Some(path_bin);
        }
    }
    None
}

/// Starts the embedded/local `llama-server` on `127.0.0.1:11435` for the chosen `.gguf` model.
#[tauri::command]
pub async fn start_local_llama_server(app: AppHandle, filename: String) -> Result<String, String> {
    let dir = gguf_models_dir(&app)?;
    let model_path = dir.join(filename.trim());
    if !model_path.exists() {
        return Err(format!("Model '{}' belum diunduh.", filename));
    }

    let bin = find_llama_server_binary(&app).ok_or_else(|| {
        "Engine llama-server lokal belum terpasang di perangkat ini. Gunakan mode Ollama atau Cloud API, atau build APK dengan binary libllama_server.so.".to_string()
    })?;

    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let mut guard = llama_server_pool()
            .lock()
            .map_err(|_| "Llama server lock error".to_string())?;

        let mut need_spawn = true;
        if let Some(existing) = guard.as_mut() {
            if existing.model_filename == filename && existing.child.try_wait().ok().flatten().is_none() {
                need_spawn = false;
            } else {
                let _ = existing.child.kill();
                let _ = existing.child.wait();
                *guard = None;
            }
        }

        if need_spawn {
            let ctx_size = if cfg!(target_os = "android") { "1536" } else { "2048" };
            let mut cmd = Command::new(&bin);
            cmd.args([
                "-m",
                &model_path.to_string_lossy(),
                "--host",
                "127.0.0.1",
                "--port",
                "11435",
                "-c",
                ctx_size,
                "-t",
                "4",
                "--no-webui",
            ])
            .stdout(Stdio::null())
            .stderr(Stdio::null());

            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                cmd.creation_flags(CREATE_NO_WINDOW);
            }

            let child = cmd
                .spawn()
                .map_err(|e| format!("Gagal menjalankan llama-server lokal: {e}"))?;

            *guard = Some(LlamaServerState {
                model_filename: filename,
                child,
            });
        }
        drop(guard);

        // Wait up to 75s for llama-server /health to return HTTP 200 (not 503 "Loading model"!)
        let health_agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(2)))
            .build()
            .new_agent();
        let addr: SocketAddr = "127.0.0.1:11435".parse().unwrap();

        for _ in 0..185 {
            thread::sleep(Duration::from_millis(400));

            // Fail fast if llama-server crashed (e.g. out of RAM on phone)
            if let Ok(mut g) = llama_server_pool().lock() {
                if let Some(st) = g.as_mut() {
                    if let Ok(Some(exit_status)) = st.child.try_wait() {
                        *g = None;
                        return Err(format!(
                            "Model lokal berhenti saat dimuat (kode {exit_status}). RAM perangkat mungkin penuh — coba model Gemma 3 1B yang lebih ringan."
                        ));
                    }
                }
            }

            if TcpStream::connect_timeout(&addr, Duration::from_millis(150)).is_ok() {
                if let Ok(resp) = health_agent.get("http://127.0.0.1:11435/health").call() {
                    if resp.status().as_u16() == 200 {
                        return Ok("http://127.0.0.1:11435".to_string());
                    }
                }
            }
        }
        Err("Model lokal membutuhkan waktu terlalu lama untuk dimuat ke RAM. Coba lagi sebentar atau pilih model Gemma 3 1B.".to_string())
    })
    .await
    .map_err(|e| format!("Llama server task error: {e}"))?
}

pub fn shutdown_local_llama_server() {
    if let Ok(mut guard) = llama_server_pool().lock() {
        if let Some(mut st) = guard.take() {
            let _ = st.child.kill();
            let _ = st.child.wait();
        }
    }
}
