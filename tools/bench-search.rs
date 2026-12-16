//! Compile with rustc --edition 2021 -O tools/bench-search.rs -o <build>\search.exe
#[path = "../src-tauri/src/name_index.rs"]
mod name_index;
use std::{path::PathBuf, time::Instant};
fn main() {
    let target = PathBuf::from(
        std::env::args()
            .nth(1)
            .expect("full path of existing probe file on C"),
    );
    assert!(target.is_file() && target.starts_with(r"C:\"));
    let query = target.file_name().unwrap().to_str().unwrap();
    let mut index = vec![];
    let start = Instant::now();
    let errors = name_index::build(vec![r"C:\".into()], |b| index.push(b), || false);
    println!(
        "Index build {} ms, {} entries, {} skipped or inaccessible",
        start.elapsed().as_millis(),
        index.iter().map(|b| b.len()).sum::<usize>(),
        errors
    );
    for _ in 0..7 {
        let t = Instant::now();
        let mut found = false;
        for b in &index {
            b.visit(Some(query), |p, n, _| {
                let path = p.join(n);
                found |= path == target && path.is_file();
                true
            })
        }
        assert!(found);
        println!("Exact lookup {} us", t.elapsed().as_micros());
    }
}
