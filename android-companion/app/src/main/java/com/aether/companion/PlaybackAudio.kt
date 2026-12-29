package com.aether.companion

import android.media.*
import android.media.projection.MediaProjection
import android.os.Build

internal class PlaybackAudio {
    private var audioRecord: AudioRecord? = null
    fun start(projection: MediaProjection?) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || audioRecord != null) return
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
        val pcm = ByteArray(3840)
        val poll = object : Runnable {
            override fun run() {
                if (audioRecord !== rec) return
                val n = runCatching { rec.read(pcm,0,pcm.size,AudioRecord.READ_NON_BLOCKING) }.getOrDefault(-1)
                if (n < 0) { stop(); return }
                if (n > 0) WifiTransportClient.sendAudioFrame(System.nanoTime()/1000,pcm.copyOf(n))
                StreamLane.handler.postDelayed(this,10)
            }
        }
        StreamLane.handler.post(poll)
    }
    fun stop() {
        val old = audioRecord
        audioRecord = null
        runCatching { old?.stop() }
        runCatching { old?.release() }
    }
}
