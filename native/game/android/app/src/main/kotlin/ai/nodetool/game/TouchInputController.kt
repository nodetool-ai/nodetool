package ai.nodetool.game

import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import kotlin.math.max

/**
 * Translates Android multi-touch MotionEvents, hardware keyboard KeyEvents,
 * and gamepad GenericMotionEvents into NativeBridge calls.
 */
class TouchInputController(
    private val bridgeProvider: () -> NativeBridge?
) {

    private var activeGamepadDeviceId: Int? = null

    fun onTouchEvent(event: MotionEvent): Boolean {
        val bridge = bridgeProvider() ?: return false
        when (val actionMasked = event.actionMasked) {
            MotionEvent.ACTION_DOWN,
            MotionEvent.ACTION_POINTER_DOWN,
            MotionEvent.ACTION_UP,
            MotionEvent.ACTION_POINTER_UP -> {
                val index = event.actionIndex
                if (index in 0 until event.pointerCount) {
                    val pointerId = event.getPointerId(index)
                    bridge.onTouchEvent(
                        actionMasked,
                        pointerId,
                        event.getX(index).toDouble(),
                        event.getY(index).toDouble()
                    )
                }
                return true
            }

            MotionEvent.ACTION_MOVE -> {
                for (index in 0 until event.pointerCount) {
                    val pointerId = event.getPointerId(index)
                    bridge.onTouchEvent(
                        MotionEvent.ACTION_MOVE,
                        pointerId,
                        event.getX(index).toDouble(),
                        event.getY(index).toDouble()
                    )
                }
                return true
            }

            MotionEvent.ACTION_CANCEL -> {
                bridge.onTouchEvent(MotionEvent.ACTION_CANCEL, -1, 0.0, 0.0)
                return true
            }

            else -> return false
        }
    }

    fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (!isHandledGameplayKey(keyCode)) {
            return false
        }
        val bridge = bridgeProvider() ?: return false
        if (isGamepadSource(event.source)) {
            activeGamepadDeviceId = event.deviceId
        }
        if (event.repeatCount == 0) {
            bridge.onKeyEvent(keyCode, true)
        }
        return true
    }

    fun onKeyUp(keyCode: Int, @Suppress("UNUSED_PARAMETER") event: KeyEvent): Boolean {
        if (!isHandledGameplayKey(keyCode)) {
            return false
        }
        val bridge = bridgeProvider() ?: return false
        bridge.onKeyEvent(keyCode, false)
        return true
    }

    fun onGenericMotionEvent(event: MotionEvent): Boolean {
        val isJoystick = (event.source and InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK
        val isGamepad = (event.source and InputDevice.SOURCE_GAMEPAD) == InputDevice.SOURCE_GAMEPAD
        if ((!isJoystick && !isGamepad) || event.action != MotionEvent.ACTION_MOVE) {
            return false
        }
        val bridge = bridgeProvider() ?: return false
        activeGamepadDeviceId = event.deviceId
        val leftX = event.getAxisValue(MotionEvent.AXIS_X).toDouble()
        val leftY = event.getAxisValue(MotionEvent.AXIS_Y).toDouble()
        val rightX = event.getAxisValue(MotionEvent.AXIS_Z).toDouble()
        val rightY = event.getAxisValue(MotionEvent.AXIS_RZ).toDouble()
        val hatX = event.getAxisValue(MotionEvent.AXIS_HAT_X).toDouble()
        val hatY = event.getAxisValue(MotionEvent.AXIS_HAT_Y).toDouble()
        val leftTrigger = max(
            event.getAxisValue(MotionEvent.AXIS_LTRIGGER),
            event.getAxisValue(MotionEvent.AXIS_BRAKE)
        ).toDouble()
        val rightTrigger = max(
            event.getAxisValue(MotionEvent.AXIS_RTRIGGER),
            event.getAxisValue(MotionEvent.AXIS_GAS)
        ).toDouble()

        bridge.onGamepadAxes(
            leftX,
            leftY,
            rightX,
            rightY,
            hatX,
            hatY,
            leftTrigger,
            rightTrigger
        )
        return true
    }

    fun onInputDeviceRemoved(deviceId: Int) {
        if (activeGamepadDeviceId == deviceId) {
            activeGamepadDeviceId = null
            bridgeProvider()?.onGamepadDisconnected()
        }
    }

    private fun isGamepadSource(source: Int): Boolean {
        return (source and InputDevice.SOURCE_GAMEPAD) == InputDevice.SOURCE_GAMEPAD ||
            (source and InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK ||
            (source and InputDevice.SOURCE_DPAD) == InputDevice.SOURCE_DPAD
    }

    private fun isHandledGameplayKey(keyCode: Int): Boolean {
        return when (keyCode) {
            KeyEvent.KEYCODE_W,
            KeyEvent.KEYCODE_A,
            KeyEvent.KEYCODE_S,
            KeyEvent.KEYCODE_D,
            KeyEvent.KEYCODE_E,
            KeyEvent.KEYCODE_T,
            KeyEvent.KEYCODE_SPACE,
            KeyEvent.KEYCODE_DPAD_UP,
            KeyEvent.KEYCODE_DPAD_DOWN,
            KeyEvent.KEYCODE_DPAD_LEFT,
            KeyEvent.KEYCODE_DPAD_RIGHT,
            KeyEvent.KEYCODE_BUTTON_A,
            KeyEvent.KEYCODE_BUTTON_B,
            KeyEvent.KEYCODE_BUTTON_X,
            KeyEvent.KEYCODE_BUTTON_Y,
            KeyEvent.KEYCODE_BUTTON_L1,
            KeyEvent.KEYCODE_BUTTON_R1,
            KeyEvent.KEYCODE_BUTTON_START -> true

            else -> false
        }
    }
}
