package com.calender.app;

import static org.junit.Assert.*;
import org.junit.Test;

public class CalenderSyncPluginTest {
    @Test public void acceptsEncodedFolderAndDeviceFile() throws Exception {
        assertEquals("CalenderSync/device-123.json", CalenderSyncPlugin.checkedPath("CalenderSync/device-123.json"));
        assertEquals("%E6%97%A5%E5%8E%86/", CalenderSyncPlugin.checkedPath("%E6%97%A5%E5%8E%86/"));
    }
    @Test public void rejectsTraversalAbsoluteUrlsAndEncodedSeparators() {
        for (String path : new String[] { "../a", "%2e%2e/a", "/dav/a", "https://example.com/a", "a%2fb", "a%5cb", "a%252fb", "a?token=x", "a#fragment", "a\r\nb" }) {
            assertThrows(Exception.class, () -> CalenderSyncPlugin.checkedPath(path));
        }
    }
}
