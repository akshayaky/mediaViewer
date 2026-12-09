package com.akymaster.veyview

import android.app.UiModeManager
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.SurfaceTexture
import android.graphics.drawable.ColorDrawable
import android.media.AudioManager
import android.os.Bundle
import android.view.KeyEvent
import android.view.Surface
import android.view.TextureView
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.lang.ref.WeakReference

class MainActivity : TauriActivity() {
  private var discoveryLock: android.net.wifi.WifiManager.MulticastLock? = null

  override fun onStart() {
    super.onStart()
    val wifi = applicationContext.getSystemService(android.content.Context.WIFI_SERVICE) as? android.net.wifi.WifiManager
    discoveryLock = wifi?.createMulticastLock("veyview-discovery")?.apply { acquire() }
  }

  override fun onStop() {
    discoveryLock?.let { if (it.isHeld) it.release() }
    discoveryLock = null
    super.onStop()
  }

  private var videoTextureView: TextureView? = null
  private var nativeSurface: Surface? = null
  private var webViewRef: WeakReference<WebView>? = null

  companion object {
    private var instanceRef: WeakReference<MainActivity>? = null
    @Volatile
    private var cachedIsTvDevice: Boolean = false

    init {
      try {
        System.loadLibrary("mpv")
      } catch (e: Throwable) {
        android.util.Log.w("MainActivity", "libmpv could not be preloaded via System.loadLibrary: ${e.message}")
      }
    }

    @JvmStatic
    fun detectTvDevice(context: Context): Boolean {
      val uiModeManager = context.getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager
      val isTvUiMode = uiModeManager?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION
      val pm = context.packageManager
      val hasLeanback = pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
      val hasLeanbackOnly = pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK_ONLY)
      return isTvUiMode || hasLeanback || hasLeanbackOnly
    }

    @androidx.annotation.Keep
    @JvmStatic
    fun isTvDevice(): Boolean {
      instanceRef?.get()?.let { return detectTvDevice(it) }
      return cachedIsTvDevice
    }

    @androidx.annotation.Keep
    @JvmStatic
    fun exitTvApp() {
      instanceRef?.get()?.let { activity ->
        activity.runOnUiThread {
          activity.moveTaskToBack(true)
        }
      }
    }

    @androidx.annotation.Keep
    @JvmStatic
    fun setOrientation(orientation: String) {
      instanceRef?.get()?.let { activity ->
        activity.runOnUiThread {
          val windowInsetsController = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
          val effectiveOrientation = if (cachedIsTvDevice && orientation == "portrait") "landscape" else orientation
          when (effectiveOrientation) {
            "landscape" -> {
              activity.requestedOrientation = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
              windowInsetsController.hide(WindowInsetsCompat.Type.systemBars())
              windowInsetsController.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
            "portrait" -> {
              activity.requestedOrientation = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
              windowInsetsController.show(WindowInsetsCompat.Type.systemBars())
            }
            else -> {
              if (cachedIsTvDevice) {
                activity.requestedOrientation = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                windowInsetsController.hide(WindowInsetsCompat.Type.systemBars())
                windowInsetsController.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
              } else {
                activity.requestedOrientation = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                windowInsetsController.show(WindowInsetsCompat.Type.systemBars())
              }
            }
          }
          activity.updateVideoSurfaceInsets()
        }
      }
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    instanceRef = WeakReference(this)
    cachedIsTvDevice = detectTvDevice(this)
    volumeControlStream = AudioManager.STREAM_MUSIC
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    if (cachedIsTvDevice) {
      requestedOrientation = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
      val windowInsetsController = WindowCompat.getInsetsController(window, window.decorView)
      windowInsetsController.hide(WindowInsetsCompat.Type.systemBars())
      windowInsetsController.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE

      onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          dispatchJsEvent("tv-back", "{}")
        }
      })
    }
  }

  private fun dispatchJsEvent(eventName: String, detailJson: String) {
    val webView = webViewRef?.get() ?: return
    val script = "window.dispatchEvent(new CustomEvent('$eventName', { detail: $detailJson }));"
    webView.post {
      webView.evaluateJavascript(script, null)
    }
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (cachedIsTvDevice) {
      val mediaAction = when (event.keyCode) {
        KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> "play-pause"
        KeyEvent.KEYCODE_MEDIA_PLAY -> "play"
        KeyEvent.KEYCODE_MEDIA_PAUSE -> "pause"
        KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> "fast-forward"
        KeyEvent.KEYCODE_MEDIA_REWIND -> "rewind"
        KeyEvent.KEYCODE_MEDIA_NEXT -> "next"
        KeyEvent.KEYCODE_MEDIA_PREVIOUS -> "previous"
        KeyEvent.KEYCODE_MEDIA_STOP -> "stop"
        else -> null
      }
      if (mediaAction != null) {
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
          dispatchJsEvent("tv-media-key", "{\"action\":\"$mediaAction\"}")
        }
        return true
      }

      if (event.keyCode == KeyEvent.KEYCODE_BACK || event.keyCode == KeyEvent.KEYCODE_BUTTON_B) {
        if (event.action == KeyEvent.ACTION_UP && !event.isCanceled) {
          dispatchJsEvent("tv-back", "{}")
        }
        return true
      }
    }
    return super.dispatchKeyEvent(event)
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    updateVideoSurfaceInsets()
  }

  fun updateVideoSurfaceInsets() {
    val textureView = videoTextureView ?: return
    val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
    val insets = ViewCompat.getRootWindowInsets(textureView)
    val statusBarInset = if (isLandscape || cachedIsTvDevice) 0 else (insets?.getInsets(WindowInsetsCompat.Type.statusBars())?.top ?: 0)
    val targetHeight = if (!isLandscape && !cachedIsTvDevice) {
      val widthPx = resources.displayMetrics.widthPixels
      if (widthPx > 0) (widthPx * 9) / 16 else ViewGroup.LayoutParams.MATCH_PARENT
    } else {
      ViewGroup.LayoutParams.MATCH_PARENT
    }
    val lp = textureView.layoutParams as? ViewGroup.MarginLayoutParams ?: ViewGroup.MarginLayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      targetHeight
    )
    if (lp.topMargin != statusBarInset || lp.height != targetHeight) {
      lp.topMargin = statusBarInset
      lp.height = targetHeight
      textureView.layoutParams = lp
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webViewRef = WeakReference(webView)
    webView.setBackgroundColor(Color.TRANSPARENT)
    window.setBackgroundDrawable(ColorDrawable(Color.BLACK))

    webView.addJavascriptInterface(object {
      @JavascriptInterface
      fun setBrightness(level: Float) {
        runOnUiThread {
          val clamped = level.coerceIn(0.05f, 1.0f)
          val lp = window.attributes
          lp.screenBrightness = clamped
          window.attributes = lp
        }
      }

      @JavascriptInterface
      fun resetBrightness() {
        runOnUiThread {
          val lp = window.attributes
          lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
          window.attributes = lp
        }
      }
    }, "VeyviewAndroid")

    if (cachedIsTvDevice) {
      webView.isFocusable = true
      webView.isFocusableInTouchMode = true
      webView.requestFocus()
      webView.evaluateJavascript("window.__VEYVIEW_IS_TV__ = true;", null)
    }

    webView.post {
      setupVideoSurface(webView)
    }
  }

  private fun setupVideoSurface(webView: WebView) {
    val parent = (webView.parent as? ViewGroup) ?: findViewById<ViewGroup>(android.R.id.content) ?: return
    if (videoTextureView != null && videoTextureView?.parent != null) {
      return
    }

    val textureView = TextureView(this)
    textureView.surfaceTextureListener = object : TextureView.SurfaceTextureListener {
      override fun onSurfaceTextureAvailable(st: SurfaceTexture, width: Int, height: Int) {
        android.util.Log.i("MainActivity", "Native video SurfaceTexture available: ${width}x${height}")
        val surface = Surface(st)
        nativeSurface = surface
        onNativeSurfaceCreated(surface)
        onNativeSurfaceChanged(surface, width, height)
      }

      override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, width: Int, height: Int) {
        android.util.Log.i("MainActivity", "Native video SurfaceTexture size changed: ${width}x${height}")
        nativeSurface?.let { onNativeSurfaceChanged(it, width, height) }
      }

      override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean {
        android.util.Log.i("MainActivity", "Native video SurfaceTexture destroyed")
        nativeSurface?.let { onNativeSurfaceDestroyed(it) }
        nativeSurface?.release()
        nativeSurface = null
        return true
      }

      override fun onSurfaceTextureUpdated(st: SurfaceTexture) {}
    }

    ViewCompat.setOnApplyWindowInsetsListener(textureView) { _, insets ->
      updateVideoSurfaceInsets()
      insets
    }

    val lp = ViewGroup.MarginLayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.MATCH_PARENT
    )
    parent.addView(textureView, 0, lp)
    videoTextureView = textureView
    updateVideoSurfaceInsets()
  }

  @androidx.annotation.Keep
  private external fun onNativeSurfaceCreated(surface: Surface)
  @androidx.annotation.Keep
  private external fun onNativeSurfaceChanged(surface: Surface, width: Int, height: Int)
  @androidx.annotation.Keep
  private external fun onNativeSurfaceDestroyed(surface: Surface)
}
