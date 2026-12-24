//! Downloads the engine remembers and can't open: on a drive that wasn't plugged
//! in, or hadn't been mounted yet, when Ventic started.
//!
//! librqbit leaves such a torrent out of the session and keeps it in its file, so
//! nothing is lost there. What went was everything on top: the downloads page was
//! empty without a word, and the page, which drops what the engine doesn't hold,
//! forgot for good which film each of them was. So [`note`] says which they are,
//! and [`back`] is the drive being there again.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use librqbit::Api;
use serde::{Deserialize, Serialize};

/// How often a missing folder is looked for.
const EVERY: Duration = Duration::from_secs(3);

#[derive(Clone, Serialize)]
pub struct Away {
	hash: String,
	folder: PathBuf,
	/// What was at `folder` when the engine couldn't use it. An empty mount point
	/// is a folder too, and what changes as the drive arrives is which one.
	#[serde(skip)]
	found: Option<(u64, u64)>,
}

static AWAY: Mutex<Vec<Away>> = Mutex::new(Vec::new());

#[derive(Default, Deserialize)]
struct Saved {
	torrents: HashMap<String, SavedTorrent>,
}

#[derive(Deserialize)]
struct SavedTorrent {
	info_hash: String,
	output_folder: PathBuf,
}

/// Which folder is at `path`, or `None` when none is.
fn place(path: &Path) -> Option<(u64, u64)> {
	let found = std::fs::metadata(path).ok().filter(|m| m.is_dir())?;
	#[cfg(unix)]
	{
		use std::os::unix::fs::MetadataExt;
		Some((found.dev(), found.ino()))
	}
	#[cfg(not(unix))]
	{
		let _ = found;
		Some((0, 0))
	}
}

/// Compare a session that has just started with the file it started from. Before
/// its HTTP API is up, so the page never sees the one without the other.
pub fn note(session_dir: &Path, api: &Api) {
	let saved: Saved = std::fs::read(session_dir.join("session.json"))
		.ok()
		.and_then(|bytes| serde_json::from_slice(&bytes).ok())
		.unwrap_or_default();
	let held: Vec<String> = api.api_torrent_list().torrents.into_iter().map(|t| t.info_hash).collect();
	let away: Vec<Away> = saved
		.torrents
		.into_values()
		.filter(|t| !held.contains(&t.info_hash))
		.map(|t| Away { found: place(&t.output_folder), hash: t.info_hash, folder: t.output_folder })
		.collect();
	for t in &away {
		eprintln!("[ventic] {} is in {}, which can't be opened", t.hash, t.folder.display());
	}
	*AWAY.lock().unwrap() = away;
}

/// Resolves once one of those folders is there again, for the engine to start over
/// with. Never, while nothing is away — or while nothing about it has changed, or
/// a torrent that fails for another reason would restart the engine for ever.
pub async fn back() {
	loop {
		tokio::time::sleep(EVERY).await;
		let away = AWAY.lock().unwrap().clone();
		if away.iter().any(|t| place(&t.folder).is_some_and(|now| t.found != Some(now))) {
			return;
		}
	}
}

/// For the downloads page, and for what the page must not forget.
#[tauri::command]
pub fn downloads_away() -> Vec<Away> {
	AWAY.lock().unwrap().clone()
}

#[cfg(test)]
mod tests {
	use librqbit::spawn_utils::BlockingSpawner;
	use librqbit::{create_torrent, AddTorrent, AddTorrentOptions, CreateTorrentOptions, Session, SessionOptions, SessionPersistenceConfig};

	use super::*;

	/// The engine's own half is why this is a test and not a comment: that it
	/// starts without the drive, keeps what was on it, and has it all again after.
	#[tokio::test(flavor = "multi_thread")]
	async fn drive_comes_back() {
		let root = std::env::temp_dir().join(format!("ventic-away-{}", std::process::id()));
		let _ = std::fs::remove_dir_all(&root);
		let (state, drive, unplugged) = (root.join("state"), root.join("drive"), root.join("unplugged"));
		std::fs::create_dir_all(drive.join("films")).unwrap();
		let film = drive.join("films/film.mkv");
		std::fs::write(&film, vec![7; 300_000]).unwrap();
		let torrent = create_torrent(&film, CreateTorrentOptions::default(), &BlockingSpawner::new(1)).await.unwrap().as_bytes().unwrap();

		let start = || {
			Session::new_with_opts(
				root.join("downloads"),
				SessionOptions {
					dht: None,
					disable_local_service_discovery: true,
					persistence: Some(SessionPersistenceConfig::Json { folder: Some(state.clone()) }),
					fastresume: true,
					..Default::default()
				},
			)
		};
		let session = start().await.unwrap();
		let handle = session
			.add_torrent(
				AddTorrent::from_bytes(torrent),
				Some(AddTorrentOptions { output_folder: Some(drive.join("films").to_string_lossy().into_owned()), overwrite: true, ..Default::default() }),
			)
			.await
			.unwrap()
			.into_handle()
			.unwrap();
		handle.wait_until_completed().await.unwrap();
		note(&state, &Api::new(session.clone(), None, None));
		assert!(downloads_away().is_empty(), "nothing is away while the drive is there");
		drop(handle);
		session.stop().await;
		drop(session);

		// A file in its place, so that not even root can make the folder anew.
		std::fs::rename(&drive, &unplugged).unwrap();
		std::fs::write(&drive, "").unwrap();
		let session = start().await.unwrap();
		note(&state, &Api::new(session.clone(), None, None));
		let away = downloads_away();
		assert_eq!(away.len(), 1);
		assert_eq!(away[0].folder, drive.join("films"));
		assert!(tokio::time::timeout(EVERY + EVERY / 2, back()).await.is_err(), "and the engine is left alone until it is back");

		std::fs::remove_file(&drive).unwrap();
		std::fs::rename(&unplugged, &drive).unwrap();
		tokio::time::timeout(EVERY * 2, back()).await.expect("the drive is noticed");
		session.stop().await;
		drop(session);
		let session = start().await.unwrap();
		let api = Api::new(session.clone(), None, None);
		note(&state, &api);
		assert!(downloads_away().is_empty());
		assert_eq!(api.api_torrent_list().torrents.len(), 1, "with everything that was on it");
		session.stop().await;
		let _ = std::fs::remove_dir_all(&root);
	}
}
