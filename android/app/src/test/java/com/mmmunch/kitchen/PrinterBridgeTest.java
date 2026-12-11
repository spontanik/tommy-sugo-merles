package com.mmmunch.kitchen;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.json.JSONObject;
import org.junit.Test;

import java.nio.file.Files;
import java.nio.file.Paths;

public class PrinterBridgeTest {
    @Test
    public void onlyLocalAddresses() {
        assertTrue(PrinterBridge.isLocal("192.168.8.27"));
        assertTrue(PrinterBridge.isLocal("10.0.0.5"));
        assertTrue(PrinterBridge.isLocal("172.16.1.1"));
        assertFalse(PrinterBridge.isLocal("172.32.1.1"));
        assertFalse(PrinterBridge.isLocal("8.8.8.8"));
        assertFalse(PrinterBridge.isLocal("192.168.8"));
        assertFalse(PrinterBridge.isLocal("192.168.8.300"));
        assertFalse(PrinterBridge.isLocal("printer.example.com"));
        assertFalse(PrinterBridge.isLocal(""));
    }

    @Test
    public void plainLetters() {
        assertEquals("2 x Schnitz - Merle's Peri-mayo", PrinterBridge.plain("2 × Schnitz · Merle’s Peri-mayo"));
        assertEquals("Cafe creme", PrinterBridge.plain("Café crème"));
        assertEquals("?", PrinterBridge.plain("🍕"));
    }

    @Test
    public void encodesATicket() throws Exception {
        byte[] b = PrinterBridge.encode(new JSONObject("{\"lines\":[{\"t\":\"#1022\",\"big\":true,\"bold\":true,\"center\":true}]}"));
        // Starts afresh, ends with feed-and-cut.
        assertArrayEquals(new byte[]{0x1b, '@'}, new byte[]{b[0], b[1]});
        assertArrayEquals(new byte[]{0x1d, 'V', 66, 4}, new byte[]{b[b.length - 4], b[b.length - 3], b[b.length - 2], b[b.length - 1]});
        // An optional real ticket, written out for sending to the printer by hand.
        String in = System.getenv("TICKET_IN"), out = System.getenv("TICKET_OUT");
        if (in != null && out != null) {
            byte[] bytes = PrinterBridge.encode(new JSONObject(new String(Files.readAllBytes(Paths.get(in)), "UTF-8")));
            Files.write(Paths.get(out), bytes);
        }
    }
}
