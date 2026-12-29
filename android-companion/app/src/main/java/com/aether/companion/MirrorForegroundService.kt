package com.aether.companion

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.DisplayMetrics
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

class MirrorForegroundService : Service() {
    companion object {
        const val ACTION_START = "com.aether.companion.ACTION_START"
        const val ACTION_DISCONNECT = "com.aether.companion.ACTION_DISCONNECT"
        const val EXTRA_RESULT_CODE = "resultCode"
        const val EXTRA_RESULT_DATA = "resultData"
        const val EXTRA_WIDTH = "width"
        const val EXTRA_HEIGHT = "height"
        const val EXTRA_DENSITY = "density"
        const val EXTRA_IPS = "ips"
        const val EXTRA_PORT = "port"
        const val EXTRA_TOKEN = "token"
        const val EXTRA_FINGERPRINT = "fingerprint"
    }

    private var owner: String? = null
    private var projection: MediaProjection? = null
    private var videoCodec: MediaCodec? = null
    private val videoRunning = AtomicBoolean(false)
    private var width = 1080
    private var height = 2400
    private var density = 420
    private val output = ProjectionOutput()
    private val profile = EncoderProfile()
    private var projectionCallback: MediaProjection.Callback? = null
    private fun releaseProjection() {
        stopVideoEncoder()
        stopAudioCapture()
        output.release()
        val old = projection
        projection = null
        projectionCallback?.let { runCatching { old?.unregisterCallback(it) } }
        projectionCallback = null
        runCatching { old?.stop() }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        StreamLane.run { resizeStream() }
    }

    private fun resizeStream() {
        if (!videoRunning.get() || projection == null) return
        val wm = getSystemService(WINDOW_SERVICE) as WindowManager
        val (newW, newH) = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val b = wm.currentWindowMetrics.bounds
            b.width() to b.height()
        } else {
            val dm = DisplayMetrics()
            @Suppress("DEPRECATION")
            wm.defaultDisplay.getRealMetrics(dm)
            dm.widthPixels to dm.heightPixels
        }
        if (newW > 0 && newH > 0 && (newW != width || newH != height)) {
            width = newW
            height = newH
            stopVideoEncoder()
            startVideoEncoder()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_DISCONNECT) {
            StreamLane.run {
                releaseProjection()
                WifiTransportClient.sendDisconnect()
                stopSelf(startId)
            }
            return START_NOT_STICKY
        }

        val notif = createNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(101, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        } else {
            startForeground(101, notif)
        }

        val code = intent?.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED) ?: Activity.RESULT_CANCELED
        @Suppress("DEPRECATION")
        val data = intent?.getParcelableExtra<Intent>(EXTRA_RESULT_DATA)
        val consent = intent?.getStringExtra("consentPairing")
        StreamLane.run {
            if (consent == null || consent != WifiTransportClient.pairing) {
                if (projection == null) stopSelf(startId)
                return@run
            }
            owner = consent
            width = intent?.getIntExtra(EXTRA_WIDTH, 1080) ?: 1080
            height = intent?.getIntExtra(EXTRA_HEIGHT, 2400) ?: 2400
            density = intent?.getIntExtra(EXTRA_DENSITY, 420) ?: 420

            if (code == Activity.RESULT_OK && data != null) {
                releaseProjection()
                val mgr = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                val proj = runCatching { mgr.getMediaProjection(code,data) }.getOrNull()
                if (proj == null) {
                    WifiTransportClient.updateStreamingState(false,"Grant screen capture again")
                    stopSelf(startId)
                    return@run
                }
                projection = proj
                val callback = object : MediaProjection.Callback() {
                    override fun onStop() {
                        if (projection !== proj) return
                        releaseProjection()
                        WifiTransportClient.sendDisconnect()
                        stopSelf(startId)
                    }
                }
                projectionCallback = callback
                try { proj.registerCallback(callback,StreamLane.handler) }
                catch (_: RuntimeException) {
                    releaseProjection()
                    stopSelf(startId)
                    return@run
                }

                WifiTransportClient.setListener(object : WifiTransportClient.ControlListener {
                    override fun onStartStream(audio: Boolean) {
                        startVideoEncoder()
                        if (audio) startAudioCapture() else stopAudioCapture()
                    }
                    override fun onStopStream() {
                        stopVideoEncoder()
                        stopAudioCapture()
                    }
                    override fun onRequestKeyframe() {
                        runCatching {
                            videoCodec?.setParameters(Bundle().apply {
                                putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0)
                            })
                        }
                    }
                    override fun onCongestionFeedback(congested: Boolean) {
                        profile.feedback(videoCodec,congested)
                    }
                    override fun onControlCommand(msg: JSONObject) {
                        val svc = MirrorAccessibilityService.instance
                        if (svc != null) {
                            svc.handleCommand(msg, width, height)
                        } else if (msg.optString("type") in listOf("tap", "swipe", "key", "text")) {
                            WifiTransportClient.updateStreamingState(
                                videoRunning.get(),
                                "Enable Touch Control (Accessibility) in app"
                            )
                        }
                    }
                    override fun onConnectionState(connected: Boolean, message: String) {
                        if (!connected) {
                            releaseProjection()
                            stopSelf(startId)
                        }
                    }
                })
                WifiTransportClient.requestPhoneStartStream(audio = false)
            }
        }
        return START_NOT_STICKY
    }

    private fun startVideoEncoder() {
        if (videoRunning.getAndSet(true)) return
        try {
            val proj = checkNotNull(projection)
            val callback = EncoderOutput({ it === videoCodec }, ::captureFailed)
            val (codec,alignedW,alignedH) = profile.configure(width,height,callback)
            videoCodec = codec
            output.attach(proj,alignedW,alignedH,density,codec.createInputSurface())
            codec.start()
            WifiTransportClient.sendJson(
                JSONObject()
                    .put("type", "meta").put("streamId",WifiTransportClient.streamId)
                    .put("width", alignedW)
                    .put("height", alignedH)
                    .put("physicalWidth", width)
                    .put("physicalHeight", height)
                    .put("model", Build.MODEL)
            )
            WifiTransportClient.updateStreamingState(true, "Streaming Low-Latency")

            runCatching {
                codec.setParameters(Bundle().apply {
                    putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0)
                })
            }

        } catch (e: Throwable) { captureFailed(e) }
    }

    private fun captureFailed(e: Throwable) {
        stopVideoEncoder()
        stopAudioCapture()
        WifiTransportClient.sendJson(JSONObject().put("type","capture-failed").put("streamId",WifiTransportClient.streamId))
        WifiTransportClient.updateStreamingState(false,"Capture error: "+e.javaClass.simpleName)
    }

    private fun stopVideoEncoder() {
        videoRunning.set(false)
        val old = videoCodec
        videoCodec = null
        output.detach()
        runCatching { old?.stop() }
        runCatching { old?.release() }
    }

    private val audio = PlaybackAudio()
    private fun startAudioCapture() {
        if (videoRunning.get()) runCatching { audio.start(projection) }.onFailure { audio.stop() }
    }
    private fun stopAudioCapture() = audio.stop()

    private fun createNotification(): Notification {
        val channelId = "aether_mirror_channel"
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(
            NotificationChannel(channelId, "Aether Mirror", NotificationManager.IMPORTANCE_LOW)
        )
        val stopIntent = Intent(this, MirrorForegroundService::class.java).apply {
            action = ACTION_DISCONNECT
        }
        val stopPending = PendingIntent.getService(
            this, 0, stopIntent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, channelId)
            .setContentTitle("Aether Mirror Active")
            .setContentText("Wi-Fi / Hotspot mirror ready")
            .setSmallIcon(android.R.drawable.ic_menu_share)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Disconnect", stopPending)
            .build()
    }

    override fun onDestroy() {
        StreamLane.run {
            releaseProjection()
            if (owner != null && owner == WifiTransportClient.pairing) {
                WifiTransportClient.setListener(null)
                WifiTransportClient.disconnect()
            }
            owner = null
        }
        super.onDestroy()
    }
}
