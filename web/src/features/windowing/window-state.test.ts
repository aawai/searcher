import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type { Location } from "react-router-dom";
import {
    type PendingWindowAction,
    resolveWindowLocation,
    stateForLocation,
    windowForLocation,
    type WindowState,
} from "./window-state.ts";

function at(path: string, key = path): Location {
    const url = new URL(path, "https://searcher.test");
    return {
        pathname: url.pathname,
        search: url.search,
        hash: url.hash,
        state: null,
        key,
    };
}

const EMPTY: WindowState = { windows: [], activeId: null };
const open = (state: WindowState, path: string) =>
    stateForLocation(state, at(path), null);
const summary = (state: WindowState) => ({
    active: state.activeId,
    windows: state.windows.map((w) => [w.id, w.status]),
});

test("windowForLocation maps each address to at most one window", () => {
    for (
        const [path, id] of [
            ["/?view=apps", "apps"],
            ["/?view=notes", "notes"],
            ["/settings/appearance", "settings"],
            ["/account", "settings"],
            ["/trash", "trash"],
            ["/", null],
            ["/?view=unknown", null],
            ["/ask", "ai"],
            ["/ask/abc", "ai"],
            ["/ask/abc/extra", null],
        ] as const
    ) {
        assertEquals(windowForLocation(at(path)), id, path);
    }
});

test("window stacking, desktop minimize, AI window address retention, MRU order, and independent pages", () => {
    assertEquals(summary(open(open(EMPTY, "/?view=apps"), "/?view=notes")), {
        active: "notes",
        windows: [["apps", "visible"], ["notes", "visible"]],
    });

    const two = open(open(EMPTY, "/trash"), "/?view=notes");
    assertEquals(summary(open(two, "/")), {
        active: null,
        windows: [["trash", "minimized"], ["notes", "minimized"]],
    });

    const withAi = open(two, "/ask/abc");
    assertEquals(summary(withAi), {
        active: "ai",
        windows: [["trash", "visible"], ["notes", "visible"], [
            "ai",
            "visible",
        ]],
    });
    assertEquals(summary(open(withAi, "/trash")), {
        active: "trash",
        windows: [["notes", "visible"], ["ai", "visible"], [
            "trash",
            "visible",
        ]],
    });

    let aiAddr = open(
        open(open(EMPTY, "/ask/one"), "/settings/appearance"),
        "/ask/two",
    );
    assertEquals(
        aiAddr.windows.find((w) => w.id === "ai")?.location.pathname,
        "/ask/two",
    );
    aiAddr = open(aiAddr, "/trash");
    assertEquals(
        aiAddr.windows.find((w) => w.id === "ai")?.location.pathname,
        "/ask/two",
    );

    assertEquals(summary(open(open(EMPTY, "/?view=notes"), "/login")), {
        active: null,
        windows: [["notes", "visible"]],
    });

    const mru = open(
        open(open(EMPTY, "/settings/search"), "/trash"),
        "/settings/appearance",
    );
    assertEquals(mru.windows.map((w) => w.id), ["trash", "settings"]);
    assertEquals(mru.windows[1].location.pathname, "/settings/appearance");
});

test("pending minimize/close and closing window location retention", () => {
    const state = open(open(EMPTY, "/trash"), "/?view=notes");
    const reached = (
        kind: PendingWindowAction["kind"],
        path: string,
        key: string,
    ) => summary(
        stateForLocation(state, at(path, key), {
            kind,
            id: "notes",
            target: "/trash",
            sourceKey: "notes-key",
        }),
    );

    assertEquals(reached("minimize", "/trash", "other"), {
        active: "trash",
        windows: [["notes", "minimized"], ["trash", "visible"]],
    });
    assertEquals(reached("close", "/trash", "other"), {
        active: "trash",
        windows: [["trash", "visible"]],
    });
    assertEquals(reached("close", "/trash", "notes-key").windows.length, 2);
    assertEquals(
        reached("close", "/settings/search", "other").windows.map(([id]) => id),
        ["trash", "notes", "settings"],
    );

    const appearance = at("/settings/appearance");
    const home = at("/");
    const trash = at("/trash");
    const aiSettings = at("/settings/ai");
    assertEquals(resolveWindowLocation(undefined, undefined, home), home);
    assertEquals(
        resolveWindowLocation({ location: appearance }, undefined, home),
        appearance,
    );
    assertEquals(
        resolveWindowLocation(undefined, appearance, home),
        appearance,
    );
    assertEquals(
        resolveWindowLocation(undefined, appearance, trash),
        appearance,
    );
    assertEquals(
        resolveWindowLocation({ location: aiSettings }, appearance, home),
        aiSettings,
    );
});

test("guest windowForLocation and stateForLocation only expose settings without minimizing", () => {
    for (
        const [path, id] of [
            ["/settings", "settings"],
            ["/settings/search", "settings"],
            ["/settings/appearance", "settings"],
            ["/settings/ai", "settings"],
            ["/settings/data", "settings"],
            ["/settings/shortcuts", "settings"],
            ["/", null],
            ["/?view=apps", null],
            ["/?view=notes", null],
            ["/account", null],
            ["/ask", null],
            ["/ask/abc", null],
            ["/trash", null],
            ["/settings/unknown", null],
        ] as const
    ) {
        assertEquals(windowForLocation(at(path), false), id, path);
    }

    const opened = stateForLocation(
        EMPTY,
        at("/settings/appearance"),
        null,
        false,
    );
    assertEquals(summary(opened), {
        active: "settings",
        windows: [["settings", "visible"]],
    });

    assertEquals(
        summary(stateForLocation(opened, at("/"), null, false)),
        { active: null, windows: [] },
    );
    assertEquals(
        summary(stateForLocation(opened, at("/login"), null, false)),
        { active: null, windows: [] },
    );
    assertEquals(
        summary(stateForLocation(opened, at("/account"), null, false)),
        { active: null, windows: [] },
    );
});
