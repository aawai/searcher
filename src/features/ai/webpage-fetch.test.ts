import { test, vi, expect } from "vitest";
import { assertEquals, assertRejects } from "@std/assert";
import {
    extractReadableTextFromHtml,
    fetchWebpage,
    validateWebpageUrl,
    WEBPAGE_FETCH_MAX_CHARS,
} from "./webpage-fetch.ts";

function fetchWith(
    url: string,
    fetchFn: typeof fetch,
    timeoutMs?: number,
) {
    return fetchWebpage(url, { allowDnsLookup: false, fetchFn, timeoutMs });
}

test("webpage-fetch: validateWebpageUrl rejects invalid schemes, credentials, and SSRF targets", async () => {
    const blockedUrls = [
        "not-a-url",
        "file:///etc/passwd",
        "ftp://example.com/file.txt",
        "javascript:alert(1)",
        "https://user:pass@example.com/secret",
        "http://127.0.0.1/admin",
        "http://localhost:34567/api/auth/me",
        "http://sub.localhost/test",
        "http://10.0.0.1/internal",
        "http://172.16.0.1/internal",
        "http://192.168.1.1/router",
        "http://169.254.169.254/latest/meta-data/",
        "http://metadata.google.internal/computeMetadata/v1/",
        "http://[::1]:8080/",
        "http://[fe80::1]/",
        "http://[fc00::1]/",
        "http://[::ffff:127.0.0.1]/",
        "http://[::ffff:169.254.169.254]/",
        "http://2130706433/",
    ];
    for (const url of blockedUrls) {
        await assertRejects(
            () => validateWebpageUrl(url, { allowDnsLookup: false }),
            Error,
            undefined,
            `Expected ${url} to be rejected`,
        );
    }

    const allowed = await validateWebpageUrl("https://93.184.216.34/docs", {
        allowDnsLookup: false,
    });
    assertEquals(allowed.hostname, "93.184.216.34");
});

test("webpage-fetch: extractReadableTextFromHtml strips script/style/svg/comments and decodes entities", () => {
    const html = `
        <!doctype html>
        <html>
          <head>
            <title>  Searcher &amp; AI &#8212; Docs  </title>
            <style>body { color: red; }</style>
            <script>console.log("secret script");</script>
          </head>
          <body>
            <!-- hidden comment -->
            <article>
              <h1>Welcome &lt;User&gt;</h1>
              <p>First paragraph with &nbsp; spaces.</p>
              <svg><text>svg noise</text></svg>
              <noscript>enable js</noscript>
              <p>Second paragraph.</p>
            </article>
            <script>window.__DATA__ = 123;</script>
          </body>
        </html>
    `;

    const extracted = extractReadableTextFromHtml(html);
    assertEquals(extracted.title, "Searcher & AI — Docs");
    for (
        const noise of [
            "secret script",
            "color: red",
            "hidden comment",
            "svg noise",
            "enable js",
            "window.__DATA__",
        ]
    ) {
        assertEquals(extracted.text.includes(noise), false);
    }
    assertEquals(
        extracted.text,
        "Welcome <User>\n\nFirst paragraph with spaces.\n\nSecond paragraph.",
    );
});

test("webpage-fetch: validates redirects per hop and blocks SSRF redirect targets", async () => {
    const ssrfRedirectFetch: typeof fetch = () =>
        Promise.resolve(
            new Response(null, {
                status: 302,
                headers: {
                    location: "http://169.254.169.254/latest/meta-data/",
                },
            }),
        );
    await assertRejects(
        () => fetchWith("https://example.com/start", ssrfRedirectFetch),
        Error,
        "禁止访问私有或保留 IP 范围",
    );

    let calls = 0;
    const safeRedirectFetch: typeof fetch = (input) => {
        calls++;
        if (String(input) === "https://example.com/old") {
            return Promise.resolve(
                new Response(null, {
                    status: 301,
                    headers: { location: "/new" },
                }),
            );
        }
        return Promise.resolve(
            new Response(
                "<html><head><title>New Page</title></head><body><p>Hello world</p></body></html>",
                { headers: { "content-type": "text/html; charset=utf-8" } },
            ),
        );
    };

    const page = await fetchWith("https://example.com/old", safeRedirectFetch);
    assertEquals(calls, 2);
    assertEquals(page.url, "https://example.com/new");
    assertEquals(page.title, "New Page");
    assertEquals(page.content, "Hello world");
    assertEquals(page.truncated, false);
});

test("webpage-fetch: enforces 1 MiB response size limit and 6000 char text truncation", async () => {
    const oversizeHeaderFetch: typeof fetch = () =>
        Promise.resolve(
            new Response("ok", {
                headers: {
                    "content-type": "text/html",
                    "content-length": String(1024 * 1024 + 1),
                },
            }),
        );
    await assertRejects(
        () => fetchWith("https://example.com/huge-header", oversizeHeaderFetch),
        Error,
        "1 MiB",
    );

    const oversizeStreamFetch: typeof fetch = () => {
        const chunk = new Uint8Array(64 * 1024).fill(65);
        let sent = 0;
        const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
                if (sent >= 20) controller.close();
                else {
                    sent++;
                    controller.enqueue(chunk);
                }
            },
        });
        return Promise.resolve(
            new Response(stream, { headers: { "content-type": "text/plain" } }),
        );
    };
    await assertRejects(
        () => fetchWith("https://example.com/huge-stream", oversizeStreamFetch),
        Error,
        "1 MiB",
    );

    const longFetch: typeof fetch = () =>
        Promise.resolve(
            new Response(`<p>${"a".repeat(8_500)}</p>`, {
                headers: { "content-type": "text/html" },
            }),
        );
    const truncatedPage = await fetchWith(
        "https://example.com/long",
        longFetch,
    );
    assertEquals(truncatedPage.charCount, 8_500);
    assertEquals(truncatedPage.content.length, WEBPAGE_FETCH_MAX_CHARS);
    assertEquals(truncatedPage.truncated, true);
});

test("webpage-fetch: dispatch waits preserve only the remaining network time", async () => {
    vi.useFakeTimers();
    try {
        const page = fetchWebpage("https://example.com/slow", {
            allowDnsLookup: false,
            timeoutMs: 1000,
            async fetchFn(_input, { signal }, suspendTimer) {
                await vi.advanceTimersByTimeAsync(600);
                await suspendTimer(async () => {
                    await vi.advanceTimersByTimeAsync(2000);
                });
                await vi.advanceTimersByTimeAsync(399);
                expect(signal?.aborted).toBe(false);
                await vi.advanceTimersByTimeAsync(1);
                signal?.throwIfAborted();
                return new Response("unexpected success");
            },
        });
        await expect(page).rejects.toThrow("超时");
    } finally {
        vi.useRealTimers();
    }
});

test("webpage-fetch: aborts on timeout and rejects binary content types", async () => {
    const slowFetch: typeof fetch = (_input, init) =>
        new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
                reject(new DOMException("Aborted", "AbortError"));
            });
        });
    await assertRejects(
        () => fetchWith("https://example.com/slow", slowFetch, 30),
        Error,
        "超时",
    );

    const pdfFetch: typeof fetch = () =>
        Promise.resolve(
            new Response("%PDF-1.7", {
                headers: { "content-type": "application/pdf" },
            }),
        );
    await assertRejects(
        () => fetchWith("https://example.com/doc.pdf", pdfFetch),
        Error,
        "不支持读取",
    );
});
