//! Compact, process-local filename index. Parent paths shared within a directory.
//! Snapshots are published in batches so queries can run during enumeration.
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
#[derive(Default)]
#[cfg_attr(feature = "index-cache", derive(serde::Serialize, serde::Deserialize))]
pub struct Batch {
    dirs: Vec<PathBuf>,
    names: String,
    rows: Vec<Row>,
    exact: Vec<(u64, u32)>,
}
#[cfg_attr(feature = "index-cache", derive(serde::Serialize, serde::Deserialize))]
struct Row {
    parent: u32,
    offset: u32,
    len: u32,
    folder: bool,
}
fn key(s: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    s.to_lowercase().hash(&mut h);
    h.finish()
}
impl Batch {
    pub fn under_roots(&self, roots: &[String]) -> bool {
        self.dirs.iter().all(|p| {
            roots.iter().any(|r| p.starts_with(r))
                && !p.components().any(|c| c == std::path::Component::ParentDir)
        })
    }
    pub fn valid(&self) -> bool {
        self.rows.len() <= 32768
            && self.rows.len() == self.exact.len()
            && self.exact.iter().all(|&(_, i)| (i as usize) < self.len())
            && self.rows.iter().all(|r| {
                (r.parent as usize) < self.dirs.len()
                    && self
                        .names
                        .get(r.offset as usize..r.offset as usize + r.len as usize)
                        .is_some()
            })
    }
    pub fn len(&self) -> usize {
        self.rows.len()
    }
    pub fn visit(&self, exact: Option<&str>, mut hit: impl FnMut(&Path, &str, bool) -> bool) {
        let visit = |i: usize, hit: &mut dyn FnMut(&Path, &str, bool) -> bool| {
            let row = &self.rows[i];
            let name = &self.names[row.offset as usize..][..row.len as usize];
            hit(&self.dirs[row.parent as usize], name, row.folder)
        };
        if let Some(q) = exact {
            let k = key(q);
            for &(hash, i) in &self.exact[self.exact.partition_point(|e| e.0 < k)..] {
                if hash != k
                    || !visit(i as usize, &mut |p, n, d| {
                        n.to_lowercase() != q.to_lowercase() || hit(p, n, d)
                    })
                {
                    break;
                }
            }
        } else {
            for i in 0..self.len() {
                if !visit(i, &mut hit) {
                    break;
                }
            }
        }
    }
    fn publish(mut self, send: &mut impl FnMut(Arc<Batch>)) {
        if !self.rows.is_empty() {
            self.exact.sort_unstable();
            send(Arc::new(self))
        }
    }
}
pub fn build(
    roots: Vec<PathBuf>,
    mut send: impl FnMut(Arc<Batch>),
    cancel: impl Fn() -> bool,
) -> usize {
    // Walk roots and shallow directories first so every drive contributes early hits.
    let mut pending = std::collections::VecDeque::from(roots);
    let mut last_publish = std::time::Instant::now();
    let mut errors = 0;
    let mut b = Batch::default();
    while let Some(dir) = pending.pop_front() {
        if cancel() {
            return errors;
        }
        if b.len() > 0 && last_publish.elapsed().as_millis() >= 400 {
            std::mem::take(&mut b).publish(&mut send);
            last_publish = std::time::Instant::now();
        }
        let Ok(rd) = std::fs::read_dir(&dir) else {
            errors += 1;
            continue;
        };
        let mut parent = None;
        for item in rd {
            let Ok(item) = item else {
                errors += 1;
                continue;
            };
            let Ok(kind) = item.file_type() else {
                errors += 1;
                continue;
            };
            let folder = kind.is_dir();
            if folder && !kind.is_symlink() {
                #[cfg(windows)]
                let descend = {
                    use std::os::windows::fs::MetadataExt;
                    item.metadata()
                        .is_ok_and(|m| m.file_attributes() & 0x400 == 0)
                };
                #[cfg(not(windows))]
                let descend = true;
                if descend {
                    pending.push_back(item.path());
                }
            }
            let name = item.file_name();
            let Some(name) = name.to_str() else {
                errors += 1;
                continue;
            };
            let parent_id = *parent.get_or_insert_with(|| {
                b.dirs.push(dir.clone());
                (b.dirs.len() - 1) as u32
            });
            b.exact.push((key(name), b.len() as u32));
            b.rows.push(Row {
                parent: parent_id,
                offset: b.names.len() as u32,
                len: name.len() as u32,
                folder,
            });
            b.names.push_str(name);
            if b.len() >= 32768 || (b.len() % 128 == 0 && last_publish.elapsed().as_millis() >= 400)
            {
                last_publish = std::time::Instant::now();
                std::mem::take(&mut b).publish(&mut send);
                parent = None;
                if cancel() {
                    return errors;
                }
            }
        }
    }
    b.publish(&mut send);
    errors
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_handles_duplicate_names_and_unicode() {
        let tmp = tempfile::tempdir().unwrap();
        for sub in ["a", "b"] {
            let dir = tmp.path().join(sub);
            std::fs::create_dir(&dir).unwrap();
            std::fs::write(dir.join("Éxample.txt"), "ok").unwrap();
        }
        let mut results = vec![];
        assert_eq!(
            build(
                vec![tmp.path().into()],
                |b| b.visit(Some("éXample.txt"), |p, n, _| {
                    results.push(p.join(n));
                    true
                }),
                || false
            ),
            0
        );
        assert_eq!(results.len(), 2);
        assert_ne!(results[0], results[1]);
    }
}
