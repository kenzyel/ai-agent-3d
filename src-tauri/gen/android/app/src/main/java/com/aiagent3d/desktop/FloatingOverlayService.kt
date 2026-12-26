package com.aiagent3d.desktop

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.PixelFormat
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import kotlin.math.roundToInt

object OverlayBridge {
  var webView: WebView? = null
  var originalParent: ViewGroup? = null
  var originalIndex: Int = 0
  var originalLayoutParams: ViewGroup.LayoutParams? = null
  var overlayContainer: FrameLayout? = null
  var overlayParams: WindowManager.LayoutParams? = null
  private var windowManager: WindowManager? = null
  private var appContextRef: Context? = null
  private val mainHandler = Handler(Looper.getMainLooper())

  // Callback fired once FloatingOverlayService has actually entered foreground state
  var onForegroundReady: (() -> Unit)? = null

  // Remember compact floating avatar bounds so collapsing restores exact position & zoom
  private var compactWidthPx: Int = 0
  private var compactHeightPx: Int = 0
  private var compactX: Int = 0
  private var compactY: Int = 0
  private var isExpanded: Boolean = false

  @Volatile
  var isFloating: Boolean = false

  @Volatile
  var userStopped: Boolean = false

  fun attachOverlaySync(context: Context, onReadyToBackground: (() -> Unit)? = null): Boolean {
    userStopped = false
    val appCtx = context.applicationContext
    appContextRef = appCtx
    if (isFloating && overlayContainer != null) {
      onReadyToBackground?.invoke()
      return true
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(appCtx)) {
      return false
    }
    val wv = webView ?: return false

    val wm = appCtx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    windowManager = wm

    val parent = wv.parent as? ViewGroup
    if (parent != null && parent !== overlayContainer) {
      originalParent = parent
      originalIndex = parent.indexOfChild(wv)
      originalLayoutParams = wv.layoutParams
      parent.removeView(wv)
    }

    wv.setBackgroundColor(Color.TRANSPARENT)
    wv.setLayerType(View.LAYER_TYPE_HARDWARE, null)
    wv.visibility = View.VISIBLE

    val dm = appCtx.resources.displayMetrics
    val density = dm.density
    if (compactWidthPx <= 0 || compactHeightPx <= 0) {
      compactWidthPx = (228 * density).roundToInt()
      compactHeightPx = (288 * density).roundToInt()
      compactX = dm.widthPixels - compactWidthPx - (8 * density).roundToInt()
      compactY = dm.heightPixels - compactHeightPx - (125 * density).roundToInt()
    }

    val overlayType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
    } else {
      @Suppress("DEPRECATION")
      WindowManager.LayoutParams.TYPE_PHONE
    }

    val lp = WindowManager.LayoutParams(
      compactWidthPx,
      compactHeightPx,
      overlayType,
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
        WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
        WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
      PixelFormat.TRANSLUCENT
    ).apply {
      gravity = Gravity.TOP or Gravity.START
      x = compactX
      y = compactY
    }
    overlayParams = lp
    isExpanded = false

    val container = FrameLayout(appCtx).apply {
      setBackgroundColor(Color.TRANSPARENT)
      clipChildren = false
      clipToPadding = false
    }

    container.addView(
      wv,
      FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT
      )
    )

    try {
      wm.addView(container, lp)
      overlayContainer = container
      isFloating = true
    } catch (e: Exception) {
      container.removeView(wv)
      reattachToOriginalParent(wv)
      Toast.makeText(
        appCtx,
        "Gagal menampilkan avatar mengambang: ${e.message ?: "periksa izin overlay"}",
        Toast.LENGTH_LONG
      ).show()
      return false
    }

    val keepAlive = Runnable {
      if (!isFloating) return@Runnable
      wv.setBackgroundColor(Color.TRANSPARENT)
      wv.visibility = View.VISIBLE
      wv.onResume()
      wv.resumeTimers()
      wv.evaluateJavascript(
        "document.documentElement.classList.add('android-floating'); document.documentElement.classList.remove('android-floating-dock'); document.documentElement.classList.remove('android-floating-full'); document.documentElement.classList.remove('android-screen-off'); window.dispatchEvent(new Event('resize'));",
        null
      )
    }
    keepAlive.run()
    mainHandler.postDelayed(keepAlive, 150)
    mainHandler.postDelayed(keepAlive, 450)
    mainHandler.postDelayed(keepAlive, 950)

    // Start Foreground Service FIRST while Activity is still in foreground,
    // and only move Activity to background after startForeground() has completed!
    var backgrounded = false
    val finishBackground = Runnable {
      if (!backgrounded) {
        backgrounded = true
        onForegroundReady = null
        onReadyToBackground?.invoke()
      }
    }
    onForegroundReady = {
      mainHandler.post(finishBackground)
    }
    try {
      val svcIntent = Intent(appCtx, FloatingOverlayService::class.java).apply {
        action = FloatingOverlayService.ACTION_START
      }
      ContextCompat.startForegroundService(appCtx, svcIntent)
      // Safety fallback in case OEM delays service callback
      mainHandler.postDelayed(finishBackground, 450)
    } catch (_: Exception) {
      mainHandler.post(finishBackground)
    }
    return true
  }

  fun moveOverlayBy(dxPx: Int, dyPx: Int) {
    mainHandler.post {
      val container = overlayContainer ?: return@post
      val lp = overlayParams ?: return@post
      val wm = windowManager ?: return@post
      lp.x += dxPx
      lp.y += dyPx
      if (!isExpanded) {
        compactX = lp.x
        compactY = lp.y
      }
      try {
        wm.updateViewLayout(container, lp)
      } catch (_: Exception) {
      }
    }
  }

  fun resizeOverlayBy(scaleFactor: Float) {
    if (scaleFactor <= 0.1f || scaleFactor.isNaN()) return
    mainHandler.post {
      if (isExpanded) return@post
      val container = overlayContainer ?: return@post
      val lp = overlayParams ?: return@post
      val wm = windowManager ?: return@post
      val appCtx = appContextRef ?: return@post
      val density = appCtx.resources.displayMetrics.density

      val minW = (196 * density).roundToInt()
      val maxW = (330 * density).roundToInt()
      val newW = (lp.width * scaleFactor).roundToInt().coerceIn(minW, maxW)
      val newH = (newW * 1.28f).roundToInt()

      val centerX = lp.x + lp.width / 2
      val centerY = lp.y + lp.height / 2
      lp.width = newW
      lp.height = newH
      lp.x = centerX - newW / 2
      lp.y = centerY - newH / 2

      compactWidthPx = newW
      compactHeightPx = newH
      compactX = lp.x
      compactY = lp.y

      try {
        wm.updateViewLayout(container, lp)
      } catch (_: Exception) {
      }
    }
  }

  fun stepOverlayZoom(direction: Int) {
    val factor = if (direction >= 0) 1.16f else 0.86f
    resizeOverlayBy(factor)
  }

  fun resetOverlaySize() {
    mainHandler.post {
      if (isExpanded) return@post
      val container = overlayContainer ?: return@post
      val lp = overlayParams ?: return@post
      val wm = windowManager ?: return@post
      val appCtx = appContextRef ?: return@post
      val density = appCtx.resources.displayMetrics.density

      val defaultW = (228 * density).roundToInt()
      val defaultH = (288 * density).roundToInt()
      val centerX = lp.x + lp.width / 2
      val centerY = lp.y + lp.height / 2
      lp.width = defaultW
      lp.height = defaultH
      lp.x = centerX - defaultW / 2
      lp.y = centerY - defaultH / 2
      compactWidthPx = defaultW
      compactHeightPx = defaultH
      compactX = lp.x
      compactY = lp.y

      try {
        wm.updateViewLayout(container, lp)
      } catch (_: Exception) {
      }
    }
  }

  fun setOverlayExpanded(expanded: Boolean) {
    setOverlayMode(if (expanded) "full" else "compact")
  }

  fun setOverlayMode(mode: String) {
    mainHandler.post {
      if (!isFloating) return@post
      val container = overlayContainer ?: return@post
      val lp = overlayParams ?: return@post
      val wm = windowManager ?: return@post
      val appCtx = appContextRef ?: return@post
      val dm = appCtx.resources.displayMetrics
      val density = dm.density

      isExpanded = mode != "compact"
      when (mode) {
        "dock" -> {
          // Exact laptop side-by-side floating strip anchored at avatar's Y position!
          val dockW = (dm.widthPixels * 0.96f).roundToInt().coerceAtMost((440 * density).roundToInt())
          val dockH = (232 * density).roundToInt()
          lp.width = dockW
          lp.height = dockH
          lp.x = (dm.widthPixels - dockW) / 2
          val maxY = (dm.heightPixels - dockH - (36 * density).roundToInt()).coerceAtLeast(0)
          lp.y = compactY.coerceIn((28 * density).roundToInt(), maxY)
          lp.flags =
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
            WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
        }
        "full" -> {
          val expW = (dm.widthPixels * 0.96f).roundToInt().coerceAtMost((450 * density).roundToInt())
          val expH = (dm.heightPixels * 0.78f).roundToInt().coerceAtMost((700 * density).roundToInt())
          lp.width = expW
          lp.height = expH
          lp.x = (dm.widthPixels - expW) / 2
          lp.y = (dm.heightPixels - expH) / 2
          lp.flags =
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
            WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH or
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
          @Suppress("DEPRECATION")
          lp.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
        }
        else -> {
          lp.width = compactWidthPx.coerceAtLeast((196 * density).roundToInt())
          lp.height = compactHeightPx.coerceAtLeast((250 * density).roundToInt())
          lp.x = compactX
          lp.y = compactY
          lp.flags =
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
            WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
        }
      }

      try {
        wm.updateViewLayout(container, lp)
      } catch (_: Exception) {
      }

      val wv = webView
      wv?.post {
        val isDock = if (mode == "dock") "true" else "false"
        val isFull = if (mode == "full") "true" else "false"
        wv.evaluateJavascript(
          "document.documentElement.classList.toggle('android-floating-dock', $isDock); document.documentElement.classList.toggle('android-floating-full', $isFull); window.dispatchEvent(new Event('resize'));",
          null
        )
      }
    }
  }

  fun detachAndRestore(context: Context) {
    val wv = webView
    val container = overlayContainer
    overlayContainer = null
    overlayParams = null
    isFloating = false
    isExpanded = false

    if (container != null) {
      if (wv != null && wv.parent === container) {
        container.removeView(wv)
      }
      try {
        windowManager?.removeViewImmediate(container)
      } catch (_: Exception) {
      }
    }

    if (wv != null) {
      reattachToOriginalParent(wv)
      wv.post {
        wv.setBackgroundColor(Color.TRANSPARENT)
        wv.visibility = View.VISIBLE
        wv.onResume()
        wv.resumeTimers()
        wv.evaluateJavascript(
          "document.documentElement.classList.remove('android-floating'); document.documentElement.classList.remove('android-floating-dock'); document.documentElement.classList.remove('android-floating-full'); document.documentElement.classList.remove('android-screen-off'); window.dispatchEvent(new Event('resize'));",
          null
        )
      }
    }

    try {
      context.applicationContext.stopService(
        Intent(context.applicationContext, FloatingOverlayService::class.java)
      )
    } catch (_: Exception) {
    }
  }

  private fun reattachToOriginalParent(wv: WebView) {
    val origParent = originalParent ?: return
    if (wv.parent === origParent) return
    (wv.parent as? ViewGroup)?.removeView(wv)
    val idx = originalIndex.coerceIn(0, origParent.childCount)
    val lp = originalLayoutParams
      ?: ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT
      )
    try {
      origParent.addView(wv, idx, lp)
    } catch (_: Exception) {
    }
  }
}

class FloatingOverlayService : Service() {
  companion object {
    const val ACTION_START = "com.aiagent3d.desktop.ACTION_START_FLOATING"
    const val ACTION_STOP = "com.aiagent3d.desktop.ACTION_STOP_FLOATING"
    private const val CHANNEL_ID = "ai_agent_3d_floating_v2"
    private const val NOTIF_ID = 3001
  }

  private var screenReceiverRegistered = false

  private val screenReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      val wv = OverlayBridge.webView ?: return
      when (intent?.action) {
        Intent.ACTION_SCREEN_OFF -> {
          wv.post {
            wv.evaluateJavascript(
              "document.documentElement.classList.add('android-screen-off');",
              null
            )
          }
        }
        Intent.ACTION_SCREEN_ON -> {
          wv.post {
            wv.onResume()
            wv.resumeTimers()
            wv.evaluateJavascript(
              "document.documentElement.classList.remove('android-screen-off');",
              null
            )
          }
        }
      }
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    val filter = IntentFilter().apply {
      addAction(Intent.ACTION_SCREEN_OFF)
      addAction(Intent.ACTION_SCREEN_ON)
    }
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        registerReceiver(screenReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
      } else {
        registerReceiver(screenReceiver, filter)
      }
      screenReceiverRegistered = true
    } catch (_: Exception) {
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      OverlayBridge.userStopped = true
      OverlayBridge.detachAndRestore(this)
      stopSelf()
      return START_NOT_STICKY
    }

    startForegroundCompat()
    OverlayBridge.onForegroundReady?.invoke()
    if (!OverlayBridge.isFloating) {
      OverlayBridge.attachOverlaySync(this)
    }
    return START_STICKY
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    super.onTaskRemoved(rootIntent)
    // If user cleared Recent Apps ("Tutup Semua") without tapping "Tutup Avatar",
    // cleanly revive the floating avatar (allowed on Android 10-15 because SYSTEM_ALERT_WINDOW is granted!)
    if (!OverlayBridge.userStopped && (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(this))) {
      OverlayBridge.detachAndRestore(this)
      val revive = Intent(applicationContext, MainActivity::class.java).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION)
      }
      try {
        startActivity(revive)
      } catch (_: Exception) {
      }
    }
  }

  private fun startForegroundCompat() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val channel = NotificationChannel(
        CHANNEL_ID,
        "Avatar Mengambang AI Agent 3D",
        NotificationManager.IMPORTANCE_LOW
      ).apply {
        description = "Menjaga avatar 3D tetap tampil transparan saat membuka aplikasi lain"
        setShowBadge(false)
      }
      mgr.createNotificationChannel(channel)
    }

    val stopIntent = Intent(this, FloatingOverlayService::class.java).apply {
      action = ACTION_STOP
    }
    val stopPending = PendingIntent.getService(
      this,
      1,
      stopIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    val notif: Notification = NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(R.mipmap.ic_launcher)
      .setContentTitle("AI Agent 3D aktif mengambang")
      .setContentText("Avatar tetap tampil di atas semua aplikasi")
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setOngoing(true)
      .setSilent(true)
      .addAction(0, "Tutup Avatar", stopPending)
      .build()

    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
      } else {
        startForeground(NOTIF_ID, notif)
      }
    } catch (_: Exception) {
    }
  }

  override fun onDestroy() {
    if (screenReceiverRegistered) {
      try {
        unregisterReceiver(screenReceiver)
      } catch (_: Exception) {
      }
      screenReceiverRegistered = false
    }
    super.onDestroy()
  }
}
