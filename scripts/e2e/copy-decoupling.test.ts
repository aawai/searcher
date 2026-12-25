import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertEquals } from "@std/assert";
import { test } from "vitest";
import { findE2eCopyViolations, scanE2eCopySource } from "./copy-decoupling.ts";

test("copy-decoupling: catches single-line and multi-line Chinese UI locators", () => {
    const src = `
test("中文测试名称应当被忽略", async (t) => {
    await t.step("步骤中的中文名也应当被忽略", async () => {
        // await page.getByRole("button", { name: "注释里应忽略" }).click();
        await page.getByRole("button", {
            name: "保存",
            exact: true,
        }).click();
        await page.getByText("暂无笔记").waitFor();
        await page.getByLabel("用户名或邮箱").fill("u");
        await page.getByPlaceholder("搜索笔记").fill("q");
        await page.getByTitle("更多").click();
        await page.locator("div", { hasText: "设置同步失败" }).waitFor();
        await page.locator("div:has-text('已删除')").waitFor();
        await page.locator('[aria-label="关闭设置"]').click();
    });
});
`;
    const violations = scanE2eCopySource("web/e2e/sample.test.ts", src);
    assertEquals(
        violations.map((v) => v.kind),
        [
            "getByRole-name",
            "getByText",
            "getByLabel",
            "getByPlaceholder",
            "getByTitle",
            "hasText",
            "has-text",
            "aria-label-selector",
        ],
    );
});

test("copy-decoupling: allows documented exemptions and rejects empty reasons", () => {
    const src = `
// e2e-copy-ok: dynamic fixture note title
await page.getByRole("treeitem", { name: "焦点入口笔记" }).click();
await page.getByText("自定义动态内容").waitFor(); // e2e-copy-ok: fixture payload
// e2e-copy-ok:
await page.getByRole("button", { name: "管理" }).click();
`;
    const violations = scanE2eCopySource("web/e2e/exempt.test.ts", src);
    assertEquals(
        violations.map((v) => ({ line: v.line, kind: v.kind })),
        [
            { line: 5, kind: "empty-exemption-reason" },
            { line: 6, kind: "empty-exemption-reason" },
        ],
    );
});

test("copy-decoupling: ignores non-CJK locators and data-* selectors", () => {
    const src = `
await page.locator('[data-dock-action="manage"]').click();
await page.getByRole("button", { name: "Save", exact: true }).click();
await page.getByRole("dialog").waitFor();
await page.getByText("Example Domain").waitFor();
`;
    assertEquals(scanE2eCopySource("web/e2e/clean.test.ts", src), []);
});

test("copy-decoupling: handles regex quantifiers/braces inside getByRole name", () => {
    const src = `
await page.getByRole("button", { name: /a{1,2}中文/ }).click();
await page.getByRole("button", { name: /^新建笔记(?:（|$)/ }).click();
await page.getByRole("button", { name: /item,\\s*中文/i, exact: true }).click();
`;
    const violations = scanE2eCopySource("web/e2e/regex.test.ts", src);
    assertEquals(
        violations.map((v) => ({ line: v.line, kind: v.kind })),
        [
            { line: 2, kind: "getByRole-name" },
            { line: 3, kind: "getByRole-name" },
            { line: 4, kind: "getByRole-name" },
        ],
    );
});

test("copy-decoupling: skips only root-relative fixtures/ and data/ directories", async () => {
    const base = await mkdtemp(join(tmpdir(), "copy_guard_data_"));
    try {
        // Parent path contains "/data/" — files directly inside root must still be scanned.
        const root = join(base, "data", "e2e");
        await mkdir(join(root, "data"), { recursive: true });
        await mkdir(join(root, "fixtures"), { recursive: true });
        const bad = `await page.getByText("暂无笔记").waitFor();\n`;
        await writeFile(join(root, "real.test.ts"), bad, "utf8");
        await writeFile(join(root, "data", "ignored.ts"), bad, "utf8");
        await writeFile(join(root, "fixtures", "ignored.ts"), bad, "utf8");

        const found = await findE2eCopyViolations(root);
        assertEquals(
            found.map((v) => v.file.endsWith("/real.test.ts")),
            [true],
        );
    } finally {
        await rm(base, { recursive: true, force: true });
    }
});
