use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Mutex, OnceLock};
use tauri::Emitter;

struct PtySession {
    writer: Box<dyn Write + Send>,
    #[allow(dead_code)]
    child: Box<dyn Child + Send + Sync>,
    master: Box<dyn MasterPty + Send>,
}

fn sessions() -> &'static Mutex<HashMap<String, PtySession>> {
    static SESSIONS: OnceLock<Mutex<HashMap<String, PtySession>>> = OnceLock::new();
    SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[tauri::command]
pub async fn spawn_pty(
    app: tauri::AppHandle,
    id: String,
    shell: String,
    rows: u16,
    cols: u16,
    cwd: Option<String>,
) -> Result<(), String> {
    crate::utils::background::run("spawn_pty", move || {
        let event = format!("pty-output-{id}");
        spawn_pty_blocking(
            move |text| {
                let _ = app.emit(&event, text);
            },
            id,
            shell,
            rows,
            cols,
            cwd,
        )
    })
    .await
}

fn spawn_pty_blocking(
    emit: impl Fn(String) + Send + 'static,
    id: String,
    shell: String,
    rows: u16,
    cols: u16,
    cwd: Option<String>,
) -> Result<(), String> {
    let pty_system = native_pty_system();

    let size = PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    };

    let pair = pty_system.openpty(size).map_err(|e| e.to_string())?;

    let mut cmd = CommandBuilder::new(&shell);
    // Remove Claude Code env vars so nested sessions work
    cmd.env_remove("CLAUDECODE");
    cmd.env_remove("CLAUDE_CODE_ENTRYPOINT");
    if let Some(ref dir) = cwd {
        cmd.cwd(dir);
    }

    let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    // Drop slave — we only need the master side
    drop(pair.slave);

    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;

    let session = PtySession {
        writer,
        child,
        master: pair.master,
    };

    {
        let mut map = sessions().lock().map_err(|e| e.to_string())?;
        map.insert(id.clone(), session);
    }

    // Spawn background thread to read PTY output and emit Tauri events
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let text = String::from_utf8_lossy(&buf[..n]).to_string();
                    emit(text);
                }
                Err(_) => break,
            }
        }
    });

    Ok(())
}

#[tauri::command]
pub fn write_pty(id: String, data: String) -> Result<(), String> {
    let mut map = sessions().lock().map_err(|e| e.to_string())?;
    let session = map
        .get_mut(&id)
        .ok_or_else(|| format!("No PTY session with id: {}", id))?;
    session
        .writer
        .write_all(data.as_bytes())
        .map_err(|e| e.to_string())?;
    session.writer.flush().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn resize_pty(id: String, rows: u16, cols: u16) -> Result<(), String> {
    let map = sessions().lock().map_err(|e| e.to_string())?;
    let session = map
        .get(&id)
        .ok_or_else(|| format!("No PTY session with id: {}", id))?;
    session
        .master
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn kill_pty(id: String) -> Result<(), String> {
    crate::utils::background::run("kill_pty", move || {
        let session = sessions().lock().map_err(|e| e.to_string())?.remove(&id);
        if let Some(mut session) = session {
            let _ = session.child.kill();
        }
        Ok(())
    })
    .await
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn restart_live_shell_with_new_session() {
        let dir = tempfile::tempdir().unwrap();
        let mut last = None;
        for i in 0..3 {
            let id = format!("workspace-test-{i}");
            spawn_pty_blocking(
                |_| {},
                id.clone(),
                "cmd.exe".into(),
                24,
                90,
                Some(dir.path().display().to_string()),
            )
            .unwrap();
            let pid = sessions().lock().unwrap()[&id].child.process_id().unwrap();
            let marker = dir.path().join(format!("session-{i}.txt"));
            write_pty(id.clone(), format!("echo ready>session-{i}.txt\r\n")).unwrap();
            for _ in 0..100 {
                if marker.exists() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(40)).await;
            }
            kill_pty(id.clone()).await.unwrap();
            assert!(marker.is_file());
            assert!(!sessions().lock().unwrap().contains_key(&id));
            assert_ne!(last, Some(pid));
            last = Some(pid);
        }
    }
}
