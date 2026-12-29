import { Buffer } from "node:buffer";
import { expect, test } from "vitest";
import type { DocumentImportPreview } from "../../src/shared/document-import.ts";
import type { DocumentDto } from "../../src/shared/documents.ts";
import { documentSeed } from "./helpers/documents.ts";
import {
    openAuthenticatedPage,
    openE2eHarness,
} from "./helpers/production-app.ts";

test("个人 ZIP 在隔离账户保留原始标题和正文，窄窗可用键盘迁入普通 Markdown", async () => {
    await using harness = await openE2eHarness();
    await using source = await openAuthenticatedPage(harness, {
        username: "import_source",
        path: "/settings/data",
        plainAppearance: true,
    });
    const seed = documentSeed(source.context, harness.origin);
    const notebook = await seed.notebook("年度计划");
    await seed.note({ title: "预算", body: "一季度", notebookId: notebook.id });
    await seed.note({ title: null, body: "# 预算\n\n一季度" });
    const zip = source.page.waitForResponse(
        (response) =>
            new URL(response.url()).pathname === "/api/portability/export",
    );
    await source.page.getByTestId("portability-export-zip-btn").click();
    const archive = await (await zip).body();
    await using target = await openAuthenticatedPage(harness, {
        username: "import_target",
        path: "/settings/data",
        plainAppearance: true,
        contextOptions: { viewport: { width: 390, height: 844 } },
    });
    const { page } = target;
    const dialog = page.getByTestId("document-import-dialog");
    const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
    async function migrate(name: string, mimeType: string, buffer: Buffer) {
        await button("迁入文档").press("Enter");
        await dialog
            .locator('input[accept*=".zip"]')
            .setInputFiles({ name, mimeType, buffer });
        await button("确认迁入").waitFor();
        expect(
            await dialog.evaluate(
                (element) => element.scrollWidth <= element.clientWidth,
            ),
        ).toBe(true);
        const result = page.waitForResponse(
            (response) =>
                new URL(response.url()).pathname ===
                "/api/portability/documents/import",
        );
        await button("确认迁入").press("Enter");
        const report: DocumentImportPreview = (await (await result).json())
            .data;
        await button("完成").press("Enter");
        await dialog.waitFor({ state: "hidden" });
        return await Promise.all(
            report.items.map(async (item) => {
                expect(item.status).toBe("success");
                const response = await target.context.request.get(
                    `${harness.origin}/api/documents/${item.targetId}`,
                );
                return (await response.json()).data as DocumentDto;
            }),
        );
    }
    const restored = await migrate("个人.zip", "application/zip", archive);
    expect(restored.map(({ title, body }) => ({ title, body }))).toEqual(
        expect.arrayContaining([
            { title: "预算", body: "一季度" },
            { title: null, body: "# 预算\n\n一季度" },
        ]),
    );
    expect(
        restored.find((doc) => doc.title === "预算")?.notebookId,
    ).toBeTruthy();
    const body = "# 预算\n\n一季度\n\n## 附件\n\n原文";
    const [plain] = await migrate(
        "无清单.md",
        "text/markdown",
        Buffer.from(body),
    );
    expect(plain?.body).toBe(body);
});
