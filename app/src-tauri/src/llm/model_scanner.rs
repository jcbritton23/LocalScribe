use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ModelInfo {
    pub name: String,
    pub path: String,
    pub size_mb: f64,
}

/// Scan a directory for .gguf model files
#[tauri::command]
pub fn scan_models(models_dir: String) -> Result<Vec<ModelInfo>, String> {
    let path = Path::new(&models_dir);

    if !path.exists() {
        // Try to create the directory if it doesn't exist
        fs::create_dir_all(path)
            .map_err(|e| format!("Failed to create models directory: {}", e))?;
        return Ok(Vec::new());
    }

    let mut models = Vec::new();

    let entries =
        fs::read_dir(path).map_err(|e| format!("Failed to read models directory: {}", e))?;

    for entry in entries {
        let entry = entry.map_err(|e| format!("Failed to read directory entry: {}", e))?;
        let path = entry.path();

        // Check if it's a .gguf file
        if path.is_file() {
            if let Some(ext) = path.extension() {
                if ext == "gguf" {
                    let file_name = path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("Unknown")
                        .to_string();

                    let file_path = path.to_str().unwrap_or("").to_string();

                    let size_bytes = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                    let size_mb = size_bytes as f64 / (1024.0 * 1024.0);

                    models.push(ModelInfo {
                        name: file_name,
                        path: file_path,
                        size_mb,
                    });
                }
            }
        }
    }

    // Sort by name
    models.sort_by(|a, b| a.name.cmp(&b.name));

    Ok(models)
}

/// Delete a model file
#[tauri::command]
pub fn delete_model(path: String) -> Result<(), String> {
    let path = Path::new(&path);
    if !path.exists() {
        return Err("File not found".to_string());
    }

    // Security check: ensure the file is a .gguf file to prevent arbitrary deletion
    if let Some(ext) = path.extension() {
        if ext != "gguf" {
            return Err("Only .gguf files can be deleted via this command".to_string());
        }
    } else {
        return Err("Invalid file type".to_string());
    }

    fs::remove_file(path).map_err(|e| format!("Failed to delete model file: {}", e))?;
    Ok(())
}
