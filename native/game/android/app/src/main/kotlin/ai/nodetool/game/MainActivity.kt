package ai.nodetool.game

import android.app.Activity
import android.app.ActivityManager
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.hardware.input.InputManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.Surface
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager

/**
 * Android player host Activity wiring lifecycle, DisplayCutout safe areas,
 * AudioManager audio focus, bundled assets, and GPU capability probing into
 * NativeBridge.
 */
class MainActivity : Activity(), AudioManager.OnAudioFocusChangeListener,
    InputManager.InputDeviceListener {

    companion object {
        private const val TAG = "NodeToolGameActivity"
        private const val DEFAULT_DOCUMENT_ASSET = "game.json"
        private const val EXTRA_PREFER_GLES3 = "prefer_gles3"
        private const val EXTRA_DOCUMENT_ASSET = "document_asset"
    }

    private var nativeBridge: NativeBridge? = null
    private lateinit var surfaceView: GameSurfaceView
    private lateinit var audioManager: AudioManager
    private lateinit var inputManager: InputManager
    private var inputDeviceListenerRegistered = false
    private var audioFocusRequest: AudioFocusRequest? = null
    private var currentSafeArea: SafeAreaInsets = SafeAreaInsets()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        configureWindowCutoutAndImmersiveMode()

        audioManager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        inputManager = getSystemService(Context.INPUT_SERVICE) as InputManager
        val preferGles3 = intent?.getBooleanExtra(EXTRA_PREFER_GLES3, false) ?: false
        val gpuCaps = probeGpuCapabilities(preferGles3)

        val bridge = NativeBridge(
            assetManager = assets,
            internalFilesDir = filesDir.absolutePath,
            cacheDir = cacheDir.absolutePath,
            gpuCapabilities = gpuCaps
        )
        nativeBridge = bridge

        val documentAsset = intent?.getStringExtra(EXTRA_DOCUMENT_ASSET) ?: DEFAULT_DOCUMENT_ASSET
        if (bridge.isOpen) {
            val loaded = bridge.loadDocumentFromAsset(documentAsset)
            Log.i(
                TAG,
                "Initialized Android game host (backend=${bridge.backendName()}, loaded=$loaded, asset=$documentAsset)"
            )
        } else {
            Log.e(TAG, "Failed to allocate native AndroidPlatformAdapter handle")
        }

        surfaceView = GameSurfaceView(
            context = this,
            bridgeProvider = { nativeBridge },
            safeAreaProvider = { currentSafeArea },
            rotationProvider = { currentDisplayRotation() }
        )
        setContentView(surfaceView)
        installWindowInsetsListener(surfaceView)
        inputManager.registerInputDeviceListener(this, null)
        inputDeviceListenerRegistered = true
    }

    override fun onStart() {
        super.onStart()
        nativeBridge?.onStart()
    }

    override fun onResume() {
        super.onResume()
        val granted = requestAudioFocus()
        if (granted) {
            nativeBridge?.onAudioFocusChanged(AudioManager.AUDIOFOCUS_GAIN)
        }
        nativeBridge?.onResume(granted)
        surfaceView.onActivityResumed()
    }

    override fun onPause() {
        surfaceView.onActivityPaused()
        nativeBridge?.onPause()
        abandonAudioFocus()
        super.onPause()
    }

    override fun onStop() {
        surfaceView.onActivityPaused()
        nativeBridge?.onStop()
        super.onStop()
    }

    override fun onDestroy() {
        if (inputDeviceListenerRegistered) {
            inputManager.unregisterInputDeviceListener(this)
            inputDeviceListenerRegistered = false
        }
        surfaceView.onActivityPaused()
        abandonAudioFocus()
        nativeBridge?.close()
        nativeBridge = null
        super.onDestroy()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        surfaceView.notifySafeAreaChanged()
    }

    @Suppress("DEPRECATION")
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        nativeBridge?.onMemoryTrim(level)
    }

    override fun onAudioFocusChange(focusChange: Int) {
        nativeBridge?.onAudioFocusChanged(focusChange)
    }

    override fun onInputDeviceAdded(deviceId: Int) {
        // No-op; active gamepad tracking attaches on first gamepad input event.
    }

    override fun onInputDeviceChanged(deviceId: Int) {
        // No-op.
    }

    override fun onInputDeviceRemoved(deviceId: Int) {
        surfaceView.onInputDeviceRemoved(deviceId)
    }

    private fun configureWindowCutoutAndImmersiveMode() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
    }

    private fun installWindowInsetsListener(targetView: View) {
        targetView.setOnApplyWindowInsetsListener { view, insets ->
            currentSafeArea = extractSafeAreaInsets(insets)
            surfaceView.notifySafeAreaChanged()
            view.onApplyWindowInsets(insets)
        }
        targetView.requestApplyInsets()
    }

    private fun extractSafeAreaInsets(insets: WindowInsets): SafeAreaInsets {
        var top = 0.0
        var right = 0.0
        var bottom = 0.0
        var left = 0.0

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val cutoutAndBars = insets.getInsets(
                WindowInsets.Type.displayCutout() or WindowInsets.Type.systemBars()
            )
            top = cutoutAndBars.top.toDouble()
            right = cutoutAndBars.right.toDouble()
            bottom = cutoutAndBars.bottom.toDouble()
            left = cutoutAndBars.left.toDouble()
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val cutout = insets.displayCutout
            if (cutout != null) {
                top = cutout.safeInsetTop.toDouble()
                right = cutout.safeInsetRight.toDouble()
                bottom = cutout.safeInsetBottom.toDouble()
                left = cutout.safeInsetLeft.toDouble()
            }
        }
        return SafeAreaInsets(top = top, right = right, bottom = bottom, left = left)
    }

    private fun currentDisplayRotation(): Int {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            display?.rotation ?: Surface.ROTATION_0
        } else {
            @Suppress("DEPRECATION")
            windowManager.defaultDisplay?.rotation ?: Surface.ROTATION_0
        }
    }

    private fun requestAudioFocus(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val request = audioFocusRequest ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_GAME)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                )
                .setOnAudioFocusChangeListener(this)
                .build()
                .also { audioFocusRequest = it }
            audioManager.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        } else {
            @Suppress("DEPRECATION")
            audioManager.requestAudioFocus(
                this,
                AudioManager.STREAM_MUSIC,
                AudioManager.AUDIOFOCUS_GAIN
            ) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        }
    }

    private fun abandonAudioFocus() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            audioFocusRequest?.let { audioManager.abandonAudioFocusRequest(it) }
        } else {
            @Suppress("DEPRECATION")
            audioManager.abandonAudioFocus(this)
        }
    }

    private fun probeGpuCapabilities(preferGles3: Boolean): GpuCapabilities {
        val pm = packageManager
        val activityManager = getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val memInfo = ActivityManager.MemoryInfo()
        activityManager.getMemoryInfo(memInfo)
        val totalRamMiB = (memInfo.totalMem / (1024L * 1024L)).coerceAtLeast(0L)

        val configInfo = activityManager.deviceConfigurationInfo
        val gles3Supported = configInfo.reqGlEsVersion >= 0x00030000

        val hasVulkan11 = pm.hasSystemFeature(PackageManager.FEATURE_VULKAN_HARDWARE_VERSION, 0x401000)
        val hasVulkan10 = pm.hasSystemFeature(PackageManager.FEATURE_VULKAN_HARDWARE_VERSION, 0x400000)
        val hasVulkanLevel1 = pm.hasSystemFeature(PackageManager.FEATURE_VULKAN_HARDWARE_LEVEL, 1)

        val vulkanMajor = if (hasVulkan11 || hasVulkan10) 1 else 0
        val vulkanMinor = if (hasVulkan11) 1 else 0

        return GpuCapabilities(
            androidApiLevel = Build.VERSION.SDK_INT,
            vulkanLoaderAvailable = hasVulkan11 || hasVulkan10,
            vulkanMajor = vulkanMajor,
            vulkanMinor = vulkanMinor,
            vulkanSwapchainSupported = hasVulkan11,
            vulkanHardwareSupported = hasVulkanLevel1,
            gles3Supported = gles3Supported,
            deviceRamMiB = totalRamMiB,
            driverDenylisted = false,
            preferGles3Fallback = preferGles3
        )
    }
}
