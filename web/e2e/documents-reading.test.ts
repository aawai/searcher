import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { openDocumentPage } from "./helpers/documents.ts";
import { ensureSidebarOpen, openNoteRows } from "./helpers/library.ts";
import { apiRequest, openE2eHarness } from "./helpers/production-app.ts";

for (const width of [1440, 390]) {
    test(`B07/B08 · ${width}: three window round trips, clean remote adoption and dirty divergence`, async () => {
        await using harness = await openE2eHarness({ domOnly: true });
        const body = Array.from(
            { length: 36 },
            (_, i) =>
                `# 第 ${i + 1} 章\n\n${"阅读位置与选区。".repeat(64)}\n\n## 本节小结\n\n要点 ${i + 1}`,
        ).join("\n\n");
        await using session = await openDocumentPage(
            harness,
            `reading_${width}`,
            async ({ note }) => ({
                a: await note({ title: "阅读长文", body }),
                b: await note({ title: "对照文档", body: "另一篇正文" }),
            }),
            { viewport: { width, height: 844 } },
        );
        const {
            page,
            fixture: { a, b },
        } = session;
        const live = page.locator(".document-editor-container .ProseMirror");
        // e2e-copy-ok: seeded chapter title
        const chapter = live.getByRole("heading", {
            name: "第 26 章",
            exact: true,
        });
        const back = page.locator('[data-document-travel="back"]');
        const forward = page.locator('[data-document-travel="forward"]');
        const open = async (id: string) => {
            await ensureSidebarOpen(page);
            await page.locator(`[data-document-id="${id}"] h4 button`).click();
        };
        const atChapter = async () => {
            await chapter.waitFor();
            await page.waitForFunction(() => {
                const scroller = document.querySelector(
                    ".document-editor-scroll-area",
                );
                const section = [
                    ...document.querySelectorAll(".ProseMirror h1"),
                ].find((h) => h.textContent === "第 26 章");
                if (!scroller || !section) return false;
                const top =
                    section.getBoundingClientRect().top -
                    scroller.getBoundingClientRect().top;
                return top >= -10 && top < scroller.clientHeight / 2;
            });
        };
        await openNoteRows(page);
        await open(a.id);
        await chapter.waitFor();
        const outline = page.locator(".document-outline-sidebar");
        if (!(await outline.isVisible()))
            await page.locator('[data-notes-action="outline"]').click();
        await outline.locator("li button[aria-expanded]").nth(14).click();
        await live
            .locator(".document-folded-block")
            .first()
            .waitFor({ state: "attached" });
        await outline
            // e2e-copy-ok: seeded chapter title
            .getByRole("button", { name: "第 26 章", exact: true })
            .click();
        await atChapter();
        await page.keyboard.press("Shift+ArrowRight");
        assertEquals(
            await page.evaluate(() => getSelection()?.toString()),
            "第",
        );
        await page.keyboard.press("Control+f");
        // e2e-copy-ok: verify focus and restoration of the document search field
        const search = page.getByRole("textbox", { name: "文内查找" });
        await search.fill("要点 8");
        await page.waitForFunction(() => {
            const scroller = document.querySelector(
                ".document-editor-scroll-area",
            );
            const hit = [...document.querySelectorAll(".ProseMirror p")].find(
                (p) => p.textContent === "要点 8",
            );
            if (!scroller || !hit || !hit.clientHeight) return false;
            const top =
                hit.getBoundingClientRect().top -
                scroller.getBoundingClientRect().top;
            return top >= 0 && top < scroller.clientHeight;
        });
        await open(b.id);
        for (let i = 0; i < 3; i++) {
            // e2e-copy-ok: seeded second document
            await live.getByText("另一篇正文").waitFor();
            await back.click();
            if (i === 0) {
                await search.waitFor();
                assertEquals(await search.inputValue(), "要点 8");
                await search.press("Escape");
                await search.waitFor({ state: "hidden" });
            }
            await atChapter();
            await page.waitForFunction(
                () => getSelection()?.toString() === "第",
            );
            if (i < 2) await forward.click();
        }
        const endpoint = `/api/documents/${a.id}`;
        const newer = `# 远端前言\n\n新增内容\n\n${body}`;
        const read = () =>
            apiRequest<{ version: number; body: string }>(page, endpoint);
        const before = await read();
        assertEquals(before.body, body);
        assertEquals(before.version, a.version);
        await apiRequest(page, endpoint, "PATCH", {
            version: before.version,
            body: newer,
        });
        // e2e-copy-ok: remotely inserted heading
        await live.getByRole("heading", { name: "远端前言" }).waitFor();
        await atChapter();
        await live.press("Control+z");
        await live.press("Control+Shift+z");
        await page.waitForTimeout(1800);
        const adopted = await read();
        assertEquals(adopted.body, newer);
        assertEquals(adopted.version, before.version + 1);
        // Use ProseMirror's selection and deletion commands. Playwright fill() instead
        // asks the browser to rewrite the entire 36-chapter contenteditable tree.
        await live.press("Control+a");
        await live.press("Backspace");
        await page.keyboard.insertText("尚未提交的本机正文");
        assertEquals(await live.textContent(), "尚未提交的本机正文");
        await apiRequest(page, endpoint, "PATCH", {
            version: adopted.version,
            body: "其他设备的下一版",
        });
        await page.locator('[role="dialog"][data-dialog="conflict"]').waitFor();
        assertEquals(await live.textContent(), "尚未提交的本机正文");
    });
}
