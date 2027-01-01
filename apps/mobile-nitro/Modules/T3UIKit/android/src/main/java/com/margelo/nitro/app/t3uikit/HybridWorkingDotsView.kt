package com.margelo.nitro.app.t3uikit

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.View
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.NitroViewGroup
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState

class HybridWorkingDotsView
private constructor(
  private val host: WorkingDotsHostView,
  override val nativeState: ViewState,
) : HybridWorkingDotsViewSpec(), NativeView, ViewOperations by nativeState {
  override var color: String = ""
    set(value) {
      field = value
      host.color = HybridComposerEditorView.parseColor(value) ?: Color.GRAY
    }

  init {
    nativeState.bind(this)
  }

  companion object : HybridWorkingDotsViewSpec.Companion {
    override fun constructor(): HybridWorkingDotsView {
      val host = WorkingDotsHostView(AndroidHost.context)
      return HybridWorkingDotsView(host, ViewState(host))
    }
  }
}

/** Four dots that light up one after the other: a redraw every 220 ms, none while out of sight. */
private class WorkingDotsHostView(context: Context) : NitroViewGroup(context) {
  private val density = resources.displayMetrics.density
  private val handler = Handler(Looper.getMainLooper())
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
  private var step = 0
  private var running = false
  // isAttachedToWindow is still true inside onDetachedFromWindow, so track it ourselves.
  private var attached = false

  var color = Color.GRAY
    set(value) {
      field = value
      invalidate()
    }

  private val advance =
    object : Runnable {
      override fun run() {
        step = (step + 1) % (DOTS + 2)
        invalidate()
        handler.postDelayed(this, STEP_MS)
      }
    }

  init {
    setWillNotDraw(false)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    attached = true
    updateRunning()
  }

  override fun onDetachedFromWindow() {
    attached = false
    updateRunning()
    super.onDetachedFromWindow()
  }

  // Goes invisible when the app is backgrounded or the screen is covered.
  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    updateRunning()
  }

  private fun updateRunning() {
    val scale =
      Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
    val next = attached && windowVisibility == View.VISIBLE && scale != 0f
    if (next == running) return
    running = next
    handler.removeCallbacks(advance)
    step = 0
    invalidate()
    if (next) handler.postDelayed(advance, STEP_MS)
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    for (dot in 0 until DOTS) {
      paint.color = color
      if (step != dot + 1) paint.alpha = (paint.alpha * DIMMED).toInt()
      canvas.drawCircle((2 + dot * 8) * density, height / 2f, 2 * density, paint)
    }
  }

  private companion object {
    const val DOTS = 4
    const val STEP_MS = 220L
    const val DIMMED = 0.45f
  }
}
