package com.aether.companion

import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.projection.MediaProjection
import android.view.Surface

internal class ProjectionOutput {
    private var display: VirtualDisplay? = null
    private var surface: Surface? = null
    fun attach(projection: MediaProjection, w: Int, h: Int, dpi: Int, input: Surface) {
        surface = input
        val existing = display
        if (existing == null) {
            display = checkNotNull(projection.createVirtualDisplay("AetherWifiMirror", w,h,dpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,input,null,StreamLane.handler))
        } else {
            existing.resize(w,h,dpi)
            existing.surface = input
        }
    }
    fun detach() {
        runCatching { display?.surface = null }
        surface?.release()
        surface = null
    }
    fun release() {
        detach()
        runCatching { display?.release() }
        display = null
    }
}
