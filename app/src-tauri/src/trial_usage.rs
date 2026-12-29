use crate::secure_storage;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::PathBuf;

const TRIAL_LEDGER_STORAGE_KEY: &str = "trial_usage_ledger_v1";
const TRIAL_LEDGER_FILENAME: &str = "trial-ledger-v1.json";
const PUBLISHER_CACHE_SUBDIR: &str = "LocalScribe";
const TRIAL_LEDGER_SIGNATURE_PEPPER: &str = "localscribe-trial-ledger-v1";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TrialUsageLedger {
    pub credits_used: u32,
    pub purchase_date: Option<u64>,
    pub post_window_baseline_used: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignedTrialUsageLedger {
    version: u32,
    device_fingerprint: String,
    payload: TrialUsageLedger,
    signature: String,
}

fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    format!("{:x}", hasher.finalize())
}

fn trial_device_fingerprint() -> String {
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::HKEY_LOCAL_MACHINE;
        use winreg::RegKey;

        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        if let Ok(key) = hklm.open_subkey("SOFTWARE\\Microsoft\\Cryptography") {
            if let Ok(guid) = key.get_value::<String, _>("MachineGuid") {
                return sha256_hex(&guid);
            }
        }
    }

    let host = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "unknown-device".to_string());
    sha256_hex(&host)
}

fn sign_trial_payload(device_fingerprint: &str, payload: &TrialUsageLedger) -> Result<String, String> {
    let serialized = serde_json::to_string(payload)
        .map_err(|e| format!("Failed to serialize trial payload: {e}"))?;
    Ok(sha256_hex(&format!(
        "{TRIAL_LEDGER_SIGNATURE_PEPPER}|{device_fingerprint}|{serialized}"
    )))
}

fn encode_signed_ledger(payload: &TrialUsageLedger) -> Result<String, String> {
    let device_fingerprint = trial_device_fingerprint();
    let signature = sign_trial_payload(&device_fingerprint, payload)?;
    serde_json::to_string(&SignedTrialUsageLedger {
        version: 1,
        device_fingerprint,
        payload: payload.clone(),
        signature,
    })
    .map_err(|e| format!("Failed to encode signed trial ledger: {e}"))
}

fn decode_signed_ledger(raw: &str) -> Result<TrialUsageLedger, String> {
    let signed: SignedTrialUsageLedger = serde_json::from_str(raw)
        .map_err(|e| format!("Failed to parse trial ledger: {e}"))?;

    if signed.version != 1 {
        return Err(format!("Unsupported trial ledger version: {}", signed.version));
    }

    let current_device_fingerprint = trial_device_fingerprint();
    if signed.device_fingerprint != current_device_fingerprint {
        return Err("Trial ledger belongs to a different device".to_string());
    }

    let expected_signature = sign_trial_payload(&signed.device_fingerprint, &signed.payload)?;
    if signed.signature != expected_signature {
        return Err("Trial ledger signature mismatch".to_string());
    }

    Ok(signed.payload)
}

#[cfg(target_os = "windows")]
fn current_package_family_name() -> Option<String> {
    use windows::core::PWSTR;
    use windows::Win32::Storage::Packaging::Appx::GetCurrentPackageFamilyName;

    let mut length = 0u32;
    let first = unsafe { GetCurrentPackageFamilyName(&mut length, Some(PWSTR::null())) };
    if length == 0 || first.is_ok() {
        return None;
    }

    let mut buffer = vec![0u16; length as usize];
    let second = unsafe { GetCurrentPackageFamilyName(&mut length, Some(PWSTR(buffer.as_mut_ptr()))) };
    if second.is_err() || length == 0 {
        return None;
    }

    let end = length.saturating_sub(1) as usize;
    Some(String::from_utf16_lossy(&buffer[..end]))
}

#[cfg(target_os = "windows")]
fn publisher_cache_trial_ledger_path() -> Option<PathBuf> {
    let package_family_name = current_package_family_name()?;
    let local_app_data = std::env::var_os("LOCALAPPDATA")?;
    Some(
        PathBuf::from(local_app_data)
            .join("Packages")
            .join(package_family_name)
            .join("AC")
            .join("PublisherCache")
            .join(PUBLISHER_CACHE_SUBDIR)
            .join(TRIAL_LEDGER_FILENAME),
    )
}

#[cfg(not(target_os = "windows"))]
fn publisher_cache_trial_ledger_path() -> Option<PathBuf> {
    None
}

fn read_trial_ledger_from_publisher_cache() -> Result<Option<TrialUsageLedger>, String> {
    let Some(path) = publisher_cache_trial_ledger_path() else {
        return Ok(None);
    };
    if !path.exists() {
        return Ok(None);
    }
    let raw = fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read publisher cache trial ledger {}: {e}", path.display()))?;
    decode_signed_ledger(&raw).map(Some)
}

fn write_trial_ledger_to_publisher_cache(payload: &TrialUsageLedger) -> Result<(), String> {
    let Some(path) = publisher_cache_trial_ledger_path() else {
        return Ok(());
    };
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| {
            format!(
                "Failed to create publisher cache directory {}: {e}",
                parent.display()
            )
        })?;
    }
    let encoded = encode_signed_ledger(payload)?;
    fs::write(&path, encoded)
        .map_err(|e| format!("Failed to write publisher cache trial ledger {}: {e}", path.display()))
}

fn read_trial_ledger_from_secure_storage() -> Result<Option<TrialUsageLedger>, String> {
    let Some(raw) = secure_storage::get_secure_data_value(TRIAL_LEDGER_STORAGE_KEY)? else {
        return Ok(None);
    };
    if raw.trim().is_empty() {
        return Ok(None);
    }
    decode_signed_ledger(&raw).map(Some)
}

fn write_trial_ledger_to_secure_storage(payload: &TrialUsageLedger) -> Result<(), String> {
    let encoded = encode_signed_ledger(payload)?;
    secure_storage::store_secure_data_value(TRIAL_LEDGER_STORAGE_KEY, &encoded)
}

fn merge_trial_ledgers(local: Option<TrialUsageLedger>, persisted: Option<TrialUsageLedger>) -> Option<TrialUsageLedger> {
    match (local, persisted) {
        (None, None) => None,
        (Some(ledger), None) | (None, Some(ledger)) => Some(ledger),
        (Some(local), Some(persisted)) => {
            let purchase_date = match (local.purchase_date, persisted.purchase_date) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (Some(a), None) => Some(a),
                (None, Some(b)) => Some(b),
                (None, None) => None,
            };
            let credits_used = local.credits_used.max(persisted.credits_used);
            let post_window_baseline_used = match (
                local.post_window_baseline_used,
                persisted.post_window_baseline_used,
            ) {
                (Some(a), Some(b)) => Some(a.max(b)),
                (Some(a), None) => Some(a),
                (None, Some(b)) => Some(b),
                (None, None) => None,
            };

            Some(TrialUsageLedger {
                credits_used,
                purchase_date,
                post_window_baseline_used,
            })
        }
    }
}

pub fn get_trial_usage_ledger_value() -> Result<Option<TrialUsageLedger>, String> {
    let publisher_cache = read_trial_ledger_from_publisher_cache().ok().flatten();
    let secure_storage = read_trial_ledger_from_secure_storage().ok().flatten();
    let merged = merge_trial_ledgers(publisher_cache, secure_storage);
    if let Some(ref payload) = merged {
        let _ = write_trial_ledger_to_secure_storage(payload);
        let _ = write_trial_ledger_to_publisher_cache(payload);
    }
    Ok(merged)
}

pub fn store_trial_usage_ledger_value(payload: &TrialUsageLedger) -> Result<(), String> {
    write_trial_ledger_to_secure_storage(payload)?;
    write_trial_ledger_to_publisher_cache(payload)?;
    Ok(())
}

#[tauri::command]
pub fn get_trial_usage_ledger() -> Result<Option<TrialUsageLedger>, String> {
    get_trial_usage_ledger_value()
}

#[tauri::command]
pub fn store_trial_usage_ledger(payload: TrialUsageLedger) -> Result<(), String> {
    store_trial_usage_ledger_value(&payload)
}
