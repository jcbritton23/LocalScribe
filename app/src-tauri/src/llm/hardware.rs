use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::Path;
use std::process::Command;
use tauri::Emitter;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
#[cfg(target_os = "windows")]
use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[cfg(target_os = "windows")]
fn hide_spawned_process_window(cmd: &mut Command) {
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(target_os = "windows"))]
fn hide_spawned_process_window(_cmd: &mut Command) {}

/// GPU device info returned from detection
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GpuDevice {
    pub id: String,   // e.g., "Vulkan0", "Vulkan1", "Metal0"
    pub name: String, // e.g., "NVIDIA GeForce RTX 4060 Laptop GPU"
    pub vram_total_mb: u32,
    pub vram_free_mb: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SystemHardwareInfo {
    pub total_memory_mb: Option<u32>,
    pub free_memory_mb: Option<u32>,
    pub memory_pressure_level: Option<u32>,
    pub commit_available_mb: Option<u32>,
    pub logical_cpu_count: Option<u32>,
    pub load_avg_one: Option<f32>,
}

#[cfg(target_os = "macos")]
fn parse_macos_vm_stat_page_size(output: &str) -> Option<u64> {
    for line in output.lines() {
        if !line.contains("page size of") {
            continue;
        }
        let digits: String = line.chars().filter(|c| c.is_ascii_digit()).collect();
        if let Ok(value) = digits.parse::<u64>() {
            if value > 0 {
                return Some(value);
            }
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn parse_macos_vm_stat_counter(output: &str, label: &str) -> Option<u64> {
    for line in output.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with(label) {
            continue;
        }
        let digits: String = trimmed.chars().filter(|c| c.is_ascii_digit()).collect();
        if let Ok(value) = digits.parse::<u64>() {
            return Some(value);
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn read_macos_unified_memory_mb() -> Option<(u32, u32)> {
    let total_output = Command::new("sysctl")
        .arg("-n")
        .arg("hw.memsize")
        .output()
        .ok()?;
    let total_text = String::from_utf8_lossy(&total_output.stdout);
    let total_bytes = total_text.trim().parse::<u64>().ok()?;

    let vm_output = Command::new("vm_stat").output().ok()?;
    let vm_text = String::from_utf8_lossy(&vm_output.stdout);
    let page_size = parse_macos_vm_stat_page_size(&vm_text).unwrap_or(4096);
    let free_pages = parse_macos_vm_stat_counter(&vm_text, "Pages free")?;
    let speculative_pages = parse_macos_vm_stat_counter(&vm_text, "Pages speculative").unwrap_or(0);
    let inactive_pages = parse_macos_vm_stat_counter(&vm_text, "Pages inactive")?;

    let reclaimable_bytes = page_size.saturating_mul(
        free_pages
            .saturating_add(speculative_pages)
            .saturating_add(inactive_pages),
    );

    let to_mb = |bytes: u64| -> u32 {
        let mb = bytes / (1024 * 1024);
        u32::try_from(mb).unwrap_or(u32::MAX)
    };

    Some((to_mb(total_bytes), to_mb(reclaimable_bytes)))
}

#[cfg(target_os = "macos")]
fn apply_macos_unified_memory_fallback(devices: &mut Vec<GpuDevice>) {
    let Some((total_mb, free_mb)) = read_macos_unified_memory_mb() else {
        return;
    };

    for device in devices.iter_mut() {
        if !device.id.starts_with("Metal") {
            continue;
        }
        if device.vram_total_mb == 0 {
            device.vram_total_mb = total_mb;
        }
        if device.vram_free_mb == 0 {
            device.vram_free_mb = free_mb;
        }
    }
}

#[cfg(target_os = "macos")]
fn read_total_system_memory_mb() -> Option<u32> {
    read_macos_unified_memory_mb().map(|(total_mb, _)| total_mb)
}

#[cfg(target_os = "macos")]
fn read_free_system_memory_mb() -> Option<u32> {
    read_macos_unified_memory_mb().map(|(_, free_mb)| free_mb)
}

#[cfg(target_os = "macos")]
fn read_logical_cpu_count() -> Option<u32> {
    let output = Command::new("sysctl")
        .arg("-n")
        .arg("hw.logicalcpu")
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    text.trim().parse::<u32>().ok()
}

#[cfg(target_os = "macos")]
fn read_load_avg_one() -> Option<f32> {
    let output = Command::new("sysctl")
        .arg("-n")
        .arg("vm.loadavg")
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    let trimmed = text.trim().trim_start_matches('{').trim_end_matches('}');
    let first = trimmed.split_whitespace().next()?;
    first.parse::<f32>().ok()
}

#[cfg(target_os = "windows")]
fn read_total_system_memory_mb() -> Option<u32> {
    let mut memory_status = MEMORYSTATUSEX::default();
    memory_status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;

    unsafe {
        if GlobalMemoryStatusEx(&mut memory_status).is_err() {
            return None;
        }
    }

    let total_mb = memory_status.ullTotalPhys / (1024 * 1024);
    Some(u32::try_from(total_mb).unwrap_or(u32::MAX))
}

#[cfg(target_os = "windows")]
fn read_free_system_memory_mb() -> Option<u32> {
    let mut memory_status = MEMORYSTATUSEX::default();
    memory_status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;

    unsafe {
        if GlobalMemoryStatusEx(&mut memory_status).is_err() {
            return None;
        }
    }

    let free_mb = memory_status.ullAvailPhys / (1024 * 1024);
    Some(u32::try_from(free_mb).unwrap_or(u32::MAX))
}

#[cfg(target_os = "windows")]
fn read_logical_cpu_count() -> Option<u32> {
    std::thread::available_parallelism()
        .ok()
        .and_then(|n| u32::try_from(n.get()).ok())
}

#[cfg(target_os = "windows")]
fn read_load_avg_one() -> Option<f32> {
    None
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn read_total_system_memory_mb() -> Option<u32> {
    None
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn read_free_system_memory_mb() -> Option<u32> {
    None
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn read_logical_cpu_count() -> Option<u32> {
    std::thread::available_parallelism()
        .ok()
        .and_then(|n| u32::try_from(n.get()).ok())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn read_load_avg_one() -> Option<f32> {
    None
}

/// Detect available GPU devices by running llama-server --list-devices
#[tauri::command]
pub async fn list_gpu_devices(app: tauri::AppHandle) -> Result<Vec<GpuDevice>, String> {
    fn parse_llama_devices(output: &str, expected_prefix: &str) -> Vec<GpuDevice> {
        let mut devices = Vec::new();

        for raw_line in output.lines() {
            let line = raw_line.trim().trim_start_matches('-').trim();
            if !line.starts_with(expected_prefix) || !line.contains(':') {
                continue;
            }

            let Some((id_part, rest)) = line.split_once(':') else {
                continue;
            };
            let id = id_part.trim().to_string();
            let rest = rest.trim();

            let (name, vram_info) = if let Some(paren_start) = rest.rfind('(') {
                (rest[..paren_start].trim().to_string(), &rest[paren_start..])
            } else {
                (rest.to_string(), "")
            };

            let nums: Vec<u32> = vram_info
                .split(|c: char| !c.is_ascii_digit())
                .filter_map(|s| s.parse().ok())
                .collect();

            let (vram_total_mb, vram_free_mb) = if nums.len() >= 2 {
                (nums[0], nums[1])
            } else if nums.len() == 1 {
                // Some llama-server builds report only one memory figure for Metal;
                // treat it as total VRAM and mark free as unknown (0 sentinel).
                (nums[0], 0)
            } else {
                (0, 0)
            };

            devices.push(GpuDevice {
                id,
                name,
                vram_total_mb,
                vram_free_mb,
            });
        }

        devices
    }

    fn run_list_devices(exe_path: &Path) -> Result<String, String> {
        let cwd = exe_path
            .parent()
            .ok_or_else(|| "Failed to resolve llama-server working directory".to_string())?;

        let mut cmd = Command::new(exe_path);
        hide_spawned_process_window(&mut cmd);
        let output = cmd
            .current_dir(cwd)
            .arg("--list-devices")
            .output()
            .map_err(|e| format!("Failed to run llama-server --list-devices: {}", e))?;

        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        Ok(format!("{}{}", stdout, stderr))
    }

    // Run detection in blocking task to avoid stalling async runtime
    tokio::task::spawn_blocking(move || {
        let mut devices = Vec::new();

        #[cfg(target_os = "windows")]
        {
            let exe_path = match super::runner::find_windows_llama_server_exe_pub(&app)? {
                Some(p) => p,
                None => return Ok(Vec::new()),
            };

            let combined = run_list_devices(&exe_path)?;
            devices.extend(parse_llama_devices(&combined, "Vulkan"));
        }

        #[cfg(target_os = "macos")]
        {
            let exe_path = match super::runner::find_macos_llama_server_exe_pub(&app)? {
                Some(p) => p,
                None => return Ok(Vec::new()),
            };

            let combined = run_list_devices(&exe_path)?;
            devices.extend(parse_llama_devices(&combined, "Metal"));

            // Fallback for builds where Metal devices aren't individually enumerated.
            if devices.is_empty() {
                devices.push(GpuDevice {
                    id: "Metal0".to_string(),
                    name: "Apple GPU (Metal)".to_string(),
                    vram_total_mb: 0,
                    vram_free_mb: 0,
                });
            }

            apply_macos_unified_memory_fallback(&mut devices);
        }

        Ok(devices)
    })
    .await
    .map_err(|e| format!("GPU detection task failed: {}", e))?
}

// macOS exports dispatch memory-pressure flags: normal=1, warning=2, critical=4.
#[cfg(target_os = "macos")]
fn read_memory_pressure_level() -> Option<u32> {
    let output = Command::new("sysctl").args(["-n", "kern.memorystatus_vm_pressure_level"]).output().ok()?;
    if !output.status.success() { return None; }
    String::from_utf8_lossy(&output.stdout).trim().parse().ok()
}

#[cfg(not(target_os = "macos"))]
fn read_memory_pressure_level() -> Option<u32> { None }

#[cfg(target_os = "windows")]
fn read_commit_available_mb() -> Option<u32> {
    let mut status = MEMORYSTATUSEX::default();
    status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
    unsafe { if GlobalMemoryStatusEx(&mut status).is_err() { return None; } }
    Some(u32::try_from(status.ullAvailPageFile / (1024 * 1024)).unwrap_or(u32::MAX))
}

#[cfg(not(target_os = "windows"))]
fn read_commit_available_mb() -> Option<u32> { None }

#[tauri::command]
pub async fn get_system_hardware_info() -> Result<SystemHardwareInfo, String> {
    tokio::task::spawn_blocking(|| {
        Ok(SystemHardwareInfo {
            total_memory_mb: read_total_system_memory_mb(),
            free_memory_mb: read_free_system_memory_mb(),
            memory_pressure_level: read_memory_pressure_level(),
            commit_available_mb: read_commit_available_mb(),
            logical_cpu_count: read_logical_cpu_count(),
            load_avg_one: read_load_avg_one(),
        })
    })
    .await
    .map_err(|e| format!("Hardware info task failed: {}", e))?
}

/// Reload the current model with a specific processing engine preference
/// This stops the current server and emits an event for frontend to handle reload
#[tauri::command]
pub async fn reload_model_with_engine(
    app: tauri::AppHandle,
    engine: String,            // "auto", "gpu", or "cpu"
    device_id: Option<String>, // e.g., "Vulkan1" for specific GPU selection
) -> Result<(), String> {
    // Stop current engine
    super::runner::restart_engine()?;

    // Emit event so frontend knows to reload with new settings
    // The frontend will call load_llm_model with appropriate gpu_layers:
    // - "auto": gpu_layers = -1 (auto-detect)
    // - "gpu": gpu_layers = -1 + device_id env var
    // - "cpu": gpu_layers = 0
    let _ = app.emit(
        "engine_settings_changed",
        json!({
            "engine": engine,
            "device_id": device_id,
        }),
    );

    Ok(())
}
