import { platform } from '@tauri-apps/plugin-os'

/**
 * Does the network we're on charge for bytes — mobile data, or a metered
 * hotspot?
 *
 * Only Android can answer. Chromium never implemented
 * `navigator.connection.type` (`effectiveType` is a speed estimate, `saveData` a
 * user setting), so the bit comes from `ConnectivityManager` through the
 * `VenticScreen` bridge in MainActivity. `null` means nothing here can tell,
 * which is every desktop build and `bun run dev` — and the Wi-Fi-only setting
 * stays out of the way there rather than guessing.
 */
export function meteredNetwork(): boolean | null {
  return bridge()?.metered?.() ?? null
}

/**
 * Is this running on a television?
 *
 * Only Android can say: a TV webview's user agent claims Android like any
 * phone's, and the display gives it away no better — this set reports 960dp
 * wide, which is a small laptop as far as any breakpoint is concerned. It comes
 * from `UiModeManager` through the `VenticScreen` bridge. `null` is every other
 * build, where "is it a TV" isn't a question worth guessing at.
 */
export function isTv(): boolean | null {
  return bridge()?.tv?.() ?? null
}

/** One drive Android knows about. `free` is bytes. */
export interface StorageVolume {
  name: string
  path: string
  free: number
  /**
   * False for a drive that is plugged in and mounted but that Android refuses
   * to give this app a folder on — an NTFS stick in a TV, mounted read-only.
   * It has no `path` and nothing can be written to it; it is in the list so the
   * screen can say why, rather than showing nothing at all.
   */
  writable: boolean
  /**
   * Largest single file this drive accepts, or 0 when nothing caps it. 4 GiB on
   * FAT32, which is what a TV formats a stick as when its kernel supports
   * nothing else — so a film over that has to be kept off the drive rather than
   * failing at the last byte. Measured by MainActivity, not inferred.
   */
  maxFile: number
}

/**
 * The drives downloads can be sent to, built-in storage first and a plugged-in
 * USB stick or card after it. `null` everywhere else, where the platform has a
 * folder chooser and any path at all will do — Android has neither: it offers
 * no directory picker, and the only paths it will let us write are the app's
 * own folder on each volume (see MainActivity).
 *
 * Read once when asked, not watched: a drive plugged in later shows up the next
 * time the Storage screen is opened.
 */
export function storageVolumes(): StorageVolume[] | null {
  const json = bridge()?.volumes?.()
  if (!json)
    return null
  try {
    return JSON.parse(json) as StorageVolume[]
  }
  catch {
    return null
  }
}

/**
 * Send the user to Android's storage settings, where a drive can be erased and
 * formatted in whatever this device supports — the only reliable answer to "what
 * format does this box take", since no app can read that (see MainActivity).
 *
 * False when there is no such screen to open, and everywhere that isn't Android.
 */
export function openStorageSettings(): boolean {
  return bridge()?.openStorageSettings?.() ?? false
}

/** How the APK download started by `installApk` is going. */
export interface ApkInstall {
  status: 'downloading' | 'installing' | 'failed' | 'idle'
  /** 0–1, or undefined until the server says how big the file is. */
  progress?: number
}

/** Google Play, as it records itself against everything it installs. */
const PLAY_STORE = 'com.android.vending'

/**
 * Did Google Play put this copy here?
 *
 * One APK answers both distributions, so this is what decides where an update
 * comes from — and the two routes are not interchangeable. Play re-signs what it
 * ships, so the package on ventic.tv carries a different key and Android refuses
 * it as an upgrade: a self-update on a Play install would download a hundred
 * megabytes and die at the last screen with "App not installed" and no reason
 * given. Play also forbids an app it distributes from updating itself by any
 * other route.
 *
 * False for a sideload, an `adb install`, a device that has forgotten, and every
 * desktop build — all of which are the copies that do update themselves.
 */
export function fromPlayStore() {
  return bridge()?.installer?.() === PLAY_STORE
}

/**
 * Open this app's Play Store listing, which is a Play install's whole answer to
 * an update. False when there is no Play on the device to open.
 */
export function openStore() {
  return bridge()?.openStore?.() ?? false
}

/**
 * Can this build fetch a new APK and open the installer on it? Android only —
 * everywhere else updating is the Tauri updater plugin's, or nobody's.
 *
 * A Play install is Android and still says no: it *could*, and it must not. The
 * gate is here rather than at the one call site so that a second caller can't
 * miss it — Kotlin refuses one too, for a reader rather than for us.
 */
export function canInstallApk() {
  return !!bridge()?.installUpdate && !fromPlayStore()
}

/**
 * Start downloading `url` and hand it to Android's package installer when it
 * lands. Empty string when the download started; otherwise why it didn't —
 * `permission` means the user has been sent to the "install unknown apps"
 * switch and can try again once they have flipped it.
 */
export type ApkProblem = '' | 'permission' | 'insecure' | 'unavailable' | 'failed' | 'store'

export function installApk(url: string): ApkProblem {
  return (bridge()?.installUpdate?.(url) ?? 'unavailable') as ApkProblem
}

/** Where that download has got to. Polled; see MainActivity's `updateProgress`. */
export function apkProgress(): ApkInstall {
  try {
    return JSON.parse(bridge()?.updateProgress?.() || '{}') as ApkInstall
  }
  catch {
    return { status: 'failed' }
  }
}

/** A copy into the shared Downloads, as MainActivity's `savingProgress` reports it. */
export interface Saving {
  status: 'idle' | 'copying' | 'done' | 'failed'
  name?: string
  /** 0–1. */
  progress?: number
}

/**
 * Can a finished download be copied into the shared Downloads folder, where a
 * file manager or a computer over USB can reach it? Android 10 and up; the
 * desktop has "Open folder" instead, its downloads being in a folder of the
 * user's own already.
 */
export function canSaveToDownloads() {
  return !!bridge()?.canSave?.()
}

/** Start that copy. Empty when it started; otherwise why not. */
export function saveToDownloads(path: string): '' | 'busy' | 'unsupported' | 'missing' {
  return (bridge()?.saveToDownloads?.(path) ?? 'unsupported') as '' | 'busy' | 'unsupported' | 'missing'
}

/** Where that copy has got to. Polled, like `apkProgress`. */
export function savingProgress(): Saving {
  try {
    return JSON.parse(bridge()?.savingProgress?.() || '{}') as Saving
  }
  catch {
    return { status: 'failed' }
  }
}

/** What the two below answer: what was asked for, or why not. */
export interface SharedBackup {
  /** Where it was written, as a person would look for it. */
  file?: string
  text?: string
  /** `permission` has just been asked for, before Android 10; `missing` is nothing this install can read. */
  problem?: string
}

/**
 * Write the backup into Android's shared Downloads, where uninstalling Ventic
 * leaves it. The documents folder it goes to everywhere else is the app's own
 * there, and is deleted with the app.
 */
export function shareBackup(text: string): SharedBackup {
  return JSON.parse(bridge()?.saveBackup?.(text) ?? '{"problem":"unsupported"}') as SharedBackup
}

/**
 * Read that file back. `missing` after a reinstall even though it is there:
 * from Android 10 a file is only readable by the install that wrote it, and the
 * system's file picker is the way to the rest.
 */
export function sharedBackup(): SharedBackup {
  return JSON.parse(bridge()?.savedBackup?.() ?? '{"problem":"missing"}') as SharedBackup
}

/** Is there an app on this Android to choose a backup with? A television often has none. */
export function canPickBackup() {
  return !!bridge()?.canPickBackup?.()
}

/**
 * Is this the Android app at all — phone or television? The bridge below is
 * installed by MainActivity before the page loads and by nothing else.
 */
export function onAndroid() {
  return !!bridge()
}

/**
 * Put the app behind whatever is next, as Back at the root does on Android:
 * the task is backgrounded rather than finished, because a finished activity
 * in a process Android kept alive is the crash described in MainActivity.
 * A no-op everywhere else.
 */
export function backgroundApp() {
  bridge()?.leave?.()
}

/**
 * The player is up, or gone: MainActivity takes the media keys — a remote's
 * play/pause, a headset's button — for the page while it is, and leaves them
 * to whatever app owns them otherwise. A phone's WebView never hands them to
 * the page at all, so without this they went to the last app that played
 * something, which could start it under the film. A no-op off Android.
 */
export function holdMediaKeys(on: boolean) {
  bridge()?.mediaKeys?.(on)
}

/** MainActivity's `Screen`, present only inside the Android app. */
function bridge() {
  return (globalThis as {
    VenticScreen?: {
      metered?: () => boolean
      volumes?: () => string
      tv?: () => boolean
      openStorageSettings?: () => boolean
      installUpdate?: (url: string) => string
      updateProgress?: () => string
      installer?: () => string
      openStore?: () => boolean
      leave?: () => void
      mediaKeys?: (on: boolean) => void
      canSave?: () => boolean
      saveToDownloads?: (path: string) => string
      savingProgress?: () => string
      saveBackup?: (text: string) => string
      savedBackup?: () => string
      canPickBackup?: () => boolean
    }
  }).VenticScreen
}

/**
 * Is this one of the three desktop builds — a real window, a shell, a webview
 * with a zoom of its own?
 *
 * The odd ones out are Android, which has none of that, and `bun run dev` in a
 * browser, where `platform()` throws because there is no Tauri under it at all.
 */
export function isDesktop() {
  try {
    return platform() === 'linux' || platform() === 'windows' || platform() === 'macos'
  }
  catch {
    return false
  }
}

/**
 * Can this OS show a folder in a file manager?
 *
 * Android can't, twice over: downloads land in a folder only this app is
 * allowed to read, and the shell plugin's `open` shells out to `xdg-open`/`gio`
 * — binaries that don't exist there, so every call fails with ENOENT. The
 * buttons are hidden rather than left to error.
 */
export function canOpenFolder() {
  return isDesktop()
}
