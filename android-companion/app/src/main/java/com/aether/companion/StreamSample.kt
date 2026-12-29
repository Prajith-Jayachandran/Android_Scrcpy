package com.aether.companion

import android.os.SystemClock
import org.json.JSONObject
import kotlin.math.roundToInt

// Owned by StreamLane. Sample only local intervals, never subtract phone and PC clocks.
internal class StreamSample {
    private var encoded = 0
    private var submitted = 0
    private var high = 0L
    private var start = SystemClock.elapsedRealtime()
    fun frame(queued: Long, accepted: Boolean) {
        encoded++
        if (accepted) submitted++
        high = maxOf(high,queued)
    }
    fun take(id: Long): JSONObject {
        val now = SystemClock.elapsedRealtime()
        val seconds = maxOf(1L,now-start)/1000.0
        val payload = JSONObject().put("type","stream-sample").put("streamId",id)
            .put("encoded",(encoded/seconds).roundToInt())
            .put("submitted",(submitted/seconds).roundToInt()).put("peakBytes",high)
        encoded = 0
        submitted = 0
        high = 0
        start = now
        return payload
    }
}
