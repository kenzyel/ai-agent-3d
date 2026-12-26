package com.aiagent3d.desktop

import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.system.Os
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import java.util.Locale
import java.util.UUID

class MainActivity : TauriActivity() {
  private var webViewRef: WebView? = null
  private var requestingOverlayPermission = false
  private var nativeTts: TextToSpeech? = null
  @Volatile
  private var nativeTtsReady = false

  override fun onCreate(savedInstanceState: Bundle?) {
    // Expose Android nativeLibraryDir so Rust local_llm.rs can launch libllama_server.so
    try {
      Os.setenv("AI_AGENT_NATIVE_LIB_DIR", applicationInfo.nativeLibraryDir, true)
    } catch (_: Exception) {
    }

    window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
    super.onCreate(savedInstanceState)
    window.decorView.setBackgroundColor(Color.TRANSPARENT)

    initNativeTts()

    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        enterFloatingOrAskPermission()
      }
    })
  }

  private fun initNativeTts() {
    try {
      nativeTts = TextToSpeech(applicationContext) { status ->
        if (status == TextToSpeech.SUCCESS) {
          nativeTtsReady = true
          nativeTts?.language = Locale("id", "ID")
          nativeTts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {}
            override fun onDone(utteranceId: String?) {
              notifyWebViewTtsDone()
            }
            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) {
              notifyWebViewTtsDone()
            }
            override fun onError(utteranceId: String?, errorCode: Int) {
              notifyWebViewTtsDone()
            }
          })
        }
      }
    } catch (_: Exception) {
    }
  }

  private fun notifyWebViewTtsDone() {
    val wv = OverlayBridge.webView ?: webViewRef ?: return
    wv.post {
      wv.evaluateJavascript("window.__onAndroidTtsDone && window.__onAndroidTtsDone();", null)
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webViewRef = webView
    OverlayBridge.webView = webView
    makeViewHierarchyTransparent(webView)
    webView.addJavascriptInterface(OverlayJsBridge(), "AndroidOverlay")

    // If overlay permission is already granted, immediately float compactly like Windows Desktop!
    webView.postDelayed({
      if (canDrawOverlaysNow() && !OverlayBridge.isFloating && !requestingOverlayPermission) {
        OverlayBridge.attachOverlaySync(this) {
          if (!isFinishing && !isDestroyed) {
            moveTaskToBack(true)
          }
        }
      }
    }, 250)
  }

  private fun canDrawOverlaysNow(): Boolean {
    return Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(this)
  }

  private fun makeViewHierarchyTransparent(view: View) {
    view.setBackgroundColor(Color.TRANSPARENT)
    var p = view.parent
    while (p is View) {
      p.setBackgroundColor(Color.TRANSPARENT)
      p = p.parent
    }
    window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
    window.decorView.setBackgroundColor(Color.TRANSPARENT)
  }

  inner class OverlayJsBridge {
    @JavascriptInterface
    fun canDrawOverlays(): Boolean = canDrawOverlaysNow()

    @JavascriptInterface
    fun requestOverlayPermission() {
      runOnUiThread { openOverlayPermissionSettings() }
    }

    @JavascriptInterface
    fun enterFloatingMode() {
      runOnUiThread { enterFloatingOrAskPermission() }
    }

    @JavascriptInterface
    fun moveOverlayBy(dxPx: Int, dyPx: Int) {
      OverlayBridge.moveOverlayBy(dxPx, dyPx)
    }

    @JavascriptInterface
    fun resizeOverlayBy(scaleFactor: Float) {
      OverlayBridge.resizeOverlayBy(scaleFactor)
    }

    @JavascriptInterface
    fun stepOverlayZoom(direction: Int) {
      OverlayBridge.stepOverlayZoom(direction)
    }

    @JavascriptInterface
    fun resetOverlaySize() {
      OverlayBridge.resetOverlaySize()
    }

    @JavascriptInterface
    fun setOverlayExpanded(expanded: Boolean) {
      OverlayBridge.setOverlayExpanded(expanded)
    }

    @JavascriptInterface
    fun setOverlayMode(mode: String) {
      OverlayBridge.setOverlayMode(mode)
    }

    @JavascriptInterface
    fun isNativeTtsAvailable(): Boolean = nativeTtsReady

    @JavascriptInterface
    fun speakNative(text: String, lang: String, rate: Float, pitch: Float): Boolean {
      val tts = nativeTts ?: return false
      if (!nativeTtsReady) return false
      try {
        val locale = when {
          lang.startsWith("ja", ignoreCase = true) -> Locale.JAPAN
          lang.startsWith("en", ignoreCase = true) -> Locale.US
          else -> Locale("id", "ID")
        }
        val langResult = tts.setLanguage(locale)
        if (langResult == TextToSpeech.LANG_MISSING_DATA || langResult == TextToSpeech.LANG_NOT_SUPPORTED) {
          tts.language = Locale.getDefault()
        }
        tts.setSpeechRate(rate.coerceIn(0.6f, 1.8f))
        tts.setPitch(pitch.coerceIn(0.6f, 1.6f))
        val id = UUID.randomUUID().toString()
        val res = tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, id)
        return res == TextToSpeech.SUCCESS
      } catch (_: Exception) {
        return false
      }
    }

    @JavascriptInterface
    fun stopNativeSpeech() {
      try {
        nativeTts?.stop()
      } catch (_: Exception) {
      }
    }

    @JavascriptInterface
    fun closeFloatingOverlay() {
      runOnUiThread {
        OverlayBridge.userStopped = true
        OverlayBridge.detachAndRestore(this@MainActivity)
        finish()
      }
    }
  }

  private fun enterFloatingOrAskPermission() {
    if (canDrawOverlaysNow()) {
      OverlayBridge.attachOverlaySync(this) {
        if (!isFinishing && !isDestroyed) {
          moveTaskToBack(true)
        }
      }
    } else {
      Toast.makeText(
        this,
        "Aktifkan izin 'Tampilkan di atas aplikasi lain' untuk AI Agent 3D agar avatar melayang",
        Toast.LENGTH_LONG
      ).show()
      openOverlayPermissionSettings()
    }
  }

  private fun openOverlayPermissionSettings() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
    requestingOverlayPermission = true
    val intent = Intent(
      Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
      Uri.parse("package:$packageName")
    )
    try {
      startActivity(intent)
    } catch (_: Exception) {
      try {
        startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION))
      } catch (_: Exception) {
      }
    }
  }

  override fun onUserLeaveHint() {
    super.onUserLeaveHint()
    if (requestingOverlayPermission) return
    if (canDrawOverlaysNow() && !OverlayBridge.isFloating) {
      OverlayBridge.attachOverlaySync(this)
    }
  }

  override fun onPause() {
    super.onPause()
    if (OverlayBridge.isFloating) {
      webViewRef?.post {
        webViewRef?.onResume()
        webViewRef?.resumeTimers()
      }
    }
  }

  override fun onStop() {
    super.onStop()
    if (OverlayBridge.isFloating) {
      webViewRef?.post {
        webViewRef?.onResume()
        webViewRef?.resumeTimers()
      }
    }
  }

  override fun onResume() {
    super.onResume()
    requestingOverlayPermission = false
    window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
    window.decorView.setBackgroundColor(Color.TRANSPARENT)

    if (OverlayBridge.isFloating) {
      OverlayBridge.setOverlayMode("dock")
      moveTaskToBack(true)
      return
    }

    webViewRef?.let { makeViewHierarchyTransparent(it) }
    if (canDrawOverlaysNow() && webViewRef != null) {
      OverlayBridge.attachOverlaySync(this) {
        if (!isFinishing && !isDestroyed) {
          moveTaskToBack(true)
        }
      }
    }
  }

  override fun onDestroy() {
    if (!OverlayBridge.isFloating) {
      try {
        nativeTts?.stop()
        nativeTts?.shutdown()
      } catch (_: Exception) {
      }
    }
    super.onDestroy()
  }
}
