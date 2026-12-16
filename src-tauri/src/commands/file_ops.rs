use serde::Serialize;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{Emitter, AppHandle};

/// Conflict info sent to frontend when a target file already exists
#[derive(Debug, Clone, Serialize)]
pub struct FileConflict {
    pub source: String,
    pub target: String,
    pub source_size: u64,
    pub target_size: u64,
    pub source_modified: String,
    pub target_modified: String,
}

/// Progress event emitted during file operations
#[derive(Debug, Clone, Serialize)]
pub struct FileOpProgress {
    pub op_id: String,
    pub current_file: String,
    pub files_done: u64,
    pub files_total: u64,
    pub bytes_done: u64,
    pub bytes_total: u64,
}

/// Result of a completed file operation (for undo tracking)
#[derive(Debug, Clone, Serialize)]
pub struct FileOpResult {
    pub op_id: String,
    pub op_type: String, // "copy" or "move"
    pub sources: Vec<String>,
    pub dest: String,
    pub created_paths: Vec<String>, // paths created at destination
    pub skipped: Vec<String>,
    pub completed_sources: Vec<String>,
    pub cancelled: bool,
    pub undo_safe: bool,
}

/// Terminal event emitted on every exit path (success, error, cancel) so the
/// progress UI can always settle — progress events alone can't signal failure.
#[derive(Debug, Clone, Serialize)]
pub struct FileOpDone {
    pub op_id: String,
    pub error: Option<String>,
    pub cancelled: bool,
}

/// Count total files and bytes for progress tracking
fn count_files_recursive(path: &Path) -> (u64, u64) {
    if interrupted() {return (0,0)}
    if reject_link(path).is_err() { return (0, 0); }
    if path.is_file() {
        let size = path.metadata().map(|m| m.len()).unwrap_or(0);
        return (1, size);
    }
    let mut files = 0u64;
    let mut bytes = 0u64;
    if let Ok(entries) = std::fs::read_dir(path) {
        for entry in entries.flatten() {
            let (f, b) = count_files_recursive(&entry.path());
            files += f;
            bytes += b;
        }
    }
    (files, bytes)
}

fn get_modified_str(path: &Path) -> String {
    path.metadata()
        .and_then(|m| m.modified())
        .ok()
        .map(|t| {
            let dt: chrono::DateTime<chrono::Local> = t.into();
            dt.to_rfc3339()
        })
        .unwrap_or_default()
}

/// Copy files with progress events and conflict detection.
/// `conflict_resolution`: "ask" (return conflicts), "replace_all", "skip_all", "rename_all"
#[tauri::command]
pub async fn copy_files_with_progress(
    app: AppHandle,
    op_id: String,
    sources: Vec<String>,
    dest: String,
    conflict_resolution: String,
) -> Result<FileOpResult, String> {
    let task_id = op_id.clone();
    let control = Arc::new(Control::default());
    CONTROLS.lock().unwrap().insert(task_id.clone(), control.clone());
    let result = crate::utils::background::run("transfer", move || {
        LOCAL.with(|slot| slot.replace(Some(control)));
        let _guard = Reset;
        copy_files_with_progress_blocking(app,op_id,sources,dest,conflict_resolution)
    }).await;
    CONTROLS.lock().unwrap().remove(&task_id);
    result
}

fn copy_files_with_progress_blocking(
    app: AppHandle,
    op_id: String,
    sources: Vec<String>,
    dest: String,
    conflict_resolution: String,
) -> Result<FileOpResult, String> {
    let dest_path = Path::new(&dest);
    if !dest_path.is_dir() {
        return Err(format!("Destination is not a directory: {}", dest));
    }
    validate_operation(&sources, dest_path)?;

    // Count total files for progress
    let mut total_files = 0u64;
    let mut total_bytes = 0u64;
    for src in &sources {
        let (f, b) = count_files_recursive(Path::new(src));
        total_files += f;
        total_bytes += b;
    }

    let cancel = LOCAL.with(|slot| slot.borrow().as_ref().unwrap().cancel.clone());

    let mut files_done = 0u64;
    let mut bytes_done = 0u64;
    let mut created_paths = Vec::new();
    let mut skipped = Vec::new();
    let mut completed_sources = Vec::new();
    let mut undo_safe = true;

    let result: Result<(), String> = (|| {
        for src in &sources {
            if interrupted() || cancel.load(Ordering::Relaxed) {
                break;
            }
            let src_path = Path::new(src);
            let file_name = src_path.file_name().ok_or_else(|| format!("Invalid path: {}", src))?;
            let mut target = dest_path.join(file_name);

            // Check for conflict
            if target.exists() {
                match conflict_resolution.as_str() {
                    "skip_all" => {
                        skipped.push(src.clone());
                        // Still count the files for progress
                        let (f, b) = count_files_recursive(src_path);
                        files_done += f;
                        bytes_done += b;
                        continue;
                    }
                    "rename_all" => {
                        target = find_unique_name(&target);
                    }
                    "replace_all" => {
                        undo_safe = false;
                        // Will overwrite — continue as normal
                    }
                    _ => {
                        // "ask" — return the conflict info so frontend can prompt
                        // For now, default to rename to avoid data loss
                        target = find_unique_name(&target);
                    }
                }
            }

            if src_path.is_dir() {
                copy_dir_with_progress(
                    src_path, &target, &app, &op_id,
                    &mut files_done, &mut bytes_done, total_files, total_bytes,
                    &cancel, &conflict_resolution, &mut skipped,
                )?;
            } else {
                let size = src_path.metadata().map(|m| m.len()).unwrap_or(0);
                let _ = app.emit("file-op-progress", FileOpProgress {
                    op_id: op_id.clone(),
                    current_file: src_path.file_name().unwrap_or_default().to_string_lossy().to_string(),
                    files_done,
                    files_total: total_files,
                    bytes_done,
                    bytes_total: total_bytes,
                });
                if !copy_file_staged(src_path, &target, &cancel, conflict_resolution == "replace_all")? { break; }
                files_done += 1;
                bytes_done += size;
            }
            if cancel.load(Ordering::Relaxed){break}
            created_paths.push(target.to_string_lossy().to_string());
            completed_sources.push(src.clone());
        }
        Ok(())
    })();

    finish_op(&app, &op_id, &cancel, files_done, bytes_done, total_files, total_bytes, result)?;

    let cancelled = cancel.load(Ordering::Relaxed);
    undo_safe = undo_safe && !cancelled && remember_undo(&op_id, false, &created_paths, &completed_sources).is_ok();
    Ok(FileOpResult {
        op_id,
        op_type: "copy".into(),
        sources,
        dest,
        created_paths,
        skipped,
        completed_sources,
        cancelled,
        undo_safe: undo_safe && !cancelled,
    })
}

/// Move files with progress events and conflict detection.
#[tauri::command]
pub async fn move_files_with_progress(
    app: AppHandle,
    op_id: String,
    sources: Vec<String>,
    dest: String,
    conflict_resolution: String,
) -> Result<FileOpResult, String> {
    let task_id = op_id.clone();
    let control = Arc::new(Control::default());
    CONTROLS.lock().unwrap().insert(task_id.clone(), control.clone());
    let result = crate::utils::background::run("transfer", move || {
        LOCAL.with(|slot| slot.replace(Some(control)));
        let _guard = Reset;
        move_files_with_progress_blocking(app,op_id,sources,dest,conflict_resolution)
    }).await;
    CONTROLS.lock().unwrap().remove(&task_id);
    result
}

fn move_files_with_progress_blocking(
    app: AppHandle,
    op_id: String,
    sources: Vec<String>,
    dest: String,
    conflict_resolution: String,
) -> Result<FileOpResult, String> {
    let dest_path = Path::new(&dest);
    if !dest_path.is_dir() {
        return Err(format!("Destination is not a directory: {}", dest));
    }
    validate_operation(&sources, dest_path)?;

    // Real file/byte totals so the cross-volume copy fallback reports progress
    let mut total_files = 0u64;
    let mut total_bytes = 0u64;
    for src in &sources {
        let (f, b) = count_files_recursive(Path::new(src));
        total_files += f;
        total_bytes += b;
    }

    let cancel = LOCAL.with(|slot| slot.borrow().as_ref().unwrap().cancel.clone());

    let mut files_done = 0u64;
    let mut bytes_done = 0u64;
    let mut created_paths = Vec::new();
    let mut skipped = Vec::new();
    let mut completed_sources = Vec::new();
    let mut undo_safe = true;

    let result: Result<(), String> = (|| {
        for src in &sources {
            if interrupted() || cancel.load(Ordering::Relaxed) {
                break;
            }
            let src_path = Path::new(src);
            let file_name = src_path.file_name().ok_or_else(|| format!("Invalid path: {}", src))?;
            let mut target = dest_path.join(file_name);
            // replace_all on a directory: park the existing target under a sibling name
            // instead of deleting it up front, so a failed move never leaves neither copy.
            let mut replaced_backup: Option<std::path::PathBuf> = None;

            if target.exists() {
                match conflict_resolution.as_str() {
                    "skip_all" => {
                        skipped.push(src.clone());
                        let (f, b) = count_files_recursive(src_path);
                        files_done += f;
                        bytes_done += b;
                        continue;
                    }
                    "rename_all" => { target = find_unique_name(&target); }
                    "replace_all" => {
                        undo_safe = false;
                        if target.is_dir() {
                            let backup = find_unique_name(&target.with_file_name(
                                format!("{}.replaced", file_name.to_string_lossy()),
                            ));
                            std::fs::rename(&target, &backup).map_err(|e| e.to_string())?;
                            replaced_backup = Some(backup);
                        }
                        // files: fs::rename / fs::copy overwrite the target atomically, no pre-delete
                    }
                    _ => { target = find_unique_name(&target); }
                }
            }

            let _ = app.emit("file-op-progress", FileOpProgress {
                op_id: op_id.clone(),
                current_file: file_name.to_string_lossy().to_string(),
                files_done,
                files_total: total_files,
                bytes_done,
                bytes_total: total_bytes,
            });

            let moved = if conflict_resolution == "replace_all" {
                std::fs::rename(src_path, &target)
            } else {
                rename_new(src_path, &target)
            };
            match moved {
                Ok(()) => {
                    let (f, b) = count_files_recursive(&target);
                    files_done += f;
                    bytes_done += b;
                }
                // ERROR_NOT_SAME_DEVICE (17): rename can't cross volumes — copy, then delete source
                Err(e) if e.raw_os_error() == Some(17) => {
                    let original = snapshot(src_path)?;
                    let old_skips = skipped.len();
                    if src_path.is_dir() {
                        copy_dir_with_progress(
                            src_path, &target, &app, &op_id,
                            &mut files_done, &mut bytes_done, total_files, total_bytes,
                            &cancel, &conflict_resolution, &mut skipped,
                        )?;
                        if interrupted() || cancel.load(Ordering::Relaxed) {
                            // Keep both source and partial destination. A concurrent user
                            // may have added files there; recursive cleanup is not safe.
                            break;
                        }
                        if skipped.len() != old_skips {
                            return Err("Some entries were skipped. Source retained.".into());
                        }
                        retire_verified_source(src_path, &original)?;
                    } else {
                        let size = src_path.metadata().map(|m| m.len()).unwrap_or(0);
                        if !copy_file_staged(src_path, &target, &cancel, conflict_resolution == "replace_all")? { break; }
                        retire_verified_source(src_path, &original)?;
                        files_done += 1;
                        bytes_done += size;
                    }
                }
                Err(e) => {
                    if let Some(backup) = replaced_backup.as_ref() {
                        if !target.exists() {
                            std::fs::rename(backup, &target).map_err(|restore| format!("Move failed: {}. Restore failed: {}. Original retained at {}", e, restore, backup.display()))?;
                        }
                    }
                    return Err(e.to_string());
                }
            }
            if let Some(backup) = replaced_backup.take() {
                let _ = std::fs::remove_dir_all(&backup);
            }
            created_paths.push(target.to_string_lossy().to_string());
            completed_sources.push(src.clone());
        }
        Ok(())
    })();

    finish_op(&app, &op_id, &cancel, files_done, bytes_done, total_files, total_bytes, result)?;

    let cancelled = cancel.load(Ordering::Relaxed);
    undo_safe = undo_safe && !cancelled && remember_undo(&op_id, true, &created_paths, &completed_sources).is_ok();
    Ok(FileOpResult {
        op_id,
        op_type: "move".into(),
        sources,
        dest,
        created_paths,
        skipped,
        completed_sources,
        cancelled,
        undo_safe: undo_safe && !cancelled,
    })
}

/// Emit terminal progress + done events and drop the cancel flag on EVERY exit
/// path. Without this, an error mid-operation leaves the progress toast stuck
/// forever (it only clears when it sees a terminal signal).
#[allow(clippy::too_many_arguments)]
fn finish_op(
    app: &AppHandle,
    op_id: &str,
    cancel: &Arc<AtomicBool>,
    files_done: u64,
    bytes_done: u64,
    total_files: u64,
    total_bytes: u64,
    result: Result<(), String>,
) -> Result<(), String> {
    let _ = app.emit("file-op-progress", FileOpProgress {
        op_id: op_id.to_string(),
        current_file: String::new(),
        files_done,
        files_total: total_files,
        bytes_done,
        bytes_total: total_bytes,
    });
    let _ = app.emit("file-op-done", FileOpDone {
        op_id: op_id.to_string(),
        error: result.as_ref().err().cloned(),
        cancelled: cancel.load(Ordering::Relaxed),
    });
    result
}

/// Cancel an in-progress file operation
#[tauri::command]
pub fn cancel_file_op(op_id: String) -> Result<(), String> {
    if let Some(job) = CONTROLS.lock().unwrap().get(&op_id) {
        job.cancel.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[derive(Default)]
struct Control { cancel: Arc<AtomicBool>, paused: AtomicBool }
thread_local! {static LOCAL:std::cell::RefCell<Option<Arc<Control>>> = const {std::cell::RefCell::new(None)};}
struct Reset;
impl Drop for Reset {fn drop(&mut self){ LOCAL.with(|slot| slot.replace(None)); }}
fn interrupted()->bool{
    LOCAL.with(|slot|{
        let borrow=slot.borrow();
        let Some(job)=borrow.as_ref() else{return false};
        while job.paused.load(Ordering::Relaxed) && !job.cancel.load(Ordering::Relaxed){
            std::thread::sleep(std::time::Duration::from_millis(60));
        }
        job.cancel.load(Ordering::Relaxed)
    })
}
#[tauri::command]
pub fn pause_file_op(op_id:String,paused:bool)->Result<(),String>{
    let map=CONTROLS.lock().unwrap();
    let job=map.get(&op_id).ok_or("Transfer no longer running")?;
    job.paused.store(paused,Ordering::Relaxed);Ok(())
}

/// Check for conflicts before starting a file operation.
/// Returns list of conflicts so frontend can show a dialog.
#[tauri::command]
pub async fn check_conflicts(sources: Vec<String>, dest: String) -> Result<Vec<FileConflict>, String> {
    crate::utils::background::run("check_conflicts",move||{
    let dest_path = Path::new(&dest);
    let mut conflicts = Vec::new();

    for src in &sources {
        let src_path = Path::new(src);
        let file_name = src_path.file_name().ok_or_else(|| format!("Invalid path: {}", src))?;
        let target = dest_path.join(file_name);

        if target.exists() {
            conflicts.push(FileConflict {
                source: src.clone(),
                target: target.to_string_lossy().to_string(),
                source_size: src_path.metadata().map(|m| m.len()).unwrap_or(0),
                target_size: target.metadata().map(|m| m.len()).unwrap_or(0),
                source_modified: get_modified_str(src_path),
                target_modified: get_modified_str(&target),
            });
        }
    }

    Ok(conflicts)
    }).await
}

// ---- Internal helpers ----

use std::sync::Mutex;
use std::collections::HashMap;

lazy_static::lazy_static! {
    static ref CONTROLS: Mutex<HashMap<String, Arc<Control>>> = Mutex::new(HashMap::new());
    static ref UNDO_RECORDS: Mutex<HashMap<String, Vec<UndoItem>>> = Mutex::new(HashMap::new());
}

struct UndoItem {
    target: String,
    original: Option<String>,
    snapshot: Vec<(std::path::PathBuf, u64, std::time::SystemTime)>,
}

// The default Windows rename can overwrite a file created during a queued move.
#[cfg(windows)]
fn rename_new(src: &Path, dst: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name="kernel32")]
    extern "system" { fn MoveFileExW(src: *const u16, dst: *const u16, flags: u32) -> i32; }
    let wide = |path: &Path| path.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
    let (a, b) = (wide(src), wide(dst));
    // Both UTF-16 buffers are NUL-terminated and valid throughout this synchronous call.
    if unsafe { MoveFileExW(a.as_ptr(), b.as_ptr(), 0) } == 0 {
        Err(std::io::Error::last_os_error())
    } else { Ok(()) }
}
#[cfg(not(windows))]
fn rename_new(src: &Path, dst: &Path) -> std::io::Result<()> {
    if dst.try_exists()? { return Err(std::io::ErrorKind::AlreadyExists.into()); }
    std::fs::rename(src,dst)
}

type SourceRecord = (std::path::PathBuf, u64, std::time::SystemTime);
fn retire_verified_source(root: &Path, before: &[SourceRecord]) -> Result<(),String> {
    if snapshot(root)? != before || interrupted() {
        return Err("Source changed or move stopped. Source retained.".into());
    }
    // Never recursively delete a live tree. Only remove the entries we copied.
    for (path, size, modified) in before.iter().rev() {
        reject_link(path)?;
        let meta = path.metadata().map_err(|e|e.to_string())?;
        if meta.is_dir() {
            std::fs::remove_dir(path).map_err(|e|e.to_string())?;
        } else {
            if meta.len() != *size || meta.modified().ok() != Some(*modified) {
                return Err(format!("Changed during move. Retained {}", path.display()));
            }
            std::fs::remove_file(path).map_err(|e|e.to_string())?;
        }
    }
    Ok(())
}

fn snapshot(path: &Path) -> Result<Vec<(std::path::PathBuf, u64, std::time::SystemTime)>, String> {
    let mut result = Vec::new();
    for entry in walkdir::WalkDir::new(path).follow_links(false) {
        let entry = entry.map_err(|e| e.to_string())?;
        reject_link(entry.path())?;
        let meta = entry.metadata().map_err(|e| e.to_string())?;
        result.push((entry.path().to_path_buf(), meta.len(), meta.modified().map_err(|e| e.to_string())?));
    }
    result.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(result)
}

fn remember_undo(id: &str, moved: bool, paths: &[String], sources: &[String]) -> Result<(), String> {
    let items = paths.iter().zip(sources).map(|(path, source)| {
        Ok(UndoItem { target: path.clone(), original: moved.then(|| source.clone()), snapshot: snapshot(Path::new(path))? })
    }).collect::<Result<Vec<_>, String>>()?;
    let mut records = UNDO_RECORDS.lock().unwrap();
    if records.len() >= 100 { records.clear(); }
    records.insert(id.to_owned(), items);
    Ok(())
}

#[tauri::command]
pub fn undo_file_op(op_id: String) -> Result<(), String> {
    let mut records = UNDO_RECORDS.lock().unwrap();
    let items = records.get_mut(&op_id).ok_or("Undo record expired; no files were changed")?;
    for item in items.iter() {
        if snapshot(Path::new(&item.target))? != item.snapshot {
            return Err("Destination changed since the operation; refusing unsafe undo".into());
        }
        if let Some(original) = &item.original {
            if Path::new(original).exists() { return Err(format!("Original path is occupied: {}", original)); }
        }
    }
    while let Some(item) = items.last() {
        if let Some(original) = &item.original {
            std::fs::rename(&item.target, original).map_err(|e| format!("Unable to restore {}: {}. Remaining undo retained.", original, e))?;
        } else {
            super::shell::delete_to_trash(vec![item.target.clone()])?;
            if Path::new(&item.target).exists() { return Err("Recycle Bin operation did not complete; undo retained".into()); }
        }
        items.pop();
    }
    records.remove(&op_id);
    Ok(())
}

fn find_unique_name(path: &Path) -> std::path::PathBuf {
    let stem = path.file_stem().unwrap_or_default().to_string_lossy().to_string();
    let ext = path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let parent = path.parent().unwrap();
    let mut i = 2;
    loop {
        let name = format!("{} ({}){}", stem, i, ext);
        let candidate = parent.join(&name);
        if !candidate.exists() {
            return candidate;
        }
        i += 1;
    }
}

fn copy_dir_with_progress(
    src: &Path,
    dst: &Path,
    app: &AppHandle,
    op_id: &str,
    files_done: &mut u64,
    bytes_done: &mut u64,
    total_files: u64,
    total_bytes: u64,
    cancel: &Arc<AtomicBool>,
    conflict_resolution: &str,
    skipped: &mut Vec<String>,
) -> Result<(), String> {
    reject_link(src)?;
    if dst.exists() { reject_link(dst)?; }
    if interrupted() || cancel.load(Ordering::Relaxed) {
        return Ok(());
    }
    std::fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for entry in std::fs::read_dir(src).map_err(|e| e.to_string())? {
        if interrupted() || cancel.load(Ordering::Relaxed) {
            return Ok(());
        }
        let entry = entry.map_err(|e| e.to_string())?;
        let entry_path = entry.path();
        reject_link(&entry_path)?;
        let mut target = dst.join(entry.file_name());
        if target.exists() { reject_link(&target)?; }

        if target.exists() {
            match conflict_resolution {
                "skip_all" => {
                    skipped.push(entry_path.to_string_lossy().to_string());
                    if entry_path.is_file() {
                        *files_done += 1;
                        *bytes_done += entry_path.metadata().map(|m| m.len()).unwrap_or(0);
                    }
                    continue;
                }
                "rename_all" => { target = find_unique_name(&target); }
                "replace_all" => {}
                _ => { target = find_unique_name(&target); }
            }
        }

        if entry.file_type().map_err(|e| e.to_string())?.is_dir() {
            copy_dir_with_progress(
                &entry_path, &target, app, op_id,
                files_done, bytes_done, total_files, total_bytes,
                cancel, conflict_resolution, skipped,
            )?;
        } else {
            let size = entry_path.metadata().map(|m| m.len()).unwrap_or(0);
            let _ = app.emit("file-op-progress", FileOpProgress {
                op_id: op_id.to_string(),
                current_file: entry.file_name().to_string_lossy().to_string(),
                files_done: *files_done,
                files_total: total_files,
                bytes_done: *bytes_done,
                bytes_total: total_bytes,
            });
            if !copy_file_staged(&entry_path, &target, cancel, conflict_resolution == "replace_all")? { return Ok(()); }
            *files_done += 1;
            *bytes_done += size;
        }
    }
    Ok(())
}

/// Reparse points can escape the operation tree or create cycles. Do not follow
/// them implicitly during recursive file mutations.
pub(crate) fn reject_link(path: &Path) -> Result<(), String> {
    let metadata = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.is_dir() && metadata.file_attributes() & 0x400 != 0 {
            return Err(format!("Linked/reparse paths require an explicit operation: {}", path.display()));
        }
    }
    if metadata.file_type().is_symlink() {
        return Err(format!("Symbolic links are not followed: {}", path.display()));
    }
    Ok(())
}

pub(crate) fn validate_operation(sources: &[String], dest: &Path) -> Result<(), String> {
    reject_link(dest)?;
    let destination = std::fs::canonicalize(dest).map_err(|e| e.to_string())?;
    for source in sources {
        if interrupted(){return Err("Cancelled during preflight".into())}
        let source = Path::new(source);
        reject_link(source)?;
        let canonical = std::fs::canonicalize(source).map_err(|e| e.to_string())?;
        let target = destination.join(source.file_name().ok_or("Cannot copy a filesystem root")?);
        if target == canonical || (source.is_dir() && destination.starts_with(&canonical)) {
            return Err("Cannot copy or move an item onto itself or into its own descendant".into());
        }
        if target.exists() { reject_link(&target)?; }
        // Validate the complete source before modifying anything.
        if source.is_dir() {
            for entry in walkdir::WalkDir::new(source).follow_links(false) {
                if interrupted(){return Err("Cancelled during preflight".into())}
                reject_link(entry.map_err(|e| e.to_string())?.path())?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn late_source_entries_survive_cross_drive_cleanup() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("moving");
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("a"), b"a").unwrap();
        let before = snapshot(&root).unwrap();
        std::fs::write(root.join("b"), b"new").unwrap();
        assert!(retire_verified_source(&root,&before).is_err());
        assert!(root.join("a").is_file() && root.join("b").is_file());
        assert!(rename_new(&root.join("a"), &root.join("b")).is_err());
        assert_eq!(std::fs::read(root.join("b")).unwrap(),b"new");
        retire_verified_source(&root,&snapshot(&root).unwrap()).unwrap();
        assert!(!root.exists());
    }
    #[test]
    #[ignore = "requires a second volume and an accessible Windows SMB test path"]
    fn transfer_across_volumes_and_loopback_smb() {
        let root = std::env::var("DOTFILES_TEST_VOLUME").unwrap();
        let smb = std::env::var("DOTFILES_TEST_SMB").unwrap();
        let temp = tempfile::tempdir().unwrap();
        let local = tempfile::tempdir_in(root).unwrap();
        let network = tempfile::tempdir_in(smb).unwrap();
        let source = temp.path().join("original.dat");
        let copied = local.path().join("saved.dat");
        let remote = network.path().join("remote.dat");
        let data=vec![0x71;16*1024*1024];
        std::fs::write(&source,&data).unwrap();
        let before=snapshot(&source).unwrap();
        let cancel=AtomicBool::new(false);
        assert!(copy_file_staged(&source,&copied,&cancel,false).unwrap());
        retire_verified_source(&source,&before).unwrap();
        assert!(!source.exists());
        assert_eq!(std::fs::read(&copied).unwrap(),data);
        assert!(copy_file_staged(&copied,&remote,&cancel,false).unwrap());
        assert_eq!(std::fs::read(&remote).unwrap(),data);
        assert!(!copy_file_staged(&copied,&remote,&AtomicBool::new(true),true).unwrap());
        assert_eq!(std::fs::read(&remote).unwrap(),data);
        assert!(copy_file_staged(&copied,&source,&cancel,false).unwrap());
        assert_eq!(std::fs::read(&source).unwrap(),data);
    }
    #[test]
    fn sustained_copy_pause_cancel_and_missing_destination() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("large.bin");
        let dst = dir.path().join("saved.bin");
        let block = vec![0x5a; 1024 * 1024];
        {
            use std::io::Write;
            let mut file = std::fs::File::create(&src).unwrap();
            for _ in 0..64 { file.write_all(&block).unwrap(); }
        }
        assert!(copy_file_staged(&src, &dst, &AtomicBool::new(false), false).unwrap());
        assert_eq!(std::fs::metadata(&dst).unwrap().len(),64 * 1024 * 1024);
        assert!(copy_file_staged(&src, &dir.path().join("offline/out"), &AtomicBool::new(false), false).is_err());
        let control = Arc::new(Control { cancel: Arc::new(AtomicBool::new(false)), paused: AtomicBool::new(true) });
        let c = control.clone();
        let (tx,rx) = std::sync::mpsc::channel();
        let job = std::thread::spawn(move || {
            LOCAL.with(|slot| slot.replace(Some(c.clone())));
            let _reset=Reset;
            tx.send(()).unwrap();
            copy_file_staged(&src,&dst,&c.cancel,true)
        });
        rx.recv().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(100));
        assert!(!job.is_finished());
        control.cancel.store(true, Ordering::Relaxed);
        assert!(!job.join().unwrap().unwrap());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(),2);
    }
    #[test]
    fn verified_copy_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("in");
        let dst = dir.path().join("out");
        let bytes = vec![77u8; 600_300];
        std::fs::write(&src,&bytes).unwrap();
        assert!(copy_file_staged(&src,&dst,&AtomicBool::new(false),false).unwrap());
        assert_eq!(std::fs::read(dst).unwrap(),bytes);
    }
    #[test]
    fn cancelled_copy_preserves_existing_destination() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source.txt");
        let target = dir.path().join("target.txt");
        std::fs::write(&source, b"incoming").unwrap();
        std::fs::write(&target, b"original").unwrap();
        assert!(!copy_file_staged(&source, &target, &AtomicBool::new(true), true).unwrap());
        assert_eq!(std::fs::read(&target).unwrap(), b"original");
    }

    #[test]
    fn non_replace_copy_never_clobbers_a_racing_destination() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source.txt");
        let target = dir.path().join("target.txt");
        std::fs::write(&source, b"incoming").unwrap();
        std::fs::write(&target, b"original").unwrap();
        assert!(copy_file_staged(&source, &target, &AtomicBool::new(false), false).is_err());
        assert_eq!(std::fs::read(&target).unwrap(), b"original");
    }

    #[test]
    fn undo_refuses_new_files_in_a_copied_folder() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("copied");
        std::fs::create_dir(&target).unwrap();
        std::fs::write(target.join("original.txt"), b"original").unwrap();
        let paths = vec![target.to_string_lossy().into_owned()];
        remember_undo("test-changed-folder", false, &paths, &paths).unwrap();
        std::fs::write(target.join("later.txt"), b"preserve").unwrap();
        assert!(undo_file_op("test-changed-folder".into()).is_err());
        assert!(target.join("later.txt").exists());
        UNDO_RECORDS.lock().unwrap().remove("test-changed-folder");
    }

    #[test]
    fn undo_move_restores_each_original_path_and_name() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a");
        let b = dir.path().join("b");
        std::fs::create_dir(&a).unwrap();
        std::fs::create_dir(&b).unwrap();
        let target_a = dir.path().join("renamed-a.txt");
        let target_b = dir.path().join("renamed-b.txt");
        std::fs::write(&target_a, b"a").unwrap();
        std::fs::write(&target_b, b"b").unwrap();
        let paths = vec![target_a.to_string_lossy().into_owned(), target_b.to_string_lossy().into_owned()];
        let originals = vec![a.join("original.txt").to_string_lossy().into_owned(), b.join("original.txt").to_string_lossy().into_owned()];
        remember_undo("test-multi-parent", true, &paths, &originals).unwrap();
        undo_file_op("test-multi-parent".into()).unwrap();
        assert_eq!(std::fs::read(&originals[0]).unwrap(), b"a");
        assert_eq!(std::fs::read(&originals[1]).unwrap(), b"b");
    }
    #[test]
    fn rejects_self_and_descendant_without_mutating() {
        let root = std::env::temp_dir().join(format!("dotfiles-guard-{}", std::process::id()));
        let nested = root.join("child");
        std::fs::create_dir_all(&nested).unwrap();
        let sources = vec![root.to_string_lossy().into_owned()];
        assert!(validate_operation(&sources, &nested).is_err());
        assert!(validate_operation(&sources, root.parent().unwrap()).is_err());
        std::fs::remove_dir(&nested).unwrap();
        std::fs::remove_dir(&root).unwrap();
    }
}

fn copy_file_staged(src: &Path, dst: &Path, cancel: &AtomicBool, replace: bool) -> Result<bool, String> {
    use std::io::{Read, Write};
    let parent = dst.parent().ok_or("Invalid copy destination")?;
    let mut staged = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    let mut input = std::fs::File::open(src).map_err(|e| e.to_string())?;
    let mut buffer = vec![0u8; 256 * 1024];
    loop {
        if interrupted() || cancel.load(Ordering::Relaxed) { return Ok(false); }
        let count = input.read(&mut buffer).map_err(|e| e.to_string())?;
        if count == 0 { break; }
        staged.write_all(&buffer[..count]).map_err(|e| e.to_string())?;
    }
    staged.as_file().sync_all().map_err(|e| e.to_string())?;
    if interrupted() || cancel.load(Ordering::Relaxed) { return Ok(false); }
    // Verify the staged bytes before publishing, including cross-volume moves.
    use std::io::{Seek, SeekFrom};
    input.seek(SeekFrom::Start(0)).map_err(|e|e.to_string())?;
    let mut output=staged.reopen().map_err(|e|e.to_string())?;
    let mut check=vec![0u8;buffer.len()];
    loop {
        if interrupted() || cancel.load(Ordering::Relaxed) {return Ok(false)}
        let n=input.read(&mut buffer).map_err(|e|e.to_string())?;
        if n==0 {
            if output.read(&mut check[..1]).map_err(|e|e.to_string())?!=0{return Err("Copy verification failed: length changed".into())}
            break;
        }
        output.read_exact(&mut check[..n]).map_err(|e|format!("Copy verification failed: {e}"))?;
        if buffer[..n]!=check[..n]{return Err("Copy verification failed: data changed".into())}
    }
    drop(output);
    if replace { staged.persist(dst).map_err(|e| e.error.to_string())?; }
    else { staged.persist_noclobber(dst).map_err(|e| e.error.to_string())?; }
    Ok(true)
}
