use base64::{engine::general_purpose::STANDARD, Engine};
use std::{io::Read, path::Path};
use tauri_plugin_clipboard_manager::ClipboardExt;

#[tauri::command]
pub async fn paste_data(app: tauri::AppHandle, dest: String) -> Result<Option<String>, String> {
    crate::utils::background::run("paste_data", move || {
        let base = Path::new(&dest);
        if !base.is_dir() {
            return Err("Choose a local folder".into());
        }
        let (data, ext) = if let Ok(img) = app.clipboard().read_image() {
            let mut data = vec![];
            let mut png = png::Encoder::new(&mut data, img.width(), img.height());
            png.set_color(png::ColorType::Rgba);
            png.set_depth(png::BitDepth::Eight);
            {
                let mut writer = png.write_header().map_err(|e| e.to_string())?;
                writer
                    .write_image_data(img.rgba())
                    .map_err(|e| e.to_string())?;
            }
            (data, "png")
        } else if let Ok(text) = app.clipboard().read_text() {
            if text.is_empty() {
                return Ok(None);
            }
            (text.into_bytes(), "txt")
        } else {
            return Ok(None);
        };
        let target = base.join(format!(
            "Clipboard {}.{}",
            chrono::Local::now().format("%Y-%m-%d %H-%M-%S%.3f"),
            ext
        ));
        let mut f = tempfile::NamedTempFile::new_in(base).map_err(|e| e.to_string())?;
        std::io::Write::write_all(&mut f, &data).map_err(|e| e.to_string())?;
        f.persist_noclobber(&target)
            .map_err(|e| e.error.to_string())?;
        Ok(Some(target.display().to_string()))
    })
    .await
}
#[tauri::command]
pub async fn slides(path: String) -> Result<Vec<String>, String> {
    crate::utils::background::run("slides", move || {
        let mut zip = zip::ZipArchive::new(std::fs::File::open(path).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        let mut slides = Vec::new();
        let mut remaining = 16 * 1024 * 1024;
        for i in 0..zip.len() {
            let Some(n) = zip
                .name_for_index(i)
                .and_then(|n| n.strip_prefix("ppt/slides/slide"))
                .and_then(|n| n.strip_suffix(".xml"))
                .and_then(|n| n.parse::<usize>().ok())
            else {
                continue;
            };
            let f = zip.by_index(i).map_err(|e| e.to_string())?;
            let mut xml = String::new();
            f.take(remaining + 1)
                .read_to_string(&mut xml)
                .map_err(|e| e.to_string())?;
            if xml.len() as u64 > remaining || slides.len() >= 500 {
                return Err("Presentation exceeds preview limits.".into());
            }
            remaining -= xml.len() as u64;
            use quick_xml::{events::Event, Reader};
            let mut r = Reader::from_str(&xml);
            let mut body = String::new();
            let mut inside = false;
            loop {
                match r.read_event().map_err(|e| e.to_string())? {
                    Event::Start(t) => inside = t.local_name().as_ref() == b"t",
                    Event::Text(t) if inside => {
                        body.push_str(&t.decode().map_err(|e| e.to_string())?)
                    }
                    Event::GeneralRef(t) if inside => {
                        let name = t.decode().map_err(|e| e.to_string())?;
                        body.push_str(
                            &quick_xml::escape::unescape(&format!("&{name};"))
                                .map_err(|e| e.to_string())?,
                        )
                    }
                    Event::End(t) => {
                        inside = false;
                        if t.local_name().as_ref() == b"p" {
                            body.push('\n')
                        }
                    }
                    Event::Eof => break,
                    _ => {}
                }
            }
            slides.push((n, body))
        }
        slides.sort_by_key(|s| s.0);
        Ok(slides.into_iter().map(|(_, s)| s).collect())
    })
    .await
}
#[tauri::command]
pub async fn raw_preview(path: String) -> Result<String, String> {
    crate::utils::background::run("raw_preview", move || {
        let mut bytes = vec![];
        std::fs::File::open(path)
            .map_err(|e| e.to_string())?
            .take(64 * 1024 * 1024)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        let mut best = &bytes[..0];
        let mut start = None;
        for (i, w) in bytes.windows(3).enumerate() {
            if w == [255, 216, 255] && start.is_none() {
                start = Some(i)
            }
            if w[1..] == [255, 217] {
                if let Some(from) = start.take() {
                    let slice = &bytes[from..i + 3];
                    if slice.len() > best.len() && slice.len() <= 16 * 1024 * 1024 {
                        best = slice
                    }
                }
            }
        }
        if best.is_empty() {
            return Err("No embedded JPEG found in the first 64 MB.".into());
        }
        Ok(STANDARD.encode(best))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    #[tokio::test(flavor = "current_thread")]
    async fn slide_text_and_archive_are_read_without_extraction() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sample.zip");
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        for n in [10, 2] {
            zip.start_file(
                format!("ppt/slides/slide{n}.xml"),
                zip::write::SimpleFileOptions::default(),
            )
            .unwrap();
            write!(zip, "<a:p><a:t>Slide {n} &amp; text</a:t></a:p>").unwrap();
        }
        drop(zip.finish().unwrap());
        let p = path.display().to_string();
        assert_eq!(
            slides(p.clone()).await.unwrap(),
            vec!["Slide 2 & text\n", "Slide 10 & text\n"]
        );
        assert_eq!(
            super::super::archive::list_archive(p).await.unwrap().len(),
            2
        );
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn camera_preview_selects_largest_signature_and_rejects_missing_jpeg() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("fixture.nef");
        std::fs::write(
            &file,
            [
                0, 255, 216, 255, 1, 255, 217, 255, 216, 255, 4, 5, 6, 255, 217,
            ],
        )
        .unwrap();
        let path = file.display().to_string();
        assert_eq!(
            raw_preview(path.clone()).await.unwrap(),
            STANDARD.encode([255, 216, 255, 4, 5, 6, 255, 217])
        );
        std::fs::write(file, [1, 2, 3]).unwrap();
        assert!(raw_preview(path).await.is_err());
    }
}
