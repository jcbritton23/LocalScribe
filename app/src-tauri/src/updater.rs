use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct UpdateInfo {
    pub version: String,
    pub release_notes: String,
    pub download_url: String,
    pub is_critical: bool,
    pub platform: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub enum UpdateStatus {
    UpdateAvailable(UpdateInfo),
    UpToDate,
    CheckFailed(String),
    NotSupported,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct InternetAccessDecision {
    pub allowed: bool,
    pub reason: Option<String>,
    pub title: Option<String>,
    pub message: Option<String>,
}

pub fn evaluate_internet_access(_action_label: &str) -> InternetAccessDecision {
    InternetAccessDecision {
        allowed: true,
        reason: None,
        title: None,
        message: None,
    }
}

pub struct UpdaterManager {
    #[cfg(target_os = "windows")]
    store_context_initialized: bool,
}

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[cfg(target_os = "windows")]
fn hide_spawned_process_window(cmd: &mut std::process::Command) {
    cmd.creation_flags(CREATE_NO_WINDOW);
}

impl UpdaterManager {
    pub fn new() -> Self {
        Self {
            #[cfg(target_os = "windows")]
            store_context_initialized: false,
        }
    }

    pub fn initialize(&mut self, app: &AppHandle) -> Result<(), String> {
        let _ = app;

        #[cfg(target_os = "windows")]
        {
            self.store_context_initialized = true;
        }

        Ok(())
    }

    pub async fn check_for_updates(&self, _app: &AppHandle) -> Result<UpdateStatus, String> {
        let access_decision = evaluate_internet_access("check for updates");
        if !access_decision.allowed {
            return Err(access_decision.message.unwrap_or_else(|| {
                "Internet access is currently blocked by airgap settings".to_string()
            }));
        }

        #[cfg(target_os = "windows")]
        {
            return match self.check_windows_store_updates().await {
                Ok(Some(update_info)) => Ok(UpdateStatus::UpdateAvailable(update_info)),
                Ok(None) => Ok(UpdateStatus::UpToDate),
                Err(e) => Ok(UpdateStatus::CheckFailed(format!(
                    "Windows Store check failed: {}",
                    e
                ))),
            };
        }

        #[cfg(not(target_os = "windows"))]
        {
            Ok(UpdateStatus::NotSupported)
        }
    }

    #[cfg(target_os = "windows")]
    pub async fn install_update(&self) -> Result<(), String> {
        let access_decision = evaluate_internet_access("install update");
        if !access_decision.allowed {
            return Err(access_decision.message.unwrap_or_else(|| {
                "Internet access is currently blocked by airgap settings".to_string()
            }));
        }

        self.open_windows_store_page().await
    }

    #[cfg(target_os = "windows")]
    async fn check_windows_store_updates(&self) -> Result<Option<UpdateInfo>, String> {
        Ok(None)
    }

    #[cfg(target_os = "windows")]
    async fn open_windows_store_page(&self) -> Result<(), String> {
        let store_uri = "ms-windows-store://pdp/?productid=9N4MJ1CPJ3X6";

        use std::process::Command;

        let mut cmd = Command::new("cmd");
        hide_spawned_process_window(&mut cmd);
        cmd.args(["/C", "start", store_uri])
            .spawn()
            .map_err(|e| format!("Failed to open Microsoft Store: {}", e))?;

        Ok(())
    }

    #[cfg(target_os = "windows")]
    pub async fn open_store_updates(&self) -> Result<(), String> {
        let access_decision = evaluate_internet_access("open Microsoft Store updates");
        if !access_decision.allowed {
            return Err(access_decision.message.unwrap_or_else(|| {
                "Internet access is currently blocked by airgap settings".to_string()
            }));
        }

        self.open_windows_store_page().await
    }

    #[cfg(not(target_os = "windows"))]
    pub async fn open_store_updates(&self) -> Result<(), String> {
        Err("Microsoft Store updates are only available on Windows".to_string())
    }
}

#[tauri::command]
pub async fn check_for_updates(app: AppHandle) -> Result<UpdateStatus, String> {
    let manager = app.state::<UpdaterManager>();
    manager.check_for_updates(&app).await
}

#[tauri::command]
pub async fn install_update(_app: AppHandle) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let manager = _app.state::<UpdaterManager>();
        return manager.install_update().await;
    }

    #[cfg(not(target_os = "windows"))]
    {
        Err("Automatic install is not supported on this platform".to_string())
    }
}

#[tauri::command]
pub async fn open_store_updates(app: AppHandle) -> Result<(), String> {
    let manager = app.state::<UpdaterManager>();
    manager.open_store_updates().await
}

#[tauri::command]
pub fn get_platform_info() -> String {
    #[cfg(target_os = "macos")]
    {
        "macOS".to_string()
    }

    #[cfg(target_os = "windows")]
    {
        "Windows".to_string()
    }

    #[cfg(target_os = "linux")]
    {
        "Linux".to_string()
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        "Unknown".to_string()
    }
}
