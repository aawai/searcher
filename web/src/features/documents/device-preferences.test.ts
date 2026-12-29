import { readFile } from "node:fs/promises";
import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    type DevicePreferenceStorage,
    effectivePaneWidth,
    OUTLINE_WIDTH,
    readDevicePreferences,
    readReadingPreferences,
    writeReadingPreferences,
    readOutlineWidth,
    readSidebarCollapsed,
    readSidebarWidth,
    resolveToolbarCollapsed,
    SIDEBAR_WIDTH,
    writeOutlineOpen,
    writeOutlineWidth,
    writeSidebarCollapsed,
    writeSidebarWidth,
    writeToolbarCollapsed,
} from "./device-preferences.ts";

function memoryStorage(): DevicePreferenceStorage {
    const values = new Map<string, string>();
    return {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => {
            values.set(key, value);
        },
    };
}

test("阅读字号和宽度仅在同一设备、账户复用，存储不可用时恢复标准", () => {
    const device = memoryStorage();
    const settings = { font: "large", width: "small" } as const;
    const defaults = { font: "normal", width: "normal" };
    writeReadingPreferences(device, "alice", settings);
    assertEquals(readReadingPreferences(device, "alice"), settings);
    assertEquals(readReadingPreferences(device, "bob"), defaults);
    assertEquals(readReadingPreferences(memoryStorage(), "alice"), defaults);
    assertEquals(readReadingPreferences(null, "alice"), defaults);
});

const DEFAULT_PREFS = { toolbarCollapsed: null, outlineOpen: false };

test("device preferences: unset toolbar follows width and pointer; outline defaults closed", () => {
    const prefs = readDevicePreferences(memoryStorage(), "alice");
    assertEquals(prefs, DEFAULT_PREFS);
    const cases: ReadonlyArray<[number, boolean, boolean]> = [
        [767, false, true],
        [768, false, false],
        [1440, true, true],
    ];
    for (const [width, coarse, expected] of cases) {
        assertEquals(
            resolveToolbarCollapsed(prefs.toolbarCollapsed, width, coarse),
            expected,
        );
    }
});

test("device preferences: explicit toolbar choice overrides device defaults", () => {
    const storage = memoryStorage();
    const cases: ReadonlyArray<[boolean, number, boolean]> = [
        [false, 390, true],
        [true, 1440, false],
    ];
    for (const [choice, width, coarse] of cases) {
        writeToolbarCollapsed(storage, "alice", choice);
        assertEquals(
            resolveToolbarCollapsed(
                readDevicePreferences(storage, "alice").toolbarCollapsed,
                width,
                coarse,
            ),
            choice,
        );
    }
});

test("device preferences: choices persist independently per account and device", () => {
    const device = memoryStorage();
    const otherDevice = memoryStorage();
    writeToolbarCollapsed(device, "alice", true);
    writeOutlineOpen(device, "alice", true);
    writeToolbarCollapsed(device, "bob", false);
    assertEquals(readDevicePreferences(device, "alice"), {
        toolbarCollapsed: true,
        outlineOpen: true,
    });
    assertEquals(readDevicePreferences(device, "bob"), {
        toolbarCollapsed: false,
        outlineOpen: false,
    });
    assertEquals(readDevicePreferences(otherDevice, "alice"), DEFAULT_PREFS);
    writeOutlineOpen(device, "alice", false);
    assertEquals(readDevicePreferences(device, "alice"), {
        toolbarCollapsed: true,
        outlineOpen: false,
    });
});

test("sidebar preference defaults open and is isolated by account and device", () => {
    const device = memoryStorage();
    const otherDevice = memoryStorage();
    assertEquals(readSidebarCollapsed(device, "alice"), false);
    writeSidebarCollapsed(device, "alice", true);
    assertEquals(readSidebarCollapsed(device, "alice"), true);
    assertEquals(readSidebarCollapsed(device, "bob"), false);
    assertEquals(readSidebarCollapsed(otherDevice, "alice"), false);
    writeSidebarCollapsed(device, "alice", false);
    assertEquals(readSidebarCollapsed(device, "alice"), false);
    assertEquals(readSidebarCollapsed(null, "alice"), false);
});

test("device preferences: invalid values and unavailable storage use defaults", () => {
    const throwWrite = () => {
        throw new Error("unavailable");
    };
    const invalidStorage: DevicePreferenceStorage = {
        getItem: () => "invalid",
        setItem: throwWrite,
    };
    const unavailable: DevicePreferenceStorage = {
        getItem: throwWrite,
        setItem: throwWrite,
    };
    for (const s of [invalidStorage, unavailable, null]) {
        assertEquals(readDevicePreferences(s, "alice"), DEFAULT_PREFS);
    }
    writeToolbarCollapsed(invalidStorage, "alice", true);
    writeOutlineOpen(invalidStorage, "alice", true);
});

test("pane widths persist per account and device and clamp invalid bounds", () => {
    const storage = memoryStorage();
    const other = memoryStorage();
    assertEquals(readSidebarWidth(storage, "alice"), 240);
    assertEquals(readOutlineWidth(storage, "alice"), 260);
    writeSidebarWidth(storage, "alice", 500);
    writeOutlineWidth(storage, "alice", 100);
    assertEquals(readSidebarWidth(storage, "alice"), 400);
    assertEquals(readOutlineWidth(storage, "alice"), 180);
    assertEquals(readSidebarWidth(storage, "bob"), 240);
    assertEquals(readOutlineWidth(other, "alice"), 260);
    storage.setItem("document:device:alice:sidebarWidth", "NaN");
    assertEquals(readSidebarWidth(storage, "alice"), 240);
    storage.setItem("document:device:alice:outlineWidth", "999");
    assertEquals(readOutlineWidth(storage, "alice"), 400);
    assertEquals(readSidebarWidth(null, "alice"), 240);
});

test("effective pane width respects available space without changing the saved width", () => {
    const cases = [
        [400, 0, 718, SIDEBAR_WIDTH, 400],
        [400, 1118, 718, SIDEBAR_WIDTH, 400],
        [400, 958, 718, SIDEBAR_WIDTH, 240],
        [400, 898, 718, SIDEBAR_WIDTH, 180],
        [400, 800, 718, SIDEBAR_WIDTH, 180],
        [260, 900, 640, OUTLINE_WIDTH, 260],
        [260, 819, 640, OUTLINE_WIDTH, 180],
        [260, 1200, 640, OUTLINE_WIDTH, 260],
    ] as const;
    for (const [saved, avail, minMain, bounds, expected] of cases) {
        assertEquals(
            effectivePaneWidth(saved, avail, minMain, bounds),
            expected,
        );
    }
});

test("pane width constants mirror design tokens", async () => {
    const css = await readFile(
        new URL("../../design-system/tokens.css", import.meta.url), "utf8");
    const tokens = [
        ["notes-sidebar-width", SIDEBAR_WIDTH.default],
        ["notes-sidebar-width-min", SIDEBAR_WIDTH.min],
        ["notes-sidebar-width-max", SIDEBAR_WIDTH.max],
        ["document-outline-width", OUTLINE_WIDTH.default],
        ["document-outline-width-min", OUTLINE_WIDTH.min],
        ["document-outline-width-max", OUTLINE_WIDTH.max],
    ] as const;
    for (const [name, value] of tokens) {
        assertEquals(css.includes(`--${name}: ${value}px;`), true);
    }
});
