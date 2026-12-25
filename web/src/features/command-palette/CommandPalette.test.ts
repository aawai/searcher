import { readFile } from "node:fs/promises";
import { test } from "vitest";
import { assertEquals, assertMatch, assertNotMatch } from "@std/assert";

const read = (file: string) =>
    readFile(new URL(file, import.meta.url), "utf8");

test("CommandPalette: disables View Transitions for window routes and keeps them for standalone routes", async () => {
    const src = await read("./CommandPalette.tsx");

    // Extract the production STANDALONE_ROUTE_RE literal verbatim to test it directly.
    const match = src.match(
        /const STANDALONE_ROUTE_RE =\s*\/(.+?)\/;/,
    );
    assertEquals(Boolean(match), true, "STANDALONE_ROUTE_RE must exist");
    const re = new RegExp(match![1]);

    for (
        const route of [
            "/",
            "/?view=notes",
            "/?view=apps",
            "/ask",
            "/ask/conv-1",
            "/settings",
            "/settings/appearance",
            "/settings/account",
            "/trash",
            "/administrator",
        ]
    ) {
        assertEquals(re.test(route), false, `window route: ${route}`);
    }

    for (
        const route of [
            "/admin",
            "/admin/users",
            "/login",
            "/login?next=/",
            "/register",
            "/share/token-123",
            "/account",
            "/account/security",
        ]
    ) {
        assertEquals(re.test(route), true, `standalone route: ${route}`);
    }

    // Window navigation branches must never hardcode viewTransition: true.
    assertNotMatch(src, /navigate\(routes\.home,\s*\{\s*viewTransition/);
    assertNotMatch(src, /navigate\(routes\.askConversation\([^)]*\),\s*\{/);
    assertNotMatch(src, /navigate\(target\.to,\s*\{\s*viewTransition:\s*true/);
    assertMatch(src, /shouldUseViewTransition\(target\.to\)/);
    assertEquals(
        (src.match(/viewTransition:\s*true/g) ?? []).length,
        1,
        "only the gated standalone route branch may pass viewTransition: true",
    );
});
