package com.aether.companion

import android.os.SystemClock
import okhttp3.WebSocket
import okio.ByteString.Companion.toByteString
import java.nio.ByteBuffer

internal class WirelessSender {
    private var waiting = false
    private var lastRequest = 0L
    fun reset() { waiting = false; lastRequest = 0 }
    fun waitForKey() { waiting = true; lastRequest = SystemClock.elapsedRealtime() }

    fun video(ws: WebSocket, listener: WifiTransportClient.ControlListener?, flags: Byte, pts: Long, payload: ByteArray): Boolean {
        val config = flags.toInt() and 2 != 0
        val key = flags.toInt() and 1 != 0
        val queued = ws.queueSize()
        // queueSize excludes this packet. Allow a recovery IDR through a
        // modest backlog, while still bounding stale work under overload.
        val saturated = queued > (if (key) 98304L else 32768L)
        if (!config && (saturated || waiting && !key)) {
            if (!waiting || saturated) listener?.onCongestionFeedback(true)
            waiting = true
            val now = SystemClock.elapsedRealtime()
            if (queued <= 8192 && now - lastRequest >= 350) {
                lastRequest = now
                listener?.onRequestKeyframe()
            }
            return false
        }
        if (queued <= 8192L && !waiting) listener?.onCongestionFeedback(false)
        val packet = ByteBuffer.allocate(10+payload.size).put(1).put(flags).putLong(pts).put(payload)
        val sent = ws.send(packet.array().toByteString())
        if (key && sent) waiting = false
        if (!sent) waiting = true
        return sent
    }

    fun audio(ws: WebSocket, pts: Long, pcm: ByteArray) {
        if (ws.queueSize() > 16384) return
        ws.send(ByteBuffer.allocate(9+pcm.size).put(2).putLong(pts).put(pcm).array().toByteString())
    }
}
