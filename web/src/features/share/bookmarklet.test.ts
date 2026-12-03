import { assertEquals, assertNotEquals } from "@std/assert";
import {
    buildWebClipperBookmarklet,
    normalizeClipperOrigin,
} from "./bookmarklet.ts";
import { SHARE_QUOTE_MAX_LENGTH, sharedNote } from "./share-capture.ts";

interface MockExecutionResult {
    returnValue: unknown;
    openedUrl: string | null;
    openedTarget: string | null;
    openedFeatures: string | null;
}

function executeBookmarklet(
    bookmarklet: string,
    env: { title: string; href: string; selection?: string },
): MockExecutionResult {
    const code = bookmarklet.replace(/^javascript:/, "");
    let openedUrl: string | null = null;
    let openedTarget: string | null = null;
    let openedFeatures: string | null = null;

    const mockWindow = {
        getSelection: () => ({ toString: () => env.selection ?? "" }),
        open: (url: string, target: string, features: string) => {
            openedUrl = url;
            openedTarget = target;
            openedFeatures = features;
            return {};
        },
    };
    const mockDocument = { title: env.title };
    const mockLocation = { href: env.href };

    const fn = new Function(
        "window",
        "document",
        "location",
        `return (${code});`,
    );
    const returnValue = fn(mockWindow, mockDocument, mockLocation);
    return { returnValue, openedUrl, openedTarget, openedFeatures };
}

Deno.test("bookmarklet: normalizeClipperOrigin accepts http/https origins and strips paths", () => {
    assertEquals(
        normalizeClipperOrigin("https://searcher.example.com"),
        "https://searcher.example.com",
    );
    assertEquals(
        normalizeClipperOrigin(
            "http://localhost:5173/settings/shortcuts?a=1#h",
        ),
        "http://localhost:5173",
    );
    assertEquals(
        normalizeClipperOrigin("  https://notes.local:8443/  "),
        "https://notes.local:8443",
    );
});

Deno.test("bookmarklet: normalizeClipperOrigin rejects non-http(s), credentials, and malformed origins", () => {
    assertEquals(normalizeClipperOrigin(""), null);
    assertEquals(normalizeClipperOrigin("   "), null);
    assertEquals(normalizeClipperOrigin("javascript:alert(1)"), null);
    assertEquals(normalizeClipperOrigin("data:text/html,hi"), null);
    assertEquals(normalizeClipperOrigin("file:///tmp/index.html"), null);
    assertEquals(normalizeClipperOrigin("ftp://example.com"), null);
    assertEquals(normalizeClipperOrigin("https://user:pass@example.com"), null);
    assertEquals(normalizeClipperOrigin("not a url"), null);
});

Deno.test("bookmarklet: buildWebClipperBookmarklet returns null for invalid origins", () => {
    assertEquals(buildWebClipperBookmarklet("javascript:alert(1)"), null);
    assertEquals(buildWebClipperBookmarklet("file:///index.html"), null);
    assertEquals(buildWebClipperBookmarklet(""), null);
});

Deno.test("bookmarklet: generated script captures title, url, and selection safely", () => {
    const bookmarklet = buildWebClipperBookmarklet(
        "https://searcher.example.com",
    );
    assertNotEquals(bookmarklet, null);
    if (!bookmarklet) return;

    assertEquals(bookmarklet.startsWith("javascript:"), true);
    assertEquals(bookmarklet.includes("\n"), false);

    const res = executeBookmarklet(bookmarklet, {
        title: '设计系统 & 笔记 "测试"',
        href: "https://docs.example.org/page?a=1&b=2#sec",
        selection: "  第一段摘录\n第二段摘录  ",
    });

    assertEquals(res.returnValue, undefined);
    assertEquals(res.openedTarget, "_blank");
    assertEquals(res.openedFeatures, "noopener,noreferrer");
    assertNotEquals(res.openedUrl, null);
    if (!res.openedUrl) return;

    const parsed = new URL(res.openedUrl);
    assertEquals(parsed.origin, "https://searcher.example.com");
    assertEquals(parsed.pathname, "/share");
    assertEquals(
        sharedNote(parsed.searchParams),
        {
            title: '设计系统 & 笔记 "测试"',
            body:
                "https://docs.example.org/page?a=1&b=2#sec\n\n> 第一段摘录\n> 第二段摘录",
        },
    );
});

Deno.test("bookmarklet: omits quote when selection is empty and truncates overlong selection", () => {
    const bookmarklet = buildWebClipperBookmarklet("http://127.0.0.1:34567");
    assertNotEquals(bookmarklet, null);
    if (!bookmarklet) return;

    const emptyRes = executeBookmarklet(bookmarklet, {
        title: "No Selection",
        href: "https://example.com/no-sel",
        selection: "   ",
    });
    assertNotEquals(emptyRes.openedUrl, null);
    if (!emptyRes.openedUrl) return;
    const emptyParsed = new URL(emptyRes.openedUrl);
    assertEquals(emptyParsed.searchParams.has("quote"), false);
    assertEquals(
        sharedNote(emptyParsed.searchParams),
        {
            title: "No Selection",
            body: "https://example.com/no-sel",
        },
    );

    const longRes = executeBookmarklet(bookmarklet, {
        title: "Long",
        href: "https://example.com/long",
        selection: "x".repeat(SHARE_QUOTE_MAX_LENGTH + 500),
    });
    assertNotEquals(longRes.openedUrl, null);
    if (!longRes.openedUrl) return;
    const longParsed = new URL(longRes.openedUrl);
    assertEquals(
        longParsed.searchParams.get("quote")?.length,
        SHARE_QUOTE_MAX_LENGTH,
    );
});
