package com.aether.companion

import android.os.Build
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.UUID
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

object WifiTransportClient {
    interface ControlListener {
        fun onStartStream(audio: Boolean)
        fun onStopStream()
        fun onRequestKeyframe()
        fun onCongestionFeedback(congested: Boolean)
        fun onControlCommand(msg: JSONObject)
        fun onConnectionState(connected: Boolean, message: String)
    }

    interface StateObserver {
        fun onStateChanged(connected: Boolean, connecting: Boolean, streaming: Boolean, message: String)
    }

    @Volatile var pairing: String? = null
        private set
    private fun retirePairing() {
        pairing = null
        val owner = listener
        listener = null
        owner?.onConnectionState(false,"Connection ended")
    }
    private var socket: WebSocket? = null
    @Volatile private var listener: ControlListener? = null
    val hasCaptureOwner: Boolean get() = listener != null
    private var observer: StateObserver? = null

    @Volatile var isConnected: Boolean = false
        private set
    @Volatile var isConnecting: Boolean = false
        private set
    @Volatile var isStreaming: Boolean = false
        private set
    @Volatile var lastStatus: String = "Ready to pair over Wi-Fi / Hotspot"
        private set

    @Volatile var pendingStartAudio: Boolean? = null
        private set
    @Volatile var streamRequested: Boolean = false
        private set
    var streamId = 0L
        private set
    private val sender = WirelessSender()
    private var sample = StreamSample()
    private val report = object : Runnable {
        override fun run() {
            if (!streamRequested || !isStreaming) return
            val snapshot = sample.take(streamId)
            socket?.let { if (it.queueSize() < 32768) it.send(snapshot.toString()) }
            StreamLane.handler.postDelayed(this,1000)
        }
    }
    private fun resetStream() {
        StreamLane.handler.removeCallbacks(report)
        sender.reset()
        pendingStartAudio = null
        streamRequested = false
        isStreaming = false
        listener?.onStopStream()
    }

    private val deviceUuid: String = Build.MODEL.replace(Regex("[^A-Za-z0-9._-]"), "_") + "-" +
        UUID.randomUUID().toString().take(8)

    fun setListener(l: ControlListener?) = StreamLane.run {
        listener = l
        val audio = pendingStartAudio
        if (l != null && (audio != null || streamRequested)) {
            pendingStartAudio = null
            l.onStartStream(audio ?: false)
        }
    }

    fun requestPhoneStartStream(audio: Boolean = false) = StreamLane.run {
        if (!isConnected || isStreaming) return@run
        socket?.send(JSONObject().put("type", "phone-start-stream").put("audio", audio).toString())
    }

    fun setObserver(o: StateObserver?) = StreamLane.run {
        observer = o
        o?.onStateChanged(isConnected, isConnecting, isStreaming, lastStatus)
    }

    fun updateStreamingState(streaming: Boolean, message: String? = null) {
        if (streaming != isStreaming) {
            StreamLane.handler.removeCallbacks(report)
            if (streaming) {
                sample = StreamSample()
                StreamLane.handler.postDelayed(report,1000)
            }
        }
        isStreaming = streaming
        if (message != null) lastStatus = message
        observer?.onStateChanged(isConnected, isConnecting, isStreaming, lastStatus)
    }

    fun connect(ips: List<String>, port: Int, pairingToken: String, expectedFingerprintHex: String, width: Int, height: Int) = StreamLane.run {
        disconnect(silent = true)
        if (ips.isEmpty()) {
            isConnecting = false
            lastStatus = "No LAN IP found in QR code"
            observer?.onStateChanged(false, false, false, lastStatus)
            return@run
        }
        isConnecting = true
        connectAttempt(ips, 0, port, pairingToken, expectedFingerprintHex, width, height)
    }

    private fun connectAttempt(
        ips: List<String>,
        index: Int,
        port: Int,
        pairingToken: String,
        expectedFingerprintHex: String,
        width: Int,
        height: Int
    ) {
        val ip = ips[index]
        lastStatus = "Connecting to $ip:$port..."
        observer?.onStateChanged(false, true, false, lastStatus)

        val req = runCatching { Request.Builder().url("wss://$ip:$port/wifi-ingest").build() }
            .getOrElse { disconnect(); return }
        val client = pinnedSocket(expectedFingerprintHex)
        socket = client.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) = StreamLane.run {
                if (socket !== webSocket) return@run
                val pair = JSONObject()
                    .put("type", "pair").put("streamProtocol",2)
                    .put("pairingToken", pairingToken)
                    .put("deviceUuid", deviceUuid)
                    .put("model", Build.MODEL)
                    .put("width", width)
                    .put("height", height)
                webSocket.send(pair.toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) = StreamLane.run {
                if (socket !== webSocket) return@run
                val msg = runCatching { JSONObject(text) }.getOrNull() ?: return@run
                if (!isConnected && msg.optString("type") != "paired") return@run
                when (msg.optString("type")) {
                    "paired" -> {
                        isConnecting = false
                        if (isConnected) return@run
                        pairing = UUID.randomUUID().toString()
                        isConnected = true
                        isStreaming = false
                        lastStatus = "Paired ($ip) • Grant screen capture to stream"
                        listener?.onConnectionState(true, lastStatus)
                        observer?.onStateChanged(true, false, false, lastStatus)
                    }
                    "start-stream" -> {
                        isConnecting = false
                        resetStream()
                        streamId = msg.optLong("streamId",0)
                        streamRequested = true
                        val audio = msg.optBoolean("audio", false)
                        if (listener != null) {
                            listener?.onStartStream(audio)
                        } else {
                            pendingStartAudio = audio
                            lastStatus = "Paired ($ip) • Grant screen capture to stream"
                            observer?.onStateChanged(true, false, false, lastStatus)
                        }
                    }
                    "stop-stream" -> {
                        resetStream()
                        lastStatus = "Paired ($ip) • Stream Paused"
                        observer?.onStateChanged(true, false, false, lastStatus)
                    }
                    "request-keyframe" -> {
                        sender.waitForKey()
                        listener?.onCongestionFeedback(true)
                        listener?.onRequestKeyframe()
                    }
                    else -> runCatching { listener?.onControlCommand(msg) }.let { Unit }
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = StreamLane.run {
                if (socket !== webSocket) return@run
                socket = null
                resetStream()
                if (index + 1 < ips.size && !isConnected) {
                    connectAttempt(ips, index + 1, port, pairingToken, expectedFingerprintHex, width, height)
                    return@run
                }
                isConnecting = false
                isConnected = false
                isStreaming = false
                val detail = t.message ?: "Connection error"
                lastStatus = "Cannot reach PC ($ip:$port). Ensure phone is on the same Wi-Fi / Hotspot (not Mobile Data). [$detail]"
                retirePairing()
                observer?.onStateChanged(false, false, false, lastStatus)
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) = StreamLane.run {
                if (socket !== webSocket) return@run
                disconnect()
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = StreamLane.run {
                if (socket !== webSocket) return@run
                socket = null
                resetStream()
                isConnecting = false
                isConnected = false
                isStreaming = false
                lastStatus = reason.ifEmpty { "Disconnected" }
                retirePairing()
                observer?.onStateChanged(false, false, false, lastStatus)
            }
        })
    }

    fun sendJson(obj: JSONObject) = StreamLane.run {
        socket?.send(obj.toString())
    }

    fun sendVideoFrame(flags: Byte, ptsMicros: Long, nalu: ByteArray): Boolean {
        if (!streamRequested) return false
        val ws = socket ?: return false
        val sent = sender.video(ws,listener,flags,ptsMicros,nalu)
        if (flags.toInt() and 2 == 0) sample.frame(ws.queueSize(),sent)
        return sent
    }

    fun sendAudioFrame(ptsMicros: Long, pcm: ByteArray) {
        if (streamRequested) sender.audio(socket ?: return,ptsMicros,pcm)
    }

    fun sendDisconnect() = StreamLane.run {
        runCatching {
            socket?.send(JSONObject().put("type", "disconnect-graceful").toString())
        }
        disconnect()
    }

    fun disconnect(silent: Boolean = false): Unit = StreamLane.run {
        resetStream()
        isConnecting = false
        isConnected = false
        isStreaming = false
        streamRequested = false
        pendingStartAudio = null
        retirePairing()
        socket?.close(1000, "Client closed")
        socket = null
        if (!silent) {
            lastStatus = "Disconnected"
            observer?.onStateChanged(false, false, false, lastStatus)
        }
    }
}
