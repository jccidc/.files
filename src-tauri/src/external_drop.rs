//! Windows OLE drops: real filesystem paths and Outlook-style virtual files.
//! Virtual contents are read while IDataObject is valid, then saved only after
//! the frontend resolves the pane/folder under the drop point. Always COPY.
mod storage;
use std::{cell::Cell, collections::HashMap, io::{Read, Write}, mem::{size_of, offset_of}, path::{Path, PathBuf}, sync::Mutex, time::{Duration, Instant}};
use tauri::{Emitter, WebviewWindow};
use windows::{core::{implement, Ref, w}, Win32::{
    Foundation::{HWND, LPARAM, POINT, POINTL},
    Graphics::Gdi::ScreenToClient,
    System::{
        Com::{IDataObject, IStream, FORMATETC, STGMEDIUM, DVASPECT_CONTENT, TYMED_HGLOBAL, TYMED_ISTREAM, TYMED_ISTORAGE, STREAM_SEEK_SET},
        DataExchange::RegisterClipboardFormatW,
        Memory::{GlobalLock, GlobalUnlock, GlobalSize},
        Ole::{IDropTarget, IDropTarget_Impl, RegisterDragDrop, RevokeDragDrop, ReleaseStgMedium, CF_HDROP, DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_NONE},
        SystemServices::MODIFIERKEYS_FLAGS,
    },
    UI::{Shell::{DragQueryFileW, HDROP, FILEDESCRIPTORW, FILEGROUPDESCRIPTORW}, WindowsAndMessaging::EnumChildWindows},
}};

const MAX_FILES: usize = 100;
const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_DROP_BYTES: u64 = 256 * 1024 * 1024;
const FD_FILESIZE: u32 = 0x40;

struct PendingDrop { _directory: tempfile::TempDir, paths: Vec<PathBuf>, created: Instant }
lazy_static::lazy_static! { static ref PENDING: Mutex<HashMap<String, PendingDrop>> = Mutex::new(HashMap::new()); }

#[derive(Clone, serde::Serialize)]
struct Position { x: i32, y: i32 }
#[derive(Clone, serde::Serialize)]
struct DropPayload { paths: Vec<String>, token: Option<String>, position: Position }

// Release the medium via COM, not DragFinish/GlobalFree: pUnkForRelease may own it.
struct Medium(STGMEDIUM);
impl Drop for Medium { fn drop(&mut self) { unsafe { ReleaseStgMedium(&mut self.0) } } }

fn format(id: u16, index: i32, medium: u32) -> FORMATETC {
    FORMATETC { cfFormat: id, ptd: std::ptr::null_mut(), dwAspect: DVASPECT_CONTENT.0, lindex: index, tymed: medium }
}
fn descriptor_format() -> u16 { unsafe { RegisterClipboardFormatW(w!("FileGroupDescriptorW")) as u16 } }
fn contents_format() -> u16 { unsafe { RegisterClipboardFormatW(w!("FileContents")) as u16 } }
fn supports(data: &IDataObject, id: u16, medium: u32) -> bool {
    id != 0 && unsafe { data.QueryGetData(&format(id, -1, medium)).is_ok() }
}

fn with_global<T>(medium: &Medium, read: impl FnOnce(&[u8]) -> Result<T, String>) -> Result<T, String> {
    if medium.0.tymed != TYMED_HGLOBAL.0 as u32 { return Err("Expected global-memory drop data".into()); }
    unsafe {
        let handle = medium.0.u.hGlobal;
        let size = GlobalSize(handle);
        if size == 0 { return read(&[]); }
        let pointer = GlobalLock(handle);
        if pointer.is_null() { return Err("Could not lock dropped data".into()); }
        let result = read(std::slice::from_raw_parts(pointer.cast::<u8>(), size));
        let _ = GlobalUnlock(handle);
        result
    }
}

fn safe_name(name: &str) -> Result<String, String> {
    // Outlook subjects may include Windows-invalid punctuation. Never interpret
    // a descriptor name as a path; preserve its extension and flatten punctuation.
    let cleaned: String = name.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c }).collect();
    let mut cleaned = cleaned.trim().trim_end_matches(['.', ' ']).to_owned();
    if cleaned.is_empty() { return Err("Dropped item has an empty filename".into()); }
    if cleaned.encode_utf16().count() > 240 { return Err("Dropped filename is too long; shorten the email subject first".into()); }
    let stem = cleaned.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
    if ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"].contains(&stem.as_str()) ||
        ((stem.starts_with("COM") || stem.starts_with("LPT")) && stem.chars().count() == 4 && "123456789¹²³".contains(stem.chars().last().unwrap())) {
        cleaned.insert(0, '_');
    }
    Ok(cleaned)
}

fn descriptors(bytes: &[u8]) -> Result<Vec<(String, Option<u64>)>, String> {
    let header = offset_of!(FILEGROUPDESCRIPTORW, fgd);
    if bytes.len() < header { return Err("Incomplete email file descriptor".into()); }
    let count = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
    if count == 0 || count > MAX_FILES { return Err(format!("Drop between 1 and {MAX_FILES} emails at a time")); }
    if bytes.len() < header + count * size_of::<FILEDESCRIPTORW>() { return Err("Truncated email file descriptors".into()); }
    let mut result = Vec::with_capacity(count);
    for index in 0..count {
        let descriptor = unsafe { std::ptr::read_unaligned(bytes[header + index * size_of::<FILEDESCRIPTORW>()..].as_ptr().cast::<FILEDESCRIPTORW>()) };
        if descriptor.dwFileAttributes & 0x10 != 0 { return Err("Virtual folder drops are not supported".into()); }
        let filename = descriptor.cFileName;
        let end = filename.iter().position(|c| *c == 0).ok_or("Unterminated dropped filename")?;
        let name = safe_name(&String::from_utf16(&filename[..end]).map_err(|_| "Invalid Unicode dropped filename")?)?;
        let size = (descriptor.dwFlags & FD_FILESIZE != 0).then_some(((descriptor.nFileSizeHigh as u64) << 32) | descriptor.nFileSizeLow as u64);
        if size.is_some_and(|n| n > MAX_FILE_BYTES) { return Err("Email exceeds the 64 MiB per-file drop limit".into()); }
        result.push((name, size));
    }
    Ok(result)
}

fn copy_stream(stream: &IStream, output: &mut impl Write, limit: u64) -> Result<u64, String> {
    let mut buffer = [0u8; 64 * 1024];
    let mut total = 0u64;
    let started = Instant::now();
    loop {
        if started.elapsed() > Duration::from_secs(30) { return Err("Reading dropped email took too long; try fewer emails".into()); }
        let mut count = 0;
        unsafe { stream.Read(buffer.as_mut_ptr().cast(), buffer.len() as u32, Some(&mut count)).ok() }.map_err(|e| e.to_string())?;
        if count as usize > buffer.len() { return Err("Invalid dropped stream length".into()); }
        if count == 0 { return Ok(total); }
        total += count as u64;
        if total > limit { return Err("Dropped email exceeds the size limit".into()); }
        output.write_all(&buffer[..count as usize]).map_err(|e| e.to_string())?;
    }
}

fn stage_virtual(data: &IDataObject) -> Result<PendingDrop, String> {
    let descriptor = Medium(unsafe { data.GetData(&format(descriptor_format(), -1, TYMED_HGLOBAL.0 as u32)) }.map_err(|e| e.to_string())?);
    let files = with_global(&descriptor, descriptors)?;
    let directory = tempfile::Builder::new().prefix("dotfiles-maildrop-").tempdir().map_err(|e| e.to_string())?;
    let mut paths = Vec::new();
    let mut total = 0;
    for (index, (name, expected)) in files.into_iter().enumerate() {
        let folder = directory.path().join(index.to_string());
        std::fs::create_dir(&folder).map_err(|e| e.to_string())?;
        let path = folder.join(name);
        let mut output = std::fs::OpenOptions::new().read(true).write(true).create_new(true).open(&path).map_err(|e| e.to_string())?;
        // Ask separately: some Outlook providers reject a combined tymed mask.
        let mut failures = Vec::new();
        let content = [TYMED_ISTREAM, TYMED_ISTORAGE, TYMED_HGLOBAL].into_iter().find_map(|tymed| {
            match unsafe { data.GetData(&format(contents_format(), index as i32, tymed.0 as u32)) } {
                Ok(medium) => Some(Medium(medium)),
                Err(error) => { failures.push(format!("{}=0x{:08X}", tymed.0, error.code().0 as u32)); None }
            }
        }).ok_or_else(|| format!("Outlook did not provide message data ({}). The original message is unchanged.", failures.join(", ")))?;
        let limit = MAX_FILE_BYTES.min(MAX_DROP_BYTES - total);
        let written = if content.0.tymed == TYMED_ISTREAM.0 as u32 {
            let stream = unsafe { content.0.u.pstm.as_ref() }.ok_or("Email source returned an empty stream")?;
            // Seekable sources occasionally hand back a stream positioned at its end.
            let _ = unsafe { stream.Seek(0, STREAM_SEEK_SET, None) };
            copy_stream(stream, &mut output, limit)?
        } else if content.0.tymed == TYMED_ISTORAGE.0 as u32 {
            let source = unsafe { content.0.u.pstg.as_ref() }.ok_or("Outlook returned empty message storage")?;
            storage::copy_storage(source, &output, limit)?
        } else {
            with_global(&content, |bytes| {
                // HGLOBAL can include allocation padding; trust a declared length
                // only when it fits inside the provided allocation.
                let length = expected.unwrap_or(bytes.len() as u64);
                if length > bytes.len() as u64 || length > limit { return Err("Invalid or oversized email contents".into()); }
                output.write_all(&bytes[..length as usize]).map_err(|e| e.to_string())?;
                Ok(length)
            })?
        };
        // Re-serializing storage can change compound-file layout/sector padding;
        // its physical length need not match the source descriptor's size.
        if content.0.tymed != TYMED_ISTORAGE.0 as u32 && expected.is_some_and(|n| n != written) {
            return Err("Email stream was incomplete; no email was saved".into());
        }
        output.sync_all().map_err(|e| e.to_string())?;
        total += written;
        paths.push(path);
    }
    Ok(PendingDrop { _directory: directory, paths, created: Instant::now() })
}

fn filesystem_paths(data: &IDataObject) -> Result<Vec<String>, String> {
    let medium = Medium(unsafe { data.GetData(&format(CF_HDROP.0, -1, TYMED_HGLOBAL.0 as u32)) }.map_err(|e| e.to_string())?);
    if medium.0.tymed != TYMED_HGLOBAL.0 as u32 { return Err("Invalid file drop medium".into()); }
    unsafe {
        let drop = HDROP(medium.0.u.hGlobal.0);
        let count = DragQueryFileW(drop, u32::MAX, None);
        if count > 10_000 { return Err("Too many dropped files".into()); }
        (0..count).map(|i| {
            let length = DragQueryFileW(drop, i, None) as usize;
            if length == 0 || length > 32767 { return Err("Invalid dropped file path".into()); }
            let mut buffer = vec![0; length + 1];
            DragQueryFileW(drop, i, Some(&mut buffer));
            String::from_utf16(&buffer[..length]).map_err(|_| "Invalid dropped file path".into())
        }).collect()
    }
}

#[implement(IDropTarget)]
struct DropTarget { window: WebviewWindow, hwnd: HWND, valid: Cell<bool> }
impl DropTarget {
    fn position(&self, point: &POINTL) -> Position {
        let mut point = POINT { x: point.x, y: point.y };
        unsafe { let _ = ScreenToClient(self.hwnd, &mut point); }
        Position { x: point.x, y: point.y }
    }
}
#[allow(non_snake_case)]
impl IDropTarget_Impl for DropTarget_Impl {
    fn DragEnter(&self, data: Ref<'_, IDataObject>, _: MODIFIERKEYS_FLAGS, _: &POINTL, effect: *mut DROPEFFECT) -> windows::core::Result<()> {
        let copy_allowed = !effect.is_null() && unsafe { (*effect).0 & DROPEFFECT_COPY.0 != 0 };
        self.valid.set(copy_allowed && data.as_ref().is_some_and(|data| supports(data, CF_HDROP.0, TYMED_HGLOBAL.0 as u32) || supports(data, descriptor_format(), TYMED_HGLOBAL.0 as u32)));
        if !effect.is_null() { unsafe { *effect = if self.valid.get() { DROPEFFECT_COPY } else { DROPEFFECT_NONE } }; }
        Ok(())
    }
    fn DragOver(&self, _: MODIFIERKEYS_FLAGS, _: &POINTL, effect: *mut DROPEFFECT) -> windows::core::Result<()> {
        if !effect.is_null() { unsafe { *effect = if self.valid.get() { DROPEFFECT_COPY } else { DROPEFFECT_NONE } }; }
        Ok(())
    }
    fn DragLeave(&self) -> windows::core::Result<()> { self.valid.set(false); Ok(()) }
    fn Drop(&self, data: Ref<'_, IDataObject>, _: MODIFIERKEYS_FLAGS, point: &POINTL, effect: *mut DROPEFFECT) -> windows::core::Result<()> {
        if !effect.is_null() { unsafe { *effect = DROPEFFECT_NONE }; }
        if !self.valid.replace(false) { return Ok(()); }
        let result = (|| -> Result<(), String> {
            let data = data.as_ref().ok_or("Missing dropped data")?;
            let (paths, token) = if supports(data, CF_HDROP.0, TYMED_HGLOBAL.0 as u32) {
                (filesystem_paths(data)?, None)
            } else {
                let staged = stage_virtual(data)?;
                let token = staged._directory.path().file_name().unwrap().to_string_lossy().to_string();
                let mut pending = PENDING.lock().map_err(|_| "Email drop state unavailable")?;
                pending.retain(|_, drop| drop.created.elapsed() < Duration::from_secs(600));
                if pending.len() >= 4 { return Err("Too many pending email drops; finish the previous drops first".into()); }
                pending.insert(token.clone(), staged);
                (Vec::new(), Some(token))
            };
            let payload = DropPayload { paths, token: token.clone(), position: self.position(point) };
            if let Err(error) = self.window.emit("external-file-drop", payload) {
                if let Some(token) = token { let _ = discard_virtual_drop(token); }
                return Err(error.to_string());
            }
            Ok(())
        })();
        match result {
            Ok(()) => if !effect.is_null() { unsafe { *effect = DROPEFFECT_COPY }; },
            Err(error) => { let _ = self.window.emit("external-drop-error", error); }
        }
        Ok(())
    }
}

pub fn install(window: &WebviewWindow) -> Result<(), Box<dyn std::error::Error>> {
    let hwnd = HWND(window.hwnd()?.0);
    let mut children = Vec::<HWND>::new();
    unsafe extern "system" fn collect(hwnd: HWND, param: LPARAM) -> windows::core::BOOL {
        (&mut *(param.0 as *mut Vec<HWND>)).push(hwnd); true.into()
    }
    unsafe { let _ = EnumChildWindows(Some(hwnd), Some(collect), LPARAM(&mut children as *mut _ as isize)); }
    let mut installed = 0;
    // Tauri/Wry has already registered its path-only targets. Override those
    // exact child windows, preserving the WebView's normal non-drop behavior.
    for child in children {
        if unsafe { RevokeDragDrop(child) }.is_ok() {
            let target: IDropTarget = DropTarget { window: window.clone(), hwnd, valid: Cell::new(false) }.into();
            unsafe { RegisterDragDrop(child, &target)?; }
            installed += 1;
        }
    }
    if installed == 0 { return Err("No WebView drop target found; email drag/drop could not be initialized".into()); }
    Ok(())
}

fn save_staged(drop: PendingDrop, destination: &Path) -> Result<Vec<String>, String> {
    if !destination.is_dir() { return Err("Drop destination is not an available folder".into()); }
    let mut saved = Vec::new();
    for source in &drop.paths {
        let save = (|| -> Result<PathBuf, String> {
            let mut temporary = tempfile::NamedTempFile::new_in(destination).map_err(|e| e.to_string())?;
            let mut input = std::fs::File::open(source).map_err(|e| e.to_string())?.take(MAX_FILE_BYTES + 1);
            let written = std::io::copy(&mut input, &mut temporary).map_err(|e| e.to_string())?;
            if written > MAX_FILE_BYTES { return Err("Staged email exceeds size limit".into()); }
            temporary.as_file().sync_all().map_err(|e| e.to_string())?;
            let name = source.file_name().ok_or("Missing staged filename")?.to_string_lossy();
            let stem = source.file_stem().unwrap().to_string_lossy();
            let extension = source.extension().map(|s| format!(".{}", s.to_string_lossy())).unwrap_or_default();
            for suffix in 1..=10_000 {
                let target = destination.join(if suffix == 1 { name.to_string() } else { format!("{stem} ({suffix}){extension}") });
                match temporary.persist_noclobber(&target) {
                    Ok(_) => return Ok(target),
                    Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => { temporary = error.file; },
                    Err(error) => return Err(error.error.to_string()),
                }
            }
            Err("Too many files with the same name".into())
        })();
        match save {
            Ok(path) => saved.push(path.to_string_lossy().to_string()),
            Err(error) => return Err(format!("Saved {} of {} email(s) to {}. {error}. Originals remain in the source app.", saved.len(), drop.paths.len(), destination.display())),
        }
    }
    Ok(saved)
}

#[tauri::command]
pub async fn save_virtual_drop(token: String, destination: String) -> Result<Vec<String>, String> {
    let drop = PENDING.lock().map_err(|_| "Email drop state unavailable")?.remove(&token).ok_or("Email drop expired; drag it again")?;
    tauri::async_runtime::spawn_blocking(move || save_staged(drop, Path::new(&destination))).await.map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn discard_virtual_drop(token: String) -> Result<(), String> {
    PENDING.lock().map_err(|_| "Email drop state unavailable")?.remove(&token);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::mem::ManuallyDrop;
    use windows::Win32::{Foundation::{HGLOBAL, E_NOTIMPL, DV_E_FORMATETC, S_OK}, System::{Com::{IDataObject_Impl, IEnumFORMATETC, IEnumSTATDATA, IAdviseSink, STGMEDIUM_0, STREAM_SEEK_SET, StructuredStorage::CreateStreamOnHGlobal}, Memory::{GlobalAlloc, GMEM_MOVEABLE}, Ole::{OleInitialize, OleUninitialize}}};

    struct Com;
    impl Com { fn new() -> Self { unsafe { OleInitialize(None).unwrap(); } Self } }
    impl Drop for Com { fn drop(&mut self) { unsafe { OleUninitialize(); } } }
    fn stream(bytes: &[u8]) -> IStream {
        let stream = unsafe { CreateStreamOnHGlobal(HGLOBAL::default(), true).unwrap() };
        unsafe {
            stream.Write(bytes.as_ptr().cast(), bytes.len() as u32, None).ok().unwrap();
            stream.Seek(0, STREAM_SEEK_SET, None).unwrap();
        }
        stream
    }
    fn global(bytes: &[u8]) -> STGMEDIUM {
        unsafe {
            let handle = GlobalAlloc(GMEM_MOVEABLE, bytes.len().max(1)).unwrap();
            let target = GlobalLock(handle);
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), target.cast(), bytes.len());
            let _ = GlobalUnlock(handle);
            STGMEDIUM { tymed: TYMED_HGLOBAL.0 as u32, u: STGMEDIUM_0 { hGlobal: handle }, pUnkForRelease: ManuallyDrop::new(None) }
        }
    }
    fn data_object(files: &[(&str, &[u8])], use_stream: bool) -> IDataObject {
        FixtureData { files: files.iter().map(|(name, bytes)| (name.to_string(), bytes.to_vec())).collect(), use_stream, use_storage: false }.into()
    }
    #[implement(IDataObject)]
    struct FixtureData { files: Vec<(String, Vec<u8>)>, use_stream: bool, use_storage: bool }
    #[allow(non_snake_case)]
    impl IDataObject_Impl for FixtureData_Impl {
        fn GetData(&self, format: *const FORMATETC) -> windows::core::Result<STGMEDIUM> {
            if self.QueryGetData(format).is_err() { return Err(DV_E_FORMATETC.into()); }
            let format = unsafe { &*format };
            if format.cfFormat == descriptor_format() { return Ok(global(&descriptor_bytes(&self.files))); }
            let bytes = &self.files[format.lindex as usize].1;
            Ok(if self.use_storage {
                STGMEDIUM { tymed: TYMED_ISTORAGE.0 as u32, u: STGMEDIUM_0 { pstg: ManuallyDrop::new(Some(message_storage(bytes))) }, pUnkForRelease: ManuallyDrop::new(None) }
            } else if self.use_stream {
                let stream = stream(bytes);
                // Regress a provider returning a seekable stream at EOF.
                unsafe { stream.Seek(0, windows::Win32::System::Com::STREAM_SEEK_END, None).unwrap(); }
                STGMEDIUM { tymed: TYMED_ISTREAM.0 as u32, u: STGMEDIUM_0 { pstm: ManuallyDrop::new(Some(stream)) }, pUnkForRelease: ManuallyDrop::new(None) }
            } else { global(bytes) })
        }
        fn QueryGetData(&self, format: *const FORMATETC) -> windows::core::HRESULT {
            let Some(format) = (unsafe { format.as_ref() }) else { return DV_E_FORMATETC; };
            let descriptor = format.cfFormat == descriptor_format() && format.tymed & TYMED_HGLOBAL.0 as u32 != 0;
            let contents = format.cfFormat == contents_format() && format.lindex >= 0 && (format.lindex as usize) < self.files.len() &&
                format.tymed & (if self.use_storage { TYMED_ISTORAGE } else if self.use_stream { TYMED_ISTREAM } else { TYMED_HGLOBAL }).0 as u32 != 0;
            if descriptor || contents { S_OK } else { DV_E_FORMATETC }
        }
        fn GetDataHere(&self, _: *const FORMATETC, _: *mut STGMEDIUM) -> windows::core::Result<()> { Err(E_NOTIMPL.into()) }
        fn GetCanonicalFormatEtc(&self, _: *const FORMATETC, _: *mut FORMATETC) -> windows::core::HRESULT { E_NOTIMPL }
        fn SetData(&self, _: *const FORMATETC, _: *const STGMEDIUM, _: windows::core::BOOL) -> windows::core::Result<()> { Err(E_NOTIMPL.into()) }
        fn EnumFormatEtc(&self, _: u32) -> windows::core::Result<IEnumFORMATETC> { Err(E_NOTIMPL.into()) }
        fn DAdvise(&self, _: *const FORMATETC, _: u32, _: Ref<'_, IAdviseSink>) -> windows::core::Result<u32> { Err(E_NOTIMPL.into()) }
        fn DUnadvise(&self, _: u32) -> windows::core::Result<()> { Err(E_NOTIMPL.into()) }
        fn EnumDAdvise(&self) -> windows::core::Result<IEnumSTATDATA> { Err(E_NOTIMPL.into()) }
    }
    fn descriptor_bytes(files: &[(String, Vec<u8>)]) -> Vec<u8> {
        let header = offset_of!(FILEGROUPDESCRIPTORW, fgd);
        let mut descriptors = vec![0u8; header + files.len() * size_of::<FILEDESCRIPTORW>()];
        descriptors[..4].copy_from_slice(&(files.len() as u32).to_le_bytes());
        for (index, (name, bytes)) in files.iter().enumerate() {
            let mut descriptor = FILEDESCRIPTORW::default();
            let mut filename = [0u16; 260];
            for (target, source) in filename.iter_mut().zip(name.encode_utf16()) { *target = source; }
            descriptor.cFileName = filename;
            descriptor.dwFlags = FD_FILESIZE;
            descriptor.nFileSizeLow = bytes.len() as u32;
            unsafe { std::ptr::write_unaligned(descriptors[header + index * size_of::<FILEDESCRIPTORW>()..].as_mut_ptr().cast(), descriptor); }
        }
        descriptors
    }

    #[test]
    fn names_cannot_escape_destination_or_use_devices() {
        assert_eq!(safe_name("../subject: budget?.msg").unwrap(), ".._subject_ budget_.msg");
        assert_eq!(safe_name("CON.msg").unwrap(), "_CON.msg");
        assert_eq!(safe_name("LPT1.msg").unwrap(), "_LPT1.msg");
        assert!(safe_name("...").is_err());
        assert!(safe_name(&"a".repeat(241)).is_err());
    }
    #[test]
    fn malformed_descriptors_are_rejected() {
        assert!(descriptors(&[]).is_err());
        assert!(descriptors(&101u32.to_le_bytes()).is_err());
        assert!(descriptors(&1u32.to_le_bytes()).is_err());
    }
    #[test]
    fn streams_are_bounded_without_trusting_advertised_sizes() {
        let _com = Com::new();
        assert!(copy_stream(&stream(b"too many bytes"), &mut Vec::new(), 4).is_err());
    }
    #[test]
    fn outlook_stream_protocol_keeps_duplicates_and_existing_files() {
        let _com = Com::new();
        let data = data_object(&[("message.msg", b"first email"), ("message.msg", b"second email")], true);
        assert!(supports(&data, descriptor_format(), TYMED_HGLOBAL.0 as u32));
        let drop = stage_virtual(&data).unwrap();
        let staging = drop._directory.path().to_owned();
        let destination = tempfile::tempdir().unwrap();
        std::fs::write(destination.path().join("message.msg"), "original").unwrap();
        let paths = save_staged(drop, destination.path()).unwrap();
        assert_eq!(paths.len(), 2);
        assert_eq!(std::fs::read(destination.path().join("message.msg")).unwrap(), b"original");
        assert_eq!(std::fs::read(destination.path().join("message (2).msg")).unwrap(), b"first email");
        assert_eq!(std::fs::read(destination.path().join("message (3).msg")).unwrap(), b"second email");
        assert!(!staging.exists());
    }
    #[test]
    fn global_memory_email_contents_are_supported() {
        let _com = Com::new();
        let data = data_object(&[("test.eml", b"Subject: fixture\r\n\r\nbody")], false);
        let drop = stage_virtual(&data).unwrap();
        assert_eq!(std::fs::read(&drop.paths[0]).unwrap(), b"Subject: fixture\r\n\r\nbody");
    }

    const FIXTURE_CLASS: windows::core::GUID = windows::core::GUID::from_u128(0x12345678_1234_5678_9abc_123456789abc);

    fn message_storage(body: &[u8]) -> windows::Win32::System::Com::StructuredStorage::IStorage {
        use windows::Win32::System::Com::{STGM_CREATE, STGM_READWRITE, STGM_SHARE_EXCLUSIVE, StructuredStorage::{CreateILockBytesOnHGlobal, StgCreateDocfileOnILockBytes}};
        let mode = STGM_CREATE | STGM_READWRITE | STGM_SHARE_EXCLUSIVE;
        unsafe {
            let bytes = CreateILockBytesOnHGlobal(None, true).unwrap();
            let storage = StgCreateDocfileOnILockBytes(&bytes, mode, 0).unwrap();
            storage.SetClass(&FIXTURE_CLASS).unwrap();
            let stream = storage.CreateStream(w!("__substg1.0_1000001F"), mode, 0, 0).unwrap();
            stream.Write(body.as_ptr().cast(), body.len() as u32, None).ok().unwrap();
            drop(stream);
            let attachment = storage.CreateStorage(w!("__attach_version1.0_#00000000"), mode, 0, 0).unwrap();
            let stream = attachment.CreateStream(w!("__substg1.0_37010102"), mode, 0, 0).unwrap();
            stream.Write(b"attachment bytes".as_ptr().cast(), 16, None).ok().unwrap();
            drop(stream);
            attachment.Commit(0).unwrap();
            drop(attachment);
            storage.Commit(0).unwrap();
            storage
        }
    }

    fn read_saved_storage(path: &str) -> windows::Win32::System::Com::StructuredStorage::IStorage {
        use windows::Win32::System::Com::{STGM_READ, STGM_SHARE_DENY_WRITE, StructuredStorage::StgOpenStorage};
        unsafe { StgOpenStorage(&windows::core::HSTRING::from(path), None, STGM_READ | STGM_SHARE_DENY_WRITE, None, 0).unwrap() }
    }

    #[test]
    fn storage_only_outlook_drop_keeps_hierarchy_class_and_duplicate_names() {
        use windows::Win32::System::Com::{STGM_READ, STGM_SHARE_EXCLUSIVE, STATFLAG_NONAME, STATSTG};
        let _com = Com::new();
        // This provider explicitly rejects both formats the old receiver requested.
        let data: IDataObject = FixtureData {
            files: vec![("message.msg".into(), b"first body".to_vec()), ("message.msg".into(), b"second body".to_vec())],
            use_stream: false, use_storage: true,
        }.into();
        assert!(unsafe { data.GetData(&format(contents_format(), 0, TYMED_ISTREAM.0 as u32)) }.is_err());
        assert!(unsafe { data.GetData(&format(contents_format(), 0, TYMED_HGLOBAL.0 as u32)) }.is_err());
        let staged = stage_virtual(&data).unwrap();
        let staging = staged._directory.path().to_owned();
        let destination = tempfile::tempdir().unwrap();
        std::fs::write(destination.path().join("message.msg"), b"original").unwrap();
        let saved = save_staged(staged, destination.path()).unwrap();
        assert!(!staging.exists());
        assert_eq!(std::fs::read(destination.path().join("message.msg")).unwrap(), b"original");
        for (i, path) in saved.iter().enumerate() {
            assert!(path.ends_with(&format!("message ({}).msg", i + 2)));
            assert_eq!(&std::fs::read(path).unwrap()[..8], &[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
            let storage = read_saved_storage(path);
            let mut stat = STATSTG::default();
            unsafe { storage.Stat(&mut stat, STATFLAG_NONAME.0 as u32).unwrap(); }
            assert_eq!(stat.clsid, FIXTURE_CLASS);
            let mode = STGM_READ | STGM_SHARE_EXCLUSIVE;
            let stream = unsafe { storage.OpenStream(w!("__substg1.0_1000001F"), None, mode, 0).unwrap() };
            let mut bytes = Vec::new();
            copy_stream(&stream, &mut bytes, MAX_FILE_BYTES).unwrap();
            assert_eq!(bytes, if i == 0 { b"first body".to_vec() } else { b"second body".to_vec() });
            let attachment = unsafe { storage.OpenStorage(w!("__attach_version1.0_#00000000"), None, mode, std::ptr::null(), 0).unwrap() };
            let stream = unsafe { attachment.OpenStream(w!("__substg1.0_37010102"), None, mode, 0).unwrap() };
            let mut bytes = Vec::new();
            copy_stream(&stream, &mut bytes, MAX_FILE_BYTES).unwrap();
            assert_eq!(bytes, b"attachment bytes");
        }
    }

    #[test]
    fn storage_copy_enforces_output_budget_without_modifying_source() {
        let _com = Com::new();
        let source = message_storage(&vec![42; 16 * 1024]);
        let output = tempfile::tempfile().unwrap();
        assert!(storage::copy_storage(&source, &output, 4096).is_err());
        assert!(output.metadata().unwrap().len() <= 4096);
        let complete = tempfile::tempfile().unwrap();
        assert!(storage::copy_storage(&source, &complete, MAX_FILE_BYTES).unwrap() > 16 * 1024);
    }
}
