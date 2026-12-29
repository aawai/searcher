import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import type { Page } from "playwright";
import type {
    DocumentDto,
    DocumentPageDto,
} from "../../src/shared/documents.ts";
import { openDocumentPage } from "./helpers/documents.ts";
import { ensureSidebarOpen, switchDocumentMode } from "./helpers/library.ts";
import { apiRequest, openE2eHarness } from "./helpers/production-app.ts";
import { runE2eStep } from "./helpers/step.ts";

async function resume(page: Page) {
    await ensureSidebarOpen(page);
    await page.locator("[data-draft-open]").click();
    await page.getByRole("dialog").locator('button[type="submit"]').click();
    await page.locator("[data-draft-save]").waitFor();
}

for (const lostResponse of [false, true]) {
    test(
        lostResponse
            ? "B02: lost creation response reconciles on reopen"
            : "B01: offline drafts in two windows create one document",
        async () => {
            await using harness = await openE2eHarness({ domOnly: true });
            await using session = await openDocumentPage(
                harness,
                lostResponse ? "draft_lost" : "draft_offline",
                ({ notebook }) => notebook("旅行"),
                undefined,
                "/?view=notes",
            );
            const { page, context, fixture } = session;
            const title = "旅行路线";
            const body = "途经杭州，夜宿湖州。";
            const posts: string[] = [];
            const lookups: string[] = [];
            context.on("request", (request) => {
                const path = new URL(request.url()).pathname;
                if (request.method() === "POST" && path === "/api/documents") {
                    posts.push(request.postDataJSON().requestId);
                }
                if (path.startsWith("/api/document-operations/create/"))
                    lookups.push(path);
            });
            await runE2eStep(
                "Store title, content, notebook and attempted creation",
                async () => {
                    await ensureSidebarOpen(page);
                    // e2e-copy-ok: dynamic fixture entity text
                    const folder = page.getByRole("treeitem", {
                        name: "旅行",
                        exact: true,
                    });
                    await folder.hover();
                    await folder
                        .locator('[data-notes-action="create-in-notebook"]')
                        .click();
                    await switchDocumentMode(page, "source");
                    if (lostResponse) {
                        await page.route("**/api/documents", async (route) => {
                            if (route.request().method() !== "POST")
                                return route.continue();
                            const committed = await route.fetch();
                            assert(committed.ok());
                            await route.abort("connectionreset");
                        });
                    } else await context.setOffline(true);
                    await page
                        .locator('[data-notes-field="title"]')
                        .fill(title);
                    await page
                        .locator('[data-notes-field="source"]')
                        .fill(body);
                    await page.keyboard.press("Control+s");
                    await page
                        .locator('.document-save-status[data-status="error"]')
                        .waitFor();
                    assert(posts[0]);
                    await page.close();
                    await context.setOffline(false);
                },
            );
            await runE2eStep(
                "Resume explicitly, reconcile before replay and verify the server",
                async () => {
                    const reopen = async () => {
                        const next = await context.newPage();
                        await next.goto(`${harness.origin}/?view=notes`);
                        await resume(next);
                        assertEquals(
                            await next
                                .locator('[data-notes-field="title"]')
                                .inputValue(),
                            title,
                        );
                        return next;
                    };
                    const windows = await Promise.all(
                        lostResponse ? [reopen()] : [reopen(), reopen()],
                    );
                    await Promise.all(
                        windows.map((tab) =>
                            tab.locator("[data-draft-save]").click(),
                        ),
                    );
                    const first = windows[0];
                    await first
                        .locator('.document-save-status[data-status="saved"]')
                        .waitFor();
                    assert(
                        lookups.includes(
                            `/api/document-operations/create/${posts[0]}`,
                        ),
                    );
                    assertEquals(new Set(posts).size, 1);
                    if (lostResponse) assertEquals(posts.length, 1);
                    const list = await apiRequest<DocumentPageDto>(
                        first,
                        "/api/documents?scope=all",
                    );
                    const matches = list.items.filter(
                        (item) => item.title === title,
                    );
                    assertEquals(matches.length, 1);
                    const saved = await apiRequest<DocumentDto>(
                        first,
                        `/api/documents/${matches[0].id}`,
                    );
                    assertEquals(saved.body, body);
                    assertEquals(saved.notebookId, fixture.id);
                    assertEquals(saved.version, 1);
                    await Promise.all(windows.map((tab) => tab.close()));
                },
            );
        },
    );
}
