use fuzzy_matcher::skim::SkimMatcherV2;
use fuzzy_matcher::FuzzyMatcher;
use std::sync::{Arc, atomic::{AtomicU64, Ordering}};
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;
use walkdir::WalkDir;

pub(super) fn begin(id: u64) -> Result<(), String> {
    if id < SEARCH_GENERATION.fetch_max(id, Ordering::Relaxed) { Err("Search cancelled".into()) } else { Ok(()) }
}
pub(super) fn is_stale(id:u64) -> bool { SEARCH_GENERATION.load(Ordering::Relaxed) != id }

#[cfg(test)]
pub(super) static TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[cfg(test)]
pub(super) fn next_test_id() -> u64 {
    SEARCH_GENERATION.load(Ordering::Relaxed) + 1
}

static SEARCH_GENERATION: AtomicU64 = AtomicU64::new(0);
lazy_static::lazy_static! {
    // Slow filesystem calls must not start another disk scan for every keystroke.
    pub(super) static ref SEARCH_GATE: Arc<Semaphore> = Arc::new(Semaphore::new(1));
}

#[derive(Debug, serde::Serialize)]
pub struct SearchResult {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub score: i64,
}

#[derive(Debug, serde::Serialize)]
pub struct SearchResponse {
    pub results: Vec<SearchResult>,
    pub limited: bool,
}

#[tauri::command]
pub fn cancel_fuzzy_find(request_id: u64) {
    SEARCH_GENERATION.fetch_max(request_id, Ordering::Relaxed);
}

#[tauri::command]
pub async fn fuzzy_find(root: String, query: String, max_results: usize, request_id: u64) -> Result<SearchResponse, String> {
    // Async commands can start out of order; an old request must never supersede a new one.
    if request_id < SEARCH_GENERATION.fetch_max(request_id, Ordering::Relaxed) { return Err("Search cancelled".into()); }
    let generation = request_id;
    let query = query.trim().to_string();
    if query.is_empty() || max_results == 0 {
        return Ok(SearchResponse { results: vec![], limited: false });
    }
    if query.chars().count() > 256 { return Err("Search text is too long (maximum 256 characters).".into()); }
    let permit = SEARCH_GATE.clone().acquire_owned().await.map_err(|e| e.to_string())?;
    let cancelled = move || SEARCH_GENERATION.load(Ordering::Relaxed) != generation;
    if cancelled() { return Err("Search cancelled".into()); }
    crate::utils::background::run("fuzzy_find", move || {
        let _permit = permit;
        find_blocking(&root, &query, max_results.min(100), cancelled, 50_000, Duration::from_secs(3))
    }).await
}

fn find_blocking(root: &str, query: &str, max_results: usize, cancelled: impl Fn() -> bool, entry_limit: usize, time_limit: Duration) -> Result<SearchResponse, String> {
    if cancelled() { return Err("Search cancelled".into()); }
    if !std::path::Path::new(root).is_dir() { return Err("Search folder is unavailable.".into()); }
    let matcher = SkimMatcherV2::default();
    let start = Instant::now();
    let mut results: Vec<SearchResult> = Vec::new();
    let mut examined = 0;
    let mut limited = false;
    let mut entries = WalkDir::new(root).min_depth(1).max_depth(5).follow_links(false).into_iter();
    loop {
        if cancelled() { return Err("Search cancelled".into()); }
        if examined >= entry_limit || start.elapsed() >= time_limit {
            limited = true;
            break;
        }
        let Some(entry) = entries.next() else { break };
        examined += 1;
        if cancelled() { return Err("Search cancelled".into()); }
        let Ok(entry) = entry else { continue };
        let name = entry.file_name().to_string_lossy().to_string();
        if let Some(score) = matcher.fuzzy_match(&name, &query) {
            results.push(SearchResult {
                name,
                path: entry.path().to_string_lossy().to_string(),
                is_dir: entry.file_type().is_dir(),
                score,
            });
        }

        if results.len() >= max_results * 10 {
            limited = true;
            break;
        }
    }

    results.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.path.cmp(&b.path)));
    results.truncate(max_results);

    Ok(SearchResponse { results, limited })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(flavor = "current_thread")]
    async fn queued_search_yields_and_can_be_cancelled_before_touching_disk() {
        let _test = TEST_LOCK.lock().await;
        use std::future::Future;
        use std::task::Poll;
        let permit = SEARCH_GATE.clone().acquire_owned().await.unwrap();
        let request_id = SEARCH_GENERATION.load(Ordering::Relaxed) + 1;
        let mut queued = Box::pin(fuzzy_find("unused-root".into(), "query".into(), 30, request_id));
        std::future::poll_fn(|cx| {
            assert!(matches!(queued.as_mut().poll(cx), Poll::Pending));
            Poll::Ready(())
        }).await;
        cancel_fuzzy_find(request_id + 2);
        drop(permit);
        assert_eq!(queued.await.unwrap_err(), "Search cancelled");
        cancel_fuzzy_find(request_id); // A late cancellation cannot replace a newer request.
        assert_eq!(SEARCH_GENERATION.load(Ordering::Relaxed), request_id + 2);
        assert_eq!(fuzzy_find("unused-root".into(), "query".into(), 30, request_id + 1).await.unwrap_err(), "Search cancelled");
    }

    #[test]
    fn returns_ranked_matches_and_reports_bounded_no_match_scans() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["report.txt", "report-final.txt", "other.txt"] { std::fs::write(dir.path().join(name), "fixture").unwrap(); }
        let root = dir.path().to_str().unwrap();
        let found = find_blocking(root, "report", 2, || false, 100, Duration::from_secs(10)).unwrap();
        assert_eq!(found.results.len(), 2);
        assert!(found.results[0].score >= found.results[1].score);
        assert!(!found.limited);
        let bounded = find_blocking(root, "no-match", 30, || false, 1, Duration::from_secs(10)).unwrap();
        assert!(bounded.results.is_empty());
        assert!(bounded.limited);
        assert!(find_blocking(root, "report", 30, || false, 100, Duration::ZERO).unwrap().limited);
    }

    #[test]
    fn cancelled_scan_stops_between_entries_and_invalid_root_reports_an_error() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("file.txt"), "fixture").unwrap();
        let checks = std::cell::Cell::new(0);
        let cancelled = || { checks.set(checks.get() + 1); checks.get() > 2 };
        assert_eq!(find_blocking(dir.path().to_str().unwrap(), "file", 30, cancelled, 100, Duration::from_secs(10)).unwrap_err(), "Search cancelled");
        assert!(find_blocking(dir.path().join("missing").to_str().unwrap(), "file", 30, || false, 100, Duration::from_secs(10)).is_err());
    }
}
