use std::io::{self, Read, Seek, SeekFrom};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

/// Bounded probes (cloud shortcuts, widgets, drive properties). Spool output
/// to temporary files so a full pipe cannot deadlock the wait loop.
/// Call only from a blocking worker, and only for read-only probes.
pub fn output_with_timeout(command: &mut Command, timeout: Duration) -> io::Result<Output> {
    let mut stdout = tempfile::tempfile()?;
    let mut stderr = tempfile::tempfile()?;
    let mut child = command
        .stdin(Stdio::null())
        .stdout(stdout.try_clone()?)
        .stderr(stderr.try_clone()?)
        .spawn()?;
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if start.elapsed() < timeout => std::thread::sleep(Duration::from_millis(25)),
            result => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(match result {
                    Err(error) => error,
                    _ => io::Error::new(io::ErrorKind::TimedOut, "Windows information request timed out"),
                });
            }
        }
    };
    fn read_output(file: &mut std::fs::File) -> io::Result<Vec<u8>> {
        if file.metadata()?.len() > 1024 * 1024 {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "Windows information response too large"));
        }
        file.seek(SeekFrom::Start(0))?;
        let mut bytes = Vec::new();
        file.take(1024 * 1024 + 1).read_to_end(&mut bytes)?;
        Ok(bytes)
    }
    Ok(Output { status, stdout: read_output(&mut stdout)?, stderr: read_output(&mut stderr)? })
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::os::windows::process::CommandExt;

    #[test]
    fn probe_captures_output_and_exit_status() {
        let result = output_with_timeout(
            Command::new("cmd").args(["/D", "/C", "echo ready & echo problem 1>&2 & exit /b 7"])
                .creation_flags(0x08000000), Duration::from_secs(5),
        ).unwrap();
        assert_eq!(result.status.code(), Some(7));
        assert!(String::from_utf8_lossy(&result.stdout).contains("ready"));
        assert!(String::from_utf8_lossy(&result.stderr).contains("problem"));
    }

    #[test]
    fn slow_probe_is_terminated() {
        let start = Instant::now();
        let result = output_with_timeout(
            Command::new("powershell").args(["-NoProfile", "-NonInteractive", "-Command", "Start-Sleep -Seconds 60"])
                .creation_flags(0x08000000), Duration::from_millis(150),
        );
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::TimedOut);
        assert!(start.elapsed() < Duration::from_secs(10));
    }
}
