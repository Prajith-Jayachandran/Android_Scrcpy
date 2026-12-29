package com.aether.companion

import android.media.MediaCodec
import android.media.MediaFormat
import java.io.ByteArrayOutputStream

internal class EncoderOutput(
    private val current: (MediaCodec) -> Boolean,
    private val fail: (Throwable) -> Unit
) : MediaCodec.Callback() {
    override fun onInputBufferAvailable(codec: MediaCodec, index: Int) = Unit
    override fun onError(codec: MediaCodec, error: MediaCodec.CodecException) {
        if (current(codec)) fail(error)
    }
    override fun onOutputFormatChanged(codec: MediaCodec, format: MediaFormat) {
        if (!current(codec)) return
        runCatching {
            val config = ByteArrayOutputStream()
            for (key in listOf("csd-0","csd-1")) format.getByteBuffer(key)?.duplicate()?.let {
                config.write(ByteArray(it.remaining()).also { bytes -> it.get(bytes) })
            }
            if (config.size() > 0) WifiTransportClient.sendVideoFrame(2,0L,config.toByteArray())
        }.onFailure(fail)
    }
    override fun onOutputBufferAvailable(codec: MediaCodec, index: Int, info: MediaCodec.BufferInfo) {
        if (!current(codec)) return // retired codec was already released
        runCatching {
            val data = try {
                if (info.size == 0) null else {
                    val buffer = checkNotNull(codec.getOutputBuffer(index))
                    buffer.position(info.offset)
                    ByteArray(info.size).also { buffer.get(it) }
                }
            } finally { codec.releaseOutputBuffer(index,false) }
            if (data != null) {
                val flags = info.flags and (MediaCodec.BUFFER_FLAG_KEY_FRAME or MediaCodec.BUFFER_FLAG_CODEC_CONFIG)
                WifiTransportClient.sendVideoFrame(flags.toByte(),info.presentationTimeUs,data)
            }
        }.onFailure(fail)
    }
}
