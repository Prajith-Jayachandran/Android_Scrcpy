package com.aether.companion

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.SweepGradient
import android.view.MotionEvent
import android.view.View
import android.view.animation.LinearInterpolator
import android.widget.FrameLayout
import kotlin.math.cos
import kotlin.math.sin

/**
 * Full-screen 3D holographic perspective grid + ambient indigo/cyan volumetric glow
 * preserving the exact Aether Mirror #04060c / #4f46e5 / #22d3ee palette.
 */
class HoloBackdropView(context: Context) : View(context) {
    private var phase = 0f
    private val animator = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 6000L
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()
        addUpdateListener {
            phase = it.animatedValue as Float
            invalidate()
        }
    }

    private val gridPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 1.2f
    }
    private val glowPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val scanPaint = Paint(Paint.ANTI_ALIAS_FLAG)

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        animator.start()
    }

    override fun onDetachedFromWindow() {
        animator.cancel()
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        val w = width.toFloat()
        val h = height.toFloat()
        if (w <= 0f || h <= 0f) return

        canvas.drawColor(Color.parseColor("#040305"))

        // Ambient crimson top-left & deep ember bottom-right volumetric blooms
        glowPaint.shader = RadialGradient(
            w * 0.22f, h * 0.18f, w * 0.85f,
            intArrayOf(Color.argb(64, 225, 29, 72), Color.TRANSPARENT),
            null, Shader.TileMode.CLAMP
        )
        canvas.drawRect(0f, 0f, w, h, glowPaint)

        glowPaint.shader = RadialGradient(
            w * 0.82f, h * 0.82f, w * 0.8f,
            intArrayOf(Color.argb(52, 153, 27, 27), Color.TRANSPARENT),
            null, Shader.TileMode.CLAMP
        )
        canvas.drawRect(0f, 0f, w, h, glowPaint)

        // Subtle 3D perspective floor grid
        val horizonY = h * 0.56f
        val vanishX = w * 0.5f
        gridPaint.color = Color.argb(28, 225, 29, 72)
        for (i in -6..6) {
            val bottomX = vanishX + i * (w * 0.18f)
            canvas.drawLine(vanishX + i * 18f, horizonY, bottomX, h, gridPaint)
        }
        for (row in 1..8) {
            val t = ((row / 8f) + phase * 0.125f) % 1f
            val y = horizonY + (t * t) * (h - horizonY)
            gridPaint.color = Color.argb((t * 40).toInt().coerceIn(4, 40), 251, 113, 133)
            canvas.drawLine(0f, y, w, y, gridPaint)
        }

        // Travelling holographic scanline
        val scanY = phase * h
        scanPaint.shader = LinearGradient(
            0f, scanY - 40f, 0f, scanY + 40f,
            intArrayOf(Color.TRANSPARENT, Color.argb(26, 244, 63, 94), Color.TRANSPARENT),
            null, Shader.TileMode.CLAMP
        )
        canvas.drawRect(0f, scanY - 40f, w, scanY + 40f, scanPaint)
    }
}

/**
 * 3D rotating holographic status orb reflecting Idle / Connecting / Ready / Streaming states.
 */
class HoloCoreView(context: Context) : View(context) {
    private var angle = 0f
    private var accentColor = Color.parseColor("#22d3ee")
    private var secondaryColor = Color.parseColor("#6366f1")

    private val animator = ValueAnimator.ofFloat(0f, 360f).apply {
        duration = 4200L
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()
        addUpdateListener {
            angle = it.animatedValue as Float
            invalidate()
        }
    }

    private val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }
    private val corePaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val sweepMatrix = Matrix()
    private val oval = RectF()

    fun setStateColors(primaryHex: String, secondaryHex: String) {
        accentColor = Color.parseColor(primaryHex)
        secondaryColor = Color.parseColor(secondaryHex)
        invalidate()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        animator.start()
    }

    override fun onDetachedFromWindow() {
        animator.cancel()
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        val cx = width / 2f
        val cy = height / 2f
        val r = (minOf(width, height) / 2f) - 10f
        if (r <= 4f) return

        // Inner volumetric orb glow
        corePaint.shader = RadialGradient(
            cx, cy, r * 0.85f,
            intArrayOf(
                Color.argb(120, Color.red(accentColor), Color.green(accentColor), Color.blue(accentColor)),
                Color.argb(36, Color.red(secondaryColor), Color.green(secondaryColor), Color.blue(secondaryColor)),
                Color.TRANSPARENT
            ),
            null, Shader.TileMode.CLAMP
        )
        canvas.drawCircle(cx, cy, r * 0.85f, corePaint)

        // Outer holographic sweep ring
        val sweep = SweepGradient(
            cx, cy,
            intArrayOf(Color.TRANSPARENT, accentColor, secondaryColor, Color.TRANSPARENT),
            floatArrayOf(0f, 0.35f, 0.7f, 1f)
        )
        sweepMatrix.setRotate(angle, cx, cy)
        sweep.setLocalMatrix(sweepMatrix)
        ringPaint.shader = sweep
        ringPaint.strokeWidth = 4.5f
        oval.set(cx - r, cy - r, cx + r, cy + r)
        canvas.drawOval(oval, ringPaint)

        // Counter-rotating tilted 3D elliptical orbit
        canvas.save()
        canvas.rotate(sin(Math.toRadians(angle.toDouble())).toFloat() * 14f, cx, cy)
        val rx = r * 0.76f
        val ry = r * 0.42f
        oval.set(cx - rx, cy - ry, cx + rx, cy + ry)
        ringPaint.shader = null
        ringPaint.color = Color.argb(165, Color.red(accentColor), Color.green(accentColor), Color.blue(accentColor))
        ringPaint.strokeWidth = 2.4f
        canvas.drawOval(oval, ringPaint)

        // Orbiting specular node
        val rad = Math.toRadians((angle * 1.5) % 360.0)
        val dotX = cx + (rx * cos(rad)).toFloat()
        val dotY = cy + (ry * sin(rad)).toFloat()
        corePaint.shader = null
        corePaint.color = Color.WHITE
        canvas.drawCircle(dotX, dotY, 4.5f, corePaint)
        canvas.restore()
    }
}

/**
 * 3D perspective-tilting glass card with subtle idle float & touch-reactive parallax.
 */
class HoloGlassCard(context: Context) : FrameLayout(context) {
    private val density = resources.displayMetrics.density
    private val rimPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 1.5f * density
    }
    private val sheenPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val rect = RectF()
    private var idleAngle = 0f

    private val idleAnimator = ValueAnimator.ofFloat(0f, 360f).apply {
        duration = 8000L
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()
        addUpdateListener {
            idleAngle = it.animatedValue as Float
            if (!isPressed) {
                rotationX = (sin(Math.toRadians(idleAngle.toDouble())) * 1.4).toFloat()
                rotationY = (cos(Math.toRadians(idleAngle.toDouble())) * 1.8).toFloat()
            }
            invalidate()
        }
    }

    init {
        setWillNotDraw(false)
        cameraDistance = 14000f * density
        elevation = 20f * density
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        idleAnimator.start()
    }

    override fun onDetachedFromWindow() {
        idleAnimator.cancel()
        super.onDetachedFromWindow()
    }

    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
        val hw = (width / 2f).coerceAtLeast(1f)
        val hh = (height / 2f).coerceAtLeast(1f)
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE -> {
                val nx = ((ev.x - hw) / hw).coerceIn(-1f, 1f)
                val ny = ((ev.y - hh) / hh).coerceIn(-1f, 1f)
                animate().rotationY(nx * 4.5f).rotationX(-ny * 4.5f).setDuration(90).start()
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                animate().rotationY(0f).rotationX(0f).setDuration(260).start()
            }
        }
        return false
    }

    override fun dispatchDraw(canvas: Canvas) {
        val r = 22f * density
        rect.set(1f, 1f, width - 1f, height - 1f)

        // Subtle glass top-left specular sheen
        sheenPaint.shader = LinearGradient(
            0f, 0f, width.toFloat(), height * 0.45f,
            intArrayOf(Color.argb(30, 251, 113, 133), Color.argb(10, 225, 29, 72), Color.TRANSPARENT),
            null, Shader.TileMode.CLAMP
        )
        canvas.drawRoundRect(rect, r, r, sheenPaint)

        super.dispatchDraw(canvas)

        // Holographic crimson prism rim highlight
        rimPaint.shader = LinearGradient(
            0f, 0f, width.toFloat(), height.toFloat(),
            intArrayOf(
                Color.argb(155, 251, 113, 133),
                Color.argb(100, 225, 29, 72),
                Color.argb(120, 153, 27, 27)
            ),
            null, Shader.TileMode.CLAMP
        )
        canvas.drawRoundRect(rect, r, r, rimPaint)
    }
}
