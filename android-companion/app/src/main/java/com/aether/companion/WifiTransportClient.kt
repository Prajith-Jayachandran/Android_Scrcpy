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
        fun onControlCommand(msg: JSONObject)
        fun onConnectionState(connected: Boolean, message: String)
    }

    interface StateObserver {
        fun onStateChanged(connected: Boolean, connecting: Boolean, streaming: Boolean, message: String)
    }

    private var socket: WebSocket? = null
    private var listener: ControlListener? = null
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

    private val deviceUuid: String = Build.MODEL.replace(Regex("[^A-Za-z0-9._-]"), "_") + "-" +
        UUID.randomUUID().toString().take(8)

    fun setListener(l: ControlListener?) {
        listener = l
        val audio = pendingStartAudio
        if (l != null && (audio != null || streamRequested)) {
            pendingStartAudio = null
            l.onStartStream(audio ?: false)
        }
    }

    fun setObserver(o: StateObserver?) {
        observer = o
        o?.onStateChanged(isConnected, isConnecting, isStreaming, lastStatus)
    }

    fun updateStreamingState(streaming: Boolean, message: String? = null) {
        isStreaming = streaming
        if (message != null) lastStatus = message
        observer?.onStateChanged(isConnected, isConnecting, isStreaming, lastStatus)
    }

    fun connect(ips: List<String>, port: Int, pairingToken: String, expectedFingerprintHex: String, width: Int, height: Int) {
        if (ips.isEmpty()) {
            isConnecting = false
            lastStatus = "No LAN IP found in QR code"
            observer?.onStateChanged(false, false, false, lastStatus)
            return
        }
        disconnect(silent = true)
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

        val trustManager = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                val leaf = chain?.firstOrNull() ?: throw SecurityException("Missing server certificate")
                val digest = MessageDigest.getInstance("SHA-256").digest(leaf.encoded)
                val actualHex = digest.joinToString("") { "%02x".format(it) }
                if (!actualHex.equals(expectedFingerprintHex.trim(), ignoreCase = true)) {
                    throw SecurityException("Certificate fingerprint mismatch")
                }
            }
            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }

        val ssl = SSLContext.getInstance("TLS").apply {
            init(null, arrayOf(trustManager), SecureRandom())
        }

        val client = OkHttpClient.Builder()
            .sslSocketFactory(ssl.socketFactory, trustManager)
            .hostnameVerifier { _, _ -> true }
            .connectTimeout(2500, TimeUnit.MILLISECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .pingInterval(15, TimeUnit.SECONDS)
            .build()

        val req = Request.Builder().url("wss://$ip:$port/wifi-ingest").build()
        socket = client.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                val pair = JSONObject()
                    .put("type", "pair")
                    .put("pairingToken", pairingToken)
                    .put("deviceUuid", deviceUuid)
                    .put("model", Build.MODEL)
                    .put("width", width)
                    .put("height", height)
                webSocket.send(pair.toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val msg = JSONObject(text)
                when (msg.optString("type")) {
                    "paired" -> {
                        isConnecting = false
                        isConnected = true
                        isStreaming = false
                        lastStatus = "Paired ($ip) • Click Start Mirror in Aether"
                        listener?.onConnectionState(true, lastStatus)
                        observer?.onStateChanged(true, false, false, lastStatus)
                    }
                    "start-stream" -> {
                        isConnecting = false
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
                        pendingStartAudio = null
                        streamRequested = false
                        isStreaming = false
                        lastStatus = "Paired ($ip) • Stream Paused"
                        listener?.onStopStream()
                        observer?.onStateChanged(true, false, false, lastStatus)
                    }
                    else -> listener?.onControlCommand(msg)
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (index + 1 < ips.size && !isConnected) {
                    connectAttempt(ips, index + 1, port, pairingToken, expectedFingerprintHex, width, height)
                    return
                }
                isConnecting = false
                isConnected = false
                isStreaming = false
                val detail = t.message ?: "Connection error"
                lastStatus = "Cannot reach PC ($ip:$port). Ensure phone is on the same Wi-Fi / Hotspot (not Mobile Data). [$detail]"
                listener?.onConnectionState(false, lastStatus)
                observer?.onStateChanged(false, false, false, lastStatus)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                isConnecting = false
                isConnected = false
                isStreaming = false
                lastStatus = reason.ifEmpty { "Disconnected" }
                listener?.onConnectionState(false, lastStatus)
                observer?.onStateChanged(false, false, false, lastStatus)
            }
        })
    }

    fun sendJson(obj: JSONObject) {
        socket?.send(obj.toString())
    }

    fun sendVideoFrame(flags: Byte, ptsMicros: Long, nalu: ByteArray): Boolean {
        val ws = socket ?: return false
        val isKey = (flags.toInt() and 0x01) != 0
        val isConfig = (flags.toInt() and 0x02) != 0
        val queued = ws.queueSize()
        // Only drop delta frames if WebSocket queue is severely congested (>1.5 MB) to avoid breaking H.264 GOPs
        if (!isConfig && !isKey && queued > 1_500_000L) return false

        val buf = ByteBuffer.allocate(10 + nalu.size).order(ByteOrder.BIG_ENDIAN)
        buf.put(0x01)
        buf.put(flags)
        buf.putLong(ptsMicros)
        buf.put(nalu)
        return ws.send(buf.array().toByteString())
    }

    fun sendAudioFrame(ptsMicros: Long, pcm: ByteArray) {
        val buf = ByteBuffer.allocate(9 + pcm.size).order(ByteOrder.BIG_ENDIAN)
        buf.put(0x02)
        buf.putLong(ptsMicros)
        buf.put(pcm)
        socket?.send(buf.array().toByteString())
    }

    fun sendDisconnect() {
        runCatching {
            socket?.send(JSONObject().put("type", "disconnect-graceful").toString())
        }
        disconnect()
    }

    fun disconnect(silent: Boolean = false) {
        isConnecting = false
        isConnected = false
        isStreaming = false
        streamRequested = false
        pendingStartAudio = null
        socket?.close(1000, "Client closed")
        socket = null
        if (!silent) {
            lastStatus = "Disconnected"
            observer?.onStateChanged(false, false, false, lastStatus)
        }
    }
}
