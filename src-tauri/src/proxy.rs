//! Sending torrents through a SOCKS5 proxy, and nothing of them round it.
//!
//! librqbit's own proxy setting carries what is TCP: peers and HTTP trackers.
//! The rest would still leave from this machine's own address — the DHT, UDP
//! trackers, a peer port forwarded on the router, the local network's discovery
//! — and one announce is all it takes to undo what a proxy is for. So with one
//! set ([`apply`]) the first and the last two are off, and UDP trackers are
//! asked over HTTP instead, which is a line in the vendored engine (`over_http`).
//! With the proxy gone there is no way out at all, and no way back to a direct
//! connection: librqbit has one way to reach a peer once it has a proxy.
//!
//! The price is fewer peers — nobody can connect in, and a tracker that speaks
//! only UDP is never asked — which the settings page says.
//!
//! It works together with vpn.rs: the proxy is reached through the interface the
//! engine is tied to, which is how a VPN's own proxy inside the tunnel is used.
//! One on this machine is reached whatever that is, since loopback leaves it by
//! nothing.
//!
//! A file in the app's data folder for the reason vpn.rs gives, and one more: it
//! holds a password, which no backup or sync should carry.

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use librqbit::{ConnectionOptions, SessionOptions};
use librqbit_dualstack_sockets::{tcp_connect, BindDevice, ConnectOpts};
use tauri::{Manager, Url};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// `socks5://[user:password@]host:port`, as [`parse`] leaves it.
static PROXY: Mutex<Option<String>> = Mutex::new(None);

/// What a setting that can't be read back becomes: a proxy nobody answers at.
/// Going without one instead would be the leak, from an app that said it had one.
const NOWHERE: &str = "socks5://127.0.0.1:1";

const EVERY: Duration = Duration::from_secs(1);

fn file(app: &tauri::AppHandle) -> Option<PathBuf> {
	app.path().app_data_dir().ok().map(|dir| dir.join("engine-proxy"))
}

/// The page's three fields, or a whole URL pasted into the first.
#[derive(Clone, Default, serde::Deserialize, serde::Serialize)]
pub struct Fields {
	address: String,
	username: String,
	password: String,
}

/// One URL out of what was typed. The error is a word for the page to translate.
fn parse(fields: &Fields) -> Result<String, String> {
	let address = fields.address.trim();
	let text = match address.split_once("://") {
		Some(("socks5" | "socks5h", rest)) => format!("socks5://{rest}"),
		Some(_) => return Err("scheme".into()),
		None => format!("socks5://{address}"),
	};
	let mut url = Url::parse(&text).map_err(|_| "address")?;
	if url.host_str().is_none_or(str::is_empty) || !matches!(url.path(), "" | "/") {
		return Err("address".into());
	}
	if url.port().is_none() {
		url.set_port(Some(1080)).map_err(|()| "address")?;
	}
	let username = fields.username.trim();
	if !username.is_empty() || !fields.password.is_empty() {
		// The crate encodes all a login can't hold except the % that says so.
		let encoded = |text: &str| text.replace('%', "%25");
		url.set_username(&encoded(username)).map_err(|()| "address")?;
		url.set_password(Some(&encoded(&fields.password))).map_err(|()| "address")?;
	}
	// SOCKS5 has no login of one half, and librqbit reads one as no login at all.
	if url.username().is_empty() != url.password().is_none_or(str::is_empty) {
		return Err("login".into());
	}
	url.set_path("");
	Ok(url.to_string())
}

/// The other way, for the page to show what is set.
fn fields(url: &str) -> Fields {
	let Ok(url) = Url::parse(url) else { return Fields::default() };
	Fields {
		address: format!("{}:{}", url.host_str().unwrap_or_default(), url.port().unwrap_or(1080)),
		username: decode(url.username()),
		password: decode(url.password().unwrap_or_default()),
	}
}

/// The URL crate encodes a login and has no way to ask for it back. A query does.
fn decode(text: &str) -> String {
	Url::parse(&format!("a:?{}", text.replace('+', "%2B")))
		.ok()
		.and_then(|url| url.query_pairs().next().map(|(key, _)| key.into_owned()))
		.unwrap_or_default()
}

/// Read the setting back. Before the engine first starts, or it starts without.
pub fn load(app: &tauri::AppHandle) {
	let Some(path) = file(app) else { return };
	let proxy = match std::fs::read_to_string(path) {
		Ok(url) => Some(parse(&Fields { address: url, ..Default::default() }).unwrap_or(NOWHERE.into())),
		Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
		Err(_) => Some(NOWHERE.into()),
	};
	if let Ok(mut current) = PROXY.lock() {
		*current = proxy;
	}
}

pub fn current() -> Option<String> {
	PROXY.lock().ok().and_then(|proxy| proxy.clone())
}

/// Resolves once the engine has to start again with another proxy, or none.
pub async fn changed(started: &Option<String>) {
	while current() == *started {
		tokio::time::sleep(EVERY).await;
	}
}

/// Put a session behind `proxy`: see the module comment for what has to go.
pub fn apply(options: &mut SessionOptions, proxy: Option<&str>) {
	let Some(proxy) = proxy else { return };
	options.dht = None;
	options.listen = None;
	options.disable_local_service_discovery = true;
	options.connect = Some(ConnectionOptions { proxy_url: Some(proxy.to_owned()), ..Default::default() });
}

/// What is set, for the settings page.
#[tauri::command]
pub fn engine_proxy() -> Option<Fields> {
	current().map(|url| fields(&url))
}

/// Set it, or with `None` go back to a direct connection. The engine starts
/// again within [`EVERY`]. On disk before it takes effect, as vpn.rs does it.
#[tauri::command]
pub fn set_engine_proxy(app: tauri::AppHandle, proxy: Option<Fields>) -> Result<(), String> {
	let url = proxy.as_ref().map(parse).transpose()?;
	let path = file(&app).ok_or("this app has no data folder to remember that in")?;
	match &url {
		Some(url) => path.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|_| write(&path, url)),
		None => std::fs::remove_file(&path).or_else(|e| match e.kind() {
			std::io::ErrorKind::NotFound => Ok(()),
			_ => Err(e),
		}),
	}
	.map_err(|e| e.to_string())?;
	*PROXY.lock().map_err(|e| e.to_string())? = url;
	Ok(())
}

/// A password is in it, so nobody else on this machine gets to read it.
fn write(path: &std::path::Path, text: &str) -> std::io::Result<()> {
	use std::io::Write;
	let mut options = std::fs::OpenOptions::new();
	options.write(true).create(true).truncate(true);
	#[cfg(unix)]
	std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
	options.open(path)?.write_all(text.as_bytes())
}

/// Does the proxy answer, and does it take the login? Without this a typo looks
/// like a torrent nobody has. Nothing past the proxy is asked for.
///
/// Errors are words for the page: `unreachable`, `socks` for something else
/// listening there, `login`.
#[tauri::command]
pub async fn check_engine_proxy() -> Result<(), String> {
	let Some(url) = current() else { return Ok(()) };
	let device = crate::vpn::current().device_name();
	tokio::time::timeout(Duration::from_secs(10), greet(&url, device)).await.unwrap_or(Err("unreachable")).map_err(Into::into)
}

async fn greet(url: &str, device: Option<String>) -> Result<(), &'static str> {
	let url = Url::parse(url).map_err(|_| "unreachable")?;
	let (host, port) = (url.host_str().unwrap_or_default().trim_matches(['[', ']']), url.port().unwrap_or(1080));
	let mut stream = None;
	for addr in tokio::net::lookup_host((host, port)).await.map_err(|_| "unreachable")? {
		let device = match &device {
			Some(name) if !addr.ip().is_loopback() => Some(BindDevice::new_from_name(name).map_err(|_| "unreachable")?),
			_ => None,
		};
		if let Ok(s) = tcp_connect(addr, ConnectOpts { source_port: None, bind_device: device.as_ref() }).await {
			stream = Some(s);
			break;
		}
	}
	let mut stream = stream.ok_or("unreachable")?;

	// RFC 1928, then RFC 1929 where there is a login: the ways in we offer, and
	// the one the proxy picked.
	let login = (!url.username().is_empty()).then(|| (decode(url.username()), decode(url.password().unwrap_or_default())));
	let offer: &[u8] = if login.is_some() { &[5, 2, 0, 2] } else { &[5, 1, 0] };
	let mut answer = [0u8; 2];
	stream.write_all(offer).await.map_err(|_| "socks")?;
	stream.read_exact(&mut answer).await.map_err(|_| "socks")?;
	match (answer, login) {
		([5, 0], _) => Ok(()),
		([5, 2], Some((user, password))) => {
			let mut ask = vec![1];
			for part in [user.as_bytes(), password.as_bytes()] {
				ask.push(u8::try_from(part.len()).map_err(|_| "login")?);
				ask.extend_from_slice(part);
			}
			stream.write_all(&ask).await.map_err(|_| "login")?;
			stream.read_exact(&mut answer).await.map_err(|_| "login")?;
			if answer[1] == 0 { Ok(()) } else { Err("login") }
		}
		([5, _], _) => Err("login"),
		_ => Err("socks"),
	}
}

#[cfg(test)]
mod tests {
	use std::net::{Ipv4Addr, SocketAddr};
	use std::sync::Arc;

	use librqbit::dht::DhtPersistenceConfig;
	use librqbit::spawn_utils::BlockingSpawner;
	use librqbit::{create_torrent, AddTorrent, AddTorrentOptions, CreateTorrentOptions, DhtSessionConfig, ListenerOptions, Session};
	use tokio::net::{TcpListener, TcpStream, UdpSocket};
	use tokio::time::timeout;

	use super::*;

	fn typed(address: &str, username: &str, password: &str) -> Result<String, String> {
		parse(&Fields { address: address.into(), username: username.into(), password: password.into() })
	}

	#[test]
	fn reads_what_is_typed() {
		assert_eq!(typed(" proxy.example:9050 ", "", "").unwrap(), "socks5://proxy.example:9050");
		assert_eq!(typed("10.64.0.1", "", "").unwrap(), "socks5://10.64.0.1:1080", "1080 is the port nobody writes");
		assert_eq!(typed("socks5h://a:b@proxy.example:1/", "", "").unwrap(), "socks5://a:b@proxy.example:1");
		assert_eq!(typed("[::1]:1080", "", "").unwrap(), "socks5://[::1]:1080");
		for (address, user, password, why) in [
			("", "", "", "address"),
			("proxy.example:99999", "", "", "address"),
			("proxy.example/path", "", "", "address"),
			("http://proxy.example:8080", "", "", "scheme"),
			("proxy.example", "me", "", "login"),
			("proxy.example", "", "secret", "login"),
		] {
			assert_eq!(typed(address, user, password), Err(why.into()), "{address:?} {user:?} {password:?}");
		}
		// A login with everything in it a URL has a use for, there and back.
		let shown = fields(&typed("proxy.example", "me@home", "p@ss:/+ %41č").unwrap());
		assert_eq!((shown.address.as_str(), shown.username.as_str(), shown.password.as_str()), ("proxy.example:1080", "me@home", "p@ss:/+ %41č"));
	}

	fn scratch(name: &str) -> PathBuf {
		let dir = std::env::temp_dir().join(format!("ventic-proxy-{name}-{}", std::process::id()));
		let _ = std::fs::remove_dir_all(&dir);
		std::fs::create_dir_all(&dir).unwrap();
		dir
	}

	/// A SOCKS5 proxy on loopback, and everything it was asked to reach — a name
	/// as a name, which is what tells a lookup done here from one left to it.
	async fn proxy(login: Option<(&'static str, &'static str)>) -> (SocketAddr, Arc<Mutex<Vec<String>>>) {
		let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
		let addr = listener.local_addr().unwrap();
		let asked = Arc::new(Mutex::new(Vec::new()));
		let log = asked.clone();
		tokio::spawn(async move {
			while let Ok((client, _)) = listener.accept().await {
				tokio::spawn(relay(client, login, log.clone()));
			}
		});
		(addr, asked)
	}

	async fn relay(mut client: TcpStream, login: Option<(&str, &str)>, log: Arc<Mutex<Vec<String>>>) -> std::io::Result<()> {
		let mut head = [0u8; 2];
		client.read_exact(&mut head).await?;
		let mut ways = vec![0u8; head[1] as usize];
		client.read_exact(&mut ways).await?;
		let way = if login.is_some() { 2 } else { 0 };
		client.write_all(&[5, if ways.contains(&way) { way } else { 0xff }]).await?;
		if let Some((user, password)) = login {
			let mut got = Vec::new();
			client.read_u8().await?;
			for _ in 0..2 {
				let mut part = vec![0u8; client.read_u8().await? as usize];
				client.read_exact(&mut part).await?;
				got.push(String::from_utf8(part).unwrap());
			}
			let right = got == [user, password];
			client.write_all(&[1, u8::from(!right)]).await?;
			if !right {
				return Ok(());
			}
		}
		let mut ask = [0u8; 4];
		client.read_exact(&mut ask).await?;
		let host = match ask[3] {
			1 => Ipv4Addr::from(client.read_u32().await?).to_string(),
			3 => {
				let mut name = vec![0u8; client.read_u8().await? as usize];
				client.read_exact(&mut name).await?;
				String::from_utf8(name).unwrap()
			}
			_ => return Ok(()),
		};
		let port = client.read_u16().await?;
		log.lock().unwrap().push(format!("{host}:{port}"));
		let mut target = TcpStream::connect((host.as_str(), port)).await?;
		client.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
		tokio::io::copy_bidirectional(&mut client, &mut target).await?;
		Ok(())
	}

	/// The point of the setting, end to end: a film fetched by an engine that was
	/// given every way round the proxy there is, off a peer it can only have heard
	/// of from a tracker that is written down as UDP. Nothing may arrive except
	/// through the proxy — and with the proxy gone, nothing at all.
	#[tokio::test(flavor = "multi_thread")]
	async fn nothing_goes_round_it() {
		let seed_dir = scratch("seed");
		std::fs::write(seed_dir.join("film.mkv"), vec![7u8; 1 << 20]).unwrap();
		let torrent = create_torrent(&seed_dir.join("film.mkv"), CreateTorrentOptions::default(), &BlockingSpawner::new(1))
			.await
			.unwrap()
			.as_bytes()
			.unwrap();
		let seeder = Session::new_with_opts(
			seed_dir.clone(),
			SessionOptions {
				dht: None,
				disable_local_service_discovery: true,
				listen: Some(ListenerOptions { listen_addr: (Ipv4Addr::LOCALHOST, 0).into(), ..Default::default() }),
				..Default::default()
			},
		)
		.await
		.unwrap();
		seeder
			.add_torrent(
				AddTorrent::from_bytes(torrent.clone()),
				Some(AddTorrentOptions { output_folder: Some(seed_dir.to_string_lossy().into_owned()), overwrite: true, ..Default::default() }),
			)
			.await
			.unwrap()
			.into_handle()
			.unwrap()
			.wait_until_completed()
			.await
			.unwrap();
		let peer = seeder.listen_addr().unwrap();

		// A tracker on one port in both languages, as tracker software runs them.
		// Over HTTP it names the seeder; over UDP it is only here to be asked.
		let http = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
		let tracker = http.local_addr().unwrap();
		let udp = Arc::new(UdpSocket::bind(tracker).await.unwrap());
		let leaked = Arc::new(Mutex::new(0));
		let (socket, count) = (udp.clone(), leaked.clone());
		tokio::spawn(async move {
			while socket.recv_from(&mut [0u8; 2048]).await.is_ok() {
				*count.lock().unwrap() += 1;
			}
		});
		tokio::spawn(async move {
			while let Ok((mut client, _)) = http.accept().await {
				let mut request = [0u8; 4096];
				let _ = client.read(&mut request).await;
				let mut body = b"d8:intervali60e5:peers6:".to_vec();
				body.extend(Ipv4Addr::LOCALHOST.octets());
				body.extend(peer.port().to_be_bytes());
				body.push(b'e');
				let head = format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
				let _ = client.write_all(head.as_bytes()).await;
				let _ = client.write_all(&body).await;
			}
		});

		let fetch = |through: String, name: &'static str, peers: Vec<SocketAddr>| {
			let torrent = torrent.clone();
			async move {
				let dir = scratch(name);
				let mut options = SessionOptions {
					// Both would be heard by the socket above, or by the network.
					dht: Some(DhtSessionConfig {
						port: Some(0),
						bootstrap_addrs: Some(vec![tracker.to_string()]),
						persistence: Some(DhtPersistenceConfig { config_filename: Some(dir.join("dht.json")), ..Default::default() }),
					}),
					listen: Some(ListenerOptions { listen_addr: (Ipv4Addr::LOCALHOST, 0).into(), ..Default::default() }),
					..Default::default()
				};
				apply(&mut options, Some(&through));
				let leecher = Session::new_with_opts(dir.clone(), options).await.expect("an engine behind a proxy starts");
				assert!(leecher.listen_addr().is_none(), "no port for a peer to come in by");
				let handle = leecher
					.add_torrent(
						AddTorrent::from_bytes(torrent),
						Some(AddTorrentOptions {
							trackers: Some(vec![format!("udp://localhost:{}/announce", tracker.port())]),
							initial_peers: Some(peers),
							output_folder: Some(dir.to_string_lossy().into_owned()),
							overwrite: true,
							..Default::default()
						}),
					)
					.await
					.unwrap()
					.into_handle()
					.unwrap();
				let done = timeout(Duration::from_secs(5), handle.wait_until_completed()).await.is_ok();
				leecher.stop().await;
				let _ = std::fs::remove_dir_all(dir);
				done
			}
		};

		let (open, asked) = proxy(None).await;
		assert!(fetch(format!("socks5://{open}"), "open", vec![]).await, "the film comes through the proxy");
		let seen = std::mem::take(&mut *asked.lock().unwrap());
		assert!(seen.contains(&format!("localhost:{}", tracker.port())), "the tracker is asked there, by a name nobody here looked up: {seen:?}");
		assert!(seen.contains(&peer.to_string()), "and so is the peer: {seen:?}");

		let (locked, asked) = proxy(Some(("me@home", "p@ss:1"))).await;
		let login = typed(&locked.to_string(), "me@home", "p@ss:1").unwrap();
		assert!(fetch(login.clone(), "login", vec![]).await, "a login is sent as it was typed");
		assert!(!asked.lock().unwrap().is_empty());
		assert_eq!(greet(&login, None).await, Ok(()));
		assert_eq!(greet(&typed(&locked.to_string(), "me", "wrong").unwrap(), None).await, Err("login"));
		assert_eq!(greet(&format!("socks5://{locked}"), None).await, Err("login"));
		assert_eq!(greet(&format!("socks5://{tracker}"), None).await, Err("socks"));

		// The peer's address in hand and the peer up, and still not reached.
		assert!(!fetch(NOWHERE.into(), "gone", vec![peer]).await, "with the proxy gone there is no other way");
		assert_eq!(greet(NOWHERE, None).await, Err("unreachable"));

		assert_eq!(*leaked.lock().unwrap(), 0, "nothing was sent over UDP, to the tracker or for the DHT");
		let _ = std::fs::remove_dir_all(seed_dir);
	}

	/// Turning a proxy on starts a new session, and a magnet still being looked up
	/// on the old one must end with it: it is asking from this machine's address.
	#[tokio::test(flavor = "multi_thread")]
	async fn a_lookup_ends_with_its_session() {
		let dir = scratch("lookup");
		let tracker = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
		let session = Session::new_with_opts(
			dir.clone(),
			SessionOptions { dht: None, disable_local_service_discovery: true, ..Default::default() },
		)
		.await
		.unwrap();
		let magnet = format!("magnet:?xt=urn:btih:{:040}&tr=udp://{}/announce", 7, tracker.local_addr().unwrap());
		let asking = session.clone();
		let lookup = tokio::spawn(async move { asking.add_torrent(AddTorrent::from_url(magnet), None).await.map(|_| ()) });
		timeout(Duration::from_secs(5), tracker.recv_from(&mut [0u8; 2048])).await.expect("it asks").unwrap();
		assert!(!lookup.is_finished());
		session.stop().await;
		assert!(timeout(Duration::from_secs(1), lookup).await.expect("and stops asking").unwrap().is_err());
		let _ = std::fs::remove_dir_all(dir);
	}
}
