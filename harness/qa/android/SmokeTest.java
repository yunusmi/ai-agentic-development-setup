package com.example.app;

import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.content.Intent;
import android.os.Environment;

import androidx.test.core.app.ApplicationProvider;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.uiautomator.By;
import androidx.test.uiautomator.UiDevice;
import androidx.test.uiautomator.Until;

import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.File;

/**
 * UIAutomator smoke: launch the app, wait for the main screen, take a screenshot, rotate.
 * Adopt: set PACKAGE and MAIN_RES_ID (resource id of a view on the main screen). Place in src/androidTest/java/.
 * Dependencies (androidTestImplementation): androidx.test.ext:junit, androidx.test:runner, androidx.test.uiautomator:uiautomator.
 */
@RunWith(AndroidJUnit4.class)
public class SmokeTest {
    private static final String PACKAGE = "com.example.app";
    private static final String MAIN_RES_ID = PACKAGE + ":id/main_screen";
    private static final long TIMEOUT_MS = 15_000;

    private UiDevice device;

    @Before
    public void setUp() {
        device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation());
        device.pressHome();
        Context context = ApplicationProvider.getApplicationContext();
        Intent intent = context.getPackageManager().getLaunchIntentForPackage(PACKAGE);
        assertNotNull("launch intent for " + PACKAGE, intent);
        intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK | Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(intent);
        assertTrue("app did not come to foreground", device.wait(Until.hasObject(By.pkg(PACKAGE).depth(0)), TIMEOUT_MS));
    }

    @Test
    public void mainScreenIsShown() throws Exception {
        assertTrue("main screen not visible", device.wait(Until.hasObject(By.res(MAIN_RES_ID)), TIMEOUT_MS));
        screenshot("main-portrait");
    }

    @Test
    public void rotationKeepsMainScreen() throws Exception {
        try {
            device.setOrientationLeft();
            assertTrue("main screen lost after rotation", device.wait(Until.hasObject(By.res(MAIN_RES_ID)), TIMEOUT_MS));
            screenshot("main-landscape");
        } finally {
            device.setOrientationNatural();
            device.unfreezeRotation();
        }
    }

    private void screenshot(String name) throws Exception {
        File dir = new File(ApplicationProvider.getApplicationContext().getExternalFilesDir(Environment.DIRECTORY_PICTURES), "qa");
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        File file = new File(dir, name + ".png");
        assertTrue("screenshot failed", device.takeScreenshot(file));
    }
}
