import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { copyTextToClipboard } from "./clipboard.ts";

test("copyTextToClipboard uses navigator.clipboard when available", async () => {
    const written: string[] = [];
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
            writeText: (text: string) => {
                written.push(text);
                return Promise.resolve();
            },
        },
    });
    try {
        assertEquals(await copyTextToClipboard("4096"), true);
        assertEquals(written, ["4096"]);
    } finally {
        if (original) {
            Object.defineProperty(navigator, "clipboard", original);
        } else {
            delete (navigator as { clipboard?: unknown }).clipboard;
        }
    }
});

test("copyTextToClipboard degrades cleanly when clipboard is unavailable or rejects", async () => {
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
            writeText: () => Promise.reject(new Error("denied")),
        },
    });
    try {
        assertEquals(await copyTextToClipboard("answer"), false);
    } finally {
        if (original) {
            Object.defineProperty(navigator, "clipboard", original);
        } else {
            delete (navigator as { clipboard?: unknown }).clipboard;
        }
    }

    Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: undefined,
    });
    try {
        assertEquals(await copyTextToClipboard("answer"), false);
    } finally {
        if (original) {
            Object.defineProperty(navigator, "clipboard", original);
        } else {
            delete (navigator as { clipboard?: unknown }).clipboard;
        }
    }
});
