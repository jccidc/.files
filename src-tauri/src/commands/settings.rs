use crate::models::settings::AppSettings;
use std::fs;
use std::path::PathBuf;
use std::io::Write;
use std::sync::Mutex;

static SETTINGS_LOCK: Mutex<()> = Mutex::new(());

fn credential() -> Result<keyring::Entry, String> {
    keyring::Entry::new("com.jimmy.dotfiles", "github-pat").map_err(|_| "Cannot access Windows Credential Manager".into())
}

fn saved_token() -> Result<String, String> {
    match credential()?.get_password() {
        Ok(value) => Ok(value),
        Err(keyring::Error::NoEntry) => Ok(String::new()),
        Err(_) => Err("Cannot read GitHub credential from Windows Credential Manager".into()),
    }
}

fn persist_without_secret(settings: &AppSettings) -> Result<(), String> {
    let path = settings_path()?;
    let parent = path.parent().ok_or("Invalid settings path")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let mut safe = settings.clone();
    safe.github_pat.clear();
    let json = serde_json::to_vec_pretty(&safe).map_err(|e| e.to_string())?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    temp.write_all(&json).map_err(|e| e.to_string())?;
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    temp.persist(path).map_err(|e| e.error.to_string())?;
    Ok(())
}

/// Return the path to the settings file: <config_dir>/.files/settings.json
fn settings_path() -> Result<PathBuf, String> {
    let config = dirs::config_dir().ok_or("Could not determine config directory")?;
    Ok(config.join(".files").join("settings.json"))
}

#[tauri::command]
pub async fn load_settings() -> Result<AppSettings, String> {
    crate::utils::background::run("load_settings", move || load_settings_blocking()).await
}

pub(crate) fn load_settings_blocking() -> Result<AppSettings, String> {
    let _guard = SETTINGS_LOCK.lock().map_err(|_| "Settings lock unavailable")?;
    let path = settings_path()?;
    if !path.exists() {
        let mut settings = AppSettings::default();
        settings.github_pat = saved_token()?;
        return Ok(settings);
    }
    let contents = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let mut settings: AppSettings = serde_json::from_str(&contents).map_err(|e| e.to_string())?;
    if !settings.github_pat.is_empty() {
        // Migrate only after secure storage succeeds; never discard a token on error.
        credential()?.set_password(&settings.github_pat).map_err(|_| "GitHub credential migration failed")?;
        persist_without_secret(&settings)?;
    } else {
        settings.github_pat = saved_token()?;
    }
    Ok(settings)
}

#[tauri::command]
pub async fn save_settings(settings: AppSettings) -> Result<(), String> {
    crate::utils::background::run("save_settings", move || save_settings_blocking(settings)).await
}

pub(crate) fn save_settings_blocking(settings: AppSettings) -> Result<(), String> {
    let _guard = SETTINGS_LOCK.lock().map_err(|_| "Settings lock unavailable")?;
    if saved_token()? != settings.github_pat {
        if settings.github_pat.is_empty() {
            match credential()?.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {},
                Err(_) => return Err("Unable to remove saved GitHub credential".into()),
            }
        } else {
            credential()?.set_password(&settings.github_pat).map_err(|_| "Unable to securely save GitHub credential")?;
        }
    }
    persist_without_secret(&settings)
}
