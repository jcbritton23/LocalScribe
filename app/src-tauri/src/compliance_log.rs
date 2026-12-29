use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Key, Nonce,
};
use base64::{engine::general_purpose, Engine as _};
use keyring::{Entry as KeyringEntry, Error as KeyringError};
use lazy_static::lazy_static;
use pbkdf2::pbkdf2_hmac;
use rand::{distributions::Alphanumeric, rngs::OsRng, Rng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::collections::HashSet;
use std::sync::Mutex;
use std::time::UNIX_EPOCH;
use tauri::{AppHandle, Manager};
use tauri_plugin_store::StoreExt;
use tokio::fs;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

const SALT_SIZE: usize = 32;
const KEY_SIZE: usize = 32;
const NONCE_SIZE: usize = 12;
const PBKDF2_ITERATIONS: u32 = 200_000;

const STORE_NAME: &str = "compliance_log.json";
const STORE_SALT_KEY: &str = "hipaa_log_salt_b64";
const STORE_ARCHIVE_LOCATION_KEY: &str = "hipaa_log_archive_location";
const STORE_ARCHIVED_RECOVERY_VAULTS_KEY: &str = "hipaa_archived_recovery_vaults";

const VAULT_DIR: &str = "compliance_log";
const VAULT_FILE: &str = "hipaa_audit.enc";

// 6 years (365 * 6) = 2190 days
const RETENTION_DAYS: i64 = 2190;

const KEYRING_SERVICE: &str = "LocalScribe";
const KEYRING_ACCOUNT: &str = "hipaa_compliance_log_v1";
const LEGACY_DEFAULT_PASSPHRASE: &str = "localscribe-default-hipaa-audit";

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[cfg(target_os = "windows")]
fn hide_spawned_process_window(cmd: &mut Command) {
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(target_os = "windows"))]
fn hide_spawned_process_window(_cmd: &mut Command) {}

fn generate_passphrase() -> String {
    let mut bytes = vec![0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    general_purpose::STANDARD.encode(&bytes)
}

fn get_or_create_os_protected_passphrase() -> Result<String, String> {
    // Use the OS credential store (Windows Credential Manager / macOS Keychain / Linux Secret Service).
    // This enables automatic vault unlock without embedding a passphrase in the app.
    let entry = KeyringEntry::new(KEYRING_SERVICE, KEYRING_ACCOUNT)
        .map_err(|e| format!("Failed to open OS keychain entry: {}", e))?;

    match entry.get_password() {
        Ok(pw) if pw.trim().len() >= 4 => Ok(pw),
        Ok(_) | Err(KeyringError::NoEntry) => {
            let pw = generate_passphrase();
            entry
                .set_password(&pw)
                .map_err(|e| format!("Failed to store OS-protected passphrase: {}", e))?;
            Ok(pw)
        }
        Err(e) => Err(format!("Failed to read OS-protected passphrase: {}", e)),
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct HipaaComplianceLogEntry {
    pub timestamp: String,        // ISO-8601 UTC
    pub event_code: String,       // e.g. EVT_EXPORT_PDF_SUCCESS
    pub user_id: String,          // local username or UUID (login hooks will override later)
    pub session_uuid: String,     // random ID per app session
    pub software_version: String, // app version
    pub integrity_hash: String,   // SHA-256 chain hash
}

#[derive(Serialize, Deserialize, Clone, Debug)]
struct HipaaComplianceLogFile {
    version: u32,
    entries: Vec<HipaaComplianceLogEntry>,
}

#[derive(Clone, Debug)]
struct PendingEvent {
    timestamp: String,
    event_code: String,
    user_id: Option<String>,
}

#[derive(Debug)]
struct ComplianceState {
    session_uuid: String,
    unlocked_key: Option<Vec<u8>>,
    pending: Vec<PendingEvent>,
    archive_location: Option<PathBuf>,
}

lazy_static! {
    static ref STATE: Mutex<ComplianceState> = Mutex::new(ComplianceState {
        session_uuid: String::new(),
        unlocked_key: None,
        pending: Vec::new(),
        archive_location: None,
    });
}

fn now_iso_utc() -> String {
    // Keep dependencies minimal: use JS ISO-like from system clock.
    // This format is ISO-8601 compatible and UTC.
    chrono_like::utc_now_iso()
}

fn sha256_hex(s: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(s.as_bytes());
    let out = hasher.finalize();
    hex::encode(out)
}

fn derive_key_sync(passphrase: &str, salt: &[u8]) -> Vec<u8> {
    let mut key = vec![0u8; KEY_SIZE];
    pbkdf2_hmac::<Sha256>(passphrase.as_bytes(), salt, PBKDF2_ITERATIONS, &mut key);
    key
}

/// Derive key on a blocking thread so PBKDF2 (CPU-bound, ~20s in debug) doesn't
/// starve the tokio async runtime and block all other Tauri commands.
async fn derive_key(passphrase: &str, salt: &[u8]) -> Vec<u8> {
    let pw = passphrase.to_owned();
    let s = salt.to_vec();
    tokio::task::spawn_blocking(move || derive_key_sync(&pw, &s))
        .await
        .expect("PBKDF2 task panicked")
}

fn encrypt_bytes(key_bytes: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, String> {
    let key = Key::<Aes256Gcm>::from_slice(key_bytes);
    let cipher = Aes256Gcm::new(key);

    let mut nonce_bytes = vec![0u8; NONCE_SIZE];
    OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);

    let ciphertext = cipher
        .encrypt(nonce, plaintext)
        .map_err(|e| format!("Encryption failed: {}", e))?;

    let mut out = nonce_bytes;
    out.extend(ciphertext);
    Ok(out)
}

fn decrypt_bytes(key_bytes: &[u8], encrypted: &[u8]) -> Result<Vec<u8>, String> {
    if encrypted.len() < NONCE_SIZE {
        return Err("Encrypted data too short".to_string());
    }
    let key = Key::<Aes256Gcm>::from_slice(key_bytes);
    let cipher = Aes256Gcm::new(key);
    let (nonce_bytes, ciphertext) = encrypted.split_at(NONCE_SIZE);
    let nonce = Nonce::from_slice(nonce_bytes);
    cipher
        .decrypt(nonce, ciphertext)
        .map_err(|e| format!("Decryption failed: {}", e))
}

fn ensure_session_uuid() -> String {
    let mut state = STATE.lock().expect("STATE mutex poisoned");
    if state.session_uuid.is_empty() {
        let id: String = rand::thread_rng()
            .sample_iter(&Alphanumeric)
            .take(32)
            .map(char::from)
            .collect();
        state.session_uuid = id;
    }
    state.session_uuid.clone()
}

fn default_user_id() -> String {
    std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_else(|_| "local".to_string())
}

async fn vault_path(app: &AppHandle) -> Result<PathBuf, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data directory: {}", e))?;
    let dir = app_data_dir.join(VAULT_DIR);
    fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("Failed to create compliance log directory: {}", e))?;
    Ok(dir.join(VAULT_FILE))
}

// Helper to get the canonical external vault directory: Documents/LocalScribe_Vault
fn get_external_vault_dir(app: &AppHandle) -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        // Avoid automatic Documents-folder privacy prompts on macOS during
        // startup/note-close audit events. macOS can still use the internal
        // app data vault and any explicitly configured archive location.
        None
    }

    #[cfg(not(target_os = "macos"))]
    {
        let doc_dir = app.path().document_dir().ok()?;
        Some(doc_dir.join("LocalScribe_Vault"))
    }
}

#[derive(Serialize, Deserialize, Debug)]
struct VaultIdentity {
    salt_b64: String,
    cipher_version: String, // "aes256gcm_v1"
    created: String,
}

async fn recover_or_init_salt(app: &AppHandle) -> Result<Vec<u8>, String> {
    let store = app
        .store(STORE_NAME)
        .map_err(|e| format!("Failed to access secure store: {}", e))?;

    // 1. Try to load from internal AppData (fast path)
    if let Some(v) = store.get(STORE_SALT_KEY) {
        if let Some(s) = v.as_str() {
            return general_purpose::STANDARD
                .decode(s)
                .map_err(|e| format!("Failed to decode stored salt: {}", e));
        }
    }

    // 2. Recovery Path: Check External Vault (Documents/LocalScribe_Vault/vault_identity.meta)
    let ext_dir = get_external_vault_dir(app);
    let mut recovered_salt: Option<Vec<u8>> = None;

    if let Some(dir) = &ext_dir {
        let meta_path = dir.join("vault_identity.meta");
        if meta_path.exists() {
            if let Ok(content) = fs::read_to_string(&meta_path).await {
                if let Ok(identity) = serde_json::from_str::<VaultIdentity>(&content) {
                    if let Ok(decoded) = general_purpose::STANDARD.decode(&identity.salt_b64) {
                        recovered_salt = Some(decoded);
                    }
                }
            }
        }
    }

    let salt = if let Some(s) = recovered_salt {
        s
    } else {
        // 3. New Init: Generate new salt
        let mut s = vec![0u8; SALT_SIZE];
        OsRng.fill_bytes(&mut s);
        s
    };

    let salt_b64 = general_purpose::STANDARD.encode(&salt);

    // 4. Persistence: Write to internal store
    store.set(STORE_SALT_KEY, serde_json::Value::String(salt_b64.clone()));
    store
        .save()
        .map_err(|e| format!("Failed to save compliance log salt: {}", e))?;

    // 5. Persistence: Check/Write to External Vault
    if let Some(dir) = ext_dir {
        if !dir.exists() {
            let _ = fs::create_dir_all(&dir).await;
        }
        let meta_path = dir.join("vault_identity.meta");

        // Always ensure the meta file exists and matches current salt
        let identity = VaultIdentity {
            salt_b64,
            cipher_version: "aes256gcm_v1".to_string(),
            created: now_iso_utc(),
        };

        if let Ok(json) = serde_json::to_string_pretty(&identity) {
            let _ = fs::write(meta_path, json).await;
        }

        // Also ensure the archive location in state is set to this default
        let _ = save_archive_location(app, Some(dir.to_string_lossy().to_string())).await;
    }

    Ok(salt)
}

async fn load_archive_location(app: &AppHandle) -> Option<PathBuf> {
    let store = app.store(STORE_NAME).ok()?;
    let v = store.get(STORE_ARCHIVE_LOCATION_KEY)?;
    let s = v.as_str()?;
    let trimmed = s.trim();
    if trimmed.is_empty() {
        None
    } else {
        let path = PathBuf::from(trimmed);
        #[cfg(target_os = "macos")]
        {
            if let Ok(home) = std::env::var("HOME") {
                let legacy_default = PathBuf::from(home)
                    .join("Documents")
                    .join("LocalScribe_Vault");
                if path == legacy_default {
                    let _ = save_archive_location(app, None).await;
                    return None;
                }
            }
        }
        Some(path)
    }
}

async fn save_archive_location(app: &AppHandle, path: Option<String>) -> Result<(), String> {
    let store = app
        .store(STORE_NAME)
        .map_err(|e| format!("Failed to access secure store: {}", e))?;
    match path {
        Some(p) => store.set(STORE_ARCHIVE_LOCATION_KEY, p),
        None => store.set(STORE_ARCHIVE_LOCATION_KEY, ""),
    }
    store
        .save()
        .map_err(|e| format!("Failed to save archive location: {}", e))?;
    Ok(())
}

fn parse_archived_recovery_vaults(value: Option<&serde_json::Value>) -> HashSet<String> {
    value
        .and_then(|raw| raw.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str())
                .map(|item| item.to_string())
                .collect()
        })
        .unwrap_or_default()
}

async fn load_archived_recovery_vaults(app: &AppHandle) -> Result<HashSet<String>, String> {
    let store = app
        .store(STORE_NAME)
        .map_err(|e| format!("Failed to access secure store: {}", e))?;
    Ok(parse_archived_recovery_vaults(
        store.get(STORE_ARCHIVED_RECOVERY_VAULTS_KEY).as_ref(),
    ))
}

async fn save_archived_recovery_vaults(
    app: &AppHandle,
    archived: &HashSet<String>,
) -> Result<(), String> {
    let mut names: Vec<String> = archived.iter().cloned().collect();
    names.sort();

    let store = app
        .store(STORE_NAME)
        .map_err(|e| format!("Failed to access secure store: {}", e))?;
    store.set(
        STORE_ARCHIVED_RECOVERY_VAULTS_KEY,
        serde_json::Value::Array(
            names
                .into_iter()
                .map(serde_json::Value::String)
                .collect::<Vec<_>>(),
        ),
    );
    store
        .save()
        .map_err(|e| format!("Failed to save archived recovery vaults: {}", e))?;
    Ok(())
}

async fn quarantine_backup_paths_by_filename(
    app: &AppHandle,
) -> Result<std::collections::HashMap<String, PathBuf>, String> {
    let vault = vault_path(app).await?;
    let dir = vault
        .parent()
        .ok_or_else(|| "Vault path missing parent directory".to_string())?
        .to_path_buf();

    let mut paths = std::collections::HashMap::new();
    let mut rd = fs::read_dir(&dir)
        .await
        .map_err(|e| format!("Failed to read compliance log directory: {}", e))?;

    while let Some(entry) = rd
        .next_entry()
        .await
        .map_err(|e| format!("Failed reading compliance log directory entries: {}", e))?
    {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.starts_with("hipaa_audit.unrecoverable.") || !name.ends_with(".enc.bak") {
            continue;
        }
        paths.insert(name.to_string(), path);
    }

    Ok(paths)
}

async fn load_selected_quarantine_backup_paths(
    app: &AppHandle,
    filenames: &[String],
) -> Result<Vec<(String, PathBuf)>, String> {
    let available = quarantine_backup_paths_by_filename(app).await?;
    let mut selected_paths = Vec::new();

    for filename in filenames {
        let path = available
            .get(filename)
            .cloned()
            .ok_or_else(|| format!("Recovery vault not found: {}", filename))?;
        selected_paths.push((filename.clone(), path));
    }

    Ok(selected_paths)
}

fn compute_integrity_hash(
    timestamp: &str,
    event_code: &str,
    user_id: &str,
    prev_hash: &str,
) -> String {
    // Spec: SHA256(Timestamp + Event_Type + User_ID + Previous_Entry_Hash)
    sha256_hex(&format!(
        "{}{}{}{}",
        timestamp, event_code, user_id, prev_hash
    ))
}

fn retention_cutoff_iso() -> Option<String> {
    // Avoid adding chrono dependency: do best-effort parsing elsewhere.
    // We compute cutoff based on system time and return as ISO string, then compare in parsing.
    chrono_like::utc_days_ago_iso(RETENTION_DAYS)
}

fn parse_iso_to_ms(ts: &str) -> Option<i64> {
    chrono_like::parse_iso_utc_to_ms(ts)
}

fn purge_old_entries(entries: &mut Vec<HipaaComplianceLogEntry>) {
    let cutoff_iso = match retention_cutoff_iso() {
        Some(v) => v,
        None => return,
    };
    let cutoff_ms = match parse_iso_to_ms(&cutoff_iso) {
        Some(v) => v,
        None => return,
    };
    entries.retain(|e| {
        parse_iso_to_ms(&e.timestamp)
            .map(|ms| ms >= cutoff_ms)
            .unwrap_or(true)
    });
    // IMPORTANT: A hash-chained log depends on contiguous history. If we prune old entries
    // (per retention policy), we must re-chain the remaining set so integrity checks remain valid
    // for the retained window.
    rechain_entries(entries);
}

fn rechain_entries(entries: &mut Vec<HipaaComplianceLogEntry>) {
    let mut prev_hash = "GENESIS".to_string();
    for e in entries.iter_mut() {
        e.integrity_hash =
            compute_integrity_hash(&e.timestamp, &e.event_code, &e.user_id, &prev_hash);
        prev_hash = e.integrity_hash.clone();
    }
}

async fn load_log_file(app: &AppHandle, key: &[u8]) -> Result<HipaaComplianceLogFile, String> {
    let path = vault_path(app).await?;
    load_log_file_from_path(&path, key).await
}

async fn load_log_file_from_path(path: &Path, key: &[u8]) -> Result<HipaaComplianceLogFile, String> {
    if !path.exists() {
        return Ok(HipaaComplianceLogFile {
            version: 1,
            entries: Vec::new(),
        });
    }
    let encrypted = fs::read(path)
        .await
        .map_err(|e| format!("Failed to read compliance log file: {}", e))?;
    let decrypted = decrypt_bytes(key, &encrypted)?;
    serde_json::from_slice(&decrypted).map_err(|e| format!("Failed to parse compliance log: {}", e))
}

async fn load_log_file_with_recovery(
    app: &AppHandle,
    key: &[u8],
) -> Result<HipaaComplianceLogFile, String> {
    match load_log_file(app, key).await {
        Ok(log) => Ok(log),
        Err(err) => {
            if !is_decryption_error(&err) {
                return Err(err);
            }

            eprintln!(
                "[ComplianceLog] Decryption failed while reading vault; attempting self-repair via autounlock."
            );

            // Mark current key as stale before recovery attempt.
            {
                let mut state = STATE.lock().expect("STATE mutex poisoned");
                state.unlocked_key = None;
            }

            match compliance_log_autounlock(app.clone()).await {
                Ok(true) => {
                    let recovered_key = {
                        let state = STATE.lock().expect("STATE mutex poisoned");
                        state
                            .unlocked_key
                            .clone()
                            .ok_or_else(|| "Compliance log self-repair did not restore unlock key.".to_string())?
                    };
                    load_log_file(app, &recovered_key).await
                }
                Ok(false) => Err(err),
                Err(recovery_err) => Err(format!("{} (self-repair failed: {})", err, recovery_err)),
            }
        }
    }
}

async fn save_log_file(
    app: &AppHandle,
    key: &[u8],
    log: &HipaaComplianceLogFile,
) -> Result<(), String> {
    let path = vault_path(app).await?;
    save_log_file_to_path(&path, key, log).await?;

    // Best-effort archive copy (encrypted file only).
    let archive_location = {
        let state = STATE.lock().expect("STATE mutex poisoned");
        state.archive_location.clone()
    };
    if let Some(dir) = archive_location {
        let dst = dir.join(VAULT_FILE);
        let _ = fs::copy(&path, &dst).await;
    }

    Ok(())
}

async fn save_log_file_to_path(
    path: &Path,
    key: &[u8],
    log: &HipaaComplianceLogFile,
) -> Result<(), String> {
    let bytes = serde_json::to_vec(log).map_err(|e| format!("Failed to serialize log: {}", e))?;
    let encrypted = encrypt_bytes(key, &bytes)?;
    fs::write(path, encrypted)
        .await
        .map_err(|e| format!("Failed to write compliance log file: {}", e))?;

    Ok(())
}

fn compact_timestamp_for_filename() -> String {
    now_iso_utc()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect()
}

async fn quarantine_unreadable_vault(app: &AppHandle, reason: &str) -> Result<(), String> {
    let path = vault_path(app).await?;
    if !path.exists() {
        return Ok(());
    }

    let stamp = compact_timestamp_for_filename();
    let backup_name = format!("hipaa_audit.unrecoverable.{}.enc.bak", stamp);
    let backup_path = path
        .parent()
        .ok_or_else(|| "Vault path missing parent directory".to_string())?
        .join(backup_name);

    fs::copy(&path, &backup_path)
        .await
        .map_err(|e| format!("Failed to backup unreadable vault: {}", e))?;
    fs::remove_file(&path)
        .await
        .map_err(|e| format!("Failed to remove unreadable vault: {}", e))?;

    eprintln!(
        "[ComplianceLog] Quarantined unreadable vault to {} ({})",
        backup_path.display(),
        reason
    );

    Ok(())
}

async fn candidate_backup_keys(app: &AppHandle) -> Result<Vec<Vec<u8>>, String> {
    let current_key = {
        let state = STATE.lock().expect("STATE mutex poisoned");
        state
            .unlocked_key
            .clone()
            .ok_or_else(|| "Compliance log is locked. Unlock before inspecting recovery vaults.".to_string())?
    };

    let salt = recover_or_init_salt(app).await?;
    let legacy_key = derive_key(LEGACY_DEFAULT_PASSPHRASE, &salt).await;
    let mut keys = vec![current_key.clone()];
    if legacy_key != current_key {
        keys.push(legacy_key);
    }
    Ok(keys)
}

async fn load_backup_with_candidate_keys(
    path: &Path,
    candidate_keys: &[Vec<u8>],
) -> Result<HipaaComplianceLogFile, String> {
    let mut last_err = "Recovery vault could not be decrypted with available keys.".to_string();
    for key in candidate_keys {
        match load_log_file_from_path(path, key).await {
            Ok(log) => return Ok(log),
            Err(err) => last_err = err,
        }
    }
    Err(last_err)
}

fn dedupe_and_sort_entries(mut entries: Vec<HipaaComplianceLogEntry>) -> Vec<HipaaComplianceLogEntry> {
    entries.sort_by(|a, b| {
        a.timestamp
            .cmp(&b.timestamp)
            .then(a.event_code.cmp(&b.event_code))
            .then(a.user_id.cmp(&b.user_id))
            .then(a.session_uuid.cmp(&b.session_uuid))
            .then(a.software_version.cmp(&b.software_version))
    });

    let mut seen: HashSet<String> = HashSet::new();
    let mut out = Vec::with_capacity(entries.len());
    for entry in entries {
        let dedupe_key = format!(
            "{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}",
            entry.timestamp, entry.event_code, entry.user_id, entry.session_uuid, entry.software_version
        );
        if seen.insert(dedupe_key) {
            out.push(entry);
        }
    }
    out
}

async fn backup_active_vault_with_prefix(app: &AppHandle, prefix: &str) -> Result<(), String> {
    let path = vault_path(app).await?;
    if !path.exists() {
        return Ok(());
    }

    let stamp = compact_timestamp_for_filename();
    let backup_name = format!("{}.{}.enc.bak", prefix, stamp);
    let backup_path = path
        .parent()
        .ok_or_else(|| "Vault path missing parent directory".to_string())?
        .join(backup_name);

    fs::copy(&path, &backup_path)
        .await
        .map_err(|e| format!("Failed to create active vault backup: {}", e))?;
    Ok(())
}

async fn append_entry_unlocked(
    app: &AppHandle,
    key: &[u8],
    event_code: String,
    user_id: String,
    timestamp: String,
) -> Result<(), String> {
    let session_uuid = ensure_session_uuid();
    let version = app.package_info().version.to_string();
    let mut log = load_log_file(app, key).await?;
    purge_old_entries(&mut log.entries);

    let prev_hash = log
        .entries
        .last()
        .map(|e| e.integrity_hash.clone())
        .unwrap_or_else(|| "GENESIS".to_string());

    let integrity_hash = compute_integrity_hash(&timestamp, &event_code, &user_id, &prev_hash);

    log.entries.push(HipaaComplianceLogEntry {
        timestamp,
        event_code,
        user_id,
        session_uuid,
        software_version: version,
        integrity_hash,
    });

    save_log_file(app, key, &log).await
}

fn filter_range(
    entries: Vec<HipaaComplianceLogEntry>,
    from_iso: Option<String>,
    to_iso: Option<String>,
) -> Vec<HipaaComplianceLogEntry> {
    let from_ms = from_iso.as_deref().and_then(parse_iso_to_ms);
    let to_ms = to_iso.as_deref().and_then(parse_iso_to_ms);
    entries
        .into_iter()
        .filter(|e| {
            let ms = parse_iso_to_ms(&e.timestamp);
            if ms.is_none() {
                return true;
            }
            let ms = ms.unwrap();
            if let Some(f) = from_ms {
                if ms < f {
                    return false;
                }
            }
            if let Some(t) = to_ms {
                if ms > t {
                    return false;
                }
            }
            true
        })
        .collect()
}

#[tauri::command]
pub async fn compliance_log_unlock(app: AppHandle, passphrase: String) -> Result<bool, String> {
    if passphrase.trim().len() < 4 {
        return Err("Passphrase must be at least 4 characters.".to_string());
    }
    let salt = recover_or_init_salt(&app).await?;
    let key = derive_key(passphrase.trim(), &salt).await;

    // Verify passphrase by attempting to decrypt (or initialize) the vault.
    let mut log = load_log_file(&app, &key).await?;
    purge_old_entries(&mut log.entries);
    save_log_file(&app, &key, &log).await?;

    // Load archive location into memory.
    let archive_location = load_archive_location(&app).await;
    let session_uuid = ensure_session_uuid();

    // Install key + archive location, then flush any queued events.
    let pending = {
        let mut state = STATE.lock().expect("STATE mutex poisoned");
        state.unlocked_key = Some(key.clone());
        state.archive_location = archive_location;
        state.session_uuid = session_uuid;
        std::mem::take(&mut state.pending)
    };

    for evt in pending {
        let uid = evt.user_id.unwrap_or_else(default_user_id);
        let _ = append_entry_unlocked(&app, &key, evt.event_code, uid, evt.timestamp).await;
    }

    Ok(true)
}

fn is_decryption_error(msg: &str) -> bool {
    msg.contains("Decryption failed")
}

async fn migrate_unlocked_vault_to_passphrase(
    app: &AppHandle,
    new_passphrase: &str,
) -> Result<(), String> {
    let old_key = {
        let state = STATE.lock().expect("STATE mutex poisoned");
        state
            .unlocked_key
            .clone()
            .ok_or_else(|| "Compliance log is locked; cannot migrate vault key.".to_string())?
    };

    let mut log = load_log_file(app, &old_key).await?;
    purge_old_entries(&mut log.entries);

    let salt = recover_or_init_salt(app).await?;
    let new_key = derive_key(new_passphrase.trim(), &salt).await;
    save_log_file(app, &new_key, &log).await?;

    let mut state = STATE.lock().expect("STATE mutex poisoned");
    state.unlocked_key = Some(new_key);
    Ok(())
}

#[tauri::command]
pub async fn compliance_log_autounlock(app: AppHandle) -> Result<bool, String> {
    let passphrase = get_or_create_os_protected_passphrase()?;
    match compliance_log_unlock(app.clone(), passphrase.clone()).await {
        Ok(ok) => Ok(ok),
        Err(err) => {
            if !is_decryption_error(&err) {
                return Err(err);
            }

            // Backward compatibility:
            // Older builds used a legacy static passphrase from the frontend.
            // If that decrypts successfully, re-encrypt the vault under the
            // OS-protected passphrase so future unlocks are consistent.
            match compliance_log_unlock(app.clone(), LEGACY_DEFAULT_PASSPHRASE.to_string()).await {
                Ok(true) => {
                    migrate_unlocked_vault_to_passphrase(&app, &passphrase).await?;
                    Ok(true)
                }
                Ok(false) => Ok(false),
                Err(legacy_err) => {
                    // Last-resort availability recovery:
                    // If both known passphrases fail with decryption errors, the vault keying
                    // material is likely unrecoverable on this machine. Preserve encrypted bytes
                    // to a quarantine backup and initialize a fresh encrypted vault so audit
                    // logging can resume.
                    if is_decryption_error(&legacy_err) {
                        quarantine_unreadable_vault(
                            &app,
                            "decryption failed with OS-keyring and legacy passphrases",
                        )
                        .await?;
                        let unlocked = compliance_log_unlock(app.clone(), passphrase).await?;

                        // Record an explicit recovery marker so chain continuity resets are auditable.
                        if unlocked {
                            if let Some(key) = {
                                let state = STATE.lock().expect("STATE mutex poisoned");
                                state.unlocked_key.clone()
                            } {
                                let _ = append_entry_unlocked(
                                    &app,
                                    &key,
                                    "EVT_AUDIT_VAULT_RECOVERED".to_string(),
                                    default_user_id(),
                                    now_iso_utc(),
                                )
                                .await;
                            }
                        }

                        return Ok(unlocked);
                    }
                    Err(err)
                }
            }
        }
    }
}

#[tauri::command]
pub async fn compliance_log_is_unlocked() -> Result<bool, String> {
    let state = STATE.lock().expect("STATE mutex poisoned");
    Ok(state.unlocked_key.is_some())
}

#[tauri::command]
pub async fn compliance_log_append(
    app: AppHandle,
    event_code: String,
    user_id: Option<String>,
    timestamp: Option<String>,
) -> Result<bool, String> {
    if event_code.trim().is_empty() {
        return Err("event_code is required".to_string());
    }
    let timestamp = timestamp.unwrap_or_else(now_iso_utc);
    let user_id = user_id.unwrap_or_else(default_user_id);

    let key_opt = {
        let state = STATE.lock().expect("STATE mutex poisoned");
        state.unlocked_key.clone()
    };

    if let Some(key) = key_opt {
        append_entry_unlocked(&app, &key, event_code, user_id, timestamp).await?;
        Ok(true)
    } else {
        let mut state = STATE.lock().expect("STATE mutex poisoned");
        state.pending.push(PendingEvent {
            timestamp,
            event_code,
            user_id: Some(user_id),
        });
        Ok(false)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ComplianceLogListArgs {
    pub limit: Option<usize>,
    pub offset: Option<usize>,
    pub from_iso: Option<String>,
    pub to_iso: Option<String>,
}

#[tauri::command]
pub async fn compliance_log_list(
    app: AppHandle,
    args: ComplianceLogListArgs,
) -> Result<Vec<HipaaComplianceLogEntry>, String> {
    let key = {
        let state = STATE.lock().expect("STATE mutex poisoned");
        state
            .unlocked_key
            .clone()
            .ok_or_else(|| "Compliance log is locked. Unlock to view/export.".to_string())?
    };
    let log = load_log_file_with_recovery(&app, &key).await?;
    let mut entries = filter_range(log.entries, args.from_iso, args.to_iso);
    entries.sort_by(|a, b| b.timestamp.cmp(&a.timestamp));

    let offset = args.offset.unwrap_or(0);
    let limit = args.limit.unwrap_or(200);
    Ok(entries.into_iter().skip(offset).take(limit).collect())
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ComplianceIntegrityResult {
    pub valid: bool,
    pub message: String,
    pub bad_index: Option<usize>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ComplianceQuarantineBackup {
    pub filename: String,
    pub path: String,
    pub size_bytes: u64,
    pub modified_unix_ms: Option<i64>,
    pub archived: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ComplianceQuarantineExportResult {
    pub exported_count: usize,
    pub destination_dir: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ComplianceQuarantineBackupInspection {
    pub filename: String,
    pub readable: bool,
    pub entry_count: Option<usize>,
    pub first_timestamp: Option<String>,
    pub last_timestamp: Option<String>,
    pub status_message: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ComplianceQuarantineMergeResult {
    pub merged_backup_count: usize,
    pub merged_entry_count: usize,
    pub unreadable_filenames: Vec<String>,
}

#[tauri::command]
pub async fn compliance_log_integrity_check(
    app: AppHandle,
) -> Result<ComplianceIntegrityResult, String> {
    let key = {
        let state = STATE.lock().expect("STATE mutex poisoned");
        state
            .unlocked_key
            .clone()
            .ok_or_else(|| "Compliance log is locked. Unlock to run integrity check.".to_string())?
    };
    let log = load_log_file_with_recovery(&app, &key).await?;
    let mut prev_hash = "GENESIS".to_string();
    for (idx, e) in log.entries.iter().enumerate() {
        let expected = compute_integrity_hash(&e.timestamp, &e.event_code, &e.user_id, &prev_hash);
        if expected != e.integrity_hash {
            return Ok(ComplianceIntegrityResult {
                valid: false,
                message: "Integrity check failed: hash chain mismatch.".to_string(),
                bad_index: Some(idx),
            });
        }
        prev_hash = e.integrity_hash.clone();
    }
    Ok(ComplianceIntegrityResult {
        valid: true,
        message: "Integrity check passed.".to_string(),
        bad_index: None,
    })
}

#[tauri::command]
pub async fn compliance_log_get_archive_location(app: AppHandle) -> Result<Option<String>, String> {
    Ok(load_archive_location(&app)
        .await
        .map(|p| p.to_string_lossy().to_string()))
}

#[tauri::command]
pub async fn compliance_log_set_archive_location(
    app: AppHandle,
    path: Option<String>,
) -> Result<(), String> {
    save_archive_location(&app, path.clone()).await?;
    let mut state = STATE.lock().expect("STATE mutex poisoned");
    state.archive_location = path.map(PathBuf::from);
    Ok(())
}

#[tauri::command]
pub async fn compliance_log_clear(app: AppHandle) -> Result<(), String> {
    let key = {
        let state = STATE.lock().expect("STATE mutex poisoned");
        state
            .unlocked_key
            .clone()
            .ok_or_else(|| "Compliance log is locked. Unlock to clear.".to_string())?
    };
    let path = vault_path(&app).await?;
    if path.exists() {
        fs::remove_file(&path)
            .await
            .map_err(|e| format!("Failed to delete compliance log file: {}", e))?;
    }
    // Recreate empty vault so unlock continues to work with same passphrase/salt.
    let log = HipaaComplianceLogFile {
        version: 1,
        entries: Vec::new(),
    };
    save_log_file(&app, &key, &log).await?;
    Ok(())
}

#[tauri::command]
pub async fn compliance_log_list_quarantine_backups(
    app: AppHandle,
) -> Result<Vec<ComplianceQuarantineBackup>, String> {
    let vault = vault_path(&app).await?;
    let dir = vault
        .parent()
        .ok_or_else(|| "Vault path missing parent directory".to_string())?
        .to_path_buf();
    let archived_names = load_archived_recovery_vaults(&app).await?;

    let mut out: Vec<ComplianceQuarantineBackup> = Vec::new();
    let mut rd = fs::read_dir(&dir)
        .await
        .map_err(|e| format!("Failed to read compliance log directory: {}", e))?;

    while let Some(entry) = rd
        .next_entry()
        .await
        .map_err(|e| format!("Failed reading compliance log directory entries: {}", e))?
    {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.starts_with("hipaa_audit.unrecoverable.") || !name.ends_with(".enc.bak") {
            continue;
        }

        let meta = entry
            .metadata()
            .await
            .map_err(|e| format!("Failed to read backup metadata: {}", e))?;
        let modified_unix_ms = meta
            .modified()
            .ok()
            .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64);

        out.push(ComplianceQuarantineBackup {
            filename: name.to_string(),
            path: path.to_string_lossy().to_string(),
            size_bytes: meta.len(),
            modified_unix_ms,
            archived: archived_names.contains(name),
        });
    }

    out.sort_by(|a, b| b.modified_unix_ms.cmp(&a.modified_unix_ms));
    Ok(out)
}

#[tauri::command]
pub async fn compliance_log_archive_quarantine_backups(
    app: AppHandle,
    filenames: Vec<String>,
) -> Result<usize, String> {
    if filenames.is_empty() {
        return Err("Select at least one recovery vault to archive.".to_string());
    }

    let selected_paths = load_selected_quarantine_backup_paths(&app, &filenames).await?;
    let mut archived_names = load_archived_recovery_vaults(&app).await?;
    let mut archived_count = 0usize;

    for (filename, _) in selected_paths {
        if archived_names.insert(filename) {
            archived_count += 1;
        }
    }

    save_archived_recovery_vaults(&app, &archived_names).await?;
    Ok(archived_count)
}

#[tauri::command]
pub async fn compliance_log_restore_quarantine_backups(
    app: AppHandle,
    filenames: Vec<String>,
) -> Result<usize, String> {
    if filenames.is_empty() {
        return Err("Select at least one archived vault to restore.".to_string());
    }

    let selected_paths = load_selected_quarantine_backup_paths(&app, &filenames).await?;
    let mut archived_names = load_archived_recovery_vaults(&app).await?;
    let mut restored_count = 0usize;

    for (filename, _) in selected_paths {
        if archived_names.remove(&filename) {
            restored_count += 1;
        }
    }

    save_archived_recovery_vaults(&app, &archived_names).await?;
    Ok(restored_count)
}

#[tauri::command]
pub async fn compliance_log_open_quarantine_folder(app: AppHandle) -> Result<String, String> {
    let vault = vault_path(&app).await?;
    let dir = vault
        .parent()
        .ok_or_else(|| "Vault path missing parent directory".to_string())?
        .to_path_buf();

    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("explorer");
        hide_spawned_process_window(&mut cmd);
        cmd.arg(&dir)
            .spawn()
            .map_err(|e| format!("Failed to open folder in Explorer: {}", e))?;
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("Failed to open folder in Finder: {}", e))?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("Failed to open folder: {}", e))?;
    }

    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn compliance_log_reveal_quarantine_backup(
    app: AppHandle,
    filename: String,
) -> Result<String, String> {
    let selected_paths = load_selected_quarantine_backup_paths(&app, &[filename.clone()]).await?;
    let path = selected_paths
        .into_iter()
        .next()
        .map(|(_, path)| path)
        .ok_or_else(|| format!("Recovery vault not found: {}", filename))?;

    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("explorer");
        hide_spawned_process_window(&mut cmd);
        cmd.arg(format!("/select,{}", path.to_string_lossy()))
            .spawn()
            .map_err(|e| format!("Failed to reveal file in Explorer: {}", e))?;
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg("-R")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("Failed to reveal file in Finder: {}", e))?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let parent = path
            .parent()
            .ok_or_else(|| "Recovery vault path missing parent directory".to_string())?;
        Command::new("xdg-open")
            .arg(parent)
            .spawn()
            .map_err(|e| format!("Failed to open containing folder: {}", e))?;
    }

    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn compliance_log_export_quarantine_backups(
    app: AppHandle,
    destination_dir: String,
    filenames: Option<Vec<String>>,
) -> Result<ComplianceQuarantineExportResult, String> {
    let destination = PathBuf::from(destination_dir.trim());
    if destination_dir.trim().is_empty() {
        return Err("Destination folder is required.".to_string());
    }
    if !destination.exists() {
        fs::create_dir_all(&destination)
            .await
            .map_err(|e| format!("Failed to create destination directory: {}", e))?;
    }
    if !destination.is_dir() {
        return Err("Destination path is not a folder.".to_string());
    }

    let available = compliance_log_list_quarantine_backups(app).await?;
    let selected: Option<HashSet<String>> = filenames.map(|v| v.into_iter().collect());

    let mut exported_count = 0usize;
    for backup in available {
        if let Some(set) = &selected {
            if !set.contains(&backup.filename) {
                continue;
            }
        }
        let src = PathBuf::from(&backup.path);
        let dst = destination.join(&backup.filename);
        fs::copy(&src, &dst)
            .await
            .map_err(|e| format!("Failed exporting {}: {}", backup.filename, e))?;
        exported_count += 1;
    }

    Ok(ComplianceQuarantineExportResult {
        exported_count,
        destination_dir: destination.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub async fn compliance_log_delete_quarantine_backups(
    app: AppHandle,
    filenames: Vec<String>,
) -> Result<usize, String> {
    if filenames.is_empty() {
        return Err("Select at least one archived vault to delete.".to_string());
    }

    let selected_paths = load_selected_quarantine_backup_paths(&app, &filenames).await?;
    let mut archived_names = load_archived_recovery_vaults(&app).await?;
    let mut deleted_count = 0usize;

    for (filename, path) in selected_paths {
        fs::remove_file(&path)
            .await
            .map_err(|e| format!("Failed deleting {}: {}", filename, e))?;
        archived_names.remove(&filename);
        deleted_count += 1;
    }

    save_archived_recovery_vaults(&app, &archived_names).await?;
    Ok(deleted_count)
}

#[tauri::command]
pub async fn compliance_log_inspect_quarantine_backups(
    app: AppHandle,
    filenames: Option<Vec<String>>,
) -> Result<Vec<ComplianceQuarantineBackupInspection>, String> {
    let candidate_keys = candidate_backup_keys(&app).await?;
    let available = compliance_log_list_quarantine_backups(app).await?;
    let selected: Option<HashSet<String>> = filenames.map(|v| v.into_iter().collect());
    let mut inspections = Vec::new();

    for backup in available {
        if let Some(set) = &selected {
            if !set.contains(&backup.filename) {
                continue;
            }
        }

        let path = PathBuf::from(&backup.path);
        match load_backup_with_candidate_keys(&path, &candidate_keys).await {
            Ok(mut log) => {
                purge_old_entries(&mut log.entries);
                inspections.push(ComplianceQuarantineBackupInspection {
                    filename: backup.filename,
                    readable: true,
                    entry_count: Some(log.entries.len()),
                    first_timestamp: log.entries.first().map(|e| e.timestamp.clone()),
                    last_timestamp: log.entries.last().map(|e| e.timestamp.clone()),
                    status_message: "Readable and ready to merge.".to_string(),
                });
            }
            Err(err) => inspections.push(ComplianceQuarantineBackupInspection {
                filename: backup.filename,
                readable: false,
                entry_count: None,
                first_timestamp: None,
                last_timestamp: None,
                status_message: err,
            }),
        }
    }

    inspections.sort_by(|a, b| a.filename.cmp(&b.filename));
    Ok(inspections)
}

#[tauri::command]
pub async fn compliance_log_merge_quarantine_backups(
    app: AppHandle,
    filenames: Vec<String>,
) -> Result<ComplianceQuarantineMergeResult, String> {
    if filenames.is_empty() {
        return Err("Select at least one recovery vault to merge.".to_string());
    }

    let active_key = {
        let state = STATE.lock().expect("STATE mutex poisoned");
        state
            .unlocked_key
            .clone()
            .ok_or_else(|| "Compliance log is locked. Unlock before merging recovery vaults.".to_string())?
    };
    let candidate_keys = candidate_backup_keys(&app).await?;
    let available = compliance_log_list_quarantine_backups(app.clone()).await?;
    let selected: HashSet<String> = filenames.into_iter().collect();

    let mut merged_entries = load_log_file_with_recovery(&app, &active_key).await?.entries;
    let mut merged_backup_count = 0usize;
    let mut unreadable_filenames = Vec::new();

    for backup in available {
        if !selected.contains(&backup.filename) {
            continue;
        }

        let path = PathBuf::from(&backup.path);
        match load_backup_with_candidate_keys(&path, &candidate_keys).await {
            Ok(mut log) => {
                purge_old_entries(&mut log.entries);
                merged_entries.extend(log.entries);
                merged_backup_count += 1;
            }
            Err(_) => unreadable_filenames.push(backup.filename),
        }
    }

    if merged_backup_count == 0 {
        return Err("None of the selected recovery vaults could be read with the available keys.".to_string());
    }

    let mut merged_entries = dedupe_and_sort_entries(merged_entries);
    rechain_entries(&mut merged_entries);

    backup_active_vault_with_prefix(&app, "hipaa_audit.premerge").await?;
    save_log_file(
        &app,
        &active_key,
        &HipaaComplianceLogFile {
            version: 1,
            entries: merged_entries,
        },
    )
    .await?;

    append_entry_unlocked(
        &app,
        &active_key,
        "EVT_AUDIT_VAULTS_MERGED".to_string(),
        default_user_id(),
        now_iso_utc(),
    )
    .await?;

    let final_count = load_log_file_with_recovery(&app, &active_key).await?.entries.len();

    Ok(ComplianceQuarantineMergeResult {
        merged_backup_count,
        merged_entry_count: final_count,
        unreadable_filenames,
    })
}

// ---- tiny internal helpers (no extra deps) ----
// We avoid pulling in chrono just for ISO timestamps.
mod chrono_like {
    use std::time::{SystemTime, UNIX_EPOCH};

    pub fn utc_now_iso() -> String {
        // milliseconds since epoch -> RFC3339-ish, UTC, with 'Z'
        // This is adequate for ordering and audit export.
        let ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64;
        ms_to_iso(ms)
    }

    pub fn utc_days_ago_iso(days: i64) -> Option<String> {
        let ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_millis() as i64;
        let delta = days.saturating_mul(24 * 60 * 60 * 1000);
        Some(ms_to_iso(ms.saturating_sub(delta)))
    }

    pub fn parse_iso_utc_to_ms(s: &str) -> Option<i64> {
        // Minimal parser for "YYYY-MM-DDTHH:MM:SS(.sss)Z"
        // This is intentionally strict; unknown formats just won't be filtered.
        let s = s.trim();
        if !s.ends_with('Z') {
            return None;
        }
        let s = &s[..s.len() - 1];
        let (date, time) = s.split_once('T')?;
        let (y, m, d) = {
            let mut it = date.split('-');
            (
                it.next()?.parse::<i32>().ok()?,
                it.next()?.parse::<u32>().ok()?,
                it.next()?.parse::<u32>().ok()?,
            )
        };
        let (hh, mm, ss, ms) = {
            let (hms, ms_part) = time.split_once('.').unwrap_or((time, "0"));
            let mut it = hms.split(':');
            let hh = it.next()?.parse::<u32>().ok()?;
            let mm = it.next()?.parse::<u32>().ok()?;
            let ss = it.next()?.parse::<u32>().ok()?;
            let ms = ms_part
                .chars()
                .take(3)
                .collect::<String>()
                .parse::<u32>()
                .unwrap_or(0);
            (hh, mm, ss, ms)
        };
        Some(civil_to_ms(y, m, d, hh, mm, ss, ms))
    }

    fn ms_to_iso(ms: i64) -> String {
        // Convert epoch ms to UTC date/time. This uses a simple civil conversion.
        let (y, mo, d, hh, mm, ss, milli) = ms_to_civil(ms);
        format!(
            "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
            y, mo, d, hh, mm, ss, milli
        )
    }

    fn ms_to_civil(ms: i64) -> (i32, u32, u32, u32, u32, u32, u32) {
        let secs = ms.div_euclid(1000);
        let milli = (ms.rem_euclid(1000)) as u32;
        let days = secs.div_euclid(86_400);
        let sod = secs.rem_euclid(86_400) as u32;
        let hh = sod / 3600;
        let mm = (sod % 3600) / 60;
        let ss = sod % 60;
        let (y, mo, d) = days_to_civil(days);
        (y, mo, d, hh, mm, ss, milli)
    }

    // Howard Hinnant's civil-from-days algorithm.
    fn days_to_civil(z: i64) -> (i32, u32, u32) {
        let z = z + 719468;
        let era = if z >= 0 { z } else { z - 146096 } / 146097;
        let doe = z - era * 146097; // [0, 146096]
        let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365; // [0, 399]
        let y = (yoe as i32) + (era as i32) * 400;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
        let mp = (5 * doy + 2) / 153; // [0, 11]
        let d = (doy - (153 * mp + 2) / 5 + 1) as u32; // [1, 31]
        let m = (mp + if mp < 10 { 3 } else { -9 }) as i32; // [1, 12]
        let y = y + if m <= 2 { 1 } else { 0 };
        (y, m as u32, d)
    }

    fn civil_to_ms(y: i32, m: u32, d: u32, hh: u32, mm: u32, ss: u32, milli: u32) -> i64 {
        let days = civil_to_days(y, m, d);
        let secs = days * 86_400 + (hh as i64) * 3600 + (mm as i64) * 60 + (ss as i64);
        secs * 1000 + milli as i64
    }

    fn civil_to_days(y: i32, m: u32, d: u32) -> i64 {
        let y = y as i64 - if m <= 2 { 1 } else { 0 };
        let era = if y >= 0 { y } else { y - 399 } / 400;
        let yoe = y - era * 400;
        let m = m as i64;
        let d = d as i64;
        let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        doe + era * 146097 - 719468
    }
}

mod hex {
    pub fn encode(bytes: impl AsRef<[u8]>) -> String {
        const LUT: &[u8; 16] = b"0123456789abcdef";
        let b = bytes.as_ref();
        let mut s = String::with_capacity(b.len() * 2);
        for &v in b {
            s.push(LUT[(v >> 4) as usize] as char);
            s.push(LUT[(v & 0x0f) as usize] as char);
        }
        s
    }
}
