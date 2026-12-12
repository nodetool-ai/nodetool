#include "platform/android/AndroidPlatformAdapter.h"

#ifdef __ANDROID__

#include <android/asset_manager.h>
#include <android/asset_manager_jni.h>
#include <android/log.h>
#include <android/native_window.h>
#include <android/native_window_jni.h>
#include <jni.h>

#include <cstdint>
#include <exception>
#include <filesystem>
#include <memory>
#include <string>
#include <string_view>
#include <utility>

namespace {

using namespace nodetool::game::platform::android;

constexpr const char *kLogTag = "NodeToolGameAndroid";

// Function-local JNI handle registry matching src/browser/Bridge.cpp's explicit
// opaque-handle boundary pattern (zero naked new/delete, safe against stale jlong handles).
AndroidHostRegistry &jniHostRegistry() {
  static AndroidHostRegistry registry;
  return registry;
}

void releaseAndroidNativeWindow(void *raw) noexcept {
  if (raw != nullptr) {
    ANativeWindow_release(static_cast<ANativeWindow *>(raw));
  }
}

// RAII wrapper for JNI UTF-8 string access. Guarantees ReleaseStringUTFChars on scope exit.
// Thread affinity: stack-local on the calling JNI thread only.
class ScopedJniUtfChars {
public:
  ScopedJniUtfChars(JNIEnv *env, jstring str) noexcept : env_(env), str_(str) {
    if (env_ != nullptr && str_ != nullptr) {
      chars_ = env_->GetStringUTFChars(str_, nullptr);
    }
  }
  ~ScopedJniUtfChars() {
    if (env_ != nullptr && str_ != nullptr && chars_ != nullptr) {
      env_->ReleaseStringUTFChars(str_, chars_);
    }
  }
  ScopedJniUtfChars(const ScopedJniUtfChars &) = delete;
  ScopedJniUtfChars &operator=(const ScopedJniUtfChars &) = delete;

  std::string_view view() const noexcept {
    return chars_ != nullptr ? std::string_view(chars_) : std::string_view{};
  }
  bool valid() const noexcept { return chars_ != nullptr; }

private:
  JNIEnv *env_ = nullptr;
  jstring str_ = nullptr;
  const char *chars_ = nullptr;
};

// RAII owner for a JNI GlobalRef released safely via JavaVM on destruction.
// Thread affinity: thread-safe destruction via JavaVM::GetEnv / AttachCurrentThread.
class ScopedJniGlobalRef {
public:
  ScopedJniGlobalRef() noexcept = default;
  ScopedJniGlobalRef(JavaVM *vm, jobject globalRef) noexcept : vm_(vm), ref_(globalRef) {}
  ~ScopedJniGlobalRef() { reset(); }

  ScopedJniGlobalRef(const ScopedJniGlobalRef &) = delete;
  ScopedJniGlobalRef &operator=(const ScopedJniGlobalRef &) = delete;

  ScopedJniGlobalRef(ScopedJniGlobalRef &&other) noexcept : vm_(other.vm_), ref_(other.ref_) {
    other.vm_ = nullptr;
    other.ref_ = nullptr;
  }

  ScopedJniGlobalRef &operator=(ScopedJniGlobalRef &&other) noexcept {
    if (this != &other) {
      reset();
      vm_ = other.vm_;
      ref_ = other.ref_;
      other.vm_ = nullptr;
      other.ref_ = nullptr;
    }
    return *this;
  }

  void reset() noexcept {
    if (vm_ != nullptr && ref_ != nullptr) {
      JNIEnv *env = nullptr;
      const jint status = vm_->GetEnv(reinterpret_cast<void **>(&env), JNI_VERSION_1_6);
      bool attachedHere = false;
      if (status == JNI_EDETACHED) {
        if (vm_->AttachCurrentThread(&env, nullptr) == JNI_OK) {
          attachedHere = true;
        }
      }
      if (env != nullptr) {
        env->DeleteGlobalRef(ref_);
      }
      if (attachedHere) {
        vm_->DetachCurrentThread();
      }
    }
    vm_ = nullptr;
    ref_ = nullptr;
  }

  jobject get() const noexcept { return ref_; }

private:
  JavaVM *vm_ = nullptr;
  jobject ref_ = nullptr;
};

// Owns the JNI GlobalRef keeping Java's AssetManager alive for the lifetime of
// the underlying NDK AAssetManager*.
// Thread affinity: thread-safe reads (AAssetManager_open is thread-safe).
class PinnedAndroidAssetReader final : public IAssetReader {
public:
  PinnedAndroidAssetReader(ScopedJniGlobalRef assetManagerRef, AAssetManager *nativeManager)
      : assetManagerRef_(std::move(assetManagerRef)), inner_(nativeManager) {}

  bool exists(std::string_view relativePath) const override { return inner_.exists(relativePath); }

  std::vector<std::uint8_t> readBytes(std::string_view relativePath,
                                      std::size_t maxBytes) const override {
    return inner_.readBytes(relativePath, maxBytes);
  }

private:
  ScopedJniGlobalRef assetManagerRef_;
  AndroidAssetManagerReader inner_;
};

DisplayOrientation toDisplayOrientation(jint rotation) noexcept {
  switch (rotation) {
  case 1:
    return DisplayOrientation::LandscapeLeft;
  case 2:
    return DisplayOrientation::PortraitUpsideDown;
  case 3:
    return DisplayOrientation::LandscapeRight;
  case 0:
  default:
    return DisplayOrientation::Portrait;
  }
}

TouchAction toTouchAction(jint actionMasked) noexcept {
  switch (actionMasked) {
  case 0:
    return TouchAction::Down;
  case 1:
    return TouchAction::Up;
  case 2:
    return TouchAction::Move;
  case 3:
    return TouchAction::Cancel;
  case 5:
    return TouchAction::PointerDown;
  case 6:
    return TouchAction::PointerUp;
  default:
    return TouchAction::Cancel;
  }
}

AudioFocusChange toAudioFocusChange(jint focusChange) noexcept {
  switch (focusChange) {
  case 1:
    return AudioFocusChange::Gain;
  case -2:
    return AudioFocusChange::LossTransient;
  case -3:
    return AudioFocusChange::LossTransientCanDuck;
  case -1:
  default:
    return AudioFocusChange::Loss;
  }
}

const char *backendToCString(GraphicsBackend backend) noexcept {
  switch (backend) {
  case GraphicsBackend::Vulkan:
    return "vulkan";
  case GraphicsBackend::Gles3:
    return "gles3";
  case GraphicsBackend::Unavailable:
  default:
    return "unavailable";
  }
}

template <typename Ret, typename Fn>
Ret runJniBoundary(const char *entryName, Ret fallback, Fn &&fn) noexcept {
  try {
    return fn();
  } catch (const std::exception &ex) {
    __android_log_print(ANDROID_LOG_ERROR, kLogTag, "%s failed: %s", entryName, ex.what());
    return fallback;
  } catch (...) {
    __android_log_print(ANDROID_LOG_ERROR, kLogTag, "%s failed with unknown error", entryName);
    return fallback;
  }
}

template <typename Fn> void runJniVoidBoundary(const char *entryName, Fn &&fn) noexcept {
  try {
    fn();
  } catch (const std::exception &ex) {
    __android_log_print(ANDROID_LOG_ERROR, kLogTag, "%s failed: %s", entryName, ex.what());
  } catch (...) {
    __android_log_print(ANDROID_LOG_ERROR, kLogTag, "%s failed with unknown error", entryName);
  }
}

} // namespace

extern "C" {

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM * /*vm*/, void * /*reserved*/) { return JNI_VERSION_1_6; }

JNIEXPORT void JNICALL JNI_OnUnload(JavaVM * /*vm*/, void * /*reserved*/) {
  runJniVoidBoundary("JNI_OnUnload", []() { jniHostRegistry().clearAll(); });
}

JNIEXPORT jlong JNICALL Java_ai_nodetool_game_NativeBridge_nativeCreate(
    JNIEnv *env, jclass /*clazz*/, jobject assetManagerObj, jstring internalFilesDir,
    jstring cacheDir, jint androidApiLevel, jboolean vulkanLoaderAvailable, jint vulkanMajor,
    jint vulkanMinor, jboolean vulkanSwapchainSupported, jboolean vulkanHardwareSupported,
    jboolean gles3Supported, jlong deviceRamMiB, jboolean driverDenylisted,
    jboolean preferGles3Fallback) {
  return runJniBoundary<jlong>("nativeCreate", 0, [&]() -> jlong {
    if (env == nullptr) {
      return 0;
    }
    AndroidPlatformConfig config;
    config.gpuCapabilities.androidApiLevel = static_cast<int>(androidApiLevel);
    config.gpuCapabilities.vulkanLoaderAvailable = vulkanLoaderAvailable == JNI_TRUE;
    config.gpuCapabilities.vulkanApiMajor = static_cast<int>(vulkanMajor);
    config.gpuCapabilities.vulkanApiMinor = static_cast<int>(vulkanMinor);
    config.gpuCapabilities.vulkanSwapchainSupported = vulkanSwapchainSupported == JNI_TRUE;
    config.gpuCapabilities.vulkanHardwareLevelSupported = vulkanHardwareSupported == JNI_TRUE;
    config.gpuCapabilities.gles3Supported = gles3Supported == JNI_TRUE;
    config.gpuCapabilities.deviceRamMiB =
        deviceRamMiB > 0 ? static_cast<std::uint64_t>(deviceRamMiB) : 0;
    config.gpuCapabilities.driverDenylisted = driverDenylisted == JNI_TRUE;
    config.gpuCapabilities.preferGles3Fallback = preferGles3Fallback == JNI_TRUE;

    if (internalFilesDir != nullptr) {
      ScopedJniUtfChars internalStr(env, internalFilesDir);
      if (!internalStr.valid() || env->ExceptionCheck() == JNI_TRUE) {
        return 0;
      }
      config.storagePaths.internalFilesDir = std::filesystem::path(internalStr.view());
    }
    if (cacheDir != nullptr) {
      ScopedJniUtfChars cacheStr(env, cacheDir);
      if (!cacheStr.valid() || env->ExceptionCheck() == JNI_TRUE) {
        return 0;
      }
      config.storagePaths.cacheDir = std::filesystem::path(cacheStr.view());
    }

    std::unique_ptr<IAssetReader> reader;
    if (assetManagerObj != nullptr) {
      JavaVM *vm = nullptr;
      if (env->GetJavaVM(&vm) != JNI_OK || vm == nullptr || env->ExceptionCheck() == JNI_TRUE) {
        return 0;
      }
      jobject globalRef = env->NewGlobalRef(assetManagerObj);
      ScopedJniGlobalRef pinnedRef(vm, globalRef);
      if (globalRef == nullptr || env->ExceptionCheck() == JNI_TRUE) {
        return 0;
      }
      AAssetManager *nativeMgr = AAssetManager_fromJava(env, pinnedRef.get());
      if (nativeMgr == nullptr || env->ExceptionCheck() == JNI_TRUE) {
        return 0;
      }
      reader = std::make_unique<PinnedAndroidAssetReader>(std::move(pinnedRef), nativeMgr);
    }

    if (env->ExceptionCheck() == JNI_TRUE) {
      return 0;
    }

    // Kotlin's AudioManager is the sole audio-focus authority for this Android host; deny
    // implicit native focus grants so focus is only gained via Kotlin onAudioFocusChanged/onResume.
    // Graphics currently uses DefaultPrototypeSurface (prototype lifecycle host without scene
    // rendering) until an external Vulkan/GLES3 SurfaceFactory is attached.
    auto adapter = std::make_unique<AndroidPlatformAdapter>(
        std::move(config), std::move(reader), AndroidAudioAdapter::StreamFactory{},
        [](bool) { return false; });
    return static_cast<jlong>(jniHostRegistry().registerHost(std::move(adapter)));
  });
}

JNIEXPORT void JNICALL Java_ai_nodetool_game_NativeBridge_nativeDestroy(JNIEnv * /*env*/,
                                                                        jclass /*clazz*/,
                                                                        jlong handle) {
  runJniVoidBoundary("nativeDestroy", [&]() {
    (void)jniHostRegistry().destroy(static_cast<std::int64_t>(handle));
  });
}

JNIEXPORT jboolean JNICALL Java_ai_nodetool_game_NativeBridge_nativeLoadDocumentFromAsset(
    JNIEnv *env, jclass /*clazz*/, jlong handle, jstring assetPath) {
  return runJniBoundary<jboolean>("nativeLoadDocumentFromAsset", JNI_FALSE, [&]() -> jboolean {
    auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle));
    if (!host || env == nullptr || assetPath == nullptr) {
      return JNI_FALSE;
    }
    ScopedJniUtfChars path(env, assetPath);
    if (!path.valid() || env->ExceptionCheck() == JNI_TRUE) {
      return JNI_FALSE;
    }
    host->loadDocumentFromAsset(path.view());
    return JNI_TRUE;
  });
}

JNIEXPORT jboolean JNICALL Java_ai_nodetool_game_NativeBridge_nativeLoadDocumentText(
    JNIEnv *env, jclass /*clazz*/, jlong handle, jstring documentText) {
  return runJniBoundary<jboolean>("nativeLoadDocumentText", JNI_FALSE, [&]() -> jboolean {
    auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle));
    if (!host || env == nullptr || documentText == nullptr) {
      return JNI_FALSE;
    }
    ScopedJniUtfChars text(env, documentText);
    if (!text.valid() || env->ExceptionCheck() == JNI_TRUE) {
      return JNI_FALSE;
    }
    host->loadDocumentText(text.view());
    return JNI_TRUE;
  });
}

JNIEXPORT void JNICALL Java_ai_nodetool_game_NativeBridge_nativeOnStart(JNIEnv * /*env*/,
                                                                        jclass /*clazz*/,
                                                                        jlong handle) {
  runJniVoidBoundary("nativeOnStart", [&]() {
    if (auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle))) {
      host->onStart();
    }
  });
}

JNIEXPORT void JNICALL Java_ai_nodetool_game_NativeBridge_nativeOnResume(
    JNIEnv * /*env*/, jclass /*clazz*/, jlong handle, jboolean audioFocusGranted) {
  runJniVoidBoundary("nativeOnResume", [&]() {
    if (auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle))) {
      host->onResume(audioFocusGranted == JNI_TRUE);
    }
  });
}

JNIEXPORT void JNICALL Java_ai_nodetool_game_NativeBridge_nativeOnPause(JNIEnv * /*env*/,
                                                                        jclass /*clazz*/,
                                                                        jlong handle) {
  runJniVoidBoundary("nativeOnPause", [&]() {
    if (auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle))) {
      host->onPause();
    }
  });
}

JNIEXPORT void JNICALL Java_ai_nodetool_game_NativeBridge_nativeOnStop(JNIEnv * /*env*/,
                                                                       jclass /*clazz*/,
                                                                       jlong handle) {
  runJniVoidBoundary("nativeOnStop", [&]() {
    if (auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle))) {
      host->onStop();
    }
  });
}

JNIEXPORT jboolean JNICALL Java_ai_nodetool_game_NativeBridge_nativeOnSurfaceCreated(
    JNIEnv *env, jclass /*clazz*/, jlong handle, jobject surface, jint widthPx, jint heightPx,
    jfloat density, jint rotation, jdouble insetTop, jdouble insetRight, jdouble insetBottom,
    jdouble insetLeft) {
  return runJniBoundary<jboolean>("nativeOnSurfaceCreated", JNI_FALSE, [&]() -> jboolean {
    auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle));
    if (!host || surface == nullptr) {
      return JNI_FALSE;
    }
    ANativeWindow *nativeWindow = ANativeWindow_fromSurface(env, surface);
    if (nativeWindow == nullptr || env->ExceptionCheck() == JNI_TRUE) {
      if (nativeWindow != nullptr) {
        ANativeWindow_release(nativeWindow);
      }
      return JNI_FALSE;
    }
    NativeWindowHandle windowHandle(nativeWindow, &releaseAndroidNativeWindow);
    SurfaceDescriptor desc;
    desc.widthPx = static_cast<int>(widthPx);
    desc.heightPx = static_cast<int>(heightPx);
    desc.density = static_cast<float>(density);
    desc.orientation = toDisplayOrientation(rotation);
    desc.safeArea.top = static_cast<double>(insetTop);
    desc.safeArea.right = static_cast<double>(insetRight);
    desc.safeArea.bottom = static_cast<double>(insetBottom);
    desc.safeArea.left = static_cast<double>(insetLeft);
    return host->onSurfaceCreated(std::move(windowHandle), desc) ? JNI_TRUE : JNI_FALSE;
  });
}

JNIEXPORT jboolean JNICALL Java_ai_nodetool_game_NativeBridge_nativeOnSurfaceChanged(
    JNIEnv * /*env*/, jclass /*clazz*/, jlong handle, jint widthPx, jint heightPx, jfloat density,
    jint rotation, jdouble insetTop, jdouble insetRight, jdouble insetBottom, jdouble insetLeft) {
  return runJniBoundary<jboolean>("nativeOnSurfaceChanged", JNI_FALSE, [&]() -> jboolean {
    auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle));
    if (!host) {
      return JNI_FALSE;
    }
    SurfaceDescriptor desc;
    desc.widthPx = static_cast<int>(widthPx);
    desc.heightPx = static_cast<int>(heightPx);
    desc.density = static_cast<float>(density);
    desc.orientation = toDisplayOrientation(rotation);
    desc.safeArea.top = static_cast<double>(insetTop);
    desc.safeArea.right = static_cast<double>(insetRight);
    desc.safeArea.bottom = static_cast<double>(insetBottom);
    desc.safeArea.left = static_cast<double>(insetLeft);
    return host->onSurfaceChanged(desc) ? JNI_TRUE : JNI_FALSE;
  });
}

JNIEXPORT void JNICALL Java_ai_nodetool_game_NativeBridge_nativeOnSurfaceDestroyed(JNIEnv * /*env*/,
                                                                                   jclass /*clazz*/,
                                                                                   jlong handle) {
  runJniVoidBoundary("nativeOnSurfaceDestroyed", [&]() {
    if (auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle))) {
      host->onSurfaceDestroyed();
    }
  });
}

JNIEXPORT void JNICALL Java_ai_nodetool_game_NativeBridge_nativeOnSafeAreaChanged(
    JNIEnv * /*env*/, jclass /*clazz*/, jlong handle, jint rotation, jdouble insetTop,
    jdouble insetRight, jdouble insetBottom, jdouble insetLeft) {
  runJniVoidBoundary("nativeOnSafeAreaChanged", [&]() {
    if (auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle))) {
      nodetool::game::schema::NativeGameUiFrameInsets insets;
      insets.top = static_cast<double>(insetTop);
      insets.right = static_cast<double>(insetRight);
      insets.bottom = static_cast<double>(insetBottom);
      insets.left = static_cast<double>(insetLeft);
      host->onSafeAreaChanged(insets, toDisplayOrientation(rotation));
    }
  });
}

JNIEXPORT jboolean JNICALL Java_ai_nodetool_game_NativeBridge_nativeOnSwapchainOutOfDate(
    JNIEnv * /*env*/, jclass /*clazz*/, jlong handle) {
  return runJniBoundary<jboolean>("nativeOnSwapchainOutOfDate", JNI_FALSE, [&]() -> jboolean {
    if (auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle))) {
      return host->onSwapchainOutOfDate() ? JNI_TRUE : JNI_FALSE;
    }
    return JNI_FALSE;
  });
}

JNIEXPORT void JNICALL Java_ai_nodetool_game_NativeBridge_nativeOnMemoryTrim(JNIEnv * /*env*/,
                                                                             jclass /*clazz*/,
                                                                             jlong handle,
                                                                             jint trimLevel) {
  runJniVoidBoundary("nativeOnMemoryTrim", [&]() {
    if (auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle))) {
      host->onMemoryTrim(static_cast<int>(trimLevel));
    }
  });
}

JNIEXPORT void JNICALL Java_ai_nodetool_game_NativeBridge_nativeOnTouchEvent(
    JNIEnv * /*env*/, jclass /*clazz*/, jlong handle, jint actionMasked, jint pointerId,
    jdouble xPx, jdouble yPx) {
  runJniVoidBoundary("nativeOnTouchEvent", [&]() {
    if (auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle))) {
      host->onTouchEvent(toTouchAction(actionMasked), static_cast<std::int32_t>(pointerId),
                         static_cast<double>(xPx), static_cast<double>(yPx));
    }
  });
}

JNIEXPORT void JNICALL Java_ai_nodetool_game_NativeBridge_nativeOnKeyEvent(
    JNIEnv * /*env*/, jclass /*clazz*/, jlong handle, jint keyCode, jboolean pressed) {
  runJniVoidBoundary("nativeOnKeyEvent", [&]() {
    if (auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle))) {
      host->onKeyEvent(static_cast<std::int32_t>(keyCode), pressed == JNI_TRUE);
    }
  });
}

JNIEXPORT void JNICALL Java_ai_nodetool_game_NativeBridge_nativeOnGamepadAxes(
    JNIEnv * /*env*/, jclass /*clazz*/, jlong handle, jdouble leftX, jdouble leftY, jdouble rightX,
    jdouble rightY, jdouble hatX, jdouble hatY, jdouble leftTrigger, jdouble rightTrigger) {
  runJniVoidBoundary("nativeOnGamepadAxes", [&]() {
    if (auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle))) {
      GamepadAxes axes;
      axes.leftX = static_cast<double>(leftX);
      axes.leftY = static_cast<double>(leftY);
      axes.rightX = static_cast<double>(rightX);
      axes.rightY = static_cast<double>(rightY);
      axes.hatX = static_cast<double>(hatX);
      axes.hatY = static_cast<double>(hatY);
      axes.leftTrigger = static_cast<double>(leftTrigger);
      axes.rightTrigger = static_cast<double>(rightTrigger);
      host->onGamepadAxes(axes);
    }
  });
}

JNIEXPORT void JNICALL Java_ai_nodetool_game_NativeBridge_nativeOnGamepadDisconnected(
    JNIEnv * /*env*/, jclass /*clazz*/, jlong handle) {
  runJniVoidBoundary("nativeOnGamepadDisconnected", [&]() {
    if (auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle))) {
      host->onGamepadDisconnected();
    }
  });
}

JNIEXPORT void JNICALL Java_ai_nodetool_game_NativeBridge_nativeOnAudioFocusChanged(
    JNIEnv * /*env*/, jclass /*clazz*/, jlong handle, jint focusChange) {
  runJniVoidBoundary("nativeOnAudioFocusChanged", [&]() {
    if (auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle))) {
      host->onAudioFocusChanged(toAudioFocusChange(focusChange));
    }
  });
}

JNIEXPORT jint JNICALL Java_ai_nodetool_game_NativeBridge_nativeStepFrameNs(JNIEnv * /*env*/,
                                                                            jclass /*clazz*/,
                                                                            jlong handle,
                                                                            jlong frameTimeNs) {
  return runJniBoundary<jint>("nativeStepFrameNs", -1, [&]() -> jint {
    auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle));
    if (!host) {
      return -1;
    }
    const auto result = host->stepFrameAtTimestampNs(static_cast<std::int64_t>(frameTimeNs));
    return result.suspended ? -1 : static_cast<jint>(result.ticksSimulated);
  });
}

JNIEXPORT jboolean JNICALL Java_ai_nodetool_game_NativeBridge_nativeConsumeMultiplayerResync(
    JNIEnv * /*env*/, jclass /*clazz*/, jlong handle) {
  return runJniBoundary<jboolean>("nativeConsumeMultiplayerResync", JNI_FALSE, [&]() -> jboolean {
    if (auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle))) {
      return host->consumeMultiplayerResyncRequest() ? JNI_TRUE : JNI_FALSE;
    }
    return JNI_FALSE;
  });
}

JNIEXPORT jstring JNICALL Java_ai_nodetool_game_NativeBridge_nativeGetBackendName(JNIEnv *env,
                                                                                  jclass /*clazz*/,
                                                                                  jlong handle) {
  return runJniBoundary<jstring>("nativeGetBackendName", nullptr, [&]() -> jstring {
    auto host = jniHostRegistry().acquire(static_cast<std::int64_t>(handle));
    const char *name =
        host ? backendToCString(host->graphicsBackendSelection().backend) : "unavailable";
    return env->NewStringUTF(name);
  });
}

} // extern "C"

#else

namespace nodetool::game::platform::android {
// Non-Android host compilation anchor so AndroidJniBridge.cpp compiles cleanly
// with -Wall -Wextra in host verification builds without requiring NDK JNI headers.
void androidJniBridgeHostAnchor() noexcept {}
} // namespace nodetool::game::platform::android

#endif
