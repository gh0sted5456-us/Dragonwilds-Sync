package com.dragonwilds.sync.companion

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

class CompanionSyncWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    companion object {
        const val CHANNEL_MOD_UPDATES = "dws_mod_updates"
        const val CHANNEL_GAME_UPDATES = "dws_game_updates"
        const val CHANNEL_SERVER_PUSHES = "dws_server_pushes"
        const val CHANNEL_BOARDS = "dws_boards"
        const val PREF_LAST_SEQ = "dws_last_event_seq"
        const val EXTRA_TARGET_TAB = "dws_target_tab"

        fun ensureNotificationChannels(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val mgr = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val defs = listOf(
                Triple(CHANNEL_MOD_UPDATES, "Mod & Framework Updates", "Alerts when installed mods, UE4SS, RuneSchema, or Settings Menu have updates"),
                Triple(CHANNEL_GAME_UPDATES, "Dragonwilds Game Patches", "Alerts when official RuneScape: Dragonwilds patches drop"),
                Triple(CHANNEL_SERVER_PUSHES, "Server Mod Pushes", "Alerts when a LAN or synced server pushes mod updates"),
                Triple(CHANNEL_BOARDS, "Mod Boards & Bugs", "Alerts for Nexus bug reports and GitHub issue activity")
            )
            for ((id, name, desc) in defs) {
                val ch = NotificationChannel(id, name, NotificationManager.IMPORTANCE_DEFAULT).apply {
                    description = desc
                }
                mgr.createNotificationChannel(ch)
            }
        }
    }

    private fun openSecurePrefs(): SharedPreferences {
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
            applicationContext.getSharedPreferences("dragonwilds_sync_fallback", Context.MODE_PRIVATE)
        }
    }

    override suspend fun doWork(): Result {
        val prefs = openSecurePrefs()
        val rawState = prefs.getString("dws_mobile_state_v1", null) ?: return Result.success()
        val state = runCatching { JSONObject(rawState) }.getOrNull() ?: return Result.success()
        val host = state.optString("host", "").trim().trimEnd('/')
        val bearer = state.optString("bearer", "").trim()
        if (host.isEmpty() || bearer.isEmpty()) return Result.success()

        val lastSeq = prefs.getLong(PREF_LAST_SEQ, 0L)
        return try {
            val conn = (URL("$host/api/v1/events?since=$lastSeq").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 8_000
                readTimeout = 10_000
                setRequestProperty("Authorization", "Bearer $bearer")
            }
            if (conn.responseCode !in 200..299) {
                conn.disconnect()
                return Result.success()
            }
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            conn.disconnect()

            val json = JSONObject(body)
            val latestSeq = json.optLong("latestSeq", lastSeq)
            val events = json.optJSONArray("events")
            if (latestSeq > lastSeq) {
                prefs.edit().putLong(PREF_LAST_SEQ, latestSeq).apply()
            }
            if (events != null && events.length() > 0) {
                ensureNotificationChannels(applicationContext)
                val mgr = applicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                val maxShow = minOf(events.length(), 4)
                for (i in 0 until maxShow) {
                    val ev = events.getJSONObject(i)
                    val seq = ev.optLong("seq", (i + 1).toLong()).toInt()
                    val kind = ev.optString("kind", "mod_update")
                    val title = ev.optString("title", "Dragonwilds: Sync")
                    val detail = ev.optString("detail", "")
                    val tab = ev.optString("targetTab", "pc")
                    val channel = when (kind) {
                        "game_patch" -> CHANNEL_GAME_UPDATES
                        "server_push" -> CHANNEL_SERVER_PUSHES
                        "board_activity" -> CHANNEL_BOARDS
                        else -> CHANNEL_MOD_UPDATES
                    }
                    val openIntent = Intent(applicationContext, MainActivity::class.java).apply {
                        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
                        putExtra(EXTRA_TARGET_TAB, tab)
                    }
                    val pi = PendingIntent.getActivity(
                        applicationContext,
                        seq,
                        openIntent,
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                    )
                    val notif = NotificationCompat.Builder(applicationContext, channel)
                        .setSmallIcon(R.drawable.ic_launcher_sync)
                        .setContentTitle(title)
                        .setContentText(detail)
                        .setStyle(NotificationCompat.BigTextStyle().bigText(detail))
                        .setAutoCancel(true)
                        .setContentIntent(pi)
                        .build()
                    mgr.notify(10_000 + seq, notif)
                }
            }
            Result.success()
        } catch (_: Exception) {
            // PC offline or away from LAN — quietly succeed until next scheduled cycle
            Result.success()
        }
    }
}
