import { test } from "vitest";
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { DocumentDto } from "../../src/shared/documents.ts";
import {
    apiRequest,
    openAuthenticatedPage,
    openE2eHarness,
} from "./helpers/production-app.ts";
import { mockWebSearch } from "./helpers/fake-ai.ts";
import { openNoteRows } from "./helpers/library.ts";

test("document matches return to home, palette and narrow favorite search without writing", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openAuthenticatedPage(harness, {
        plainAppearance: true,
        username: "search_reader",
        displayName: "Search Reader",
        contextOptions: {
            viewport: { width: 1440, height: 900 },
            reducedMotion: "reduce",
        },
        beforeGoto: ({ context }) => mockWebSearch(context),
    });
    const { page } = session;
    const q = "违约金";
    const amount = "200 元";
    const body =
        "正文段落\n\n".repeat(100) +
        "第十条 违约金 200 元。\n\n第十一条 违约金 300 元。";
    const doc = await apiRequest<DocumentDto>(page, "/api/documents", "POST", {
        title: "甲合同",
        body,
        isFavorite: true,
    });
    const other = await apiRequest<DocumentDto>(
        page,
        "/api/documents",
        "POST",
        {
            title: "乙合同",
            body: "违约金 100 元。",
        },
    );
    const writes: string[] = [];
    page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (
            (request.method() === "PATCH" &&
                path === `/api/documents/${doc.id}`) ||
            (request.method() === "POST" && path.startsWith("/api/ai/"))
        )
            writes.push(path);
    });
    const readAndReturn = async () => {
        await page.locator(".document-find-row input").first().waitFor();
        await page.getByText("1 / 2", { exact: true }).waitFor();
        // e2e-copy-ok: accessible next-match action until the editor exposes an action id
        await page.getByRole("button", { name: "下一处", exact: true }).click();
        await page.getByText("2 / 2", { exact: true }).waitFor();
        assert(!decodeURIComponent(page.url()).includes(q));
        await page.locator('[data-notes-action="return-search"]').click();
    };
    const home = page.locator("#search-query");
    await home.fill(q);
    const hit = page
        .locator('[data-omnibox-kind="document"]')
        .filter({ hasText: doc.displayTitle });
    assertStringIncludes(await hit.innerText(), "200 元");
    await hit.click();
    await readAndReturn();
    await page.locator("#search-query:focus").waitFor();
    await hit.waitFor();
    assertEquals(await home.inputValue(), q);
    await home.press("Escape");
    await home.press("Shift+Tab");
    await page.keyboard.press("Control+k");
    const palette = page.locator(".command-palette-input");
    await palette.fill(q);
    const option = page
        .locator(".command-palette-option")
        .filter({ hasText: doc.displayTitle });
    assertStringIncludes(await option.innerText(), "200 元");
    await option.click();
    await readAndReturn();
    await page.locator(".command-palette-input:focus").waitFor();
    await option.waitFor();
    assertEquals(await palette.inputValue(), q);
    await palette.press("Escape");
    await page.setViewportSize({ width: 390, height: 844 });
    const notes = await openNoteRows(page);
    await notes.locator('[data-notes-view="favorite"]').click();
    const search = notes.locator("[data-workspace-search]");
    await search.fill(q);
    const row = notes.locator(`[data-document-id="${doc.id}"]`);
    const second = notes.locator(`[data-document-id="${other.id}"]`);
    await row.getByText(amount, { exact: false }).waitFor();
    assertEquals(await second.count(), 0);
    // Hold an actual broader response until the narrower scope has loaded again.
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    await page.route(
        /\/api\/documents\/search\?/,
        async (route) => {
            const response = await route.fetch();
            held.resolve();
            await release.promise;
            try {
                await route.fulfill({ response });
            } finally {
                finished.resolve();
            }
        },
        { times: 1 },
    );
    await notes.locator('[data-search-filter="all"]').click();
    await held.promise;
    await notes.locator('[data-search-filter="favorite"]').click();
    await row.getByText(amount, { exact: false }).waitFor();
    release.resolve();
    await finished.promise;
    assertEquals(await second.count(), 0);
    await notes.locator('[data-search-filter="all"]').click();
    await second.waitFor();
    await notes.locator('[data-search-filter="favorite"]').click();
    await second.waitFor({ state: "detached" });
    await row.locator(".documents-summary-open").click();
    await readAndReturn();
    await row.locator(".documents-summary-open:focus").waitFor();
    assertEquals(await search.inputValue(), q);
    assertEquals(await second.count(), 0);
    await search.clear();
    await notes
        .locator('[data-notes-view="favorite"][aria-pressed="true"]')
        .waitFor();
    await row.waitFor();
    assertEquals(await second.count(), 0);
    assertEquals(writes, []);
    const latest = await apiRequest<DocumentDto>(
        page,
        `/api/documents/${doc.id}`,
    );
    assertEquals(latest.version, doc.version);
    assertEquals(latest.body, body);
});
