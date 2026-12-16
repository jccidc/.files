use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

/// Determine the output directory for extraction.
/// If dest is provided, use it. Otherwise, derive from archive filename.
fn resolve_dest(archive_path: &Path, dest: Option<String>) -> PathBuf {
    if let Some(d) = dest {
        return PathBuf::from(d);
    }

    let parent = archive_path.parent().unwrap_or(Path::new("."));
    let stem = strip_archive_extensions(archive_path);
    parent.join(stem)
}

/// Strip known compound extensions like .tar.gz, .tar.bz2, etc.
fn strip_archive_extensions(path: &Path) -> String {
    let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();
    let lower = name.to_lowercase();

    for compound in &[".tar.gz", ".tar.bz2", ".tar.xz"] {
        if lower.ends_with(compound) {
            return name[..name.len() - compound.len()].to_string();
        }
    }

    // Single extension
    Path::new(&name)
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string()
}

#[derive(Debug)]
enum ArchiveFormat {
    Zip,
    SevenZ,
    Tar,
    TarGz,
    TarBz2,
}

fn detect_format(path: &Path) -> Result<ArchiveFormat, String> {
    let name = path.file_name().unwrap_or_default().to_string_lossy().to_lowercase();

    if name.ends_with(".tar.gz") || name.ends_with(".tgz") {
        Ok(ArchiveFormat::TarGz)
    } else if name.ends_with(".tar.bz2") || name.ends_with(".tbz2") {
        Ok(ArchiveFormat::TarBz2)
    } else if name.ends_with(".tar") {
        Ok(ArchiveFormat::Tar)
    } else if name.ends_with(".zip") {
        Ok(ArchiveFormat::Zip)
    } else if name.ends_with(".7z") {
        Ok(ArchiveFormat::SevenZ)
    } else if name.ends_with(".gz") || name.ends_with(".bz2") {
        Err(format!("Standalone .gz/.bz2 not supported — only .tar.gz and .tar.bz2: {}", name))
    } else {
        Err(format!("Unsupported archive format: {}", name))
    }
}

#[tauri::command]
pub async fn extract_archive(app: tauri::AppHandle, path: String, dest: Option<String>, conflict_resolution: Option<String>) -> Result<String, String> {
    let archive_path = Path::new(&path);
    let dest_dir = resolve_dest(archive_path, dest);
    fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
    super::file_ops::reject_link(&dest_dir)?;
    // Parse into an isolated staging directory. Invalid archives and collisions
    // cannot truncate user files during decompression.
    let stage = tempfile::Builder::new().prefix(".files-extract-").tempdir_in(&dest_dir).map_err(|e| e.to_string())?;
    match detect_format(archive_path)? {
        ArchiveFormat::Zip => extract_zip(archive_path, stage.path())?,
        ArchiveFormat::SevenZ => extract_7z(archive_path, stage.path())?,
        ArchiveFormat::Tar => extract_tar_reader(fs::File::open(archive_path).map_err(|e| e.to_string())?, stage.path())?,
        ArchiveFormat::TarGz => extract_tar_reader(flate2::read::GzDecoder::new(fs::File::open(archive_path).map_err(|e| e.to_string())?), stage.path())?,
        ArchiveFormat::TarBz2 => extract_tar_reader(bzip2::read::BzDecoder::new(fs::File::open(archive_path).map_err(|e| e.to_string())?), stage.path())?,
    }
    let sources = fs::read_dir(stage.path()).map_err(|e| e.to_string())?
        .map(|entry| entry.map(|e| e.path().to_string_lossy().into_owned()).map_err(|e| e.to_string()))
        .collect::<Result<Vec<_>, _>>()?;
    let destination = dest_dir.to_string_lossy().into_owned();
    let resolution = conflict_resolution.unwrap_or_else(|| "ask".into());
    let conflicts = super::file_ops::check_conflicts(sources.clone(), destination.clone()).await?;
    if resolution == "ask" && !conflicts.is_empty() {
        return Err(format!("EXTRACT_CONFLICT:{}", serde_json::to_string(&conflicts).map_err(|e| e.to_string())?));
    }
    let op_id = format!("extract-{}", stage.path().file_name().unwrap().to_string_lossy());
    super::file_ops::copy_files_with_progress(app, op_id, sources, destination.clone(),
        if resolution == "ask" { "rename_all".into() } else { resolution }).await?;
    Ok(destination)
}

const EXTRACT_LIMIT: u64 = 2 * 1024 * 1024 * 1024;

fn safe_entry_path(dest: &Path, name: &str) -> Result<PathBuf, String> {
    let normalized = name.replace('\\', "/");
    let path = Path::new(&normalized);
    if normalized.contains(':') || path.is_absolute() || path.components().any(|c| !matches!(c, std::path::Component::Normal(_) | std::path::Component::CurDir)) {
        return Err(format!("Unsafe archive entry: {}", name));
    }
    Ok(dest.join(path))
}

#[cfg(test)]
mod safety_tests {
    use super::*;

    #[test]
    fn rejects_traversal_absolute_paths_and_ads() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["../escape", "..\\escape", "/absolute", "C:\\escape", "file.txt:stream"] {
            assert!(safe_entry_path(dir.path(), name).is_err(), "accepted {name}");
        }
        assert!(safe_entry_path(dir.path(), "nested/safe.txt").unwrap().starts_with(dir.path()));
    }

    #[test]
    fn duplicate_entries_never_truncate_earlier_contents() {
        let dir = tempfile::tempdir().unwrap();
        let mut budget = 100;
        write_entry(dir.path(), "file.txt", false, &mut &b"original"[..], &mut budget).unwrap();
        assert!(write_entry(dir.path(), "file.txt", false, &mut &b"replace"[..], &mut budget).is_err());
        assert_eq!(fs::read(dir.path().join("file.txt")).unwrap(), b"original");
    }

    #[test]
    fn expanded_size_budget_is_enforced() {
        let dir = tempfile::tempdir().unwrap();
        assert!(write_entry(dir.path(), "large.txt", false, &mut &b"12345"[..], &mut 4).is_err());
    }
}

fn write_entry(dest: &Path, name: &str, directory: bool, reader: &mut dyn Read, remaining: &mut u64) -> Result<(), String> {
    let output = safe_entry_path(dest, name)?;
    if directory {
        fs::create_dir_all(output).map_err(|e| e.to_string())?;
    } else {
        if let Some(parent) = output.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&output).map_err(|e| e.to_string())?;
        let written = std::io::copy(&mut reader.take(*remaining + 1), &mut file).map_err(|e| e.to_string())?;
        if written > *remaining { return Err("Archive exceeds the 2 GiB extraction safety limit".into()); }
        *remaining -= written;
    }
    Ok(())
}

fn extract_zip(path: &Path, dest: &Path) -> Result<(), String> {
    let mut archive = zip::ZipArchive::new(fs::File::open(path).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    if archive.len() > 100_000 { return Err("Archive exceeds the 100,000-entry safety limit".into()); }
    let mut remaining = EXTRACT_LIMIT;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.unix_mode().map(|mode| mode & 0o170000 == 0o120000).unwrap_or(false) { return Err("Archive symbolic links are not supported".into()); }
        let name = entry.name().to_owned();
        let directory = entry.is_dir();
        write_entry(dest, &name, directory, &mut entry, &mut remaining)?;
    }
    Ok(())
}

fn extract_7z(path: &Path, dest: &Path) -> Result<(), String> {
    let mut remaining = EXTRACT_LIMIT;
    let mut count = 0usize;
    sevenz_rust::decompress_file_with_extract_fn(path, dest, |entry, reader, _| {
        count += 1;
        if count > 100_000 { return Err(sevenz_rust::Error::io(std::io::Error::other("Archive entry limit exceeded"))); }
        write_entry(dest, entry.name(), entry.is_directory(), reader, &mut remaining)
            .map_err(|e| sevenz_rust::Error::io(std::io::Error::other(e)))?;
        Ok(true)
    }).map_err(|e| e.to_string())
}

fn extract_tar_reader<R: Read>(reader: R, dest: &Path) -> Result<(), String> {
    let mut archive = tar::Archive::new(reader);
    let mut remaining = EXTRACT_LIMIT;
    for (index, entry) in archive.entries().map_err(|e| e.to_string())?.enumerate() {
        if index >= 100_000 { return Err("Archive entry limit exceeded".into()); }
        let mut entry = entry.map_err(|e| e.to_string())?;
        let kind = entry.header().entry_type();
        if !kind.is_file() && !kind.is_dir() { return Err("Archive links and special files are not supported".into()); }
        let name = entry.path().map_err(|e| e.to_string())?.to_string_lossy().into_owned();
        write_entry(dest, &name, kind.is_dir(), &mut entry, &mut remaining)?;
    }
    Ok(())
}

#[tauri::command]
pub fn compress_archive(paths: Vec<String>, dest: String, format: String) -> Result<String, String> {
    match format.to_lowercase().as_str() {
        "zip" => compress_zip(&paths, &dest)?,
        "7z" => compress_7z(&paths, &dest)?,
        "tar.gz" | "tgz" => compress_tar_gz(&paths, &dest)?,
        _ => return Err(format!("Unsupported compression format: {}", format)),
    }
    Ok(dest)
}

fn compress_zip(paths: &[String], dest: &str) -> Result<(), String> {
    let file = fs::File::create(dest).map_err(|e| e.to_string())?;
    let mut writer = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);

    for source in paths {
        let src_path = Path::new(source);
        if src_path.is_dir() {
            let base = src_path.parent().unwrap_or(src_path);
            add_dir_to_zip(&mut writer, src_path, base, &options)?;
        } else {
            let name = src_path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string();
            writer.start_file(&name, options).map_err(|e| e.to_string())?;
            let mut f = fs::File::open(src_path).map_err(|e| e.to_string())?;
            std::io::copy(&mut f, &mut writer).map_err(|e| e.to_string())?;
        }
    }

    writer.finish().map_err(|e| e.to_string())?;
    Ok(())
}

fn add_dir_to_zip(
    writer: &mut zip::ZipWriter<fs::File>,
    dir: &Path,
    base: &Path,
    options: &zip::write::SimpleFileOptions,
) -> Result<(), String> {
    for entry in walkdir::WalkDir::new(dir) {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let rel = path
            .strip_prefix(base)
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .replace('\\', "/");

        if path.is_dir() {
            let dir_name = if rel.ends_with('/') {
                rel.clone()
            } else {
                format!("{}/", rel)
            };
            writer
                .add_directory(&dir_name, *options)
                .map_err(|e| e.to_string())?;
        } else {
            writer.start_file(&rel, *options).map_err(|e| e.to_string())?;
            let mut f = fs::File::open(path).map_err(|e| e.to_string())?;
            std::io::copy(&mut f, writer).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn compress_7z(paths: &[String], dest: &str) -> Result<(), String> {
    let dest_path = Path::new(dest);
    let sz_file = fs::File::create(dest_path).map_err(|e| e.to_string())?;
    let mut writer =
        sevenz_rust::SevenZWriter::new(sz_file).map_err(|e| format!("7z create failed: {}", e))?;

    for source in paths {
        let src_path = Path::new(source);
        if src_path.is_dir() {
            add_dir_to_7z(&mut writer, src_path, src_path.parent().unwrap_or(src_path))?;
        } else {
            let name = src_path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string();
            let f = fs::File::open(src_path).map_err(|e| e.to_string())?;
            let mut entry = sevenz_rust::SevenZArchiveEntry::default();
            entry.name = name;
            writer
                .push_archive_entry(entry, Some(f))
                .map_err(|e| format!("7z add file failed: {}", e))?;
        }
    }

    writer
        .finish()
        .map_err(|e| format!("7z finish failed: {}", e))?;
    Ok(())
}

fn add_dir_to_7z(
    writer: &mut sevenz_rust::SevenZWriter<fs::File>,
    dir: &Path,
    base: &Path,
) -> Result<(), String> {
    for entry in walkdir::WalkDir::new(dir) {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if path.is_dir() {
            continue;
        }
        let rel = path
            .strip_prefix(base)
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .replace('\\', "/");
        let f = fs::File::open(path).map_err(|e| e.to_string())?;
        let mut entry = sevenz_rust::SevenZArchiveEntry::default();
        entry.name = rel;
        writer
            .push_archive_entry(entry, Some(f))
            .map_err(|e| format!("7z add file failed: {}", e))?;
    }
    Ok(())
}

fn compress_tar_gz(paths: &[String], dest: &str) -> Result<(), String> {
    let file = fs::File::create(dest).map_err(|e| e.to_string())?;
    let gz = flate2::write::GzEncoder::new(file, flate2::Compression::default());
    let mut tar_builder = tar::Builder::new(gz);

    for source in paths {
        let src_path = Path::new(source);
        if src_path.is_dir() {
            let dir_name = src_path.file_name().unwrap_or_default().to_string_lossy().to_string();
            tar_builder.append_dir_all(&dir_name, src_path).map_err(|e| format!("tar.gz add dir failed: {}", e))?;
        } else {
            let name = src_path.file_name().unwrap_or_default().to_string_lossy().to_string();
            let mut f = fs::File::open(src_path).map_err(|e| e.to_string())?;
            tar_builder.append_file(&name, &mut f).map_err(|e| format!("tar.gz add file failed: {}", e))?;
        }
    }

    let gz = tar_builder.into_inner().map_err(|e| format!("tar finalize failed: {}", e))?;
    gz.finish().map_err(|e| format!("gz finalize failed: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn list_archive(path: String) -> Result<Vec<String>, String> {
    crate::utils::background::run("list_archive",move||{
    let archive_path = Path::new(&path);
    if !archive_path.exists() {
        return Err(format!("Archive not found: {}", path));
    }

    let format = detect_format(archive_path)?;

    match format {
        ArchiveFormat::Zip => list_zip(archive_path),
        ArchiveFormat::SevenZ => Ok(sevenz_rust::Archive::open(archive_path).map_err(|e| e.to_string())?.files.into_iter().take(10001).map(|e|e.name).collect()),
        ArchiveFormat::Tar => list_tar(archive_path),
        ArchiveFormat::TarGz => list_tar_gz(archive_path),
        ArchiveFormat::TarBz2 => list_tar_bz2(archive_path),
    }
    }).await
}

fn list_zip(path: &Path) -> Result<Vec<String>, String> {
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    Ok((0..archive.len().min(10001))
        .filter_map(|i| {
            archive
                .name_for_index(i)
                .map(|n| n.to_string())
        })
        .collect())
}

fn list_tar(path: &Path) -> Result<Vec<String>, String> {
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut archive = tar::Archive::new(file);
    collect_tar_entries(&mut archive)
}

fn list_tar_gz(path: &Path) -> Result<Vec<String>, String> {
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let gz = flate2::read::GzDecoder::new(file);
    let mut archive = tar::Archive::new(gz);
    collect_tar_entries(&mut archive)
}

fn list_tar_bz2(path: &Path) -> Result<Vec<String>, String> {
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let bz = bzip2::read::BzDecoder::new(file);
    let mut archive = tar::Archive::new(bz);
    collect_tar_entries(&mut archive)
}

fn collect_tar_entries<R: Read>(archive: &mut tar::Archive<R>) -> Result<Vec<String>, String> {
    let entries = archive.entries().map_err(|e| e.to_string())?;
    let mut names = Vec::new();
    for entry in entries.take(10001) {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path().map_err(|e| e.to_string())?;
        names.push(path.to_string_lossy().to_string());
    }
    Ok(names)
}
