package org.dsakiko.android

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Shader
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.animation.LinearInterpolator
import android.widget.FrameLayout
import android.widget.ImageButton
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import kotlin.math.min

/** 相机预览上的取景提示。动画与识别线程分离，离开页面时立即停止。 */
internal class ScanOverlay(context: Context, candidate: Boolean, back: () -> Unit, photo: () -> Unit) : FrameLayout(context) {
    private val dp = resources.displayMetrics.density
    private val frame = Finder(context, if (candidate) "扫描 Android 候选二维码" else "扫描电脑端的二维码")

    init {
        addView(frame)
        val controls = FrameLayout(context)
        addView(controls)
        fun icon(label: String, icon: Int, position: Int, click: () -> Unit) {
            val button = ImageButton(context).apply {
                contentDescription = label
                background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    setColor(0x770d1324)
                }
                setImageResource(icon)
                setOnClickListener { click() }
            }
            val size = (48 * dp).toInt()
            controls.addView(button, LayoutParams(size, size, position).apply {
                val margin = (16 * dp).toInt()
                setMargins(margin, margin, margin, margin)
            })
        }
        icon("返回", R.drawable.scan_back, Gravity.TOP or Gravity.START, back)
        icon("从相册选择二维码", R.drawable.scan_album, Gravity.END or Gravity.BOTTOM, photo)
        // 预览与半透明遮罩一起延伸到系统栏下方，只有两个按钮需要安全区。
        addOnLayoutChangeListener { view, _, _, _, _, _, _, _, _ ->
            val insets = ViewCompat.getRootWindowInsets(view) ?: return@addOnLayoutChangeListener
            val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            controls.setPadding(safe.left, safe.top, safe.right, safe.bottom)
        }
    }

    private class Finder(context: Context, private val hint: String) : View(context) {
        private val dp = resources.displayMetrics.density
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val corner = Path().apply {
            moveTo(23 * dp, 0f)
            lineTo(10 * dp, 0f)
            quadTo(0f, 0f, 0f, 10 * dp)
            lineTo(0f, 23 * dp)
        }
        private val glow = LinearGradient(0f, -42*dp, 0f, 0f, 0x008dd4ff, 0x558de9ff, Shader.TileMode.CLAMP)
        private val sweep = ValueAnimator.ofFloat(0f, 1f).apply {
            interpolator = LinearInterpolator()
            duration = 2050
            repeatCount = ValueAnimator.INFINITE
            addUpdateListener { invalidate() }
        }

        override fun onVisibilityAggregated(isVisible: Boolean) {
            super.onVisibilityAggregated(isVisible)
            if (isVisible && ValueAnimator.areAnimatorsEnabled()) sweep.start() else sweep.cancel()
        }
        override fun onDetachedFromWindow() {
            sweep.cancel()
            super.onDetachedFromWindow()
        }
        override fun onDraw(canvas: Canvas) {
            val size = min(300*dp, min(width * .72f, height * .62f))
            val edge = size / 2
            val half = width / 2f
            val center = height * .46f
            canvas.translate(half, center)
            canvas.save()
            canvas.clipOutRect(-edge, -edge, edge, edge)
            canvas.drawColor(0x660b1023)
            canvas.restore()
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = 3*dp
            paint.strokeCap = Paint.Cap.ROUND
            paint.color = 0xffbee4ff.toInt()
            repeat(4) {
                canvas.save()
                canvas.translate(-edge, -edge)
                canvas.drawPath(corner, paint)
                canvas.restore()
                canvas.rotate(90f)
            }
            val t = if (sweep.isRunning) sweep.animatedFraction else .5f
            val y = -edge + size * t
            canvas.save()
            canvas.clipRect(-edge,-edge,edge,edge)
            canvas.translate(0f, y)
            paint.style = Paint.Style.FILL
            paint.shader = glow
            paint.alpha = (min(1f, (1-t)*10) * 255).toInt()
            canvas.drawRect(-edge,-42*dp,edge,0f,paint)
            paint.shader = null
            paint.color = 0xffacf1ff.toInt()
            paint.strokeWidth = 1.6f*dp
            canvas.drawLine(-edge,0f,edge,0f,paint)
            canvas.restore()
            paint.textSize = 15*dp
            paint.color = Color.WHITE
            paint.textAlign = Paint.Align.CENTER
            paint.setShadowLayer(5*dp,0f,0f,Color.BLACK)
            canvas.drawText(hint,0f,edge+34*dp,paint)
            paint.clearShadowLayer()
        }
    }
}
