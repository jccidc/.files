use crate::models::file_entry::{DirListing, DirStats, FileEntry};
use crate::utils::natural_sort::natural_cmp;
use crate::utils::path_utils;
use chrono::{DateTime, Local};
use std::path::Path;
use walkdir::WalkDir;

/// Build a FileEntry from a path by reading its metadata.
fn build_file_entry(path: &Path) -> Result<FileEntry, String> {
    let metadata = path.metadata().map_err(|e| e.to_string())?;
    let symlink_meta = path.symlink_metadata().ok();
    let is_symlink = symlink_meta
        .as_ref()
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false);

    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();

    let extension = path
        .extension()
        .map(|e| e.to_string_lossy().to_string());

    let modified = metadata
        .modified()
        .ok()
        .map(|t| {
            let dt: DateTime<Local> = t.into();
            dt.to_rfc3339()
        })
        .unwrap_or_default();

    let created = metadata
        .created()
        .ok()
        .map(|t| {
            let dt: DateTime<Local> = t.into();
            dt.to_rfc3339()
        })
        .unwrap_or_default();

    let accessed = metadata
        .accessed()
        .ok()
        .map(|t| {
            let dt: DateTime<Local> = t.into();
            dt.to_rfc3339()
        })
        .unwrap_or_default();

    let is_dir = metadata.is_dir();
    let children_count = if is_dir {
        std::fs::read_dir(path).ok().map(|rd| rd.count() as u32)
    } else {
        None
    };

    Ok(FileEntry {
        name,
        path: path.to_string_lossy().to_string(),
        is_dir,
        is_hidden: path_utils::is_hidden(path),
        is_symlink,
        size: metadata.len(),
        modified,
        created,
        accessed,
        extension,
        readonly: metadata.permissions().readonly(),
        children_count,
    })
}

#[tauri::command]
pub async fn read_dir(path: String, show_hidden: bool) -> Result<DirListing, String> {
    crate::utils::background::run("read_dir", move || read_dir_blocking(path, show_hidden)).await
}

pub(crate) fn read_dir_blocking(path: String, show_hidden: bool) -> Result<DirListing, String> {
    let dir_path = Path::new(&path);
    if !dir_path.exists() {
        return Err(format!("Path does not exist: {}", path));
    }
    if !dir_path.is_dir() {
        return Err(format!("Path is not a directory: {}", path));
    }

    let mut entries: Vec<FileEntry> = Vec::new();

    for entry in WalkDir::new(&path).min_depth(1).max_depth(1) {
        let Ok(entry) = entry else { continue }; // skip inaccessible entries
        let entry_path = entry.path();

        match build_file_entry(entry_path) {
            Ok(file_entry) => {
                if !show_hidden && file_entry.is_hidden {
                    continue;
                }
                entries.push(file_entry);
            }
            Err(_) => continue, // skip entries we can't read
        }
    }

    // Sort: directories first, then natural sort by name (case-insensitive)
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| natural_cmp(&a.name.to_lowercase(), &b.name.to_lowercase()))
    });

    let total_count = entries.len();
    Ok(DirListing {
        path,
        entries,
        total_count,
    })
}

#[tauri::command]
pub async fn stat_file(path: String) -> Result<FileEntry, String> {
    crate::utils::background::run("stat_file", move || stat_file_blocking(path)).await
}

pub(crate) fn stat_file_blocking(path: String) -> Result<FileEntry, String> {
    let file_path = Path::new(&path);
    if !file_path.exists() {
        return Err(format!("Path does not exist: {}", path));
    }
    build_file_entry(file_path)
}

#[tauri::command]
pub async fn get_drives() -> Result<Vec<path_utils::DriveInfo>, String> {
    crate::utils::background::run("get_drives", move || get_drives_blocking()).await
}

pub(crate) fn get_drives_blocking() -> Result<Vec<path_utils::DriveInfo>, String> {
    // Detect cloud mount paths so we can flag cloud-mounted drives (e.g. G:\ for GDFS)
    // Only mounts that ARE a drive root are drive-level cloud filesystems. GDFS
    // (G:\) reports its .lnk targets (D:\My Drive) as mounts; those live on a
    // local drive and must not flag it, so add the GDFS roots themselves.
    let mut cloud_paths: Vec<String> = crate::commands::cloud::detect_cloud_mounts_blocking()
        .into_iter()
        .map(|m| m.path)
        .collect();
    for letter in b'A'..=b'Z' {
        let root = format!("{}:\\", letter as char);
        let p = Path::new(&root);
        if p.is_dir() && crate::commands::cloud::is_gdfs_root(p) {
            cloud_paths.push(root);
        }
    }
    Ok(path_utils::get_drives_with_cloud_filter(&cloud_paths))
}

#[tauri::command]
pub async fn read_text_file(path: String, max_bytes: usize) -> Result<String, String> {
    crate::utils::background::run("read_text_file", move || read_text_file_blocking(path, max_bytes)).await
}

pub(crate) fn read_text_file_blocking(path: String, max_bytes: usize) -> Result<String, String> {
    let file_path = Path::new(&path);
    if !file_path.exists() {
        return Err(format!("File does not exist: {}", path));
    }
    Ok(read_text_preview_blocking(path, max_bytes)?.content)
}

#[derive(serde::Serialize)]
pub struct TextPreview {
    content: String,
    truncated: bool,
}

#[cfg(test)]
mod preview_tests {
    use super::*;
    #[test]
    fn preview_reads_are_bounded_and_report_truncation() {
        use std::io::Write;
        let mut file = tempfile::NamedTempFile::new().unwrap();
        file.write_all(b"0123456789").unwrap();
        let path = file.path().to_string_lossy().into_owned();
        let preview = read_text_preview_blocking(path.clone(), 4).unwrap();
        assert_eq!(preview.content, "0123");
        assert!(preview.truncated);
        assert!(!read_text_preview_blocking(path, 10).unwrap().truncated);
    }
}

#[tauri::command]
pub async fn read_text_preview(path: String, max_bytes: usize) -> Result<TextPreview, String> {
    crate::utils::background::run("read_text_preview", move || read_text_preview_blocking(path, max_bytes)).await
}

pub(crate) fn read_text_preview_blocking(path: String, max_bytes: usize) -> Result<TextPreview, String> {
    use std::io::Read;
    let limit = max_bytes.min(8 * 1024 * 1024);
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    let truncated = bytes.len() > limit;
    bytes.truncate(limit);
    Ok(TextPreview { content: String::from_utf8_lossy(&bytes).into_owned(), truncated })
}

#[tauri::command]
pub async fn dir_stats(path: String) -> Result<DirStats, String> {
    crate::utils::background::run("dir_stats", move || dir_stats_blocking(path)).await
}

pub(crate) fn dir_stats_blocking(path: String) -> Result<DirStats, String> {
    let dir_path = std::path::Path::new(&path);
    if !dir_path.exists() {
        return Err(format!("Path does not exist: {}", path));
    }
    if !dir_path.is_dir() {
        return Err(format!("Path is not a directory: {}", path));
    }

    let mut file_count: u64 = 0;
    let mut dir_count: u64 = 0;
    let mut total_size: u64 = 0;
    let mut truncated = false;
    const MAX_ENTRIES: u64 = 100_000;

    for entry in WalkDir::new(&path).min_depth(1) {
        if file_count + dir_count >= MAX_ENTRIES {
            truncated = true;
            break;
        }
        if let Ok(entry) = entry {
            if let Ok(meta) = entry.metadata() {
                if meta.is_dir() {
                    dir_count += 1;
                } else {
                    file_count += 1;
                    total_size += meta.len();
                }
            }
        }
    }

    Ok(DirStats {
        file_count,
        dir_count,
        total_size,
        truncated,
    })
}

#[tauri::command]
pub async fn read_file_bytes(path: String) -> Result<String, String> {
    crate::utils::background::run("read_file_bytes", move || read_file_bytes_blocking(path)).await
}

pub(crate) fn read_file_bytes_blocking(path: String) -> Result<String, String> {
    use base64::Engine;
    use std::io::Read;
    let file_path = Path::new(&path);
    if !file_path.exists() {
        return Err(format!("File does not exist: {}", path));
    }
    const LIMIT: u64 = 32 * 1024 * 1024;
    let file = std::fs::File::open(&path).map_err(|e| e.to_string())?;
    if file.metadata().map_err(|e| e.to_string())?.len() > LIMIT {
        return Err("Document exceeds the 32 MiB preview limit. Open it in its application instead.".into());
    }
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > LIMIT { return Err("Document exceeds the preview limit".into()); }
    if bytes.starts_with(b"PK") {
        let archive = zip::ZipArchive::new(std::io::Cursor::new(&bytes)).map_err(|e| e.to_string())?;
        let mut expanded = 0u64;
        if archive.len() > 10_000 { return Err("Document has too many archive entries to preview".into()); }
        let mut archive = archive;
        for i in 0..archive.len() {
            expanded = expanded.saturating_add(archive.by_index(i).map_err(|e| e.to_string())?.size());
            if expanded > 64 * 1024 * 1024 { return Err("Expanded document exceeds the 64 MiB preview limit".into()); }
        }
    }
    Ok(base64::engine::general_purpose::STANDARD.encode(&bytes))
}

#[tauri::command]
pub fn create_folder(parent: String, name: String) -> Result<String, String> {
    let parent_path = Path::new(&parent);
    if !parent_path.is_dir() {
        return Err(format!("Parent is not a directory: {}", parent));
    }
    let target = parent_path.join(&name);
    if target.exists() {
        return Err(format!("Already exists: {}", target.display()));
    }
    std::fs::create_dir(&target).map_err(|e| e.to_string())?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
pub fn create_file(parent: String, name: String) -> Result<String, String> {
    let parent_path = Path::new(&parent);
    if !parent_path.is_dir() {
        return Err(format!("Parent is not a directory: {}", parent));
    }
    let target = parent_path.join(&name);
    if target.exists() {
        return Err(format!("Already exists: {}", target.display()));
    }
    std::fs::File::create(&target).map_err(|e| e.to_string())?;
    Ok(target.to_string_lossy().to_string())
}

/// Calculate sizes for multiple folders in batch.
/// Returns a map of path -> total size in bytes.
/// Skips folders that take too long (>2s per folder) or are inaccessible.
#[tauri::command]
pub async fn batch_folder_sizes(paths: Vec<String>) -> Result<Vec<(String, u64)>, String> {
    crate::utils::background::run("batch_folder_sizes", move || batch_folder_sizes_blocking(paths)).await
}

pub(crate) fn batch_folder_sizes_blocking(paths: Vec<String>) -> Result<Vec<(String, u64)>, String> {
    let mut results = Vec::new();

    for path in &paths {
        let dir_path = std::path::Path::new(path);
        if !dir_path.is_dir() {
            results.push((path.clone(), 0));
            continue;
        }

        let mut total_size: u64 = 0;
        let mut count: u64 = 0;
        let start = std::time::Instant::now();

        for entry in WalkDir::new(path).min_depth(1).into_iter().filter_map(|e| e.ok()) {
            // Timeout: skip if taking too long (2 seconds per folder)
            if start.elapsed().as_secs() > 2 {
                break;
            }
            count += 1;
            // Safety cap: don't walk more than 50K entries per folder
            if count > 50_000 {
                break;
            }
            if let Ok(meta) = entry.metadata() {
                if !meta.is_dir() {
                    total_size += meta.len();
                }
            }
        }

        results.push((path.clone(), total_size));
    }

    Ok(results)
}

/// Returns the real paths for known user folders (Desktop, Documents, Downloads,
/// Pictures, Music, Videos) by reading from the Windows registry.
/// This correctly handles folders redirected to other drives (e.g. D:\Pictures).
#[tauri::command]
pub async fn get_known_folder_paths() -> Result<Vec<(String, String)>, String> {
    crate::utils::background::run("get_known_folder_paths", move || get_known_folder_paths_blocking()).await
}

pub(crate) fn get_known_folder_paths_blocking() -> Result<Vec<(String, String)>, String> {
    let user_profile = std::env::var("USERPROFILE").unwrap_or_default();
    if user_profile.is_empty() {
        return Err("USERPROFILE not set".into());
    }

    // Registry key where Windows stores actual folder locations
    // (including when user moves them to another drive)
    let shell_folders = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
        .open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders")
        .ok();

    // Map of display name -> registry value name
    let folders = [
        ("Desktop",   "Desktop"),
        ("Documents", "Personal"),    // registry uses "Personal" for Documents
        ("Downloads", "{374DE290-123F-4565-9164-39C4925E467B}"), // Downloads GUID
        ("Pictures",  "My Pictures"),
        ("Music",     "My Music"),
        ("Videos",    "My Video"),
    ];

    let mut results = Vec::new();

    for (display_name, reg_key) in &folders {
        let path = shell_folders.as_ref()
            .and_then(|key| key.get_value::<String, _>(reg_key).ok())
            .map(|p| {
                // Registry values may contain environment variables — expand them
                p.replace("%USERPROFILE%", &user_profile)
                 .replace("%APPDATA%", &std::env::var("APPDATA").unwrap_or_default())
                 .replace("%LOCALAPPDATA%", &std::env::var("LOCALAPPDATA").unwrap_or_default())
                 .replace("%PUBLIC%", &std::env::var("PUBLIC").unwrap_or_default())
                 .replace("%HOMEDRIVE%", &std::env::var("HOMEDRIVE").unwrap_or_default())
                 .replace("%HOMEPATH%", &std::env::var("HOMEPATH").unwrap_or_default())
            })
            .unwrap_or_else(|| format!("{}\\{}", &user_profile, display_name));

        // Only include if the path actually exists
        if Path::new(&path).is_dir() {
            results.push((display_name.to_string(), path));
        }
    }

    Ok(results)
}
