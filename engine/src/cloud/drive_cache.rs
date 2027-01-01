//! The Drive's cache: the versions of Drive files this device has opened.
//!
//! A version never changes, so one that is held is never asked about again:
//! what says whether a copy is current is the version's number, which the
//! listing carries, never a hash. A version sits at `<file id>-<n>/<name>`,
//! read-only, under its file's name as it was last opened; its larger
//! thumbnail at `p-<file id>-<n>/preview.webp`. A file's numbers are never
//! used again, so the two name one version for good, and the device knows
//! both before it asks for a byte. The cache is capped (`DRIVE_CACHE_BYTES`,
//! this client's own number, not a limit of the domain) and evicts the least
//! recently opened; what was opened last always stays, however large.
//!
//! A download lands in `partial/` first and enters the cache only whole and
//! checked (drive.rs), so nothing here is ever half a file.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::scan::{now_ms, read_json, write_json};

/// What the cache may hold. The client's: no worker knows it.
pub(crate) const DRIVE_CACHE_BYTES: u64 = 2_000_000_000;
/// A download left half done is dropped once it is this old: the upload
/// routes keep a half-sent upload as long (`DRIVE_UPLOAD_KEPT_MS`, the
/// worker's), and a person who has not come back to a file in two days is
/// not waiting on it.
const PARTIAL_KEPT_MS: u64 = 2 * 86_400_000;

const INDEX: &str = "index.json";
const PARTIAL: &str = "partial";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    /// The Drive file it is a version of, and that version's number: what an
    /// app names a version by.
    file: String,
    n: u64,
    /// The name it is held under, inside its own folder.
    name: String,
    size: u64,
    opened_at: u64,
}

/// What `usage` says: the bytes held and the most the cache holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheUsage {
    pub bytes: u64,
    pub cap_bytes: u64,
}

pub(crate) struct Cache {
    dir: PathBuf,
    cap: u64,
    /// By the folder each is in (`folder_of`).
    entries: BTreeMap<String, Entry>,
}

/// Whether `key` is safe as one folder's name: what the worker mints is hex
/// with dashes, and nothing else is ever joined to a path here.
fn safe_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= 64 && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// A Drive name as one path segment (`validItemName`, the worker's rule):
/// anything else is never written.
fn safe_name(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && !name.contains(['/', '\\', '\0'])
}

/// The folder version `n` of `file` is held in.
fn folder_of(file: &str, n: u64) -> String {
    format!("{}-{}", file, n)
}

/// What a file's larger thumbnails are held as: a file of their own, whose
/// versions are its versions.
pub(crate) fn previews_of(file: &str) -> String {
    format!("p-{}", file)
}

pub(crate) const PREVIEW_NAME: &str = "preview.webp";

impl Cache {
    /// The cache kept in `dir`, brought in line with what the folder holds:
    /// an entry whose file is gone is forgotten, a folder no entry names is
    /// removed, and so is a half download nobody came back to.
    pub(crate) fn open(dir: &Path, cap: u64) -> Cache {
        let _ = std::fs::create_dir_all(dir.join(PARTIAL));
        let mut entries: BTreeMap<String, Entry> = read_json(&dir.join(INDEX)).unwrap_or_default();
        entries.retain(|key, e| safe_key(key) && safe_name(&e.name) && dir.join(key).join(&e.name).is_file());
        for item in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let name = item.file_name().to_string_lossy().to_string();
            if name != INDEX && name != PARTIAL && !entries.contains_key(&name) {
                remove(&item.path());
            }
        }
        let now = now_ms();
        for item in std::fs::read_dir(dir.join(PARTIAL)).into_iter().flatten().flatten() {
            let touched = super::scan::stat_pair(&item.path()).1;
            if now.saturating_sub(touched) > PARTIAL_KEPT_MS {
                remove(&item.path());
            }
        }
        let cache = Cache { dir: dir.to_path_buf(), cap, entries };
        cache.save();
        cache
    }

    fn save(&self) {
        let _ = write_json(&self.dir.join(INDEX), &self.entries);
    }

    fn path_of(&self, key: &str, entry: &Entry) -> PathBuf {
        self.dir.join(key).join(&entry.name)
    }

    /// Where version `n` of `file` is held, when it is: opened now, and
    /// under `name` from now on (a file renamed since keeps its copy).
    pub(crate) fn held(&mut self, file: &str, n: u64, name: &str) -> Option<PathBuf> {
        let key = self.entries.iter().find(|(_, e)| e.file == file && e.n == n).map(|(key, _)| key.clone())?;
        let entry = self.entries.get(&key)?.clone();
        let mut path = self.path_of(&key, &entry);
        if !path.is_file() {
            self.entries.remove(&key);
            self.save();
            return None;
        }
        let mut entry = entry;
        if entry.name != name && safe_name(name) {
            let renamed = self.dir.join(&key).join(name);
            if std::fs::rename(&path, &renamed).is_ok() {
                entry.name = name.to_string();
                path = renamed;
            }
        }
        entry.opened_at = now_ms();
        self.entries.insert(key, entry);
        self.save();
        Some(path)
    }

    /// Where a download of version `n` of `file` is written until it is whole.
    pub(crate) fn partial(&self, file: &str, n: u64) -> PathBuf {
        self.dir.join(PARTIAL).join(format!("{}.{}", file, n))
    }

    /// Take the whole, checked download at `from` in as version `n` of
    /// `file`, read-only. Answers where it is.
    pub(crate) fn admit(&mut self, file: &str, n: u64, name: &str, from: &Path) -> Result<PathBuf, String> {
        let key = folder_of(file, n);
        if !safe_key(&key) || !safe_name(name) {
            return Err(format!("{} couldn't be kept on this device: its name is not one a file can have here.", name));
        }
        let folder = self.dir.join(&key);
        remove(&folder);
        let to = folder.join(name);
        let kept = std::fs::create_dir_all(&folder).and_then(|_| std::fs::rename(from, &to)).and_then(|_| {
            let meta = std::fs::metadata(&to)?;
            let mut perms = meta.permissions();
            perms.set_readonly(true);
            std::fs::set_permissions(&to, perms)?;
            Ok(meta.len())
        });
        let size = kept.map_err(|e| format!("{} couldn't be kept on this device: {}.", name, e))?;
        let entry = Entry { file: file.to_string(), n, name: name.to_string(), size, opened_at: now_ms() };
        self.entries.insert(key.clone(), entry);
        self.evict(&key);
        self.save();
        Ok(to)
    }

    /// Bring the cache under its cap: the least recently opened go first,
    /// and `keep`, what was opened just now, never goes.
    fn evict(&mut self, keep: &str) {
        let mut held: u64 = self.entries.values().map(|e| e.size).sum();
        let mut oldest: Vec<(u64, String)> =
            self.entries.iter().filter(|(key, _)| key.as_str() != keep).map(|(key, e)| (e.opened_at, key.clone())).collect();
        oldest.sort();
        for (_, key) in oldest {
            if held <= self.cap {
                break;
            }
            if let Some(entry) = self.entries.remove(&key) {
                held = held.saturating_sub(entry.size);
                remove(&self.dir.join(&key));
            }
        }
    }

    pub(crate) fn usage(&self) -> CacheUsage {
        CacheUsage { bytes: self.entries.values().map(|e| e.size).sum(), cap_bytes: self.cap }
    }

    /// Forget everything held, half downloads too.
    pub(crate) fn clear(&mut self) {
        for key in std::mem::take(&mut self.entries).into_keys() {
            remove(&self.dir.join(key));
        }
        remove(&self.dir.join(PARTIAL));
        let _ = std::fs::create_dir_all(self.dir.join(PARTIAL));
        self.save();
    }
}

/// Remove a file, or a folder with what it holds. What the cache holds is
/// read-only, which stops no removal: that is the folder's to allow.
fn remove(path: &Path) {
    if path.is_dir() {
        let _ = std::fs::remove_dir_all(path);
    } else {
        let _ = std::fs::remove_file(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn download(cache: &Cache, file: &str, n: u64, bytes: &[u8]) -> PathBuf {
        let partial = cache.partial(file, n);
        std::fs::write(&partial, bytes).unwrap();
        partial
    }

    #[test]
    fn a_version_is_held_read_only_under_its_number_and_follows_a_rename() {
        let dir = tempfile::tempdir().unwrap();
        let mut cache = Cache::open(dir.path(), 1000);
        let partial = download(&cache, "d-1", 3, b"hello");
        let path = cache.admit("d-1", 3, "logo.svg", &partial).unwrap();
        assert_eq!(path, dir.path().join("d-1-3").join("logo.svg"));
        assert!(std::fs::metadata(&path).unwrap().permissions().readonly());
        assert!(!partial.exists());
        assert_eq!(cache.held("d-1", 3, "logo.svg"), Some(path));
        assert_eq!(cache.held("d-1", 4, "logo.svg"), None);
        // Renamed in the Drive since: the same bytes, under the new name.
        let renamed = cache.held("d-1", 3, "mark.svg").unwrap();
        assert_eq!(renamed, dir.path().join("d-1-3").join("mark.svg"));
        assert_eq!(std::fs::read(&renamed).unwrap(), b"hello");
        // And it is all there after a restart.
        let mut again = Cache::open(dir.path(), 1000);
        assert_eq!(again.held("d-1", 3, "mark.svg"), Some(renamed));
        assert_eq!(again.usage(), CacheUsage { bytes: 5, cap_bytes: 1000 });
    }

    #[test]
    fn the_least_recently_opened_goes_first_and_the_newest_always_stays() {
        let dir = tempfile::tempdir().unwrap();
        let mut cache = Cache::open(dir.path(), 10);
        for file in ["d-a", "d-b"] {
            let partial = download(&cache, file, 1, b"1234");
            cache.admit(file, 1, "f.bin", &partial).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(3));
        }
        // `a` is opened again, so `b` is the one nobody came back to.
        assert!(cache.held("d-a", 1, "f.bin").is_some());
        std::thread::sleep(std::time::Duration::from_millis(3));
        let partial = download(&cache, "d-c", 1, b"1234");
        cache.admit("d-c", 1, "f.bin", &partial).unwrap();
        assert!(cache.held("d-b", 1, "f.bin").is_none());
        assert!(cache.held("d-a", 1, "f.bin").is_some());
        assert!(!dir.path().join("d-b-1").exists());
        // One file larger than the whole cap is still held: it was just opened.
        let partial = download(&cache, "d-big", 1, &[7u8; 64]);
        let big = cache.admit("d-big", 1, "big.mov", &partial).unwrap();
        assert!(big.is_file());
        assert_eq!(cache.usage().bytes, 64);
    }

    #[test]
    fn what_no_entry_names_is_removed_and_a_name_that_is_a_path_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("d-stray-1")).unwrap();
        std::fs::write(dir.path().join("d-stray-1").join("x"), b"x").unwrap();
        let mut cache = Cache::open(dir.path(), 10);
        assert!(!dir.path().join("d-stray-1").exists());
        let partial = download(&cache, "d-1", 1, b"x");
        assert!(cache.admit("d-1", 1, "../x", &partial).is_err());
        assert!(cache.admit("../d-1", 1, "x", &partial).is_err());
        cache.admit("d-1", 1, "x", &partial).unwrap();
        cache.clear();
        assert_eq!(cache.usage().bytes, 0);
        assert!(!dir.path().join("d-1-1").exists());
    }
}
