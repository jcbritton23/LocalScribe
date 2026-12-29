use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

/// Result of scanning a single directory for the canary token.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct PathScanResult {
    pub path: String,
    pub scanned: bool,
    pub files_checked: u64,
    pub matches_found: u64,
    pub error: Option<String>,
}

/// Aggregate result returned to the frontend test harness.
#[derive(Debug, Serialize, Deserialize)]
pub struct ResidualScanResult {
    pub test_id: String,
    pub probe_token_hash: String,
    pub scan_paths: Vec<PathScanResult>,
    pub total_files_checked: u64,
    pub total_matches_found: u64,
    pub status: String, // "PASS" or "FAIL"
}

/// Recursively search every file under `dir` for the literal `token` string.
/// Only reads files smaller than 50 MB to avoid choking on model weights / binaries.
fn scan_directory(dir: &PathBuf, token: &str) -> PathScanResult {
    let path_str = dir.to_string_lossy().to_string();

    if !dir.exists() {
        return PathScanResult {
            path: path_str,
            scanned: false,
            files_checked: 0,
            matches_found: 0,
            error: Some("Directory does not exist".to_string()),
        };
    }

    let mut files_checked: u64 = 0;
    let mut matches_found: u64 = 0;

    let walker = walkdir(dir);
    for entry in walker {
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        if !meta.is_file() {
            continue;
        }
        // Skip files > 50 MB (model weights, binaries, etc.)
        if meta.len() > 50 * 1024 * 1024 {
            continue;
        }
        files_checked += 1;

        // Read as bytes and search for the token (works for both text and binary-embedded strings).
        if let Ok(bytes) = std::fs::read(&entry.path()) {
            if contains_token(&bytes, token.as_bytes()) {
                matches_found += 1;
            }
        }
    }

    PathScanResult {
        path: path_str,
        scanned: true,
        files_checked,
        matches_found,
        error: None,
    }
}

/// Byte-level substring search (Boyer-Moore would be overkill for a one-off scan).
fn contains_token(haystack: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() || haystack.len() < needle.len() {
        return false;
    }
    haystack
        .windows(needle.len())
        .any(|window| window == needle)
}

/// Simple recursive directory walker that yields file paths.
/// We avoid pulling in the `walkdir` crate by doing a manual BFS.
fn walkdir(root: &PathBuf) -> Vec<WalkEntry> {
    let mut results = Vec::new();
    let mut stack = vec![root.clone()];

    while let Some(dir) = stack.pop() {
        let entries = match std::fs::read_dir(&dir) {
            Ok(e) => e,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let meta = match std::fs::symlink_metadata(&path) {
                Ok(m) => m,
                Err(_) => continue,
            };
            // Never follow symlinks/junctions outside our tree.
            if meta.file_type().is_symlink() {
                continue;
            }
            if meta.is_dir() {
                stack.push(path.clone());
            }
            results.push(WalkEntry {
                path,
                metadata: Some(meta),
            });
        }
    }
    results
}

struct WalkEntry {
    path: PathBuf,
    metadata: Option<std::fs::Metadata>,
}

impl WalkEntry {
    fn path(&self) -> &PathBuf {
        &self.path
    }
    fn metadata(&self) -> Result<std::fs::Metadata, std::io::Error> {
        self.metadata
            .clone()
            .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::Other, "no metadata"))
    }
}

/// Build the list of directories to scan for residual canary tokens.
/// Covers: TEMP, APPDATA/Local, APPDATA/Roaming, app cache, and the Tauri app data dir.
fn build_scan_paths(app: &AppHandle) -> Vec<PathBuf> {
    let mut paths: Vec<PathBuf> = Vec::new();

    // 1. System TEMP directory
    if let Ok(tmp) = std::env::var("TEMP") {
        paths.push(PathBuf::from(tmp));
    } else if let Ok(tmp) = std::env::var("TMP") {
        paths.push(PathBuf::from(tmp));
    } else {
        paths.push(std::env::temp_dir());
    }

    // 2. LocalScribe-specific AppData directories
    if let Ok(app_data_dir) = app.path().app_data_dir() {
        paths.push(app_data_dir);
    }
    if let Some(local) = dirs::data_local_dir() {
        let ls = local.join("LocalScribe");
        if ls.exists() {
            paths.push(ls);
        }
    }
    if let Some(roaming) = dirs::data_dir() {
        let ls = roaming.join("LocalScribe");
        if ls.exists() {
            paths.push(ls);
        }
    }

    // 3. Cache directory
    if let Some(cache) = dirs::cache_dir() {
        let ls = cache.join("LocalScribe");
        if ls.exists() {
            paths.push(ls);
        }
    }

    // Deduplicate (canonical paths may overlap)
    paths.sort();
    paths.dedup();
    paths
}

fn sha256_hex(s: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(s.as_bytes());
    let out = hasher.finalize();
    out.iter().map(|b| format!("{:02x}", b)).collect()
}

/// Tauri command: scan temp/appdata/cache directories for a canary token.
/// Returns a structured result suitable for the compliance evidence JSON.
#[tauri::command]
pub async fn scan_for_residual_token(
    app: AppHandle,
    token: String,
    test_id: String,
) -> Result<ResidualScanResult, String> {
    if token.trim().len() < 8 {
        return Err("Token must be at least 8 characters for reliable scanning.".to_string());
    }

    let scan_paths = build_scan_paths(&app);
    let token_hash = sha256_hex(&token);

    // Run the scan (blocking I/O — offload to a thread so we don't block the async runtime).
    let token_clone = token.clone();
    let results: Vec<PathScanResult> = tokio::task::spawn_blocking(move || {
        scan_paths
            .iter()
            .map(|p| scan_directory(p, &token_clone))
            .collect()
    })
    .await
    .map_err(|e| format!("Scan task failed: {}", e))?;

    let total_files: u64 = results.iter().map(|r| r.files_checked).sum();
    let total_matches: u64 = results.iter().map(|r| r.matches_found).sum();
    let status = if total_matches == 0 {
        "PASS".to_string()
    } else {
        "FAIL".to_string()
    };

    Ok(ResidualScanResult {
        test_id,
        probe_token_hash: token_hash,
        scan_paths: results,
        total_files_checked: total_files,
        total_matches_found: total_matches,
        status,
    })
}

/// Tauri command: get the Device ID (anonymized machine fingerprint).
/// SHA-256 of the Windows MachineGuid registry value, or hostname fallback.
#[tauri::command]
pub async fn get_device_fingerprint() -> Result<String, String> {
    let raw = get_machine_id();
    Ok(sha256_hex(&raw))
}

fn get_machine_id() -> String {
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::HKEY_LOCAL_MACHINE;
        use winreg::RegKey;

        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        if let Ok(key) = hklm.open_subkey("SOFTWARE\\Microsoft\\Cryptography") {
            if let Ok(guid) = key.get_value::<String, _>("MachineGuid") {
                return guid;
            }
        }
    }

    // Fallback: hostname
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "unknown-device".to_string())
}
