package me.rainbow

import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import android.view.MotionEvent
import android.view.View
import android.webkit.WebView
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.ReactRootView
import com.swmansion.gesturehandler.react.RNGestureHandlerRootView
import com.swmansion.rnscreens.fragment.restoration.RNScreensFragmentFactory
import com.zoontek.rnbootsplash.RNBootSplash
import me.rainbow.NativeModules.RNBackHandler.RNBackHandlerPackage

class MainActivity : ReactActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        val isE2ETest = intent.extras?.getBoolean("isE2ETest") ?: false;
        if (!isE2ETest) {
            RNBootSplash.init(this, R.style.BootTheme) // Initialize the splash screen
        }
        supportFragmentManager.fragmentFactory = RNScreensFragmentFactory()
        super.onCreate(savedInstanceState)
        WebView.setWebContentsDebuggingEnabled(false)
    }

    /**
     * Returns the name of the main component registered from JavaScript. This is used to schedule
     * rendering of the component.
     */
    override fun getMainComponentName(): String {
        return "Rainbow"
    }

    override fun onStart() {
        super.onStart()
    }

    override fun onBackPressed() {
        if (!RNBackHandlerPackage.sBlockBack) {
            super.onBackPressed()
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        reactInstanceManager.onConfigurationChanged(this, newConfig)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
    }

    override fun createReactActivityDelegate(): ReactActivityDelegate =
        object : ReactActivityDelegate(this, mainComponentName) {
            override fun createRootView(): ReactRootView =
                object : ReactRootView(this@MainActivity) {
                    override fun onChildStartedNativeGesture(childView: View?, event: MotionEvent) {
                        super.onChildStartedNativeGesture(childView, event)
                        RNGestureHandlerRootView.onNativeGestureStarted(childView, event)
                    }
                }
        }
}
