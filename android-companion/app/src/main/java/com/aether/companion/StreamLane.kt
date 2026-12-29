package com.aether.companion

import android.os.Handler
import android.os.HandlerThread
import android.os.Looper

// Process-scoped owner. No joins, synchronous waits or nested locks.
internal object StreamLane {
    val handler = Handler(HandlerThread("AetherStream", android.os.Process.THREAD_PRIORITY_DISPLAY)
        .apply { start() }.looper)
    fun run(task: () -> Unit) {
        if (Looper.myLooper() === handler.looper) task() else handler.post { task() }
    }
}
