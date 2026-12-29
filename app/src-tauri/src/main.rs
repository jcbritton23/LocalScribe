// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use cpal::traits::{DeviceTrait, HostTrait};
use lazy_static::lazy_static;
use rand::{distributions::Alphanumeric, Rng};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashSet;
use std::fs::OpenOptions;
use std::io::Write;
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::Instant;
use std::time::{Duration, SystemTime};
use tauri::{Emitter, Manager};
use tokio::fs;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

mod compliance_log;
mod encryption;
mod llm;
mod residual_scanner;
mod secure_storage;
mod trial_usage;
mod uninstall_manager;
mod updater;


#[derive(Debug, Serialize, Deserialize)]
struct AudioDevice {
    name: String,
    is_default: bool,
    device_type: String,
    supported_configs: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
struct AudioDeviceList {
    input_devices: Vec<AudioDevice>,
    output_devices: Vec<AudioDevice>,
    host_name: String,
    total_inputs: usize,
    total_outputs: usize,
}

#[derive(Debug, Serialize, Deserialize)]
struct ClipboardRiskFlags {
    supported: bool,
    history_enabled: bool,
    cloud_sync_enabled: bool,
}

const SIDECAR_TOKEN_ENV_KEY: &str = "LOCALSCRIBE_SIDECAR_TOKEN";
const MAX_SETTINGS_FILE_BYTES: u64 = 5 * 1024 * 1024;
const MAX_BINARY_READ_BYTES: u64 = 100 * 1024 * 1024;
const MAX_SAVE_SETTINGS_BYTES: usize = 25 * 1024 * 1024;

lazy_static! {
    static ref ATTACHMENTS_SIDECAR_TOKEN: Mutex<String> = Mutex::new(String::new());
}

// Helper function to check if a port is already in use
fn port_in_use(port: &str) -> bool {
    TcpStream::connect(format!("127.0.0.1:{}", port)).is_ok()
}

fn generate_sidecar_token() -> String {
    rand::thread_rng()
        .sample_iter(&Alphanumeric)
        .take(48)
        .map(char::from)
        .collect()
}

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[cfg(target_os = "windows")]
fn hide_spawned_process_window(cmd: &mut Command) {
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(target_os = "windows"))]
fn hide_spawned_process_window(_cmd: &mut Command) {}

fn get_attachments_sidecar_token_value() -> String {
    if let Ok(raw) = std::env::var(SIDECAR_TOKEN_ENV_KEY) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }

    let mut guard = ATTACHMENTS_SIDECAR_TOKEN
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    if guard.is_empty() {
        *guard = generate_sidecar_token();
    }
    guard.clone()
}

fn env_truthy(value: &str) -> bool {
    matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "1" | "true" | "yes" | "on"
    )
}

fn attachments_file_log_enabled() -> bool {
    match std::env::var("LOCALSCRIBE_ATTACHMENTS_FILE_LOG") {
        Ok(raw) => env_truthy(&raw),
        Err(_) => cfg!(debug_assertions),
    }
}

fn sidecar_diagnostics_enabled() -> bool {
    match std::env::var("LOCALSCRIBE_SIDECAR_DIAGNOSTICS") {
        Ok(raw) => env_truthy(&raw),
        Err(_) => cfg!(debug_assertions),
    }
}

fn sidecar_diagnostics_log_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("logs").join("sidecar-startup.log"))
}

fn append_sidecar_diagnostic(app: &tauri::AppHandle, message: &str) {
    if !sidecar_diagnostics_enabled() {
        return;
    }

    let timestamp = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let line = format!("[{}] {}\n", timestamp, message);

    if let Some(path) = sidecar_diagnostics_log_path(app) {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
            let _ = file.write_all(line.as_bytes());
        }
    }
    #[cfg(debug_assertions)]
    eprintln!("[LocalScribe][SidecarDiag] {}", message);
}

fn log_child_exit(app: tauri::AppHandle, sidecar_name: &'static str, mut child: std::process::Child) {
    std::thread::spawn(move || match child.wait() {
        Ok(status) => append_sidecar_diagnostic(
            &app,
            &format!(
                "{} process exited. success={} code={:?}",
                sidecar_name,
                status.success(),
                status.code()
            ),
        ),
        Err(err) => append_sidecar_diagnostic(
            &app,
            &format!("Failed waiting for {} process exit: {}", sidecar_name, err),
        ),
    });
}

fn get_settings_allowed_roots(app: &tauri::AppHandle) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Ok(p) = app.path().app_data_dir() {
        roots.push(p);
    }
    if let Ok(p) = app.path().app_local_data_dir() {
        roots.push(p);
    }
    roots
}

fn normalize_path_lexical(path: &Path) -> PathBuf {
    use std::path::Component;

    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                let _ = normalized.pop();
            }
            Component::RootDir | Component::Prefix(_) | Component::Normal(_) => {
                normalized.push(component.as_os_str());
            }
        }
    }
    normalized
}

fn absolutize_path(path: &Path) -> Result<PathBuf, String> {
    if path.is_absolute() {
        return Ok(path.to_path_buf());
    }
    let cwd = std::env::current_dir().map_err(|e| format!("Failed to resolve current dir: {}", e))?;
    Ok(cwd.join(path))
}

fn is_settings_path_allowed(app: &tauri::AppHandle, candidate: &Path) -> Result<bool, String> {
    let candidate_abs = normalize_path_lexical(&absolutize_path(candidate)?);
    let allowed_roots = get_settings_allowed_roots(app);
    if allowed_roots.is_empty() {
        return Ok(false);
    }

    for root in allowed_roots {
        let root_abs = normalize_path_lexical(&absolutize_path(&root)?);
        if candidate_abs.starts_with(&root_abs) {
            return Ok(true);
        }
    }
    Ok(false)
}

#[tauri::command]
fn read_packaged_document(app: tauri::AppHandle, name: String) -> Result<String, String> {
    let allowed_names = ["LICENSE", "LICENSES.md", "DEPENDENCIES.md"];
    let requested = name.trim();
    if !allowed_names.contains(&requested) {
        return Err(format!("Unsupported packaged document: {}", requested));
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    let push_candidate_roots = |roots: &mut Vec<PathBuf>, base: &Path| {
        roots.push(base.join(requested));
        roots.push(base.join("_up_").join(requested));
        roots.push(base.join("_up_").join("_up_").join(requested));
        roots.push(
            base.join("Contents")
                .join("Resources")
                .join(requested),
        );
        roots.push(
            base.join("Contents")
                .join("Resources")
                .join("_up_")
                .join(requested),
        );
        roots.push(
            base.join("Contents")
                .join("Resources")
                .join("_up_")
                .join("_up_")
                .join(requested),
        );
    };
    let push_roots_with_ancestors = |roots: &mut Vec<PathBuf>, base: &Path| {
        let mut current: Option<&Path> = Some(base);
        let mut depth = 0usize;
        while let Some(path) = current {
            push_candidate_roots(roots, path);
            current = path.parent();
            depth += 1;
            if depth > 10 {
                break;
            }
        }
    };

    if let Ok(resource_dir) = app.path().resource_dir() {
        push_roots_with_ancestors(&mut candidates, &resource_dir);
    }

    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(exe_dir) = current_exe.parent() {
            push_roots_with_ancestors(&mut candidates, exe_dir);
        }
    }
    if let Ok(current_dir) = std::env::current_dir() {
        push_roots_with_ancestors(&mut candidates, &current_dir);
    }

    let mut seen = HashSet::<PathBuf>::new();
    for candidate in candidates {
        if !seen.insert(candidate.clone()) || !candidate.is_file() {
            continue;
        }
        match std::fs::read_to_string(&candidate) {
            Ok(content) => return Ok(content),
            Err(err) => {
                return Err(format!(
                    "Failed reading packaged document {} from {}: {}",
                    requested,
                    candidate.display(),
                    err
                ))
            }
        }
    }

    Err(format!("Packaged document not found: {}", requested))
}

fn ensure_settings_path_allowed(app: &tauri::AppHandle, path: &Path) -> Result<(), String> {
    if is_settings_path_allowed(app, path)? {
        return Ok(());
    }
    Err(format!(
        "Access denied: settings path is outside LocalScribe app data: {}",
        path.display()
    ))
}

fn sweep_export_temp_files(app: &tauri::App) {
    // Best-effort cleanup for crash leftovers. Only touches our own prefixed files.
    let Ok(app_data_dir) = app.path().app_data_dir() else {
        return;
    };
    let tmp_dir = app_data_dir.join("tmp");
    let Ok(entries) = std::fs::read_dir(&tmp_dir) else {
        return;
    };

    let now = SystemTime::now();
    let max_age = Duration::from_secs(60 * 10); // 10 minutes

    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !name.starts_with("localscribe-export-") || !name.ends_with(".pdf") {
            continue;
        }

        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let Ok(modified) = meta.modified() else {
            continue;
        };
        if now
            .duration_since(modified)
            .unwrap_or(Duration::from_secs(0))
            < max_age
        {
            continue;
        }

        let _ = std::fs::remove_file(&path);
    }
}

fn collect_packaged_runtime_roots(app: &tauri::AppHandle) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();

    if let Ok(resource_dir) = app.path().resource_dir() {
        roots.push(resource_dir.clone());
        roots.push(resource_dir.join("_up_"));
    }

    let mut deduped: Vec<PathBuf> = Vec::new();
    let mut seen = HashSet::<PathBuf>::new();
    for p in roots {
        if seen.insert(p.clone()) {
            deduped.push(p);
        }
    }
    deduped
}

fn collect_runtime_roots(app: &tauri::AppHandle) -> Vec<PathBuf> {
    if !cfg!(debug_assertions) {
        return collect_packaged_runtime_roots(app);
    }

    let mut roots: Vec<PathBuf> = Vec::new();

    if let Ok(resource_dir) = app.path().resource_dir() {
        roots.push(resource_dir);
        let resource_up_dir = roots
            .last()
            .cloned()
            .unwrap_or_default()
            .join("_up_");
        roots.push(resource_up_dir);
    }

    if let Ok(mut exe_dir) = std::env::current_exe().map(|p| {
        p.parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."))
    }) {
        roots.push(exe_dir.clone());
        roots.push(exe_dir.join("_up_"));
        for _ in 0..5 {
            let Some(parent) = exe_dir.parent().map(Path::to_path_buf) else {
                break;
            };
            roots.push(parent.clone());
            roots.push(parent.join("_up_"));
            exe_dir = parent;
        }
    }

    if let Ok(mut cwd) = std::env::current_dir() {
        roots.push(cwd.clone());
        roots.push(cwd.join("_up_"));
        for _ in 0..5 {
            let Some(parent) = cwd.parent().map(Path::to_path_buf) else {
                break;
            };
            roots.push(parent.clone());
            roots.push(parent.join("_up_"));
            cwd = parent;
        }
    }

    let mut deduped: Vec<PathBuf> = Vec::new();
    let mut seen = HashSet::<PathBuf>::new();
    for p in roots {
        if seen.insert(p.clone()) {
            deduped.push(p);
        }
    }
    deduped
}

fn resolve_attachments_sidecar_executable(app: &tauri::AppHandle) -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    let bundled_candidates: &[&str] = &[
        "runtime/sidecars/win-x64/attachments/localscribe-attachments/localscribe-attachments.exe",
    ];

    #[cfg(target_os = "macos")]
    let bundled_candidates: &[&str] = &[
        "runtime/sidecars/mac-universal/attachments/localscribe-attachments/localscribe-attachments",
        "runtime/sidecars/mac-arm64/attachments/localscribe-attachments/localscribe-attachments",
        "runtime/sidecars/mac-x64/attachments/localscribe-attachments/localscribe-attachments",
    ];

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let bundled_candidates: &[&str] = &[
        "runtime/sidecars/linux-x64/attachments/localscribe-attachments/localscribe-attachments",
    ];

    #[cfg(target_os = "windows")]
    let dev_candidates: &[&str] = &[
        "sidecars/win-x64/attachments/localscribe-attachments/localscribe-attachments.exe",
    ];

    #[cfg(target_os = "macos")]
    let dev_candidates: &[&str] = &[
        "sidecars/mac-universal/attachments/localscribe-attachments/localscribe-attachments",
        "sidecars/mac-arm64/attachments/localscribe-attachments/localscribe-attachments",
        "sidecars/mac-x64/attachments/localscribe-attachments/localscribe-attachments",
    ];

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let dev_candidates: &[&str] = &[
        "sidecars/linux-x64/attachments/localscribe-attachments/localscribe-attachments",
    ];

    if let Ok(raw) = std::env::var("LOCALSCRIBE_ATTACHMENTS_EXECUTABLE") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.exists() {
                return Some(p);
            }
            eprintln!(
                "[LocalScribe] LOCALSCRIBE_ATTACHMENTS_EXECUTABLE is set but not found: {}",
                p.display()
            );
        }
    }

    if !cfg!(debug_assertions) {
        return find_in_runtime_roots(app, bundled_candidates);
    }

    let mut candidates: Vec<&str> = Vec::with_capacity(bundled_candidates.len() + dev_candidates.len());
    candidates.extend_from_slice(bundled_candidates);
    candidates.extend_from_slice(dev_candidates);
    find_in_runtime_roots(app, &candidates)
}

fn find_in_runtime_roots(app: &tauri::AppHandle, rel_candidates: &[&str]) -> Option<PathBuf> {
    let roots = collect_runtime_roots(app);
    for root in roots {
        for rel in rel_candidates {
            let candidate = root.join(rel);
            if candidate.exists() {
                return Some(candidate);
            }
        }
    }
    None
}

fn validate_qpdf_candidate(path: &Path) -> bool {
    if ensure_executable_permissions(path).is_err() {
        return false;
    }

    let mut cmd = Command::new(path);
    hide_spawned_process_window(&mut cmd);
    cmd.arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn resolve_optional_runtime_file(
    app: &tauri::AppHandle,
    env_key: &str,
    rel_candidates: &[&str],
) -> Option<PathBuf> {
    if let Ok(raw) = std::env::var(env_key) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.exists() {
                return Some(p);
            }
            eprintln!(
                "[LocalScribe] {} is set but not found: {}",
                env_key,
                p.display()
            );
        }
    }

    find_in_runtime_roots(app, rel_candidates)
}

fn resolve_user_home_dir() -> Option<PathBuf> {
    if let Ok(raw) = std::env::var("USERPROFILE") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }

    let home_drive = std::env::var("HOMEDRIVE").ok();
    let home_path = std::env::var("HOMEPATH").ok();
    if let (Some(drive), Some(path)) = (home_drive, home_path) {
        let joined = format!("{}{}", drive.trim(), path.trim());
        if !joined.trim().is_empty() {
            return Some(PathBuf::from(joined));
        }
    }

    if let Ok(raw) = std::env::var("HOME") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }

    None
}

fn dir_contains_managed_models(path: &Path) -> bool {
    let direct_candidates = [
        "Qwen3.5-2B-Q4_K_M.gguf",
        "Qwen3.5-4B-Q4_K_M.gguf",
        "ggml-distil-small.en.bin",
        "ggml-medium-32-2.en.bin",
    ];

    for filename in direct_candidates {
        if path.join(filename).exists() || path.join("whispercpp").join(filename).exists() {
            return true;
        }
    }

    if let Ok(entries) = std::fs::read_dir(path) {
        for entry in entries.flatten() {
            let candidate = entry.path();
            if candidate
                .extension()
                .and_then(|ext| ext.to_str())
                .map(|ext| ext.eq_ignore_ascii_case("gguf"))
                .unwrap_or(false)
            {
                return true;
            }
        }
    }

    false
}

#[cfg(target_os = "windows")]
fn collect_windows_shared_models_dir_candidates() -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(raw) = std::env::var("APPDATA") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            candidates.push(
                PathBuf::from(trimmed)
                    .join("com.localscribe.desktop")
                    .join("models"),
            );
        }
    }

    if let Ok(raw) = std::env::var("LOCALAPPDATA") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            candidates.push(
                PathBuf::from(trimmed)
                    .join("com.localscribe.desktop")
                    .join("models"),
            );
        }
    }

    if let Some(home) = resolve_user_home_dir() {
        candidates.push(
            home.join("AppData")
                .join("Roaming")
                .join("com.localscribe.desktop")
                .join("models"),
        );
        candidates.push(
            home.join("AppData")
                .join("Local")
                .join("com.localscribe.desktop")
                .join("models"),
        );
    }

    let mut deduped: Vec<PathBuf> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for candidate in candidates {
        let key = candidate.to_string_lossy().to_lowercase();
        if seen.insert(key) {
            deduped.push(candidate);
        }
    }

    deduped
}

fn resolve_managed_models_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Ok(raw) = std::env::var("LOCALSCRIBE_MODELS_DIR") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(existing_shared_root) = collect_windows_shared_models_dir_candidates()
            .into_iter()
            .find(|candidate| dir_contains_managed_models(candidate))
        {
            return Some(existing_shared_root);
        }
    }

    if let Ok(app_data_dir) = app.path().app_data_dir() {
        let package_models_dir = app_data_dir.join("models");
        if dir_contains_managed_models(&package_models_dir) {
            return Some(package_models_dir);
        }
        return Some(package_models_dir);
    }

    if let Ok(raw) = std::env::var("LOCALAPPDATA") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return Some(
                PathBuf::from(trimmed)
                    .join("com.localscribe.desktop")
                    .join("models"),
            );
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Some(home) = resolve_user_home_dir() {
            return Some(
                home.join("Library")
                    .join("Application Support")
                    .join("com.localscribe.desktop")
                    .join("models"),
            );
        }
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        if let Ok(raw) = std::env::var("XDG_DATA_HOME") {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                return Some(
                    PathBuf::from(trimmed)
                        .join("com.localscribe.desktop")
                        .join("models"),
                );
            }
        }
        if let Some(home) = resolve_user_home_dir() {
            return Some(
                home.join(".local")
                    .join("share")
                    .join("com.localscribe.desktop")
                    .join("models"),
            );
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(home) = resolve_user_home_dir() {
            return Some(
                home.join("AppData")
                    .join("Local")
                    .join("com.localscribe.desktop")
                    .join("models"),
            );
        }
    }

    None
}

fn resolve_existing_stt_model_file(
    app: &tauri::AppHandle,
    env_key: &str,
    filename: &str,
) -> Option<PathBuf> {
    if let Ok(raw) = std::env::var(env_key) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.exists() {
                return Some(p);
            }
        }
    }

    if let Some(models_dir) = resolve_managed_models_dir(app) {
        let candidates = [
            models_dir.join(filename),
            models_dir.join("whispercpp").join(filename),
        ];
        for candidate in candidates {
            if candidate.exists() {
                return Some(candidate);
            }
        }
    }

    let rel_candidates = [
        format!("app/models/{}", filename),
        format!("models/{}", filename),
        format!("app_data/models/whispercpp/{}", filename),
    ];

    for root in collect_runtime_roots(app) {
        for rel in &rel_candidates {
            let candidate = root.join(rel);
            if candidate.exists() {
                return Some(candidate);
            }
        }
    }

    None
}

fn resolve_whisper_cli_for_attachments(app: &tauri::AppHandle) -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    let candidates: &[&str] = &[
        "app/bin/whispercpp/win-x64/whisper-cli.exe",
        "app/bin/whispercpp/win-x64/whisper.cpp.exe",
        "app/bin/whispercpp/win-x64/main.exe",
        "bin/whispercpp/win-x64/whisper-cli.exe",
        "bin/whispercpp/win-x64/whisper.cpp.exe",
        "bin/whispercpp/win-x64/main.exe",
    ];

    #[cfg(target_os = "macos")]
    let candidates: &[&str] = &[
        "app/bin/whispercpp/mac-universal/whisper-cli",
        "app/bin/whispercpp/mac-universal/whisper.cpp",
        "app/bin/whispercpp/mac-universal/main",
        "app/bin/whispercpp/mac-arm64/whisper-cli",
        "app/bin/whispercpp/mac-arm64/whisper.cpp",
        "app/bin/whispercpp/mac-arm64/main",
        "app/bin/whispercpp/mac-x64/whisper-cli",
        "app/bin/whispercpp/mac-x64/whisper.cpp",
        "app/bin/whispercpp/mac-x64/main",
        "bin/whispercpp/mac-universal/whisper-cli",
        "bin/whispercpp/mac-universal/whisper.cpp",
        "bin/whispercpp/mac-universal/main",
        "bin/whispercpp/mac-arm64/whisper-cli",
        "bin/whispercpp/mac-arm64/whisper.cpp",
        "bin/whispercpp/mac-arm64/main",
        "bin/whispercpp/mac-x64/whisper-cli",
        "bin/whispercpp/mac-x64/whisper.cpp",
        "bin/whispercpp/mac-x64/main",
    ];

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let candidates: &[&str] = &[
        "app/bin/whispercpp/linux-x64/whisper-cli",
        "app/bin/whispercpp/linux-x64/whisper.cpp",
        "app/bin/whispercpp/linux-x64/main",
        "bin/whispercpp/linux-x64/whisper-cli",
        "bin/whispercpp/linux-x64/whisper.cpp",
        "bin/whispercpp/linux-x64/main",
    ];

    resolve_optional_runtime_file(app, "LOCALSCRIBE_WHISPER_CLI_PATH", candidates)
}

fn resolve_ffmpeg_dir_for_attachments(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Ok(raw) = std::env::var("LOCALSCRIBE_FFMPEG_DIR") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let dir = PathBuf::from(trimmed);
            #[cfg(target_os = "windows")]
            let executable = dir.join("ffmpeg.exe");
            #[cfg(not(target_os = "windows"))]
            let executable = dir.join("ffmpeg");

            if executable.is_file() {
                return Some(dir);
            }
            eprintln!(
                "[LocalScribe] LOCALSCRIBE_FFMPEG_DIR is set but does not contain FFmpeg: {}",
                dir.display()
            );
        }
    }

    #[cfg(target_os = "windows")]
    let candidates: &[&str] = &[
        "app/bin/ffmpeg/win-x64/ffmpeg.exe",
        "bin/ffmpeg/win-x64/ffmpeg.exe",
    ];

    #[cfg(target_os = "macos")]
    let candidates: &[&str] = &[
        "app/bin/ffmpeg/mac-universal/ffmpeg",
        "app/bin/ffmpeg/mac-arm64/ffmpeg",
        "app/bin/ffmpeg/mac-x64/ffmpeg",
        "bin/ffmpeg/mac-universal/ffmpeg",
        "bin/ffmpeg/mac-arm64/ffmpeg",
        "bin/ffmpeg/mac-x64/ffmpeg",
    ];

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let candidates: &[&str] = &[
        "app/bin/ffmpeg/linux-x64/ffmpeg",
        "app/bin/ffmpeg/linux-arm64/ffmpeg",
        "bin/ffmpeg/linux-x64/ffmpeg",
        "bin/ffmpeg/linux-arm64/ffmpeg",
    ];

    find_in_runtime_roots(app, candidates)
        .and_then(|executable| executable.parent().map(Path::to_path_buf))
}

/// Where the bundled Tesseract is, unless the person has chosen their own.
fn resolve_tesseract_for_attachments(app: &tauri::AppHandle) -> Option<PathBuf> {
    if std::env::var("LOCALSCRIBE_TESSERACT_CMD").is_ok_and(|value| !value.trim().is_empty()) {
        return None;
    }

    find_in_runtime_roots(
        app,
        &[
            "app/bin/tesseract/mac-universal/tesseract",
            "bin/tesseract/mac-universal/tesseract",
            "app/bin/tesseract/win-x64/tesseract.exe",
            "bin/tesseract/win-x64/tesseract.exe",
        ],
    )
}

fn apply_attachments_tesseract_env(cmd: &mut Command, tesseract: &Option<PathBuf>) {
    let Some(executable) = tesseract else {
        return;
    };

    cmd.env("LOCALSCRIBE_TESSERACT_CMD", executable);
    // Tesseract otherwise looks for its language file where it was built.
    if let Some(directory) = executable.parent() {
        cmd.env("TESSDATA_PREFIX", directory.join("tessdata"));
    }
}

fn command_path_with_prepend(
    directory: &Path,
    inherited_path: Option<std::ffi::OsString>,
) -> std::ffi::OsString {
    let mut path = directory.as_os_str().to_os_string();
    if let Some(inherited) = inherited_path.filter(|value| !value.is_empty()) {
        path.push(if cfg!(target_os = "windows") {
            ";"
        } else {
            ":"
        });
        path.push(inherited);
    }
    path
}

fn apply_attachments_ffmpeg_env(cmd: &mut Command, ffmpeg_dir: &Option<PathBuf>) {
    let Some(directory) = ffmpeg_dir else {
        return;
    };

    cmd.env("LOCALSCRIBE_FFMPEG_DIR", directory);
    // The compiled attachments sidecar invokes `ffmpeg` and `ffprobe` by name.
    // Prepending the bundled directory lets it resolve both tools without a
    // system installation and preserves the rest of the inherited PATH.
    cmd.env(
        "PATH",
        command_path_with_prepend(directory, std::env::var_os("PATH")),
    );
}

#[cfg(test)]
mod ffmpeg_env_tests {
    use super::*;
    use std::ffi::OsStr;

    #[test]
    fn attachments_ffmpeg_env_prepends_bundled_directory() {
        let bundled_dir = PathBuf::from(if cfg!(target_os = "windows") {
            r"C:\LocalScribe\resources\_up_\bin\ffmpeg\win-x64"
        } else {
            "/Applications/LocalScribe.app/Contents/Resources/_up_/bin/ffmpeg/mac-universal"
        });
        let mut command = Command::new("unused-test-command");

        let previous_path = std::env::var_os("PATH");
        apply_attachments_ffmpeg_env(&mut command, &Some(bundled_dir.clone()));

        let ffmpeg_env = command
            .get_envs()
            .find(|(key, _)| *key == OsStr::new("LOCALSCRIBE_FFMPEG_DIR"))
            .and_then(|(_, value)| value)
            .expect("FFmpeg directory environment variable");
        assert_eq!(Path::new(ffmpeg_env), bundled_dir);

        let configured_path = command
            .get_envs()
            .find(|(key, _)| *key == OsStr::new("PATH"))
            .and_then(|(_, value)| value)
            .expect("configured PATH");
        assert_eq!(
            std::env::split_paths(configured_path).next().as_deref(),
            Some(bundled_dir.as_path())
        );
        assert_eq!(std::env::var_os("PATH"), previous_path);
    }

    #[test]
    fn attachments_tesseract_env_points_at_the_bundled_language_file() {
        let bundled = PathBuf::from("/Applications/LocalScribe.app/tesseract/tesseract");
        let mut command = Command::new("unused-test-command");
        apply_attachments_tesseract_env(&mut command, &None);
        assert_eq!(command.get_envs().count(), 0);

        apply_attachments_tesseract_env(&mut command, &Some(bundled.clone()));
        let value = |name: &str| {
            command
                .get_envs()
                .find(|(key, _)| *key == OsStr::new(name))
                .and_then(|(_, value)| value)
                .map(PathBuf::from)
        };
        assert_eq!(value("LOCALSCRIBE_TESSERACT_CMD"), Some(bundled));
        assert_eq!(
            value("TESSDATA_PREFIX"),
            Some(PathBuf::from("/Applications/LocalScribe.app/tesseract/tessdata"))
        );
    }
}

fn apply_attachments_stt_env(
    cmd: &mut Command,
    app_data_dir: &Option<PathBuf>,
    models_dir: &Option<PathBuf>,
    session_model_file: &Option<PathBuf>,
    live_model_file: &Option<PathBuf>,
    whisper_cli_path: &Option<PathBuf>,
) {
    cmd.env(
        "LOCALSCRIBE_ATTACHMENTS_FILE_LOG",
        if attachments_file_log_enabled() { "1" } else { "0" },
    );
    if let Some(p) = app_data_dir {
        cmd.env("LOCALSCRIBE_APP_DATA_DIR", p);
        let log_dir = p.join("logs");
        let _ = std::fs::create_dir_all(&log_dir);
        let log_file = log_dir.join("attachments_server.log");
        cmd.env("LOCALSCRIBE_ATTACHMENTS_LOG_FILE", log_file);
    } else {
        let fallback_log_dir = PathBuf::from("dev_logs");
        let _ = std::fs::create_dir_all(&fallback_log_dir);
        cmd.env(
            "LOCALSCRIBE_ATTACHMENTS_LOG_FILE",
            fallback_log_dir.join("attachments_server.log"),
        );
    }
    if let Some(p) = models_dir {
        let _ = std::fs::create_dir_all(p);
        cmd.env("LOCALSCRIBE_MODELS_DIR", p);
    }
    if let Some(p) = session_model_file {
        cmd.env("LOCALSCRIBE_STT_SESSION_MODEL_PATH", p);
    }
    if let Some(p) = live_model_file {
        cmd.env("LOCALSCRIBE_STT_LIVE_MODEL_PATH", p);
    }
    if let Some(p) = whisper_cli_path {
        cmd.env("LOCALSCRIBE_WHISPER_CLI_PATH", p);
    }
}

fn resolve_qpdf_executable(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Ok(raw) = std::env::var("LOCALSCRIBE_QPDF_PATH") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.exists() && validate_qpdf_candidate(&p) {
                return Some(p);
            }
        }
    }

    #[cfg(target_os = "windows")]
    let bundled_candidates = &[
        "qpdf/win-x64/qpdf.exe",
        "tools/qpdf/win-x64/qpdf.exe",
        "bin/qpdf/win-x64/qpdf.exe",
    ][..];

    #[cfg(target_os = "macos")]
    let bundled_candidates = &[
        "qpdf/mac-universal/qpdf",
        "qpdf/mac-universal/bin/qpdf",
        "qpdf/mac-arm64/qpdf",
        "qpdf/mac-arm64/bin/qpdf",
        "qpdf/mac-x64/qpdf",
        "qpdf/mac-x64/bin/qpdf",
        "tools/qpdf/mac-universal/qpdf",
    ][..];

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let bundled_candidates = &["qpdf/linux-x64/qpdf", "tools/qpdf/linux-x64/qpdf"][..];

    let roots = collect_runtime_roots(app);
    for root in roots {
        for rel in bundled_candidates {
            let candidate = root.join(rel);
            if candidate.exists() && validate_qpdf_candidate(&candidate) {
                return Some(candidate);
            }
        }
    }

    let mut cmd = Command::new("qpdf");
    hide_spawned_process_window(&mut cmd);
    if cmd.arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
    {
        return Some(PathBuf::from("qpdf"));
    }

    None
}

#[cfg(unix)]
fn ensure_executable_permissions(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;

    if path.as_os_str().is_empty() || path == Path::new("qpdf") {
        return Ok(());
    }

    let metadata = std::fs::metadata(path)
        .map_err(|e| format!("Failed to stat executable {}: {}", path.display(), e))?;
    let mut permissions = metadata.permissions();
    let mode = permissions.mode();
    if mode & 0o111 == 0 {
        permissions.set_mode(mode | 0o755);
        std::fs::set_permissions(path, permissions).map_err(|e| {
            format!(
                "Failed to update execute permissions for {}: {}",
                path.display(),
                e
            )
        })?;
    }
    Ok(())
}

#[cfg(not(unix))]
fn ensure_executable_permissions(_path: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(debug_assertions)]
fn command_works(cmd: &str, args: &[&str]) -> bool {
    let mut command = Command::new(cmd);
    hide_spawned_process_window(&mut command);
    command
        .args(args)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SidecarAuthProbe {
    Authorized,
    Unauthorized,
    Unknown,
}

fn probe_attachments_sidecar_auth(port: &str, token: &str) -> SidecarAuthProbe {
    if token.trim().is_empty() {
        return SidecarAuthProbe::Unknown;
    }

    let client = match reqwest::blocking::Client::builder()
        .timeout(Duration::from_millis(1200))
        .build()
    {
        Ok(c) => c,
        Err(_) => return SidecarAuthProbe::Unknown,
    };

    let url = format!("http://127.0.0.1:{}/stt/probe", port);
    match client
        .get(url)
        .header("x-localscribe-sidecar-token", token)
        .send()
    {
        Ok(response) => {
            if response.status().as_u16() == 401 {
                SidecarAuthProbe::Unauthorized
            } else if response.status().is_success() {
                SidecarAuthProbe::Authorized
            } else {
                SidecarAuthProbe::Unknown
            }
        }
        Err(_) => SidecarAuthProbe::Unknown,
    }
}

#[cfg(target_os = "windows")]
fn terminate_processes_by_patterns(patterns: &[&str]) {
    for pattern in patterns {
        let mut cmd = Command::new("taskkill");
        hide_spawned_process_window(&mut cmd);
        let _ = cmd
            .args(["/F", "/T", "/IM", pattern])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

#[cfg(target_os = "windows")]
fn terminate_python_processes_by_commandline_substrings(substrings: &[&str]) {
    let filters: Vec<String> = substrings
        .iter()
        .map(|s| s.replace('\\', "\\\\").replace('\'', "''").to_lowercase())
        .collect();
    if filters.is_empty() {
        return;
    }

    let clauses = filters
        .iter()
        .map(|needle| format!("($_.CommandLine -and $_.CommandLine.ToLower().Contains('{}'))", needle))
        .collect::<Vec<_>>()
        .join(" -or ");
    let script = format!(
        "Get-CimInstance Win32_Process | Where-Object {{ {} }} | ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }}",
        clauses
    );

    let mut cmd = Command::new("powershell");
    hide_spawned_process_window(&mut cmd);
    let _ = cmd
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(not(target_os = "windows"))]
fn terminate_processes_by_patterns(patterns: &[&str]) {
    for pattern in patterns {
        let _ = Command::new("pkill")
            .args(["-f", pattern])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

fn terminate_attachments_sidecars() {
    #[cfg(target_os = "windows")]
    {
        let patterns = &["localscribe-attachments.exe"][..];
        terminate_processes_by_patterns(patterns);
        terminate_python_processes_by_commandline_substrings(&[
            "packages\\attachments\\server\\start.py",
            "packages/attachments/server/start.py",
            "app\\..\\packages\\attachments\\server\\start.py",
            "app/../packages/attachments/server/start.py",
        ]);
        return;
    }

    #[cfg(not(target_os = "windows"))]
    let patterns = &[
        "localscribe-attachments",
        "attachments/server/start.py",
    ][..];

    #[cfg(not(target_os = "windows"))]
    terminate_processes_by_patterns(patterns);
}

fn terminate_backend_sidecars() {
    #[cfg(target_os = "windows")]
    let patterns = &["localscribe-backend.exe"][..];

    #[cfg(not(target_os = "windows"))]
    let patterns = &["localscribe-backend", "llm/server/main.py"][..];

    terminate_processes_by_patterns(patterns);
}

#[cfg(debug_assertions)]
fn resolve_python_executable(app: &tauri::AppHandle, script_path: Option<&Path>) -> Option<String> {
    if let Ok(raw) = std::env::var("LOCALSCRIBE_PYTHON") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }

    // Bundle-first: if a colocated venv exists next to the sidecar script, prefer it.
    if let Some(script) = script_path {
        if let Some(server_dir) = script.parent() {
            #[cfg(target_os = "windows")]
            let venv_candidates = [
                server_dir.join(".venv").join("Scripts").join("python.exe"),
                server_dir.join("venv").join("Scripts").join("python.exe"),
            ];

            #[cfg(not(target_os = "windows"))]
            let venv_candidates = [
                server_dir.join(".venv").join("bin").join("python"),
                server_dir.join("venv").join("bin").join("python"),
            ];

            for p in venv_candidates {
                if p.exists() {
                    return Some(p.to_string_lossy().to_string());
                }
            }
        }
    }

    if let Some(p) = resolve_optional_runtime_file(
        app,
        "LOCALSCRIBE_PYTHON_PATH",
        &[
            "runtime/python/win-x64/python.exe",
            "runtime/python/win-x64/python/python.exe",
            "runtime/python/mac-universal/bin/python3",
            "runtime/python/mac-arm64/bin/python3",
            "runtime/python/mac-x64/bin/python3",
            "runtime/python/linux-x64/bin/python3",
            "python/python.exe",
            "python/win-x64/python.exe",
            "python/bin/python3",
            "python/bin/python",
        ],
    ) {
        return Some(p.to_string_lossy().to_string());
    }

    #[cfg(target_os = "windows")]
    {
        if command_works("python", &["--version"]) {
            return Some("python".to_string());
        }
        if command_works("py", &["-3", "--version"]) {
            return Some("py".to_string());
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        if command_works("python3", &["--version"]) {
            return Some("python3".to_string());
        }
        if command_works("python", &["--version"]) {
            return Some("python".to_string());
        }
    }

    None
}

#[cfg(target_os = "windows")]
fn configure_windows_process_identity_and_dpi() {
    use windows::core::HSTRING;
    use windows::Win32::UI::HiDpi::{
        SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    };
    use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;

    let app_id = std::env::var("LOCALSCRIBE_APP_USER_MODEL_ID")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "com.localscribe.desktop".to_string());

    // Process-local only. Must run before any UI is created.
    let app_id_h = HSTRING::from(app_id.clone());
    if let Err(err) = unsafe { SetCurrentProcessExplicitAppUserModelID(&app_id_h) } {
        eprintln!(
            "[LocalScribe] Failed to set AppUserModelID '{}': {}",
            app_id, err
        );
    } else {
        eprintln!("[LocalScribe] AppUserModelID set to '{}'", app_id);
    }

    // Force per-monitor v2 DPI awareness for crisp scaling on mixed-DPI setups.
    match unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) } {
        Ok(_) => eprintln!("[LocalScribe] Process DPI awareness set to PerMonitorV2."),
        Err(err) => eprintln!(
            "[LocalScribe] SetProcessDpiAwarenessContext(PerMonitorV2) not applied: {}",
            err
        ),
    }
}

#[cfg(target_os = "windows")]
fn apply_windows_runtime_taskbar_icon(app: &tauri::App) {
    let icon_candidates = &[
        "public/assets/windows-taskbar-icon.png",
        "assets/windows-taskbar-icon.png",
        "app/public/assets/windows-taskbar-icon.png",
    ];
    let Some(window) = app.get_webview_window("main") else {
        eprintln!("[LocalScribe] main window missing; cannot apply runtime icon.");
        return;
    };

    if let Some(icon_path) = resolve_optional_runtime_file(
        &app.handle(),
        "LOCALSCRIBE_WINDOWS_TASKBAR_ICON",
        icon_candidates,
    ) {
        match tauri::image::Image::from_path(&icon_path) {
            Ok(icon) => {
                if let Err(err) = window.set_icon(icon) {
                    eprintln!(
                        "[LocalScribe] Failed to apply runtime taskbar icon {}: {}",
                        icon_path.display(),
                        err
                    );
                } else {
                    eprintln!(
                        "[LocalScribe] Applied runtime taskbar icon from {}",
                        icon_path.display()
                    );
                    return;
                }
            }
            Err(err) => {
                eprintln!(
                    "[LocalScribe] Failed to load runtime taskbar PNG {}: {}",
                    icon_path.display(),
                    err
                );
            }
        }
    } else {
        eprintln!("[LocalScribe] Windows taskbar PNG icon not found; falling back to default icon.");
    }

    if let Some(icon) = app.default_window_icon() {
        if let Err(err) = window.set_icon(icon.clone()) {
            eprintln!("[LocalScribe] Failed to apply default window icon fallback: {}", err);
        } else {
            eprintln!("[LocalScribe] Applied default window icon fallback.");
        }
    } else {
        eprintln!("[LocalScribe] No default window icon available for fallback.");
    }
}

fn main() {
    let boot_start = Instant::now();
    eprintln!(
        "[LocalScribe] tauri main() start +0ms (pid={})",
        std::process::id()
    );

    #[cfg(target_os = "windows")]
    configure_windows_process_identity_and_dpi();

    // Respect explicit WebView2 browser arguments when the user or environment
    // needs them, but do not force software rendering for packaged builds.
    // The unconditional "--disable-gpu" fallback degraded font rendering in MSIX.
    #[cfg(target_os = "windows")]
    {
        if std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_ok() {
            eprintln!(
                "[LocalScribe] WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS already set: {:?}",
                std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default()
            );
        } else {
            eprintln!("[LocalScribe] WebView2 using default GPU-capable rendering path.");
        }
    }

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_biometry::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_clipboard_x::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }));

    builder.setup(move |app| {
            eprintln!(
                "[LocalScribe] setup() enter +{}ms",
                boot_start.elapsed().as_millis()
            );

            // Cleanup any crash leftovers from previous runs (best-effort; safe prefix filter).
            sweep_export_temp_files(app);

            // Initialize updater manager
            let mut updater_manager = updater::UpdaterManager::new();
            if let Err(e) = updater_manager.initialize(&app.handle()) {
                eprintln!("[LocalScribe] Failed to initialize updater: {}", e);
            }
            app.manage(updater_manager);

            // 1) Get the main window (created by Tauri from tauri.conf.json)
            #[cfg(debug_assertions)]
            {
                let win = app.get_webview_window("main").expect("Failed to get main window");
                eprintln!(
                    "[LocalScribe] main window acquired +{}ms",
                    boot_start.elapsed().as_millis()
                );
                // 2) Open devtools in dev to see console errors
                win.open_devtools();
            }

            // Allow devtools in release builds via env var for debugging
            #[cfg(not(debug_assertions))]
            {
                if std::env::var("LOCALSCRIBE_DEVTOOLS").map(|v| v == "1").unwrap_or(false) {
                    if let Some(win) = app.get_webview_window("main") {
                        win.open_devtools();
                        eprintln!("[LocalScribe] DevTools opened (LOCALSCRIBE_DEVTOOLS=1).");
                    }
                }
            }

            #[cfg(target_os = "windows")]
            apply_windows_runtime_taskbar_icon(app);

            // 3) HTML5 drag and drop is handled entirely by the frontend

            let attachments_port =
                std::env::var("VITE_ATTACHMENTS_PORT").unwrap_or_else(|_| "43319".into());

            // 4) Ensure attachments sidecar is running and auto-restart it if it dies.
            // This keeps /stt/stream reachable even after native/model crashes.
            let spawn_attachments = std::env::var("SPAWN_ATTACHMENTS_SIDECAR")
                .map(|v| v != "0")
                .unwrap_or(true);
            if spawn_attachments {
                let attachments_sidecar_token = get_attachments_sidecar_token_value();
                let attachments_app_data_dir = app.path().app_data_dir().ok();
                let attachments_models_dir = resolve_managed_models_dir(&app.handle());
                let attachments_session_model_file = resolve_existing_stt_model_file(
                    &app.handle(),
                    "LOCALSCRIBE_STT_SESSION_MODEL_PATH",
                    "ggml-medium-32-2.en.bin",
                );
                let attachments_live_model_file = resolve_existing_stt_model_file(
                    &app.handle(),
                    "LOCALSCRIBE_STT_LIVE_MODEL_PATH",
                    "ggml-distil-small.en.bin",
                );
                let attachments_whisper_cli_path = resolve_whisper_cli_for_attachments(&app.handle());
                let attachments_ffmpeg_dir = resolve_ffmpeg_dir_for_attachments(&app.handle());
                let attachments_tesseract = resolve_tesseract_for_attachments(&app.handle());
                let supervisor_file_log_enabled = std::env::var("LOCALSCRIBE_ATTACHMENTS_SUPERVISOR_LOG")
                    .map(|v| matches!(
                        v.trim().to_ascii_lowercase().as_str(),
                        "1" | "true" | "yes" | "on"
                    ))
                    .unwrap_or(false);
                let mut attachments_supervisor_started = false;

                #[cfg(debug_assertions)]
                if let Some(attachments_script) = resolve_optional_runtime_file(
                    &app.handle(),
                    "LOCALSCRIBE_ATTACHMENTS_SCRIPT",
                    &[
                        // Bundled resource-first candidates
                        "packages/attachments/server/start.py",
                        "attachments/server/start.py",
                        "resources/attachments/start.py",
                        "attachments/start.py",
                        // Dev/repo candidates
                        "packages/attachments/server/start.py",
                        "../packages/attachments/server/start.py",
                        "../../packages/attachments/server/start.py",
                    ],
                ) {
                    if let Some(py_cmd) = resolve_python_executable(&app.handle(), Some(&attachments_script)) {
                        let attachments_port_for_loop = attachments_port.clone();
                        let attachments_script_for_loop = attachments_script.clone();
                        let attachments_sidecar_token_for_loop = attachments_sidecar_token.clone();
                        let attachments_app_data_dir_for_loop = attachments_app_data_dir.clone();
                        let attachments_models_dir_for_loop = attachments_models_dir.clone();
                        let attachments_session_model_file_for_loop = attachments_session_model_file.clone();
                        let attachments_live_model_file_for_loop = attachments_live_model_file.clone();
                        let attachments_whisper_cli_path_for_loop = attachments_whisper_cli_path.clone();
                        let attachments_ffmpeg_dir_for_loop = attachments_ffmpeg_dir.clone();
                        let attachments_tesseract_for_loop = attachments_tesseract.clone();
                        std::thread::spawn(move || {
                            let mut unauthorized_probe_streak: u8 = 0;
                            loop {
                                if port_in_use(&attachments_port_for_loop) {
                                    match probe_attachments_sidecar_auth(
                                        &attachments_port_for_loop,
                                        &attachments_sidecar_token_for_loop,
                                    ) {
                                        SidecarAuthProbe::Authorized => {
                                            unauthorized_probe_streak = 0;
                                        }
                                        SidecarAuthProbe::Unauthorized => {
                                            unauthorized_probe_streak = unauthorized_probe_streak.saturating_add(1);
                                            if unauthorized_probe_streak >= 3 {
                                                eprintln!(
                                                    "[LocalScribe] Attachments sidecar auth mismatch on port {}. Restarting sidecar.",
                                                    attachments_port_for_loop
                                                );
                                                terminate_attachments_sidecars();
                                                unauthorized_probe_streak = 0;
                                                std::thread::sleep(Duration::from_millis(350));
                                            }
                                        }
                                        SidecarAuthProbe::Unknown => {
                                            unauthorized_probe_streak = 0;
                                        }
                                    }
                                } else {
                                    unauthorized_probe_streak = 0;
                                    let mut cmd = Command::new(&py_cmd);
                                    hide_spawned_process_window(&mut cmd);
                                    #[cfg(target_os = "windows")]
                                    {
                                        if py_cmd.eq_ignore_ascii_case("py") {
                                            cmd.arg("-3");
                                        }
                                    }
                                    cmd.arg(&attachments_script_for_loop)
                                        .env("VITE_ATTACHMENTS_PORT", &attachments_port_for_loop)
                                        .env(SIDECAR_TOKEN_ENV_KEY, &attachments_sidecar_token_for_loop);
                                    apply_attachments_stt_env(
                                        &mut cmd,
                                        &attachments_app_data_dir_for_loop,
                                        &attachments_models_dir_for_loop,
                                        &attachments_session_model_file_for_loop,
                                        &attachments_live_model_file_for_loop,
                                        &attachments_whisper_cli_path_for_loop,
                                    );
                                    apply_attachments_ffmpeg_env(&mut cmd, &attachments_ffmpeg_dir_for_loop);
                                    apply_attachments_tesseract_env(&mut cmd, &attachments_tesseract_for_loop);

                                    if supervisor_file_log_enabled {
                                        if let Ok(log_file) = OpenOptions::new()
                                            .create(true)
                                            .append(true)
                                            .open("attachments_sidecar_supervisor.log")
                                        {
                                            if let Ok(err_file) = log_file.try_clone() {
                                                cmd.stdout(Stdio::from(log_file)).stderr(Stdio::from(err_file));
                                            } else {
                                                cmd.stdout(Stdio::null()).stderr(Stdio::null());
                                            }
                                        } else {
                                            cmd.stdout(Stdio::null()).stderr(Stdio::null());
                                        }
                                    } else {
                                        cmd.stdout(Stdio::null()).stderr(Stdio::null());
                                    }

                                    let _ = cmd.spawn();
                                }
                                std::thread::sleep(Duration::from_secs(2));
                            }
                        });
                        attachments_supervisor_started = true;
                    } else {
                        eprintln!(
                            "[LocalScribe] Python runtime not found for attachments sidecar. Set LOCALSCRIBE_PYTHON/LOCALSCRIBE_PYTHON_PATH or bundle a runtime."
                        );
                    }
                }

                if !attachments_supervisor_started {
                    if let Some(attachments_executable) =
                        resolve_attachments_sidecar_executable(&app.handle())
                    {
                        append_sidecar_diagnostic(
                            &app.handle(),
                            &format!(
                                "Resolved attachments sidecar executable: {} (port {})",
                                attachments_executable.display(),
                                attachments_port
                            ),
                        );
                        let attachments_port_for_loop = attachments_port.clone();
                        let attachments_sidecar_token_for_loop = attachments_sidecar_token.clone();
                        let attachments_executable_for_loop = attachments_executable.clone();
                        let attachments_app_data_dir_for_loop = attachments_app_data_dir.clone();
                        let attachments_models_dir_for_loop = attachments_models_dir.clone();
                        let attachments_session_model_file_for_loop = attachments_session_model_file.clone();
                        let attachments_live_model_file_for_loop = attachments_live_model_file.clone();
                        let attachments_whisper_cli_path_for_loop = attachments_whisper_cli_path.clone();
                        let attachments_ffmpeg_dir_for_loop = attachments_ffmpeg_dir.clone();
                        let attachments_tesseract_for_loop = attachments_tesseract.clone();
                        let app_handle_for_loop = app.handle().clone();
                        std::thread::spawn(move || {
                            let mut unauthorized_probe_streak: u8 = 0;
                            loop {
                                if port_in_use(&attachments_port_for_loop) {
                                    match probe_attachments_sidecar_auth(
                                        &attachments_port_for_loop,
                                        &attachments_sidecar_token_for_loop,
                                    ) {
                                        SidecarAuthProbe::Authorized => {
                                            unauthorized_probe_streak = 0;
                                        }
                                        SidecarAuthProbe::Unauthorized => {
                                            unauthorized_probe_streak = unauthorized_probe_streak.saturating_add(1);
                                            if unauthorized_probe_streak >= 3 {
                                                append_sidecar_diagnostic(
                                                    &app_handle_for_loop,
                                                    &format!(
                                                        "Attachments sidecar auth mismatch on port {}; terminating for restart.",
                                                        attachments_port_for_loop
                                                    ),
                                                );
                                                eprintln!(
                                                    "[LocalScribe] Attachments sidecar auth mismatch on port {}. Restarting sidecar.",
                                                    attachments_port_for_loop
                                                );
                                                terminate_attachments_sidecars();
                                                unauthorized_probe_streak = 0;
                                                std::thread::sleep(Duration::from_millis(350));
                                            }
                                        }
                                        SidecarAuthProbe::Unknown => {
                                            unauthorized_probe_streak = 0;
                                        }
                                    }
                                } else {
                                    unauthorized_probe_streak = 0;
                                    let mut cmd = Command::new(&attachments_executable_for_loop);
                                    hide_spawned_process_window(&mut cmd);
                                    cmd.env("VITE_ATTACHMENTS_PORT", &attachments_port_for_loop)
                                        .env(SIDECAR_TOKEN_ENV_KEY, &attachments_sidecar_token_for_loop);
                                    apply_attachments_stt_env(
                                        &mut cmd,
                                        &attachments_app_data_dir_for_loop,
                                        &attachments_models_dir_for_loop,
                                        &attachments_session_model_file_for_loop,
                                        &attachments_live_model_file_for_loop,
                                        &attachments_whisper_cli_path_for_loop,
                                    );
                                    apply_attachments_ffmpeg_env(&mut cmd, &attachments_ffmpeg_dir_for_loop);
                                    apply_attachments_tesseract_env(&mut cmd, &attachments_tesseract_for_loop);

                                    // Keep logs off disk by default; allow opt-in via env for debugging.
                                    if supervisor_file_log_enabled {
                                        if let Ok(log_file) = OpenOptions::new()
                                            .create(true)
                                            .append(true)
                                            .open("attachments_sidecar_supervisor.log")
                                        {
                                            if let Ok(err_file) = log_file.try_clone() {
                                                cmd.stdout(Stdio::from(log_file)).stderr(Stdio::from(err_file));
                                            } else {
                                                cmd.stdout(Stdio::null()).stderr(Stdio::null());
                                            }
                                        } else {
                                            cmd.stdout(Stdio::null()).stderr(Stdio::null());
                                        }
                                    } else {
                                        cmd.stdout(Stdio::null()).stderr(Stdio::null());
                                    }

                                    match cmd.spawn() {
                                        Ok(child) => {
                                            append_sidecar_diagnostic(
                                                &app_handle_for_loop,
                                                &format!(
                                                    "Spawned attachments sidecar pid={} from {}",
                                                    child.id(),
                                                    attachments_executable_for_loop.display()
                                                ),
                                            );
                                            log_child_exit(
                                                app_handle_for_loop.clone(),
                                                "Attachments sidecar",
                                                child,
                                            );
                                        }
                                        Err(e) => {
                                            append_sidecar_diagnostic(
                                                &app_handle_for_loop,
                                                &format!(
                                                    "Failed to spawn attachments sidecar executable ({}): {}",
                                                    attachments_executable_for_loop.display(),
                                                    e
                                                ),
                                            );
                                        }
                                    }
                                }
                                std::thread::sleep(Duration::from_secs(2));
                            }
                        });
                        attachments_supervisor_started = true;
                    }
                }

                if !attachments_supervisor_started {
                    #[cfg(debug_assertions)]
                    {
                        eprintln!(
                            "[LocalScribe] Attachments sidecar not found. Set LOCALSCRIBE_ATTACHMENTS_EXECUTABLE or LOCALSCRIBE_ATTACHMENTS_SCRIPT to enable auto-start."
                        );
                    }
                    #[cfg(not(debug_assertions))]
                    {
                        append_sidecar_diagnostic(
                            &app.handle(),
                            "Attachments sidecar executable not found in runtime roots. Release build requires compiled sidecars.",
                        );
                        eprintln!(
                            "[LocalScribe] Attachments sidecar executable not found in runtime roots. Release build requires compiled sidecars."
                        );
                    }
                }
            }

            eprintln!(
                "[LocalScribe] emitted attachments:starting +{}ms (port={})",
                boot_start.elapsed().as_millis(),
                attachments_port
            );
            // 7) Log that we're ready
            #[cfg(debug_assertions)]
            println!("[LocalScribe] Setup complete - window should load from tauri.conf.json");
            eprintln!(
                "[LocalScribe] setup() exit +{}ms",
                boot_start.elapsed().as_millis()
            );

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            encryption::save_language_library_item,
            encryption::load_language_library_item,
            encryption::delete_language_library_item,
            encryption::list_language_library_items,
            encryption::get_app_data_dir,
            // Secure storage (OS keychain / credential manager)
            secure_storage::store_secure_data,
            secure_storage::get_secure_data,
            secure_storage::remove_secure_data,
            // Settings + utility commands
            force_app_exit,
            file_exists,
            load_settings,
            read_binary_file,
            save_settings,
            save_user_export_file,
            settings_changed,
            encrypt_pdf_with_qpdf,
            get_clipboard_risk_flags,
            // Updater commands
            updater::check_for_updates,
            updater::install_update,
            updater::open_store_updates,
            updater::get_platform_info,
            // HIPAA compliance log (encrypted local vault)
            compliance_log::compliance_log_unlock,
            compliance_log::compliance_log_autounlock,
            compliance_log::compliance_log_is_unlocked,
            compliance_log::compliance_log_append,
            compliance_log::compliance_log_list,
            compliance_log::compliance_log_integrity_check,
            compliance_log::compliance_log_get_archive_location,
            compliance_log::compliance_log_set_archive_location,
            compliance_log::compliance_log_clear,
            compliance_log::compliance_log_list_quarantine_backups,
            compliance_log::compliance_log_archive_quarantine_backups,
            compliance_log::compliance_log_inspect_quarantine_backups,
            compliance_log::compliance_log_merge_quarantine_backups,
            compliance_log::compliance_log_restore_quarantine_backups,
            compliance_log::compliance_log_open_quarantine_folder,
            compliance_log::compliance_log_reveal_quarantine_backup,
            compliance_log::compliance_log_delete_quarantine_backups,
            compliance_log::compliance_log_export_quarantine_backups,
            // Audio device enumeration
            list_audio_devices,
            // LLM commands
            llm::runner::load_llm_model,
            llm::runner::run_llm,
            llm::runner::clear_llm_slot,
            llm::runner::get_engine_status,
            llm::runner::restart_engine,
            llm::runner::cancel_llm_run,
            llm::picture_reader::read_picture_with_model,
            llm::picture_reader::cancel_picture_reading,
            llm::hardware::list_gpu_devices,
            llm::hardware::get_system_hardware_info,
            llm::hardware::reload_model_with_engine,
            llm::model_scanner::scan_models,
            llm::model_scanner::delete_model,
            // Uninstall commands
            uninstall_manager::initiate_uninstall,
            uninstall_manager::get_uninstall_info,
            // Compliance self-audit (residual scanner + device fingerprint)
            residual_scanner::scan_for_residual_token,
            residual_scanner::get_device_fingerprint,
            open_system_microphone_settings,
            read_packaged_document,
            get_attachments_sidecar_token,
            restart_attachments_sidecar,
            trial_usage::get_trial_usage_ledger,
            trial_usage::store_trial_usage_ledger
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_app, event| {
            // Quitting from the Dock or menu, logging out or shutting down must not leave the model running.
            if let tauri::RunEvent::Exit = event {
                stop_helper_processes("app_exit");
            }
        });
}

#[tauri::command]
fn get_attachments_sidecar_token() -> String {
    get_attachments_sidecar_token_value()
}

#[tauri::command]
fn restart_attachments_sidecar() -> Result<bool, String> {
    terminate_attachments_sidecars();
    Ok(true)
}

fn stop_helper_processes(reason: &str) {
    let _ = llm::runner::shutdown_inference_server(reason);
    terminate_backend_sidecars();
    terminate_attachments_sidecars();
}

/// Force the app process to exit immediately. Called after frontend cleanup on quit.
#[tauri::command]
fn force_app_exit(app: tauri::AppHandle) {
    stop_helper_processes("force_app_exit");
    let _ = app.exit(0);
    // Fallback if exit() doesn't terminate (e.g. on some Windows setups)
    std::process::exit(0);
}

/// Check if a file exists at the given path
#[tauri::command]
async fn file_exists(app: tauri::AppHandle, path: String) -> Result<bool, String> {
    let p = PathBuf::from(path);
    if !is_settings_path_allowed(&app, &p)? {
        return Ok(false);
    }
    Ok(p.exists())
}

/// Load a UTF-8 settings file contents
#[tauri::command]
async fn load_settings(app: tauri::AppHandle, path: String) -> Result<String, String> {
    let p = PathBuf::from(&path);
    ensure_settings_path_allowed(&app, &p)?;
    let meta = fs::metadata(&p)
        .await
        .map_err(|e| format!("Failed to stat settings file {}: {}", path, e))?;
    if !meta.is_file() {
        return Err(format!("Settings path is not a file: {}", path));
    }
    if meta.len() > MAX_SETTINGS_FILE_BYTES {
        return Err(format!(
            "Settings file exceeds max size ({} bytes): {}",
            MAX_SETTINGS_FILE_BYTES, path
        ));
    }

    fs::read_to_string(&p)
        .await
        .map_err(|e| format!("Failed to read settings file {}: {}", path, e))
}

/// Read a binary file and return bytes.
/// Used for native drag/drop file paths when HTML5 file payload is unavailable.
#[tauri::command]
async fn read_binary_file(path: String) -> Result<Vec<u8>, String> {
    let p = PathBuf::from(&path);
    let meta = fs::metadata(&p)
        .await
        .map_err(|e| format!("Failed to stat file {}: {}", path, e))?;
    if !meta.is_file() {
        return Err(format!("Path is not a file: {}", path));
    }
    if meta.len() > MAX_BINARY_READ_BYTES {
        return Err(format!(
            "File exceeds max read size ({} bytes): {}",
            MAX_BINARY_READ_BYTES, path
        ));
    }

    fs::read(&p)
        .await
        .map_err(|e| format!("Failed to read file {}: {}", path, e))
}

/// Save a UTF-8 settings file contents (creates or overwrites)
#[tauri::command]
async fn save_settings(app: tauri::AppHandle, path: String, contents: String) -> Result<(), String> {
    if contents.len() > MAX_SAVE_SETTINGS_BYTES {
        return Err(format!(
            "Settings payload exceeds max size ({} bytes): {}",
            MAX_SAVE_SETTINGS_BYTES, path
        ));
    }

    let p = PathBuf::from(&path);
    ensure_settings_path_allowed(&app, &p)?;
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).await.map_err(|e| {
            format!(
                "Failed to create settings directory {}: {}",
                parent.display(),
                e
            )
        })?;
    }
    fs::write(&p, contents)
        .await
        .map_err(|e| format!("Failed to write settings file {}: {}", p.display(), e))
}

/// Save a UTF-8 user-export file to a user-selected path outside app data.
#[tauri::command]
async fn save_user_export_file(path: String, contents: String) -> Result<(), String> {
    if contents.len() > MAX_SAVE_SETTINGS_BYTES {
        return Err(format!(
            "Export payload exceeds max size ({} bytes): {}",
            MAX_SAVE_SETTINGS_BYTES, path
        ));
    }

    let p = PathBuf::from(&path);
    if p.as_os_str().is_empty() {
        return Err("Export path is required.".to_string());
    }

    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("Failed to create export directory {}: {}", parent.display(), e))?;
    }

    fs::write(&p, contents)
        .await
        .map_err(|e| format!("Failed to write export file {}: {}", p.display(), e))
}

/// Emit a settings_changed event (best-effort, safe if no listeners)
#[tauri::command]
async fn settings_changed(
    app: tauri::AppHandle,
    r#type: String,
    changes: serde_json::Value,
    timestamp: i64,
) -> Result<(), String> {
    let payload = json!({
        "type": r#type,
        "changes": changes,
        "timestamp": timestamp,
    });
    app.emit("settings_changed", payload)
        .map_err(|e| format!("Failed to emit settings_changed event: {}", e))
}

/// Open OS microphone privacy settings.
#[tauri::command]
async fn open_system_microphone_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")
            .spawn()
            .map_err(|e| format!("Failed to open macOS microphone settings: {}", e))?;
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("explorer");
        hide_spawned_process_window(&mut cmd);
        cmd.arg("ms-settings:privacy-microphone")
            .spawn()
            .map_err(|e| format!("Failed to open Windows microphone settings: {}", e))?;
        return Ok(());
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        return Err("Opening microphone settings is not supported on this platform.".to_string());
    }
}

/// List all available audio input and output devices using CPAL
#[tauri::command]
async fn list_audio_devices() -> Result<AudioDeviceList, String> {
    let host = cpal::default_host();
    let host_name = host.id().name().to_string();

    let mut input_devices = Vec::new();
    let mut output_devices = Vec::new();

    // Get default devices
    let default_input = host.default_input_device();
    let default_output = host.default_output_device();

    // Enumerate input devices
    if let Ok(devices) = host.input_devices() {
        for device in devices {
            let device_name = device
                .name()
                .unwrap_or_else(|_| "Unknown Device".to_string());
            let is_default = default_input
                .as_ref()
                .map_or(false, |d| d.name().unwrap_or_default() == device_name);

            // Get supported configurations
            let mut supported_configs = Vec::new();
            if let Ok(configs) = device.supported_input_configs() {
                for config in configs {
                    let config_str = format!("{:?}", config);
                    supported_configs.push(config_str);
                }
            }

            input_devices.push(AudioDevice {
                name: device_name,
                is_default,
                device_type: "Input".to_string(),
                supported_configs,
            });
        }
    }

    // Enumerate output devices
    if let Ok(devices) = host.output_devices() {
        for device in devices {
            let device_name = device
                .name()
                .unwrap_or_else(|_| "Unknown Device".to_string());
            let is_default = default_output
                .as_ref()
                .map_or(false, |d| d.name().unwrap_or_default() == device_name);

            // Get supported configurations
            let mut supported_configs = Vec::new();
            if let Ok(configs) = device.supported_output_configs() {
                for config in configs {
                    let config_str = format!("{:?}", config);
                    supported_configs.push(config_str);
                }
            }

            output_devices.push(AudioDevice {
                name: device_name,
                is_default,
                device_type: "Output".to_string(),
                supported_configs,
            });
        }
    }

    let total_inputs = input_devices.len();
    let total_outputs = output_devices.len();

    Ok(AudioDeviceList {
        input_devices,
        output_devices,
        host_name,
        total_inputs,
        total_outputs,
    })
}

#[tauri::command]
async fn encrypt_pdf_with_qpdf(
    app: tauri::AppHandle,
    password: String,
    pdf_bytes: Vec<u8>,
    output_path: String,
) -> Result<(), String> {
    if password.trim().len() < 4 {
        return Err("Password must be at least 4 characters.".to_string());
    }
    if pdf_bytes.is_empty() {
        return Err("No PDF data provided.".to_string());
    }
    let qpdf_path = resolve_qpdf_executable(&app).ok_or_else(|| {
        "qpdf not found. Bundle qpdf in app resources or set LOCALSCRIBE_QPDF_PATH, or install qpdf in PATH."
            .to_string()
    })?;
    ensure_executable_permissions(&qpdf_path)?;

    let out_path = PathBuf::from(&output_path);
    if let Some(parent) = out_path.parent() {
        if !parent.exists() {
            fs::create_dir_all(parent)
                .await
                .map_err(|e| format!("Failed to create export directory: {}", e))?;
        }
    }

    // Write plaintext bytes to an app-owned temp folder with a deterministic prefix.
    // qpdf cannot read from stdin, so this on-disk plaintext temp is unavoidable with the CLI.
    let tmp_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data directory: {}", e))?
        .join("tmp");
    fs::create_dir_all(&tmp_dir)
        .await
        .map_err(|e| format!("Failed to create temp directory: {}", e))?;

    let mut temp_in = tempfile::Builder::new()
        .prefix("localscribe-export-")
        .suffix(".pdf")
        .tempfile_in(&tmp_dir)
        .map_err(|e| format!("Failed to create temp file: {}", e))?;
    temp_in
        .write_all(&pdf_bytes)
        .map_err(|e| format!("Failed to write temp PDF: {}", e))?;
    temp_in
        .flush()
        .map_err(|e| format!("Failed to flush temp PDF: {}", e))?;

    // IMPORTANT: On Windows, we MUST close the file handle before qpdf can open it.
    // into_temp_path() closes the handle but keeps the file on disk until dropped.
    let input_temp_path = temp_in.into_temp_path();
    let input_path = input_temp_path.to_path_buf();

    // Use a distinct owner password so the user password isn't reused for owner permissions.
    let owner_password: String = rand::thread_rng()
        .sample_iter(&Alphanumeric)
        .take(24)
        .map(char::from)
        .collect();

    let mut cmd = Command::new(qpdf_path);
    hide_spawned_process_window(&mut cmd);
    let output = cmd.args([
            "--encrypt",
            password.as_str(),
            owner_password.as_str(),
            "256",
            "--",
            input_path.to_string_lossy().as_ref(),
            out_path.to_string_lossy().as_ref(),
        ])
        .output()
        .map_err(|e| format!("Failed to run qpdf: {}", e))?;

    // Best-effort cleanup of plaintext temp input.
    // Crash recovery is handled by the startup sweep.
    let _ = input_temp_path.close();

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("qpdf failed: {}", stderr));
    }

    Ok(())
}

#[tauri::command]
async fn get_clipboard_risk_flags() -> Result<ClipboardRiskFlags, String> {
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let key = hkcu.open_subkey("Software\\Microsoft\\Clipboard");
        if let Ok(k) = key {
            let history_enabled = k.get_value::<u32, _>("EnableClipboardHistory").unwrap_or(0) == 1;
            let cloud_sync_enabled =
                k.get_value::<u32, _>("EnableCloudClipboard").unwrap_or(0) == 1;
            return Ok(ClipboardRiskFlags {
                supported: true,
                history_enabled,
                cloud_sync_enabled,
            });
        }

        return Ok(ClipboardRiskFlags {
            supported: true,
            history_enabled: false,
            cloud_sync_enabled: false,
        });
    }

    #[cfg(not(target_os = "windows"))]
    {
        Ok(ClipboardRiskFlags {
            supported: false,
            history_enabled: false,
            cloud_sync_enabled: false,
        })
    }
}
