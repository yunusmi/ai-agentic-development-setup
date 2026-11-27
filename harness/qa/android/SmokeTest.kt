package com.example.app

import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

// Kotlin variant of SmokeTest.java: use ONE of them. Adopt PACKAGE and MAIN_RES_ID.
@RunWith(AndroidJUnit4::class)
class SmokeTest {
    private lateinit var device: UiDevice

    @Before
    fun setUp() {
        device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
        device.pressHome()
        val context = ApplicationProvider.getApplicationContext<android.content.Context>()
        val intent: Intent? = context.packageManager.getLaunchIntentForPackage(PACKAGE)
        assertNotNull("launch intent for $PACKAGE", intent)
        intent!!.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK or Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
        assertTrue("app did not come to foreground", device.wait(Until.hasObject(By.pkg(PACKAGE).depth(0)), TIMEOUT_MS))
    }

    @Test
    fun mainScreenIsShown() {
        assertTrue("main screen not visible", device.wait(Until.hasObject(By.res(MAIN_RES_ID)), TIMEOUT_MS))
        screenshot("main-portrait")
    }

    @Test
    fun rotationKeepsMainScreen() {
        try {
            device.setOrientationLeft()
            assertTrue("main screen lost after rotation", device.wait(Until.hasObject(By.res(MAIN_RES_ID)), TIMEOUT_MS))
            screenshot("main-landscape")
        } finally {
            device.setOrientationNatural()
            device.unfreezeRotation()
        }
    }

    private fun screenshot(name: String) {
        val context = ApplicationProvider.getApplicationContext<android.content.Context>()
        val dir = File(context.getExternalFilesDir(android.os.Environment.DIRECTORY_PICTURES), "qa").apply { mkdirs() }
        assertTrue("screenshot failed", device.takeScreenshot(File(dir, "$name.png")))
    }

    companion object {
        private const val PACKAGE = "com.example.app"
        private const val MAIN_RES_ID = "$PACKAGE:id/main_screen"
        private const val TIMEOUT_MS = 15_000L
    }
}
