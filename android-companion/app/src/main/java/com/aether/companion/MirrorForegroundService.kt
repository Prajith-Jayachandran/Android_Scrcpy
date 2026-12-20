package com.aether.companion

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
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

    private var projection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var videoCodec: MediaCodec? = null
    private var audioRecord: AudioRecord? = null
    private val videoRunning = AtomicBoolean(false)
    private val audioRunning = AtomicBoolean(false)
    private var width = 1080
    private var height = 2400
    private var density = 420

    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            stopVideoEncoder()
            stopAudioCapture()
            WifiTransportClient.sendDisconnect()
            stopSelf()
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_DISCONNECT) {
            stopVideoEncoder()
            stopAudioCapture()
            WifiTransportClient.sendDisconnect()
            stopSelf()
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
        width = intent?.getIntExtra(EXTRA_WIDTH, 1080) ?: 1080
        height = intent?.getIntExtra(EXTRA_HEIGHT, 2400) ?: 2400
        density = intent?.getIntExtra(EXTRA_DENSITY, 420) ?: 420

        if (code == Activity.RESULT_OK && data != null) {
            val mgr = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            projection = mgr.getMediaProjection(code, data)?.apply {
                registerCallback(projectionCallback, Handler(Looper.getMainLooper()))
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
                override fun onControlCommand(msg: JSONObject) {
                    MirrorAccessibilityService.instance?.handleCommand(msg, width, height)
                }
                override fun onConnectionState(connected: Boolean, message: String) {
                    if (!connected) {
                        stopVideoEncoder()
                        stopAudioCapture()
                    }
                }
            })
        }
        return START_NOT_STICKY
    }

    private fun startVideoEncoder() {
        if (videoRunning.getAndSet(true)) return
        try {
            val alignedW = (width / 8) * 8
            val alignedH = (height / 8) * 8
            val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, alignedW, alignedH).apply {
                setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
                setInteger(MediaFormat.KEY_BIT_RATE, 4_000_000)
                setInteger(MediaFormat.KEY_FRAME_RATE, 60)
                setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
                setInteger(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 100_000)
            }
            val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            val surface = codec.createInputSurface()
            codec.start()
            videoCodec = codec

            virtualDisplay = projection?.createVirtualDisplay(
                "AetherWifiMirror", alignedW, alignedH, density,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, surface, null, null
            )

            WifiTransportClient.sendJson(
                JSONObject()
                    .put("type", "meta")
                    .put("width", alignedW)
                    .put("height", alignedH)
                    .put("physicalWidth", width)
                    .put("physicalHeight", height)
                    .put("model", Build.MODEL)
            )
            WifiTransportClient.updateStreamingState(true, "Streaming 60 FPS")

            runCatching {
                codec.setParameters(Bundle().apply {
                    putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0)
                })
            }

            Thread {
                val info = MediaCodec.BufferInfo()
                while (videoRunning.get()) {
                    val idx = runCatching { codec.dequeueOutputBuffer(info, 10_000) }.getOrDefault(-1)
                    if (idx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        val outFmt = codec.outputFormat
                        val combined = java.io.ByteArrayOutputStream()
                        listOf("csd-0", "csd-1").forEach { key ->
                            outFmt.getByteBuffer(key)?.let { csd ->
                                val part = ByteArray(csd.remaining())
                                csd.get(part)
                                combined.write(part)
                            }
                        }
                        val csdBytes = combined.toByteArray()
                        if (csdBytes.isNotEmpty()) {
                            WifiTransportClient.sendVideoFrame(0x02, 0L, csdBytes)
                        }
                    } else if (idx >= 0) {
                        val buf = codec.getOutputBuffer(idx)
                        if (buf != null && info.size > 0) {
                            val bytes = ByteArray(info.size)
                            buf.position(info.offset)
                            buf.get(bytes)
                            val isConfig = (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0
                            val isKey = (info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0
                            val flagsByte = ((if (isKey) 1 else 0) or (if (isConfig) 2 else 0)).toByte()
                            WifiTransportClient.sendVideoFrame(flagsByte, info.presentationTimeUs, bytes)
                        }
                        runCatching { codec.releaseOutputBuffer(idx, false) }
                    }
                }
            }.start()
        } catch (e: Throwable) {
            videoRunning.set(false)
            WifiTransportClient.updateStreamingState(false, "Capture error: ${e.message}")
        }
    }

    private fun stopVideoEncoder() {
        videoRunning.set(false)
        virtualDisplay?.release()
        virtualDisplay = null
        runCatching { videoCodec?.stop(); videoCodec?.release() }
        videoCodec = null
    }

    private fun startAudioCapture() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || audioRunning.getAndSet(true)) return
        val proj = projection ?: return
        val cfg = AudioPlaybackCaptureConfiguration.Builder(proj)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
            .addMatchingUsage(AudioAttributes.USAGE_GAME)
            .build()
        val fmt = AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setSampleRate(48_000)
            .setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
            .build()
        val rec = AudioRecord.Builder()
            .setAudioFormat(fmt)
            .setAudioPlaybackCaptureConfig(cfg)
            .setBufferSizeInBytes(8192)
            .build()
        audioRecord = rec
        rec.startRecording()
        Thread {
            val pcm = ByteArray(3840)
            while (audioRunning.get()) {
                val read = rec.read(pcm, 0, pcm.size)
                if (read > 0) {
                    WifiTransportClient.sendAudioFrame(System.nanoTime() / 1000L, pcm.copyOf(read))
                }
            }
        }.start()
    }

    private fun stopAudioCapture() {
        audioRunning.set(false)
        runCatching { audioRecord?.stop(); audioRecord?.release() }
        audioRecord = null
    }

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
        stopVideoEncoder()
        stopAudioCapture()
        projection?.unregisterCallback(projectionCallback)
        projection?.stop()
        WifiTransportClient.disconnect()
        super.onDestroy()
    }
}
