use std::time::Instant;

/// Filesystem, registry and subprocess calls must not occupy the window thread
/// or Tokio's async workers. Keep the synchronous implementation on its blocking pool.
pub async fn run<T, F>(operation: &'static str, work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        let start = Instant::now();
        let result = work();
        if start.elapsed().as_secs() >= 2 {
            // No paths, credentials or file contents in performance diagnostics.
            log::warn!("Slow command {}: {} ms", operation, start.elapsed().as_millis());
        }
        result
    })
    .await
    .map_err(|e| format!("Background task {operation} failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocked_io_does_not_hold_the_async_executor() {
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let (ready_tx, ready_rx) = std::sync::mpsc::channel();
        let thread = std::thread::spawn(move || {
            tokio::runtime::Builder::new_current_thread().build().unwrap().block_on(async {
                let (started_tx, started_rx) = tokio::sync::oneshot::channel();
                let job = tokio::spawn(run("slow-test", move || {
                    started_tx.send(()).unwrap();
                    release_rx.recv().unwrap();
                    Ok(42)
                }));
                // Verify the I/O is actually blocked before exercising the executor.
                started_rx.await.unwrap();
                ready_tx.send(()).unwrap();
                assert_eq!(job.await.unwrap().unwrap(), 42);
            });
        });
        let responsive = ready_rx.recv_timeout(std::time::Duration::from_secs(5)).is_ok();
        release_tx.send(()).unwrap();
        thread.join().unwrap();
        assert!(responsive, "slow I/O blocked unrelated async work");
    }
}
