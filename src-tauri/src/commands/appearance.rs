use std::io::{Read, Write};

#[tauri::command]
pub async fn import_folder_icon(path: String) -> Result<String, String> {
    crate::utils::background::run("import_folder_icon", move || {
        let source = std::path::Path::new(&path);
        let ext = source.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
        if !["png", "jpg", "jpeg", "webp", "svg"].contains(&ext.as_str()) {
            return Err("Choose a PNG, JPG, WebP, or SVG image".into());
        }
        let file = std::fs::File::open(source).map_err(|e| e.to_string())?;
        let mut bytes = Vec::new();
        file.take(2 * 1024 * 1024 + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        if bytes.is_empty() || bytes.len() > 2 * 1024 * 1024 { return Err("Choose an image between 1 byte and 2 MB".into()); }
        let root = dirs::config_dir().ok_or("Cannot locate application settings")?.join(".files").join("folder-icons");
        std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        let mut stored = tempfile::Builder::new().prefix("folder-").suffix(&format!(".{ext}")).tempfile_in(root).map_err(|e| e.to_string())?;
        stored.write_all(&bytes).map_err(|e| e.to_string())?;
        let (_, path) = stored.keep().map_err(|e| e.to_string())?;
        Ok(path.to_string_lossy().into_owned())
    }).await
}

// Private artwork is read only from the local user profile, never bundled.
#[tauri::command]
pub async fn local_icon_pack() -> Result<Option<String>,String> {
    crate::utils::background::run("local_icon_pack", || {
        let path = dirs::config_dir().ok_or("Cannot locate settings")?
            .join(".files").join("icon-packs").join("gladhander").join("png");
        Ok(path.join("folder-default.png").is_file().then(|| path.to_string_lossy().into_owned()))
    }).await
}
