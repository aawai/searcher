import { assertEquals } from "@std/assert";
import { scanE2eCopySource } from "./copy-decoupling.ts";

Deno.test("copy-decoupling: catches single-line and multi-line Chinese UI locators", () => {
    const src = `
Deno.test("中文测试名称应当被忽略", async (t) => {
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

Deno.test("copy-decoupling: allows documented exemptions and rejects empty reasons", () => {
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

Deno.test("copy-decoupling: ignores non-CJK locators and data-* selectors", () => {
    const src = `
await page.locator('[data-dock-action="manage"]').click();
await page.getByRole("button", { name: "Save", exact: true }).click();
await page.getByRole("dialog").waitFor();
await page.getByText("Example Domain").waitFor();
`;
    assertEquals(scanE2eCopySource("web/e2e/clean.test.ts", src), []);
});
