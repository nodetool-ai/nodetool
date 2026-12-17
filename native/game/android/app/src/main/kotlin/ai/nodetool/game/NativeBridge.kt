package ai.nodetool.game

import android.content.res.AssetManager
import android.view.Surface

data class GpuCapabilities(
    val androidApiLevel: Int,
    val vulkanLoaderAvailable: Boolean,
    val vulkanMajor: Int,
    val vulkanMinor: Int,
    val vulkanSwapchainSupported: Boolean,
    val vulkanHardwareSupported: Boolean,
    val gles3Supported: Boolean,
    val deviceRamMiB: Long,
    val driverDenylisted: Boolean = false,
    val preferGles3Fallback: Boolean = false
)

data class SafeAreaInsets(
    val top: Double = 0.0,
    val right: Double = 0.0,
    val bottom: Double = 0.0,
    val left: Double = 0.0
)

/**
 * JNI bridge to libnodetool_game_android.so.
 * Owns an opaque non-zero native registry handle released in close().
 */
class NativeBridge(
    assetManager: AssetManager,
    internalFilesDir: String,
    cacheDir: String,
    gpuCapabilities: GpuCapabilities
) : AutoCloseable {

    companion object {
        init {
            System.loadLibrary("nodetool_game_android")
        }

        @JvmStatic
        private external fun nativeCreate(
            assetManager: AssetManager,
            internalFilesDir: String,
            cacheDir: String,
            androidApiLevel: Int,
            vulkanLoaderAvailable: Boolean,
            vulkanMajor: Int,
            vulkanMinor: Int,
            vulkanSwapchainSupported: Boolean,
            vulkanHardwareSupported: Boolean,
            gles3Supported: Boolean,
            deviceRamMiB: Long,
            driverDenylisted: Boolean,
            preferGles3Fallback: Boolean
        ): Long

        @JvmStatic
        private external fun nativeDestroy(handle: Long)

        @JvmStatic
        private external fun nativeLoadDocumentFromAsset(handle: Long, assetPath: String): Boolean

        @JvmStatic
        private external fun nativeLoadDocumentText(handle: Long, documentText: String): Boolean

        @JvmStatic
        private external fun nativeOnStart(handle: Long)

        @JvmStatic
        private external fun nativeOnResume(handle: Long, audioFocusGranted: Boolean)

        @JvmStatic
        private external fun nativeOnPause(handle: Long)

        @JvmStatic
        private external fun nativeOnStop(handle: Long)

        @JvmStatic
        private external fun nativeOnSurfaceCreated(
            handle: Long,
            surface: Surface,
            widthPx: Int,
            heightPx: Int,
            density: Float,
            rotation: Int,
            insetTop: Double,
            insetRight: Double,
            insetBottom: Double,
            insetLeft: Double
        ): Boolean

        @JvmStatic
        private external fun nativeOnSurfaceChanged(
            handle: Long,
            widthPx: Int,
            heightPx: Int,
            density: Float,
            rotation: Int,
            insetTop: Double,
            insetRight: Double,
            insetBottom: Double,
            insetLeft: Double
        ): Boolean

        @JvmStatic
        private external fun nativeOnSurfaceDestroyed(handle: Long)

        @JvmStatic
        private external fun nativeOnSafeAreaChanged(
            handle: Long,
            rotation: Int,
            insetTop: Double,
            insetRight: Double,
            insetBottom: Double,
            insetLeft: Double
        )

        @JvmStatic
        private external fun nativeOnSwapchainOutOfDate(handle: Long): Boolean

        @JvmStatic
        private external fun nativeOnMemoryTrim(handle: Long, trimLevel: Int)

        @JvmStatic
        private external fun nativeOnTouchEvent(
            handle: Long,
            actionMasked: Int,
            pointerId: Int,
            xPx: Double,
            yPx: Double
        )

        @JvmStatic
        private external fun nativeOnKeyEvent(handle: Long, keyCode: Int, pressed: Boolean)

        @JvmStatic
        private external fun nativeOnGamepadAxes(
            handle: Long,
            leftX: Double,
            leftY: Double,
            rightX: Double,
            rightY: Double,
            hatX: Double,
            hatY: Double,
            leftTrigger: Double,
            rightTrigger: Double
        )

        @JvmStatic
        private external fun nativeOnGamepadDisconnected(handle: Long)

        @JvmStatic
        private external fun nativeOnAudioFocusChanged(handle: Long, focusChange: Int)

        @JvmStatic
        private external fun nativeStepFrameNs(handle: Long, frameTimeNs: Long): Int

        @JvmStatic
        private external fun nativeConsumeMultiplayerResync(handle: Long): Boolean

        @JvmStatic
        private external fun nativeGetBackendName(handle: Long): String
    }

    @Volatile
    private var handle: Long = nativeCreate(
        assetManager,
        internalFilesDir,
        cacheDir,
        gpuCapabilities.androidApiLevel,
        gpuCapabilities.vulkanLoaderAvailable,
        gpuCapabilities.vulkanMajor,
        gpuCapabilities.vulkanMinor,
        gpuCapabilities.vulkanSwapchainSupported,
        gpuCapabilities.vulkanHardwareSupported,
        gpuCapabilities.gles3Supported,
        gpuCapabilities.deviceRamMiB,
        gpuCapabilities.driverDenylisted,
        gpuCapabilities.preferGles3Fallback
    )

    val isOpen: Boolean
        get() = handle != 0L

    fun loadDocumentFromAsset(assetPath: String): Boolean {
        val h = handle
        return h != 0L && nativeLoadDocumentFromAsset(h, assetPath)
    }

    fun loadDocumentText(documentText: String): Boolean {
        val h = handle
        return h != 0L && nativeLoadDocumentText(h, documentText)
    }

    fun onStart() {
        val h = handle
        if (h != 0L) nativeOnStart(h)
    }

    fun onResume(audioFocusGranted: Boolean = true) {
        val h = handle
        if (h != 0L) nativeOnResume(h, audioFocusGranted)
    }

    fun onPause() {
        val h = handle
        if (h != 0L) nativeOnPause(h)
    }

    fun onStop() {
        val h = handle
        if (h != 0L) nativeOnStop(h)
    }

    fun onSurfaceCreated(
        surface: Surface,
        widthPx: Int,
        heightPx: Int,
        density: Float,
        rotation: Int,
        safeArea: SafeAreaInsets
    ): Boolean {
        val h = handle
        return h != 0L && nativeOnSurfaceCreated(
            h,
            surface,
            widthPx,
            heightPx,
            density,
            rotation,
            safeArea.top,
            safeArea.right,
            safeArea.bottom,
            safeArea.left
        )
    }

    fun onSurfaceChanged(
        widthPx: Int,
        heightPx: Int,
        density: Float,
        rotation: Int,
        safeArea: SafeAreaInsets
    ): Boolean {
        val h = handle
        return h != 0L && nativeOnSurfaceChanged(
            h,
            widthPx,
            heightPx,
            density,
            rotation,
            safeArea.top,
            safeArea.right,
            safeArea.bottom,
            safeArea.left
        )
    }

    fun onSurfaceDestroyed() {
        val h = handle
        if (h != 0L) nativeOnSurfaceDestroyed(h)
    }

    fun onSafeAreaChanged(rotation: Int, safeArea: SafeAreaInsets) {
        val h = handle
        if (h != 0L) {
            nativeOnSafeAreaChanged(
                h,
                rotation,
                safeArea.top,
                safeArea.right,
                safeArea.bottom,
                safeArea.left
            )
        }
    }

    fun onSwapchainOutOfDate(): Boolean {
        val h = handle
        return h != 0L && nativeOnSwapchainOutOfDate(h)
    }

    fun onMemoryTrim(trimLevel: Int) {
        val h = handle
        if (h != 0L) nativeOnMemoryTrim(h, trimLevel)
    }

    fun onTouchEvent(actionMasked: Int, pointerId: Int, xPx: Double, yPx: Double) {
        val h = handle
        if (h != 0L) nativeOnTouchEvent(h, actionMasked, pointerId, xPx, yPx)
    }

    fun onKeyEvent(keyCode: Int, pressed: Boolean) {
        val h = handle
        if (h != 0L) nativeOnKeyEvent(h, keyCode, pressed)
    }

    fun onGamepadAxes(
        leftX: Double,
        leftY: Double,
        rightX: Double,
        rightY: Double,
        hatX: Double,
        hatY: Double,
        leftTrigger: Double,
        rightTrigger: Double
    ) {
        val h = handle
        if (h != 0L) {
            nativeOnGamepadAxes(
                h,
                leftX,
                leftY,
                rightX,
                rightY,
                hatX,
                hatY,
                leftTrigger,
                rightTrigger
            )
        }
    }

    fun onGamepadDisconnected() {
        val h = handle
        if (h != 0L) nativeOnGamepadDisconnected(h)
    }

    fun onAudioFocusChanged(focusChange: Int) {
        val h = handle
        if (h != 0L) nativeOnAudioFocusChanged(h, focusChange)
    }

    fun stepFrameNs(frameTimeNs: Long): Int {
        val h = handle
        return if (h != 0L) nativeStepFrameNs(h, frameTimeNs) else -1
    }

    fun consumeMultiplayerResync(): Boolean {
        val h = handle
        return h != 0L && nativeConsumeMultiplayerResync(h)
    }

    fun backendName(): String {
        val h = handle
        return if (h != 0L) nativeGetBackendName(h) else "unavailable"
    }

    override fun close() {
        val h = handle
        if (h != 0L) {
            handle = 0L
            nativeDestroy(h)
        }
    }
}
