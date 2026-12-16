use super::search::{begin, is_stale, SearchResponse, SearchResult};
use crate::name_index::{self, Batch};
use serde::Serialize;
use std::{
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

#[derive(Clone, Default, Serialize, serde::Deserialize)]
pub struct Status {
    pub running: bool,
    pub count: usize,
    pub skipped: usize,
    pub drives: Vec<String>,
    pub error: Option<String>,
    pub updated: u64,
    #[serde(default)]
    pub revision: u64,
}
#[derive(Default)]
struct Catalog {
    batches: Vec<Arc<Batch>>,
    previous: Vec<Arc<Batch>>,
    checked: Option<Instant>,
    recent: std::collections::VecDeque<PathBuf>,
    changes: std::collections::VecDeque<PathBuf>,
    watcher: Option<notify::RecommendedWatcher>,
    status: Status,
    generation: u64,
}
lazy_static::lazy_static! { static ref INDEX: Mutex<Catalog> = Mutex::new(Catalog::default()); }
#[cfg(test)]
fn location() -> Result<PathBuf, String> {
    // Never read or clear a real user snapshot from a test.
    static TEST: std::sync::OnceLock<tempfile::TempDir> = std::sync::OnceLock::new();
    Ok(TEST
        .get_or_init(|| tempfile::tempdir().unwrap())
        .path()
        .join("names-v1.gz"))
}
#[cfg(not(test))]
fn location() -> Result<PathBuf, String> {
    Ok(dirs::data_local_dir()
        .ok_or("Local storage unavailable")?
        .join(".files")
        .join("names-v1.gz"))
}
#[cfg(feature = "index-cache")]
fn save_cache(status: Status, batches: Vec<Arc<Batch>>, id: u64) -> Result<(), String> {
    use std::io::Write;
    let path = location()?;
    let dir = path.parent().unwrap();
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    let mut out = flate2::write::GzEncoder::new(
        std::io::BufWriter::new(&mut tmp),
        flate2::Compression::fast(),
    );
    serde_json::to_writer(&mut out, &status).map_err(|e| e.to_string())?;
    for b in batches {
        if INDEX.lock().unwrap().generation != id {
            return Ok(());
        }
        out.write_all(b"\n").map_err(|e| e.to_string())?;
        serde_json::to_writer(&mut out, b.as_ref()).map_err(|e| e.to_string())?;
    }
    out.finish()
        .map_err(|e| e.to_string())?
        .flush()
        .map_err(|e| e.to_string())?;
    let c = INDEX.lock().unwrap();
    if c.generation == id {
        tmp.persist(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}
#[cfg(feature = "index-cache")]
fn restore_index(id: u64) -> Result<(), String> {
    use std::io::BufRead;
    let path = location()?;
    if !path.is_file() {
        return Ok(());
    }
    let input = flate2::read::GzDecoder::new(std::fs::File::open(path).map_err(|e| e.to_string())?);
    let mut lines = std::io::BufReader::new(input).lines();
    let status: Status = serde_json::from_str(
        &lines
            .next()
            .ok_or("Empty cache")?
            .map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    if status.running || status.drives != INDEX.lock().unwrap().status.drives {
        return Ok(());
    }
    let mut count = 0;
    for line in lines {
        if INDEX.lock().unwrap().generation != id {
            return Ok(());
        }
        let batch: Batch =
            serde_json::from_str(&line.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        if !batch.valid() || !batch.under_roots(&status.drives) {
            return Err("Rebuild the filename index".into());
        }
        count += batch.len();
        let mut c = INDEX.lock().unwrap();
        if c.generation != id {
            return Ok(());
        }
        c.status.count = count;
        c.batches.push(Arc::new(batch));
    }
    if count != status.count || status.updated == 0 {
        return Err("Incomplete filename index".into());
    }
    let mut c = INDEX.lock().unwrap();
    if c.generation == id {
        c.status.updated = status.updated;
        c.status.skipped = status.skipped;
        let age = (chrono::Utc::now().timestamp() as u64).saturating_sub(status.updated);
        if age < 1800 {
            c.checked = Instant::now().checked_sub(Duration::from_secs(age));
            c.status.running = false;
        }
    }
    Ok(())
}

// Keep a bounded overlay of observed changes between full scans. Callbacks only
// enqueue paths. No file reads, UI messages or recursive enumeration here.
fn record_changes(id: u64, event: notify::Event) {
    use notify::{event::ModifyKind, EventKind};
    let structural = matches!(
        event.kind,
        EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))
    );
    if !structural && !event.need_rescan() {
        return;
    }
    let mut c = INDEX.lock().unwrap();
    if c.generation != id {
        return;
    }
    if event.need_rescan() {
        c.checked = None;
    }
    for path in event.paths {
        if c.changes.len() >= 4096 {
            c.changes.pop_back();
        }
        c.changes.push_front(path);
    }
    c.status.revision = c.status.revision.wrapping_add(1);
}
fn observe(roots: &[PathBuf], id: u64) {
    use notify::Watcher;
    let Ok(mut watcher) = notify::recommended_watcher(move |event| {
        if let Ok(e) = event {
            record_changes(id, e);
        }
    }) else {
        return;
    };
    for root in roots {
        if INDEX.lock().unwrap().generation != id {
            return;
        }
        let _ = watcher.watch(root, notify::RecursiveMode::Recursive);
    }
    let mut c = INDEX.lock().unwrap();
    if c.generation == id {
        c.watcher = Some(watcher);
    }
}

#[tauri::command]
pub fn index_status() -> Status {
    INDEX.lock().unwrap().status.clone()
}
#[tauri::command]
pub async fn reset_index() -> Result<(), String> {
    crate::utils::background::run("clear_index", || {
        let mut c = INDEX.lock().unwrap();
        let old = std::mem::take(&mut *c);
        c.generation = old.generation + 1;
        let result = std::fs::remove_file(location()?);
        drop(c);
        drop(old);
        match result {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    })
    .await
}
// Record only directories already visited in this session. A subsequent search can
// see new/renamed files in those directories without waiting for a full refresh.
pub(super) fn note_folder(path: &Path) {
    let mut c = INDEX.lock().unwrap();
    c.recent.retain(|p| p != path);
    c.recent.push_front(path.into());
    c.recent.truncate(12);
}

fn needs_refresh(c: &Catalog) -> bool {
    !c.status.running
        && c.checked
            .is_none_or(|t| t.elapsed() >= Duration::from_secs(1800))
}

// Runs only for an actual whole-computer query, never at application startup.
// A corrupt/old snapshot must not prevent a live search.
async fn ensure_index(request_id: u64) -> Result<(), String> {
    if is_stale(request_id) {
        return Err("Search cancelled".into());
    }
    if !needs_refresh(&INDEX.lock().unwrap()) {
        return Ok(());
    }
    let generation = INDEX.lock().unwrap().generation;
    let roots = crate::utils::background::run("search_roots", || {
        #[cfg(test)]
        let roots = vec![location()?.with_file_name("fixture-drive")];
        #[cfg(all(windows, not(test)))]
        let roots = crate::utils::path_utils::fixed_drive_roots()
            .into_iter()
            .filter(|path| !super::cloud::is_gdfs_root(path))
            .collect::<Vec<_>>();
        #[cfg(all(not(windows), not(test)))]
        let roots = super::filesystem::get_drives_blocking()?
            .into_iter()
            .filter(|d| d.drive_type == "fixed" && !d.is_cloud)
            .map(|d| PathBuf::from(d.letter))
            .collect::<Vec<_>>();
        Ok(roots)
    })
    .await?;
    if is_stale(request_id) {
        return Err("Search cancelled".into());
    }
    let Some(id) = start_refresh(generation, &roots)? else {
        return Ok(());
    };
    tauri::async_runtime::spawn_blocking(move || {
        // Never tie the foreground query permit to gzip decoding or a drive walk.
        observe(&roots, id);
        #[cfg(feature = "index-cache")]
        if generation == 0 {
            let restored = restore_index(id).is_ok();
            let mut c = INDEX.lock().unwrap();
            if c.generation != id || !c.status.running {
                return;
            }
            let loaded = std::mem::take(&mut c.batches);
            if restored {
                c.previous = loaded;
            }
            c.status.count = 0;
        }
        refresh_index(roots, id);
    });
    Ok(())
}

fn start_refresh(generation: u64, roots: &[PathBuf]) -> Result<Option<u64>, String> {
    let mut c = INDEX.lock().unwrap();
    if c.generation != generation || !needs_refresh(&c) {
        return Ok(None);
    }
    if roots.is_empty() {
        return Err("No accessible fixed drive found".into());
    }
    c.generation += 1;
    c.status.running = true;
    let old_watcher = c.watcher.take();
    c.status.error = None;
    c.status.drives = roots.iter().map(|p| p.display().to_string()).collect();
    c.previous = std::mem::take(&mut c.batches);
    c.status.count = 0;
    c.status.skipped = 0;
    let id = c.generation;
    drop(c);
    // notify may join a callback on drop. Never do that under the catalog lock.
    if old_watcher.is_some() {
        tauri::async_runtime::spawn_blocking(move || drop(old_watcher));
    }
    Ok(Some(id))
}
fn refresh_index(roots: Vec<PathBuf>, id: u64) {
    let skipped = name_index::build(
        roots,
        |batch| {
            let mut c = INDEX.lock().unwrap();
            if c.generation == id {
                c.status.count += batch.len();
                c.batches.push(batch)
            }
        },
        || INDEX.lock().unwrap().generation != id,
    );
    let mut c = INDEX.lock().unwrap();
    if c.generation == id {
        c.status.running = false;
        c.status.skipped = skipped;
        c.status.updated = chrono::Utc::now().timestamp() as u64;
        c.checked = Some(Instant::now());
        let old = std::mem::take(&mut c.previous);
        drop(c);
        drop(old);
        c = INDEX.lock().unwrap();
    }
    #[cfg(feature = "index-cache")]
    if c.generation == id {
        let batches = c.batches.clone();
        let status = c.status.clone();
        drop(c);
        if let Err(e) = save_cache(status, batches, id) {
            let mut c = INDEX.lock().unwrap();
            if c.generation == id {
                c.status.error = Some(format!("Snapshot save failed: {e}"))
            }
        }
    }
}

#[derive(Default, Debug)]
struct Query {
    text: String,
    exact: bool,
    folder: Option<bool>,
    ext: Vec<String>,
    min: u64,
    max: Option<u64>,
    after: i64,
    content: String,
}
fn bytes(s: &str) -> Result<u64, String> {
    let split = s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len());
    let unit = match &s[split..] {
        "" | "b" => 1,
        "kb" => 1024,
        "mb" => 1048576,
        "gb" => 1073741824,
        _ => return Err("Use B, KB, MB or GB.".into()),
    };
    s[..split]
        .parse::<u64>()
        .ok()
        .and_then(|n| n.checked_mul(unit))
        .ok_or("Invalid size".into())
}
impl Query {
    fn parse(input: &str) -> Result<Self, String> {
        let mut q = Query::default();
        let mut terms = vec![];
        let mut word = String::new();
        let mut quoted = false;
        for c in input.to_lowercase().chars().chain([' ']) {
            if c == '"' {
                quoted = !quoted
            } else if c.is_whitespace() && !quoted {
                if !word.is_empty() {
                    terms.push(std::mem::take(&mut word))
                }
            } else {
                word.push(c)
            }
        }
        if quoted {
            return Err("Close the quotation mark.".into());
        }
        let mut words = vec![];
        for t in &terms {
            let (k, v) = t.split_once(':').unwrap_or(("", t));
            match k {
                "ext" => q.ext.extend(
                    v.split([';', ','])
                        .map(|s| s.trim_start_matches('.').to_owned()),
                ),
                "folder" | "file" => {
                    q.folder = Some(k == "folder");
                    if !v.is_empty() {
                        words.push(v)
                    }
                }
                "type" => match v {
                    "folder" => q.folder = Some(true),
                    "file" => q.folder = Some(false),
                    _ => {
                        let types = match v {
                            "image" => "jpg jpeg png svg webp gif bmp heic",
                            "video" => "mp4 mov webm avi mkv",
                            "audio" => "wav mp3 ogg flac m4a",
                            "archive" => "zip tar gz 7z rar",
                            "code" => "gpc ts tsx rs js py json css html cpp cs",
                            "document" => "md pdf doc docx xls xlsx txt pptx msg",
                            _ => return Err("Unknown type. Try ext:pdf".into()),
                        };
                        q.ext.extend(types.split_whitespace().map(str::to_owned))
                    }
                },
                "size" => {
                    if let Some(s) = v.strip_prefix('>') {
                        q.min = bytes(s)?.saturating_add(1)
                    } else if let Some(s) = v.strip_prefix('<') {
                        q.max = Some(bytes(s)?.checked_sub(1).ok_or("Invalid size")?)
                    } else if let Some((a, b)) = v.split_once("..") {
                        q.min = bytes(a)?;
                        q.max = Some(bytes(b)?)
                    } else {
                        q.min = bytes(v)?;
                        q.max = Some(q.min)
                    }
                }
                "dm" => {
                    let now = chrono::Local::now();
                    q.after = if v == "today" {
                        now.date_naive()
                            .and_hms_opt(0, 0, 0)
                            .unwrap()
                            .and_local_timezone(chrono::Local)
                            .earliest()
                            .ok_or("Invalid date")?
                            .timestamp()
                    } else {
                        let (n, m) = if let Some(n) = v.strip_suffix('d') {
                            (n, 86400)
                        } else if let Some(n) = v.strip_suffix('h') {
                            (n, 3600)
                        } else {
                            return Err("Use dm:today, dm:7d or dm:24h".into());
                        };
                        now.timestamp() - n.parse::<u32>().map_err(|_| "Invalid date")? as i64 * m
                    }
                }
                "content" => {
                    if v.is_empty() {
                        return Err("Enter text after content:".into());
                    }
                    q.content = v.into()
                }
                "name" => {
                    q.exact = true;
                    words.push(v)
                }
                _ if t.starts_with("*.") => q.ext.push(t[2..].into()),
                _ => words.push(t),
            }
        }
        q.text = words.join(" ");
        if let Some(v) = q.text.strip_prefix('=') {
            q.exact = true;
            q.text = v.into()
        }
        if q.exact && q.text.is_empty() {
            return Err("Enter an exact filename.".into());
        }
        Ok(q)
    }
    fn matches(&self, dir: &Path, name: &str, folder: bool) -> Option<SearchResult> {
        if self.folder.is_some_and(|v| v != folder) {
            return None;
        }
        if !self.ext.is_empty()
            && (folder
                || !self.ext.iter().any(|e| {
                    name.rsplit_once('.')
                        .is_some_and(|(_, x)| x.eq_ignore_ascii_case(e))
                }))
        {
            return None;
        }
        let n = name.to_lowercase();
        let score = if n == self.text {
            1000
        } else if self.exact {
            return None;
        } else if n.starts_with(&self.text) {
            500
        } else if n.contains(&self.text) {
            300
        } else {
            return None;
        };
        let path = dir.join(name);
        if self.min > 0 || self.max.is_some() || self.after > 0 || !self.content.is_empty() {
            let meta = path.symlink_metadata().ok()?;
            if (folder && (self.min > 0 || self.max.is_some()))
                || meta.len() < self.min
                || self.max.is_some_and(|max| meta.len() > max)
            {
                return None;
            }
            if self.after > 0
                && chrono::DateTime::<chrono::Utc>::from(meta.modified().ok()?).timestamp()
                    < self.after
            {
                return None;
            }
            if !self.content.is_empty() {
                if !meta.is_file() || meta.len() > 4 * 1024 * 1024 {
                    return None;
                }
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if meta.file_attributes() & (0x400 | 0x1000 | 0x40000 | 0x400000) != 0 {
                        return None;
                    }
                }
                let mut data = String::new();
                std::fs::File::open(&path)
                    .ok()?
                    .take(4 * 1024 * 1024)
                    .read_to_string(&mut data)
                    .ok()?;
                if !data.to_lowercase().contains(&self.content) {
                    return None;
                }
            }
        }
        Some(SearchResult {
            name: name.into(),
            path: path.to_string_lossy().into(),
            is_dir: folder,
            score,
        })
    }
}
#[derive(Serialize)]
pub struct ScopedResults {
    #[serde(flatten)]
    response: SearchResponse,
    index: Option<Status>,
}

#[tauri::command]
pub async fn scoped_search(
    root: String,
    query: String,
    scope: String,
    request_id: u64,
    drive: Option<String>,
) -> Result<ScopedResults, String> {
    begin(request_id)?;
    if query.len() > 1024 {
        return Err("Query too long".into());
    }
    if !matches!(scope.as_str(), "tree" | "folder" | "computer") {
        return Err("Invalid search scope".into());
    }
    let q = Query::parse(&query)?;
    if scope == "computer" && !q.content.is_empty() {
        return Err("Choose a folder to search file contents.".into());
    }
    let permit = super::search::SEARCH_GATE
        .clone()
        .acquire_owned()
        .await
        .map_err(|e| e.to_string())?;
    if is_stale(request_id) {
        return Err("Search cancelled".into());
    }
    if scope == "computer" {
        ensure_index(request_id).await?;
    }
    crate::utils::background::run("scoped_search", move || {
        let _permit = permit;
        let index = (scope == "computer").then(index_status);
        let mut results = vec![];
        let mut seen = std::collections::HashSet::new();
        let mut limited = false;
        let start = Instant::now();
        let mut check = |parent: &Path, n: &str, d: bool| {
            if is_stale(request_id) || start.elapsed() > Duration::from_secs(8) {
                limited = true;
                return false;
            }
            if let Some(r) = q.matches(parent, n, d) {
                if scope != "computer"
                    || (seen.insert(r.path.to_lowercase())
                        && Path::new(&r.path).try_exists().unwrap_or(false))
                {
                    results.push(r)
                }
            }
            if results.len() >= 500 {
                limited = true;
                return false;
            }
            true
        };
        if scope == "computer" {
            let (batches, roots, recent, changes, previous_start) = {
                let c = INDEX.lock().unwrap();
                (
                    c.batches
                        .iter()
                        .chain(&c.previous)
                        .cloned()
                        .collect::<Vec<_>>(),
                    c.status.drives.clone(),
                    c.recent.clone(),
                    c.changes.clone(),
                    c.batches.len(),
                )
            };
            let allowed = |dir: &Path| {
                roots.iter().any(|r| {
                    drive.as_ref().is_none_or(|d| d.eq_ignore_ascii_case(r)) && dir.starts_with(r)
                })
            };
            // Removed names are also filtered when checking cached hits below.
            let mut unique = std::collections::HashSet::new();
            for path in changes {
                if is_stale(request_id) {
                    return Err("Search cancelled".into());
                }
                let (Some(dir), Some(name)) =
                    (path.parent(), path.file_name().and_then(|n| n.to_str()))
                else {
                    continue;
                };
                if q.exact && name.to_lowercase() != q.text {
                    continue;
                }
                if !allowed(dir) || !unique.insert(path.clone()) {
                    continue;
                }
                if !q.text.is_empty() && !name.to_lowercase().contains(&q.text) {
                    continue;
                }
                if let Ok(meta) = path.symlink_metadata() {
                    if !check(dir, name, meta.is_dir()) {
                        break;
                    }
                }
                if start.elapsed().as_millis() > 100 {
                    break;
                }
            }
            // A small live pass makes newly visited folders useful even on a cold cache.
            let mut live = vec![PathBuf::from(&root)];
            live.extend(recent);
            live.extend(
                [
                    dirs::download_dir(),
                    dirs::desktop_dir(),
                    dirs::document_dir(),
                ]
                .into_iter()
                .flatten(),
            );
            let mut visited = std::collections::HashSet::new();
            'live: for dir in live {
                if !allowed(&dir) || !visited.insert(dir.clone()) {
                    continue;
                }
                if start.elapsed().as_millis() > 120 {
                    break;
                }
                if q.exact && !q.text.contains(['/', '\\', ':']) && q.text != "." && q.text != ".."
                {
                    let candidate = dir.join(&q.text);
                    if let Ok(meta) = candidate.symlink_metadata() {
                        let actual = std::fs::canonicalize(&candidate)
                            .ok()
                            .and_then(|p| p.file_name().map(|s| s.to_string_lossy().into_owned()));
                        if !check(&dir, actual.as_deref().unwrap_or(&q.text), meta.is_dir()) {
                            break 'live;
                        }
                    }
                    continue;
                }
                if let Ok(items) = std::fs::read_dir(&dir) {
                    for item in items.flatten() {
                        if start.elapsed().as_millis() > 120 {
                            break 'live;
                        }
                        if let Ok(kind) = item.file_type() {
                            if !check(&dir, &item.file_name().to_string_lossy(), kind.is_dir()) {
                                break 'live;
                            }
                        }
                    }
                }
            }
            for (i, b) in batches.into_iter().enumerate() {
                let mut more = true;
                b.visit(q.exact.then_some(&q.text), |p, n, d| {
                    if (drive.is_some() || i >= previous_start) && !allowed(p) {
                        more = !is_stale(request_id);
                        return more;
                    }
                    more = check(p, n, d);
                    more
                });
                if !more {
                    break;
                }
            }
        } else {
            if !Path::new(&root).is_dir() {
                return Err("Folder unavailable".into());
            }
            let mut walk = walkdir::WalkDir::new(&root)
                .min_depth(1)
                .follow_links(false);
            if scope == "folder" {
                walk = walk.max_depth(1)
            }
            for e in walk {
                if is_stale(request_id) {
                    return Err("Search cancelled".into());
                }
                if let Ok(e) = e {
                    if !check(
                        e.path().parent().unwrap_or(Path::new(&root)),
                        &e.file_name().to_string_lossy(),
                        e.file_type().is_dir(),
                    ) {
                        break;
                    }
                }
            }
        }
        if is_stale(request_id) {
            return Err("Search cancelled".into());
        }
        results.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.name.cmp(&b.name)));
        limited |= results.len() > 100;
        results.truncate(100);
        Ok(ScopedResults {
            response: SearchResponse { results, limited },
            index,
        })
    })
    .await
}
#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(feature = "index-cache")]
    #[tokio::test(flavor = "current_thread")]
    async fn cache_round_trip_resolves_duplicates_and_clear_removes_snapshot() {
        let _test = super::super::search::TEST_LOCK.lock().await;
        let dir = tempfile::tempdir().unwrap();
        let mut batches = vec![];
        for part in ["left", "right"] {
            let base = dir.path().join(part);
            std::fs::create_dir(&base).unwrap();
            std::fs::write(base.join("same.msg"), b"hello").unwrap();
        }
        name_index::build(vec![dir.path().to_owned()], |b| batches.push(b), || false);
        let status = Status {
            count: 4,
            drives: vec![dir.path().display().to_string()],
            updated: 123,
            ..Default::default()
        };
        let generation = {
            let mut c = INDEX.lock().unwrap();
            c.status.drives = status.drives.clone();
            c.generation
        };
        save_cache(status, batches, generation).unwrap();
        restore_index(generation).unwrap();
        assert_eq!(index_status().count, 4);
        let mut names = Vec::new();
        for b in &INDEX.lock().unwrap().batches {
            b.visit(Some("SAME.msg"), |p, n, _| {
                names.push(p.join(n));
                true
            });
        }
        assert_eq!(names.len(), 2);
        assert_ne!(names[0], names[1]);
        assert!(names.iter().all(|p| p.is_file()));
        let roots = vec![dir.path().to_path_buf()];
        let gen = INDEX.lock().unwrap().generation;
        let id = start_refresh(gen, &roots).unwrap().unwrap();
        assert!(start_refresh(gen, &roots).unwrap().is_none());
        assert_eq!(INDEX.lock().unwrap().previous.len(), 1);
        std::fs::write(dir.path().join("new.msg"), b"new").unwrap();
        refresh_index(roots.clone(), id);
        assert_eq!(index_status().count, 5);
        assert!(!index_status().running);
        assert!(start_refresh(id, &roots).unwrap().is_none());
        assert!(INDEX.lock().unwrap().previous.is_empty());
        reset_index().await.unwrap();
        assert_eq!(index_status().count, 0);
        assert!(start_refresh(id, &roots).unwrap().is_none());
        let after_clear = INDEX.lock().unwrap().generation;
        let fresh = start_refresh(after_clear, &roots).unwrap().unwrap();
        refresh_index(roots, fresh);
        assert_eq!(index_status().count, 5);
        reset_index().await.unwrap();
        assert!(!location().unwrap().exists());

        // An empty cache should populate from a query alone. Never enumerate the host.
        let drive = location().unwrap().with_file_name("fixture-drive");
        let nested = drive.join("nested");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(nested.join("receipt.msg"), b"saved").unwrap();
        let search = |name: &str| {
            scoped_search(
                drive.to_string_lossy().into_owned(),
                format!("name:\"{name}\""),
                "computer".into(),
                super::super::search::next_test_id(),
                None,
            )
        };
        let first = search("receipt.msg").await.unwrap();
        assert!(first.index.is_some());
        let generation = INDEX.lock().unwrap().generation;
        for _ in 0..200 {
            if !index_status().running {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(index_status().count, 2);
        let next = search("receipt.msg").await.unwrap();
        assert_eq!(next.response.results.len(), 1);
        let json = serde_json::to_value(&next).unwrap();
        assert_eq!(json["results"][0]["name"], "receipt.msg");
        assert_eq!(json["index"]["running"], false);
        std::fs::rename(nested.join("receipt.msg"), nested.join("invoice.msg")).unwrap();
        for _ in 0..150 {
            if INDEX
                .lock()
                .unwrap()
                .changes
                .iter()
                .any(|p| p.ends_with("invoice.msg"))
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(index_status().revision > 0);
        assert_eq!(
            search("invoice.msg").await.unwrap().response.results.len(),
            1
        );
        assert!(search("receipt.msg")
            .await
            .unwrap()
            .response
            .results
            .is_empty());
        assert_eq!(INDEX.lock().unwrap().generation, generation);
        reset_index().await.unwrap();
    }

    #[test]
    #[ignore = "reads a copy of the local filename cache and verifies a known file"]
    fn benchmark_local_cache() {
        let path = std::env::var("DOTFILES_CACHE_COPY").unwrap();
        let target = PathBuf::from(std::env::var("DOTFILES_CACHE_TARGET").unwrap());
        let name = target.file_name().unwrap().to_string_lossy();
        let _test = super::super::search::TEST_LOCK.blocking_lock();
        std::fs::copy(path, location().unwrap()).unwrap();
        {
            let mut c = INDEX.lock().unwrap();
            *c = Catalog::default();
            c.status.drives = vec![r"C:\".into(), r"D:\".into()];
        }
        let start = Instant::now();
        restore_index(0).unwrap();
        let count = index_status().count;
        assert!(count > 0);
        println!("restore_ms={} rows={count}", start.elapsed().as_millis());
        INDEX.lock().unwrap().checked = Some(Instant::now());
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        for _ in 0..8 {
            let timer = Instant::now();
            let results = rt
                .block_on(scoped_search(
                    r"C:\".into(),
                    format!("name:\"{name}\""),
                    "computer".into(),
                    super::super::search::next_test_id(),
                    Some(r"C:\".into()),
                ))
                .unwrap();
            assert!(results
                .response
                .results
                .iter()
                .any(|r| Path::new(&r.path) == target));
            println!("exact_us={}", timer.elapsed().as_micros());
        }
        rt.block_on(reset_index()).unwrap();
    }

    #[test]
    fn operators() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("test.msg"), "Some important words").unwrap();
        let q = Query::parse("ext:msg dm:7d size:<1mb content:\"important words\"").unwrap();
        assert!(q.matches(dir.path(), "test.msg", false).is_some());
        assert!(q.matches(dir.path(), "test.txt", false).is_none());
        assert!(Query::parse("size:>100mb")
            .unwrap()
            .matches(dir.path(), "test.msg", false)
            .is_none());
        assert!(Query::parse("folder: PRO")
            .unwrap()
            .matches(dir.path(), "professional", true)
            .is_some());
        assert!(Query::parse("=test")
            .unwrap()
            .matches(dir.path(), "test.msg", false)
            .is_none());
    }
}
