//! Keeping the screen on while a film is playing, and the machine up while one
//! is being served.
//!
//! Two hours of film is two hours of no keyboard and no mouse, which is exactly
//! what every idle timer is watching for — so a screen blanks, a lock screen
//! comes up, or the machine suspends, in the middle of the one thing the user is
//! definitely still doing. mpv normally says "not now" to the desktop itself
//! (`--stop-screensaver`, on by default), but only from a window it owns, and on
//! the two targets here it owns none:
//!
//!   * **X11** — mpv is embedded in a child window of ours (`player.rs`), and
//!     all its X11 backend does is reset the *X server's* own blanker every ten
//!     seconds. No desktop of the last fifteen years asks the X server: GNOME,
//!     KDE and hypridle all keep their own idle clock, which only real input and
//!     an inhibitor on the bus can move. mpv's own manual says as much.
//!   * **macOS** — there is no mpv window at all. `vo=libmpv` hands us the
//!     frames and we draw them (`player_render_mac.rs`), so the Cocoa code that
//!     would have taken the power assertion never runs.
//!
//! Hence this: one command the player calls with `true` when a film starts
//! playing and `false` when it stops or pauses — the same pairing mpv would have
//! made, since a film left paused at the credits for an hour is not a reason to
//! hold the display up.
//!
//! The other two targets already have an answer and are left alone. Windows is
//! mpv's: it has a real window there, and its window thread holds the request
//! (`SetThreadExecutionState` is per-*thread*, and a Tauri command's thread is
//! not one that outlives the call — ours would need a thread of its own to be
//! worth anything). Android is `MainActivity.setPlayerMode`, which adds
//! `FLAG_KEEP_SCREEN_ON` for as long as the player is up.
//!
//! **Casting is the other question** (`serving`). The film is on another screen,
//! so this one may go dark — but the machine it is coming from may not sleep, and
//! with nobody at it that is exactly what it sets about doing: the player, which
//! held it awake until then, closes the moment the film is handed over. Asked for
//! as long as the mirror is up (`cast_share`), and separately from the player's
//! own, because a second film can be watched here in the meantime. Windows has no
//! mpv to answer this one, so it gets a thread; Android's foreground service holds
//! a wake lock for a cast already.

/// The two things there are to ask for, each held and let go of by itself.
#[derive(Clone, Copy, PartialEq)]
enum What {
	Screen,
	Machine
}

/// Ask the OS to keep the display awake, or let it go again. Idempotent, and
/// best-effort by design: a desktop that answers none of this is a desktop that
/// blanks, not an error worth putting on screen mid-film.
#[tauri::command]
pub fn keep_awake(on: bool) {
	platform::set(What::Screen, on);
}

/// Hold the machine awake while another device reads a film off it.
///
/// Off the async runtime: the bus is asked in blocking calls, and `cast_share` is
/// not a place to make one.
pub fn serving(on: bool) {
	tauri::async_runtime::spawn_blocking(move || platform::set(What::Machine, on));
}

// ----------------------------------------------------------------------------
// Linux — the session bus
// ----------------------------------------------------------------------------
#[cfg(target_os = "linux")]
mod platform {
	use std::sync::Mutex;

	use zbus::blocking::{Connection, Proxy};
	use zbus::zvariant::OwnedFd;

	use super::What;

	/// Who is asking, and why. Both are shown to the user by some desktops —
	/// KDE lists them in the battery applet, `pmset`'s opposite number.
	const WHO: &str = "Ventic";
	const WHY: &str = "Playing a film";
	const SERVING: &str = "Playing a film on another device";

	/// The services a desktop answers this on: (bus name, object path,
	/// interface). Both take `Inhibit(s app, s reason) -> u cookie` and
	/// `UnInhibit(u)`, which is why they can share one loop.
	///
	/// Two rather than one because they are two different questions and no
	/// desktop implements both: `ScreenSaver` is "don't blank or lock" (GNOME,
	/// KDE, Cinnamon, MATE, hypridle), `PowerManagement` is "don't suspend"
	/// (XFCE, KDE, LXQt). Whichever exists here answers; a name nothing owns
	/// fails on the spot and is skipped.
	const SERVICES: [(&str, &str, &str); 2] = [
		(
			"org.freedesktop.ScreenSaver",
			"/org/freedesktop/ScreenSaver",
			"org.freedesktop.ScreenSaver"
		),
		(
			"org.freedesktop.PowerManagement.Inhibit",
			"/org/freedesktop/PowerManagement/Inhibit",
			"org.freedesktop.PowerManagement.Inhibit"
		)
	];

	/// The connection the inhibitions were taken on and the cookies they
	/// answered with, held for exactly as long as they are.
	///
	/// The connection is part of it on purpose. Every one of these services
	/// drops a client's inhibitions when its bus name disappears — that is what
	/// stops a crashed video player from pinning the screen on forever — so
	/// taking them on a connection of their own means the release cannot fail:
	/// `UnInhibit` is asked politely, and then the socket goes away and the
	/// desktop cleans up regardless.
	static HELD: Mutex<Option<Held>> = Mutex::new(None);

	/// The connection, and the cookie each service answered with by its index
	/// in `SERVICES`.
	type Held = (Connection, Vec<(usize, u32)>);

	/// What holds the machine up: the bus the desktops were asked on, and
	/// logind's own lock. Both are let go of by dropping them.
	static SERVED: Mutex<Option<(Option<Connection>, Option<OwnedFd>)>> = Mutex::new(None);

	pub fn set(what: What, on: bool) {
		if what == What::Machine {
			if let Ok(mut served) = SERVED.lock() {
				*served = None;
				*served = on.then(|| (desktop(), logind()));
			}
			return;
		}
		screen(on);
	}

	/// "Don't suspend", without "don't blank": KDE, XFCE and LXQt answer the first
	/// of these, GNOME, Cinnamon and MATE the second, where 4 is the flag for
	/// suspending and 8 would have been the one for idling.
	fn desktop() -> Option<Connection> {
		let conn = Connection::session().ok()?;
		let (name, path, interface) = SERVICES[1];
		let power = Proxy::new(&conn, name, path, interface).and_then(|proxy| proxy.call::<_, _, u32>("Inhibit", &(WHO, SERVING)));
		let session = Proxy::new(&conn, "org.gnome.SessionManager", "/org/gnome/SessionManager", "org.gnome.SessionManager")
			.and_then(|proxy| proxy.call::<_, _, u32>("Inhibit", &("com.ventic.app", 0u32, SERVING, 4u32)));
		(power.is_ok() || session.is_ok()).then_some(conn)
	}

	/// And for a desktop that is a window manager and an idle daemon, which has
	/// neither: hypridle and logind's own idle action both go by this.
	fn logind() -> Option<OwnedFd> {
		let conn = Connection::system().ok()?;
		let proxy = Proxy::new(&conn, "org.freedesktop.login1", "/org/freedesktop/login1", "org.freedesktop.login1.Manager").ok()?;
		proxy.call("Inhibit", &("idle", WHO, SERVING, "block")).ok()
	}

	/// logind keeps a list anyone can read, so this one can be seen to be taken
	/// and to be gone again. Skipped where there is no logind to ask.
	#[test]
	fn the_machine_is_held_and_let_go() {
		let listed = || {
			let out = std::process::Command::new("systemd-inhibit").args(["--list", "--no-pager"]).output().ok()?;
			out.status.success().then(|| String::from_utf8_lossy(&out.stdout).matches(SERVING).count())
		};
		let Some(before) = listed() else { return };
		if logind().is_none() {
			return;
		}
		set(What::Machine, true);
		assert_eq!(listed(), Some(before + 1));
		// Asked again by the next cast, which is still one.
		set(What::Machine, true);
		assert_eq!(listed(), Some(before + 1));
		set(What::Machine, false);
		assert_eq!(listed(), Some(before));
	}

	fn screen(on: bool) {
		let Ok(mut held) = HELD.lock() else {
			return;
		};

		if let Some((conn, cookies)) = held.take() {
			for (which, cookie) in cookies {
				let (name, path, interface) = SERVICES[which];
				if let Ok(proxy) = Proxy::new(&conn, name, path, interface) {
					let _: zbus::Result<()> = proxy.call("UnInhibit", &(cookie,));
				}
			}
			drop(conn);
		}

		if !on {
			return;
		}

		// No session bus at all (a TTY, a container) — nothing here to ask.
		let Ok(conn) = Connection::session() else {
			return;
		};
		let mut cookies = Vec::new();
		for (which, (name, path, interface)) in SERVICES.iter().enumerate() {
			let Ok(proxy) = Proxy::new(&conn, *name, *path, *interface) else {
				continue;
			};
			if let Ok(cookie) = proxy.call::<_, _, u32>("Inhibit", &(WHO, WHY)) {
				cookies.push((which, cookie));
			}
		}
		if !cookies.is_empty() {
			*held = Some((conn, cookies));
		}
	}
}

// ----------------------------------------------------------------------------
// macOS — a power assertion
// ----------------------------------------------------------------------------
#[cfg(target_os = "macos")]
mod platform {
	use std::ffi::c_void;
	use std::sync::Mutex;

	use objc2_foundation::NSString;

	use super::What;

	type IOPMAssertionID = u32;
	type CFStringRef = *const c_void;

	/// `kIOPMAssertionLevelOn`.
	const LEVEL_ON: u32 = 255;

	/// `kIOPMAssertionTypePreventUserIdleDisplaySleep` — the one `caffeinate -d`
	/// takes. It covers system sleep too: a Mac whose display is held awake does
	/// not idle-suspend underneath it.
	const PREVENT_DISPLAY_SLEEP: &str = "PreventUserIdleDisplaySleep";

	/// `kIOPMAssertionTypePreventUserIdleSystemSleep`, `caffeinate -i`: the
	/// display may go, the machine may not.
	const PREVENT_SYSTEM_SLEEP: &str = "PreventUserIdleSystemSleep";

	/// Shown against the app in `pmset -g assertions`, which is where anyone
	/// wondering why their Mac won't sleep is told to look.
	const WHY: &str = "Ventic is playing a film";

	#[link(name = "IOKit", kind = "framework")]
	extern "C" {
		fn IOPMAssertionCreateWithName(
			assertion_type: CFStringRef,
			level: u32,
			name: CFStringRef,
			id: *mut IOPMAssertionID
		) -> i32;
		fn IOPMAssertionRelease(id: IOPMAssertionID) -> i32;
	}

	static SCREEN: Mutex<Option<IOPMAssertionID>> = Mutex::new(None);
	static MACHINE: Mutex<Option<IOPMAssertionID>> = Mutex::new(None);

	pub fn set(what: What, on: bool) {
		let (slot, kind) = match what {
			What::Screen => (&SCREEN, PREVENT_DISPLAY_SLEEP),
			What::Machine => (&MACHINE, PREVENT_SYSTEM_SLEEP),
		};
		let Ok(mut held) = slot.lock() else {
			return;
		};

		if let Some(id) = held.take() {
			unsafe { IOPMAssertionRelease(id) };
		}

		if !on {
			return;
		}

		// IOKit wants CFStrings and we have Foundation already; the two are the
		// same object (toll-free bridged), so an NSString *is* a CFStringRef and
		// nothing needs converting. Both stay alive for the length of the call,
		// which is all IOPMAssertionCreateWithName needs — it copies them.
		let kind = NSString::from_str(kind);
		let why = NSString::from_str(WHY);
		let mut id: IOPMAssertionID = 0;
		let result = unsafe {
			IOPMAssertionCreateWithName(
				(&*kind as *const NSString).cast(),
				LEVEL_ON,
				(&*why as *const NSString).cast(),
				&mut id
			)
		};
		// kIOReturnSuccess. Anything else left `id` untouched, so there is
		// nothing to release later.
		if result == 0 {
			*held = Some(id);
		}
	}
}

// ----------------------------------------------------------------------------
// Windows — the machine only; the screen is mpv's (see the module doc)
// ----------------------------------------------------------------------------
#[cfg(target_os = "windows")]
mod platform {
	use std::sync::mpsc::{channel, Sender};
	use std::sync::Mutex;

	use super::What;

	const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;
	const ES_CONTINUOUS: u32 = 0x8000_0000;

	#[link(name = "kernel32")]
	extern "system" {
		fn SetThreadExecutionState(flags: u32) -> u32;
	}

	/// The request lasts as long as the thread that made it, so it is given one,
	/// and dropping this is what ends it.
	static HELD: Mutex<Option<Sender<()>>> = Mutex::new(None);

	pub fn set(what: What, on: bool) {
		if what == What::Screen {
			return;
		}
		let Ok(mut held) = HELD.lock() else {
			return;
		};
		*held = on.then(|| {
			let (hold, held) = channel::<()>();
			std::thread::spawn(move || {
				unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
				// Nothing is ever sent: this returns when the other end is dropped.
				let _ = held.recv();
				unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
			});
			hold
		});
	}
}

// ----------------------------------------------------------------------------
// Android — both already covered; see the module doc.
// ----------------------------------------------------------------------------
#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
mod platform {
	pub fn set(_what: super::What, _on: bool) {}
}
