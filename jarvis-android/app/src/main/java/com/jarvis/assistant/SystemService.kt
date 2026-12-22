package com.jarvis.assistant

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream

/**
 * Device control for Jarvis:
 *  - list / open / close installed apps
 *  - clear RAM (no-root: stops background processes)
 *  - safe uninstall (system confirm dialog — never silent)
 *  - save a base64 file into Downloads
 */
object SystemService {

    data class AppInfo(val label: String, val pkg: String, val system: Boolean)

    private fun apps(c: Context): List<AppInfo> {
        val pm = c.packageManager
        return pm.getInstalledApplications(0).map { ai ->
            AppInfo(
                label = pm.getApplicationLabel(ai).toString(),
                pkg = ai.packageName,
                system = (ai.flags and ApplicationInfo.FLAG_SYSTEM) != 0
            )
        }.sortedBy { it.label.lowercase() }
    }

    fun listApps(c: Context): String = try {
        val arr = JSONArray()
        apps(c).forEach { a ->
            arr.put(
                JSONObject()
                    .put("label", a.label)
                    .put("pkg", a.pkg)
                    .put("system", a.system)
            )
        }
        arr.toString()
    } catch (e: Exception) {
        "[]"
    }

    private fun find(c: Context, query: String): AppInfo? {
        val q = query.trim().lowercase()
        if (q.isEmpty()) return null
        val all = apps(c)
        return all.firstOrNull { it.label.lowercase() == q }
            ?: all.firstOrNull { it.label.lowercase().startsWith(q) }
            ?: all.firstOrNull { it.label.lowercase().contains(q) }
            ?: all.firstOrNull { it.pkg.lowercase().contains(q) }
    }

    /** Launches the app. Returns "OPENED:<label>", "APP_NOT_FOUND", "NO_LAUNCH_INTENT" or "ERROR:…". */
    fun openApp(c: Context, query: String): String {
        val app = find(c, query) ?: return "APP_NOT_FOUND"
        return try {
            val intent = c.packageManager.getLaunchIntentForPackage(app.pkg)
                ?: return "NO_LAUNCH_INTENT"
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            c.startActivity(intent)
            "OPENED:${app.label}"
        } catch (e: Exception) {
            "ERROR:${e.message}"
        }
    }

    /** Stops background processes of the app (no root; cannot force-stop arbitrary apps). */
    fun closeApp(c: Context, query: String): String {
        val app = find(c, query) ?: return "APP_NOT_FOUND"
        if (app.pkg == c.packageName) return "CANNOT_CLOSE_SELF"
        return try {
            val am = c.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            am.killBackgroundProcesses(app.pkg)
            "CLOSED:${app.label}"
        } catch (e: Exception) {
            "ERROR:${e.message}"
        }
    }

    fun ramInfo(c: Context): String {
        val am = c.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val mi = ActivityManager.MemoryInfo()
        am.getMemoryInfo(mi)
        return JSONObject()
            .put("total", mi.totalMem)
            .put("avail", mi.availMem)
            .put("low", mi.lowMemory)
            .toString()
    }

    /** No-root RAM boost: stops background processes of user apps, returns memory stats. */
    fun clearRam(c: Context): String {
        val am = c.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val mi = ActivityManager.MemoryInfo()
        am.getMemoryInfo(mi)
        val before = mi.availMem
        var stopped = 0
        apps(c).forEach { a ->
            if (a.pkg != c.packageName && !a.system) {
                try {
                    am.killBackgroundProcesses(a.pkg)
                    stopped++
                } catch (_: Exception) {
                }
            }
        }
        am.getMemoryInfo(mi)
        return JSONObject()
            .put("before", before)
            .put("avail", mi.availMem)
            .put("total", mi.totalMem)
            .put("stopped", stopped)
            .toString()
    }

    /** Opens the system uninstall dialog — the user confirms, so deletion is always safe. */
    fun uninstallApp(c: Context, query: String): String {
        val app = find(c, query) ?: return "APP_NOT_FOUND"
        if (app.pkg == c.packageName) return "CANNOT_DELETE_SELF"
        return try {
            val intent = Intent(Intent.ACTION_DELETE, Uri.parse("package:${app.pkg}"))
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            c.startActivity(intent)
            "UNINSTALL:${app.label}"
        } catch (e: Exception) {
            "ERROR:${e.message}"
        }
    }

    /** Saves a base64-encoded file into the public Downloads folder. */
    @Suppress("NewApi") // API-29 branch is guarded below
    fun saveDownload(c: Context, name: String, base64: String): String {
        return try {
            val bytes = Base64.decode(base64, Base64.DEFAULT)
            val safe = name.replace(Regex("[^A-Za-z0-9._-]"), "_")
            val mime = when {
                safe.endsWith(".apk", true) -> "application/vnd.android.package-archive"
                safe.endsWith(".png", true) -> "image/png"
                safe.endsWith(".txt", true) -> "text/plain"
                else -> "text/html"
            }
            if (Build.VERSION.SDK_INT >= 29) {
                val values = android.content.ContentValues().apply {
                    put(android.provider.MediaStore.Downloads.DISPLAY_NAME, safe)
                    put(android.provider.MediaStore.Downloads.MIME_TYPE, mime)
                    put(
                        android.provider.MediaStore.Downloads.RELATIVE_PATH,
                        Environment.DIRECTORY_DOWNLOADS
                    )
                }
                val uri = c.contentResolver.insert(
                    android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values
                ) ?: return "ERROR:insert failed"
                c.contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                    ?: return "ERROR:stream failed"
            } else {
                @Suppress("DEPRECATION")
                val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                if (!dir.exists()) dir.mkdirs()
                FileOutputStream(File(dir, safe)).use { it.write(bytes) }
            }
            "SAVED:$safe"
        } catch (e: Exception) {
            "ERROR:${e.message}"
        }
    }
}
