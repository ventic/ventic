//! Casting — playing what this device holds on another Ventic on the same network.
//!
//! What travels is a **URL**, not a torrent. The receiver plays it through the
//! same path a debrid link or a live channel takes (`?url=` in
//! `pages/watch.vue`), so playback, progress, subtitles and the library needed
//! no second implementation — and the film is not downloaded twice, which
//! matters most on the device most likely to be receiving: a TV box with 8 GB
//! of storage cannot hold a second copy of anything.
//!
//! Two servers, neither on by default, each started by the frontend one at a
//! time:
//!
//!   * the **receiver** (`cast_receive`) — one endpoint another device posts a
//!     play command to, guarded by the pairing code the receiving screen shows.
//!     Without it, anyone on the Wi-Fi could put anything on your television —
//!     which is why the code is on by default, and why a household that would
//!     rather not read one off a television has to switch it off itself. It
//!     also serves the form a **phone** types into (`setup_page`), which is the
//!     same idea pointed at the other job a remote is bad at: adding a source,
//!     a playlist or a sync folder. Nothing it sends is kept without the
//!     television asking first.
//!   * the **mirror** (`cast_share`) — a second librqbit HTTP API, **read only**
//!     and bound to the LAN, so the other device can pull the film over http
//!     range exactly as this one's own player does. The engine's real API stays
//!     on 127.0.0.1 where it has always been: it can add and delete torrents,
//!     and nothing outside this process has any business calling it. A film
//!     picked off this disk goes out the same door (`shared_file`).
//!
//! Both are LAN-only by construction. Nothing here traverses NAT, and there is
//! no server in the middle — the same reason there is no account (see the
//! library store).

use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use librqbit::api::Api;
use librqbit::http_api::{HttpApi, HttpApiOptions};
use librqbit_dualstack_sockets::TcpListener;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;
use tower_http::services::ServeFile;

/// The read-only engine mirror another device streams the film from.
pub const MIRROR_PORT: u16 = 3231;

/// Where a play command is posted. Both of these are ours and both are new;
/// 3030 is the engine's own API and is not exposed to anything.
pub const RECEIVER_PORT: u16 = 3232;

/// The engine's API handle, so a second HTTP server can be put in front of the
/// same session. Set when the engine comes up, and again whenever it starts over
/// — see `run_torrent_server`.
static ENGINE: Mutex<Option<Api>> = Mutex::new(None);

/// A running server's two ends: the switch that stops it, and the word back
/// that it has.
///
/// The second half is not ceremony. Dropping `stop` only *signals* the task —
/// the socket it is listening on is closed when that task next runs and drops
/// the future holding it, which is some time after this thread has carried on.
/// Both of these live on a fixed port and are stopped and started again in the
/// ordinary course of things: the receiver every time its name or its code
/// changes, the mirror on the cast after a cast that ended. A bind onto a
/// socket still in LISTEN fails — SO_REUSEADDR forgives a port in TIME_WAIT and
/// nothing else — so the stop is awaited rather than assumed, and a restart is
/// a restart rather than a coin toss that answers `Address already in use` when
/// it loses.
struct Shutdown {
	stop: oneshot::Sender<()>,
	done: oneshot::Receiver<()>
}

/// Shutdown switches, `Some` exactly while that server is running.
static MIRROR: Mutex<Option<Shutdown>> = Mutex::new(None);
static RECEIVER: Mutex<Option<Shutdown>> = Mutex::new(None);

/// The file from this disk being cast, when that is what is being cast. Set by
/// `cast_share` alone, and read by `shared_file` on every request.
static SHARED_FILE: Mutex<Option<PathBuf>> = Mutex::new(None);

/// The code the device being cast to answers to, which is also the one it has to
/// send back to be heard (see `reply`). Set by `cast_share` alone, like the file.
static SHARED_CODE: Mutex<String> = Mutex::new(String::new());

/// The page, for what the device being cast to says back. Set by `cast_share`,
/// which is the only thing that ever brings the mirror up.
static PAGE: OnceLock<AppHandle> = OnceLock::new();

/// Stop whichever server that slot holds, and wait for its port to come back.
///
/// The lock is taken and let go inside the first statement: a std mutex must not
/// be held across an await, and there is nothing to hold it for once the handle
/// is out.
async fn stop_server(slot: &Mutex<Option<Shutdown>>) {
	let running = slot.lock().ok().and_then(|mut guard| guard.take());
	if let Some(Shutdown { stop, done }) = running {
		drop(stop);
		// Err means the task is already gone, which is the same good news.
		let _ = done.await;
	}
}

/// Hands the engine's API to the two commands below. Called from the torrent
/// server's own startup, which is the only thing that has one.
///
/// A second call is the engine starting over on a VPN that came back (see
/// vpn.rs), and a mirror still up is serving a session that has stopped — so it
/// is put back up in front of this one, for the same film. The other device sees
/// a stall, not an ended cast.
pub async fn set_engine(api: Api) {
	let replaced = ENGINE.lock().ok().and_then(|mut engine| engine.replace(api));
	if replaced.is_none() || !cast_sharing() {
		return;
	}
	let file = SHARED_FILE.lock().ok().and_then(|file| file.clone());
	let code = SHARED_CODE.lock().map(|code| code.clone()).unwrap_or_default();
	// Always set by then: sharing is only ever started by `cast_share`.
	let Some(app) = PAGE.get().cloned() else {
		return;
	};
	stop_server(&MIRROR).await;
	if let Err(e) = cast_share(app, true, file.map(|path| path.to_string_lossy().into_owned()), Some(code)).await {
		eprintln!("[ventic] cast mirror did not come back after the engine restarted: {e}");
	}
}

/// The same handle, for the stream buffer (see buffer.rs).
pub fn engine() -> Option<Api> {
	ENGINE.lock().ok().and_then(|engine| engine.clone())
}

/// A play command, as it arrives and as the page receives it (minus the code).
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Play {
	/// Matched against this device's own, then blanked — the page never sees it.
	#[serde(default)]
	code: String,
	/// Always a URL: the mirror's stream or file, a debrid link, or a live channel.
	url: String,
	/// TMDB's identity for the title, so the receiver files progress under the
	/// same key its own library would have used. Empty for a bare magnet.
	#[serde(default)]
	kind: String,
	#[serde(default)]
	id: String,
	#[serde(default)]
	season: u32,
	#[serde(default)]
	episode: u32,
	/// Shown while the stream warms up, since the receiver may have no TMDB.
	#[serde(default)]
	title: String,
	/// Seconds to resume at — where the sending device had got to.
	#[serde(default)]
	position: f64,
	/// The film's video codec as the sending player names it (mpv's `av1`), or
	/// empty where it couldn't tell. Checked against `Receiving::cannot`.
	#[serde(default)]
	video: String,
	/// The subtitles the sending player had on — `CastSubtitle` in utils/cast.ts
	/// — handed to the page as they came: what they say is the two players'
	/// business. A file's whole text can ride in here, which is the one reason
	/// a play command is ever more than a few hundred bytes.
	#[serde(default)]
	subtitle: Option<serde_json::Value>,
}

/// A stop command. Carries the code and nothing else — there is only one thing
/// this device can be doing on the sender's behalf.
#[derive(Deserialize)]
pub struct Stop {
	#[serde(default)]
	code: String,
}

/// What the device being cast to says back about the film it is playing: which
/// one, and how far in. Both things it says take this shape — see `reply`.
#[derive(Clone, Debug, Deserialize, Serialize)]
struct Watching {
	/// The code that device answers to. Matched, then blanked, as on `Play`.
	#[serde(default)]
	code: String,
	#[serde(default)]
	kind: String,
	#[serde(default)]
	id: String,
	#[serde(default)]
	season: u32,
	#[serde(default)]
	episode: u32,
	#[serde(default)]
	position: f64,
	#[serde(default)]
	duration: f64,
}

/// The form a phone fills in and posts back — see `setup_page`. `kind` says
/// what the address is for, because the things worth typing over there all
/// land somewhere different over here and none of them can be told apart by
/// looking at the URL.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Setup {
	/// Matched against this device's own, then blanked — as on `Play`.
	#[serde(default)]
	code: String,
	/// `source`, `playlist`, `xtream`, `sync` or `subtitles`. Anything else is
	/// refused here rather than sent to a page that would have to refuse it anyway.
	kind: String,
	/// The address itself: an addon, an M3U link, an Xtream server, a WebDAV
	/// folder.
	url: String,
	/// Only the two kinds that have a login send these.
	#[serde(default)]
	user: String,
	#[serde(default)]
	pass: String,
	/// The `subtitles` kind sends API keys instead of an address — the longest
	/// strings anybody types into this app, and the reason it has a phone form.
	#[serde(default)]
	subsource: String,
	#[serde(default)]
	subdl: String,
}

/// What a device answers a probe with. `app` is what tells a Ventic apart from
/// whatever else on the network happens to answer on this port.
#[derive(Serialize)]
struct Identity {
	app: &'static str,
	name: String,
}

#[derive(Clone)]
struct Receiving {
	app: AppHandle,
	name: String,
	code: String,
	/// Video codecs this device has no decoder for, by mpv's names — the page
	/// works them out (`cannotDecode` in utils/cast.ts), because only it can ask
	/// Android. Empty wherever mpv is the player: it decodes anything.
	cannot: Vec<String>,
}

/// This device's address on the network the other devices are on.
///
/// Which is the one it would reach the world over, except behind a VPN: there the
/// way to the world is the tunnel, and casting looked for a television on the
/// VPN's network, and put an address in the phone's QR code that no phone could
/// open. A torrent client is the one app whose users have one up.
pub(crate) fn local_ip() -> Option<IpAddr> {
	home_ip(routed_ip(), &interfaces()).map(IpAddr::V4)
}

/// The address of the interface anything for the internet would leave by.
///
/// A UDP `connect` sends no packet — it only asks the routing table which
/// interface one *would* leave by, which is the question neither the hostname
/// nor the interface list answers on a machine with a docker bridge and two
/// NICs. The address is TEST-NET-1 and is meant to be unroutable; nothing is ever
/// sent to it.
fn routed_ip() -> Option<Ipv4Addr> {
	let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
	socket.connect("192.0.2.1:9").ok()?;
	match socket.local_addr().ok()?.ip() {
		IpAddr::V4(ip) => Some(ip),
		IpAddr::V6(_) => None
	}
}

/// An IPv4 address, the interface it is on and how many of its bits are the
/// network's.
struct Interface {
	name: String,
	ip: Ipv4Addr,
	prefix: u32
}

fn interfaces() -> Vec<Interface> {
	use network_interface::{Addr, NetworkInterface, NetworkInterfaceConfig};

	let mut found = Vec::new();
	for interface in NetworkInterface::show().unwrap_or_default() {
		for addr in &interface.addr {
			if let Addr::V4(v4) = addr {
				found.push(Interface {
					name: interface.name.to_lowercase(),
					ip: v4.ip,
					prefix: v4.netmask.map_or(32, |mask| u32::from(mask).count_ones())
				});
			}
		}
	}
	found
}

/// Names a VPN goes by, on the four systems. An address that is the whole of its
/// network says it as well, whatever the interface is called.
const TUNNELS: [&str; 11] =
	["tun", "tap", "wg", "ppp", "ipsec", "vpn", "wireguard", "nordlynx", "proton", "tailscale", "warp"];

/// And the ones that are networks with nobody but this machine on them, or a
/// phone's own way to its mast.
const VIRTUAL: [&str; 14] = [
	"docker", "br-", "bridge", "veth", "virbr", "vmnet", "vmware", "vboxnet", "virtualbox", "lxc", "podman", "rmnet",
	"ccmni", "awdl"
];

/// `routed` unless it is a tunnel's and there is a home network beside it.
fn home_ip(routed: Option<Ipv4Addr>, interfaces: &[Interface]) -> Option<Ipv4Addr> {
	let tunnel = |i: &Interface| i.prefix > 30 || TUNNELS.iter().any(|name| i.name.contains(name));
	let direct = |ip: Ipv4Addr| !interfaces.iter().any(|i| i.ip == ip && tunnel(i));
	if routed.is_some_and(direct) {
		return routed;
	}
	interfaces
		.iter()
		.find(|i| i.ip.is_private() && !tunnel(i) && !VIRTUAL.iter().any(|name| i.name.starts_with(name)))
		.map(|i| i.ip)
		.or(routed)
}

/// This device's LAN address, for the receiving screen to show and the sending
/// one to work a subnet out of.
#[tauri::command]
pub fn cast_address() -> Option<String> {
	local_ip().map(|ip| ip.to_string())
}

/// Is the mirror serving? Read by Android's foreground service through the
/// engine, and by the settings screen.
#[tauri::command]
pub fn cast_sharing() -> bool {
	MIRROR.lock().is_ok_and(|guard| guard.is_some())
}

/// Start or stop the read-only engine mirror. Returns the base URL the other
/// device should be pointed at, or None once it is stopped.
///
/// Asked for twice, it answers twice with the same URL and leaves the running
/// server alone. There is nothing a restart would change — one server, one
/// port, in front of the one session — and there is something it would break:
/// the connection the other device is streaming through. Casting a second film
/// while the first is still playing is exactly when this is asked again, and so
/// is a cast refused for a mistyped code and tried once more.
///
/// `async` first of all because a dualstack listener registers with tokio's
/// reactor as it binds and *panics* without one, and tauri runs a synchronous
/// command on the main thread, where there is no runtime. An async command is
/// run on the async runtime, which is ours. Binding out here rather than inside
/// the task is what lets a port already in use come back as an error the user
/// can read — and waiting for the last server to let go of that port is the
/// other thing only an async command can do (see `Shutdown`).
///
/// `file` is a path on this disk, when a film picked off it is what is being
/// cast — see `shared_file`. `code` is the one the device it is cast to answers
/// to, and what that device has to send back to be heard — see `reply`.
#[tauri::command]
pub async fn cast_share(app: AppHandle, enable: bool, file: Option<String>, code: Option<String>) -> Result<Option<String>, String> {
	let _ = PAGE.set(app);
	// Replaced on every call rather than only ever set, so a torrent cast after a
	// file takes the file off the network, and so does stopping.
	if let Ok(mut guard) = SHARED_FILE.lock() {
		*guard = file.filter(|path| enable && !path.is_empty()).map(PathBuf::from);
	}
	if let Ok(mut guard) = SHARED_CODE.lock() {
		*guard = code.unwrap_or_default();
	}
	if !enable {
		crate::dlna::forget();
		crate::awake::serving(false);
		stop_server(&MIRROR).await;
		return Ok(None);
	}

	let ip = local_ip().ok_or("this device has no address on a network")?;
	if cast_sharing() {
		return Ok(Some(format!("http://{ip}:{MIRROR_PORT}")));
	}

	let api = engine().ok_or("the torrent engine hasn't started yet")?;
	let addr = SocketAddr::from(([0, 0, 0, 0], MIRROR_PORT));
	// Bound here rather than inside the task so a port already taken is an error
	// the user sees, not a line in a log nobody reads.
	let listener = TcpListener::bind_tcp(addr, Default::default())
		.map_err(|e| format!("could not open port {MIRROR_PORT}: {e}"))?;

	let (tx, rx) = oneshot::channel();
	let (done_tx, done_rx) = oneshot::channel();
	tauri::async_runtime::spawn(async move {
		let server = HttpApi::new(api, Some(HttpApiOptions {
			// The whole point: this one can be read from, never written to.
			read_only: true,
			..Default::default()
		}))
		// The one door librqbit leaves for routes of our own, and it nests them
		// under `/upnp` — so the file is at `/upnp/file/…`, a name that means
		// nothing here and costs nothing either (see `castUrl` in utils/cast.ts).
		// The device being cast to talks back through the same door.
		.make_http_api_and_run(listener, Some(
			Router::new()
				.route("/file/{name}", get(shared_file))
				.route("/progress", post(progress))
				.route("/next", post(next))
				// And what a television with no Ventic on it reads instead.
				.merge(crate::dlna::routes()),
		));

		tokio::select! {
			result = server => {
				if let Err(e) = result {
					eprintln!("[ventic] cast mirror stopped: {e:#}");
				}
			}
			// The sender was dropped — `cast_share(false)`, or the app going away.
			_ = rx => {}
		}
		// The select's future is gone by here, and with it the socket. Only now
		// is the port somebody else's to take — see `Shutdown`.
		let _ = done_tx.send(());
	});

	if let Ok(mut guard) = MIRROR.lock() {
		*guard = Some(Shutdown { stop: tx, done: done_rx });
	}
	crate::awake::serving(true);
	Ok(Some(format!("http://{ip}:{MIRROR_PORT}")))
}

/// The file being cast from this disk, if one is, with the range requests a
/// player seeks by. The request names no path — `{name}` is only there for the
/// other device's player to read an extension off — so what the network can
/// reach is the one file `cast_share` was handed, and only while it is cast.
pub(crate) async fn shared_file(request: Request) -> Response {
	let Some(path) = SHARED_FILE.lock().ok().and_then(|guard| guard.clone()) else {
		return StatusCode::NOT_FOUND.into_response();
	};
	match ServeFile::new(path).try_call(request).await {
		Ok(response) => response.into_response(),
		Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
	}
}

/// How far into the film the device being cast to has got. This device's library
/// is the one the next episode is picked from, so it has to know what was
/// watched over there — not only what was handed over.
async fn progress(Json(watching): Json<Watching>) -> StatusCode {
	reply("cast://progress", watching)
}

/// The other device's Next button. The episode it names is fetched here, the
/// way one picked on this screen would be, and cast to it: the screen with the
/// remote in front of it is not the one with the film on its disk.
async fn next(Json(watching): Json<Watching>) -> StatusCode {
	reply("cast://next", watching)
}

/// What the device being cast to says back, checked against the code that
/// device answers to and handed to the page without it. The mirror is open to
/// the whole network and these are the only routes on it that act rather than
/// read — `next` starts a download — so an empty code is the one way past, as
/// on the receiver.
fn reply(event: &str, mut watching: Watching) -> StatusCode {
	let Ok(code) = SHARED_CODE.lock().map(|code| code.clone()) else {
		return StatusCode::INTERNAL_SERVER_ERROR;
	};
	if !code.is_empty() && watching.code != code {
		return StatusCode::FORBIDDEN;
	}
	watching.code = String::new();

	match PAGE.get().map(|app| app.emit(event, watching)) {
		Some(Ok(())) => StatusCode::OK,
		_ => StatusCode::INTERNAL_SERVER_ERROR,
	}
}

/// Start or stop answering play commands. `name` is what the sending device
/// lists this one as; `code` is the pairing code shown on this screen — empty
/// means this device answers to anything on its own network, which the settings
/// screen makes somebody ask for and never falls into on its own (see
/// `castAsk`). It is the LAN either way: nothing here is reachable from outside
/// it, and the mirror it guards is read-only. `cannot` is the codecs a film is
/// turned away for — see `play`.
///
/// `async` for the reason `cast_share` is, plus one of its own: the settings it
/// captures are the name and the code, so changing either restarts the listener
/// — which means this rebinds its port far more often than the mirror does, and
/// has to wait for the last one to let go of it first (see `Shutdown`).
#[tauri::command]
pub async fn cast_receive(
	app: AppHandle,
	enable: bool,
	name: String,
	code: String,
	cannot: Vec<String>,
) -> Result<(), String> {
	stop_server(&RECEIVER).await;
	if !enable {
		return Ok(());
	}

	let state = Receiving { app, name, code, cannot };
	let addr = SocketAddr::from(([0, 0, 0, 0], RECEIVER_PORT));
	// Bound out here rather than inside the task so a port already taken is an
	// error the page can act on, not a line in a log nobody reads.
	let listener = tokio::net::TcpListener::bind(addr)
		.await
		.map_err(|e| format!("could not open port {RECEIVER_PORT}: {e}"))?;

	let (tx, rx) = oneshot::channel();
	let (done_tx, done_rx) = oneshot::channel();
	tauri::async_runtime::spawn(async move {
		let router = Router::new()
			.route("/", get(setup_page))
			.route("/ventic", get(identity))
			.route("/ventic/play", post(play))
			.route("/ventic/stop", post(stop))
			.route("/ventic/setup", post(setup))
			.with_state(state);

		tokio::select! {
			result = axum::serve(listener, router) => {
				if let Err(e) = result {
					eprintln!("[ventic] cast receiver stopped: {e:#}");
				}
			}
			_ = rx => {}
		}
		let _ = done_tx.send(());
	});

	if let Ok(mut guard) = RECEIVER.lock() {
		*guard = Some(Shutdown { stop: tx, done: done_rx });
	}
	Ok(())
}

/// Answers a probe. Deliberately says nothing but the name: this is reachable
/// by anything on the network, and the code is what gates the part that acts.
async fn identity(State(state): State<Receiving>) -> Json<Identity> {
	Json(Identity { app: "ventic", name: state.name })
}

/// `host:port` out of an http(s) URL — enough to open a socket to, which is all
/// the probe below needs, and not worth a URL parser for.
fn authority(url: &str) -> Option<String> {
	let rest = url.split_once("://")?.1;
	let host = rest.split(['/', '?', '#']).next().filter(|h| !h.is_empty())?;
	// An IPv6 literal is bracketed, so its own colons aren't a port.
	let ported = if host.starts_with('[') { host.contains("]:") } else { host.contains(':') };
	Some(if ported {
		host.to_string()
	} else {
		format!("{host}:{}", if url.starts_with("https") { 443 } else { 80 })
	})
}

/// Can this device actually open a connection to where the film is served?
///
/// The one failure the sending device cannot see for itself: 3231 is *inbound*
/// there, and a desktop firewall drops the request without a word — a TCP
/// connect is exactly what such a rule blocks, so exactly what tests it. Asked
/// here, while the sender is still waiting on this POST, so the complaint
/// arrives on the screen belonging to the machine that has the firewall rather
/// than on a television across the room (see `sendPlay` in utils/cast.ts).
async fn reachable(url: &str) -> bool {
	let Some(authority) = authority(url) else {
		return true; // nothing to test — let the player report what it finds
	};
	matches!(
		tokio::time::timeout(std::time::Duration::from_secs(3), tokio::net::TcpStream::connect(authority)).await,
		Ok(Ok(_))
	)
}

async fn play(State(state): State<Receiving>, Json(mut command): Json<Play>) -> StatusCode {
	// A four-digit code read off a television and typed on a phone, over a
	// network the sender is already on: what matters is that a wrong one is
	// refused, not how long refusing it took. A device with no code set has been
	// told to ask for none — see `cast_receive`.
	if !state.code.is_empty() && command.code != state.code {
		return StatusCode::FORBIDDEN;
	}
	command.code = String::new();

	// Refuse a film this device has no decoder for, which would otherwise play
	// as sound over a black screen — measured with an AV1 release on a TV with
	// no AV1 decoder of any kind. Never an empty `video`: `cannot` names codecs.
	if state.cannot.contains(&command.video) {
		return StatusCode::UNSUPPORTED_MEDIA_TYPE;
	}

	// Refuse a film this device can't fetch, rather than showing a spinner and
	// then blaming the link. Checked before the page is sent anywhere, so the
	// sending device is still on screen to be told.
	if !reachable(&command.url).await {
		return StatusCode::BAD_GATEWAY;
	}

	// A device that takes casts is often one nobody is sitting at, with Ventic in
	// the tray — and a film sent to it has to be seen, not only heard.
	#[cfg(desktop)]
	crate::show_window(&state.app);
	match state.app.emit("cast://play", command) {
		Ok(()) => StatusCode::OK,
		Err(e) => {
			eprintln!("[ventic] cast command could not reach the page: {e:#}");
			StatusCode::INTERNAL_SERVER_ERROR
		}
	}
}

/// "I'm taking it back" — the other end pressing Stop.
///
/// Its own route rather than a flag on `play`: what the sending device wants is
/// for this screen to stop, and it has no film to name. The mirror it was being
/// served from goes down a moment later, so a receiver that never heard this
/// would carry on until its buffer ran dry and then blame the network.
async fn stop(State(state): State<Receiving>, Json(command): Json<Stop>) -> StatusCode {
	if !state.code.is_empty() && command.code != state.code {
		return StatusCode::FORBIDDEN;
	}
	match state.app.emit("cast://stop", ()) {
		Ok(()) => StatusCode::OK,
		Err(e) => {
			eprintln!("[ventic] cast stop could not reach the page: {e:#}");
			StatusCode::INTERNAL_SERVER_ERROR
		}
	}
}

/// The form a phone types into, served to whatever opens this port in a
/// browser.
///
/// One file with its own CSS and script inside it, and not a line of the app:
/// the phone that scans the code has this device and nothing else to fetch
/// from, which rules out a bundle, a font and every CDN. It is served to
/// anyone who asks, like the identity above — what it can *do* is the code's
/// to guard, and the television asks before it adds anything either way.
///
/// ponytail: English only. The page is four labels and a button, and reaching
/// the app's catalogs from here would mean handing 72 languages to a server
/// that starts before any page has loaded.
async fn setup_page() -> Html<&'static str> {
	Html(include_str!("cast_setup.html"))
}

/// Something typed on a phone. Checked, then handed to the page, which asks
/// before it keeps any of it — a device on the Wi-Fi may no more change what
/// this app searches than a web page may (see plugins/deeplink.client.ts).
async fn setup(State(state): State<Receiving>, Json(mut form): Json<Setup>) -> StatusCode {
	if !state.code.is_empty() && form.code != state.code {
		return StatusCode::FORBIDDEN;
	}
	form.code = String::new();

	// The phone is told it was refused, so the person holding it can fix what
	// they typed rather than looking at a television that never reacted.
	let keys = form.kind == "subtitles" && !(form.subsource.trim().is_empty() && form.subdl.trim().is_empty());
	if !keys && (form.url.trim().is_empty() || !matches!(form.kind.as_str(), "source" | "playlist" | "xtream" | "sync")) {
		return StatusCode::BAD_REQUEST;
	}

	match state.app.emit("cast://setup", form) {
		Ok(()) => StatusCode::OK,
		Err(e) => {
			eprintln!("[ventic] what the phone typed could not reach the page: {e:#}");
			StatusCode::INTERNAL_SERVER_ERROR
		}
	}
}

/// Whether a binary is installed, without asking `PATH` — a desktop app is
/// launched from a session whose `PATH` often has no `/usr/sbin` on it, which is
/// exactly where the answer lives.
#[cfg(target_os = "linux")]
fn installed(binary: &str) -> bool {
	["/usr/bin", "/usr/sbin", "/bin", "/sbin", "/usr/local/bin", "/usr/local/sbin"]
		.iter()
		.any(|dir| std::path::Path::new(dir).join(binary).exists())
}

/// The command that opens the mirror port on this machine, ready to paste.
///
/// Linux only, and that is not an oversight: Windows and macOS put a dialog up
/// the first time the port is bound, and Android has no firewall to be caught
/// by. Linux is the one platform that drops the connection with nothing said
/// anywhere, so it is the one that needs the sentence — and a firewall rule
/// nobody can remember the syntax of is a rule nobody adds.
///
/// Scoped to this device's own subnet on purpose. The mirror is read-only, but
/// it still lists and serves the whole library to whatever can reach it, and
/// that has no business being wider than the network the television is on.
#[tauri::command]
pub fn cast_firewall_hint() -> Option<String> {
	#[cfg(target_os = "linux")]
	{
		let IpAddr::V4(ip) = local_ip()? else {
			return None;
		};
		let [a, b, c, _] = ip.octets();
		let subnet = format!("{a}.{b}.{c}.0/24");

		// ufw unless the box is plainly a firewalld one: ufw is what the
		// distributions most of these installs are on ship, and `firewall-cmd`
		// sits in /usr/bin where it can actually be seen.
		Some(if installed("firewall-cmd") {
			format!(
				"sudo firewall-cmd --permanent --add-rich-rule='rule family=ipv4 source address={subnet} port port={MIRROR_PORT} protocol=tcp accept' && sudo firewall-cmd --reload"
			)
		} else {
			format!("sudo ufw allow from {subnet} to any port {MIRROR_PORT} proto tcp")
		})
	}
	#[cfg(not(target_os = "linux"))]
	None
}

#[cfg(test)]
mod tests {
	use std::sync::Mutex;

	use tokio::sync::oneshot;

	use super::{authority, reachable, stop_server, Shutdown};

	/// A server on a port, held the way the two real ones are.
	///
	/// `async move` matters and is not decoration: it puts the listener inside
	/// the future the select is racing, so the socket goes when that future is
	/// dropped — at the end of the select, *before* the word back. Owned by the
	/// task instead, as both real servers would be if they didn't hand theirs to
	/// `axum::serve` and `make_http_api_and_run`, it outlives the word by
	/// however long the task takes to unwind, and the next bind is a coin toss.
	fn hold(slot: &Mutex<Option<Shutdown>>, listener: tokio::net::TcpListener) {
		let (stop, rx) = oneshot::channel();
		let (done_tx, done) = oneshot::channel();
		tokio::spawn(async move {
			tokio::select! {
				_ = async move { loop { let _ = listener.accept().await; } } => {}
				_ = rx => {}
			}
			let _ = done_tx.send(());
		});
		*slot.lock().unwrap() = Some(Shutdown { stop, done });
	}

	/// The restart both servers do — the receiver on every change of name or
	/// code, the mirror on the cast after a cast that ended. Dropping the switch
	/// only *signals* the task; the socket goes when that task is next polled,
	/// which is after this thread has already tried to bind the same fixed port
	/// again. Get this wrong and a cast answers `Address already in use`, and
	/// turning receiving on switches itself straight back off.
	#[test]
	fn restarting_frees_the_port() {
		let rt = tokio::runtime::Runtime::new().unwrap();
		rt.block_on(async {
			let slot: Mutex<Option<Shutdown>> = Mutex::new(None);

			// Whatever the OS hands out — the point is that it is the *same*
			// port every time round, exactly as MIRROR_PORT and RECEIVER_PORT are.
			let first = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
			let port = first.local_addr().unwrap().port();
			hold(&slot, first);

			for turn in 1..=5 {
				stop_server(&slot).await;
				let again = tokio::net::TcpListener::bind(("127.0.0.1", port))
					.await
					.unwrap_or_else(|e| panic!("restart {turn} could not take the port back: {e}"));
				hold(&slot, again);
			}
			stop_server(&slot).await;
		});
	}

	/// What the mirror mints, what a debrid link looks like, and the two shapes
	/// a hand-typed address arrives in.
	#[test]
	fn authorities() {
		assert_eq!(authority("http://192.168.0.191:3231/torrents/13/stream/6").as_deref(), Some("192.168.0.191:3231"));
		assert_eq!(authority("https://host.example/film.mkv?token=x").as_deref(), Some("host.example:443"));
		assert_eq!(authority("http://host.example/film.mkv").as_deref(), Some("host.example:80"));
		// An IPv6 literal's own colons are not a port.
		assert_eq!(authority("http://[fe80::1]/x").as_deref(), Some("[fe80::1]:80"));
		assert_eq!(authority("http://[fe80::1]:3231/x").as_deref(), Some("[fe80::1]:3231"));
		// Nothing to open a socket to: probing is skipped, not failed.
		assert_eq!(authority("/home/tilko/film.mkv"), None);
		assert_eq!(authority("http:///x"), None);
	}

	/// Which address the other devices know this one by. The interfaces are what
	/// each system has with a VPN up and Docker installed, in the order they come.
	#[test]
	fn home_address() {
		use std::net::Ipv4Addr;

		use super::{home_ip, Interface};

		let list = |all: &[(&str, [u8; 4], u32)]| -> Vec<Interface> {
			all.iter().map(|(name, ip, prefix)| Interface { name: name.to_lowercase(), ip: Ipv4Addr::from(*ip), prefix: *prefix }).collect()
		};
		let home = |routed: Option<[u8; 4]>, all: &[(&str, [u8; 4], u32)]| home_ip(routed.map(Ipv4Addr::from), &list(all)).map(|ip| ip.octets());

		// No VPN: the routing table is right, whatever else is on the list.
		let linux = [("docker0", [172, 17, 0, 1], 16), ("wlan0", [192, 168, 1, 5], 24), ("enp3s0", [192, 168, 1, 6], 24)];
		assert_eq!(home(Some([192, 168, 1, 6]), &linux), Some([192, 168, 1, 6]));

		let vpn = [&[("lo", [127, 0, 0, 1], 8), ("wg0", [10, 2, 0, 2], 32)][..], &linux[..]].concat();
		assert_eq!(home(Some([10, 2, 0, 2]), &vpn), Some([192, 168, 1, 5]));
		// OpenVPN's has a network of its own, and only the name to tell it by.
		assert_eq!(home(Some([10, 8, 0, 6]), &[("tun0", [10, 8, 0, 6], 24), ("eth0", [10, 0, 0, 4], 24)]), Some([10, 0, 0, 4]));
		assert_eq!(home(Some([10, 2, 0, 2]), &[("ProtonVPN", [10, 2, 0, 2], 32), ("vEthernet (WSL)", [172, 20, 0, 1], 20), ("Wi-Fi", [192, 168, 0, 9], 24)]), Some([192, 168, 0, 9]));

		// A tunnel and nothing else: a phone out of the house. Better than nothing.
		assert_eq!(home(Some([10, 2, 0, 2]), &[("tun0", [10, 2, 0, 2], 32), ("rmnet_data0", [10, 44, 1, 2], 29)]), Some([10, 2, 0, 2]));
		// And a network with no way out of it, where there is no route to ask about.
		assert_eq!(home(None, &linux), Some([192, 168, 1, 5]));
		assert_eq!(home(None, &[]), None);
	}

	/// The hint is pasted into a terminal, so it has to be a command. Loose on
	/// purpose — what it says depends on the machine it is read off.
	#[test]
	#[cfg(target_os = "linux")]
	fn firewall_hint() {
		// None is legitimate: a machine with no address on any network.
		if let Some(hint) = super::cast_firewall_hint() {
			println!("firewall hint: {hint}");
			assert!(hint.starts_with("sudo "), "has to be runnable as written");
			assert!(hint.contains(&super::MIRROR_PORT.to_string()), "names the port that is blocked");
			assert!(hint.contains("/24"), "scoped to this device's own subnet, not the whole world");
		}
	}

	/// A dropped connection has to read as unreachable and a live one as fine —
	/// get this backwards and casting either never works or never warns.
	/// What a player seeks with: a Range comes back as 206 and exactly those
	/// bytes. And with nothing being cast, the route hands out nothing at all.
	#[test]
	fn shared_file_serves_ranges() {
		use axum::body::{to_bytes, Body};
		use axum::http::Request;

		let path = std::env::temp_dir().join(format!("ventic-cast-{}.mkv", std::process::id()));
		std::fs::write(&path, b"abcdefgh").unwrap();
		let rt = tokio::runtime::Runtime::new().unwrap();
		let get = |range: &str| Request::builder().header("range", range).body(Body::empty()).unwrap();

		*super::SHARED_FILE.lock().unwrap() = None;
		assert_eq!(rt.block_on(super::shared_file(get("bytes=0-0"))).status(), 404, "nothing cast, nothing served");

		*super::SHARED_FILE.lock().unwrap() = Some(path.clone());
		let response = rt.block_on(super::shared_file(get("bytes=2-4")));
		assert_eq!(response.status(), 206);
		assert_eq!(&rt.block_on(to_bytes(response.into_body(), usize::MAX)).unwrap()[..], b"cde");

		*super::SHARED_FILE.lock().unwrap() = None;
		let _ = std::fs::remove_file(path);
	}

	#[test]
	fn reachability() {
		let rt = tokio::runtime::Runtime::new().unwrap();
		let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
		let port = listener.local_addr().unwrap().port();
		assert!(rt.block_on(reachable(&format!("http://127.0.0.1:{port}/torrents/1/stream/0"))));

		// The same address with nobody on it. (A closed port refuses rather than
		// dropping, which is the fast half of what a firewall does slowly.)
		drop(listener);
		assert!(!rt.block_on(reachable(&format!("http://127.0.0.1:{port}/torrents/1/stream/0"))));

		// Not a URL: nothing to test, and not a reason to refuse the film.
		assert!(rt.block_on(reachable("/home/tilko/film.mkv")));
	}
}
