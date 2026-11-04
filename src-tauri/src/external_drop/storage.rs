//! Serialize an Outlook IStorage as a compound .msg file without an unbounded
//! in-memory copy. The byte store enforces the limit as COM writes/grows it.
use std::{fs::File, io::{Read, Seek, SeekFrom, Write}, sync::Mutex, time::{Duration, Instant}};
use windows::{core::implement, Win32::{Foundation::{E_POINTER, STG_E_INVALIDFUNCTION, STG_E_MEDIUMFULL, STG_E_READFAULT, STG_E_WRITEFAULT}, System::Com::{
    STATSTG, STGTY_LOCKBYTES, STGM_CREATE, STGM_READWRITE, STGM_SHARE_EXCLUSIVE,
    StructuredStorage::{ILockBytes, ILockBytes_Impl, IStorage, StgCreateDocfileOnILockBytes},
}}};

#[implement(ILockBytes)]
struct BoundedFile { file: Mutex<File>, limit: u64, started: Instant }

impl BoundedFile {
    fn check(&self, end: u64) -> windows::core::Result<()> {
        if end > self.limit { return Err(STG_E_MEDIUMFULL.into()); }
        if self.started.elapsed() > Duration::from_secs(30) {
            return Err(windows::core::Error::new(STG_E_WRITEFAULT, "Reading the Outlook message took too long"));
        }
        Ok(())
    }
}

#[allow(non_snake_case)]
impl ILockBytes_Impl for BoundedFile_Impl {
    fn ReadAt(&self, offset: u64, buffer: *mut core::ffi::c_void, count: u32, read: *mut u32) -> windows::core::Result<()> {
        if !read.is_null() { unsafe { *read = 0; } }
        if count == 0 { return Ok(()); }
        if buffer.is_null() { return Err(E_POINTER.into()); }
        self.check(offset)?;
        let mut file = self.file.lock().map_err(|_| windows::core::Error::from(STG_E_READFAULT))?;
        file.seek(SeekFrom::Start(offset)).map_err(|_| windows::core::Error::from(STG_E_READFAULT))?;
        let bytes = unsafe { std::slice::from_raw_parts_mut(buffer.cast::<u8>(), count as usize) };
        let mut total = 0;
        while total < bytes.len() {
            let n = file.read(&mut bytes[total..]).map_err(|_| windows::core::Error::from(STG_E_READFAULT))?;
            if n == 0 { break; }
            total += n;
        }
        if !read.is_null() { unsafe { *read = total as u32; } }
        Ok(())
    }
    fn WriteAt(&self, offset: u64, buffer: *const core::ffi::c_void, count: u32, written: *mut u32) -> windows::core::Result<()> {
        if !written.is_null() { unsafe { *written = 0; } }
        self.check(offset.checked_add(count as u64).ok_or_else(|| windows::core::Error::from(STG_E_MEDIUMFULL))?)?;
        if count == 0 { return Ok(()); }
        if buffer.is_null() { return Err(E_POINTER.into()); }
        let mut file = self.file.lock().map_err(|_| windows::core::Error::from(STG_E_WRITEFAULT))?;
        file.seek(SeekFrom::Start(offset)).map_err(|_| windows::core::Error::from(STG_E_WRITEFAULT))?;
        file.write_all(unsafe { std::slice::from_raw_parts(buffer.cast::<u8>(), count as usize) })
            .map_err(|_| windows::core::Error::from(STG_E_WRITEFAULT))?;
        if !written.is_null() { unsafe { *written = count; } }
        Ok(())
    }
    fn Flush(&self) -> windows::core::Result<()> {
        self.file.lock().map_err(|_| windows::core::Error::from(STG_E_WRITEFAULT))?
            .sync_all().map_err(|_| windows::core::Error::from(STG_E_WRITEFAULT))
    }
    fn SetSize(&self, size: u64) -> windows::core::Result<()> {
        self.check(size)?;
        self.file.lock().map_err(|_| windows::core::Error::from(STG_E_WRITEFAULT))?
            .set_len(size).map_err(|_| windows::core::Error::from(STG_E_WRITEFAULT))
    }
    // One exclusive storage owns this byte store. Like the OLE HGLOBAL byte
    // store, it does not advertise or implement region locking.
    fn LockRegion(&self, _: u64, _: u64, _: u32) -> windows::core::Result<()> { Err(STG_E_INVALIDFUNCTION.into()) }
    fn UnlockRegion(&self, _: u64, _: u64, _: u32) -> windows::core::Result<()> { Err(STG_E_INVALIDFUNCTION.into()) }
    fn Stat(&self, stat: *mut STATSTG, _: u32) -> windows::core::Result<()> {
        if stat.is_null() { return Err(E_POINTER.into()); }
        let size = self.file.lock().map_err(|_| windows::core::Error::from(STG_E_READFAULT))?
            .metadata().map_err(|_| windows::core::Error::from(STG_E_READFAULT))?.len();
        unsafe { *stat = STATSTG { r#type: STGTY_LOCKBYTES.0 as u32, cbSize: size, ..Default::default() }; }
        Ok(())
    }
}

pub(super) fn copy_storage(source: &IStorage, output: &File, limit: u64) -> Result<u64, String> {
    let bytes: ILockBytes = BoundedFile {
        file: Mutex::new(output.try_clone().map_err(|e| e.to_string())?), limit, started: Instant::now(),
    }.into();
    let result = (|| -> windows::core::Result<()> {
        let destination = unsafe { StgCreateDocfileOnILockBytes(&bytes, STGM_CREATE | STGM_READWRITE | STGM_SHARE_EXCLUSIVE, 0)? };
        // CopyTo preserves the storage hierarchy, class and streams, including
        // embedded-message/attachment storages. Commit only our new destination.
        unsafe { source.CopyTo(None, None, &destination)?; destination.Commit(0)?; }
        drop(destination);
        unsafe { bytes.Flush()?; }
        Ok(())
    })();
    result.map_err(|e| if e.code() == STG_E_MEDIUMFULL {
        "Dropped Outlook message exceeds the size limit".to_string()
    } else { format!("Could not save Outlook message storage: {e}") })?;
    output.metadata().map(|m| m.len()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compound_byte_store_rejects_oversize_growth_and_offset_overflow() {
        let output = tempfile::tempfile().unwrap();
        let bytes: ILockBytes = BoundedFile { file: Mutex::new(output.try_clone().unwrap()), limit: 8, started: Instant::now() }.into();
        unsafe {
            assert!(bytes.SetSize(9).is_err());
            assert!(bytes.WriteAt(u64::MAX, b"x".as_ptr().cast(), 1, None).is_err());
            assert!(bytes.WriteAt(8, b"x".as_ptr().cast(), 1, None).is_err());
            bytes.WriteAt(7, b"x".as_ptr().cast(), 1, None).unwrap();
        }
        assert_eq!(output.metadata().unwrap().len(), 8);
    }
}
