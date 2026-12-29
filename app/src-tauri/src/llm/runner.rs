use lazy_static::lazy_static;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::fs::OpenOptions;
use std::io::{BufRead, BufReader};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::Emitter;
use tauri::Manager;
use tokio::sync::mpsc;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

lazy_static! {
    static ref INFERENCE_SERVER: Mutex<Option<InferenceServer>> = Mutex::new(None);
}

enum InferenceServer {
    EngineBinary {
        process: Child,
        port: u16,
        backend: EngineBackend,
        model_path: String,
        n_gpu_layers_arg: Option<String>,
        device: Option<String>,
        ctx_size: u32,
        threads: u32,
        parallel: u32,
        stability_mode: Option<String>,
        free_memory_mb: Option<u32>,
        total_memory_mb: Option<u32>,
    },
}

#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(target_os = "windows", allow(dead_code))]
enum EngineBackend {
    Vulkan,
    Metal,
    Cpu,
}

#[derive(Clone, Debug)]
struct EngineRequestMetrics {
    endpoint: String,
    http_timeout_ms: u64,
    ttfb_ms: u64,
    ttft_ms: Option<u64>,
    stream_line_count: Option<u64>,
    stream_data_events: Option<u64>,
    stream_token_events: Option<u64>,
    stream_done_received: Option<bool>,
    stream_json_parse_errors: Option<u64>,
    stream_ignored_data_events: Option<u64>,
}

#[derive(Clone, Debug)]
struct InferenceCallResult {
    text: String,
    engine: Option<EngineRequestMetrics>,
}

lazy_static! {
    static ref PERF_LOG_PATH: Mutex<Option<PathBuf>> = Mutex::new(None);
    static ref PERF_LOG_LOCK: Mutex<()> = Mutex::new(());
}

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[cfg(target_os = "windows")]
pub(super) fn hide_spawned_process_window(cmd: &mut Command) {
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(target_os = "windows"))]
pub(super) fn hide_spawned_process_window(_cmd: &mut Command) {}

#[cfg(target_os = "windows")]
pub(super) fn prepend_windows_path(cmd: &mut Command, dir: &Path) {
    let mut parts = Vec::new();
    parts.push(dir.display().to_string());
    if let Some(existing) = std::env::var_os("PATH") {
        let existing = existing.to_string_lossy().trim().to_string();
        if !existing.is_empty() {
            parts.push(existing);
        }
    }
    cmd.env("PATH", parts.join(";"));
}

#[cfg(not(target_os = "windows"))]
pub(super) fn prepend_windows_path(_cmd: &mut Command, _dir: &Path) {}

fn resolve_engine_log_path(cwd: &Path, app: Option<&tauri::AppHandle>) -> PathBuf {
    if let Some(app_handle) = app {
        if let Ok(base) = app_handle.path().app_data_dir() {
            let dir = base.join("logs");
            if std::fs::create_dir_all(&dir).is_ok() {
                return dir.join("localscribe-llama-server.log");
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(raw) = std::env::var("APPDATA") {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                let dir = PathBuf::from(trimmed)
                    .join("com.localscribe.desktop")
                    .join("logs");
                if std::fs::create_dir_all(&dir).is_ok() {
                    return dir.join("localscribe-llama-server.log");
                }
            }
        }
    }

    cwd.join("localscribe-llama-server.log")
}

#[cfg(target_os = "windows")]
fn apply_windows_safe_stdio(
    cmd: &mut Command,
    cwd: &Path,
    app: Option<&tauri::AppHandle>,
    requested_mode: &str,
) -> Result<String, String> {
    // In packaged Windows builds, inheriting stdio from a console-subsystem child can still
    // leak a visible console window. Default to file/null unless an explicit debug override is set.
    let allow_console_stdio = get_env_trimmed("LOCALSCRIBE_ALLOW_WINDOWS_CONSOLE_STDIO")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false);

    let effective_mode = if allow_console_stdio {
        requested_mode.to_string()
    } else if requested_mode.eq_ignore_ascii_case("inherit") {
        "file".to_string()
    } else {
        requested_mode.to_string()
    };

    match effective_mode.as_str() {
        "inherit" => {
            cmd.stdout(Stdio::inherit()).stderr(Stdio::inherit());
        }
        "file" => {
            let log_path = resolve_engine_log_path(cwd, app);
            match OpenOptions::new().create(true).append(true).open(&log_path) {
                Ok(f) => {
                    let f2 = f.try_clone().map_err(|e| {
                        format!("Failed to clone llama-server log handle: {}", e)
                    })?;
                    cmd.stdout(Stdio::from(f)).stderr(Stdio::from(f2));
                }
                Err(_) => {
                    cmd.stdout(Stdio::null()).stderr(Stdio::null());
                    return Ok("null".to_string());
                }
            }
        }
        _ => {
            cmd.stdout(Stdio::null()).stderr(Stdio::null());
        }
    }

    Ok(effective_mode)
}

fn now_epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn estimate_tokens_from_text(text: &str) -> u64 {
    // Intentionally cheap + stable; avoids tokenizer coupling.
    // Works well enough for relative comparisons across backends/models.
    ((text.chars().count() as u64) + 3) / 4
}

fn perf_log_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let mut guard = PERF_LOG_PATH
        .lock()
        .map_err(|e| format!("Failed to lock perf log path: {}", e))?;

    if let Some(p) = guard.as_ref() {
        return Ok(p.clone());
    }

    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app_data_dir: {}", e))?;

    let dir = base.join("logs");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create log dir: {}", e))?;

    let path = dir.join("llm_perf.jsonl");
    *guard = Some(path.clone());
    Ok(path)
}

fn append_perf_event(app: &tauri::AppHandle, event: serde_json::Value) -> Result<(), String> {
    // Guard concurrent appends to avoid interleaved lines.
    let _lock = PERF_LOG_LOCK
        .lock()
        .map_err(|e| format!("Failed to lock perf log: {}", e))?;

    let path = perf_log_path(app)?;
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("Failed to open perf log {}: {}", path.display(), e))?;

    let mut line = serde_json::to_string(&event)
        .map_err(|e| format!("Failed to serialize perf event: {}", e))?;
    line.push('\n');

    std::io::Write::write_all(&mut file, line.as_bytes())
        .map_err(|e| format!("Failed to write perf log: {}", e))?;
    Ok(())
}

fn truncate_for_log(s: &str, max_len: usize) -> String {
    if s.len() <= max_len {
        return s.to_string();
    }
    let mut out = s[..max_len].to_string();
    out.push_str("…(truncated)");
    out
}

fn get_env_trimmed(name: &str) -> Option<String> {
    std::env::var(name).ok().and_then(|v| {
        let t = v.trim().to_string();
        if t.is_empty() {
            None
        } else {
            Some(t)
        }
    })
}

fn server_snapshot() -> Result<Option<serde_json::Value>, String> {
    let guard = lock_inference_server(None, "server_snapshot")?;
    let Some(server) = guard.as_ref() else {
        return Ok(None);
    };

    let v = match server {
        InferenceServer::EngineBinary {
            port,
            backend,
            model_path,
            n_gpu_layers_arg,
            device,
            ctx_size,
            threads,
            parallel,
            stability_mode,
            free_memory_mb,
            total_memory_mb,
            ..
        } => json!({
            "kind": "engine_http",
            "backend": match backend { EngineBackend::Vulkan => "vulkan", EngineBackend::Metal => "metal", EngineBackend::Cpu => "cpu" },
            "port": port,
            "model_path": model_path,
            "n_gpu_layers_arg": n_gpu_layers_arg,
            "device": device,
            "ctx_size": ctx_size,
            "threads": threads,
            "parallel": parallel,
            "stability_mode": stability_mode,
            "free_memory_mb": free_memory_mb,
            "total_memory_mb": total_memory_mb,
        }),
    };

    Ok(Some(v))
}

fn lock_inference_server(
    app: Option<&tauri::AppHandle>,
    op: &str,
) -> Result<std::sync::MutexGuard<'static, Option<InferenceServer>>, String> {
    let lock_start = std::time::Instant::now();
    let guard = INFERENCE_SERVER
        .lock()
        .map_err(|e| format!("Failed to lock server: {}", e))?;
    let wait_ms = lock_start.elapsed().as_millis() as u64;

    if wait_ms >= 250 {
        eprintln!(
            "[LLM Runner] Inference server lock wait: op={} waited_ms={}",
            op, wait_ms
        );
        if let Some(app_handle) = app {
            let _ = append_perf_event(
                app_handle,
                json!({
                    "ts_ms": now_epoch_ms(),
                    "event": "server_lock_wait",
                    "op": op,
                    "wait_ms": wait_ms,
                }),
            );
        }
    }

    Ok(guard)
}

pub fn shutdown_inference_server(reason: &str) -> Result<(), String> {
    super::picture_reader::cancel_reader();
    let mut guard = lock_inference_server(None, reason)?;

    if let Some(server) = guard.take() {
        match server {
            InferenceServer::EngineBinary { mut process, .. } => {
                let _ = process.kill();
                let _ = process.wait();
                eprintln!(
                    "[LLM Runner] Engine process killed during shutdown ({})",
                    reason
                );
            }
        }
    }

    Ok(())
}

#[cfg(target_os = "windows")]
fn log_windows_llama_server_resolution(app: &tauri::AppHandle) {
    // Reuse the same root-resolution logic as the actual finder.
    let roots = match find_llama_resolution_roots(app) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("[LLM Runner] llama-server resolution diagnostics: root error: {}", e);
            return;
        }
    };

    let rel = PathBuf::from("llama")
        .join("win-x64-vulkan")
        .join("llama-server.exe");

    eprintln!("[LLM Runner] llama-server resolution diagnostics:");
    for root in roots {
        let c = root.join(&rel);
        eprintln!(
            "  - {} -> {}",
            root.display(),
            if c.exists() {
                format!("FOUND ({})", c.display())
            } else {
                format!("missing ({})", c.display())
            }
        );
    }
}

#[cfg(target_os = "windows")]
fn vulkan_diag_event(app: &tauri::AppHandle, event: &str, fields: serde_json::Value) {
    let mut obj = match fields {
        serde_json::Value::Object(map) => map,
        _ => {
            let _ = append_perf_event(
                app,
                json!({
                    "ts_ms": now_epoch_ms(),
                    "event": "vulkan_diag_err",
                    "error": "fields must be object"
                }),
            );
            return;
        }
    };

    obj.insert("ts_ms".to_string(), json!(now_epoch_ms()));
    obj.insert("event".to_string(), json!(event));
    let _ = append_perf_event(app, serde_json::Value::Object(obj));
}

fn current_exe_dir() -> Result<PathBuf, String> {
    let exe = std::env::current_exe()
        .map_err(|e| format!("Failed to resolve current exe path: {}", e))?;
    exe.parent()
        .map(|p| p.to_path_buf())
        .ok_or_else(|| "Failed to resolve current exe directory".to_string())
}

fn is_qwen35_model_name_or_path(s: &str) -> bool {
    let l = s.to_lowercase();
    l.contains("qwen3.5") || l.contains("qwen-3.5") || l.contains("qwen35")
}

fn find_llama_resolution_roots(app: &tauri::AppHandle) -> Result<Vec<PathBuf>, String> {
    let mut roots: Vec<PathBuf> = Vec::new();

    // Packaged builds: resolve via Tauri resource dir.
    if let Ok(resource_dir) = app.path().resource_dir() {
        // Tauri v2 replaces ".." path components with "_up_" in bundled resources.
        // e.g. "../llama/win-x64-vulkan/*" -> "<resource_dir>/_up_/llama/win-x64-vulkan/".
        // Add the _up_ subdirectory as a root so resolution finds the binaries.
        let up_dir = resource_dir.join("_up_");
        if up_dir.is_dir() {
            roots.push(up_dir);
        }
        roots.push(resource_dir);
    }

    let exe_dir = current_exe_dir()?;

    // Tauri dev (cargo run): .../src-tauri/target/<profile>/ -> app root is 3 parents up.
    // Packaged: .../<AppName>.app/... or .../<AppName>.exe -> app root is near executable path.
    let dev_root = exe_dir
        .parent()
        .and_then(|p| p.parent())
        .and_then(|p| p.parent())
        .map(|p| p.to_path_buf());

    // Also check <exe_dir>/_up_ for bundled layout
    let exe_up_dir = exe_dir.join("_up_");
    if exe_up_dir.is_dir() {
        roots.push(exe_up_dir);
    }
    roots.push(exe_dir.clone());
    if let Some(dev_root) = dev_root {
        roots.push(dev_root.clone());
        // Local dev layout (this repo): <repo>/app/src-tauri and <repo>/app are siblings.
        // When running via cargo, dev_root often resolves to ".../src-tauri", so also try its parent.
        if dev_root
            .file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.eq_ignore_ascii_case("src-tauri"))
            .unwrap_or(false)
        {
            if let Some(parent) = dev_root.parent() {
                roots.push(parent.to_path_buf());
            }
        }
    }

    Ok(roots)
}

#[cfg(target_os = "windows")]
fn find_windows_llama_server_exe(app: &tauri::AppHandle) -> Result<Option<PathBuf>, String> {
    if let Ok(override_path) = std::env::var("LOCALSCRIBE_LLAMA_SERVER_PATH") {
        if !override_path.trim().is_empty() {
            let p = PathBuf::from(override_path);
            if p.exists() {
                if p.to_string_lossy().to_lowercase().contains("\\_archive\\") {
                    return Err("Refusing to use archived llama-server; canonical runtime is app/llama/win-x64-vulkan/".to_string());
                }
                return Ok(Some(p));
            }
            return Err("LOCALSCRIBE_LLAMA_SERVER_PATH was set but does not exist".to_string());
        }
    }
    let roots = find_llama_resolution_roots(app)?;

    let rel_candidates = [PathBuf::from("llama")
        .join("win-x64-vulkan")
        .join("llama-server.exe")];

    for root in roots {
        for rel in &rel_candidates {
            let candidate = root.join(rel);
            if candidate.exists() {
                if candidate
                    .to_string_lossy()
                    .to_lowercase()
                    .contains("\\_archive\\")
                {
                    return Err("Refusing to use archived llama-server; canonical runtime is app/llama/win-x64-vulkan/".to_string());
                }
                return Ok(Some(candidate));
            }
        }
    }

    Ok(None)
}

#[cfg(target_os = "macos")]
fn find_macos_llama_server_exe(app: &tauri::AppHandle) -> Result<Option<PathBuf>, String> {
    if let Ok(override_path) = std::env::var("LOCALSCRIBE_LLAMA_SERVER_PATH") {
        if !override_path.trim().is_empty() {
            let p = PathBuf::from(override_path);
            if p.exists() {
                if p.to_string_lossy().to_lowercase().contains("/_archive/") {
                    return Err("Refusing to use archived llama-server; canonical runtime is app/llama/mac-universal/".to_string());
                }
                return Ok(Some(p));
            }
            return Err("LOCALSCRIBE_LLAMA_SERVER_PATH was set but does not exist".to_string());
        }
    }

    let roots = find_llama_resolution_roots(app)?;
    let rel_candidates = [
        PathBuf::from("llama")
            .join("mac-universal")
            .join("llama-server"),
        PathBuf::from("llama")
            .join("mac-arm64-metal")
            .join("llama-server"),
        PathBuf::from("llama")
            .join("mac-x64-metal")
            .join("llama-server"),
    ];

    for root in roots {
        for rel in &rel_candidates {
            let candidate = root.join(rel);
            if candidate.exists() {
                if candidate.to_string_lossy().to_lowercase().contains("/_archive/") {
                    return Err("Refusing to use archived llama-server; canonical runtime is app/llama/mac-universal/".to_string());
                }
                return Ok(Some(candidate));
            }
        }
    }

    Ok(None)
}

/// Public wrapper for find_windows_llama_server_exe (used by hardware module)
#[cfg(target_os = "windows")]
pub fn find_windows_llama_server_exe_pub(
    app: &tauri::AppHandle,
) -> Result<Option<std::path::PathBuf>, String> {
    find_windows_llama_server_exe(app)
}

/// Public wrapper for find_macos_llama_server_exe (used by hardware module)
#[cfg(target_os = "macos")]
pub fn find_macos_llama_server_exe_pub(
    app: &tauri::AppHandle,
) -> Result<Option<std::path::PathBuf>, String> {
    find_macos_llama_server_exe(app)
}

#[cfg(target_os = "windows")]
fn preflight_llama_server(exe_path: &Path) -> Result<(), String> {
    let mut cmd = Command::new(exe_path);
    hide_spawned_process_window(&mut cmd);
    let output = cmd
        .arg("--version")
        .output()
        .map_err(|e| format!("Failed to run llama-server --version: {}", e))?;

    let mut text = String::new();
    text.push_str(&String::from_utf8_lossy(&output.stdout));
    text.push_str(&String::from_utf8_lossy(&output.stderr));
    let text_lc = text.to_lowercase();

    if !text_lc.contains("version:") {
        eprintln!(
            "[LLM Runner] Warning: llama-server --version output was unexpected:\n{}",
            text.trim()
        );
    }

    if text_lc.contains("(debug)") || (text_lc.contains("msvc") && text_lc.contains("debug")) {
        return Err(
            "Windows MSVC debug builds are known to hang at model load; use bundled Release prebuilt."
                .to_string(),
        );
    }

    Ok(())
}

fn wait_for_health(port: u16, timeout_ms: u64) -> Result<(), String> {
    let health_url = format!("http://127.0.0.1:{}/health", port);
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(timeout_ms);

    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .map_err(|e| format!("Failed to create HTTP client for health check: {}", e))?;

    while std::time::Instant::now() < deadline {
        match client.get(&health_url).send() {
            Ok(resp) if resp.status().is_success() => return Ok(()),
            _ => std::thread::sleep(std::time::Duration::from_millis(200)),
        }
    }

    Err(format!("Engine health check timed out: {}", health_url))
}

fn wait_for_health_or_exit(process: &mut Child, port: u16, timeout_ms: u64) -> Result<(), String> {
    let health_url = format!("http://127.0.0.1:{}/health", port);
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(timeout_ms);

    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .map_err(|e| format!("Failed to create HTTP client for health check: {}", e))?;

    while std::time::Instant::now() < deadline {
        if let Ok(Some(status)) = process.try_wait() {
            return Err(format!(
                "Engine process exited before becoming healthy (status: {:?})",
                status
            ));
        }

        match client.get(&health_url).send() {
            Ok(resp) if resp.status().is_success() => return Ok(()),
            _ => std::thread::sleep(std::time::Duration::from_millis(200)),
        }
    }

    Err(format!("Engine health check timed out: {}", health_url))
}

fn resolve_llama_ctx_size(default_ctx_size: &str) -> String {
    // KV cache is sized to ctx-size and is typically allocated at startup.
    // Keep an env override for troubleshooting / lower-VRAM systems while allowing
    // higher defaults on the GPU-backed paths.
    std::env::var("LOCALSCRIBE_LLAMA_CTX_SIZE")
        .ok()
        .and_then(|s| {
            let t = s.trim();
            if t.is_empty() {
                None
            } else {
                Some(t.to_string())
            }
        })
        .unwrap_or_else(|| default_ctx_size.to_string())
}

fn resolve_llama_threads(default_threads: u32) -> String {
    std::env::var("LOCALSCRIBE_LLAMA_THREADS")
        .ok()
        .and_then(|s| {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        })
        .unwrap_or_else(|| default_threads.to_string())
}

fn resolve_llama_parallel(default_parallel: u32) -> String {
    std::env::var("LOCALSCRIBE_LLAMA_PARALLEL")
        .ok()
        .and_then(|s| {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        })
        .unwrap_or_else(|| default_parallel.to_string())
}

/// Find an available port for the engine server
pub(super) fn find_available_port() -> Result<u16, String> {
    TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Failed to find available port: {}", e))?
        .local_addr()
        .map(|addr| addr.port())
        .map_err(|e| format!("Failed to get port: {}", e))
}

/// Try to start engine binary (Vulkan or CPU)
/// Returns Ok(Some(server)) if successful, Ok(None) if binary not found, Err if failed
fn try_start_engine_binary(
    model_path: &Path,
    backend: EngineBackend,
    gpu_layers: Option<i32>,
    ctx_size_override: Option<u32>,
    threads_override: Option<u32>,
    parallel_override: Option<u32>,
    stability_mode: Option<String>,
    free_memory_mb: Option<u32>,
    total_memory_mb: Option<u32>,
    device: Option<String>, // Specific GPU device ID (e.g., "Vulkan1")
    app: Option<&tauri::AppHandle>,
) -> Result<Option<InferenceServer>, String> {
    // Windows: prefer the bundled official prebuilt llama-server.exe.
    #[cfg(target_os = "windows")]
    {
        if matches!(backend, EngineBackend::Vulkan) {
            let app = app.ok_or_else(|| {
                "Internal error: missing AppHandle for Windows llama-server resolution".to_string()
            })?;
            if let Some(exe_path) = find_windows_llama_server_exe(app)? {
                eprintln!(
                    "[LLM Runner] Found bundled llama-server: {}",
                    exe_path.display()
                );
                preflight_llama_server(&exe_path)?;

                // Use device from function parameter first, then fallback to env var
                let effective_device = device.clone().or_else(|| {
                    get_env_trimmed("LOCALSCRIBE_LLAMA_DEVICE").map(|t| {
                        // llama-server expects names like "Vulkan1" (see --list-devices).
                        // Accept plain indices like "1" for convenience.
                        if t.chars().all(|c| c.is_ascii_digit()) {
                            format!("Vulkan{}", t)
                        } else {
                            t
                        }
                    })
                });

                let flash_attn = get_env_trimmed("LOCALSCRIBE_LLAMA_FLASH_ATTN")
                    .unwrap_or_else(|| "on".to_string());

                let ngl_arg = match gpu_layers.unwrap_or(-1) {
                    -1 => "auto".to_string(),
                    n if n >= 0 => n.to_string(),
                    _ => "auto".to_string(),
                };
                let ctx_size_default = ctx_size_override.unwrap_or(65536);
                let ctx_size = resolve_llama_ctx_size(&ctx_size_default.to_string());
                let threads_default = threads_override.unwrap_or(6);
                let threads = resolve_llama_threads(threads_default);
                let parallel_default = parallel_override.unwrap_or(1);
                let parallel = resolve_llama_parallel(parallel_default);
                let resolved_ctx_size = ctx_size.parse::<u32>().unwrap_or(ctx_size_default);
                let resolved_threads = threads.parse::<u32>().unwrap_or(threads_default);
                let resolved_parallel = parallel.parse::<u32>().unwrap_or(parallel_default);
                vulkan_diag_event(
                    app,
                    "vulkan_exe_found",
                    json!({
                        "exe_path": exe_path.display().to_string(),
                        "model_path": model_path.display().to_string(),
                        "gpu_layers": gpu_layers,
                        "n_gpu_layers_arg": ngl_arg,
                        "device_env": device,
                    }),
                );

                let port = find_available_port()?;
                eprintln!("[LLM Runner] Using port: {}", port);

                let cwd = exe_path.parent().ok_or_else(|| {
                    "Failed to resolve llama-server working directory".to_string()
                })?;

                  let mut cmd = Command::new(&exe_path);
                  hide_spawned_process_window(&mut cmd);
                  prepend_windows_path(&mut cmd, cwd);
                  cmd.current_dir(cwd)
                      .arg("--model")
                      .arg(model_path)
                      .arg("--host")
                      .arg("127.0.0.1")
                    .arg("--port")
                    .arg(port.to_string())
                    .arg("--ctx-size")
                    .arg(&ctx_size)
                    .arg("--flash-attn")
                    .arg(&flash_attn)
                    .arg("--threads")
                    .arg(&threads)
                    .arg("--parallel")
                    .arg(&parallel)
                    .arg("--no-direct-io")
                    .arg("--mmap")
                    .stdin(Stdio::null());

                // IMPORTANT: do not pipe stdout/stderr unless we actively drain them, or the process can
                // block on a full pipe during model load (looks like a "health timeout").
                // Default to logging to file on Windows Vulkan so we always have diagnostics.
                // (Explicit env var still wins.)
                let requested_stdio_mode = get_env_trimmed("LOCALSCRIBE_LLAMA_SERVER_STDIO")
                    .unwrap_or_else(|| "file".to_string())
                    .to_lowercase();
                let stdio_mode =
                    apply_windows_safe_stdio(&mut cmd, cwd, Some(app), &requested_stdio_mode)?;

                cmd.arg("--n-gpu-layers").arg(&ngl_arg);

                if let Some(ref dev) = effective_device {
                    cmd.arg("--device").arg(dev);
                }

                let mut process = cmd
                    .spawn()
                    .map_err(|e| format!("Failed to start llama-server: {}", e))?;

                if let Ok(Some(status)) = process.try_wait() {
                    eprintln!(
                        "[LLM Runner] llama-server exited early with status: {:?}",
                        status
                    );
                    vulkan_diag_event(
                        app,
                        "vulkan_exited_early",
                        json!({
                            "exe_path": exe_path.display().to_string(),
                            "status": format!("{:?}", status),
                            "port": port,
                        }),
                    );
                    return Ok(None);
                }

                // Vulkan model load can take >5s even on fast machines (disk warmup, shader init, etc.).
                // Use a longer timeout so we don't incorrectly mark the native runtime as failed.
                let health_timeout_env = get_env_trimmed("LOCALSCRIBE_VULKAN_HEALTH_TIMEOUT_MS");
                let mut health_timeout_ms = health_timeout_env
                    .as_ref()
                    .and_then(|s| s.parse::<u64>().ok())
                    .unwrap_or(120_000);

                // A 30s timeout is often too aggressive for first-run Vulkan shader/init + large ctx/model.
                // Clamp to a floor so we avoid unnecessary native startup failures.
                if health_timeout_ms < 60_000 {
                    eprintln!(
                        "[LLM Runner] Warning: LOCALSCRIBE_VULKAN_HEALTH_TIMEOUT_MS={}ms is low; clamping to 60000ms",
                        health_timeout_ms
                    );
                    health_timeout_ms = 60_000;
                }

                vulkan_diag_event(
                    app,
                    "vulkan_health_config",
                    json!({
                        "port": port,
                        "timeout_ms": health_timeout_ms,
                        "timeout_env": health_timeout_env,
                        "stdio_mode": stdio_mode,
                        "ctx_size": ctx_size,
                        "threads": threads,
                        "parallel": parallel,
                        "device": effective_device.clone(),
                        "n_gpu_layers_arg": ngl_arg,
                        "flash_attn": flash_attn,
                        "stability_mode": stability_mode.clone(),
                        "free_memory_mb": free_memory_mb,
                        "total_memory_mb": total_memory_mb,
                    }),
                );

                if let Err(e) = wait_for_health_or_exit(&mut process, port, health_timeout_ms) {
                    let _ = process.kill();
                    vulkan_diag_event(
                        app,
                        "vulkan_health_timeout",
                        json!({
                            "exe_path": exe_path.display().to_string(),
                            "port": port,
                            "timeout_ms": health_timeout_ms,
                            "error": e,
                        }),
                    );
                    return Err(format!(
                        "{}. Vulkan server failed to become healthy in time. Next steps: set LOCALSCRIBE_LLAMA_SERVER_STDIO=file and check localscribe-llama-server.log; increase LOCALSCRIBE_VULKAN_HEALTH_TIMEOUT_MS; optionally lower LOCALSCRIBE_LLAMA_CTX_SIZE.",
                        e
                    ));
                }

                eprintln!("[LLM Runner] llama-server health check passed");
                vulkan_diag_event(
                    app,
                    "vulkan_health_ok",
                    json!({
                        "exe_path": exe_path.display().to_string(),
                        "port": port,
                    }),
                );
                return Ok(Some(InferenceServer::EngineBinary {
                    process,
                    port,
                    backend,
                    model_path: model_path.display().to_string(),
                    n_gpu_layers_arg: Some(ngl_arg),
                    device: effective_device,
                    ctx_size: resolved_ctx_size,
                    threads: resolved_threads,
                    parallel: resolved_parallel,
                    stability_mode,
                    free_memory_mb,
                    total_memory_mb,
                }));
            }

            vulkan_diag_event(
                app,
                "vulkan_exe_not_found",
                json!({
                    "expected_rel": "llama/win-x64-vulkan/llama-server.exe"
                }),
            );
            return Err(
                "llama-server.exe not found. Canonical runtime is app/llama/win-x64-vulkan/llama-server.exe (or set LOCALSCRIBE_LLAMA_SERVER_PATH to override)."
                    .to_string(),
            );
        }

        // On Windows, never fall back to legacy engines unless explicitly allowed.
        if std::env::var("LOCALSCRIBE_ALLOW_LEGACY_ENGINES").unwrap_or_default() != "1" {
            return Ok(None);
        }
    }

    #[cfg(target_os = "macos")]
    {
        if matches!(backend, EngineBackend::Metal | EngineBackend::Cpu) {
            let app = app.ok_or_else(|| {
                "Internal error: missing AppHandle for macOS llama-server resolution".to_string()
            })?;
            if let Some(exe_path) = find_macos_llama_server_exe(app)? {
                eprintln!(
                    "[LLM Runner] Found bundled llama-server: {}",
                    exe_path.display()
                );

                let effective_device = if matches!(backend, EngineBackend::Metal) {
                    device.clone().or_else(|| get_env_trimmed("LOCALSCRIBE_LLAMA_DEVICE"))
                } else {
                    None
                };

                let ngl_arg = if matches!(backend, EngineBackend::Cpu) {
                    "0".to_string()
                } else {
                    match gpu_layers.unwrap_or(-1) {
                        -1 => "auto".to_string(),
                        n if n >= 0 => n.to_string(),
                        _ => "auto".to_string(),
                    }
                };
                let ctx_size_default = ctx_size_override.unwrap_or(if matches!(backend, EngineBackend::Cpu) {
                    32768
                } else {
                    65536
                });
                let ctx_size = resolve_llama_ctx_size(&ctx_size_default.to_string());
                let threads_default = threads_override.unwrap_or(6);
                let threads = resolve_llama_threads(threads_default);
                let parallel_default = parallel_override.unwrap_or(1);
                let parallel = resolve_llama_parallel(parallel_default);
                let resolved_ctx_size = ctx_size.parse::<u32>().unwrap_or(ctx_size_default);
                let resolved_threads = threads.parse::<u32>().unwrap_or(threads_default);
                let resolved_parallel = parallel.parse::<u32>().unwrap_or(parallel_default);

                let port = find_available_port()?;
                eprintln!("[LLM Runner] Using port: {}", port);

                let cwd = exe_path.parent().ok_or_else(|| {
                    "Failed to resolve llama-server working directory".to_string()
                })?;

                let mut cmd = Command::new(&exe_path);
                hide_spawned_process_window(&mut cmd);
                prepend_windows_path(&mut cmd, cwd);
                cmd.current_dir(cwd)
                    .arg("--model")
                    .arg(model_path)
                    .arg("--host")
                    .arg("127.0.0.1")
                    .arg("--port")
                    .arg(port.to_string())
                    .arg("--ctx-size")
                    .arg(&ctx_size)
                    .arg("--threads")
                    .arg(&threads)
                    .arg("--parallel")
                    .arg(&parallel)
                    .arg("--no-direct-io")
                    .arg("--mmap")
                    .arg("--n-gpu-layers")
                    .arg(&ngl_arg)
                    .stdin(Stdio::null());

                if let Some(ref dev) = effective_device {
                    cmd.arg("--device").arg(dev);
                }

                // Do not use piped stdio unless actively draining outputs.
                let stdio_mode = get_env_trimmed("LOCALSCRIBE_LLAMA_SERVER_STDIO")
                    .unwrap_or_else(|| "inherit".to_string())
                    .to_lowercase();
                match stdio_mode.as_str() {
                    "inherit" => {
                        cmd.stdout(Stdio::inherit()).stderr(Stdio::inherit());
                    }
                    "file" => {
                        let log_path = resolve_engine_log_path(cwd, Some(app));
                        match OpenOptions::new().create(true).append(true).open(&log_path) {
                            Ok(f) => {
                                let f2 = f.try_clone().map_err(|e| {
                                    format!("Failed to clone llama-server log handle: {}", e)
                                })?;
                                cmd.stdout(Stdio::from(f)).stderr(Stdio::from(f2));
                            }
                            Err(_) => {
                                cmd.stdout(Stdio::null()).stderr(Stdio::null());
                            }
                        }
                    }
                    _ => {
                        cmd.stdout(Stdio::null()).stderr(Stdio::null());
                    }
                }

                let mut process = cmd
                    .spawn()
                    .map_err(|e| format!("Failed to start llama-server: {}", e))?;

                let health_timeout_ms = get_env_trimmed("LOCALSCRIBE_METAL_HEALTH_TIMEOUT_MS")
                    .as_ref()
                    .and_then(|s| s.parse::<u64>().ok())
                    .unwrap_or(120_000);

                if let Err(e) = wait_for_health_or_exit(&mut process, port, health_timeout_ms) {
                    let _ = process.kill();
                    return Err(format!(
                        "{}. Metal server failed to become healthy in time.",
                        e
                    ));
                }

                return Ok(Some(InferenceServer::EngineBinary {
                    process,
                    port,
                    backend,
                    model_path: model_path.display().to_string(),
                    n_gpu_layers_arg: Some(ngl_arg),
                    device: effective_device,
                    ctx_size: resolved_ctx_size,
                    threads: resolved_threads,
                    parallel: resolved_parallel,
                    stability_mode,
                    free_memory_mb,
                    total_memory_mb,
                }));
            }
        }
    }

    // Legacy fallback: engine_* binaries under resources/engines
    let engine_name = match backend {
        EngineBackend::Vulkan => {
            if cfg!(target_os = "windows") {
                "engine_vulkan.exe"
            } else {
                "engine_vulkan"
            }
        }
        EngineBackend::Metal => "engine_metal", // macOS Metal engine
        EngineBackend::Cpu => {
            if cfg!(target_os = "windows") {
                "engine_cpu.exe"
            } else {
                "engine_cpu"
            }
        }
    };

    let possible_paths = vec![
        format!("resources/engines/{}", engine_name),
        format!("../resources/engines/{}", engine_name),
        format!("../../app/resources/engines/{}", engine_name),
    ];

    let engine_path = match possible_paths.iter().find(|&p| Path::new(p).exists()) {
        Some(p) => p,
        None => return Ok(None),
    };

    eprintln!("[LLM Runner] Found legacy engine binary: {}", engine_path);
    eprintln!("[LLM Runner] Backend: {:?}", backend);

    let port = find_available_port()?;
    eprintln!("[LLM Runner] Using port: {}", port);

    let mut cmd = Command::new(engine_path);
    hide_spawned_process_window(&mut cmd);
    cmd.arg("--model")
        .arg(model_path)
        .arg("--host")
        .arg("127.0.0.1")
        .arg("--port")
        .arg(port.to_string())
        .arg("--ctx-size")
        .arg(resolve_llama_ctx_size(&ctx_size_override.unwrap_or(32768).to_string()))
        .arg("--threads")
        .arg(resolve_llama_threads(threads_override.unwrap_or(6)))
        .stdin(Stdio::null());

    #[cfg(target_os = "windows")]
    {
        let cwd = Path::new(engine_path)
            .parent()
            .unwrap_or_else(|| Path::new("."));
        let _ = apply_windows_safe_stdio(&mut cmd, cwd, None, "file")?;
    }

    #[cfg(not(target_os = "windows"))]
    {
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    }

    let mut process = cmd
        .spawn()
        .map_err(|e| format!("Failed to start legacy engine binary: {}", e))?;

    if let Err(e) = wait_for_health(port, 5000) {
        let _ = process.kill();
        return Err(e);
    }

    Ok(Some(InferenceServer::EngineBinary {
        process,
        port,
        backend,
        model_path: model_path.display().to_string(),
        n_gpu_layers_arg: None,
        device: None,
        ctx_size: ctx_size_override.unwrap_or(32768),
        threads: threads_override.unwrap_or(6),
        parallel: parallel_override.unwrap_or(1),
        stability_mode,
        free_memory_mb,
        total_memory_mb,
    }))
}

/// Load a GGUF model by starting the native inference server.
/// Windows/Linux: Vulkan -> CPU
/// macOS: Metal -> CPU
#[tauri::command]
pub async fn load_llm_model(
    app: tauri::AppHandle,
    path: String,
    gpu_layers: Option<i32>,
    ctx_size: Option<u32>,
    threads: Option<u32>,
    parallel: Option<u32>,
    stability_mode: Option<String>,
    free_memory_mb: Option<u32>,
    total_memory_mb: Option<u32>,
    device: Option<String>, // Specific GPU device ID (e.g., "Vulkan1")
    source: Option<String>,
) -> Result<(), String> {
    let load_started_ms = now_epoch_ms();
    let _ = append_perf_event(
        &app,
        json!({
            "ts_ms": load_started_ms,
            "event": "load_start",
            "model_path": path,
            "gpu_layers": gpu_layers,
            "ctx_size": ctx_size,
            "threads": threads,
            "parallel": parallel,
            "stability_mode": stability_mode.clone(),
            "free_memory_mb": free_memory_mb,
            "total_memory_mb": total_memory_mb,
            "device": device,
            "source": source,
            "os": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
            "pid": std::process::id(),
        }),
    );

    let app_for_task = app.clone();

    // Loading a model involves process creation + an initialization wait.
    // Run it off the async runtime thread to prevent UI/event-loop stalls.
    tokio::task::spawn_blocking(move || {
        let app = app_for_task;
        let model_path = Path::new(&path);

        if !model_path.exists() {
            return Err(format!("Model file not found: {}", path));
        }

        let mut server_guard = lock_inference_server(Some(&app), "load_llm_model")?;

        // Stop existing server if any
        if let Some(old_server) = server_guard.take() {
            let old_meta = match &old_server {
                InferenceServer::EngineBinary {
                    port,
                    backend,
                    model_path,
                    n_gpu_layers_arg,
                    device,
                    ..
                } => json!({
                    "kind": "engine_http",
                    "backend": match backend {
                        EngineBackend::Vulkan => "vulkan",
                        EngineBackend::Metal => "metal",
                        EngineBackend::Cpu => "cpu",
                    },
                    "port": port,
                    "model_path": model_path,
                    "n_gpu_layers_arg": n_gpu_layers_arg,
                    "device": device,
                }),
            };
            let _ = append_perf_event(
                &app,
                json!({
                    "ts_ms": now_epoch_ms(),
                    "event": "server_stop",
                    "reason": "load_llm_model_replacing_existing",
                    "previous_server": old_meta,
                }),
            );
            match old_server {
                InferenceServer::EngineBinary { mut process, .. } => {
                    let _ = process.kill();
                }
            }
        }

        eprintln!("[LLM Runner] Attempting to start inference server...");
        eprintln!("[LLM Runner] Model: {}", path);

        #[cfg(target_os = "macos")]
        let primary_backend = EngineBackend::Metal;
        #[cfg(not(target_os = "macos"))]
        let primary_backend = EngineBackend::Vulkan;
        let primary_label = match primary_backend {
            EngineBackend::Vulkan => "Vulkan",
            EngineBackend::Metal => "Metal",
            EngineBackend::Cpu => "CPU",
        };

        // Try platform-preferred GPU backend first.
        eprintln!("[LLM Runner] Trying {} backend...", primary_label);
        match try_start_engine_binary(
            model_path,
            primary_backend,
            gpu_layers,
            ctx_size,
            threads,
            parallel,
            stability_mode.clone(),
            free_memory_mb,
            total_memory_mb,
            device.clone(),
            Some(&app),
        ) {
            Ok(Some(server)) => {
                let load_done_ms = now_epoch_ms();
                let server_meta = match &server {
                    InferenceServer::EngineBinary {
                        port,
                        backend,
                        model_path,
                        n_gpu_layers_arg,
                        device,
                        ..
                    } => json!({
                        "kind": "engine_http",
                        "backend": match backend {
                            EngineBackend::Vulkan => "vulkan",
                            EngineBackend::Metal => "metal",
                            EngineBackend::Cpu => "cpu",
                        },
                        "port": port,
                        "model_path": model_path,
                        "n_gpu_layers_arg": n_gpu_layers_arg,
                        "device": device,
                        "ctx_size": ctx_size,
                        "threads": threads,
                        "parallel": parallel,
                        "stability_mode": stability_mode.clone(),
                        "free_memory_mb": free_memory_mb,
                        "total_memory_mb": total_memory_mb,
                    }),
                };
                let _ = append_perf_event(
                    &app,
                    json!({
                        "ts_ms": load_done_ms,
                        "event": "load_ok",
                        "model_path": path,
                        "gpu_layers": gpu_layers,
                        "ctx_size": ctx_size,
                        "threads": threads,
                        "parallel": parallel,
                        "stability_mode": stability_mode.clone(),
                        "free_memory_mb": free_memory_mb,
                        "total_memory_mb": total_memory_mb,
                        "source": source,
                        "load_ms": load_done_ms.saturating_sub(load_started_ms),
                        "server": server_meta,
                    }),
                );

                *server_guard = Some(server);
                eprintln!(
                    "[LLM Runner] ✓ {} engine started successfully",
                    primary_label
                );
                return Ok(());
            }
            Ok(None) => {
                eprintln!(
                    "[LLM Runner] {} engine not available, trying CPU engine...",
                    primary_label
                );
                #[cfg(target_os = "windows")]
                log_windows_llama_server_resolution(&app);
            }
            Err(e) => {
                eprintln!(
                    "[LLM Runner] {} engine error: {}, trying CPU engine...",
                    primary_label,
                    e
                );
                #[cfg(target_os = "windows")]
                log_windows_llama_server_resolution(&app);
            }
        }

        // Try CPU backend
        eprintln!("[LLM Runner] Trying CPU backend...");
        let cpu_failure_detail =
            match try_start_engine_binary(
                model_path,
                EngineBackend::Cpu,
                gpu_layers,
                ctx_size,
                threads,
                parallel,
                stability_mode.clone(),
                free_memory_mb,
                total_memory_mb,
                None,
                Some(&app),
            )
            {
            Ok(Some(server)) => {
                let load_done_ms = now_epoch_ms();
                let server_meta = match &server {
                    InferenceServer::EngineBinary {
                        port,
                        backend,
                        model_path,
                        n_gpu_layers_arg,
                        device,
                        ..
                    } => json!({
                        "kind": "engine_http",
                        "backend": match backend {
                            EngineBackend::Vulkan => "vulkan",
                            EngineBackend::Metal => "metal",
                            EngineBackend::Cpu => "cpu",
                        },
                        "port": port,
                        "model_path": model_path,
                        "n_gpu_layers_arg": n_gpu_layers_arg,
                        "device": device,
                        "ctx_size": ctx_size,
                        "threads": threads,
                        "parallel": parallel,
                        "stability_mode": stability_mode.clone(),
                        "free_memory_mb": free_memory_mb,
                        "total_memory_mb": total_memory_mb,
                    }),
                };
                let _ = append_perf_event(
                    &app,
                    json!({
                        "ts_ms": load_done_ms,
                        "event": "load_ok",
                        "model_path": path,
                        "gpu_layers": gpu_layers,
                        "ctx_size": ctx_size,
                        "threads": threads,
                        "parallel": parallel,
                        "stability_mode": stability_mode.clone(),
                        "free_memory_mb": free_memory_mb,
                        "total_memory_mb": total_memory_mb,
                        "source": source,
                        "load_ms": load_done_ms.saturating_sub(load_started_ms),
                        "server": server_meta,
                    }),
                );

                *server_guard = Some(server);
                eprintln!("[LLM Runner] ✓ CPU engine started successfully");
                return Ok(());
            }
            Ok(None) => {
                eprintln!("[LLM Runner] CPU engine not available.");
                Some("CPU engine unavailable (binary/runtime missing)".to_string())
            }
            Err(e) => {
                eprintln!("[LLM Runner] CPU engine error: {}", e);
                Some(format!("CPU engine error: {}", e))
            }
        };

        let detail = cpu_failure_detail
            .map(|d| format!("Native GPU/CPU backends failed. {}", d))
            .unwrap_or_else(|| "Native GPU/CPU backends failed.".to_string());
        Err(format!(
            "{} LocalScribe no longer supports the legacy Python LLM fallback. Fix the native runtime or bundled llama assets instead.",
            detail
        ))
    })
    .await
    .map_err(|e| {
        let err = format!("Model load task failed: {}", e);
        let _ = append_perf_event(
            &app,
            json!({
                "ts_ms": now_epoch_ms(),
                "event": "load_err",
                "error": err,
            }),
        );
        format!("Model load task failed: {}", e)
    })?
}

/// Run inference with the persistent native engine
/// Async to prevent UI blocking during generation
#[tauri::command]
pub async fn run_llm(
    app: tauri::AppHandle,
    prompt_json: String,
    temperature: f32,
    top_p: f32,
    repeat_penalty: f32,
    presence_penalty: Option<f32>,
    seed: i64, // Can be -1 for random seed
    max_tokens: Option<i32>,
    stream: Option<bool>,
    thinking: Option<bool>,
    run_id: Option<String>,
    cache_prompt: Option<bool>,
    slot_id: Option<u32>,
) -> Result<String, String> {
    use std::time::Instant;
    let start_time = Instant::now();
    let started_ms = now_epoch_ms();
    let server_meta = server_snapshot().unwrap_or(None);
    let run_id_value = run_id.unwrap_or_else(|| format!("run-{}", started_ms));

    eprintln!(
        "[LLM Runner] Received prompt length: {} chars",
        prompt_json.len()
    );

    let complete_prompt = prompt_json.clone();

    eprintln!(
        "[LLM Runner] Final prompt length: {} chars",
        complete_prompt.len()
    );


    let inference_start = Instant::now();

    // Send request to the persistent native engine (spawn blocking to avoid blocking async runtime)
    // This allows the UI to stay responsive during long-running inference
    let complete_prompt_clone = complete_prompt.clone();
    let stream_mode = stream.unwrap_or(false);
    let cache_prompt_mode = cache_prompt.unwrap_or(false);
    let _ = append_perf_event(
        &app,
        json!({
            "ts_ms": started_ms,
            "event": "run_start",
            "run_id": run_id_value.clone(),
            "stream": stream_mode,
            "prompt_chars": complete_prompt.len(),
            "temperature": temperature,
            "top_p": top_p,
            "repeat_penalty": repeat_penalty,
            "presence_penalty": presence_penalty,
            "seed": seed,
            "max_tokens": max_tokens,
            "cache_prompt": cache_prompt_mode,
            "slot_id": slot_id,
            "server": server_meta,
        }),
    );

    // Create channel for streaming tokens if streaming mode
    let (tx, rx) = if stream_mode {
        let (tx, rx): (mpsc::Sender<String>, mpsc::Receiver<String>) = mpsc::channel(1000);
        (Some(tx), Some(rx))
    } else {
        (None, None)
    };

    // If streaming, spawn async task to receive tokens and emit events
    if stream_mode {
        if let Some(mut rx_move) = rx {
            let app_clone = app.clone();
            let run_id_for_events = run_id_value.clone();
            tokio::spawn(async move {
                while let Some(token) = rx_move.recv().await {
                    if token == "[DONE]" {
                        // Emit done event
                        let _ = app_clone.emit("llm_done", json!({ "runId": run_id_for_events }));
                        break;
                    } else {
                        // Emit token event
                        let _ = app_clone.emit(
                            "llm_token",
                            json!({ "runId": run_id_for_events, "token": token }),
                        );
                    }
                }
            });
        }
    }

    let tx_clone = tx.clone();
    let app_for_inference = app.clone();
    let reasoning_run_id = run_id_value.clone();
    let inference_result = match tokio::task::spawn_blocking(move || {
        send_inference_request(
            &app_for_inference,
            &reasoning_run_id,
            thinking.unwrap_or(false),
            &complete_prompt_clone,
            temperature,
            top_p,
            repeat_penalty,
            presence_penalty.unwrap_or(0.0),
            seed,
            max_tokens.unwrap_or(32768), // Default to 32k tokens - no artificial limit
            stream_mode,
            cache_prompt_mode,
            slot_id,
            tx_clone,
        )
    })
    .await
    {
        Ok(result) => match result {
            Ok(r) => r,
            Err(err) => {
                // Log the actual error before falling back
                eprintln!(
                    "[LLM Runner CRITICAL ERROR] Python inference failed: {}",
                    err
                );
                InferenceCallResult {
                    text: format!("ERROR: {}", err),
                    engine: None,
                }
            }
        },
        Err(join_err) => {
            eprintln!("[LLM Runner CRITICAL ERROR] Task join failed: {}", join_err);
            InferenceCallResult {
                text: "ERROR: Task execution failed".to_string(),
                engine: None,
            }
        }
    };

    let generated_text = inference_result.text;
    let engine_request = inference_result.engine;

    let inference_time = inference_start.elapsed();
    let total_time = start_time.elapsed();
    let inference_ms = inference_time.as_millis() as u64;
    let total_ms = total_time.as_millis() as u64;

    // Calculate tokens (approximate - count words as rough token estimate)
    let input_tokens = complete_prompt.split_whitespace().count();
    let output_tokens = generated_text.split_whitespace().count();
    let total_tokens = input_tokens + output_tokens;
    let tokens_per_sec = if inference_time.as_secs_f64() > 0.0 {
        output_tokens as f64 / inference_time.as_secs_f64()
    } else {
        0.0
    };

    eprintln!("╔════════════════════════════════════════════════════════════╗");
    eprintln!("║ PERFORMANCE METRICS                                        ║");
    eprintln!("╠════════════════════════════════════════════════════════════╣");
    eprintln!(
        "║ Inference time:     {:>7.2}s                              ║",
        inference_time.as_secs_f64()
    );
    eprintln!(
        "║ Total time:         {:>7.2}s                              ║",
        total_time.as_secs_f64()
    );
    eprintln!(
        "║ Input tokens:       {:>7} (approx)                        ║",
        input_tokens
    );
    eprintln!(
        "║ Output tokens:      {:>7} (approx)                        ║",
        output_tokens
    );
    eprintln!(
        "║ Total tokens:       {:>7} (approx)                        ║",
        total_tokens
    );
    eprintln!(
        "║ Tokens/sec:         {:>7.1} tok/s                         ║",
        tokens_per_sec
    );
    eprintln!(
        "║ Output length:      {:>7} chars                           ║",
        generated_text.len()
    );
    eprintln!("╚════════════════════════════════════════════════════════════╝");

    let tokens_est = estimate_tokens_from_text(&generated_text);
    let tok_s_est = if inference_time.as_secs_f64() > 0.0 {
        tokens_est as f64 / inference_time.as_secs_f64()
    } else {
        0.0
    };

    let engine_request_json = engine_request.as_ref().map(|m| {
        json!({
            "endpoint": m.endpoint,
            "http_timeout_ms": m.http_timeout_ms,
            "ttfb_ms": m.ttfb_ms,
            "ttft_ms": m.ttft_ms,
            "stream_line_count": m.stream_line_count,
            "stream_data_events": m.stream_data_events,
            "stream_token_events": m.stream_token_events,
            "stream_done_received": m.stream_done_received,
            "stream_json_parse_errors": m.stream_json_parse_errors,
            "stream_ignored_data_events": m.stream_ignored_data_events,
        })
    });

    if stream_mode {
        if let Some(engine_metrics) = engine_request.as_ref() {
            if engine_metrics.stream_done_received == Some(false) {
                let _ = append_perf_event(
                    &app,
                    json!({
                        "ts_ms": now_epoch_ms(),
                        "event": "run_stream_incomplete",
                        "run_id": run_id_value.clone(),
                        "prompt_chars": complete_prompt.len(),
                        "out_chars": generated_text.len(),
                        "engine_request": engine_request_json.clone(),
                    }),
                );
            }
        }
    }

    if let Some(err) = generated_text.strip_prefix("ERROR:") {
        let _ = append_perf_event(
            &app,
            json!({
                "ts_ms": now_epoch_ms(),
                "event": "run_err",
                "run_id": run_id_value.clone(),
                "error": err.trim(),
                "stream": stream_mode,
                "prompt_chars": complete_prompt.len(),
                "out_chars": generated_text.len(),
                "tokens_est": tokens_est,
                "tok_s_est": (tok_s_est * 100.0).round() / 100.0,
                "input_tokens_ws": input_tokens,
                "output_tokens_ws": output_tokens,
                "inference_ms": inference_ms,
                "total_ms": total_ms,
                "server": server_meta,
                "engine_request": engine_request_json.clone(),
            }),
        );
    } else {
        let _ = append_perf_event(
            &app,
            json!({
                "ts_ms": now_epoch_ms(),
                "event": "run_ok",
                "run_id": run_id_value.clone(),
                "stream": stream_mode,
                "prompt_chars": complete_prompt.len(),
                "out_chars": generated_text.len(),
                "tokens_est": tokens_est,
                "tok_s_est": (tok_s_est * 100.0).round() / 100.0,
                "input_tokens_ws": input_tokens,
                "output_tokens_ws": output_tokens,
                "inference_ms": inference_ms,
                "total_ms": total_ms,
                "server": server_meta,
                "engine_request": engine_request_json.clone(),
            }),
        );
    }

    // Return model output EXACTLY AS-IS - NO JSON PARSING
    Ok(generated_text)
}

// Thinking is a separate in-memory event; never mix it into the clinical draft.
fn response_reasoning(value: &serde_json::Value, streaming: bool) -> Option<&str> {
    let field = if streaming { "delta" } else { "message" };
    let message = value.get("choices")?.get(0)?.get(field)?;
    message.get("reasoning_content").and_then(|value| value.as_str()).filter(|text| !text.is_empty())
        .or_else(|| message.get("reasoning").and_then(|value| value.as_str()).filter(|text| !text.is_empty()))
}

fn validate_thinking_completion(thinking: bool, finish_reason: Option<&str>, content: &str) -> Result<(), String> {
    if thinking && finish_reason == Some("length") {
        let detail = if content.trim().is_empty() {
            "Thinking used the generation limit before a draft was produced."
        } else {
            "The draft reached its generation limit while thinking was enabled. Any streamed draft text has been preserved."
        };
        return Err(format!("{} Increase Output Length in Settings > Models, shorten the source material, or turn off thinking for this template.", detail));
    }
    Ok(())
}

// Small models can think for tens of minutes and never start the draft, and the engine has no
// limit of its own. After this many tokens the thinking so far is closed and the draft begins.
const MAX_THINKING_TOKENS: u64 = 1024;

/// Ask the engine to write the draft from the thinking it has already done.
/// None means this model's prompt has no thinking block that can be closed.
fn continue_after_thinking(
    client: &reqwest::blocking::Client,
    port: u16,
    request_body: &serde_json::Value,
    thinking_text: &str,
) -> Option<reqwest::blocking::Response> {
    let template: serde_json::Value = client
        .post(format!("http://127.0.0.1:{}/apply-template", port))
        .json(&json!({
            "messages": request_body["messages"],
            "chat_template_kwargs": request_body["chat_template_kwargs"],
        }))
        .send().ok()?
        .error_for_status().ok()?
        .json().ok()?;
    let prompt = prompt_with_closed_thinking(template.get("prompt")?.as_str()?, thinking_text)?;
    let mut body = request_body.clone();
    let fields = body.as_object_mut()?;
    fields.remove("messages");
    fields.remove("chat_template_kwargs");
    let max_tokens = fields.remove("max_tokens")?;
    fields.insert("n_predict".into(), max_tokens);
    fields.insert("prompt".into(), json!(prompt));
    client
        .post(format!("http://127.0.0.1:{}/completion", port))
        .json(&body)
        .send().ok()?
        .error_for_status().ok()
}

fn prompt_with_closed_thinking(prompt: &str, thinking_text: &str) -> Option<String> {
    let start = prompt.trim_end();
    start.ends_with("<think>").then(|| format!("{}\n{}\n</think>\n\n", start, thinking_text.trim()))
}

/// Send inference request to the active native inference server.
fn send_inference_request(
    app: &tauri::AppHandle,
    run_id: &str,
    thinking: bool,
    prompt: &str,
    temperature: f32,
    top_p: f32,
    repeat_penalty: f32,
    presence_penalty: f32,
    seed: i64, // Can be -1 for random seed
    max_tokens: i32,
    stream: bool,
    cache_prompt: bool,
    slot_id: Option<u32>,
    token_tx: Option<mpsc::Sender<String>>,
) -> Result<InferenceCallResult, String> {
    // Avoid holding the global server lock while waiting on engine HTTP responses.
    // This allows cancel/reload commands to acquire the lock and stop the process promptly.
    let (port, model_path) = {
        let server_guard = lock_inference_server(Some(app), "send_inference_request_select")?;
        match server_guard.as_ref() {
            Some(InferenceServer::EngineBinary {
                port, model_path, ..
            }) => (*port, model_path.clone()),
            None => {
                return Err("No inference server running. Please load a model first.".to_string())
            }
        }
    };

    send_engine_http_request(
        app,
        run_id,
        thinking,
        prompt,
        temperature,
        top_p,
        repeat_penalty,
        presence_penalty,
        seed,
        max_tokens,
        stream,
        cache_prompt,
        slot_id,
        token_tx,
        is_qwen35_model_name_or_path(&model_path),
        port,
    )
}

/// Send inference request to engine binary via HTTP API
fn send_engine_http_request(
    app: &tauri::AppHandle,
    run_id: &str,
    thinking: bool,
    prompt: &str,
    temperature: f32,
    top_p: f32,
    repeat_penalty: f32,
    presence_penalty: f32,
    seed: i64,
    max_tokens: i32,
    stream: bool,
    cache_prompt: bool,
    slot_id: Option<u32>,
    token_tx: Option<mpsc::Sender<String>>,
    is_qwen35: bool,
    port: u16,
) -> Result<InferenceCallResult, String> {
    use std::time::Instant;

    // Parse system/user prompts
    let (system_prompt, user_prompt) = if prompt.contains("|||") {
        let parts: Vec<&str> = prompt.splitn(2, "|||").collect();
        (
            parts[0].to_string(),
            parts.get(1).unwrap_or(&"").to_string(),
        )
    } else {
        ("".to_string(), prompt.to_string())
    };

    // Prefer OpenAI-compatible endpoint (/v1/chat/completions).
    let mut messages = Vec::new();
    if !system_prompt.is_empty() {
        messages.push(json!({ "role": "system", "content": system_prompt }));
    }
    messages.push(json!({ "role": "user", "content": user_prompt }));

    // Keep user-selected sampling values (clinical defaults) as the source of truth.
    // For Qwen3.5, we only add compatibility fields (e.g., non-thinking toggle).
    let effective_temperature = temperature;
    let effective_top_p = top_p;
    let effective_repeat_penalty = repeat_penalty;
    let effective_presence_penalty = presence_penalty;

    let mut request_body = json!({
        "messages": messages,
        "temperature": effective_temperature,
        "top_p": effective_top_p,
        "repeat_penalty": effective_repeat_penalty,
        "presence_penalty": effective_presence_penalty,
        "max_tokens": max_tokens,
        "stream": stream,
        "cache_prompt": cache_prompt
    });
    if is_qwen35 {
        // Keep compatibility toggle, but do not force model-specific decode tunings.
        // This preserves normal app sampling behavior for Qwen 3.5.
        request_body["chat_template_kwargs"] = json!({ "enable_thinking": thinking });
    }
    if seed != -1 {
        request_body["seed"] = json!(seed);
    }
    if let Some(id_slot) = slot_id {
        request_body["id_slot"] = json!(id_slot);
    }

    let url_chat = format!("http://127.0.0.1:{}/v1/chat/completions", port);
    let url_legacy = format!("http://127.0.0.1:{}/completion", port);

    // For now, use blocking HTTP request (runs in spawn_blocking).
    // Use an explicit timeout; model inference on some machines can take a while.
    // Reasoning can precede visible output for several minutes on slower devices;
    // the frontend watchdog still stops runs whose reasoning/output activity stalls.
    let http_timeout_ms = std::env::var("LOCALSCRIBE_ENGINE_HTTP_TIMEOUT_MS")
        .ok()
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(if thinking { 1_800_000 } else { 300_000 });
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_millis(http_timeout_ms))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))?;

    let mut used_endpoint = "chat";
    let mut req_started = Instant::now();
    let mut response = client
        .post(&url_chat)
        .json(&request_body)
        .send()
        .map_err(|e| format!("HTTP request failed: {}", e))?;

    // Fallback for older servers that don't expose /v1/chat/completions.
    if response.status() == reqwest::StatusCode::NOT_FOUND
        || response.status() == reqwest::StatusCode::BAD_REQUEST
    {
        if thinking {
            return Err("The local engine rejected the thinking request. Turn off thinking for this template or check the installed engine in Troubleshooting.".to_string());
        }
        // Best-effort legacy format.
        used_endpoint = "legacy";
        req_started = Instant::now();
        let legacy_body = json!({
            "prompt": prompt,
            "temperature": effective_temperature,
            "top_p": effective_top_p,
            "repeat_penalty": effective_repeat_penalty,
            "presence_penalty": effective_presence_penalty,
            "n_predict": max_tokens,
            "stream": stream,
            "cache_prompt": cache_prompt,
            "id_slot": slot_id
        });
        response = client
            .post(&url_legacy)
            .json(&legacy_body)
            .send()
            .map_err(|e| format!("HTTP request failed: {}", e))?;
    }

    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().unwrap_or_default();
        let max_body = std::env::var("LOCALSCRIBE_ENGINE_HTTP_ERROR_BODY_MAX")
            .ok()
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(2000);
        let body_trunc = truncate_for_log(&body, max_body);
        return Err(format!(
            "HTTP error: {} endpoint={} body={}",
            status, used_endpoint, body_trunc
        ));
    }

    let ttfb_ms = req_started.elapsed().as_millis() as u64;

    if stream {
        // Streaming mode: read SSE incrementally (line-by-line) so the UI can receive tokens promptly.
        let mut full_text = String::new();
        let mut reader: BufReader<Box<dyn std::io::Read>> = BufReader::new(Box::new(response));
        let mut line = String::new();
        let mut ttft_ms: Option<u64> = None;
        let mut stream_line_count: u64 = 0;
        let mut stream_data_events: u64 = 0;
        let mut stream_token_events: u64 = 0;
        let mut stream_done_received = false;
        let mut stream_json_parse_errors: u64 = 0;
        let mut stream_ignored_data_events: u64 = 0;
        let mut finish_reason: Option<String> = None;
        let mut thinking_text = String::new();
        let mut thinking_tokens: u64 = 0;

        loop {
            line.clear();
            let n = reader
                .read_line(&mut line)
                .map_err(|e| format!("Failed to read stream: {}", e))?;
            if n == 0 {
                break;
            }
            stream_line_count += 1;

            let l = line.trim_end_matches(['\r', '\n']);
            if !l.starts_with("data: ") {
                continue;
            }
            stream_data_events += 1;

            let data = l.strip_prefix("data: ").unwrap_or("").trim();
            if data == "[DONE]" {
                stream_done_received = true;
                if let Some(ref tx) = token_tx {
                    let _ = tx.blocking_send("[DONE]".to_string());
                }
                break;
            }

            if let Ok(chunk) = serde_json::from_str::<serde_json::Value>(data) {
                if let Some(reason) = chunk.get("choices").and_then(|c| c.get(0))
                    .and_then(|c| c.get("finish_reason")).and_then(|r| r.as_str()) {
                    finish_reason = Some(reason.to_string());
                }
                if let Some(reasoning) = response_reasoning(&chunk, true) {
                    let _ = app.emit("llm_reasoning", json!({ "runId": run_id, "token": reasoning }));
                    thinking_text.push_str(reasoning);
                    thinking_tokens += 1;
                    if thinking && thinking_tokens == MAX_THINKING_TOKENS && full_text.is_empty() {
                        // Closing the connection is what stops the engine.
                        drop(std::mem::replace(&mut reader, BufReader::new(Box::new(std::io::empty()))));
                        let next = match continue_after_thinking(&client, port, &request_body, &thinking_text) {
                            Some(response) => response,
                            None => {
                                request_body["chat_template_kwargs"] = json!({ "enable_thinking": false });
                                client.post(&url_chat).json(&request_body).send()
                                    .and_then(|response| response.error_for_status())
                                    .map_err(|e| format!("HTTP request failed: {}", e))?
                            }
                        };
                        reader = BufReader::new(Box::new(next));
                        finish_reason = None;
                        continue;
                    }
                }

                // OpenAI chat streaming: choices[0].delta.content
                if let Some(content) = chunk
                    .get("choices")
                    .and_then(|c| c.get(0))
                    .and_then(|c0| c0.get("delta"))
                    .and_then(|d| d.get("content"))
                    .and_then(|c| c.as_str())
                {
                    if content.is_empty() { continue; }
                    if ttft_ms.is_none() {
                        ttft_ms = Some(req_started.elapsed().as_millis() as u64);
                    }
                    stream_token_events += 1;
                    full_text.push_str(content);
                    if let Some(ref tx) = token_tx {
                        let _ = tx.blocking_send(content.to_string());
                    }
                    continue;
                }

                // Legacy streaming: content field at top-level
                if let Some(content) = chunk.get("content").and_then(|c| c.as_str()) {
                    if chunk.get("stop").and_then(|s| s.as_bool()) == Some(true) {
                        if chunk.get("stop_type").and_then(|s| s.as_str()) == Some("limit") {
                            finish_reason = Some("length".to_string());
                        }
                        stream_done_received = true;
                        if let Some(ref tx) = token_tx {
                            let _ = tx.blocking_send("[DONE]".to_string());
                        }
                        break;
                    }
                    if content.is_empty() { continue; }
                    if ttft_ms.is_none() {
                        ttft_ms = Some(req_started.elapsed().as_millis() as u64);
                    }
                    stream_token_events += 1;
                    full_text.push_str(content);
                    if let Some(ref tx) = token_tx {
                        let _ = tx.blocking_send(content.to_string());
                    }
                } else {
                    stream_ignored_data_events += 1;
                }
            } else {
                stream_json_parse_errors += 1;
            }
        }

        validate_thinking_completion(thinking, finish_reason.as_deref(), &full_text)?;
        Ok(InferenceCallResult {
            text: full_text,
            engine: Some(EngineRequestMetrics {
                endpoint: used_endpoint.to_string(),
                http_timeout_ms,
                ttfb_ms,
                ttft_ms,
                stream_line_count: Some(stream_line_count),
                stream_data_events: Some(stream_data_events),
                stream_token_events: Some(stream_token_events),
                stream_done_received: Some(stream_done_received),
                stream_json_parse_errors: Some(stream_json_parse_errors),
                stream_ignored_data_events: Some(stream_ignored_data_events),
            }),
        })
    } else {
        // Blocking mode: read full JSON response
        let json: serde_json::Value = response
            .json()
            .map_err(|e| format!("Failed to parse JSON: {}", e))?;

        let choice = json.get("choices").and_then(|c| c.get(0));
        validate_thinking_completion(
            thinking,
            choice.and_then(|c| c.get("finish_reason")).and_then(|r| r.as_str()),
            choice.and_then(|c| c.get("message")).and_then(|m| m.get("content"))
                .and_then(|c| c.as_str()).unwrap_or(""),
        )?;

        if let Some(reasoning) = response_reasoning(&json, false) {
            let _ = app.emit("llm_reasoning", json!({ "runId": run_id, "token": reasoning }));
        }

        // OpenAI chat: choices[0].message.content
        if let Some(content) = json
            .get("choices")
            .and_then(|c| c.get(0))
            .and_then(|c0| c0.get("message"))
            .and_then(|m| m.get("content"))
            .and_then(|c| c.as_str())
        {
            return Ok(InferenceCallResult {
                text: content.to_string(),
                engine: Some(EngineRequestMetrics {
                    endpoint: used_endpoint.to_string(),
                    http_timeout_ms,
                    ttfb_ms,
                    ttft_ms: None,
                    stream_line_count: None,
                    stream_data_events: None,
                    stream_token_events: None,
                    stream_done_received: None,
                    stream_json_parse_errors: None,
                    stream_ignored_data_events: None,
                }),
            });
        }

        // OpenAI completions: choices[0].text
        if let Some(content) = json
            .get("choices")
            .and_then(|c| c.get(0))
            .and_then(|c0| c0.get("text"))
            .and_then(|t| t.as_str())
        {
            return Ok(InferenceCallResult {
                text: content.to_string(),
                engine: Some(EngineRequestMetrics {
                    endpoint: used_endpoint.to_string(),
                    http_timeout_ms,
                    ttfb_ms,
                    ttft_ms: None,
                    stream_line_count: None,
                    stream_data_events: None,
                    stream_token_events: None,
                    stream_done_received: None,
                    stream_json_parse_errors: None,
                    stream_ignored_data_events: None,
                }),
            });
        }

        // Legacy: content at top-level
        if let Some(content) = json.get("content").and_then(|c| c.as_str()) {
            return Ok(InferenceCallResult {
                text: content.to_string(),
                engine: Some(EngineRequestMetrics {
                    endpoint: used_endpoint.to_string(),
                    http_timeout_ms,
                    ttfb_ms,
                    ttft_ms: None,
                    stream_line_count: None,
                    stream_data_events: None,
                    stream_token_events: None,
                    stream_done_received: None,
                    stream_json_parse_errors: None,
                    stream_ignored_data_events: None,
                }),
            });
        }

        Err("Invalid response format".to_string())
    }
}

// ============================================================================
// TROUBLESHOOTING COMMANDS
// ============================================================================

#[derive(Debug, Serialize, Deserialize)]
pub struct EngineStatus {
    pub running: bool,
    pub port: Option<u16>,
    pub backend: Option<String>,
    pub model_loaded: bool,
    pub model_path: Option<String>,
    pub n_gpu_layers: Option<String>,
    pub device: Option<String>,
    pub ctx_size: Option<u32>,
    pub threads: Option<u32>,
    pub parallel: Option<u32>,
    pub stability_mode: Option<String>,
    pub free_memory_mb: Option<u32>,
    pub total_memory_mb: Option<u32>,
}

/// Get current engine status for troubleshooting
#[tauri::command]
pub fn get_engine_status() -> Result<EngineStatus, String> {
    let guard = lock_inference_server(None, "get_engine_status")?;

    match guard.as_ref() {
        Some(InferenceServer::EngineBinary {
            port,
            backend,
            model_path,
            n_gpu_layers_arg,
            device,
            ctx_size,
            threads,
            parallel,
            stability_mode,
            free_memory_mb,
            total_memory_mb,
            ..
        }) => Ok(EngineStatus {
            running: true,
            port: Some(*port),
            backend: Some(match backend {
                EngineBackend::Vulkan => "vulkan".to_string(),
                EngineBackend::Metal => "metal".to_string(),
                EngineBackend::Cpu => "cpu".to_string(),
            }),
            model_loaded: true,
            model_path: Some(model_path.clone()),
            n_gpu_layers: n_gpu_layers_arg.clone(),
            device: device.clone(),
            ctx_size: Some(*ctx_size),
            threads: Some(*threads),
            parallel: Some(*parallel),
            stability_mode: stability_mode.clone(),
            free_memory_mb: *free_memory_mb,
            total_memory_mb: *total_memory_mb,
        }),
        None => Ok(EngineStatus {
            running: false,
            port: None,
            backend: None,
            model_loaded: false,
            model_path: None,
            n_gpu_layers: None,
            device: None,
            ctx_size: None,
            threads: None,
            parallel: None,
            stability_mode: None,
            free_memory_mb: None,
            total_memory_mb: None,
        }),
    }
}

#[tauri::command]
pub fn clear_llm_slot(slot_id: u32) -> Result<(), String> {
    let port = {
        let guard = lock_inference_server(None, "clear_llm_slot")?;
        match guard.as_ref() {
            Some(InferenceServer::EngineBinary { port, .. }) => *port,
            _ => return Ok(()),
        }
    };

    let url = format!("http://127.0.0.1:{}/slots/{}?action=erase", port, slot_id);
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_millis(10_000))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))?;

    let response = client
        .post(&url)
        .send()
        .map_err(|e| format!("Failed to erase slot {}: {}", slot_id, e))?;

    if response.status().is_success() {
        return Ok(());
    }

    let status = response.status();
    let body = response.text().unwrap_or_default();
    Err(format!(
        "Failed to erase slot {} (status={} body={})",
        slot_id,
        status,
        truncate_for_log(&body, 1000)
    ))
}

/// Stop the current inference engine (for restart)
#[tauri::command]
pub fn restart_engine() -> Result<(), String> {
    shutdown_inference_server("restart_engine")?;

    // Note: The frontend will call load_llm_model after this to reload
    Ok(())
}

/// Cancel an in-flight LLM run immediately by terminating the active inference process.
/// This is intentionally forceful to guarantee GPU/CPU inference stops right away.
#[tauri::command]
pub fn cancel_llm_run(app: tauri::AppHandle, run_id: Option<String>) -> Result<(), String> {
    let _ = append_perf_event(
        &app,
        json!({
            "ts_ms": now_epoch_ms(),
            "event": "run_cancel_requested",
            "run_id": run_id,
        }),
    );

    let mut guard = lock_inference_server(Some(&app), "cancel_llm_run")?;

    if let Some(server) = guard.take() {
        let previous = match &server {
            InferenceServer::EngineBinary {
                port,
                backend,
                model_path,
                n_gpu_layers_arg,
                device,
                ctx_size,
                threads,
                parallel,
                stability_mode,
                free_memory_mb,
                total_memory_mb,
                ..
            } => json!({
                "kind": "engine_http",
                "backend": match backend {
                    EngineBackend::Vulkan => "vulkan",
                    EngineBackend::Metal => "metal",
                    EngineBackend::Cpu => "cpu",
                },
                "port": port,
                "model_path": model_path,
                "n_gpu_layers_arg": n_gpu_layers_arg,
                "device": device,
                "ctx_size": ctx_size,
                "threads": threads,
                "parallel": parallel,
                "stability_mode": stability_mode,
                "free_memory_mb": free_memory_mb,
                "total_memory_mb": total_memory_mb,
            }),
        };

        match server {
            InferenceServer::EngineBinary { mut process, .. } => {
                let _ = process.kill();
                let _ = process.wait();
            }
        }

        let _ = append_perf_event(
            &app,
            json!({
                "ts_ms": now_epoch_ms(),
                "event": "server_stop",
                "reason": "cancel_llm_run",
                "run_id": run_id,
                "previous_server": previous,
            }),
        );
    }

    Ok(())
}

#[cfg(test)]
mod thinking_response_tests {
    use super::{prompt_with_closed_thinking, response_reasoning, validate_thinking_completion};
    use serde_json::json;

    #[test]
    fn separates_stream_and_blocking_reasoning_from_content() {
        let stream = json!({"choices": [{"delta": {"reasoning_content": "Synthetic thinking", "content": "Draft"}}]});
        let blocking = json!({"choices": [{"message": {"reasoning": "Synthetic thinking", "content": "Draft"}}]});
        assert_eq!(response_reasoning(&stream, true), Some("Synthetic thinking"));
        assert_eq!(response_reasoning(&blocking, false), Some("Synthetic thinking"));
        assert_eq!(response_reasoning(&stream, false), None);
        assert_eq!(response_reasoning(&json!({"choices": []}), true), None);
    }

    #[test]
    fn closes_thinking_only_when_the_prompt_opened_it() {
        assert_eq!(
            prompt_with_closed_thinking("<|im_start|>assistant\n<think>\n", " Synthetic plan. ").as_deref(),
            Some("<|im_start|>assistant\n<think>\nSynthetic plan.\n</think>\n\n"),
        );
        assert_eq!(prompt_with_closed_thinking("<|im_start|>assistant\n", "Synthetic plan."), None);
    }

    #[test]
    fn supports_reasoning_alias_with_null_primary_field() {
        let value = json!({"choices": [{"delta": {"reasoning_content": null, "reasoning": "Synthetic thinking"}}]});
        assert_eq!(response_reasoning(&value, true), Some("Synthetic thinking"));
    }

    #[test]
    fn never_marks_a_truncated_thinking_generation_complete() {
        let empty = validate_thinking_completion(true, Some("length"), "").unwrap_err();
        assert!(empty.contains("before a draft"));
        let partial = validate_thinking_completion(true, Some("length"), "Partial draft").unwrap_err();
        assert!(partial.contains("preserved"));
        assert!(validate_thinking_completion(true, Some("stop"), "Complete draft").is_ok());
        assert!(validate_thinking_completion(false, Some("length"), "Existing behavior").is_ok());
    }
}
