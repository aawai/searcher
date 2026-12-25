import { readFile } from "node:fs/promises";
import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import {
    openNoteRows,
    switchDocumentMode,
    workspaceNotesTrigger,
} from "./helpers/library.ts";
import {
    collectStaticClosure,
    readProductionManifest,
} from "./helpers/manifest.ts";
import {
    apiRequest,
    type E2eHarness,
    openE2eHarness,
    registerUser,
} from "./helpers/production-app.ts";

async function openTrackedPage(harness: E2eHarness) {
    const context = await harness.browser.newContext({
        viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    const client = await context.newCDPSession(page);
    await client.send("Network.setCacheDisabled", { cacheDisabled: true });
    const requestedJs: string[] = [];
    page.on("request", (req) => {
        const url = req.url();
        if (
            url.startsWith(harness.origin + "/assets/") && url.endsWith(".js")
        ) {
            requestedJs.push(url.replace(harness.origin + "/", ""));
        }
    });
    return {
        page,
        requestedJs,
        async [Symbol.asyncDispose]() {
            await client.detach();
            await context.close();
        },
    };
}

test("production browser network isolation: editor runtime lazy boundary contracts", async () => {
    const manifest = await readProductionManifest();
    const entryKey = Object.keys(manifest).find((k) => manifest[k].isEntry);
    assert(entryKey, "Manifest must contain an application entry chunk.");
    const { files: initialFiles } = collectStaticClosure(manifest, [entryKey]);

    const editorVendorChunk = Object.values(manifest).find((c) =>
        c.name === "editor-vendor" || c.file.includes("editor-vendor")
    )?.file;
    assert(editorVendorChunk, "Manifest must contain editor-vendor chunk.");

    const report = JSON.parse(
        await readFile("web/dist/bundle-report.json", "utf8"),
    ) as Record<string, { modules: Array<{ id: string }> }>;
    const sharedRuntimeChunk = Object.entries(report).find(([, chunk]) =>
        chunk.modules.some((m) =>
            m.id.endsWith("/src/features/markdown-editor/runtime.ts")
        )
    )?.[0];
    assert(sharedRuntimeChunk, "Bundle must contain shared editor runtime.");

    const markdownVendorEntry = Object.entries(manifest).find(([k, c]) =>
        k.includes("markdown-vendor") || c.name === "markdown-vendor"
    );
    assert(markdownVendorEntry, "Manifest must contain markdown-vendor chunk.");

    // Upfront Manifest Invariants: editor chunks stay out of initial closure and markdown-vendor.
    assert(
        !initialFiles.has(editorVendorChunk),
        `Invariant violation: editor-vendor chunk (${editorVendorChunk}) leaked into initial static closure!`,
    );
    assert(
        !initialFiles.has(sharedRuntimeChunk),
        `Invariant violation: shared editor runtime chunk (${sharedRuntimeChunk}) leaked into initial static closure!`,
    );
    assert(
        !(markdownVendorEntry[1].imports ?? []).some((imp) =>
            manifest[imp]?.file === editorVendorChunk
        ),
        "Invariant violation: markdown-vendor statically imports editor-vendor!",
    );

    await using harness = await openE2eHarness({
        app: { tempPrefix: "searcher_editor_iso_" },
    });
    const { origin } = harness;

    await runE2eStep(
        "Scenario 1: Anonymous Home visit never requests editor-vendor or runtime",
        async () => {
            await using tracked = await openTrackedPage(harness);
            const { page, requestedJs } = tracked;
            const res = await page.goto(origin + "/");
            assertEquals(res?.status(), 200);
            await page.locator("main.home").waitFor();
            assert(
                !requestedJs.includes(editorVendorChunk),
                `Anonymous Home unexpectedly requested editor-vendor: ${editorVendorChunk}`,
            );
            assert(
                !requestedJs.includes(sharedRuntimeChunk),
                `Anonymous Home unexpectedly requested editor runtime: ${sharedRuntimeChunk}`,
            );
        },
    );

    // Document summaries may load vendor code, but do not instantiate the runtime.
    await runE2eStep(
        "Scenario 2: Home stays vendor-cold; Documents root stays runtime-cold; Live loads on demand and Source does not reload",
        async () => {
            await using tracked = await openTrackedPage(harness);
            const { page, requestedJs } = tracked;
            await registerUser(page, origin, {
                username: "editor_iso_tester",
                displayName: "Editor Isolation Tester",
                password: "IsoPass-2026-Secure!",
            });

            await page.locator("#search-query").waitFor();
            await workspaceNotesTrigger(page).waitFor();
            assert(
                !requestedJs.includes(editorVendorChunk),
                `Home unexpectedly requested editor-vendor: ${editorVendorChunk}`,
            );
            assert(
                !requestedJs.includes(sharedRuntimeChunk),
                "Auth/Home must not request editor runtime",
            );

            await apiRequest(page, "/api/documents", "POST", {
                title: "加载隔离笔记",
                body: "测试笔记内容，用于验证 Source 编辑与加载隔离。",
            });
            await openNoteRows(page);
            const documentItem = page.locator(
                '[data-library="notes"] [data-document-id] h4 button',
// e2e-copy-ok: dynamic fixture note title
            ).filter({ hasText: "加载隔离笔记" }).first();
            await documentItem.waitFor();
            assert(
                !requestedJs.includes(sharedRuntimeChunk),
                "Documents root must not load shared editor runtime",
            );

            const runtimeRequest = page.waitForRequest((req) =>
                req.url() === `${origin}/${sharedRuntimeChunk}`
            );
            await documentItem.click();
            await page.locator(".document-editor-scroll-area .ProseMirror")
                .waitFor();
            await runtimeRequest;
            assert(requestedJs.includes(editorVendorChunk));

            const filterEditorLoads = () =>
                requestedJs.filter((file) =>
                    file === editorVendorChunk || file === sharedRuntimeChunk
                );
            const editorLoads = filterEditorLoads();
            await switchDocumentMode(page, "source");
            const source = page.locator('[data-notes-field="source"]');
            await source.waitFor();
            await source.fill(
                "测试笔记内容，用于验证 Source 编辑与加载隔离。",
            );
            assertEquals(
                filterEditorLoads(),
                editorLoads,
                "Switching to Source must not request editor chunks again",
            );
        },
    );
});
