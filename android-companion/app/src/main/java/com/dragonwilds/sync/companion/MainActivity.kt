package com.dragonwilds.sync.companion

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var securePrefs: SharedPreferences
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingSharedUrl: String? = null
    private var pendingSharedFile: Uri? = null
    private var pendingTargetTab: String? = null

    private val notifPermLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { _ -> }

    private val fileChooserLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val cb = filePathCallback ?: return@registerForActivityResult
            filePathCallback = null
            val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
            cb.onReceiveValue(uris)
        }

    private val qrLauncher = registerForActivityResult(ScanContract()) { result ->
        val raw = result.contents ?: return@registerForActivityResult
        val quoted = JSONObject.quote(raw)
        runOnUiThread {
            webView.evaluateJavascript("window.onDragonwildsQrScanned && window.onDragonwildsQrScanned($quoted);", null)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        securePrefs = createEncryptedPrefs()
        CompanionSyncWorker.ensureNotificationChannels(this)
        scheduleBackgroundSync()
        requestNotificationsIfNeeded()
        webView = WebView(this)
        setContentView(webView)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = true
            allowContentAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            userAgentString = "$userAgentString DragonwildsSyncAndroid/0.5.41"
        }

        webView.addJavascriptInterface(AndroidBridge(), "DragonwildsAndroid")

        webView.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                flushPendingShares()
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                callback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                filePathCallback?.onReceiveValue(null)
                filePathCallback = callback
                return try {
                    val intent = fileChooserParams?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                    }
                    fileChooserLauncher.launch(intent)
                    true
                } catch (e: Exception) {
                    filePathCallback = null
                    Toast.makeText(this@MainActivity, "Could not open file picker", Toast.LENGTH_SHORT).show()
                    false
                }
            }
        }

        captureShareIntent(intent)
        webView.loadUrl("file:///android_asset/index.html")
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        captureShareIntent(intent)
        flushPendingShares()
    }

    private fun createEncryptedPrefs(): SharedPreferences {
        return try {
            val masterKey = MasterKey.Builder(applicationContext)
                .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                .build()
            EncryptedSharedPreferences.create(
                applicationContext,
                "dragonwilds_sync_keystore",
                masterKey,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
            )
        } catch (_: Exception) {
            getSharedPreferences("dragonwilds_sync_fallback", MODE_PRIVATE)
        }
    }

    private fun scheduleBackgroundSync() {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        val req = PeriodicWorkRequestBuilder<CompanionSyncWorker>(15, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .build()
        WorkManager.getInstance(applicationContext).enqueueUniquePeriodicWork(
            "dws_companion_event_poll",
            ExistingPeriodicWorkPolicy.KEEP,
            req
        )
    }

    private fun requestNotificationsIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    private fun iconCacheFile(modId: String): File {
        val dir = File(cacheDir, "mod_icons")
        if (!dir.exists()) dir.mkdirs()
        val safe = modId.replace(Regex("[^A-Za-z0-9_.-]"), "_").take(80)
        return File(dir, "$safe.b64")
    }

    private fun captureShareIntent(intent: Intent?) {
        intent?.getStringExtra(CompanionSyncWorker.EXTRA_TARGET_TAB)?.takeIf { it.isNotBlank() }?.let {
            pendingTargetTab = it
        }
        if (intent?.action != Intent.ACTION_SEND) return
        val type = intent.type ?: ""
        if (type == "text/plain") {
            val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()
            if (!sharedText.isNullOrEmpty()) {
                val urlMatch = Regex("(?:https?://|nxm://|curseforge://)\\S+").find(sharedText)?.value ?: sharedText
                pendingSharedUrl = urlMatch
            }
        } else {
            @Suppress("DEPRECATION")
            val uri = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
            if (uri != null) {
                pendingSharedFile = uri
            }
        }
    }

    private fun flushPendingShares() {
        pendingTargetTab?.let { tab ->
            pendingTargetTab = null
            val quoted = JSONObject.quote(tab)
            webView.evaluateJavascript("window.openDragonwildsTab && window.openDragonwildsTab($quoted);", null)
        }
        pendingSharedUrl?.let { url ->
            pendingSharedUrl = null
            val quoted = JSONObject.quote(url)
            webView.evaluateJavascript("window.onDragonwildsSharedUrl && window.onDragonwildsSharedUrl($quoted);", null)
        }
        pendingSharedFile?.let { uri ->
            pendingSharedFile = null
            pushSharedFileUriToPc(uri)
        }
    }

    private fun queryFileName(uri: Uri): String {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (idx >= 0) {
                    val name = cursor.getString(idx)
                    if (!name.isNullOrBlank()) return name
                }
            }
        }
        return uri.lastPathSegment?.substringAfterLast('/') ?: "shared-mod.zip"
    }

    private fun pushSharedFileUriToPc(uri: Uri) {
        val rawState = securePrefs.getString("dws_mobile_state_v1", null)
        if (rawState.isNullOrBlank()) {
            Toast.makeText(this, "Pair with your PC first before pushing mod archives.", Toast.LENGTH_LONG).show()
            return
        }
        val stateJson = runCatching { JSONObject(rawState) }.getOrNull()
        val host = stateJson?.optString("host", "")?.trim()?.trimEnd('/') ?: ""
        val bearer = stateJson?.optString("bearer", "")?.trim() ?: ""
        if (host.isEmpty() || bearer.isEmpty()) {
            Toast.makeText(this, "Pair with your PC first before pushing mod archives.", Toast.LENGTH_LONG).show()
            return
        }

        val fileName = queryFileName(uri)
        Toast.makeText(this, "Pushing $fileName to PC…", Toast.LENGTH_SHORT).show()

        thread {
            try {
                val encoded = URLEncoder.encode(fileName, "UTF-8").replace("+", "%20")
                val conn = (URL("$host/api/v1/push/file").openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    doOutput = true
                    setChunkedStreamingMode(64 * 1024)
                    connectTimeout = 15_000
                    readTimeout = 120_000
                    setRequestProperty("Authorization", "Bearer $bearer")
                    setRequestProperty("X-File-Name", encoded)
                    setRequestProperty("Content-Type", "application/octet-stream")
                }

                contentResolver.openInputStream(uri)?.use { input ->
                    conn.outputStream.use { out ->
                        input.copyTo(out, 64 * 1024)
                    }
                } ?: throw IllegalStateException("Cannot read shared file.")

                val code = conn.responseCode
                conn.disconnect()
                runOnUiThread {
                    if (code in 200..299) {
                        Toast.makeText(this, "Sent $fileName to Dragonwilds: Sync!", Toast.LENGTH_LONG).show()
                        webView.evaluateJavascript("window.refreshInbox && window.refreshInbox();", null)
                    } else {
                        Toast.makeText(this, "Push failed (HTTP $code). Check PC bridge.", Toast.LENGTH_LONG).show()
                    }
                }
            } catch (e: Exception) {
                runOnUiThread {
                    Toast.makeText(this, "Push error: ${e.message}", Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    inner class AndroidBridge {
        @JavascriptInterface
        fun getSecure(key: String): String {
            return securePrefs.getString(key, "") ?: ""
        }

        @JavascriptInterface
        fun setSecure(key: String, value: String) {
            securePrefs.edit().putString(key, value).apply()
        }

        @JavascriptInterface
        fun getCachedIcon(modId: String): String {
            return try {
                val f = iconCacheFile(modId)
                if (f.isFile && f.length() in 1..(1024 * 1024)) f.readText() else ""
            } catch (_: Exception) {
                ""
            }
        }

        @JavascriptInterface
        fun cacheIcon(modId: String, dataUrl: String) {
            if (dataUrl.length > 1024 * 1024 || !dataUrl.startsWith("data:image/")) return
            try {
                val f = iconCacheFile(modId)
                f.writeText(dataUrl)
                // Keep icon cache bounded (max 250 files)
                val dir = f.parentFile
                val files = dir?.listFiles()
                if (files != null && files.size > 250) {
                    files.sortedBy { it.lastModified() }.take(files.size - 200).forEach { it.delete() }
                }
            } catch (_: Exception) {}
        }

        @JavascriptInterface
        fun openQrScanner() {
            runOnUiThread {
                val opts = ScanOptions().apply {
                    setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                    setPrompt("Scan the Pairing QR Code in Dragonwilds: Sync on your PC")
                    setBeepEnabled(false)
                    setOrientationLocked(false)
                }
                qrLauncher.launch(opts)
            }
        }
    }
}
