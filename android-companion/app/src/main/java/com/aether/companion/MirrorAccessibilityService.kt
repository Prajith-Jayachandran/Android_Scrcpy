package com.aether.companion

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.graphics.Rect
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject

class MirrorAccessibilityService : AccessibilityService() {
    companion object {
        @Volatile
        var instance: MirrorAccessibilityService? = null
    }

    private val mainHandler = Handler(Looper.getMainLooper())

    override fun onServiceConnected() {
        instance = this
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}

    override fun onInterrupt() {}

    override fun onDestroy() {
        if (instance === this) instance = null
        super.onDestroy()
    }

    fun handleCommand(msg: JSONObject, width: Int, height: Int) {
        val type = msg.optString("type")
        val requestId = msg.optString("requestId")
        val maxW = (width - 1).coerceAtLeast(1).toFloat()
        val maxH = (height - 1).coerceAtLeast(1).toFloat()
        when (type) {
            "tap" -> {
                val x = (msg.optDouble("normX", 0.5) * width).toFloat().coerceIn(0f, maxW)
                val y = (msg.optDouble("normY", 0.5) * height).toFloat().coerceIn(0f, maxH)
                mainHandler.post { performTap(x, y) }
            }
            "swipe" -> {
                val x1 = (msg.optDouble("normX", 0.5) * width).toFloat().coerceIn(0f, maxW)
                val y1 = (msg.optDouble("normY", 0.5) * height).toFloat().coerceIn(0f, maxH)
                val x2 = (msg.optDouble("normX2", 0.5) * width).toFloat().coerceIn(0f, maxW)
                val y2 = (msg.optDouble("normY2", 0.5) * height).toFloat().coerceIn(0f, maxH)
                val dur = msg.optLong("duration", 250L).coerceIn(30L, 5000L)
                mainHandler.post { performSwipe(x1, y1, x2, y2, dur) }
            }
            "key" -> {
                val keyCode = msg.optInt("keyCode")
                mainHandler.post {
                    when (keyCode) {
                        4 -> performGlobalAction(GLOBAL_ACTION_BACK)
                        3 -> performGlobalAction(GLOBAL_ACTION_HOME)
                        187 -> performGlobalAction(GLOBAL_ACTION_RECENTS)
                    }
                }
            }
            "text" -> {
                val text = msg.optString("text", "")
                mainHandler.post {
                    val focus = rootInActiveWindow?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
                    if (focus != null) {
                        val args = Bundle().apply {
                            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
                        }
                        focus.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
                    }
                }
            }
            "context" -> {
                mainHandler.post {
                    val root = rootInActiveWindow
                    val data = JSONObject()
                        .put("width", width)
                        .put("height", height)
                        .put("packageName", root?.packageName?.toString() ?: "")
                        .put("activity", "")
                        .put("locked", false)
                    WifiTransportClient.sendJson(JSONObject().put("requestId", requestId).put("data", data))
                }
            }
            "dump_ui_tree" -> {
                mainHandler.post {
                    val nodes = JSONArray()
                    rootInActiveWindow?.let { collectNodes(it, nodes) }
                    WifiTransportClient.sendJson(JSONObject().put("requestId", requestId).put("data", nodes))
                }
            }
        }
    }

    private fun performTap(x: Float, y: Float) {
        val path = Path().apply { moveTo(x, y) }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, 50))
            .build()
        dispatchGesture(gesture, null, null)
    }

    private fun performSwipe(x1: Float, y1: Float, x2: Float, y2: Float, durationMs: Long) {
        val path = Path().apply {
            moveTo(x1, y1)
            lineTo(x2, y2)
        }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, durationMs))
            .build()
        dispatchGesture(gesture, null, null)
    }

    private fun collectNodes(node: AccessibilityNodeInfo, out: JSONArray) {
        val rect = Rect()
        node.getBoundsInScreen(rect)
        val bounds = JSONArray().put(rect.left).put(rect.top).put(rect.right).put(rect.bottom)
        val center = JSONObject().put("x", rect.centerX()).put("y", rect.centerY())
        out.put(
            JSONObject()
                .put("resourceId", node.viewIdResourceName ?: "")
                .put("text", node.text?.toString() ?: "")
                .put("contentDesc", node.contentDescription?.toString() ?: "")
                .put("className", node.className?.toString() ?: "")
                .put("bounds", bounds)
                .put("center", center)
                .put("clickable", node.isClickable)
                .put("enabled", node.isEnabled)
        )
        for (i in 0 until node.childCount) {
            node.getChild(i)?.let { collectNodes(it, out) }
        }
    }
}
