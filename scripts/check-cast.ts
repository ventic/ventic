// Self-check for casting: `bun scripts/check-cast.ts`.
//
// Casting is one small piece of logic surrounded by seams no compiler sees: a
// port number written in Rust, TypeScript and Kotlin; a localStorage key that
// must never leave in a backup; a film that must not be let go. The piece
// of logic is the URL rewrite — get that wrong and the receiving device is sent
// its *own* loopback address, which resolves happily and plays nothing.
import assert from 'node:assert'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { cannotDecode, CAST_PORT, castRoute, castUrl, MIRROR_PORT, mirrored, mirrorParts, newCode, setupUrl, setupValue, stopCast, subnet } from '../app/utils/cast'
import { castToTelevision, clock, describeFilm, extension, FEATURES, findTelevisions, mimeFor, readClock, readDescription, readFormats, readTelevision, subRip, televisionStatus, xmlText } from '../app/utils/dlna'
import { ENGINE } from '../app/utils/torrents'
import './i18n-stub'

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

// --- The rewrite --------------------------------------------------------------

const MIRROR = 'http://192.168.1.5:3231'

// The engine's own stream, re-pointed at the mirror: same path, same file, a
// different door. Sending the loopback URL as-is is the bug this exists for —
// the other device would resolve it to its own engine and find nothing there.
assert.equal(
  castUrl(`${ENGINE}/torrents/3/stream/0`, MIRROR),
  'http://192.168.1.5:3231/torrents/3/stream/0',
)
assert.ok(!castUrl(`${ENGINE}/torrents/3/stream/0`, MIRROR)!.includes('127.0.0.1'))

// A debrid link or a live channel is already fetchable from anywhere.
const link = 'https://example.invalid/some/film.mkv'
assert.equal(castUrl(link, MIRROR), link)
assert.equal(castUrl('http://example.invalid/live/one.m3u8', MIRROR), 'http://example.invalid/live/one.m3u8')

// A file the user attached from this machine's own disk goes out through the
// mirror as well. Only its name travels, for the other player to read an
// extension off: the path is `cast_share`'s, and the request never names one.
assert.equal(castUrl('/home/someone/Films/thing.mkv', MIRROR), 'http://192.168.1.5:3231/upnp/file/thing.mkv')
assert.equal(castUrl('C:\\Users\\someone\\my film.mkv', MIRROR), 'http://192.168.1.5:3231/upnp/file/my%20film.mkv')

// --- Finding the other device -------------------------------------------------

const found = subnet('192.168.1.5')
assert.equal(found.length, 253, 'a /24 minus ourselves')
assert.ok(found.includes('192.168.1.1') && found.includes('192.168.1.254'))
assert.ok(!found.includes('192.168.1.5'), 'probing ourselves would offer this device as a target')
assert.ok(!found.includes('192.168.1.0') && !found.includes('192.168.1.255'), 'network and broadcast are not hosts')

// Nothing to sweep rather than a list of malformed addresses.
for (const bad of ['', 'fe80::1', '192.168.1', '192.168.1.999', 'not.an.ip.at.all'])
  assert.deepEqual(subnet(bad), [], `${bad} is not a v4 address`)

for (let i = 0; i < 200; i++)
  assert.match(newCode(), /^\d{4}$/, 'a code is read off a television and typed on a phone')

// --- What the receiving device is told ----------------------------------------

const route = castRoute({
  url: 'http://192.168.1.5:3231/torrents/3/stream/0',
  kind: 'tv',
  id: '1399',
  season: 2,
  episode: 9,
  title: 'Some Show',
  position: 1421.7,
})
assert.equal(route.url, 'http://192.168.1.5:3231/torrents/3/stream/0')
assert.equal(route.type, 'tv', 'watch.vue reads `type`, and anything but \'tv\' is a movie')
assert.equal(route.id, '1399')
assert.equal(route.s, '2')
assert.equal(route.e, '9')
assert.equal(route.t, '1421', 'a whole number of seconds, so the URL is readable')

// A movie, from the top. Empty values are left out rather than sent blank: the
// player reads `?id=` as a title it should look up.
const bare = castRoute({ url: link, kind: 'movie', id: '', season: 0, episode: 0, title: '', position: 0.4 })
assert.deepEqual(Object.keys(bare).sort(), ['type', 'url'])
assert.equal(bare.t, undefined, 'under a second is the start of the film, not a resume point')

// --- Seams no compiler sees ---------------------------------------------------

const rust = read('src-tauri/src/cast.rs')
const kotlin = read('src-tauri/gen/android/app/src/main/java/com/ventic/app/Downloads.kt')
const backup = read('app/utils/backup.ts')
const settings = read('app/stores/settings.ts')
const watch = read('app/pages/watch.vue')

// The port the sender knocks on is the port the receiver opens.
const receiver = /RECEIVER_PORT: u16 = (\d+)/.exec(rust)
assert.ok(receiver, 'cast.rs must name the receiver port')
assert.equal(
  Number(receiver[1]),
  CAST_PORT,
  'CAST_PORT in utils/cast.ts and RECEIVER_PORT in cast.rs are the same port',
)

// …and the port Android watches for "a cast is being served" is the mirror's.
const mirror = /MIRROR_PORT: u16 = (\d+)/.exec(rust)
assert.ok(mirror, 'cast.rs must name the mirror port')
assert.equal(
  Number(mirror[1]),
  MIRROR_PORT,
  'MIRROR_PORT in utils/cast.ts and in cast.rs are the same port — the wrong one here names '
  + 'the wrong port in the one message that tells somebody what to open',
)
assert.ok(
  kotlin.includes(`http://127.0.0.1:${mirror[1]}`),
  'Downloads.kt polls the mirror to know a cast is running — a stale port there means the '
  + 'process is frozen mid-film with no error anywhere',
)
assert.ok(
  /state\.count == 0 && !state\.casting/.test(kotlin),
  'the foreground service must stay up for a cast with nothing downloading',
)

// The sweep and the film compete for the same network, and the film loses: 253
// probes in flight while the other device is opening the stream left it on a
// spinner until its own leash ran out. Pressing Play only once the sweep had
// finished was the workaround people found for themselves.
const button = read('app/components/CastButton.vue')
const send = /async function start\(\)[\s\S]*?\n\}/.exec(button)?.[0] ?? ''
assert.ok(
  send.indexOf('hunt?.abort()') > 0 && send.indexOf('hunt?.abort()') < send.indexOf('castFilm('),
  'the subnet sweep must be stopped before a film is handed over',
)

// A second cast of the same film is the identical route, and a router does
// nothing with one of those — so a cast that failed on the television could
// never be retried from the phone: the command arrived, was accepted, and left
// the first attempt's spinner exactly where it was.
const listener = read('app/plugins/cast.client.ts')
assert.ok(
  /currentRoute\.value\.path === player\)[\s\S]{0,80}navigateTo\(localePath\('\/'\)\)/.test(listener),
  'a cast landing on the player it is already showing must leave it first',
)

// The exposed engine is read-only. Without this, anything on the network can
// add and delete torrents on a device that was only asked to play a film.
assert.ok(
  /read_only: true/.test(rust),
  'the LAN mirror must be read-only — it is reachable by everything on the network',
)
// And a command is refused before the page hears about it. The network is not
// a permission: without this, anyone on the Wi-Fi can play anything on your TV.
assert.ok(
  /command\.code != state\.code/.test(rust) && /StatusCode::FORBIDDEN/.test(rust),
  'a play command must be checked against the pairing code',
)
assert.ok(
  /command\.code = String::new\(\)/.test(rust),
  'the code must be blanked before the command reaches the page',
)
// …and the one way past that check is a device with no code at all, which is a
// switch somebody has to find and turn off. Both handlers, or Stop becomes the
// one command a paired sender cannot give.
assert.equal(
  (rust.match(/!state\.code\.is_empty\(\) && command\.code != state\.code/g) ?? []).length,
  2,
  'play and stop both skip the check only for a device that asks for no code',
)
assert.ok(
  /useLocalStorage\('ventic\.castAsk', true\)/.test(settings),
  'a pairing code is asked for unless the user says otherwise',
)
// The window that would otherwise open: clearing the box to type a code of your
// own leaves `castAsk` on and `castCode` empty, and Rust reads an empty code as
// "ask for none" — so the listener has to stay down instead.
assert.ok(
  /const on = pairing !== null \|\| \(settings\.castReceive && \(!settings\.castAsk \|\| !!code\)\)/.test(listener),
  'an empty code while a code is being asked for must switch the listener off, not open it',
)

// --- The phone as a keyboard --------------------------------------------------
// The same port, one more route: the television serves a form, the phone types
// into it, and nothing it sends is kept without this screen saying yes. Both
// halves are held here — what an address turns into, and the rule that nothing
// applies one on its own.

// A source arrives in whatever shape the addon page published it in, and is
// reduced to the base the search appends to — the same normalisation the box on
// the settings page does, because it is the same function.
assert.equal(setupValue({ kind: 'source', url: ' stremio://addon.example/manifest.json ' }), 'https://addon.example')
assert.equal(setupValue({ kind: 'source', url: 'addon.example' }), 'https://addon.example')

// An Xtream login is three fields on the phone and one address here, with the
// password in it — which is why the dialog shows it masked and `ventic.playlists`
// is SECRET.
assert.equal(
  setupValue({ kind: 'xtream', url: 'tv.example:8080', user: 'me', pass: 'secret' }),
  'http://tv.example:8080/player_api.php?username=me&password=secret',
)
assert.equal(setupValue({ kind: 'xtream', url: 'tv.example:8080', user: 'me', pass: '' }), '', 'an Xtream login needs all three')

// A playlist and a WebDAV folder are both fetched through Rust, so nothing but
// http(s) may reach it — `file://` there is asking it to open this disk.
assert.equal(setupValue({ kind: 'playlist', url: ' http://host.example/list.m3u ' }), 'http://host.example/list.m3u')
assert.equal(setupValue({ kind: 'sync', url: 'https://cloud.example/remote.php/dav/x' }), 'https://cloud.example/remote.php/dav/x')
for (const kind of ['playlist', 'sync'] as const) {
  for (const bad of ['', 'file:///etc/passwd', 'javascript:alert(1)', 'not a url', 'https://host with spaces/x'])
    assert.equal(setupValue({ kind, url: bad }), '', `${kind}: ${bad} is not something to fetch`)
}

// The code rides in the QR, so nobody reads four digits off a television — and
// the address alone still reaches the form, for a phone that typed it.
assert.equal(setupUrl('192.168.1.5', '0421'), `http://192.168.1.5:${CAST_PORT}/?c=0421`)
assert.equal(setupUrl('192.168.1.5', ''), `http://192.168.1.5:${CAST_PORT}/`)

// The form is one file with its own CSS and script in it: the phone has this
// device and nothing else to fetch from, so a bundle, a font or a CDN is a page
// that never loads.
const form = read('src-tauri/src/cast_setup.html')
assert.ok(/include_str!\("cast_setup\.html"\)/.test(rust), 'the receiver serves the form itself')
assert.ok(/\.route\("\/", get\(setup_page\)\)/.test(rust), 'and serves it at the root, so a typed address lands on it')
assert.ok(!/<(?:script|link|img)[^>]+(?:src|href)=["']?http/i.test(form), 'the form may not fetch anything off this device')
assert.ok(/fetch\('\/ventic\/setup'/.test(form) && /\.route\("\/ventic\/setup", post\(setup\)\)/.test(rust), 'the form posts where the receiver listens')
assert.ok(
  ['source', 'playlist', 'xtream', 'sync', 'subtitles'].every(kind => form.includes(`value="${kind}"`) && rust.includes(`"${kind}"`)),
  'both ends have to agree on the kinds, and nothing checks that but this',
)

// The network is not a permission, here least of all: this is the route that
// changes what the app searches.
assert.ok(
  /!state\.code\.is_empty\(\) && form\.code != state\.code/.test(rust),
  'what a phone typed is checked against the pairing code',
)
assert.ok(/form\.code = String::new\(\)/.test(rust), 'and the code is blanked before the page sees it')
assert.ok(
  rust.indexOf('form.code != state.code') < rust.indexOf('cast://setup'),
  'the check comes before the page hears anything',
)

// Nothing is added on its own. The dialog is the only thing that writes any of
// these three, and the listener does no more than stage what arrived — the same
// rule a `ventic://` link is held to (plugins/deeplink.client.ts).
const dialog = read('app/components/SetupDialog.vue')
assert.ok(/ui\.pending = event\.payload/.test(listener), 'a submitted form is staged, not applied')
// The dialog lives on a settings page, so showing it means leaving whatever is
// on — and what is on may be a film somebody is watching.
assert.ok(
  /ui\.pending = event\.payload[\s\S]{0,400}currentRoute\.value\.path !== localePath\('\/watch'\)[\s\S]{0,120}navigateTo/.test(listener),
  'an address typed on a phone may not end a film',
)
// A remote's BACK is an Escape, and a persistent dialog ignores it — which on a
// television is an app that has stopped answering.
assert.ok(!/<v-dialog[^>]*\spersistent/.test(dialog), 'the dialog has to be one a remote can back out of')
assert.ok(
  !/settings\.(?:sources|playlists) =|sync\.config/.test(listener),
  'the listener may not keep anything itself — the dialog is what asks',
)
assert.ok(
  /if \(!setup \|\| !value\.value\)[\t\v\f\r \xA0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]*\n\s*return/.test(dialog),
  'and the dialog keeps nothing it could not make sense of',
)
for (const write of ['settings.sources = [...settings.sources, value.value]', 'settings.playlists = [...settings.playlists, value.value]', 'Object.assign(sync.config'])
  assert.ok(dialog.includes(write), `the dialog is where a pending ${write.split(/[.[]/)[1]} lands`)

// The subtitles on screen ride with a cast: the sender asks the player, Rust
// passes the value through untouched, the receiver stashes it for the player,
// and the player takes it for that film alone — before its own choice. Four
// files, and nothing but this connects them.
assert.match(rust, /subtitle: Option<serde_json::Value>/, 'the receiver passes the subtitles through')
assert.match(read('app/pages/watch.vue'), /subtitle: player\.value\?\.castSubtitle\(\)/, 'the sender sends what is on screen')
const listener2 = read('app/plugins/cast.client.ts')
assert.ok(listener2.indexOf('ui.castSubtitle = event.payload.subtitle') < listener2.indexOf('query: castRoute(event.payload)'), 'stashed before the player can ask for it')
const mpv = read('app/components/MpvPlayer.vue')
assert.match(mpv, /if \(cast && cast\.url === props\.src\) \{\n\s+uiStore\.castSubtitle = null\n\s+return applyHanded\(cast\.subtitle\)/, 'and taken by that film\'s player, once, ahead of its own choice')

// Subtitle keys come instead of an address — the longest thing anybody types
// into this app — and the dialog shows them as a room should see them: enough
// to tell which, not enough to use. A phone that knew one leaves the other.
assert.equal(setupValue({ kind: 'subtitles', url: '', subsource: ' sk_1234567890abcdef ', subdl: '' }), 'SubSource sk_1…cdef')
assert.equal(setupValue({ kind: 'subtitles', url: '', subsource: 'sk_1234567890abcdef', subdl: 'subdl_abcdefghijkl' }), 'SubSource sk_1…cdef · SubDL subd…ijkl')
assert.equal(setupValue({ kind: 'subtitles', url: '' }), '', 'with neither there is nothing to keep')
assert.match(rust, /form\.kind == "subtitles" && !\(form\.subsource\.trim\(\)\.is_empty\(\) && form\.subdl\.trim\(\)\.is_empty\(\)\)/, 'the receiver takes keys without an address')
assert.ok(/subsource: document\.getElementById\('subsource'\)/.test(form) && /subdl: document\.getElementById\('subdl'\)/.test(form), 'the form sends both')
assert.ok(dialog.includes('settings.subsourceKey = setup.subsource.trim()') && dialog.includes('settings.subdlKey = setup.subdl.trim()'), 'and the dialog keeps them where Settings does')

// The port is open for as long as the code is on screen and no longer: a
// television nobody has set up yet has casting switched off, and this must not
// quietly switch it on for good.
const phone = read('app/pages/settings/phone.vue')
assert.ok(/ui\.pairing = settings\.castReceive \? \(settings\.castAsk \? settings\.castCode : ''\) : newCode\(\)/.test(phone), 'a device already receiving keeps the code it already answers to')
assert.ok(/onUnmounted\(\(\) => ui\.pairing = null\)/.test(phone), 'leaving the screen closes the port')
assert.ok(!/settings\.castReceive = true/.test(phone), 'and showing a code may not turn casting on behind the user')

// A film the receiving device cannot fetch is refused while the sender is still
// on screen to be told. Without this the only complaint appears on a television
// across the room, and it blames the link rather than the firewall in front of
// it — which is a bug report nobody can act on.
assert.ok(
  /if !reachable\(&command\.url\)\.await \{[\t\v\f\r \xA0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]*\n\s*return StatusCode::BAD_GATEWAY/.test(rust),
  'the receiver must refuse a film it cannot reach, before the page is sent anywhere',
)
assert.ok(
  rust.indexOf('reachable(&command.url)') < rust.indexOf('state.app.emit'),
  'and refuse it before emitting, or the player starts anyway and the answer is moot',
)

// A film the receiving device has no decoder for is refused the same way: let
// through, an AV1 release played on the Philips set as sound over black, and
// the person who could have picked another release was at the other screen.
// The TV lists HEVC but no AV1; mpv decodes anything, and says so with null.
assert.deepEqual(cannotDecode(new Set(['video/avc', 'video/hevc', 'audio/opus'])), ['av1'], 'a TV without AV1 turns AV1 away and nothing else')
assert.deepEqual(cannotDecode(new Set(['video/avc', 'video/av01', 'video/hevc'])), [], 'a device with both refuses neither')
assert.deepEqual(cannotDecode(null), [], 'and where mpv plays, nothing is refused')
assert.ok(!cannotDecode(new Set()).includes(''), 'an unknown codec travels as empty, and empty is never refused')
assert.ok(
  /if state\.cannot\.contains\(&command\.video\) \{\s*return StatusCode::UNSUPPORTED_MEDIA_TYPE/.test(rust)
  && rust.indexOf('state.cannot.contains') < rust.indexOf('state.app.emit'),
  'the receiver refuses a film it cannot decode before the page is sent anywhere',
)
// Three seams no compiler sees: the argument's name across TS and Rust, the page
// handing over what Android lacks, and the sender saying what it is sending.
assert.ok(/pub async fn cast_receive\([^)]*cannot: Vec<String>/.test(rust) && read('app/utils/cast.ts').includes('invoke(\'cast_receive\', { enable, name, code, cannot })'), 'cast_receive is handed the codecs to refuse')
assert.ok(listener.includes('cannotDecode(deviceCodecs())'), 'which the receiving page works out from the device\'s own decoder list')
assert.ok(/function castPlay\(\)[\s\S]{0,700}video: player\.value\?\.videoCodec/.test(watch), 'and the sender names the codec its own player is decoding')
assert.ok(read('app/utils/cast.ts').includes('res.status === 415'), 'and turns the refusal into words on its own screen')

// Which of the two answers the sender gives depends on whose film it is: only a
// URL this device is serving can be blocked by this device's own firewall.
assert.ok(mirrored(`http://192.168.1.5:${MIRROR_PORT}/torrents/3/stream/0`), 'ours to serve, ours to unblock')
assert.ok(!mirrored(link), 'a debrid link is not this device\'s firewall to answer for')

// A film cast here asks the device it came from about the release — its own
// subtitles are on that disk, not this one — and the ids in the URL are that
// engine's. Our own engine's URLs are not a mirror's, and nor is anything else.
assert.deepEqual(
  mirrorParts(`http://192.168.1.5:${MIRROR_PORT}/torrents/13/stream/6`),
  { engine: `http://192.168.1.5:${MIRROR_PORT}`, id: 13, index: 6 },
)
assert.equal(mirrorParts(`${ENGINE}/torrents/13/stream/6`), null, 'our own engine is not a mirror')
assert.equal(mirrorParts(link), null, 'nor is a debrid link')
assert.ok(!mirrored('http://192.168.1.5:8096/stream'), 'another server on the LAN is not the mirror')
assert.ok(!mirrored('/home/someone/a.mkv'), 'not a URL at all')

// A pairing code that travelled in a backup would be a code its reader can cast
// with, and the remembered target carries one too.
for (const key of ['castCode', 'castTarget'])
  assert.ok(new RegExp(`SECRET[^\\n]*${key}`).test(backup), `ventic.${key} must be in backup.ts's SECRET set`)

// Off unless asked for: it opens a port, and a television anyone on the Wi-Fi
// can interrupt is not one anybody wants.
assert.ok(
  /useLocalStorage\('ventic\.castReceive', false\)/.test(settings),
  'casting to a device is opt-in',
)

// The remembered device is an object with a `null` default, which is the one
// default VueUse cannot guess a serializer from — left to guess it writes
// `String(value)`, so the device came back as the string "[object Object]",
// `pick` read `undefined` off it, and the dialog threw while rendering
// `!address.trim()`. Casting worked once per install and never again.
assert.ok(
  /castTarget = useLocalStorage<[^>]*>\(\s*'ventic\.castTarget',\s*null,\s*\{ serializer: StorageSerializers\.object \},/.test(settings),
  'ventic.castTarget must name its serializer — a null default makes VueUse store the device as "[object Object]"',
)

// The torrent the other device is reading from must not be paused on the way
// out of the player, nor by the next film played here. The downloads store has
// that (check-downloads drives it), as long as it is told of every cast and of
// the end of every one.
assert.ok(/function handOver[^}]*downloads\.lend\(\)/.test(watch), 'a film handed over is lent')
for (const screen of ['app/pages/watch.vue', 'app/pages/settings/network.vue', 'app/stores/television.ts'])
  assert.ok(/downloads\.giveBack\(\)/.test(read(screen)), `${screen} ends a cast, so it gives the film back`)
assert.ok(/cast:\/\/progress[^}]*\}\) => \{\s*useDownloadsStore\(\)\.stillLent\(\)/.test(read('app/plugins/cast.client.ts')), 'a device still reporting is still watching')

// Stop has to reach the other device. Without the route and the listener, the
// film carries on there until the mirror it was reading from goes down, and
// then reads as the network failing rather than as the Stop that was pressed.
assert.ok(/\.route\("\/ventic\/stop", post\(stop\)\)/.test(rust), 'the receiver must answer a stop command')
assert.ok(/cast:\/\/stop/.test(rust), 'stop is emitted to the page')
assert.ok(
  /listen\('cast:\/\/stop'/.test(read('app/plugins/cast.client.ts')),
  'the receiving page must act on a stop, or Stop only stops the sending half',
)

// Both Stop buttons, one implementation. The player's own button goes with the
// player — leaving it is the ordinary way to use a cast — so *Settings →
// Network* is where a cast is stopped most of the time, and it used to stop
// only the serving half and leave the film playing on the other device.
for (const screen of ['app/pages/watch.vue', 'app/pages/settings/network.vue'])
  assert.ok(/stopCast\(/.test(read(screen)), `${screen} must stop a cast through stopCast`)

// …and the order inside it: telling the other device *after* the mirror is gone
// is telling a screen that has already lost the film.
const teardown = /export async function stopCast[\s\S]*?\n\}/.exec(read('app/utils/cast.ts'))?.[0] ?? ''
assert.ok(
  teardown.indexOf('sendStop') < teardown.indexOf('shareEngine'),
  'stopCast tells the other device before it stops serving the film',
)

// Android's own policy is the third thing in front of the mirror, after the two
// firewalls, and it is the only one that cannot be opened from the machine
// complaining. A release APK whose network security config permits cleartext to
// loopback alone can never *receive* a cast: the mirror's address is a bare LAN
// IP, that file has no CIDR form to allow one with, and the webview's fetch and
// ExoPlayer's open are both refused. Neither end can see it — the sender is told
// the film is fine, because `reachable` tests it with a TCP connect from Rust,
// which the policy does not touch.
const android = read('src-tauri/gen/android/app/src/main/res/xml/network_security_config.xml')
assert.ok(
  /<base-config[^>]*cleartextTrafficPermitted="true"/.test(android),
  'the Android network security config must permit cleartext beyond loopback — a cast is served '
  + 'from a LAN IP literal, and there is no way to name one of those in that file',
)

// The firewall hint is Linux's alone: Windows and macOS ask at bind time and
// Android has no firewall. A hint on those is a command that does nothing.
assert.ok(
  /#\[cfg\(target_os = "linux"\)\][\t\v\f\r \xA0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]*\n\s*\{[\t\v\f\r \xA0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]*\n\s*let IpAddr::V4/.test(rust),
  'cast_firewall_hint is gated to Linux',
)
assert.ok(
  /ufw allow from \{subnet\} to any port \{MIRROR_PORT\}/.test(rust),
  'the hint names the mirror port and the subnet, not a bare `allow`',
)

// The one that already went wrong once: the handed-over position must be read
// off the player. The library only writes a resume point on a pause or on the
// way out, and `resumeAt` throws away anything under a minute — so a film cast
// twenty minutes in, never paused, started the television from the top.
assert.ok(
  /position: player\.value\?\.position/.test(watch),
  'the cast position comes off the live player',
)
assert.ok(
  !/castPlay[\s\S]{0,400}resumeAt/.test(watch),
  'the cast position must not come from the library resume point',
)

// Two `defineExpose` calls in one <script setup> do not merge — the second
// replaces the first, silently, taking `osd` or `position` with it.
assert.equal(
  (read('app/components/MpvPlayer.vue').match(/defineExpose\(/g) ?? []).length,
  1,
  'MpvPlayer exposes everything through one defineExpose',
)

// Calling the sweep off has to reach the requests, not just the loop handing out
// addresses. `abort` on its own leaves the probes already in Rust's hands
// running, and those are the connections that compete with the other device
// opening its own — which is why casting the moment the dialog opened behaved
// differently from casting once the list had filled. Two halves, neither of
// which a compiler sees: the signal has to arrive at the probe, and the cast has
// to wait for the sweep to be down rather than merely asked to stop.
const probe = /export async function probeDevice[\s\S]*?\n\}/.exec(read('app/utils/cast.ts'))?.[0] ?? ''
assert.ok(probe, 'probeDevice is still the single probe the sweep is made of')
assert.match(probe, /signal\?\.addEventListener\('abort'/, 'calling the sweep off aborts a probe already in flight')
assert.match(
  read('app/utils/cast.ts'),
  /probeDevice\(addresses\[next\+\+\]!, \d+, signal\)/,
  'and the sweep hands each probe that signal',
)
assert.match(
  button,
  /hunt\?\.abort\(\)[\s\S]{0,400}await sweeping\?\./,
  'a cast waits for the sweep to be down before handing the film over',
)

// A film cast from this disk is served on the mirror's port, so a firewall in
// the way is this device's to answer for — and there is no torrent behind it to
// ask the sending engine about.
const file = castUrl('/home/someone/a.mkv', MIRROR)
assert.ok(mirrored(file), 'a file from this disk is ours to serve, ours to unblock')
assert.equal(mirrorParts(file), null, 'and has no torrent behind it')

// That URL only plays if the mirror has the route — librqbit nests the router it
// is handed under `/upnp` — and has been told which file. The request names
// none, so the network reaches the one being cast and nothing else on the disk.
assert.match(
  rust,
  /make_http_api_and_run\(listener, Some\(\s*Router::new\(\)\s*\.route\("\/file\/\{name\}", get\(shared_file\)\)/,
  'the mirror serves the file castUrl points at',
)
const utils = read('app/utils/cast.ts')
assert.equal(utils.match(/await tauriFetch\(/g)?.length, utils.match(/await tauriFetch\(.*\{\n\s*\.\.\.DIRECT,/g)?.length, 'nothing said to another device follows it anywhere else: the engine takes orders from this machine')
assert.match(utils, /'cast_share', \{ enable, file:/, 'shareEngine tells the mirror which file')
assert.match(button, /castFilm\(target, props\.src, /, 'and the cast button hands it what is playing')

// --- The device being cast to, talking back -----------------------------------
// It reports how far it got — the sender's library is where the next episode is
// picked, and it used to keep only the second the film was handed over — and
// its Next button asks the sender for the next episode, since the sender is the
// one with the episodes on its disk.

// Both go through the mirror's `/upnp` door, so the names are a seam three
// files have to agree on.
for (const what of ['progress', 'next']) {
  assert.ok(rust.includes(`.route("/${what}", post(${what}))`), `the mirror answers /upnp/${what}`)
  assert.ok(rust.includes(`reply("cast://${what}", watching)`), `and hands it to the page as cast://${what}`)
  assert.ok(listener.includes(`listen<CastWatching>('cast://${what}'`), `which listens for cast://${what}`)
}
assert.match(utils, /`\$\{from\}\/upnp\/\$\{what\}`/, 'castBack posts where the mirror listens')

// The only routes on a network-wide mirror that act, and `next` starts a
// download: the code the device answers to is checked before the page hears.
const reply = /fn reply\([\s\S]*?\n\}/.exec(rust)?.[0] ?? ''
assert.ok(
  /!code\.is_empty\(\) && watching\.code != code[\s\S]*StatusCode::FORBIDDEN/.test(reply)
  && reply.indexOf('watching.code != code') < reply.indexOf('app.emit'),
  'what the device being cast to says back is checked against its code before the page hears it',
)
assert.ok(/watching\.code = String::new\(\)/.test(reply), 'and the code is blanked first')
// The code it is checked against is the one the film was cast with.
assert.match(utils, /shareEngine\(true, src, target\.code\)/, 'the mirror is told the code of the device it serves')
assert.match(rust, /\*guard = code\.unwrap_or_default\(\)/, 'cast_share keeps that code for reply')

// The receiving end: progress goes to whoever served the film, Next is asked of
// them, and the last report is made before the page goes.
assert.match(watch, /castBack\(castFrom\.value, ownCode\(\), 'progress'/, 'the player reports back where it got to')
assert.match(watch, /onBeforeUnmount\(\(\) => \{[^}]*reportBack\(\)/, 'and once more on the way out')
assert.match(watch, /to: castFrom\.value \? `\$\{to\}&via=/, 'a cast film\'s Next asks the device it came from')
assert.match(watch, /castBack\(via\.value, ownCode\(\), 'next'/, 'which is asked, rather than this device searching')

// The sending end: progress lands in the library through the store, and Next is
// played as a pick on this screen would be and handed straight over.
assert.match(listener, /useLibraryStore\(\)\.record\(/, 'reported progress is recorded by the store, which owns what counts as watched')
assert.match(listener, /&cast=1`\)/, 'Next opens the episode in cast mode')
assert.match(watch, /route\.query\.cast \? settings\.castTarget : null[\s\S]{0,120}castFilm\(target, stream,/, 'and cast mode hands it to the device that asked')

// An `AbortSignal.timeout` outlives the request it bounds, and plugin-http's
// abort listener then cancels a request or body that is already gone — an
// unhandled "resource id is invalid" ten seconds into every cast. Fixed upstream
// in 2.8 (it was a local patch until then); this fails if a version ever brings
// the bare call back.
const http = readFileSync(new URL(import.meta.resolve('@tauri-apps/plugin-http')), 'utf8')
assert.match(http, /fetch_cancel', \{ rid \}\)\.catch\(/, 'plugin-http swallows a late abort')
assert.match(http, /fetch_cancel_body', \{\s*rid: responseRid\s*\}\)\.catch\(/, 'and a late drop of the body')

// --- A television with no Ventic on it ----------------------------------------
// A set made of a few strings (utils/dlna.ts does the talking), built from what
// real ones get wrong: the prefix on every element, the address with a path of
// its own, the sound-only speaker that says yes to the same question.

function description(services: string, extra = '') {
  return `<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">${extra}<device>
<deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
<friendlyName>Mum &amp; Dad&#39;s TV</friendlyName><UDN>uuid:tv-1</UDN>
<serviceList>${services}</serviceList></device></root>`
}
const service = (name: string, control: string) => `<service><serviceType>urn:schemas-upnp-org:service:${name}:1</serviceType><SCPDURL>/x.xml</SCPDURL><controlURL>${control}</controlURL></service>`

const LOCATION = 'http://192.168.1.20:7676/desc/dmr.xml'
const set = readDescription(description(service('RenderingControl', '/rc') + service('AVTransport', '/av?x=1&amp;y=2') + service('ConnectionManager', 'cm')), LOCATION)
assert.deepEqual(set, {
  name: 'Mum & Dad\'s TV',
  address: '192.168.1.20',
  tv: { udn: 'uuid:tv-1', control: 'http://192.168.1.20:7676/av?x=1&y=2', formats: 'http://192.168.1.20:7676/desc/cm' },
})
assert.equal(readDescription(description(service('ContentDirectory', '/cd')), LOCATION), null, 'a media server is not a player')
assert.equal(
  readDescription(description(service('AVTransport', 'http://10.0.0.1/av')), LOCATION),
  null,
  'a device may only ever send us to itself',
)
assert.equal(readDescription(description(service('AVTransport', '/av'), '<URLBase>http://192.168.1.20:9197/</URLBase>'), LOCATION)?.tv?.control, 'http://192.168.1.20:9197/av')

const listed = readFormats('<u:GetProtocolInfoResponse><Sink>http-get:*:video/mp4:DLNA.ORG_PN=AVC_MP4_HP_HD_AAC;DLNA.ORG_OP=01,http-get:*:video/x-mkv:*,rtsp-rtp-udp:*:video/x-asf:*</Sink></u:GetProtocolInfoResponse>')
assert.deepEqual([...listed], ['video/mp4', 'video/x-mkv'])
assert.equal(mimeFor('mkv', listed), 'video/x-mkv', 'the name this set has for it')
assert.equal(mimeFor('mkv', new Set()), 'video/x-matroska', 'and the usual one for a set that won\'t say')
assert.equal(extension('Show.S01E02.1080p.WEB-DL.mkv'), 'mkv')
assert.equal(extension('00001.M2TS'), 'ts')
assert.equal(extension('Some.Film.2024.x264-GROUP'), 'mkv', 'the end of a release name is not an extension')

assert.equal(clock(4215.9), '01:10:15')
assert.equal(readClock('1:10:15.500'), 4215.5)
assert.equal(readClock('NOT_IMPLEMENTED'), 0)

// The timing here goes into the file, because nothing at the other end takes one.
const lines = '1\n00:00:01,000 --> 00:00:02,000\n[door creaks]\n\n2\n00:00:10,000 --> 00:00:12,500\n<i>Run.</i>\nNow!\n'
assert.equal(
  subRip({ file: { lang: 'en', text: lines }, delay: 1.5, speed: 2, hideCaptions: true }),
  '1\r\n00:00:21,500 --> 00:00:26,500\r\nRun.\r\nNow!\r\n',
)
assert.equal(subRip({ file: { lang: 'en', text: lines }, delay: -5 }).match(/-->/g)?.length, 1, 'a line that is over before the film starts')
assert.equal(subRip({ off: true }), '')
assert.equal(subRip({ track: { lang: 'en' } }), '', 'a track inside the film is the set\'s own to offer')

const told = describeFilm({ url: 'http://a/f.mkv', mime: 'video/x-mkv', title: 'Tom & <Jerry>', size: 9, duration: 61, subtitle: 'http://a/f.srt' })
assert.ok(told.includes('<dc:title>Tom &amp; &lt;Jerry&gt;</dc:title>'))
assert.ok(told.includes(`protocolInfo="http-get:*:video/x-mkv:${FEATURES}" size="9" duration="00:01:01.000"`))
assert.equal(told.match(/http:\/\/a\/f\.srt/g)?.length, 4, 'every maker reads the subtitles from somewhere else')
assert.ok(!describeFilm({ url: 'u', mime: 'm', title: 't' }).includes('srt'))
const dlna = read('src-tauri/src/dlna.rs')
// plugins/cast.client.ts starts the app on utils/cast.ts, whoever has a set to cast to.
assert.ok(!/^import (?!type).*'\.\/dlna'/m.test(read('app/utils/cast.ts')), 'utils/cast.ts fetches utils/dlna.ts when a set is picked, not at launch')
// A film handed over closes the player, and the player was what kept this machine
// from going to sleep: it did, an hour in, and the other screen stopped.
assert.match(rust, /awake::serving\(true\);\s*Ok\(Some/, 'serving a film holds the machine awake')
assert.match(rust, /if !enable \{[^}]*awake::serving\(false\)/, 'and lets it go with the mirror')
assert.ok(dlna.includes(`"${FEATURES}"`), 'what the television is told and the headers it then gets have to agree')

/** The set itself: it does as real ones do with orders in the wrong state. */
function television(behaviour: { refuses?: number, broken?: boolean, slow?: number } = {}) {
  const orders: string[] = []
  const now = { state: 'NO_MEDIA_PRESENT', uri: '', meta: '', at: '00:00:00', asked: 0, open: 0 }
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path === '/dmr.xml')
        return new Response(description(service('AVTransport', '/av') + service('ConnectionManager', '/cm')))
      const action = /#(\w+)"$/.exec(req.headers.get('soapaction') ?? '')![1]!
      const body = await req.text()
      const reply = (inside = '') => new Response(`<s:Envelope><s:Body><u:${action}Response>${inside}</u:${action}Response></s:Body></s:Envelope>`)
      const fault = (code: number) => new Response(`<s:Fault><detail><UPnPError><errorCode>${code}</errorCode><errorDescription>no</errorDescription></UPnPError></detail></s:Fault>`, { status: 500 })
      if (path === '/cm')
        return reply('<Sink>http-get:*:video/x-mkv:*</Sink>')
      if (!action.startsWith('Get'))
        orders.push(action)
      switch (action) {
        case 'Stop':
          return now.uri ? reply() : fault(701)
        case 'SetAVTransportURI':
          if (behaviour.refuses)
            return fault(behaviour.refuses)
          now.uri = xmlText(body, 'CurrentURI')
          now.meta = xmlText(body, 'CurrentURIMetaData')
          now.state = 'STOPPED'
          return reply()
        case 'Play':
          now.state = behaviour.broken ? 'STOPPED' : 'TRANSITIONING'
          return reply()
        case 'Seek':
          // Refused at first, then taken with a yes and forgotten: both are real.
          if (++now.asked < 2)
            return fault(710)
          if (now.asked > 2)
            now.at = xmlText(body, 'Target')
          return reply()
        case 'GetTransportInfo': {
          const { state } = now
          if (state === 'TRANSITIONING')
            now.state = 'PLAYING'
          return reply(`<CurrentTransportState>${state}</CurrentTransportState><CurrentTransportStatus>${behaviour.broken && now.uri ? 'ERROR_OCCURRED' : 'OK'}</CurrentTransportStatus>`)
        }
        case 'GetPositionInfo':
          // Playing, it says, with nothing open yet.
          return reply(`<TrackDuration>${++now.open > 3 ? '1:30:00' : '0:00:00'}</TrackDuration><RelTime>${now.at}</RelTime>`)
        default:
          return reply()
      }
    },
  })
  return { server, orders, now, location: `http://127.0.0.1:${server.port}/dmr.xml` }
}

// Rust's half, as the page sees it. Each command is one lib.rs registers.
const lib = read('src-tauri/src/lib.rs')
let film: Record<string, any> | null = null
let shared: { code: string, file: string | null } | null = null
let asked = true
let searches: string[][] = []
const rustSide: Record<string, (args: any) => unknown> = {
  cast_share: ({ enable, file, code }) => {
    shared = enable ? { code, file } : null
    return enable ? 'http://192.168.1.5:3231' : null
  },
  cast_firewall_hint: () => 'sudo ufw allow 3231',
  dlna_film: args => (film = args.film),
  dlna_asked: () => asked,
  dlna_search: () => searches.shift() ?? [],
  dlna_request: async ({ url, action, body }) => {
    const res = await fetch(url, body ? { method: 'POST', body, headers: { soapaction: `"${action}"` } } : {})
    return { status: res.status, body: await res.text() }
  },
}
for (const name of Object.keys(rustSide))
  assert.ok(lib.includes(`::${name},`), `${name} is a command lib.rs has to register`)
Object.assign(globalThis, { window: globalThis, __TAURI_INTERNALS__: { invoke: async (name: string, args: unknown) => rustSide[name]!(args) } })

const good = television()
const device = (await readTelevision(good.location))!
assert.equal(device.name, 'Mum & Dad\'s TV')
const episode = { kind: 'tv', id: '1', season: 1, episode: 2, title: 'Some Show', position: 1215.4, duration: 5400, subtitle: { file: { lang: 'en', text: lines } } }

assert.equal(await castToTelevision(device, 'https://host.invalid/dl/Some%20Show.mkv?token=x', episode, 5), null)
assert.equal(good.now.uri, `http://192.168.1.5:3231/upnp/tv/${film!.key}/film.mkv`, 'served from here: a set may not manage an https link by itself')
assert.equal(film!.link, 'https://host.invalid/dl/Some%20Show.mkv?token=x')
assert.equal(film!.mime, 'video/x-mkv', 'the name the set listed')
assert.ok(film!.subtitle.includes('Run.'))
assert.ok(good.now.meta.includes(`http://192.168.1.5:3231/upnp/tv/${film!.key}/film.srt`))
assert.equal(good.now.at, '00:20:15', 'and it picks up where this device had got to')
assert.deepEqual(good.orders, ['Stop', 'SetAVTransportURI', 'Play', 'Seek', 'Seek', 'Seek'], 'asked until it is there, and no more once it is')
// An empty code would let anything on the network post "play me the next episode".
assert.ok(shared!.code.length >= 12, 'the mirror asks for a code nobody was given')
assert.deepEqual(await televisionStatus(device.tv!), { state: 'PLAYING', failed: false, position: 1215, duration: 5400 })

// A film off this disk goes by its path to the mirror, and nowhere else.
assert.equal(await castToTelevision(device, '/home/someone/Films/thing.avi', { ...episode, position: 0, subtitle: undefined }, 5), null)
assert.equal(shared!.file, '/home/someone/Films/thing.avi')
assert.ok(good.now.uri.endsWith('/film.avi') && !JSON.stringify(film).includes('someone'))
assert.equal(film!.subtitle, null)

// It never came for the film: that is a firewall here, and there is a line for
// it. It came and gave up: that is the film.
const picky = television({ refuses: 714 })
const other = (await readTelevision(picky.location))!
assert.match((await castToTelevision(other, link, episode, 5))!.message, /can't play this file/)
asked = false
assert.equal((await castToTelevision(other, link, episode, 5))!.command, 'sudo ufw allow 3231')
// And one that says it is playing regardless, as plenty do the moment they are told to.
assert.equal((await castToTelevision(device, link, episode, 1))!.command, 'sudo ufw allow 3231')
assert.equal(good.orders.at(-1), 'Stop', 'or it would start by itself once it gets through')
asked = true
const broken = television({ broken: true })
assert.match((await castToTelevision((await readTelevision(broken.location))!, link, episode, 5))!.message, /can't play this file/)

// Switched off and on again, it answers somewhere else. Same set, new port.
const moved = { ...device, tv: { ...device.tv!, control: 'http://127.0.0.1:9/av' } }
searches = [[good.location]]
assert.equal(await castToTelevision(moved, link, episode, 5), null)
assert.equal(moved.tv.control, device.tv!.control, 'and it is remembered where it was found')

// Found twice over two rounds, listed once.
searches = [[good.location], [good.location, picky.location]]
const seen: string[] = []
await findTelevisions(tv => seen.push(tv.address))
assert.equal(seen.length, 2)

assert.equal(await stopCast({ ...device, code: '' }), null)
assert.equal(good.orders.at(-1), 'Stop')
assert.equal(shared, null, 'and the film comes off the network with it')
for (const { server } of [good, picky, broken])
  server.stop(true)

console.log('cast: ok')
process.exit(0)
