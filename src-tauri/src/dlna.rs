//! Sending a film to a television that has no Ventic on it.
//!
//! Most televisions sold in the last fifteen years carry a DLNA "renderer": a
//! player that opens a URL when something on the network tells it to. That is
//! casting with the other half already written (see cast.rs), so what is here is
//! only what such a television needs that a Ventic doesn't:
//!
//!   * **finding it** (`dlna_search`), which is a question shouted over UDP
//!     rather than a port to knock on;
//!   * **talking to it** (`dlna_request`), which is SOAP over HTTP. What gets
//!     said is TypeScript's business (utils/dlna.ts), where a check can reach it;
//!   * **a door of its own on the mirror** (`routes`). A television picks its
//!     decoder by the MIME type and the DLNA headers rather than by looking at
//!     the file, takes its subtitles from a second URL, and often can't open an
//!     https link at all — so the film goes out through here rather than through
//!     librqbit's stream, whichever of the three places it comes from.
//!
//! Sending only. Ventic doesn't announce itself on the network and there is no
//! library for a television to browse: what can be read is the one film being
//! cast, for as long as it is being cast.

use std::io::SeekFrom;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Path, Request};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use librqbit::api::{Api, TorrentIdOrHash};
use serde::{Deserialize, Serialize};
use tauri_plugin_http::reqwest;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::net::UdpSocket;
use tokio::task::JoinSet;
use tokio::time::Instant;
use tokio_util::io::ReaderStream;

/// Where every UPnP device listens for somebody looking.
const SSDP: SocketAddr = SocketAddr::new(IpAddr::V4(Ipv4Addr::new(239, 255, 255, 250)), 1900);

/// What to ask for. The second is the part of the first that takes orders, and
/// there are televisions that answer to one and not the other.
const TARGETS: [&str; 2] = [
	"urn:schemas-upnp-org:device:MediaRenderer:1",
	"urn:schemas-upnp-org:service:AVTransport:1",
];

/// "You may seek by byte range, and nothing is transcoded": without the first a
/// television greys out its own seek bar, and the flags are the ones every
/// server that streams a plain file sends. Said twice, in the headers below and
/// in what the page tells the television (`FEATURES` in utils/dlna.ts), and the
/// two have to agree.
const FEATURES: &str = "DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000";

/// How many addresses one socket asks — see `dlna_search`.
const STREET: usize = 48;

/// A device description is a few kilobytes. Whatever answers with more is not
/// one, and it is somebody else's machine choosing how much we read.
const LONGEST: usize = 512 * 1024;

/// The film a television is being sent. The page works all of it out — it knows
/// what the television takes — and hands it over just before Play.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Film {
	/// In the URL, so a film sent after another is never served from the
	/// television's cache of the last one, nor the last one's reader handed this.
	key: String,
	mime: String,
	/// The engine's file, when it is one of those.
	#[serde(default)]
	torrent: Option<(usize, usize)>,
	/// Or a link, fetched here on the television's behalf. Neither means the file
	/// off this disk that `cast_share` was handed.
	#[serde(default)]
	link: Option<String>,
	/// SubRip, already timed: a television has no way to be told a delay.
	#[serde(default)]
	subtitle: Option<String>,
}

static FILM: Mutex<Option<Film>> = Mutex::new(None);

/// Has the television asked for the film yet? Told apart from one that did and
/// couldn't play it, because the first is this machine's firewall.
static ASKED: AtomicBool = AtomicBool::new(false);

/// What the television is about to ask for.
#[tauri::command]
pub fn dlna_film(film: Film) {
	ASKED.store(false, Ordering::Relaxed);
	if let Ok(mut guard) = FILM.lock() {
		*guard = Some(film);
	}
}

/// The mirror went down, and what it was serving with it.
pub fn forget() {
	if let Ok(mut guard) = FILM.lock() {
		*guard = None;
	}
}

#[tauri::command]
pub fn dlna_asked() -> bool {
	ASKED.load(Ordering::Relaxed)
}

// --- Finding one --------------------------------------------------------------

/// The description URLs of whatever on this network says it can play a film.
///
/// Asked of the multicast group, as the protocol has it, and then of every
/// address on the subnet by name. The second is for this side's own firewall: a
/// reply to a multicast question comes from an address nothing here has written
/// to, which every default-deny firewall drops, and on Linux that is all of them.
/// Most televisions answer either. 253 packets is a fraction of what the sweep
/// for other Ventics opens connections with.
#[tauri::command]
pub async fn dlna_search(wait: u64) -> Vec<String> {
	let Some(IpAddr::V4(ip)) = crate::cast::local_ip() else {
		return Vec::new();
	};
	let [a, b, c, own] = ip.octets();
	let mut ask = vec![SSDP];
	ask.extend((1..=254).filter(|d| *d != own).map(|d| SocketAddr::from(([a, b, c, d], SSDP.port()))));

	// A packet for an address nobody has stays in its socket's buffer until ARP
	// gives up, seconds later, and a street of those fills it: from one socket the
	// asking alone took seven. A few addresses each, and none of them waits.
	let wait = Duration::from_millis(wait.min(10_000));
	let mut searches = JoinSet::new();
	for some in ask.chunks(STREET) {
		let some = some.to_vec();
		searches.spawn(async move { search(ip, &some, wait).await });
	}
	let mut found: Vec<String> = searches.join_all().await.into_iter().flatten().collect();
	found.sort();
	found.dedup();
	found
}

async fn search(from: Ipv4Addr, ask: &[SocketAddr], wait: Duration) -> Vec<String> {
	let mut found = Vec::new();
	let Ok(socket) = UdpSocket::bind((from, 0)).await else {
		return found;
	};
	// An address of its own doesn't settle where a question to a group goes: that
	// is the default route's, which behind a VPN is the tunnel.
	let _ = socket2::SockRef::from(&socket).set_multicast_if_v4(&from);
	for target in TARGETS {
		for to in ask {
			// `MX` is how long a device may put off answering, so that a street's
			// worth don't all talk at once. It means nothing to one asked by name,
			// and is there because some read it before looking at how they were
			// asked, and stop answering anybody when it's missing.
			let question = format!("M-SEARCH * HTTP/1.1\r\nHOST: {to}\r\nMAN: \"ssdp:discover\"\r\nMX: 1\r\nST: {target}\r\n\r\n");
			// An address nobody has is an error later or never; neither is news.
			let _ = socket.send_to(question.as_bytes(), to).await;
		}
	}

	let until = Instant::now() + wait;
	let mut buffer = [0u8; 2048];
	while let Ok(heard) = tokio::time::timeout_at(until, socket.recv_from(&mut buffer)).await {
		let Ok((length, sender)) = heard else {
			// Windows reports the last packet's "nobody is listening there" on
			// the next read. The rest of the street may still answer.
			tokio::time::sleep(Duration::from_millis(5)).await;
			continue;
		};
		if let Some(url) = location(&buffer[..length], sender.ip()) {
			if !found.contains(&url) && found.len() < 64 {
				found.push(url);
			}
		}
	}
	found
}

/// Where a reply says the device describes itself — as long as that is the device
/// that replied. Anything may answer a question put to a whole network, and what
/// it says is a URL this app then opens.
fn location(reply: &[u8], sender: IpAddr) -> Option<String> {
	let text = std::str::from_utf8(reply).ok()?;
	if !text.starts_with("HTTP/1.1 200") {
		return None;
	}
	let url = text.lines().find_map(|line| {
		let (name, value) = line.split_once(':')?;
		name.trim().eq_ignore_ascii_case("location").then(|| value.trim())
	})?;
	(address(url)? == sender).then(|| url.to_owned())
}

// --- Talking to one -----------------------------------------------------------

/// The address in an `http://192.168.1.20:7676/…`, for this network's alone.
fn address(url: &str) -> Option<IpAddr> {
	let url = reqwest::Url::parse(url).ok()?;
	let ip = url.host_str()?.parse::<Ipv4Addr>().ok()?;
	(url.scheme() == "http" && (ip.is_private() || ip.is_link_local() || ip.is_loopback())).then_some(IpAddr::V4(ip))
}

#[derive(Debug, Serialize)]
pub struct Answer {
	status: u16,
	body: String,
}

/// Read a television's description, or give it an order: `action` is the SOAP
/// action and `body` its envelope.
///
/// Not `tauri-plugin-http`, which every other request to another device goes
/// through. That one says `Origin:` on the page's behalf whatever it is told, and
/// the web server in a television is an afterthought: some take an `Origin` for a
/// website trying to drive them, and refuse.
#[tauri::command]
pub async fn dlna_request(url: String, action: Option<String>, body: Option<String>) -> Result<Answer, String> {
	if address(&url).is_none() {
		return Err("not a device on this network".into());
	}
	let request = match body {
		Some(body) => television()
			.post(url)
			.header(header::CONTENT_TYPE, "text/xml; charset=\"utf-8\"")
			.header("SOAPAction", format!("\"{}\"", action.unwrap_or_default()))
			.body(body),
		None => television().get(url),
	};
	let mut response = request.timeout(Duration::from_secs(12)).send().await.map_err(|e| e.to_string())?;
	let mut bytes = Vec::new();
	while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
		bytes.extend_from_slice(&chunk);
		if bytes.len() > LONGEST {
			return Err("that is no answer a television gives".into());
		}
	}
	Ok(Answer { status: response.status().as_u16(), body: String::from_utf8_lossy(&bytes).into_owned() })
}

/// For what is said to a television. It may send us elsewhere on itself and
/// nowhere else: `address` has only looked at the first URL, and a 307 is a way
/// to have this app post an order of somebody's choosing to the engine's own
/// port, which answers to anything on this machine.
fn television() -> &'static reqwest::Client {
	static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
	CLIENT.get_or_init(|| {
		let own = reqwest::redirect::Policy::custom(|attempt| {
			let origin = |url: &reqwest::Url| (url.scheme().to_owned(), url.host_str().map(str::to_owned), url.port_or_known_default());
			match attempt.previous().first().map(origin) {
				Some(first) if first == origin(attempt.url()) && attempt.previous().len() < 5 => attempt.follow(),
				_ => attempt.stop(),
			}
		});
		// "Soapaction" rather than "soapaction". The protocol says neither
		// matters, and the firmware that thinks so is not getting an update.
		client_with().http1_title_case_headers().redirect(own).build().unwrap_or_default()
	})
}

/// For a link fetched on its behalf.
fn client() -> &'static reqwest::Client {
	static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
	CLIENT.get_or_init(|| client_with().build().unwrap_or_default())
}

fn client_with() -> reqwest::ClientBuilder {
	reqwest::Client::builder()
		.connect_timeout(Duration::from_secs(5))
		.user_agent(concat!("Ventic/", env!("CARGO_PKG_VERSION"), " UPnP/1.0 DLNADOC/1.50"))
}

// --- What it fetches ----------------------------------------------------------

/// The film and its subtitles, on the mirror `cast_share` puts up.
pub fn routes() -> Router {
	Router::new().route("/tv/{key}/{name}", get(serve))
}

async fn serve(Path((key, name)): Path<(String, String)>, request: Request) -> Response {
	let film = FILM.lock().ok().and_then(|film| film.clone());
	let Some(film) = film.filter(|film| film.key == key) else {
		return StatusCode::NOT_FOUND.into_response();
	};
	if name.ends_with(".srt") {
		return match film.subtitle {
			Some(text) => ([(header::CONTENT_TYPE, "text/srt")], text).into_response(),
			None => StatusCode::NOT_FOUND.into_response(),
		};
	}

	ASKED.store(true, Ordering::Relaxed);
	let asked = request.headers().clone();
	let mut response = if let Some((id, index)) = film.torrent {
		match crate::cast::engine() {
			Some(api) => torrent(&api, id, index, &asked).await,
			None => StatusCode::SERVICE_UNAVAILABLE.into_response(),
		}
	} else if let Some(link) = &film.link {
		fetch(link, &asked).await
	} else {
		crate::cast::shared_file(request).await
	};
	dress(response.headers_mut(), &film, &asked);
	response
}

/// What a television goes by, on top of whatever was served.
fn dress(headers: &mut HeaderMap, film: &Film, asked: &HeaderMap) {
	if let Ok(mime) = HeaderValue::from_str(&film.mime) {
		headers.insert(header::CONTENT_TYPE, mime);
	}
	headers.insert(HeaderName::from_static("transfermode.dlna.org"), HeaderValue::from_static("Streaming"));
	headers.insert(HeaderName::from_static("contentfeatures.dlna.org"), HeaderValue::from_static(FEATURES));

	// Samsung's own: it asks for the film saying "and are there subtitles", and
	// wants their address in the answer to that rather than where everyone else
	// reads it, which is what it was told when the film was handed over.
	let host = asked.get(header::HOST).and_then(|host| host.to_str().ok());
	if let (Some(host), true, true) = (host, film.subtitle.is_some(), asked.contains_key("getcaptioninfo.sec")) {
		if let Ok(url) = HeaderValue::from_str(&format!("http://{host}/upnp/tv/{}/film.srt", film.key)) {
			headers.insert(HeaderName::from_static("captioninfo.sec"), url);
		}
	}
}

/// A file the engine has, or is still getting: a read waits for the piece it is
/// in, exactly as the player's own do.
async fn torrent(api: &Api, id: usize, index: usize, asked: &HeaderMap) -> Response {
	let Ok(mut stream) = api.api_stream(TorrentIdOrHash::Id(id), index).await else {
		return StatusCode::NOT_FOUND.into_response();
	};
	let length = stream.len();
	let wanted = asked.get(header::RANGE).and_then(|range| range.to_str().ok()).map(|range| span(range, length));
	let (status, start, end) = match wanted {
		None => (StatusCode::OK, 0, length),
		Some(Some((start, end))) => (StatusCode::PARTIAL_CONTENT, start, end),
		Some(None) => {
			return (StatusCode::RANGE_NOT_SATISFIABLE, [(header::CONTENT_RANGE, format!("bytes */{length}"))]).into_response();
		}
	};
	if start > 0 && stream.seek(SeekFrom::Start(start)).await.is_err() {
		return StatusCode::INTERNAL_SERVER_ERROR.into_response();
	}

	let body = Body::from_stream(ReaderStream::with_capacity(stream.take(end - start), 65536));
	let mut response = (status, body).into_response();
	let headers = response.headers_mut();
	headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
	headers.insert(header::CONTENT_LENGTH, HeaderValue::from(end - start));
	if status == StatusCode::PARTIAL_CONTENT {
		if let Ok(range) = HeaderValue::from_str(&format!("bytes {start}-{}/{length}", end - 1)) {
			headers.insert(header::CONTENT_RANGE, range);
		}
	}
	response
}

/// The bytes a `Range` asks for, as first and one past the last — `None` for a
/// range the file hasn't got.
///
/// An end past the file is clamped rather than refused, as the standard has it:
/// "from here to 99999999999" is how a fair few televisions say "the rest".
fn span(range: &str, length: u64) -> Option<(u64, u64)> {
	// Only ever one: nothing that plays a film asks for several.
	let (first, last) = range.trim().strip_prefix("bytes=")?.split_once('-')?;
	let (start, end) = if first.is_empty() {
		(length.saturating_sub(last.parse().ok()?), length)
	} else {
		let end = if last.is_empty() { length } else { last.parse::<u64>().ok()?.saturating_add(1).min(length) };
		(first.parse().ok()?, end)
	};
	(start < end).then_some((start, end))
}

/// A link, passed through. The television could be handed it as it is, and plenty
/// would fail on it: https with a certificate newer than the set.
async fn fetch(link: &str, asked: &HeaderMap) -> Response {
	let mut request = client().get(link);
	if let Some(range) = asked.get(header::RANGE) {
		request = request.header(header::RANGE, range);
	}
	let Ok(answer) = request.send().await else {
		return StatusCode::BAD_GATEWAY.into_response();
	};
	let (status, headers) = (answer.status(), answer.headers().clone());
	let mut response = (status, Body::from_stream(answer.bytes_stream())).into_response();
	for name in [header::CONTENT_LENGTH, header::CONTENT_RANGE, header::ACCEPT_RANGES] {
		if let Some(value) = headers.get(&name) {
			response.headers_mut().insert(name, value.clone());
		}
	}
	response
}

#[cfg(test)]
mod tests {
	use super::*;

	const TV: IpAddr = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 20));

	#[test]
	fn only_the_device_that_answered_is_believed() {
		let reply = |location: &str| format!("HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nLocation: {location}\r\nST: x\r\n\r\n");
		let read = |location: &str| super::location(reply(location).as_bytes(), TV);

		assert_eq!(read("http://192.168.1.20:7676/dmr.xml").as_deref(), Some("http://192.168.1.20:7676/dmr.xml"));
		assert_eq!(read("http://192.168.1.21:7676/dmr.xml"), None, "another machine's address");
		assert_eq!(read("http://example.invalid/dmr.xml"), None, "a name, which could be anyone's");
		assert_eq!(read("https://192.168.1.20/dmr.xml"), None);
		// Somebody announcing or searching on the same group is not an answer.
		assert_eq!(super::location(b"NOTIFY * HTTP/1.1\r\nLOCATION: http://192.168.1.20/d.xml\r\n\r\n", TV), None);
	}

	#[test]
	fn requests_stay_on_this_network() {
		assert!(address("http://192.168.1.20:7676/dmr.xml").is_some());
		assert!(address("http://10.0.0.4/x").is_some());
		assert!(address("http://8.8.8.8/x").is_none());
		assert!(address("http://localhost/x").is_none(), "a name is looked up, and not here");
		assert!(address("file:///etc/passwd").is_none());
	}

	#[test]
	fn ranges() {
		assert_eq!(span("bytes=0-", 100), Some((0, 100)));
		assert_eq!(span("bytes=10-19", 100), Some((10, 20)));
		assert_eq!(span("bytes=-5", 100), Some((95, 100)));
		assert_eq!(span("bytes=90-99999999999", 100), Some((90, 100)), "past the end is the rest of it");
		assert_eq!(span("bytes=100-", 100), None);
		assert_eq!(span("bytes=20-10", 100), None);
		assert_eq!(span("bytes=-0", 100), None);
		assert_eq!(span("seconds=1-2", 100), None);
	}

	/// A television on a socket of its own: it is asked twice, once for each thing
	/// it could be, and listed once.
	#[tokio::test]
	async fn finds_a_television() {
		let tv = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
		let at = tv.local_addr().unwrap();
		tokio::spawn(async move {
			let mut buffer = [0u8; 1024];
			while let Ok((length, from)) = tv.recv_from(&mut buffer).await {
				let question = String::from_utf8_lossy(&buffer[..length]).into_owned();
				assert!(question.starts_with("M-SEARCH * HTTP/1.1\r\n") && question.ends_with("\r\n\r\n"), "{question}");
				assert!(question.contains("MAN: \"ssdp:discover\"\r\nMX: 1\r\n"), "{question}");
				let _ = tv.send_to(b"HTTP/1.1 200 OK\r\nLOCATION: http://127.0.0.1:9/dmr.xml\r\n\r\n", from).await;
			}
		});
		let found = search(Ipv4Addr::LOCALHOST, &[at], Duration::from_millis(400)).await;
		assert_eq!(found, ["http://127.0.0.1:9/dmr.xml"]);
	}

	/// One order, as the television hears it, and its refusal as the page does. A
	/// SOAP error is an HTTP 500 with the reason in the body, so the body has to
	/// come back whatever the status.
	#[tokio::test]
	async fn orders_carry_no_origin() {
		let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
		let at = listener.local_addr().unwrap();
		let heard = std::sync::Arc::new(Mutex::new(HeaderMap::new()));
		let ears = heard.clone();
		let router = Router::new().route("/control", axum::routing::post(move |headers: HeaderMap, body: String| async move {
			*ears.lock().unwrap() = headers;
			(StatusCode::INTERNAL_SERVER_ERROR, format!("<errorCode>714</errorCode>{body}"))
		}));
		tokio::spawn(async move { axum::serve(listener, router).await });

		let answer = dlna_request(format!("http://{at}/control"), Some("urn:x#Play".into()), Some("<Play/>".into())).await.unwrap();
		assert_eq!((answer.status, answer.body.as_str()), (500, "<errorCode>714</errorCode><Play/>"));
		let heard = heard.lock().unwrap();
		assert_eq!(heard.get("soapaction").unwrap(), "\"urn:x#Play\"");
		assert!(heard.get("origin").is_none());
		assert!(heard.get(header::CONTENT_TYPE).unwrap().to_str().unwrap().starts_with("text/xml"));
	}

	/// An order goes to the device it was for. One that answers "ask over there"
	/// is naming an address nobody has looked at, and the engine's is one of them.
	#[tokio::test]
	async fn orders_are_not_sent_on() {
		use axum::response::Redirect;
		use axum::routing::post;

		async fn serve(router: Router) -> SocketAddr {
			let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
			let at = listener.local_addr().unwrap();
			tokio::spawn(async move { axum::serve(listener, router).await });
			at
		}
		let engine = serve(Router::new().route("/torrents/0/delete", post(|| async { "deleted" }))).await;
		let elsewhere = format!("http://{engine}/torrents/0/delete");
		let tv = serve(
			Router::new()
				.route("/away", post(move || async move { Redirect::temporary(&elsewhere) }))
				.route("/moved", post(|| async { Redirect::temporary("/control") }))
				.route("/control", post(|body: String| async move { body })),
		)
		.await;
		let order = |path: &str| dlna_request(format!("http://{tv}{path}"), Some("urn:x#Play".into()), Some("<Play/>".into()));

		let answer = order("/away").await.unwrap();
		assert_eq!((answer.status, answer.body.as_str()), (307, ""));
		let answer = order("/moved").await.unwrap();
		assert_eq!((answer.status, answer.body.as_str()), (200, "<Play/>"), "elsewhere on itself is its own business");
	}

	/// A film the engine holds, by the ranges a television reads it in.
	#[tokio::test(flavor = "multi_thread")]
	async fn serves_a_torrent() {
		use librqbit::{create_torrent, spawn_utils::BlockingSpawner, AddTorrent, AddTorrentOptions, CreateTorrentOptions, Session, SessionOptions};

		let dir = std::env::temp_dir().join(format!("ventic-dlna-torrent-{}", std::process::id()));
		std::fs::create_dir_all(&dir).unwrap();
		let film: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
		std::fs::write(dir.join("film.mkv"), &film).unwrap();
		let torrent_file = create_torrent(&dir.join("film.mkv"), CreateTorrentOptions::default(), &BlockingSpawner::new(1))
			.await
			.unwrap()
			.as_bytes()
			.unwrap();
		let options = SessionOptions { dht: None, disable_local_service_discovery: true, ..Default::default() };
		let session = Session::new_with_opts(dir.clone(), options).await.unwrap();
		let handle = session
			.add_torrent(
				AddTorrent::from_bytes(torrent_file),
				Some(AddTorrentOptions { output_folder: Some(dir.to_string_lossy().into_owned()), overwrite: true, ..Default::default() }),
			)
			.await
			.unwrap()
			.into_handle()
			.unwrap();
		handle.wait_until_completed().await.unwrap();
		let api = Api::new(session.clone(), None, None);

		let read = |range: Option<&'static str>| {
			let mut asked = HeaderMap::new();
			if let Some(range) = range {
				asked.insert(header::RANGE, HeaderValue::from_static(range));
			}
			let (api, id) = (api.clone(), handle.id());
			async move {
				let response = torrent(&api, id, 0, &asked).await;
				let (parts, body) = response.into_parts();
				let header = |name: HeaderName| parts.headers.get(name).map(|v| v.to_str().unwrap().to_owned()).unwrap_or_default();
				let bytes = axum::body::to_bytes(body, usize::MAX).await.unwrap();
				(parts.status.as_u16(), header(header::CONTENT_RANGE), header(header::CONTENT_LENGTH), bytes)
			}
		};

		let (status, range, length, body) = read(None).await;
		assert_eq!((status, range.as_str(), length.as_str()), (200, "", "200000"));
		assert_eq!(body, film);
		let (status, range, length, body) = read(Some("bytes=150000-150099")).await;
		assert_eq!((status, range.as_str(), length.as_str()), (206, "bytes 150000-150099/200000", "100"));
		assert_eq!(body, film[150_000..150_100]);
		let (status, range, _, body) = read(Some("bytes=199990-99999999999")).await;
		assert_eq!((status, range.as_str()), (206, "bytes 199990-199999/200000"));
		assert_eq!(body, film[199_990..]);
		let (status, range, _, _) = read(Some("bytes=200000-")).await;
		assert_eq!((status, range.as_str()), (416, "bytes */200000"));

		let _ = std::fs::remove_dir_all(dir);
	}

	/// A link and its subtitles, through the door a television uses.
	#[tokio::test]
	async fn serves_a_link_and_its_subtitles() {
		use tower_http::services::ServeFile;

		let path = std::env::temp_dir().join(format!("ventic-dlna-{}.mkv", std::process::id()));
		std::fs::write(&path, b"abcdefgh").unwrap();
		let up = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
		let far = up.local_addr().unwrap();
		let files = Router::new().route_service("/film.mkv", ServeFile::new(&path));
		tokio::spawn(async move { axum::serve(up, files).await });

		dlna_film(Film {
			key: "k1".into(),
			mime: "video/x-mkv".into(),
			link: Some(format!("http://{far}/film.mkv")),
			subtitle: Some("1\r\n00:00:01,000 --> 00:00:02,000\r\nHi\r\n".into()),
			..Film::default()
		});
		assert!(!dlna_asked());

		let door = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
		let at = door.local_addr().unwrap();
		tokio::spawn(async move { axum::serve(door, Router::new().nest("/upnp", routes())).await });
		let get = |path: &str| client().get(format!("http://{at}/upnp/tv/{path}"));

		let answer = get("k1/film.mkv").header("range", "bytes=2-4").header("getCaptionInfo.sec", "1").send().await.unwrap();
		assert_eq!(answer.status().as_u16(), 206);
		assert_eq!(answer.headers()["content-type"], "video/x-mkv", "the type the television said it takes, not the file's");
		assert_eq!(answer.headers()["content-range"], "bytes 2-4/8");
		assert_eq!(answer.headers()["contentfeatures.dlna.org"], FEATURES);
		let captions = answer.headers()["captioninfo.sec"].to_str().unwrap().to_owned();
		assert_eq!(answer.text().await.unwrap(), "cde");
		assert!(dlna_asked());

		assert_eq!(captions, format!("http://{at}/upnp/tv/k1/film.srt"));
		assert!(client().get(captions).send().await.unwrap().text().await.unwrap().contains("Hi"));

		// A HEAD is how most of them ask first, and it needs the length.
		let head = client().head(format!("http://{at}/upnp/tv/k1/film.mkv")).send().await.unwrap();
		assert_eq!(head.headers()["content-length"], "8");
		assert_eq!(get("k0/film.mkv").send().await.unwrap().status().as_u16(), 404, "the film before this one");

		forget();
		assert_eq!(get("k1/film.mkv").send().await.unwrap().status().as_u16(), 404, "nothing cast, nothing served");
		let _ = std::fs::remove_file(path);
	}
}
