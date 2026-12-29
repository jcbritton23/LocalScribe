use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Key, Nonce,
};
use base64::{engine::general_purpose, Engine as _};
use pbkdf2::pbkdf2_hmac;
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};
use tauri_plugin_store::StoreExt;
use tokio::fs;

const SALT_SIZE: usize = 32;
const KEY_SIZE: usize = 32;
const NONCE_SIZE: usize = 12;
const PBKDF2_ITERATIONS: u32 = 100_000;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct LanguageLibraryItem {
    pub id: String,
    pub file_name: String,
    pub description: String,
    pub use_with: String, // "All Templates" or JSON array of template keys
    pub file_path: String,
    pub file_size: u64,
    pub file_type: String,
    pub uploaded_at: String,
    pub last_modified: String,
    pub tags: Vec<String>,
    pub is_public: bool,
}

pub struct EncryptionService {
    app_data_dir: PathBuf,
    encryption_key: Vec<u8>,
}

impl EncryptionService {
    pub async fn new(app: AppHandle) -> Result<Self, String> {
        let app_data_dir = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("Failed to get app data directory: {}", e))?;

        // Create language library directory
        let library_dir = app_data_dir.join("language_library");
        fs::create_dir_all(&library_dir)
            .await
            .map_err(|e| format!("Failed to create language library directory: {}", e))?;

        // Get or create encryption key from secure store
        let encryption_key = Self::get_or_create_encryption_key(&app).await?;

        Ok(Self {
            app_data_dir: library_dir,
            encryption_key,
        })
    }

    async fn get_or_create_encryption_key(app: &AppHandle) -> Result<Vec<u8>, String> {
        let store = app
            .store("encryption_keys.json")
            .map_err(|e| format!("Failed to access secure store: {}", e))?;

        // Check if we already have an encryption key
        if let Some(key_b64) = store.get("language_library_key") {
            if let Some(key_str) = key_b64.as_str() {
                return general_purpose::STANDARD
                    .decode(key_str)
                    .map_err(|e| format!("Failed to decode stored key: {}", e));
            }
        }

        // Generate a new key and salt
        let mut salt = vec![0u8; SALT_SIZE];
        OsRng.fill_bytes(&mut salt);

        let mut key = vec![0u8; KEY_SIZE];
        pbkdf2_hmac::<Sha256>(
            b"LocalScribe-LanguageLibrary-Key",
            &salt,
            PBKDF2_ITERATIONS,
            &mut key,
        );

        // Store the key in the secure store
        let key_b64 = general_purpose::STANDARD.encode(&key);
        let salt_b64 = general_purpose::STANDARD.encode(&salt);

        store.set("language_library_key", key_b64);
        store.set("language_library_salt", salt_b64);

        if let Err(e) = store.save() {
            return Err(format!("Failed to save encryption key: {}", e));
        }

        Ok(key)
    }

    pub async fn save_language_library_item(
        &self,
        item: LanguageLibraryItem,
        data: Vec<u8>,
    ) -> Result<(), String> {
        let file_path = self.app_data_dir.join(format!("{}.encrypted", item.id));

        // Encrypt the data
        let encrypted_data = self.encrypt_data(&data)?;

        // Save the encrypted file
        fs::write(&file_path, &encrypted_data)
            .await
            .map_err(|e| format!("Failed to write encrypted file: {}", e))?;

        // Save metadata (unencrypted, but in a separate location)
        // IMPORTANT: metadata.json should NEVER contain PHI - only file descriptors, tags, template keys
        let metadata_path = self.app_data_dir.join("metadata.json");
        let mut metadata = self.load_metadata().await.unwrap_or_default();
        metadata.push(item);

        let metadata_json = serde_json::to_string_pretty(&metadata)
            .map_err(|e| format!("Failed to serialize metadata: {}", e))?;

        fs::write(&metadata_path, metadata_json)
            .await
            .map_err(|e| format!("Failed to write metadata: {}", e))?;

        Ok(())
    }

    pub async fn load_language_library_item(
        &self,
        item_id: String,
    ) -> Result<(LanguageLibraryItem, Vec<u8>), String> {
        let metadata = self.load_metadata().await?;
        let item = metadata
            .iter()
            .find(|item| item.id == item_id)
            .ok_or("Language library item not found")?
            .clone();

        let file_path = self.app_data_dir.join(format!("{}.encrypted", item_id));
        let encrypted_data = fs::read(&file_path)
            .await
            .map_err(|e| format!("Failed to read encrypted file: {}", e))?;

        let decrypted_data = self.decrypt_data(&encrypted_data)?;

        Ok((item, decrypted_data))
    }

    pub async fn delete_language_library_item(&self, item_id: String) -> Result<(), String> {
        // Remove encrypted file
        let file_path = self.app_data_dir.join(format!("{}.encrypted", item_id));
        if file_path.exists() {
            fs::remove_file(&file_path)
                .await
                .map_err(|e| format!("Failed to delete encrypted file: {}", e))?;
        }

        // Update metadata
        let mut metadata = self.load_metadata().await?;
        metadata.retain(|item| item.id != item_id);

        let metadata_path = self.app_data_dir.join("metadata.json");
        let metadata_json = serde_json::to_string_pretty(&metadata)
            .map_err(|e| format!("Failed to serialize metadata: {}", e))?;

        fs::write(&metadata_path, metadata_json)
            .await
            .map_err(|e| format!("Failed to write metadata: {}", e))?;

        Ok(())
    }

    pub async fn list_language_library_items(&self) -> Result<Vec<LanguageLibraryItem>, String> {
        self.load_metadata().await
    }

    async fn load_metadata(&self) -> Result<Vec<LanguageLibraryItem>, String> {
        let metadata_path = self.app_data_dir.join("metadata.json");

        if !metadata_path.exists() {
            return Ok(Vec::new());
        }

        let metadata_json = fs::read_to_string(&metadata_path)
            .await
            .map_err(|e| format!("Failed to read metadata: {}", e))?;

        serde_json::from_str(&metadata_json).map_err(|e| format!("Failed to parse metadata: {}", e))
    }

    fn encrypt_data(&self, data: &[u8]) -> Result<Vec<u8>, String> {
        let key = Key::<Aes256Gcm>::from_slice(&self.encryption_key);
        let cipher = Aes256Gcm::new(key);

        let mut nonce_bytes = vec![0u8; NONCE_SIZE];
        OsRng.fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::from_slice(&nonce_bytes);

        let ciphertext = cipher
            .encrypt(nonce, data)
            .map_err(|e| format!("Encryption failed: {}", e))?;

        // Combine nonce + ciphertext
        let mut result = nonce_bytes;
        result.extend(ciphertext);

        Ok(result)
    }

    fn decrypt_data(&self, encrypted_data: &[u8]) -> Result<Vec<u8>, String> {
        if encrypted_data.len() < NONCE_SIZE {
            return Err("Encrypted data too short".to_string());
        }

        let key = Key::<Aes256Gcm>::from_slice(&self.encryption_key);
        let cipher = Aes256Gcm::new(key);

        let (nonce_bytes, ciphertext) = encrypted_data.split_at(NONCE_SIZE);
        let nonce = Nonce::from_slice(nonce_bytes);

        cipher
            .decrypt(nonce, ciphertext)
            .map_err(|e| format!("Decryption failed: {}", e))
    }
}

#[tauri::command]
pub async fn save_language_library_item(
    app: AppHandle,
    item: LanguageLibraryItem,
    data: Vec<u8>,
) -> Result<(), String> {
    let encryption_service = EncryptionService::new(app).await?;
    encryption_service
        .save_language_library_item(item, data)
        .await
}

#[tauri::command]
pub async fn load_language_library_item(
    app: AppHandle,
    item_id: String,
) -> Result<(LanguageLibraryItem, Vec<u8>), String> {
    let encryption_service = EncryptionService::new(app).await?;
    encryption_service.load_language_library_item(item_id).await
}

#[tauri::command]
pub async fn delete_language_library_item(app: AppHandle, item_id: String) -> Result<(), String> {
    let encryption_service = EncryptionService::new(app).await?;
    encryption_service
        .delete_language_library_item(item_id)
        .await
}

#[tauri::command]
pub async fn list_language_library_items(
    app: AppHandle,
) -> Result<Vec<LanguageLibraryItem>, String> {
    let encryption_service = EncryptionService::new(app).await?;
    encryption_service.list_language_library_items().await
}

#[tauri::command]
pub async fn get_app_data_dir(app: AppHandle) -> Result<String, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data directory: {}", e))?;
    Ok(app_data_dir.to_string_lossy().to_string())
}
