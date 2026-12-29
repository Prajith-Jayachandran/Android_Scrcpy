package com.aether.companion

import android.media.*
import android.os.Build
import android.os.Bundle

internal class EncoderProfile {
    private var maxBitrate = 2_000_000
    private var currentBitrate = 2_000_000
    private val minBitrate = 600_000
    private var lastBitrateAdjustMs = 0L
    private var lastCongestionMs = 0L

    private fun computeAlignedSize(width: Int, height: Int, maxLongEdge: Int): Pair<Int, Int> {
        val longEdge = maxOf(width, height).coerceAtLeast(1)
        val scale = if (longEdge > maxLongEdge) maxLongEdge.toDouble() / longEdge.toDouble() else 1.0
        val w = (((width * scale).toInt() / 16) * 16).coerceAtLeast(16)
        val h = (((height * scale).toInt() / 16) * 16).coerceAtLeast(16)
        return w to h
    }

    fun configure(width: Int, height: Int, callback: MediaCodec.Callback): Triple<MediaCodec, Int, Int> {
        data class Profile(val maxEdge: Int, val fps: Int, val bitrate: Int, val lowLatency: Boolean)
        val profiles = listOf(
            Profile(960, 60, 2_000_000, true),
            Profile(960, 30, 1_500_000, false),
            Profile(720, 30, 1_200_000, false),
        )
        var lastErr: Throwable? = null
        for (p in profiles) {
            val (w, h) = computeAlignedSize(width,height,p.maxEdge)
            var codec: MediaCodec? = null
            try {
                val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, w, h).apply {
                    setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
                    setInteger(MediaFormat.KEY_BIT_RATE, p.bitrate)
                    setInteger(MediaFormat.KEY_FRAME_RATE, p.fps)
                    setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2)
                    if (p.lowLatency) {
                        setInteger(MediaFormat.KEY_PRIORITY, 0)
                        setInteger(MediaFormat.KEY_OPERATING_RATE, 120)
                        setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR)
                        setInteger(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 250_000)
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0)
                        }
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                            setInteger(MediaFormat.KEY_LOW_LATENCY, 1)
                        }
                    }
                }
                codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
                codec.setCallback(callback,StreamLane.handler)
                codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
                maxBitrate = p.bitrate
                currentBitrate = p.bitrate
                lastBitrateAdjustMs = android.os.SystemClock.elapsedRealtime()
                lastCongestionMs = 0L
                return Triple(codec, w, h)
            } catch (e: Throwable) {
                lastErr = e
                runCatching { codec?.release() }
            }
        }
        throw lastErr ?: IllegalStateException("No compatible H.264 encoder profile")
    }

    fun feedback(videoCodec: MediaCodec?, congested: Boolean) {
        val now = android.os.SystemClock.elapsedRealtime()
        if (congested) {
            lastCongestionMs = now
            if (now - lastBitrateAdjustMs >= 1500L && currentBitrate > minBitrate) {
                val next = (currentBitrate * 7 / 10).coerceIn(minBitrate, maxBitrate)
                if (next != currentBitrate) {
                    currentBitrate = next
                    lastBitrateAdjustMs = now
                    runCatching {
                        videoCodec?.setParameters(Bundle().apply {
                            putInt(MediaCodec.PARAMETER_KEY_VIDEO_BITRATE, currentBitrate)
                        })
                    }
                }
            }
        } else if (currentBitrate < maxBitrate && now - lastCongestionMs >= 4000L && now - lastBitrateAdjustMs >= 2000L) {
            val next = (currentBitrate + 250_000).coerceIn(minBitrate, maxBitrate)
            if (next != currentBitrate) {
                currentBitrate = next
                lastBitrateAdjustMs = now
                runCatching {
                    videoCodec?.setParameters(Bundle().apply {
                        putInt(MediaCodec.PARAMETER_KEY_VIDEO_BITRATE, currentBitrate)
                    })
                }
            }
        }
    }
}
