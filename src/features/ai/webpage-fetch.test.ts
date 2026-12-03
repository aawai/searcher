import { assertEquals, assertRejects } from "@std/assert";
import {
    extractReadableTextFromHtml,
    fetchWebpage,
    validateWebpageUrl,
    WEBPAGE_FETCH_MAX_CHARS,
} from "./webpage-fetch.ts";

Deno.test("webpage-fetch: validateWebpageUrl rejects non-http(s), credentials, and invalid URLs", async () => {
    const invalidUrls = [
        "not-a-url",
        "file:///etc/passwd",
        "ftp://example.com/file.txt",
        "javascript:alert(1)",
        "https://user:pass@example.com/secret",
    ];
    for (const url of invalidUrls) {
        await assertRejects(
            () => validateWebpageUrl(url, { allowDnsLookup: false }),
        );
    }
});

Deno.test("webpage-fetch: validateWebpageUrl blocks loopback, private, link-local, metadata, and IPv6-mapped SSRF targets", async () => {
    const blockedUrls = [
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

Deno.test("webpage-fetch: extractReadableTextFromHtml strips script/style/svg/comments and decodes entities", () => {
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
    assertEquals(extracted.text.includes("secret script"), false);
    assertEquals(extracted.text.includes("color: red"), false);
    assertEquals(extracted.text.includes("hidden comment"), false);
    assertEquals(extracted.text.includes("svg noise"), false);
    assertEquals(extracted.text.includes("enable js"), false);
    assertEquals(extracted.text.includes("window.__DATA__"), false);
    assertEquals(
        extracted.text,
        "Welcome <User>\n\nFirst paragraph with spaces.\n\nSecond paragraph.",
    );
});

Deno.test("webpage-fetch: validates redirects per hop and blocks SSRF redirect targets", async () => {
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
        () =>
            fetchWebpage("https://example.com/start", {
                allowDnsLookup: false,
                fetchFn: ssrfRedirectFetch,
            }),
        Error,
        "禁止访问私有或保留 IP 范围",
    );

    let calls = 0;
    const safeRedirectFetch: typeof fetch = (input) => {
        calls++;
        const url = String(input);
        if (url === "https://example.com/old") {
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
                {
                    status: 200,
                    headers: { "content-type": "text/html; charset=utf-8" },
                },
            ),
        );
    };

    const page = await fetchWebpage("https://example.com/old", {
        allowDnsLookup: false,
        fetchFn: safeRedirectFetch,
    });
    assertEquals(calls, 2);
    assertEquals(page.url, "https://example.com/new");
    assertEquals(page.title, "New Page");
    assertEquals(page.content, "Hello world");
    assertEquals(page.truncated, false);
});

Deno.test("webpage-fetch: enforces 1 MiB response size limit and 6000 char text truncation", async () => {
    const oversizeHeaderFetch: typeof fetch = () =>
        Promise.resolve(
            new Response("ok", {
                status: 200,
                headers: {
                    "content-type": "text/html",
                    "content-length": String(1024 * 1024 + 1),
                },
            }),
        );

    await assertRejects(
        () =>
            fetchWebpage("https://example.com/huge-header", {
                allowDnsLookup: false,
                fetchFn: oversizeHeaderFetch,
            }),
        Error,
        "1 MiB",
    );

    const oversizeStreamFetch: typeof fetch = () => {
        const chunk = new Uint8Array(64 * 1024).fill(65);
        let sent = 0;
        const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
                if (sent >= 20) {
                    controller.close();
                    return;
                }
                sent++;
                controller.enqueue(chunk);
            },
        });
        return Promise.resolve(
            new Response(stream, {
                status: 200,
                headers: { "content-type": "text/plain" },
            }),
        );
    };

    await assertRejects(
        () =>
            fetchWebpage("https://example.com/huge-stream", {
                allowDnsLookup: false,
                fetchFn: oversizeStreamFetch,
            }),
        Error,
        "1 MiB",
    );

    const longBody = `<p>${"a".repeat(8_500)}</p>`;
    const longFetch: typeof fetch = () =>
        Promise.resolve(
            new Response(longBody, {
                status: 200,
                headers: { "content-type": "text/html" },
            }),
        );

    const truncatedPage = await fetchWebpage("https://example.com/long", {
        allowDnsLookup: false,
        fetchFn: longFetch,
    });
    assertEquals(truncatedPage.charCount, 8_500);
    assertEquals(truncatedPage.content.length, WEBPAGE_FETCH_MAX_CHARS);
    assertEquals(truncatedPage.truncated, true);
});

Deno.test("webpage-fetch: aborts on timeout and rejects binary content types", async () => {
    const slowFetch: typeof fetch = (_input, init) =>
        new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
                reject(new DOMException("Aborted", "AbortError"));
            });
        });

    await assertRejects(
        () =>
            fetchWebpage("https://example.com/slow", {
                allowDnsLookup: false,
                timeoutMs: 30,
                fetchFn: slowFetch,
            }),
        Error,
        "超时",
    );

    const pdfFetch: typeof fetch = () =>
        Promise.resolve(
            new Response("%PDF-1.7", {
                status: 200,
                headers: { "content-type": "application/pdf" },
            }),
        );

    await assertRejects(
        () =>
            fetchWebpage("https://example.com/doc.pdf", {
                allowDnsLookup: false,
                fetchFn: pdfFetch,
            }),
        Error,
        "不支持读取",
    );
});
