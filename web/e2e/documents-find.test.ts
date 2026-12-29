import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import { openDocumentPage } from "./helpers/documents.ts";
import { openNoteRows, switchDocumentMode } from "./helpers/library.ts";
import { waitForDocument } from "./helpers/document-state.ts";
import { openE2eHarness } from "./helpers/production-app.ts";

test("Find and replace: temporary highlights, preview expiry, undo, source confirmation and reopen", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    const body =
        "# 条款\n\n- **违约金**\n- [违约金](https://example.org/fine)\n\n| 项目 | 金额 |\n| --- | --- |\n| 违约金 | `违约金` |\n\n```\n违约金\n```\n";
    await using session = await openDocumentPage(
        harness,
        "doc_find_replace",
        async ({ note }) => [
            await note({ title: "合同", body }),
            await note({ title: "其他文档", body: "其他正文" }),
        ],
    );
    const {
        page,
        fixture: [a, b],
    } = session;
    const list = await openNoteRows(page);
    const select = (id: string) =>
        list.locator(`[data-document-id="${id}"] h4 button`).click();
    const rich = page.locator(".document-editor-container .ProseMirror");
    const source = page.locator('[data-notes-field="source"]');
    const bar = page.locator(".document-find");
    const query = bar.getByRole("textbox").first();
    const replacement = bar.getByRole("textbox").last();
    const action = (name: string) =>
        bar.getByRole("button", { name, exact: true });
    const count = (value: string) =>
        bar.locator("output").filter({ hasText: value }).waitFor();
    const writes: string[] = [];
    page.on("request", (request) => {
        if (
            request.method() === "PATCH" &&
            request.url().endsWith("/api/documents/" + a.id)
        )
            writes.push(request.postDataJSON().body);
    });
    await select(a.id);
    await rich.press("Control+f");
    await query.fill("违约金");
    await count("1 / 5");
    await query.press("Enter");
    await count("2 / 5");
    await page.waitForFunction(
        () => CSS.highlights.get("document-hit")?.size === 1,
    );
    await switchDocumentMode(page, "page");
    await count("2 / 5");
    await query.press("Shift+Enter");
    await count("1 / 5");
    await action("替换").click();
    await replacement.fill("赔偿金");
    await action("全部替换").click();
    await bar.locator("ins").first().waitFor();
    await action("取消").click();
    assertEquals(writes, []);
    await action("全部替换").click();
    await rich.press("Control+End");
    await page.keyboard.insertText("补充条款");
    await action("确认替换").waitFor({ state: "hidden" });
    await waitForDocument(page, a.id, (note) => note.body.includes("补充条款"));
    await action("全部替换").click();
    await action("确认替换").press("Enter");
    await bar.locator(".document-find-diff").waitFor({ state: "hidden" });
    assert(await rich.evaluate((node) => node === document.activeElement));
    assertEquals((await rich.innerText()).match(/赔偿金/g)?.length, 3);
    await page.keyboard.press("Control+z");
    assertEquals((await rich.innerText()).match(/违约金/g)?.length, 5);
    assert((await rich.innerText()).includes("补充条款"));
    await page.locator('.document-save-status[data-status="saved"]').waitFor();
    await switchDocumentMode(page, "source");
    await query.fill("https://example.org/fine");
    await count("1 / 1");
    await source.locator("..").locator(".document-source-hit").waitFor();
    await replacement.fill("https://example.org/review");
    await action("全部替换").click();
    await action("确认修改源码").click();
    await bar.locator(".document-find-diff").waitFor({ state: "hidden" });
    assert((await source.inputValue()).includes("https://example.org/review"));
    await page.keyboard.press("Control+z");
    assert((await source.inputValue()).includes("https://example.org/fine"));
    await page.locator('.document-save-status[data-status="saved"]').waitFor();
    await switchDocumentMode(page, "continuous");
    await query.fill("违约金");
    await count("1 / 5");
    await replacement.fill("赔偿金");
    await action("全部替换").click();
    await action("确认替换").click();
    await waitForDocument(page, a.id, (note) => note.body.includes("赔偿金"));
    await query.press("Escape");
    await bar.waitFor({ state: "hidden" });
    await select(b.id);
    await rich.filter({ hasText: b.body }).waitFor();
    await select(a.id);
    assertEquals(
        await rich.locator('a[href="https://example.org/fine"]').innerText(),
        "赔偿金",
    );
    assertEquals((await rich.innerText()).match(/违约金/g)?.length, 2);
    assert((await rich.innerText()).includes("补充条款"));
});

test("Find: protected card and caption highlights, cancel pending confirmation and undo mixed source endings", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    const body = "开头\r\n条款\r中间\n条款\r\n";
    await using session = await openDocumentPage(
        harness,
        "doc_find_edges",
        async ({ note }) => [
            await note({ title: "混合换行", body }),
            await note({
                title: "资源名称",
                body: '[证据.pdf](asset://report "attachment")\n\n![其他](asset://photo "图中证据")',
            }),
        ],
    );
    const {
        page,
        fixture: [sourceDoc, labels],
    } = session;
    const list = await openNoteRows(page);
    const select = (id: string) =>
        list.locator(`[data-document-id="${id}"] h4 button`).click();
    const rich = page.locator(".document-editor-container .ProseMirror");
    const bar = page.locator(".document-find");
    const query = bar.getByRole("textbox").first();
    const action = (name: string) =>
        bar.getByRole("button", { name, exact: true });
    await select(labels.id);
    await rich.press("Control+f");
    await query.fill("证据");
    await bar.locator("output").filter({ hasText: "1 / 2" }).waitFor();
    await action("替换").click();
    assert(await action("全部替换").isDisabled());
    for (const selector of [
        ".document-attachment-card__name",
        ".document-image-caption",
    ]) {
        await page.waitForFunction((selector) => {
            const active = CSS.highlights.get("document-hit");
            if (!active) return false;
            for (const range of active) {
                if (
                    range instanceof Range &&
                    range.toString() === "证据" &&
                    range.startContainer.parentElement?.matches(selector)
                )
                    return true;
            }
            return false;
        }, selector);
        if (selector === ".document-attachment-card__name") {
            await switchDocumentMode(page, "page");
            await action("下一处").click();
        }
    }
    await action("退出查找").click();
    await select(sourceDoc.id);
    // e2e-copy-ok: seeded source document content
    await rich.filter({ hasText: "条款" }).waitFor();
    await switchDocumentMode(page, "source");
    const source = page.locator('[data-notes-field="source"]');
    await source.press("Control+f");
    await query.fill("条款");
    await action("替换").click();
    await bar.getByRole("textbox").last().fill("新规定");
    await action("全部替换").click();
    await action("确认修改源码").waitFor();
    const gate = Promise.withResolvers<void>();
    const intercepted = Promise.withResolvers<void>();
    const path = `**/api/documents/${sourceDoc.id}/versions/*/editing`;
    await page.route(
        path,
        async (route) => {
            intercepted.resolve();
            await gate.promise;
            await route.continue();
        },
        { times: 1 },
    );
    try {
        await action("确认修改源码").click();
        await intercepted.promise;
        await action("取消").click();
    } finally {
        gate.resolve();
    }
    await action("全部替换").click();
    await action("确认修改源码").waitFor();
    assertEquals(await source.inputValue(), body.replace(/\r\n?/g, "\n"));
    await action("确认修改源码").press("Enter");
    await bar.locator(".document-find-diff").waitFor({ state: "hidden" });
    assert(await source.evaluate((node) => node === document.activeElement));
    await waitForDocument(
        page,
        sourceDoc.id,
        (doc) => doc.body === body.replaceAll("条款", "新规定"),
    );
    await page.keyboard.press("Control+z");
    await waitForDocument(page, sourceDoc.id, (doc) => doc.body === body);
});

test("source Backspace and Delete preserve the other break between identical empty lines", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    const body = "甲\r\n\n乙";
    await using session = await openDocumentPage(harness, "source_breaks", ({ note }) =>
        note({ title: "Boundaries", body })
    );
    const { page, fixture } = session;
    const list = await openNoteRows(page);
    await list.locator('[data-document-id="' + fixture.id + '"] h4 button').click();
    await page.locator(".document-editor-container .ProseMirror").waitFor();
    await switchDocumentMode(page, "source");
    const input = page.locator('[data-notes-field="source"]');
    await input.press("Control+End");
    await input.press("ArrowLeft");
    await input.press("Backspace");
    await waitForDocument(page, fixture.id, (doc) => doc.body === "甲\r\n乙");
    await input.press("Control+z");
    await waitForDocument(page, fixture.id, (doc) => doc.body === body);
    await input.press("Control+Home");
    await input.press("ArrowRight");
    await input.press("Delete");
    await waitForDocument(page, fixture.id, (doc) => doc.body === "甲\n乙");
    await input.press("Control+z");
    await waitForDocument(page, fixture.id, (doc) => doc.body === body);
});

test("source undo distinguishes identical text and caret positions with different line endings", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    const original = "甲\r\n乙";
    await using session = await openDocumentPage(harness, "source_undo", ({ note }) =>
        note({ title: "Repeated caret", body: original })
    );
    const { page, fixture } = session;
    const list = await openNoteRows(page);
    await list.locator('[data-document-id="' + fixture.id + '"] h4 button').click();
    await page.locator(".document-editor-container .ProseMirror").waitFor();
    await switchDocumentMode(page, "source");
    const input = page.locator('[data-notes-field="source"]');
    for (const key of ["Control+Home", "ArrowDown", "Home", "Backspace", "Enter", "x"])
        await input.press(key);
    const save = async (expected: string) => {
        await input.press("Control+s");
        await waitForDocument(page, fixture.id, (doc) => doc.body === expected);
    };
    await save("甲\nx乙");
    for (const expected of ["甲\n乙", "甲乙", original]) {
        await input.press("Control+z");
        await save(expected);
    }
    for (const expected of ["甲乙", "甲\n乙", "甲\nx乙"]) {
        await input.press("Control+Shift+z");
        await save(expected);
    }
});
