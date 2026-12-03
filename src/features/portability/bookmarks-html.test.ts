import { assertEquals } from "@std/assert";
import {
    decodeHtmlEntities,
    exportBookmarksHtml,
    MAX_BOOKMARK_NAME_LENGTH,
    MAX_BOOKMARK_URL_LENGTH,
    parseBookmarksHtml,
    validateAndNormalizeBookmarkUrl,
} from "./bookmarks-html.ts";

Deno.test("decodeHtmlEntities: decodes named, decimal, and hex entities in single pass", () => {
    assertEquals(
        decodeHtmlEntities("A &amp; B &lt;tag&gt; &quot;hi&quot; &#39;ok&#39;"),
        `A & B <tag> "hi" 'ok'`,
    );
    assertEquals(
        decodeHtmlEntities("&amp;lt;script&amp;gt;"),
        "&lt;script&gt;",
    );
    assertEquals(decodeHtmlEntities("&#x1F680; Launch"), "🚀 Launch");
});

Deno.test("validateAndNormalizeBookmarkUrl: accepts http/https and normalizes ports and root slash", () => {
    assertEquals(
        validateAndNormalizeBookmarkUrl("https://example.com:443"),
        "https://example.com/",
    );
    assertEquals(
        validateAndNormalizeBookmarkUrl(
            "http://example.com:80/docs?a=1&amp;b=2",
        ),
        "http://example.com/docs?a=1&b=2",
    );
    assertEquals(
        validateAndNormalizeBookmarkUrl("https://sub.example.org:8443/path"),
        "https://sub.example.org:8443/path",
    );
});

Deno.test("validateAndNormalizeBookmarkUrl: rejects dangerous protocols, credentials, metadata hosts, and oversized URLs", () => {
    const rejected = [
        "",
        "javascript:alert(1)",
        "JAVASCRIPT:void(0)",
        "data:text/html,<script>alert(1)</script>",
        "file:///etc/passwd",
        "vbscript:msgbox(1)",
        "chrome://settings",
        "about:blank",
        "ftp://example.com/file",
        "//example.com/no-scheme",
        "example.com",
        "https://user:pass@example.com/",
        "http://0.0.0.0:8080/",
        "http://169.254.169.254/latest/meta-data/",
        "http://metadata.google.internal/",
        "https://example.com/\nnewline",
        `https://example.com/${"a".repeat(MAX_BOOKMARK_URL_LENGTH)}`,
    ];
    for (const url of rejected) {
        assertEquals(
            validateAndNormalizeBookmarkUrl(url),
            null,
            `Expected rejection for: ${url}`,
        );
    }
});

Deno.test("parseBookmarksHtml: parses Chrome/Firefox Netscape HTML with top-level folders, nested folders, and root links", () => {
    const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1700000000" PERSONAL_TOOLBAR_FOLDER="true">开发工具</H3>
    <DL><p>
        <DT><A HREF="https://github.com" ADD_DATE="1700000001" ICON="data:image/png;base64,AAA">GitHub</A>
        <DT><H3 ADD_DATE="1700000002">子目录</H3>
        <DL><p>
            <DT><A HREF="https://deno.com/runtime">Deno &amp; Docs</A>
        </DL><p>
    </DL><p>
    <DT><H3>阅读</H3>
    <DL><p>
        <DT><A HREF="https://news.ycombinator.com">HN</A>
    </DL><p>
    <DT><A HREF="https://example.com">根目录链接</A>
</DL><p>`;

    const result = parseBookmarksHtml(html);
    assertEquals(result.invalidCount, 0);
    assertEquals(result.truncated, false);
    assertEquals(result.folders, ["开发工具", "阅读"]);
    assertEquals(result.items, [
        { name: "GitHub", url: "https://github.com/", folder: "开发工具" },
        {
            name: "Deno & Docs",
            url: "https://deno.com/runtime",
            folder: "开发工具",
        },
        {
            name: "HN",
            url: "https://news.ycombinator.com/",
            folder: "阅读",
        },
        { name: "根目录链接", url: "https://example.com/", folder: null },
    ]);
});

Deno.test("parseBookmarksHtml: strips XSS scripts, HTML tags in titles, and skips invalid protocols", () => {
    const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<script>const x = '<a href="https://evil.example">Evil</a>';</script>
<DL><p>
    <DT><H3><img src=x onerror=alert(1)>Safe Folder</H3>
    <DL><p>
        <DT><A HREF="javascript:alert(1)">XSS</A>
        <DT><A HREF="data:text/html,hi">Data</A>
        <DT><A HREF="https://valid.example"><b>Bold</b> Title</A>
        <DT><A HREF="https://no-title.example"></A>
    </DL><p>
</DL><p>`;

    const result = parseBookmarksHtml(html);
    assertEquals(result.invalidCount, 2);
    assertEquals(result.folders, ["Safe Folder"]);
    assertEquals(result.items, [
        {
            name: "Bold Title",
            url: "https://valid.example/",
            folder: "Safe Folder",
        },
        {
            name: "no-title.example",
            url: "https://no-title.example/",
            folder: "Safe Folder",
        },
    ]);
});

Deno.test("parseBookmarksHtml: truncates overly long titles and folder names to 80 chars", () => {
    const longFolder = "F".repeat(120);
    const longTitle = "T".repeat(120);
    const html =
        `<DL><p><DT><H3>${longFolder}</H3><DL><p><DT><A HREF="https://example.com">${longTitle}</A></DL><p></DL><p>`;
    const result = parseBookmarksHtml(html);
    assertEquals(result.items.length, 1);
    assertEquals(result.items[0].name.length, MAX_BOOKMARK_NAME_LENGTH);
    assertEquals(result.items[0].folder?.length, MAX_BOOKMARK_NAME_LENGTH);
});

Deno.test("exportBookmarksHtml: escapes HTML special chars and round-trips cleanly", () => {
    const html = exportBookmarksHtml(
        [{ id: "g1", name: `Dev & "Tools" <1>`, createdAt: 1700000000000 }],
        [
            {
                name: `GitHub <Home> & More`,
                url: "https://github.com/?a=1&b=2",
                groupId: "g1",
                createdAt: 1700000001000,
            },
            {
                name: "Root App",
                url: "https://example.com/",
                groupId: null,
            },
        ],
    );

    // Ensure no raw unescaped HTML tags from user content
    assertEquals(html.includes("<Home>"), false);
    assertEquals(html.includes("&lt;Home&gt;"), true);

    const parsed = parseBookmarksHtml(html);
    assertEquals(parsed.invalidCount, 0);
    assertEquals(parsed.items, [
        {
            name: "GitHub <Home> & More",
            url: "https://github.com/?a=1&b=2",
            folder: `Dev & "Tools" <1>`,
        },
        {
            name: "Root App",
            url: "https://example.com/",
            folder: null,
        },
    ]);
});
