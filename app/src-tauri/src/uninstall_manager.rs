use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

use crate::compliance_log;
use crate::secure_storage;

const RAW_LICENSE_KEY_STORAGE_KEY: &str = "localscribe_license_key_raw";
const LICENSE_ID_STORAGE_KEY: &str = "license_id";
const LICENSE_PLAN_STORAGE_KEY: &str = "license_plan";
const LICENSE_INSTANCE_ID_STORAGE_KEY: &str = "license_instance_id";

#[derive(Debug, Serialize, Deserialize)]
pub struct UninstallEvent {
    pub timestamp: DateTime<Utc>,
    pub platform: String,
    pub uninstall_method: UninstallMethod,
    pub license_deactivated: bool,
    pub data_paths_deleted: Vec<String>,
    pub completion_status: CompletionStatus,
    pub error_details: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub enum UninstallMethod {
    ApplicationSettings,
    ControlPanel,
    CommandLine,
}

#[derive(Debug, Serialize, Deserialize)]
pub enum CompletionStatus {
    Success,
    Partial,
    Failed,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct LicenseDeactivationEvent {
    pub timestamp: DateTime<Utc>,
    pub license_id: String,
    pub plan: String,
    pub deactivation_reason: DeactivationReason,
    pub method: DeactivationMethod,
    pub success: bool,
    pub error_details: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub enum DeactivationReason {
    Uninstall,
    Transfer,
    DeviceUpgrade,
    ManualDeactivation,
    SecurityLockout,
}

#[derive(Debug, Serialize, Deserialize)]
pub enum DeactivationMethod {
    AutomaticUninstall,
    UserInitiated,
    SystemCleanup,
}

pub struct UninstallManager {
    platform: String,
    data_paths: Vec<PathBuf>,
    app: AppHandle,
}

impl UninstallManager {
    pub fn new(app: AppHandle) -> Self {
        let platform = std::env::consts::OS.to_string();
        let data_paths = Self::get_data_paths(&app, &platform);

        Self {
            platform,
            data_paths,
            app,
        }
    }

    fn get_data_paths(app: &AppHandle, platform: &str) -> Vec<PathBuf> {
        let mut paths: Vec<PathBuf> = Vec::new();
        let mut explicit_paths: Vec<PathBuf> = Vec::new();

        if let Ok(app_data) = app.path().app_data_dir() {
            explicit_paths.push(app_data.clone());
            paths.push(app_data);
        }

        if let Ok(app_local_data) = app.path().app_local_data_dir() {
            explicit_paths.push(app_local_data.clone());
            paths.push(app_local_data);
        }

        if let Some(app_data) = Self::get_app_data_dir() {
            paths.push(app_data);
        }

        if let Some(local_data) = Self::get_local_data_dir() {
            paths.push(local_data);
        }

        if let Some(cache_data) = Self::get_cache_dir() {
            paths.push(cache_data);
        }

        if let Some(config_data) = Self::get_config_dir() {
            paths.push(config_data);
        }

        if let Some(publisher_cache) = Self::get_publisher_cache_dir(platform) {
            paths.push(publisher_cache);
        }

        // Add platform-specific paths
        match platform {
            "macos" => {
                // dirs::data_dir() already points at ~/Library/Application Support on macOS.
            }
            "windows" => {
                // dirs::data_dir()/data_local_dir() map to AppData/Roaming + AppData/Local on Windows.
            }
            _ => {}
        }

        // Dedupe and safety-filter: only allow paths that clearly point to our app folder.
        let mut seen = HashSet::<PathBuf>::new();
        let explicit_path_set: HashSet<PathBuf> = explicit_paths.into_iter().collect();
        paths
            .into_iter()
            .filter(|p| Self::is_known_app_path(p, &explicit_path_set))
            .filter(|p| seen.insert(p.clone()))
            .collect()
    }

    fn is_known_app_path(path: &Path, explicit_paths: &HashSet<PathBuf>) -> bool {
        if explicit_paths.contains(path) {
            return true;
        }

        matches!(
            path.file_name().and_then(|s| s.to_str()),
            Some("LocalScribe" | "com.localscribe.desktop" | "com.localscribe.app")
        )
    }

    fn get_app_data_dir() -> Option<PathBuf> {
        dirs::data_dir().map(|mut path| {
            path.push("LocalScribe");
            path
        })
    }

    fn get_local_data_dir() -> Option<PathBuf> {
        dirs::data_local_dir().map(|mut path| {
            path.push("LocalScribe");
            path
        })
    }

    fn get_cache_dir() -> Option<PathBuf> {
        dirs::cache_dir().map(|mut path| {
            path.push("LocalScribe");
            path
        })
    }

    fn get_config_dir() -> Option<PathBuf> {
        dirs::config_dir().map(|mut path| {
            path.push("LocalScribe");
            path
        })
    }

    fn get_publisher_cache_dir(platform: &str) -> Option<PathBuf> {
        if platform != "windows" {
            return None;
        }

        std::env::var_os("LOCALAPPDATA").map(|local_app_data| {
            PathBuf::from(local_app_data)
                .join("PublisherCache")
                .join("LocalScribe")
        })
    }

    pub async fn initiate_uninstall(
        &self,
        options: UninstallOptions,
    ) -> Result<UninstallEvent, String> {
        let _ = compliance_log::compliance_log_append(
            self.app.clone(),
            "EVT_UNINSTALL_INITIATED".to_string(),
            None,
            None,
        )
        .await;

        let mut event = UninstallEvent {
            timestamp: Utc::now(),
            platform: self.platform.clone(),
            uninstall_method: options.method,
            license_deactivated: false,
            data_paths_deleted: Vec::new(),
            completion_status: CompletionStatus::Failed,
            error_details: None,
        };

        // Step 1: Deactivate license if requested
        if options.deactivate_license {
            match self.deactivate_license().await {
                Ok(deactivated) => event.license_deactivated = deactivated,
                Err(e) => event.error_details = Some(format!("License deactivation failed: {e}")),
            };
        }

        // Step 2: Export data if requested
        if let Some(export_path) = &options.export_path {
            if let Err(e) = self.export_data(export_path.clone()).await {
                event.error_details = Some(format!("Data export failed: {}", e));
                return Ok(event);
            }
        }

        // Step 3: Delete data
        for path in &self.data_paths {
            if path.exists() {
                match self.secure_delete_directory(path).await {
                    Ok(_) => {
                        event
                            .data_paths_deleted
                            .push(path.to_string_lossy().to_string());
                    }
                    Err(e) => {
                        event.error_details = Some(e);
                    }
                }
            }
        }

        // Step 4: Platform-specific cleanup
        if let Err(e) = self.cleanup_system().await {
            event.error_details = Some(format!("System cleanup failed: {}", e));
        }

        // Determine completion status
        if event.error_details.is_some() {
            event.completion_status = CompletionStatus::Partial;
        } else {
            event.completion_status = CompletionStatus::Success;
        }

        // Do not append a final compliance-log event after wiping app data.
        // The compliance log writer recreates the app-data vault directory on write,
        // which would leave fresh LocalScribe residue behind immediately after cleanup.

        Ok(event)
    }

    async fn deactivate_license(&self) -> Result<bool, String> {
        let stored_license_id = secure_storage::get_secure_data_value(LICENSE_ID_STORAGE_KEY)?
            .unwrap_or_default();
        let stored_plan = secure_storage::get_secure_data_value(LICENSE_PLAN_STORAGE_KEY)?
            .unwrap_or_else(|| "Unknown".to_string());
        let stored_raw_key = secure_storage::get_secure_data_value(RAW_LICENSE_KEY_STORAGE_KEY)?
            .unwrap_or_default();
        let stored_instance_id =
            secure_storage::get_secure_data_value(LICENSE_INSTANCE_ID_STORAGE_KEY)?
                .unwrap_or_default();

        let has_license = !stored_license_id.trim().is_empty()
            || !stored_raw_key.trim().is_empty()
            || !stored_instance_id.trim().is_empty();
        if !has_license {
            return Ok(false);
        }

        // LocalScribe is free. Only clear what an older paid build stored on this device.
        secure_storage::remove_secure_data_value(LICENSE_ID_STORAGE_KEY)?;
        let _ = secure_storage::remove_secure_data_value("license_token");
        let _ = secure_storage::remove_secure_data_value(LICENSE_PLAN_STORAGE_KEY);
        let _ = secure_storage::remove_secure_data_value(LICENSE_INSTANCE_ID_STORAGE_KEY);
        let _ = secure_storage::remove_secure_data_value(RAW_LICENSE_KEY_STORAGE_KEY);
        let _ = secure_storage::remove_secure_data_value("updates_until");

        // Log license deactivation
        let deactivation_event = LicenseDeactivationEvent {
            timestamp: Utc::now(),
            license_id: if stored_license_id.trim().is_empty() {
                "redacted".to_string()
            } else {
                stored_license_id
            },
            plan: stored_plan,
            deactivation_reason: DeactivationReason::Uninstall,
            method: DeactivationMethod::AutomaticUninstall,
            success: true,
            error_details: None,
        };

        let _ = self.log_license_deactivation(&deactivation_event).await;

        Ok(true)
    }

    async fn export_data(&self, export_path: PathBuf) -> Result<(), String> {
        // TODO: Implement data export functionality
        // This would collect all user data and export it to a zip file
        let _ = export_path;
        Ok(())
    }

    async fn secure_delete_directory(&self, path: &PathBuf) -> Result<(), String> {
        if !path.exists() {
            return Ok(());
        }

        // TODO: Implement secure deletion (overwrite files before deletion)
        // Best-effort recursive delete so one locked file doesn't prevent wiping everything else.
        let mut errors = 0usize;
        best_effort_remove_tree(path, &mut errors);
        if errors > 0 {
            return Err("Some files could not be deleted. Quit LocalScribe and try again, or uninstall from system settings.".to_string());
        }
        Ok(())
    }

    async fn cleanup_system(&self) -> Result<(), String> {
        match self.platform.as_str() {
            "macos" => self.cleanup_macos().await,
            "windows" => self.cleanup_windows().await,
            _ => Ok(()), // No cleanup needed for other platforms
        }
    }

    async fn cleanup_macos(&self) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        {
            // Best-effort: keyring cleanup is handled by secure storage deletion.
            return Ok(());
        }
        #[cfg(not(target_os = "macos"))]
        Ok(())
    }

    async fn cleanup_windows(&self) -> Result<(), String> {
        #[cfg(target_os = "windows")]
        {
            // Best-effort: registry/shortcuts are handled by the installer/uninstaller.
            return Ok(());
        }
        #[cfg(not(target_os = "windows"))]
        Ok(())
    }

    async fn log_license_deactivation(
        &self,
        event: &LicenseDeactivationEvent,
    ) -> Result<(), String> {
        let _ = event;
        let _ = compliance_log::compliance_log_append(
            self.app.clone(),
            "EVT_LICENSE_LOCAL_CLEARED".to_string(),
            None,
            None,
        )
        .await;
        Ok(())
    }
}

fn best_effort_remove_tree(path: &PathBuf, errors: &mut usize) {
    let meta = match std::fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(_) => return,
    };

    // Never follow symlinks/junctions outside the app directory tree.
    if meta.file_type().is_symlink() || meta.is_file() {
        if std::fs::remove_file(path).is_err() && std::fs::remove_dir(path).is_err() {
            *errors += 1;
        }
        return;
    }

    if !meta.is_dir() {
        if std::fs::remove_file(path).is_err() {
            *errors += 1;
        }
        return;
    }

    let Ok(entries) = std::fs::read_dir(path) else {
        if std::fs::remove_dir(path).is_err() {
            *errors += 1;
        }
        return;
    };

    for entry in entries.flatten() {
        let child = entry.path();
        let child_meta = match std::fs::symlink_metadata(&child) {
            Ok(m) => m,
            Err(_) => {
                *errors += 1;
                continue;
            }
        };

        if child_meta.file_type().is_symlink() || child_meta.is_file() {
            if std::fs::remove_file(&child).is_err() && std::fs::remove_dir(&child).is_err() {
                *errors += 1;
            }
            continue;
        }

        if child_meta.is_dir() {
            best_effort_remove_tree(&child, errors);
            continue;
        }

        if std::fs::remove_file(&child).is_err() {
            *errors += 1;
        }
    }

    if std::fs::remove_dir(path).is_err() {
        *errors += 1;
    }
}

#[derive(Debug)]
pub struct UninstallOptions {
    pub method: UninstallMethod,
    pub deactivate_license: bool,
    pub export_path: Option<PathBuf>,
}

#[tauri::command]
pub async fn initiate_uninstall(
    app: AppHandle,
    method: String,
    deactivate_license: bool,
    export_path: Option<String>,
) -> Result<String, String> {
    let uninstall_method = match method.as_str() {
        "application_settings" => UninstallMethod::ApplicationSettings,
        "control_panel" => UninstallMethod::ControlPanel,
        "command_line" => UninstallMethod::CommandLine,
        _ => return Err("Invalid uninstall method".to_string()),
    };

    let export_path_buf = export_path.map(PathBuf::from);

    let options = UninstallOptions {
        method: uninstall_method,
        deactivate_license,
        export_path: export_path_buf,
    };

    let manager = UninstallManager::new(app);
    let event = manager.initiate_uninstall(options).await?;

    match serde_json::to_string(&event) {
        Ok(json) => Ok(json),
        Err(e) => Err(format!("Failed to serialize event: {}", e)),
    }
}

#[tauri::command]
pub async fn get_uninstall_info(app: AppHandle) -> Result<String, String> {
    let manager = UninstallManager::new(app);

    let info = serde_json::json!({
        "platform": manager.platform,
        "data_paths": manager.data_paths.iter().map(|p| p.to_string_lossy().to_string()).collect::<Vec<_>>(),
        "has_license": secure_storage::get_secure_data_value(LICENSE_ID_STORAGE_KEY).is_ok_and(|opt| opt.is_some())
            || secure_storage::get_secure_data_value(RAW_LICENSE_KEY_STORAGE_KEY).is_ok_and(|opt| opt.is_some())
            || secure_storage::get_secure_data_value(LICENSE_INSTANCE_ID_STORAGE_KEY).is_ok_and(|opt| opt.is_some()),
        "trial_anchor_present": secure_storage::get_secure_data_value("trial_anchor_v1").is_ok_and(|opt| opt.is_some())
            || secure_storage::get_secure_data_value("trial_usage_ledger_v1").is_ok_and(|opt| opt.is_some()),
    });

    Ok(info.to_string())
}
