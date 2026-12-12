package ai.nodetool.game

import android.content.Context
import android.view.Choreographer
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView

/**
 * Native game surface host managing SurfaceHolder callbacks, Choreographer
 * frame pacing, safe-area updates, and touch/gamepad event dispatch.
 */
class GameSurfaceView(
    context: Context,
    private val bridgeProvider: () -> NativeBridge?,
    private val safeAreaProvider: () -> SafeAreaInsets,
    private val rotationProvider: () -> Int
) : SurfaceView(context), SurfaceHolder.Callback, Choreographer.FrameCallback {

    private val inputController = TouchInputController(bridgeProvider)
    private var frameLoopActive = false
    private var surfaceAvailable = false
    private var activityResumed = false

    init {
        isFocusable = true
        isFocusableInTouchMode = true
        keepScreenOn = true
        holder.addCallback(this)
    }

    fun onActivityResumed() {
        activityResumed = true
        startFrameLoop()
    }

    fun onActivityPaused() {
        activityResumed = false
        stopFrameLoop()
    }

    fun onInputDeviceRemoved(deviceId: Int) {
        inputController.onInputDeviceRemoved(deviceId)
    }

    fun startFrameLoop() {
        if (!frameLoopActive && surfaceAvailable && activityResumed) {
            frameLoopActive = true
            Choreographer.getInstance().postFrameCallback(this)
        }
    }

    fun stopFrameLoop() {
        if (frameLoopActive) {
            frameLoopActive = false
            Choreographer.getInstance().removeFrameCallback(this)
        }
    }

    fun notifySafeAreaChanged() {
        val bridge = bridgeProvider() ?: return
        bridge.onSafeAreaChanged(rotationProvider(), safeAreaProvider())
    }

    override fun doFrame(frameTimeNanos: Long) {
        if (!frameLoopActive || !activityResumed || !surfaceAvailable) {
            frameLoopActive = false
            return
        }
        val bridge = bridgeProvider()
        if (bridge != null && bridge.isOpen) {
            val stepResult = bridge.stepFrameNs(frameTimeNanos)
            if (stepResult >= 0 && frameLoopActive && activityResumed && surfaceAvailable) {
                Choreographer.getInstance().postFrameCallback(this)
            } else {
                frameLoopActive = false
            }
        } else {
            frameLoopActive = false
        }
    }

    override fun surfaceCreated(holder: SurfaceHolder) {
        surfaceAvailable = true
        val surface: Surface = holder.surface
        val frame = holder.surfaceFrame
        val density = resources.displayMetrics.density
        bridgeProvider()?.onSurfaceCreated(
            surface,
            frame.width().coerceAtLeast(width),
            frame.height().coerceAtLeast(height),
            density,
            rotationProvider(),
            safeAreaProvider()
        )
        startFrameLoop()
    }

    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
        val density = resources.displayMetrics.density
        bridgeProvider()?.onSurfaceChanged(
            width,
            height,
            density,
            rotationProvider(),
            safeAreaProvider()
        )
    }

    override fun surfaceDestroyed(holder: SurfaceHolder) {
        surfaceAvailable = false
        stopFrameLoop()
        bridgeProvider()?.onSurfaceDestroyed()
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        return inputController.onTouchEvent(event) || super.onTouchEvent(event)
    }

    override fun onGenericMotionEvent(event: MotionEvent): Boolean {
        return inputController.onGenericMotionEvent(event) || super.onGenericMotionEvent(event)
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        return inputController.onKeyDown(keyCode, event) || super.onKeyDown(keyCode, event)
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
        return inputController.onKeyUp(keyCode, event) || super.onKeyUp(keyCode, event)
    }
}
