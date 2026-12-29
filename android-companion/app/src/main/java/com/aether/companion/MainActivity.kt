package com.aether.companion

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.util.DisplayMetrics
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import org.json.JSONObject

class MainActivity : AppCompatActivity(), WifiTransportClient.StateObserver {
    private lateinit var holoCore: HoloCoreView
    private lateinit var statusPill: TextView
    private lateinit var streamBadge: TextView
    private lateinit var touchBadge: TextView
    private lateinit var scanBtn: Button
    private lateinit var captureBtn: Button
    private lateinit var disconnectBtn: Button
    private var captureRequested = false
    private var consentPairing: String? = null

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString("consentPairing",consentPairing)
        outState.putBoolean("captureRequested",captureRequested)
        super.onSaveInstanceState(outState)
    }

    private fun getRealScreenSize(): Triple<Int, Int, Int> {
        val density = resources.displayMetrics.densityDpi
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bounds = windowManager.currentWindowMetrics.bounds
            return Triple(bounds.width(), bounds.height(), density)
        }
        val dm = DisplayMetrics()
        @Suppress("DEPRECATION")
        windowManager.defaultDisplay.getRealMetrics(dm)
        return Triple(dm.widthPixels, dm.heightPixels, dm.densityDpi)
    }

    private val qrLauncher = registerForActivityResult(ScanContract()) { result ->
        val raw = result.contents ?: return@registerForActivityResult
        runCatching {
            val qr = JSONObject(raw)
            val (realW, realH, _) = getRealScreenSize()
            val ipsArr = qr.optJSONArray("ips")
            val ips = ArrayList<String>()
            if (ipsArr != null) {
                for (i in 0 until ipsArr.length()) {
                    val addr = ipsArr.optString(i)
                    if (addr.isNotEmpty()) ips.add(addr)
                }
            }
            val port = qr.optInt("port", 3443)
            val token = qr.optString("pairingToken")
            val fp = qr.optString("certFingerprint")
            captureRequested = false
            // Connect immediately first; MediaProjection is requested once paired
            WifiTransportClient.connect(ips, port, token, fp, realW, realH)
        }.onFailure {
            updateStatusUi(false, false, false, "Invalid Aether QR code")
        }
    }

    private val projectionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { res ->
        val consent = consentPairing ?: return@registerForActivityResult
        consentPairing = null
        if (consent != WifiTransportClient.pairing) return@registerForActivityResult
        if (res.resultCode != Activity.RESULT_OK || res.data == null) {
            captureRequested = false
            updateStatusUi(
                WifiTransportClient.isConnected,
                false,
                WifiTransportClient.isStreaming,
                "Screen capture permission denied. Tap Grant Screen Capture to retry."
            )
            return@registerForActivityResult
        }
        val (realW, realH, density) = getRealScreenSize()
        val svc = Intent(this, MirrorForegroundService::class.java).apply {
            action = MirrorForegroundService.ACTION_START
            putExtra("consentPairing",consent)
            putExtra(MirrorForegroundService.EXTRA_RESULT_CODE, res.resultCode)
            putExtra(MirrorForegroundService.EXTRA_RESULT_DATA, res.data)
            putExtra(MirrorForegroundService.EXTRA_WIDTH, realW)
            putExtra(MirrorForegroundService.EXTRA_HEIGHT, realH)
            putExtra(MirrorForegroundService.EXTRA_DENSITY, density)
        }
        startForegroundService(svc)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        consentPairing = savedInstanceState?.getString("consentPairing")
        captureRequested = savedInstanceState?.getBoolean("captureRequested") ?: false
        window.statusBarColor = Color.parseColor("#040305")
        window.navigationBarColor = Color.parseColor("#040305")

        val dp = resources.displayMetrics.density
        fun px(v: Int) = (v * dp).toInt()

        fun cardBg(fill: String, stroke: String, radiusDp: Int = 16): GradientDrawable {
            return GradientDrawable().apply {
                setColor(Color.parseColor(fill))
                setStroke(px(1), Color.parseColor(stroke))
                cornerRadius = px(radiusDp).toFloat()
            }
        }

        fun gradientBtnBg(startHex: String, endHex: String, strokeHex: String): GradientDrawable {
            return GradientDrawable(
                GradientDrawable.Orientation.LEFT_RIGHT,
                intArrayOf(Color.parseColor(startHex), Color.parseColor(endHex))
            ).apply {
                setStroke(px(1), Color.parseColor(strokeHex))
                cornerRadius = px(14).toFloat()
            }
        }

        fun attach3dPress(btn: Button) {
            btn.elevation = px(8).toFloat()
            btn.setOnTouchListener { v, ev ->
                when (ev.actionMasked) {
                    MotionEvent.ACTION_DOWN -> v.animate().scaleX(0.97f).scaleY(0.97f).translationZ(-px(4).toFloat()).setDuration(80).start()
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> v.animate().scaleX(1f).scaleY(1f).translationZ(0f).setDuration(140).start()
                }
                false
            }
        }

        holoCore = HoloCoreView(this).apply {
            layoutParams = LinearLayout.LayoutParams(px(68), px(68)).apply {
                gravity = Gravity.CENTER_HORIZONTAL
            }
        }

        val title = TextView(this).apply {
            text = "Aether Mirror"
            textSize = 24f
            setTextColor(Color.parseColor("#f1f5f9"))
            paint.isFakeBoldText = true
            gravity = Gravity.CENTER
            setShadowLayer(px(12).toFloat(), 0f, 0f, Color.parseColor("#e11d48"))
        }
        val subtitle = TextView(this).apply {
            text = "PRO 60 FPS · 3D HOLOGRAPHIC BRIDGE"
            textSize = 10.5f
            setTextColor(Color.parseColor("#fb7185"))
            letterSpacing = 0.12f
            gravity = Gravity.CENTER
        }

        statusPill = TextView(this).apply {
            text = "Ready to pair over Wi-Fi / Hotspot"
            textSize = 13f
            setTextColor(Color.parseColor("#cbd5e1"))
            setPadding(px(14), px(10), px(14), px(10))
            background = cardBg("#0b1220", "#334155", 12)
        }

        streamBadge = TextView(this).apply {
            text = "STREAM: OFF"
            textSize = 11f
            setTextColor(Color.parseColor("#94a3b8"))
            setPadding(px(12), px(6), px(12), px(6))
            background = cardBg("#090d16", "#1e293b", 10)
            gravity = Gravity.CENTER
        }

        touchBadge = TextView(this).apply {
            text = "TOUCH CONTROL: CHECKING..."
            textSize = 11f
            setTextColor(Color.parseColor("#94a3b8"))
            setPadding(px(12), px(6), px(12), px(6))
            background = cardBg("#090d16", "#1e293b", 10)
            gravity = Gravity.CENTER
        }

        scanBtn = Button(this).apply {
            text = "Scan Aether Mirror QR"
            textSize = 14f
            isAllCaps = false
            setTextColor(Color.WHITE)
            background = gradientBtnBg("#dc2626", "#881337", "#fb7185")
            setPadding(px(16), px(14), px(16), px(14))
            attach3dPress(this)
            setOnClickListener {
                qrLauncher.launch(ScanOptions().setPrompt("Scan Aether Mirror Wi-Fi QR"))
            }
        }

        captureBtn = Button(this).apply {
            text = "Grant Screen Capture"
            textSize = 13f
            isAllCaps = false
            setTextColor(Color.parseColor("#67e8f9"))
            background = cardBg("#082230", "#06b6d4", 14)
            setPadding(px(14), px(12), px(14), px(12))
            visibility = View.GONE
            attach3dPress(this)
            setOnClickListener {
                val mgr = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                if (consentPairing == null && WifiTransportClient.pairing != null) {
                    consentPairing = WifiTransportClient.pairing
                    projectionLauncher.launch(mgr.createScreenCaptureIntent())
                }
            }
        }

        disconnectBtn = Button(this).apply {
            text = "Disconnect Phone"
            textSize = 13f
            isAllCaps = false
            setTextColor(Color.parseColor("#fda4af"))
            background = cardBg("#2b0d16", "#f43f5e", 14)
            setPadding(px(16), px(12), px(16), px(12))
            visibility = View.GONE
            attach3dPress(this)
            setOnClickListener {
                captureRequested = false
                val stopIntent = Intent(this@MainActivity, MirrorForegroundService::class.java).apply {
                    action = MirrorForegroundService.ACTION_DISCONNECT
                }
                startService(stopIntent)
                WifiTransportClient.sendDisconnect()
            }
        }

        val accessBtn = Button(this).apply {
            text = "Enable Touch Control (Accessibility)"
            textSize = 12f
            isAllCaps = false
            setTextColor(Color.parseColor("#c7d2fe"))
            background = cardBg("#111827", "#334155", 14)
            setPadding(px(14), px(12), px(14), px(12))
            attach3dPress(this)
            setOnClickListener {
                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            }
        }

        val cardInner = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(px(20), px(22), px(20), px(22))
            fun space(h: Int) = View(this@MainActivity).apply {
                layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, px(h))
            }
            addView(holoCore)
            addView(space(8))
            addView(title)
            addView(space(2))
            addView(subtitle)
            addView(space(16))
            addView(statusPill)
            addView(space(10))
            addView(streamBadge)
            addView(space(8))
            addView(touchBadge)
            addView(space(18))
            addView(scanBtn)
            addView(space(10))
            addView(captureBtn)
            addView(space(12))
            addView(disconnectBtn)
            addView(space(12))
            addView(accessBtn)
        }

        val card = HoloGlassCard(this).apply {
            background = cardBg("#cc0e080a", "#7f1d1d", 22)
            addView(cardInner)
        }

        val contentLayer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(px(20), px(20), px(20), px(20))
            addView(card)
        }

        val root = FrameLayout(this).apply {
            addView(
                HoloBackdropView(this@MainActivity),
                FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)
            )
            addView(
                contentLayer,
                FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)
            )
        }
        setContentView(root)
    }

    override fun onStart() {
        super.onStart()
        WifiTransportClient.setObserver(this)
        refreshTouchStatus()
    }

    override fun onResume() {
        super.onResume()
        refreshTouchStatus()
    }

    override fun onStop() {
        WifiTransportClient.setObserver(null)
        super.onStop()
    }

    private fun refreshTouchStatus() {
        val enabled = MirrorAccessibilityService.instance != null
        touchBadge.text = if (enabled) "TOUCH CONTROL: ENABLED" else "TOUCH CONTROL: DISABLED (TAP BELOW)"
        touchBadge.setTextColor(Color.parseColor(if (enabled) "#6ee7b7" else "#fcd34d"))
    }

    override fun onStateChanged(connected: Boolean, connecting: Boolean, streaming: Boolean, message: String) {
        val generation = WifiTransportClient.pairing
        runOnUiThread {
            if (generation != WifiTransportClient.pairing || isDestroyed) return@runOnUiThread
            if (!connected) captureRequested = false
            if (connected && !streaming && !WifiTransportClient.hasCaptureOwner && !captureRequested) {
                captureRequested = true
                val mgr = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                if (consentPairing == null && WifiTransportClient.pairing != null) {
                    consentPairing = WifiTransportClient.pairing
                    projectionLauncher.launch(mgr.createScreenCaptureIntent())
                }
            }
            updateStatusUi(connected, connecting, streaming, message)
        }
    }

    private fun updateStatusUi(connected: Boolean, connecting: Boolean, streaming: Boolean, message: String) {
        statusPill.text = message
        val dp = resources.displayMetrics.density
        fun px(v: Int) = (v * dp).toInt()
        fun pill(fill: String, stroke: String) = GradientDrawable().apply {
            setColor(Color.parseColor(fill))
            setStroke(px(1), Color.parseColor(stroke))
            cornerRadius = px(12).toFloat()
        }

        if (streaming) {
            holoCore.setStateColors("#6ee7b7", "#06b6d4")
            statusPill.setTextColor(Color.parseColor("#6ee7b7"))
            statusPill.background = pill("#06281e", "#10b981")
            streamBadge.text = "STREAM: ACTIVE (60 FPS)"
            streamBadge.setTextColor(Color.parseColor("#6ee7b7"))
        } else if (connected) {
            holoCore.setStateColors("#fb7185", "#dc2626")
            statusPill.setTextColor(Color.parseColor("#fda4af"))
            statusPill.background = pill("#280811", "#e11d48")
            streamBadge.text = "STREAM: READY / STANDBY"
            streamBadge.setTextColor(Color.parseColor("#fda4af"))
        } else if (connecting) {
            holoCore.setStateColors("#fcd34d", "#f59e0b")
            statusPill.setTextColor(Color.parseColor("#fcd34d"))
            statusPill.background = pill("#291a04", "#f59e0b")
            streamBadge.text = "CONNECTING..."
            streamBadge.setTextColor(Color.parseColor("#fcd34d"))
        } else {
            holoCore.setStateColors("#fb7185", "#991b1b")
            statusPill.setTextColor(Color.parseColor("#cbd5e1"))
            statusPill.background = pill("#12090c", "#4c1d24")
            streamBadge.text = "STREAM: OFF"
            streamBadge.setTextColor(Color.parseColor("#94a3b8"))
        }

        val active = connected || streaming
        // Only show Disconnect when actually connected or streaming!
        disconnectBtn.visibility = if (active) View.VISIBLE else View.GONE
        captureBtn.visibility = if (connected && !streaming) View.VISIBLE else View.GONE
        scanBtn.visibility = if (active || connecting) View.GONE else View.VISIBLE
    }
}
