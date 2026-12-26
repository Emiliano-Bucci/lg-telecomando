//! Data saved in the app's private folder: the paired TV (with its key and
//! certificate fingerprint) and the favorites.
//!
//! Every write goes to a temporary file first and is then renamed over the
//! old one, so a crash never leaves half a file. A file that cannot be read
//! counts as "nothing saved": the app starts unpaired instead of failing.

use std::fmt;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use webos::model::{Favorite, TvInfo};

/// Name of the file inside the private folder.
pub const FILE_NAME: &str = "tv.json";

/// The paired TV. The key and the fingerprint never leave the Rust side:
/// the UI only sees [`SavedTv::info`].
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedTv {
    pub name: String,
    pub address: String,
    pub model: Option<String>,
    /// Known MACs, wired first (Wake-on-LAN targets).
    #[serde(default)]
    pub macs: Vec<String>,
    pub client_key: String,
    pub fingerprint: Option<String>,
    #[serde(default)]
    pub wake_proven: bool,
}

impl fmt::Debug for SavedTv {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SavedTv")
            .field("name", &self.name)
            .field("address", &self.address)
            .field("model", &self.model)
            .field("macs", &self.macs)
            .field("client_key", &"<hidden>")
            .field(
                "fingerprint",
                &self.fingerprint.as_ref().map(|_| "<hidden>"),
            )
            .field("wake_proven", &self.wake_proven)
            .finish()
    }
}

impl SavedTv {
    /// What the UI may see: no key, no fingerprint.
    pub fn info(&self) -> TvInfo {
        TvInfo {
            name: self.name.clone(),
            address: self.address.clone(),
            model: self.model.clone(),
            mac: self.macs.first().cloned(),
            wake_proven: self.wake_proven,
        }
    }

    /// Same TV: a MAC in common, or, when MACs are missing, the same
    /// certificate fingerprint.
    pub fn is_same_tv(&self, other: &SavedTv) -> bool {
        if !self.macs.is_empty() && !other.macs.is_empty() {
            return self
                .macs
                .iter()
                .any(|mac| other.macs.iter().any(|o| o.eq_ignore_ascii_case(mac)));
        }
        matches!((&self.fingerprint, &other.fingerprint), (Some(a), Some(b)) if a == b)
    }
}

/// Everything in the file.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub tv: Option<SavedTv>,
    /// `None` when never saved, `Some([])` when all were removed.
    pub favorites: Option<Vec<Favorite>>,
}

/// The file with the saved data.
#[derive(Debug)]
pub struct Store {
    path: PathBuf,
    data: Saved,
}

impl Store {
    /// Opens the file in `dir`. A missing or damaged file gives an empty store.
    pub fn open(dir: &Path) -> Store {
        let path = dir.join(FILE_NAME);
        let data = fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Saved>(&bytes).ok())
            .unwrap_or_default();
        Store { path, data }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn data(&self) -> &Saved {
        &self.data
    }

    pub fn tv(&self) -> Option<&SavedTv> {
        self.data.tv.as_ref()
    }

    pub fn favorites(&self) -> Option<&[Favorite]> {
        self.data.favorites.as_deref()
    }

    /// Records a successful pairing. The same TV keeps its favorites (only
    /// address, name and secrets change); a different TV replaces everything
    /// and its favorites go back to "never saved".
    pub fn record_pairing(&mut self, tv: SavedTv) -> io::Result<()> {
        let mut next = self.data.clone();
        let same = next.tv.as_ref().is_some_and(|old| old.is_same_tv(&tv));
        if !same {
            next.favorites = None;
        }
        let wake_proven = same && next.tv.as_ref().is_some_and(|old| old.wake_proven);
        next.tv = Some(SavedTv {
            wake_proven: tv.wake_proven || wake_proven,
            ..tv
        });
        self.write(next)
    }

    /// Updates key, fingerprint and proven wake after a connection of the
    /// session. Does nothing (and writes nothing) when they did not change.
    pub fn update_session(
        &mut self,
        client_key: Option<String>,
        fingerprint: Option<String>,
        wake_proven: bool,
    ) -> io::Result<()> {
        let Some(tv) = self.data.tv.as_ref() else {
            return Ok(());
        };
        let mut updated = tv.clone();
        if let Some(key) = client_key {
            updated.client_key = key;
        }
        if fingerprint.is_some() {
            updated.fingerprint = fingerprint;
        }
        updated.wake_proven |= wake_proven;
        if &updated == tv {
            return Ok(());
        }
        let mut next = self.data.clone();
        next.tv = Some(updated);
        self.write(next)
    }

    /// Adds the MACs the TV reports now to the saved ones (the TV may report
    /// only the network in use). Returns all of them.
    pub fn update_macs(&mut self, reported: &[String]) -> io::Result<Vec<String>> {
        let Some(tv) = self.data.tv.as_ref() else {
            return Ok(Vec::new());
        };
        let mut updated = tv.clone();
        for mac in reported {
            if !updated.macs.iter().any(|m| m.eq_ignore_ascii_case(mac)) {
                updated.macs.push(mac.clone());
            }
        }
        let macs = updated.macs.clone();
        if &updated != tv {
            let mut next = self.data.clone();
            next.tv = Some(updated);
            self.write(next)?;
        }
        Ok(macs)
    }

    pub fn save_favorites(&mut self, favorites: Vec<Favorite>) -> io::Result<()> {
        let mut next = self.data.clone();
        next.favorites = Some(favorites);
        self.write(next)
    }

    /// Deletes key, TV data and favorites.
    pub fn forget(&mut self) -> io::Result<()> {
        match fs::remove_file(&self.path) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        self.data = Saved::default();
        Ok(())
    }

    /// Writes `next` to a temporary file, renames it over the old one, and
    /// only then keeps it in memory.
    fn write(&mut self, next: Saved) -> io::Result<()> {
        if let Some(dir) = self.path.parent() {
            fs::create_dir_all(dir)?;
        }
        let bytes = serde_json::to_vec_pretty(&next).map_err(io::Error::other)?;
        let tmp = self.path.with_extension("json.tmp");
        {
            let mut options = fs::OpenOptions::new();
            options.write(true).create(true).truncate(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                // Only the app may read the key.
                options.mode(0o600);
            }
            let mut file = options.open(&tmp)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
        }
        fs::rename(&tmp, &self.path)?;
        self.data = next;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tv(macs: &[&str], fingerprint: Option<&str>) -> SavedTv {
        SavedTv {
            name: "TV".to_owned(),
            address: "192.0.2.1".to_owned(),
            model: None,
            macs: macs.iter().map(|m| (*m).to_owned()).collect(),
            client_key: "secret-key".to_owned(),
            fingerprint: fingerprint.map(str::to_owned),
            wake_proven: false,
        }
    }

    #[test]
    fn same_tv_by_any_mac() {
        let a = tv(&["a8:23:fe:01:02:03", "a8:23:fe:01:02:04"], Some("f1"));
        assert!(a.is_same_tv(&tv(&["A8:23:FE:01:02:04"], Some("f2"))));
        assert!(!a.is_same_tv(&tv(&["a8:23:fe:09:09:09"], Some("f1"))));
    }

    #[test]
    fn without_macs_the_fingerprint_decides() {
        let a = tv(&[], Some("f1"));
        assert!(a.is_same_tv(&tv(&["a8:23:fe:01:02:03"], Some("f1"))));
        assert!(!a.is_same_tv(&tv(&[], Some("f2"))));
        assert!(!tv(&[], None).is_same_tv(&tv(&[], None)));
    }

    #[test]
    fn debug_hides_the_secrets() {
        let text = format!("{:?}", tv(&[], Some("f1-fingerprint")));
        assert!(!text.contains("secret-key"));
        assert!(!text.contains("f1-fingerprint"));
    }
}
