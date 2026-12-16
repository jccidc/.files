//! Read-only GitHub browsing. URLs are constructed here; server-provided download URLs are never followed.
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::{io::Write, path::Path, time::Duration};

const API: &str = "https://api.github.com";
const JSON_LIMIT: usize = 8 * 1024 * 1024;
const PREVIEW_LIMIT: usize = 2 * 1024 * 1024;
const DOWNLOAD_LIMIT: usize = 100 * 1024 * 1024;

pub(crate) fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder().user_agent("dotfiles-app/0.5")
        .timeout(Duration::from_secs(45)).connect_timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none()).build()
        .map_err(|_| "Could not initialize GitHub connection".into())
}

fn repo_url(repo: &str, parts: &[&str]) -> Result<reqwest::Url, String> {
    let pair: Vec<_> = repo.split('/').collect();
    if pair.len() != 2 || pair.iter().any(|part| part.is_empty() || *part == "." || *part == ".."
        || !part.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))) {
        return Err("Invalid repository name".into());
    }
    let mut url = reqwest::Url::parse(API).unwrap();
    url.path_segments_mut().unwrap().extend(["repos", pair[0], pair[1]]).extend(parts);
    Ok(url)
}

pub(crate) async fn request(url: reqwest::Url, pat: &str, raw: bool) -> Result<reqwest::Response, String> {
    let mut req = client()?.get(url)
        .header("Accept", if raw { "application/vnd.github.raw+json" } else { "application/vnd.github+json" })
        .header("X-GitHub-Api-Version", "2022-11-28");
    if !pat.trim().is_empty() { req = req.bearer_auth(pat.trim()); }
    let response = req.send().await.map_err(|_| "GitHub could not be reached. Check your connection and retry.".to_string())?;
    let status = response.status();
    if status.is_success() { return Ok(response); }
    Err(match status.as_u16() {
        401 => "GitHub rejected this token. Update your connection token.".into(),
        403 | 429 => {
            if response.headers().get("x-ratelimit-remaining").and_then(|v| v.to_str().ok()) == Some("0") {
                "GitHub rate limit reached. Wait for it to reset, then refresh.".into()
            } else { "GitHub access denied or temporarily limited. Check repository access and Contents: read permission, then retry.".into() }
        },
        404 => "Repository, branch, or folder unavailable. It may have moved, or your token may lack access.".into(),
        409 => "This repository is empty or has no commits yet.".into(),
        301 | 302 | 307 | 308 => "This repository moved. Refresh the repository list and reopen it.".into(),
        _ => format!("GitHub returned HTTP {}. Try refreshing.", status.as_u16()),
    })
}

pub(crate) async fn bounded_bytes(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>, String> {
    if response.content_length().is_some_and(|n| n > limit as u64) { return Err("File or response exceeds the size limit".into()); }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "GitHub download was interrupted. Please retry.".to_string())? {
        if chunk.len() > limit.saturating_sub(data.len()) { return Err("File or response exceeds the size limit".into()); }
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}

pub(crate) async fn json_response<T: serde::de::DeserializeOwned>(response: reqwest::Response) -> Result<T, String> {
    serde_json::from_slice(&bounded_bytes(response, JSON_LIMIT).await?)
        .map_err(|_| "GitHub returned an unexpected response".into())
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct GitHubEntry {
    pub name: String,
    pub path: String,
    pub sha: String,
    pub size: u64,
    #[serde(rename = "type")]
    pub kind: String,
    pub submodule_git_url: Option<String>,
}

fn validate_path(path: &str) -> Result<(), String> {
    if path.len() > 4096 || path.contains(['\\', '\0']) || path.starts_with('/')
        || (!path.is_empty() && path.split('/').any(|p| p.is_empty() || p == "." || p == "..")) {
        return Err("Invalid repository path".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn github_list_directory(pat: String, repo: String, path: String, branch: String) -> Result<Vec<GitHubEntry>, String> {
    validate_path(&path)?;
    if branch.is_empty() || branch.len() > 1024 { return Err("Select a branch".into()); }
    let mut parts = vec!["contents"];
    if !path.is_empty() { parts.extend(path.split('/')); }
    let mut url = repo_url(&repo, &parts)?;
    url.query_pairs_mut().append_pair("ref", &branch);
    let mut entries: Vec<GitHubEntry> = json_response(request(url, &pat, false).await?).await?;
    for entry in &mut entries {
        validate_path(&entry.path)?;
        if entry.submodule_git_url.is_some() { entry.kind = "submodule".into(); }
    }
    entries.sort_by(|a, b| (a.kind != "dir", a.name.to_lowercase()).cmp(&(b.kind != "dir", b.name.to_lowercase())));
    Ok(entries)
}

#[derive(Deserialize, Serialize)]
pub struct GitHubBranch { pub name: String }

#[tauri::command]
pub async fn github_list_branches(pat: String, repo: String, page: u32) -> Result<Vec<GitHubBranch>, String> {
    let mut url = repo_url(&repo, &["branches"])?;
    url.query_pairs_mut().append_pair("per_page", "100").append_pair("page", &page.max(1).to_string());
    json_response(request(url, &pat, false).await?).await
}

async fn blob(pat: &str, repo: &str, sha: &str, limit: usize) -> Result<Vec<u8>, String> {
    if sha.len() != 40 || !sha.bytes().all(|c| c.is_ascii_hexdigit()) { return Err("Invalid file revision".into()); }
    bounded_bytes(request(repo_url(repo, &["git", "blobs", sha])?, pat, true).await?, limit).await
}

#[tauri::command]
pub async fn github_read_blob(pat: String, repo: String, sha: String) -> Result<String, String> {
    Ok(base64::engine::general_purpose::STANDARD.encode(blob(&pat, &repo, &sha, PREVIEW_LIMIT).await?))
}

fn save_new_file(destination: &str, data: &[u8]) -> Result<(), String> {
    let target = Path::new(destination);
    if !target.is_absolute() || target.file_name().is_none() { return Err("Choose an absolute destination file path".into()); }
    let parent = target.parent().ok_or("Invalid destination")?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(|e| format!("Cannot write to destination: {e}"))?;
    temporary.write_all(data).map_err(|e| e.to_string())?;
    temporary.as_file().sync_all().map_err(|e| e.to_string())?;
    temporary.persist_noclobber(target).map_err(|e| {
        if e.error.kind() == std::io::ErrorKind::AlreadyExists {
            "That file already exists. Choose a different name; the existing file was not changed.".into()
        } else { format!("Could not save file: {}", e.error) }
    })?;
    Ok(())
}

#[tauri::command]
pub async fn github_download_file(pat: String, repo: String, sha: String, destination: String) -> Result<(), String> {
    let bytes = blob(&pat, &repo, &sha, DOWNLOAD_LIMIT).await?;
    crate::utils::background::run("github_download_file", move || save_new_file(&destination, &bytes)).await
}

#[tauri::command]
pub async fn github_validate_local(repo: String, path: String) -> Result<String, String> {
    repo_url(&repo, &[])?;
    crate::utils::background::run("github_validate_local", move || {
        let repository = git2::Repository::open(&path).map_err(|_| "This folder is not a Git working copy".to_string())?;
        let origin = repository.find_remote("origin").map_err(|_| "This folder has no origin remote".to_string())?;
        let origin_url = origin.url().unwrap_or("");
        let normalized = origin_url.trim_end_matches('/').trim_end_matches(".git");
        let remote_repo = normalized.strip_prefix("https://github.com/")
            .or_else(|| normalized.strip_prefix("git@github.com:"))
            .or_else(|| normalized.strip_prefix("ssh://git@github.com/"));
        if !remote_repo.is_some_and(|r| r.eq_ignore_ascii_case(&repo)) {
            return Err("This folder's origin does not match the selected GitHub repository".into());
        }
        repository.workdir().map(|p| p.to_string_lossy().into_owned()).ok_or("Choose a working copy, not a bare repository".into())
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paths_cannot_change_api_origin_or_escape_repository() {
        assert!(repo_url("https://evil.example/repo", &[]).is_err());
        assert!(repo_url("owner/..", &[]).is_err());
        assert!(validate_path("../secrets").is_err());
        assert!(validate_path("a\\b").is_err());
        let mut url = repo_url("owner/repo", &["contents", "a #?.md"]).unwrap();
        url.query_pairs_mut().append_pair("ref", "feature/new");
        assert_eq!(url.host_str(), Some("api.github.com"));
        assert!(url.as_str().contains("a%20%23%3F.md"));
        assert_eq!(url.query_pairs().next().unwrap().1, "feature/new");
    }
    #[test]
    fn downloads_are_atomic_and_never_replace_existing_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("saved.txt");
        save_new_file(path.to_str().unwrap(), b"first").unwrap();
        assert!(save_new_file(path.to_str().unwrap(), b"second").is_err());
        assert_eq!(std::fs::read(path).unwrap(), b"first");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
    #[tokio::test(flavor = "current_thread")]
    async fn local_links_require_matching_origin() {
        let dir = tempfile::tempdir().unwrap();
        let repository = git2::Repository::init(dir.path()).unwrap();
        repository.remote("origin", "git@github.com:owner/project.git").unwrap();
        let path = dir.path().to_string_lossy().into_owned();
        assert!(github_validate_local("owner/project".into(), path.clone()).await.is_ok());
        assert!(github_validate_local("other/project".into(), path).await.is_err());
    }
    #[test]
    fn folder_preferences_and_local_links_survive_settings_round_trip() {
        let mut settings: crate::models::settings::AppSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(settings.icon_pack, "material-filled");
        assert_eq!(crate::models::settings::AppSettings::default().icon_pack, "material-filled");
        let built_in: crate::models::settings::AppSettings = serde_json::from_str(r#"{"icon_pack":""}"#).unwrap();
        assert_eq!(built_in.icon_pack, "");
        settings.icon_pack = "fluent".into();
        settings.github_repo_paths = serde_json::json!({"owner/project": "D:\\projects\\project"});
        settings.folder_style = "material".into();
        settings.folder_icons = serde_json::json!({"github://owner/project/docs": {"symbol":"book", "color":"#5c92d1"}});
        let loaded: crate::models::settings::AppSettings = serde_json::from_slice(&serde_json::to_vec(&settings).unwrap()).unwrap();
        assert_eq!(loaded.github_repo_paths, settings.github_repo_paths);
        assert_eq!(loaded.folder_icons, settings.folder_icons);
        assert_eq!(loaded.folder_style, "material");
        assert_eq!(loaded.icon_pack, "fluent");
    }
    #[tokio::test(flavor = "current_thread")]
    #[ignore = "requires live GitHub; run explicitly for integration verification"]
    async fn github_live_public_browse() {
        let repo = "jccidc/.files".to_string();
        let branches = github_list_branches(String::new(), repo.clone(), 1).await.unwrap();
        assert!(branches.iter().any(|b| b.name == "main"));
        let entries = github_list_directory(String::new(), repo.clone(), String::new(), "main".into()).await.unwrap();
        let readme = entries.iter().find(|e| e.name == "README.md").unwrap();
        let bytes = blob("", &repo, &readme.sha, PREVIEW_LIMIT).await.unwrap();
        assert_eq!(bytes.len() as u64, readme.size);
        assert!(std::str::from_utf8(&bytes).unwrap().contains(".files"));
        println!("Live public GitHub: branches, root directory, immutable README blob verified ({} bytes)", bytes.len());
    }
}
