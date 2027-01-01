package com.ventic.app

import android.Manifest
import android.app.DownloadManager
import android.content.ContentUris
import android.content.ContentValues
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Uri
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Process
import android.os.StatFs
import android.os.storage.StorageManager
import android.provider.MediaStore
import android.provider.Settings
import android.view.KeyEvent
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.annotation.RequiresApi
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.OutputStream

class MainActivity : TauriActivity() {
  private var web: WebView? = null
  private var player: VenticPlayer? = null

  companion object {
    /** Largest file FAT32 can address: 4 GiB, less one byte. */
    private const val FAT32_MAX = 4L * 1024 * 1024 * 1024 - 1

    /** The new build, in this app's own folder — nothing else may read it. */
    private const val UPDATE_APK = "update.apk"

    /** Scratch file `probeFileLimit` grows to find a drive's maximum file size. */
    private const val SIZE_PROBE = ".ventic-size-probe"

    /** Google Play, as it records itself against everything it installs. */
    private const val PLAY_STORE = "com.android.vending"

    /** The backup, in the shared Downloads under Ventic/ (`FILE` in pages/settings/account.vue). */
    private const val BACKUP = "ventic-backup.json"

    /** What a television answers an intent with when it has no app for it: a toast. */
    private val TV_STUBS = setOf("com.android.tv.frameworkpackagestubs", "com.google.android.tv.frameworkpackagestubs")
  }

  /**
   * The largest file each volume can hold, by path, once measured.
   *
   * A mounted volume's maximum file size cannot change, so this is asked once
   * per drive per process rather than on every `volumes()` call — which the
   * downloads store makes every ten seconds, for free space that *does* move.
   */
  private val fileLimits = java.util.concurrent.ConcurrentHashMap<String, Long>()

  /** Volumes with a probe already in flight, so ten seconds later starts no second one. */
  private val probing = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

  /** DownloadManager's id for the APK being fetched, or -1 for none. */
  private var updateId = -1L

  /**
   * Measure a drive's maximum file size, off the calling thread.
   *
   * There is no way to ask a filesystem this but to try it, and the try is not
   * cheap: on a filesystem with no sparse files — exFAT and FAT32, which is
   * every SD card — `setLength` really does allocate four gigabytes, taking
   * minutes on removable flash. That must not happen on the JavaBridge thread.
   * Every `@JavascriptInterface` call is *synchronous*: the WebView's renderer
   * blocks on an IPC until Kotlin returns, so a slow one here is a frozen page,
   * and one on a ten-second timer is an app that never comes back. That was
   * issue #30 — see docs/android-unkillable-process.md.
   */
  private fun probeFileLimit(dir: java.io.File) {
    if (!probing.add(dir.path)) return
    Thread {
      val probe = java.io.File(dir, SIZE_PROBE)
      // Wrapped, because an uncaught exception on a thread of our own takes the
      // whole process with it — Android's default handler kills the app for any
      // thread, not just the main one. A drive we cannot measure reports no
      // limit, which is what it reported before there was a probe at all.
      val limit = runCatching {
        try {
          java.io.RandomAccessFile(probe, "rw").use { it.setLength(FAT32_MAX + 1) }
          0L
        } catch (e: java.io.IOException) {
          FAT32_MAX
        } finally {
          probe.delete()
        }
      }.getOrDefault(0L)
      fileLimits[dir.path] = limit
      probing.remove(dir.path)
    }.apply { isDaemon = true; name = "ventic-fs-probe" }.start()
  }

  /**
   * Delete a probe file an earlier run was killed in the middle of.
   *
   * `probeFileLimit`'s `finally` cannot run through a SIGKILL, and what it
   * leaves behind is 4 GiB of nothing that Android reports as the app's own
   * storage — the "4.3 GB on a fresh install" half of issue #30. Cheap to do,
   * and the only thing that clears it off a phone that already has one.
   */
  private fun clearStaleProbes() {
    for (dir in runCatching { getExternalFilesDirs(null) }.getOrNull().orEmpty().filterNotNull()) {
      runCatching { java.io.File(dir, SIZE_PROBE).delete() }
    }
  }

  /** Whether the installer has already been opened for that file. */
  private var updateHandedOver = false

  /**
   * The one file being copied into the shared Downloads (`saveToDownloads`),
   * read by `savingProgress` from the JavaBridge thread while the copy runs on
   * its own: idle, copying, done or failed.
   */
  @Volatile private var saveStatus = "idle"
  @Volatile private var saveName = ""
  @Volatile private var saveDone = 0L
  @Volatile private var saveTotal = 0L

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    // DownloadService runs whether or not this is granted — the permission only
    // decides whether its notification is drawn, and that notification is the
    // only sign a background download is still going. Asked once, at launch,
    // because nothing here knows when a download is about to start.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
      checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) {
      requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 0)
    }

    onBackPressedDispatcher.addCallback(this, backToPage)

    clearStaleProbes()
  }

  /**
   * Both halves of keeping downloads alive off screen — see DownloadService.
   *
   * `onResume`, because Android is free to stop an idle background service while
   * we are away, and `onPause`, because a service may only promote itself to a
   * foreground service while its app still counts as foreground (API 31+), and
   * this is the last moment at which that is true.
   */
  override fun onResume() {
    super.onResume()
    nudgeDownloads()
  }

  override fun onPause() {
    super.onPause()
    nudgeDownloads()
  }

  private fun nudgeDownloads() {
    // Never worth a crash on the way out of the app: without it downloads simply
    // stop when the app does, which is where this started.
    runCatching { startService(Intent(this, DownloadService::class.java)) }
  }

  override fun onWebViewCreate(webView: WebView) {
    web = webView

    // Playback is ExoPlayer (Player.kt), but the <video> element is still the
    // fallback if that bridge ever fails to come up. The webview won't start one
    // with sound until it has seen a gesture *it* handled, and every gesture on
    // the way to a film — a card, a menu row, the play button — is one the page
    // handled, so none of them count. Without this a film opens and sits paused.
    webView.settings.mediaPlaybackRequiresUserGesture = false

    // ExoPlayer's picture is a SurfaceView underneath this webview, so the page
    // has to be able to show through to it. Only the player route ever makes
    // itself transparent (see MpvPlayer.vue); every other screen paints its own
    // background as before, so nothing else changes.
    //
    // Posted, not called: wry hands the webview to this hook and only *then*
    // applies `backgroundColor` from tauri.conf.json (main_pipe.rs), so a plain
    // call here is overwritten by the ground colour a few lines later and the
    // webview is opaque for the life of the process — a film plays with sound,
    // subtitles and a clock, and the picture is never seen. The post runs after
    // wry's whole create block. The window keeps its own ventic_ground behind
    // the page, which is what the desktop asks `backgroundColor` for anyway.
    //
    // Focus goes in the same post. Nothing gives the webview focus at launch,
    // so the remote's first press was spent by Android moving it there and
    // never reached the page — measured on the set: no keydown for the first
    // DOWN after a cold start, `document.hasFocus()` false until it, and the
    // second press the first to move anything. Every launch began with one.
    webView.post {
      webView.setBackgroundColor(Color.TRANSPARENT)
      webView.requestFocus()
    }

    // A TV reports a 960dp-wide display (1080p at density 2), so the page lays
    // itself out as if on a small laptop and every card, control and line of
    // text arrives at twice the size it wants to be on a screen across the room.
    // Widening the viewport is what un-zooms it: the layout gets 1280px to work
    // with, which is also the width the desktop layout is designed around. The
    // page asks for that width itself (see isTv in utils/platform.ts) — the meta
    // tag it sets is ignored unless the wide viewport is enabled here.
    if (isTv()) {
      webView.settings.useWideViewPort = true
      // Both, or the width does nothing useful: the first lets the page ask for
      // a viewport wider than the display, the second scales that viewport down
      // to fit. With only the first, the layout is 1280 wide and the right 320
      // of it is simply off the side of the screen.
      webView.settings.loadWithOverviewMode = true
    }

    webView.addJavascriptInterface(Screen(), "VenticScreen")
    player = VenticPlayer(this).also { webView.addJavascriptInterface(it, "VenticPlayer") }
  }

  /** Is this a television rather than a phone? Android's own answer, not a guess. */
  private fun isTv(): Boolean =
    getSystemService(android.app.UiModeManager::class.java)?.currentModeType ==
      android.content.res.Configuration.UI_MODE_TYPE_TELEVISION

  override fun onDestroy() {
    player?.release()
    player = null
    // Closing the app stops its downloads; backgrounding it does not. The other
    // way round leaves a notification the user has no way to get rid of, and the
    // engine resumes every torrent where it left off on the next launch anyway.
    runCatching { stopService(Intent(this, DownloadService::class.java)) }
    super.onDestroy()

    // And then take the process with it, because a half-live one is worse than
    // no process at all: wry starts the Rust side once per process and never
    // again (see `leave`), so an activity that is really gone must not leave the
    // event loop, the tokio runtime and a librqbit session holding port 3030
    // behind for the next launch to attach itself to. `run()` is written for a
    // cold start and only for a cold start; this is what guarantees it gets one.
    //
    // `isFinishing` keeps it off the path where Android is destroying the
    // activity in order to rebuild it — a configuration change, or reclaiming a
    // backgrounded app it means to restore.
    if (isFinishing && !isChangingConfigurations) {
      Process.killProcess(Process.myPid())
    }
  }

  /**
   * The things the page cannot ask for itself: a WebView implements neither the
   * Fullscreen API nor `screen.orientation.lock`, so the player calls in here
   * when it opens and again when it closes — and Chromium never shipped
   * `navigator.connection.type`, so nor can it tell mobile data from Wi-Fi.
   *
   * Nothing but our own frontend is ever loaded into this webview, which is what
   * makes `installUpdate` acceptable here: it is https-only and ends at the
   * system installer, which asks the user and refuses anything not signed with
   * this app's key. Nothing in here reads anything belonging to the user.
   */
  /**
   * Open the installer on the APK we just downloaded.
   *
   * A `content://` URI through the FileProvider, because a `file://` one has
   * been a FileUriExposedException since API 24 — the package installer is
   * another app, and this is how a file is lent to one.
   */
  private fun installApk() {
    val file = java.io.File(getExternalFilesDir(null), UPDATE_APK)
    runCatching {
      startActivity(
        Intent(Intent.ACTION_VIEW)
          .setDataAndType(
            FileProvider.getUriForFile(this, "$packageName.fileprovider", file),
            "application/vnd.android.package-archive",
          )
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK),
      )
    }
  }

  /**
   * The per-app "install unknown apps" switch, which is the only thing standing
   * between a downloaded APK and the installer.
   *
   * Two fallbacks, for the same reason `openStorageSettings` has one: a set-top
   * box often ships a cut-down Settings, and a dead button on a TV is worse than
   * a general settings screen the user can find their way around.
   */
  private fun askInstallPermission() {
    val intents = mutableListOf<Intent>()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      intents.add(
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")),
      )
      intents.add(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES))
    }
    intents.add(Intent(Settings.ACTION_SECURITY_SETTINGS))
    intents.add(Intent(Settings.ACTION_SETTINGS))
    for (intent in intents) {
      if (runCatching { startActivity(intent) }.isSuccess) return
    }
  }

  /**
   * Write a file into the shared Downloads, under Ventic/, and answer with its
   * entry there. MediaStore, so API 29 and up, and no permission.
   *
   * Written whole or not at all: one that fails halfway takes its half-written
   * entry with it rather than leaving a broken film in the user's Downloads.
   * A name already taken comes out as "name (1)", which is Android's doing.
   */
  @RequiresApi(Build.VERSION_CODES.Q)
  private fun shareFile(name: String, write: (OutputStream) -> Unit): Uri {
    val type = MimeTypeMap.getSingleton()
      .getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"
    val entry = contentResolver.insert(
      MediaStore.Downloads.EXTERNAL_CONTENT_URI,
      ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, name)
        put(MediaStore.MediaColumns.MIME_TYPE, type)
        put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/Ventic")
        // Hidden from other apps until the last byte is in.
        put(MediaStore.MediaColumns.IS_PENDING, 1)
      },
    ) ?: error("MediaStore refused the entry")
    return runCatching {
      contentResolver.openOutputStream(entry)!!.use(write)
      contentResolver.update(entry, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
      entry
    }.onFailure { runCatching { contentResolver.delete(entry, null, null) } }.getOrThrow()
  }

  /**
   * The backups this install has in the shared Downloads, newest first. Only
   * ever this install's: what one before an uninstall wrote is still there, but
   * Android no longer says so — see `savedBackup`.
   */
  @RequiresApi(Build.VERSION_CODES.Q)
  private fun backupEntries(): List<Uri> {
    val entries = mutableListOf<Uri>()
    contentResolver.query(
      MediaStore.Downloads.EXTERNAL_CONTENT_URI,
      arrayOf(MediaStore.MediaColumns._ID),
      "${MediaStore.MediaColumns.RELATIVE_PATH} = ? AND ${MediaStore.MediaColumns.DISPLAY_NAME} LIKE ?",
      arrayOf("${Environment.DIRECTORY_DOWNLOADS}/Ventic/", "${BACKUP.substringBefore('.')}%"),
      "${MediaStore.MediaColumns._ID} DESC",
    )?.use { rows ->
      while (rows.moveToNext()) {
        entries += ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, rows.getLong(0))
      }
    }
    return entries
  }

  /** The same file before API 29, where shared storage is a path and a permission. */
  @Suppress("DEPRECATION")
  private fun backupFile() =
    File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Ventic/$BACKUP")

  /** That permission, asked for when it is missing. True from API 29, which has no use for it. */
  private fun mayUseDownloads(): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) return true
    if (checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED) return true
    runOnUiThread { requestPermissions(arrayOf(Manifest.permission.WRITE_EXTERNAL_STORAGE), 0) }
    return false
  }

  inner class Screen {
    /** The player is up (or gone) — see `dispatchKeyEvent`, and `holdMediaKeys` in platform.ts. */
    @JavascriptInterface
    fun mediaKeys(on: Boolean) {
      holdingMedia = on
    }

    /**
     * Does the network we are on charge for bytes? True for mobile data and for
     * a metered Wi-Fi hotspot, which is the distinction a data cap actually
     * cares about — and the one `navigator.connection` cannot make. False when
     * there is no network at all, where nothing is downloading anyway.
     */
    @JavascriptInterface
    fun metered(): Boolean =
      getSystemService(ConnectivityManager::class.java)?.isActiveNetworkMetered ?: false

    /**
     * Is this a television? The page can't tell — a TV webview's user agent says
     * Android like any phone's — and the difference decides how wide the layout
     * should be and which controls are worth showing at all.
     */
    @JavascriptInterface
    fun tv(): Boolean = isTv()

    /**
     * BACK with nothing left to go back to, as the page decides it (see
     * `back()` in plugins/dpad.client.ts). The page hears every BACK once it
     * has registered tauri's `back-button` listener — see `backToPage` for the
     * press that can arrive before then — so this is the one thing it cannot
     * do for itself: put the app behind whatever is next. Never `finish()`;
     * see `leave()`.
     */
    @JavascriptInterface
    fun leave() {
      runOnUiThread { this@MainActivity.leave() }
    }

    /**
     * Every drive this app may write a film to, as JSON — the built-in storage
     * and whatever is plugged into the USB port. A TV box ships with a couple of
     * gigabytes to its name, so a stick is often the only thing on it that can
     * hold one at all, and there is no folder chooser on Android to find it with.
     *
     * Only the app's own directory on each volume qualifies. Everything else on
     * a removable drive is reachable through SAF alone, which hands back a
     * `content://` URI, and the torrent engine writes through a file path; these
     * also need no permission. The catch is the usual one for app-specific
     * storage: uninstalling takes the downloads with it.
     *
     * A drive we cannot write to is listed too, with `writable` false and no
     * path. `getExternalFilesDirs` drops a volume whose folder it failed to
     * create and says nothing about it, which is exactly what an NTFS stick in a
     * TV is: mounted read-only, because these kernels can only read NTFS. Left
     * out, a stick the box itself lists everywhere is missing here for no
     * visible reason; listed, the storage screen can say "format it as exFAT".
     */
    @JavascriptInterface
    fun volumes(): String {
      val storage = getSystemService(StorageManager::class.java)
      val out = JSONArray()
      val usable = HashSet<String?>()
      for (dir in getExternalFilesDirs(null).filterNotNull()) {
        // A card slot with nothing in it still gets an entry, pointing at a path
        // that isn't there.
        if (Environment.getExternalStorageState(dir) != Environment.MEDIA_MOUNTED) continue
        val volume = runCatching { storage?.getStorageVolume(dir) }.getOrNull()
        // Built-in storage is the one volume with no UUID, and never removable,
        // so it can't be mistaken for a stick below.
        usable.add(volume?.uuid)
        val name = runCatching { volume?.getDescription(this@MainActivity) }.getOrNull() ?: dir.path
        val free = runCatching { StatFs(dir.path).availableBytes }.getOrDefault(0L)
        out.put(
          JSONObject().put("name", name).put("path", dir.path).put("free", free)
            .put("writable", true).put("maxFile", maxFile(dir, free, volume?.isRemovable == true)),
        )
      }

      for (volume in runCatching { storage?.storageVolumes }.getOrNull().orEmpty()) {
        if (!volume.isRemovable || volume.uuid in usable) continue
        // Every way a drive can be plugged in and useless, because each one
        // looks identical from the sofa — nothing appears. `mounted` is here
        // because a read-only mount often reports itself as plain mounted and
        // only fails at the mkdir, and `unmountable` because a TV that has no
        // driver for the filesystem never gets as far as a mount at all.
        if (volume.state !in setOf(
            Environment.MEDIA_MOUNTED,
            Environment.MEDIA_MOUNTED_READ_ONLY,
            Environment.MEDIA_UNMOUNTABLE,
            Environment.MEDIA_NOFS,
          )
        ) {
          continue
        }
        val name = runCatching { volume.getDescription(this@MainActivity) }.getOrNull()
        out.put(
          JSONObject().put("name", name ?: "USB drive").put("path", "").put("free", 0)
            .put("writable", false).put("maxFile", 0),
        )
      }
      return out.toString()
    }

    /**
     * The largest single file this drive will hold, or 0 for "no limit worth
     * mentioning". FAT32 stops at 4 GiB, and FAT32 is what a TV formats a stick
     * as when its kernel has nothing better — so this is the common case, not an
     * exotic one, and a film that goes over it fails halfway through the
     * download with an error from the middle of the engine.
     *
     * Measured, not guessed: nothing an app is allowed to read says what
     * filesystem a volume holds (SELinux blocks /proc/filesystems, FUSE hides
     * the type of the mount). Growing an empty file past the limit answers it in
     * one syscall — the length is metadata on every filesystem here, so this
     * writes no data and takes no measurable time.
     */
    private fun maxFile(dir: java.io.File, free: Long, removable: Boolean): Long {
      // Under a cap there isn't room to reach, the cap decides nothing, and this
      // also keeps a full disk from reading as a small-file limit.
      if (free <= FAT32_MAX) return 0L
      // Built-in storage is never FAT32 and cannot be: Android needs POSIX
      // permissions, SELinux xattrs and hard links out of /data, none of which
      // FAT has. So the only drive worth the probe below is a removable one, and
      // a phone with no card slot never pays for this at all.
      if (!removable) return 0L
      fileLimits[dir.path]?.let { return it }
      probeFileLimit(dir)
      // Until the probe answers, no limit — which is the right guess, since
      // every filesystem but FAT32 has none, and the caller re-reads this every
      // ten seconds anyway. Claiming a 4 GiB cap we haven't measured would hide
      // films the drive can hold perfectly well.
      return 0L
    }

    /**
     * Android's own storage screen, where a drive can be erased and formatted.
     *
     * This is the whole answer to "what format does my stick need". An app can
     * neither format a drive nor adopt one — both are system-only — but the
     * system's own wizard reformats it in whatever this device actually
     * supports, which no app can work out for itself: `/proc/filesystems` is
     * denied to us by SELinux, and FUSE hides the real type of a mounted volume.
     * So we hand the user to the one screen that knows, rather than guessing a
     * filesystem name at them.
     *
     * False if nothing handles either intent, and the caller keeps its written
     * instructions on screen instead.
     */
    @JavascriptInterface
    fun openStorageSettings(): Boolean {
      // The generic settings screen is a poor second, but it beats a dead
      // button on a set-top box that ships its own cut-down Settings.
      for (action in listOf(Settings.ACTION_INTERNAL_STORAGE_SETTINGS, Settings.ACTION_SETTINGS)) {
        val ok = runCatching { startActivity(Intent(action)) }.isSuccess
        if (ok) return true
      }
      return false
    }

    /**
     * Which app put this one on the device: "com.android.vending" for Google
     * Play, a file manager or another store for a sideload, and "" when Android
     * will not say — an `adb install`, or a device that has forgotten.
     *
     * The whole update path turns on this one string, because one artifact
     * cannot know in advance where it will end up. A copy Play installed may not
     * replace itself — Play forbids an app it distributes from updating by any
     * other route, and it would fail anyway, since Play re-signs what it ships
     * and Android refuses an upgrade signed with a different key. So a Play
     * install is sent to the store listing, and every other copy fetches the APK
     * exactly as before.
     */
    @JavascriptInterface
    fun installer(): String = runCatching {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        packageManager.getInstallSourceInfo(packageName).installingPackageName
      } else {
        @Suppress("DEPRECATION")
        packageManager.getInstallerPackageName(packageName)
      }
    }.getOrNull() ?: ""

    /**
     * Open this app's Play Store page — the whole of what a Play install does
     * about an update, since Play itself has usually done it already.
     *
     * `market://` first, so it lands in the Play app rather than a browser; the
     * https form covers a device where Play is disabled or was never there.
     * False when neither opens and the caller keeps its own text on screen —
     * same shape as `openStorageSettings`, and for the same reason: a dead
     * button on a television is worse than none.
     */
    @JavascriptInterface
    fun openStore(): Boolean {
      for (uri in listOf(
        "market://details?id=$packageName",
        "https://play.google.com/store/apps/details?id=$packageName",
      )) {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(uri))
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (runCatching { startActivity(intent) }.isSuccess) return true
      }
      return false
    }

    /**
     * Fetch a new build of Ventic and hand it to Android's package installer.
     *
     * There is no updater plugin on Android and there could not be one: an app
     * cannot overwrite its own APK, only ask the system to install one, and the
     * install is a screen the user confirms. So this is the whole of it —
     * download the file, then open the installer on it — and the "keeps your
     * library" part is Android's, not ours: the package manager only replaces a
     * package with one signed by the same key, and keeps its data when it does.
     *
     * DownloadManager rather than a thread and a stream: it survives this
     * activity, follows the redirect chain from the release URL, and puts a
     * progress notification in the shade for free.
     *
     * Returns "" when the download has started, or the reason it did not —
     * "permission" for the one the user has to grant on a settings screen we
     * have just opened for them.
     */
    @JavascriptInterface
    fun installUpdate(url: String): String {
      // A Play install updates through Play and nothing here may change that —
      // see `installer`. The page already knows and offers the store instead, so
      // this is unreachable from our own UI; it is here because it is the copy of
      // the rule that lives in the APK, where a policy review can read it without
      // unpacking the JavaScript bundle.
      if (installer() == PLAY_STORE) return "store"

      // The installer refuses to hear from an app that is not on the "install
      // unknown apps" list (API 26+), and that switch is the user's to flip on a
      // screen only the system can show. Asked here rather than at launch,
      // because this is the one moment it means anything.
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !packageManager.canRequestPackageInstalls()) {
        runOnUiThread { askInstallPermission() }
        return "permission"
      }
      // The bytes about to be handed to the package installer, so: TLS or
      // nothing. (Android's own signature check would reject a swapped-in APK
      // anyway — this is the belt to that braces.)
      if (!url.startsWith("https://")) return "insecure"

      // A cancelled install prompt leaves a perfectly good file behind, and BACK
      // on a remote is one keypress from cancelling one — so offer that file
      // again rather than fetching a hundred megabytes a second time. The flag
      // is only ever set once a download finished, which makes it exactly the
      // question "is the APK already here".
      if (updateHandedOver) {
        updateHandedOver = false
        return ""
      }

      val manager = getSystemService(DownloadManager::class.java) ?: return "unavailable"
      // Whatever a previous attempt left behind, including a half-written file
      // from a download that was cancelled mid-flight.
      if (updateId >= 0) runCatching { manager.remove(updateId) }
      updateId = -1L
      updateHandedOver = false
      runCatching { java.io.File(getExternalFilesDir(null), UPDATE_APK).delete() }

      return runCatching {
        updateId = manager.enqueue(
          DownloadManager.Request(Uri.parse(url))
            .setTitle("Ventic")
            .setDescription("Downloading the update")
            .setDestinationInExternalFilesDir(this@MainActivity, null, UPDATE_APK)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED),
        )
        ""
      }.getOrElse { "failed" }
    }

    /**
     * How that download is going, as JSON: `status` is one of downloading,
     * installing, failed or idle, and `progress` is 0–1 where the server said
     * how big the file is.
     *
     * Opening the installer happens here, on the poll that sees the download
     * finish, rather than from a broadcast receiver: from API 29 a background
     * process may not start an activity at all, so the attempt would be
     * swallowed exactly when the user is not looking. Polled, it fires the next
     * time they are — and the completed download's own notification installs it
     * too, for the times they get there first.
     */
    @JavascriptInterface
    fun updateProgress(): String {
      val manager = getSystemService(DownloadManager::class.java)
      if (updateId < 0 || manager == null) return JSONObject().put("status", "idle").toString()

      val out = JSONObject()
      manager.query(DownloadManager.Query().setFilterById(updateId)).use { row ->
        if (!row.moveToFirst()) return out.put("status", "failed").toString()
        val done = row.getLong(row.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR))
        // -1 until the server sends a length, which is what makes the bar
        // indeterminate rather than stuck at zero.
        val total = row.getLong(row.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES))
        if (total > 0) out.put("progress", done.toDouble() / total)

        val state = row.getInt(row.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))
        if (state == DownloadManager.STATUS_SUCCESSFUL && !updateHandedOver) {
          updateHandedOver = true
          runOnUiThread { installApk() }
        }
        out.put(
          "status",
          when (state) {
            DownloadManager.STATUS_SUCCESSFUL -> "installing"
            DownloadManager.STATUS_FAILED -> "failed"
            else -> "downloading"
          },
        )
      }
      return out.toString()
    }

    /**
     * Copy a downloaded file into the shared Downloads folder, under Ventic/,
     * where a file manager, a computer over USB or another player finds it and
     * uninstalling the app doesn't take it (issue #40).
     *
     * A copy, never a move: the engine keeps seeding and resuming from its own,
     * and a file in shared storage belongs to this *install* — after a reinstall
     * Ventic could no longer delete or resume one it had moved there. So the
     * download folder stays where it is and this is an export.
     *
     * MediaStore from API 29, which needs no permission at all. Below that
     * shared storage wants WRITE_EXTERNAL_STORAGE, which this app does not ask
     * for, so it answers "unsupported" and the page never offers the button
     * (`canSaveToDownloads`). Only a file in one of the app's own folders is
     * copied: the page names it, and nothing else on the device is ours to
     * hand out.
     *
     * A film is gigabytes, so the copy runs on a thread of its own — every call
     * in here blocks the page until it returns — and the page polls
     * `savingProgress`, as it does `updateProgress`. Returns "" when it started,
     * or why not: busy, unsupported, missing.
     */
    @JavascriptInterface
    fun saveToDownloads(path: String): String {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return "unsupported"
      if (saveStatus == "copying") return "busy"
      val file = runCatching { java.io.File(path).canonicalFile }.getOrNull() ?: return "missing"
      val ours = (getExternalFilesDirs(null).toList() + externalCacheDirs.toList() + listOf(filesDir, cacheDir))
        .filterNotNull()
        .mapNotNull { runCatching { it.canonicalPath + java.io.File.separator }.getOrNull() }
      if (!file.isFile || ours.none { file.path.startsWith(it) }) return "missing"

      saveName = file.name
      saveDone = 0L
      saveTotal = file.length()
      saveStatus = "copying"
      Thread {
        // Wrapped whole, for the reason `probeFileLimit` is: an uncaught
        // exception on a thread of our own kills the app.
        saveStatus = runCatching {
          shareFile(file.name) { out ->
            file.inputStream().use { input ->
              val buffer = ByteArray(1 shl 20)
              while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                out.write(buffer, 0, n)
                saveDone += n
              }
            }
          }
          "done"
        }.getOrDefault("failed")
      }.apply { isDaemon = true; name = "ventic-save" }.start()
      return ""
    }

    /**
     * Keep the backup in the shared Downloads, where an uninstall leaves it.
     *
     * The documents folder every other platform uses is, on Android, the app's
     * own (tauri's PathPlugin answers `getExternalFilesDir`), so it was deleted
     * with the app: gone at the one moment anybody needs it, and in a folder no
     * file manager may open before that.
     *
     * Answers JSON: `file`, where it went, or `problem` — "permission" before
     * API 29 when it has just been asked for, or what went wrong. The new one is
     * whole on the disk before the old one goes, because a box that is out of
     * space is exactly where this gets pressed.
     */
    @JavascriptInterface
    fun saveBackup(text: String): String {
      val answer = JSONObject()
      if (!mayUseDownloads()) return answer.put("problem", "permission").toString()
      return runCatching {
        val name = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          val old = backupEntries()
          val entry = shareFile(BACKUP) { it.write(text.toByteArray()) }
          // The old one's name is free once it is gone, unless a file from
          // before a reinstall has it, which is not ours to touch.
          for (uri in old) runCatching { contentResolver.delete(uri, null, null) }
          if (old.isNotEmpty()) runCatching {
            contentResolver.update(entry, ContentValues().apply { put(MediaStore.MediaColumns.DISPLAY_NAME, BACKUP) }, null, null)
          }
          contentResolver.query(entry, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)
            ?.use { if (it.moveToFirst()) it.getString(0) else null } ?: BACKUP
        } else {
          val file = backupFile()
          file.parentFile?.mkdirs()
          val part = File(file.path + ".part")
          part.writeText(text)
          check(part.renameTo(file)) { "rename failed" }
          BACKUP
        }
        answer.put("file", "${Environment.DIRECTORY_DOWNLOADS}/Ventic/$name")
      }.getOrElse { answer.put("problem", it.message ?: it.javaClass.simpleName) }.toString()
    }

    /**
     * The backup `saveBackup` left, as JSON: `text`, or `problem` — "missing",
     * or "permission" as above.
     *
     * From API 29 a file belongs to the install that wrote it, so after a
     * reinstall this says "missing" with the file still there. The page then
     * asks for it with the system's file picker, which may open anything the
     * user points at. Before API 29 it is a path like any other.
     */
    @JavascriptInterface
    fun savedBackup(): String {
      val answer = JSONObject()
      if (!mayUseDownloads()) return answer.put("problem", "permission").toString()
      val text = runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          backupEntries().firstOrNull()?.let { uri ->
            contentResolver.openInputStream(uri)?.use { it.reader().readText() }
          }
        } else {
          backupFile().takeIf { it.isFile }?.readText()
        }
      }.getOrNull()
      return (if (text != null) answer.put("text", text) else answer.put("problem", "missing")).toString()
    }

    /**
     * Is there anything on this device to choose the backup with? A phone
     * always has Android's own picker. A television has whatever file manager
     * the user installed, and otherwise a stub that says it can't (TV_STUBS).
     *
     * Asked about JSON and not any type at all: the photo picker answers that
     * one, ahead of everything else, and can't open a backup.
     */
    @JavascriptInterface
    fun canPickBackup(): Boolean =
      packageManager.queryIntentActivities(
        Intent(Intent.ACTION_GET_CONTENT).setType("application/json").addCategory(Intent.CATEGORY_OPENABLE),
        0,
      ).any { it.activityInfo.packageName !in TV_STUBS }

    /** Whether `saveToDownloads` can work on this Android at all, so the page can leave the button out. */
    @JavascriptInterface
    fun canSave(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

    /** That copy, as JSON: `status`, the file's `name`, and `progress` 0–1. */
    @JavascriptInterface
    fun savingProgress(): String {
      val out = JSONObject().put("status", saveStatus).put("name", saveName)
      if (saveTotal > 0) out.put("progress", saveDone.toDouble() / saveTotal)
      return out.toString()
    }

    @JavascriptInterface
    fun setPlayerMode(on: Boolean) {
      runOnUiThread {
        // A phone held upright turns the film the right way up. A TV is
        // landscape already and ignores this.
        requestedOrientation = if (on) {
          ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        } else {
          ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }

        // Two hours of film is two hours of no input on a phone, which the
        // screen timeout reads as nobody being there.
        if (on) {
          window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else {
          window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }

        val bars = WindowCompat.getInsetsController(window, web ?: window.decorView)
        if (on) {
          bars.hide(WindowInsetsCompat.Type.systemBars())
          // A swipe brings them back for as long as it takes to use them,
          // rather than dropping out of fullscreen for the rest of the film.
          bars.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        } else {
          bars.show(WindowInsetsCompat.Type.systemBars())
        }
      }
    }
  }

  /**
   * Wry's own BACK handling, off — this is the line that makes `backToPage`
   * below mean anything.
   *
   * `WryActivity.setWebView` registers a second `OnBackPressedCallback` of its
   * own whenever this is true, and it does one thing: `webView.goBack()`. The
   * dispatcher runs the *last* enabled callback added, and ours goes on in
   * `onCreate` while wry's goes on when the webview is created — later, so it
   * won. `window.__tvBack` was therefore never called with anything open: BACK
   * popped a history entry instead of closing the dialog, the select or the
   * player's subtitle panel in front of it. It only looked right because a
   * history pop and a page-level back are the same thing when there is nothing
   * open, and because at the root `canGoBack()` is false — which is the one case
   * wry hands on, and so the one case that worked.
   */
  override val handleBackNavigation: Boolean = false

  /**
   * OK is the other key the page can't see for itself. The WebView turns
   * DPAD_CENTER into a click on a link or a button, and drops it entirely for
   * the readonly `<input>` Vuetify builds a select out of — so on a TV, OK on a
   * dropdown did nothing at all and down was the only way to open one.
   *
   * It has to be caught here rather than in `onKeyDown`: the WebView has focus
   * and claims the key, so the activity's own key handling never runs. The page
   * opens what it can and answers false for everything else, and the key is
   * passed on either way — the WebView's handling is what makes OK work
   * everywhere it already does.
   */
  /**
   * OK, held back until it is released — so that holding it can mean something.
   *
   * The WebView clicks a focused link on the key's way *down*: measured on the
   * set, `click` arrives eight milliseconds after `keydown` and half a second
   * before `keyup`. So by the time a press could be told from a hold, the card
   * under it had already opened. The first DOWN is therefore kept and not
   * passed on. A repeat of it — Android sends one about half a second into a
   * hold — is what makes it a hold: the page is told once, through
   * `window.__tvHold` (a `contextmenu` on whatever has focus, see
   * dpad.client.ts), and the release is then swallowed. A release with no
   * repeat before it replays the kept DOWN and lets the UP through, which is
   * the click it always was, on the way up instead of down — the moment a
   * finger's click has always been.
   *
   * The kept event is a copy: the one passed in belongs to the input system,
   * which recycles it behind us.
   */
  private var pressed: KeyEvent? = null
  private var holding = false

  /**
   * The media keys — a remote's play/pause, rewind and fast-forward, a
   * headset's button — handed to the page while a film is on screen, as the
   * keydowns the player answers (`MEDIA_KEYS` in MpvPlayer.vue).
   *
   * The TV's WebView passed them on by itself; a phone's does not, measured on
   * a Pixel: the page saw nothing, the key fell through, and Android gave it to
   * the last app that had played anything — a press meant to pause the film
   * went to YouTube instead. So they are taken here on both, and both get each
   * press exactly once. Only while the player says it is up: the rest of the
   * time play/pause belongs to whichever app the user means it for. Set from
   * the JavaBridge thread, hence volatile.
   */
  @Volatile private var holdingMedia = false

  private val mediaKeyNames = mapOf(
    KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE to "MediaPlayPause",
    KeyEvent.KEYCODE_HEADSETHOOK to "MediaPlayPause",
    KeyEvent.KEYCODE_MEDIA_PLAY to "MediaPlay",
    KeyEvent.KEYCODE_MEDIA_PAUSE to "MediaPause",
    KeyEvent.KEYCODE_MEDIA_STOP to "MediaStop",
    KeyEvent.KEYCODE_MEDIA_NEXT to "MediaTrackNext",
    KeyEvent.KEYCODE_MEDIA_PREVIOUS to "MediaTrackPrevious",
    KeyEvent.KEYCODE_CHANNEL_UP to "ChannelUp",
    KeyEvent.KEYCODE_CHANNEL_DOWN to "ChannelDown",
    KeyEvent.KEYCODE_MEDIA_FAST_FORWARD to "MediaFastForward",
    KeyEvent.KEYCODE_MEDIA_REWIND to "MediaRewind",
  )

  private val heldKeys = setOf(
    KeyEvent.KEYCODE_MEDIA_FAST_FORWARD,
    KeyEvent.KEYCODE_MEDIA_REWIND,
    KeyEvent.KEYCODE_CHANNEL_UP,
    KeyEvent.KEYCODE_CHANNEL_DOWN,
  )

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    val media = mediaKeyNames[event.keyCode]
    if (media != null && holdingMedia) {
      // Held, a seek key goes on seeking and a channel key on through the list;
      // anything else is one press.
      val repeats = event.keyCode in heldKeys
      if (event.action == KeyEvent.ACTION_DOWN && (event.repeatCount == 0 || repeats)) {
        web?.evaluateJavascript("window.dispatchEvent(new KeyboardEvent('keydown', { key: '$media' }))", null)
      }
      return true
    }

    if (event.keyCode == KeyEvent.KEYCODE_DPAD_CENTER) {
      if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
        pressed = KeyEvent(event)
        holding = false
        return true
      }
      if (event.action == KeyEvent.ACTION_DOWN) {
        if (!holding) {
          holding = true
          web?.evaluateJavascript("window.__tvHold ? window.__tvHold() : false", null)
        }
        return true
      }
      if (event.action == KeyEvent.ACTION_UP) {
        val down = pressed
        pressed = null
        if (holding || down == null || event.isCanceled) {
          holding = false
          return true
        }
        // A short press. The page opens the one control the WebView's own
        // DPAD_CENTER handling misses (a shut Vuetify select); the key is
        // passed on either way.
        web?.evaluateJavascript("window.__tvOk ? window.__tvOk() : false", null)
        super.dispatchKeyEvent(down)
        return super.dispatchKeyEvent(event)
      }
    }

    // BACK, before the WebView gets it. Turning wry's own handling off was only
    // half the job: the WebView answers BACK itself and pops its history
    // whenever `canGoBack()` is true, and it sits *below* this in the view
    // hierarchy — `super.dispatchKeyEvent` walks the views before it ever
    // reaches `onBackPressedDispatcher`. So the key was spent on a history pop
    // and `backToPage` ran only at the root, where there is no history to pop:
    // measured on the box, BACK on a film with the subtitle panel open left the
    // film and never closed the panel.
    //
    // Predictive back (API 33+) never calls this at all, which is why the rule
    // still lives on the dispatcher — this only makes sure the older path
    // arrives there too. ACTION_UP is where Android's own back fires, so a held
    // key doesn't repeat, and both actions are swallowed or the WebView still
    // sees half the press.
    if (event.keyCode == KeyEvent.KEYCODE_BACK) {
      if (event.action == KeyEvent.ACTION_UP && !event.isCanceled) {
        onBackPressedDispatcher.onBackPressed()
      }
      return true
    }

    return super.dispatchKeyEvent(event)
  }

  /**
   * BACK, from a remote's key and a phone's gesture alike.
   *
   * The dispatcher rather than `onKeyDown`, because the two are not one
   * mechanism: an app targeting API 35+ gets predictive back, where the system
   * routes BACK through `OnBackInvokedDispatcher` and `onKeyDown` is never
   * called at all. That is why Android 15 phones closed the app from wherever
   * they were — a dialog, the middle of a film — while the same build behaved on
   * a TV box two versions older. `OnBackPressedDispatcher` is fed by both paths
   * on every version we support, so the rule lives in one place instead of two
   * that have to agree.
   *
   * `evaluateJavascript` is asynchronous and this callback is not, so it always
   * claims the key and acts on the answer when it arrives. The page decides what
   * back means (close a dialog, leave the player, go back a page) and answers
   * "true" when it handled it; anything else means we are at the root.
   *
   * It is not the first stop, and most of the time not reached at all. Tauri's
   * own `AppPlugin` adds a callback of its own — later than this one, from the
   * Rust side's plugin setup, so the dispatcher runs it first — which pops the
   * WebView's history itself whenever `canGoBack()` and only hands on to this
   * one at the root. Measured on the set: BACK on a film with the subtitle
   * panel open left the film, and this was never called. The page therefore
   * registers the plugin's `back-button` listener as soon as it is up (see
   * plugins/dpad.client.ts), after which the plugin triggers that event and
   * pops nothing, and the page calls `Screen.leave()` for the root case. What
   * is left for this callback is the press that lands before the page has
   * loaded, where there is nothing to ask and backgrounding is the right answer
   * anyway.
   */
  private val backToPage = object : OnBackPressedCallback(true) {
    override fun handleOnBackPressed() {
      val webView = web
      if (webView == null) {
        leave()
        return
      }
      webView.evaluateJavascript("window.__tvBack ? window.__tvBack() : false") { handled ->
        if (handled != "true") {
          leave()
        }
      }
    }
  }

  /**
   * Back at the root screen, with nothing left to go back to.
   *
   * Deliberately not `finish()`. Finishing the activity does not end the
   * process — Android caches it — and wry starts our Rust `run()` exactly once
   * per process, off a `ProcessLifecycleOwner` observer that ignores a second
   * registration. So reopening the app a few seconds later built a fresh
   * activity onto an event loop whose webview had already been torn down, and
   * the JNI callbacks along that path unwrap their way into a panic, which
   * aborts the process. "I closed it and opened it again and it just crashed"
   * was this, and it needs no unusual device to reproduce — only a relaunch fast
   * enough that Android still had the old process.
   *
   * Backgrounding the task is what every other Android app does with back at the
   * root anyway: the app is left where it was, a download keeps running, and
   * reopening is instant. Genuinely closing it is the Recents swipe, which
   * destroys the activity — see `onDestroy`.
   */
  private fun leave() {
    moveTaskToBack(true)
  }
}
