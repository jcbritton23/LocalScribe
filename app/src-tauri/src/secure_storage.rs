use keyring::{Entry, Error as KeyringError};

const KEYRING_SERVICE: &str = "LocalScribe";
const ACCOUNT_PREFIX: &str = "secure_storage_v1:";

fn validate_key(key: &str) -> Result<(), String> {
    let key = key.trim();
    if key.is_empty() {
        return Err("key is required".to_string());
    }
    // Keep keys predictable and portable across OS credential managers.
    if !key
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
    {
        return Err("key contains invalid characters".to_string());
    }
    Ok(())
}

fn entry_for_key(key: &str) -> Result<Entry, String> {
    validate_key(key)?;
    Entry::new(KEYRING_SERVICE, &format!("{ACCOUNT_PREFIX}{key}"))
        .map_err(|e| format!("Failed to open secure storage entry: {e}"))
}

pub fn store_secure_data_value(key: &str, value: &str) -> Result<(), String> {
    validate_key(key)?;
    if value.is_empty() {
        // Prevent silent footguns: callers should remove instead of storing empty secrets.
        return Err("value must be non-empty".to_string());
    }
    let entry = entry_for_key(key)?;
    entry
        .set_password(value)
        .map_err(|e| format!("Failed to store secure data: {e}"))
}

pub fn get_secure_data_value(key: &str) -> Result<Option<String>, String> {
    let entry = entry_for_key(key)?;
    match entry.get_password() {
        Ok(v) => Ok(Some(v)),
        Err(KeyringError::NoEntry) => Ok(None),
        Err(e) => Err(format!("Failed to read secure data: {e}")),
    }
}

pub fn remove_secure_data_value(key: &str) -> Result<(), String> {
    let entry = entry_for_key(key)?;
    match entry.delete_credential() {
        Ok(_) => Ok(()),
        Err(KeyringError::NoEntry) => Ok(()),
        Err(e) => Err(format!("Failed to remove secure data: {e}")),
    }
}

#[tauri::command]
pub fn store_secure_data(key: String, value: String) -> Result<(), String> {
    store_secure_data_value(&key, &value)
}

#[tauri::command]
pub fn get_secure_data(key: String) -> Result<String, String> {
    Ok(get_secure_data_value(&key)?.unwrap_or_default())
}

#[tauri::command]
pub fn remove_secure_data(key: String) -> Result<(), String> {
    remove_secure_data_value(&key)
}
