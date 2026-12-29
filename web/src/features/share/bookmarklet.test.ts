import { test } from "vitest";
import { assertEquals, assertExists } from "@std/assert";
import {
    buildWebClipperBookmarklet,
    normalizeClipperOrigin,
} from "./bookmarklet.ts";
import { SHARE_QUOTE_MAX_LENGTH, sharedNote } from "./share-capture.ts";

function executeBookmarklet(
    bookmarklet: string,
    env: { title: string; href: string; selection?: string },
) {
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
    const fn = new Function(
        "window",
        "document",
        "location",
        `return (${code});`,
    );
    const returnValue = fn(mockWindow, { title: env.title }, {
        href: env.href,
    });
    return { returnValue, openedUrl, openedTarget, openedFeatures };
}

test("bookmarklet: normalizeClipperOrigin & buildWebClipperBookmarklet validate origins", () => {
    for (
        const [raw, expected] of [
            ["https://searcher.example.com", "https://searcher.example.com"],
            [
                "http://localhost:5173/settings/shortcuts?a=1#h",
                "http://localhost:5173",
            ],
            ["  https://notes.local:8443/  ", "https://notes.local:8443"],
            ["", null],
            ["   ", null],
            ["javascript:alert(1)", null],
            ["data:text/html,hi", null],
            ["file:///tmp/index.html", null],
            ["ftp://example.com", null],
            ["https://user:pass@example.com", null],
            ["not a url", null],
        ] as const
    ) {
        assertEquals(normalizeClipperOrigin(raw), expected);
    }

    for (const bad of ["javascript:alert(1)", "file:///index.html", ""]) {
        assertEquals(buildWebClipperBookmarklet(bad), null);
    }
});

test("bookmarklet: generated script captures title/url/selection, omits empty quote, and truncates long selection", () => {
    const bookmarklet = buildWebClipperBookmarklet(
        "https://searcher.example.com",
    );
    assertExists(bookmarklet);
    assertEquals(bookmarklet.startsWith("javascript:"), true);
    assertEquals(bookmarklet.includes("\n"), false);

    const res = executeBookmarklet(bookmarklet, {
        title: '设计系统 & 笔记 "测试"',
        href: "https://docs.example.org/page?a=1&b=2#sec",
        selection: "  第一段摘录\n第二段摘录  ",
    });
    assertEquals(
        [res.returnValue, res.openedTarget, res.openedFeatures],
        [undefined, "_blank", "noopener,noreferrer"],
    );
    assertExists(res.openedUrl);
    const parsed = new URL(res.openedUrl);
    assertEquals([parsed.origin, parsed.pathname], [
        "https://searcher.example.com",
        "/share",
    ]);
    assertEquals(sharedNote(parsed.searchParams), {
        title: '设计系统 & 笔记 "测试"',
        body:
            "https://docs.example.org/page?a=1&b=2#sec\n\n> 第一段摘录\n> 第二段摘录",
    });

    const append = buildWebClipperBookmarklet(
        "https://searcher.example.com",
        true,
    );
    assertExists(append);
    const clip = executeBookmarklet(append, {
        title: "摘录",
        href: "https://docs.example.org/",
        selection: "原话",
    });
    assertExists(clip.openedUrl);
    assertEquals(sharedNote(new URL(clip.openedUrl).searchParams), {
        append: true,
        title: "摘录",
        body: "https://docs.example.org/\n\n> 原话",
    });

    const local = buildWebClipperBookmarklet("http://127.0.0.1:34567");
    assertExists(local);

    const emptyRes = executeBookmarklet(local, {
        title: "No Selection",
        href: "https://example.com/no-sel",
        selection: "   ",
    });
    assertExists(emptyRes.openedUrl);
    const emptyParsed = new URL(emptyRes.openedUrl);
    assertEquals(emptyParsed.searchParams.has("quote"), false);
    assertEquals(sharedNote(emptyParsed.searchParams), {
        title: "No Selection",
        body: "https://example.com/no-sel",
    });

    const longRes = executeBookmarklet(local, {
        title: "Long",
        href: "https://example.com/long",
        selection: "x".repeat(SHARE_QUOTE_MAX_LENGTH + 500),
    });
    assertExists(longRes.openedUrl);
    assertEquals(
        new URL(longRes.openedUrl).searchParams.get("quote")?.length,
        SHARE_QUOTE_MAX_LENGTH,
    );
});
