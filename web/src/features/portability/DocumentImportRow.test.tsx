import { afterAll, beforeAll, expect, test } from "vitest";
import type {
    DocumentImportOptions,
    DocumentImportPreview,
} from "@shared/document-import.ts";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { setupMockIndexedDB } from "../../lib/test-mock-idb.ts";
import {
    errorEnvelopeResponse,
    okEnvelopeResponse,
    withMockFetch,
} from "../../testing/helpers.ts";
import { type MountedDomContext, withMounted } from "../../testing/react.ts";
import {
    enterDocumentReadOnly,
    exitDocumentReadOnly,
} from "../documents/document-readonly.ts";
import type { DocumentEventSubscriptions } from "../documents/document-event-subscriptions.ts";
import { getLocal, setLocal } from "../../lib/local.ts";
import { type Batch, batchKey, recoverBatch, replaceBatch } from "./document-import.ts";
import { DocumentImportRow } from "./DocumentImportRow.tsx";

const previous = globalThis.indexedDB;
beforeAll(() => {
    setupMockIndexedDB();
});
afterAll(() => {
    globalThis.indexedDB = previous;
});
const current = () => true;
const row = (userId: string, events?: DocumentEventSubscriptions) => (
    <EscapeLayerProvider>
        <DocumentImportRow
            events={events}
            userId={userId}
            isCurrent={current}
            active
        />
    </EscapeLayerProvider>
);

function example(
    options: DocumentImportOptions,
    previewId: string,
): DocumentImportPreview {
    const action = options.choices?.[0]?.action ?? "create";
    return {
        batchId: options.batchId,
        previewId,
        notebookId: null,
        manifest: "valid",
        warnings: [],
        items: [
            {
                path: "预算.md",
                title: "预算",
                directory: "年度",
                attachments: 1,
                group: 1,
                targetId: action === "overwrite" ? "old" : "copy",
                status: "ready",
                action,
                review:
                    action === "overwrite"
                        ? {
                              before: {
                                  title: null,
                                  body: "旧款项",
                                  assets: [
                                      {
                                          id: "previous",
                                          name: "发票.pdf",
                                          bytes: 22,
                                      },
                                  ],
                              },
                              after: {
                                  title: "预算",
                                  body: "[账本](asset://next)",
                                  assets: [
                                      {
                                          id: "next",
                                          name: "账本.pdf",
                                          bytes: 33,
                                      },
                                  ],
                              },
                          }
                        : undefined,
                conflicts: [
                    { id: "old", title: "预算", version: 2, sameBody: false },
                ],
                dependencies: [],
            },
        ],
    };
}

function controls(ctx: MountedDomContext) {
    const text = () => ctx.document.body.textContent ?? "";
    const click = async (name: string) => {
        const button = [...ctx.document.querySelectorAll("button")].find(
            (button) => button.textContent?.trim() === name,
        );
        expect(button, text()).toBeDefined();
        await ctx.actFlush(() => button!.click());
    };
    const upload = async () => {
        const input = ctx.mustQuery<HTMLInputElement>(
            'input[accept*=".zip"]',
            ctx.document,
        );
        Object.defineProperty(input, "files", {
            value: [new File(["# 预算\n一季度"], "预算.md")],
        });
        await ctx.actFlush(() => {
            input.dispatchEvent(new Event("change", { bubbles: true }));
        });
    };
    return { click, upload, text };
}

test("改变处理方式需重新预览，确认后只读阻止更新，取消不删除文档", async () => {
    const calls: DocumentImportOptions[] = [];
    const mutations: string[] = [];
    await withMockFetch(
        async (input, init) => {
            const url = String(input);
            if (url === "/api/document-notebooks")
                return okEnvelopeResponse([]);
            if (url.endsWith("/preview")) {
                const form = init?.body as FormData;
                const options = JSON.parse(String(form.get("options")));
                calls.push(options);
                return okEnvelopeResponse(
                    example(options, String(calls.length)),
                );
            }
            mutations.push(`${init?.method} ${url}`);
            return okEnvelopeResponse({});
        },
        () =>
            withMounted(async (ctx) => {
                const { click, upload, text } = controls(ctx);
                await ctx.render(row("lock"));
                await click("迁入文档");
                await upload();
                expect(text()).toContain("同名，内容不同");
                const select = ctx.mustQuery<HTMLSelectElement>(
                    'select[aria-label="预算.md 的处理方式"]',
                    ctx.document,
                );
                await ctx.actFlush(() => {
                    select.value = "overwrite:old";
                    select.dispatchEvent(
                        new Event("change", { bubbles: true }),
                    );
                });
                expect(text()).not.toContain("确认迁入");
                await click("重新预览");
                expect(ctx.document.querySelector("del")?.textContent).toBe(
                    "旧款项",
                );
                expect(
                    ctx.document.querySelector("ins")?.textContent,
                ).toContain("asset://next");
                expect(text()).toContain("移出：发票.pdf（22 字节）");
                expect(text()).toContain("新增：账本.pdf（33 字节）");
                expect(calls[0]?.previousPreviewId).toBeUndefined();
                expect(calls[1]?.previousPreviewId).toBe("1");
                expect(calls[1]?.choices).toEqual([
                    { path: "预算.md", action: "overwrite", targetId: "old" },
                ]);
                try {
                    await ctx.actFlush(async () => {
                        await enterDocumentReadOnly(
                            "lock",
                            "old",
                            async () => true,
                        );
                    });
                    await click("确认更新并迁入");
                    expect(text()).toContain("文档为只读");
                    await click("取消迁入");
                    expect(mutations).toEqual([
                        `DELETE /api/portability/documents/${calls[0]?.batchId}/2`,
                    ]);
                } finally {
                    exitDocumentReadOnly("lock", "old");
                }
            }),
    );
});

test("独立项成功后依赖组仍可同批重试，不再提交成功项选择", async () => {
    const uploads: DocumentImportOptions[] = [];
    const commits: { batchId: string; previewId: string }[] = [];
    await withMockFetch(
        async (input, init) => {
            const url = String(input);
            if (url === "/api/document-notebooks")
                return okEnvelopeResponse([]);
            if (init?.method === "DELETE") return okEnvelopeResponse(null);
            const executing = url.endsWith("/import");
            if (executing) commits.push(JSON.parse(String(init?.body)));
            else {
                const form = init?.body;
                if (!(form instanceof FormData))
                    throw new TypeError("迁入预览缺少文件表单");
                const options = form.get("options");
                if (typeof options !== "string")
                    throw new TypeError("缺少迁入选项");
                uploads.push(JSON.parse(options));
            }
            const result = example(
                uploads.at(-1)!,
                "preview-" + uploads.length,
            );
            result.items.push({
                ...result.items[0],
                path: "独立.md",
                group: 2,
                targetId: "stable",
                status: commits.length ? "success" : "ready",
                version: commits.length ? 1 : undefined,
            });
            if (executing && commits.length === 1) {
                result.items[0].status = "failed";
                result.items[0].message = "目录已移动";
            } else if (executing) {
                result.items[0].status = "success";
                result.items[0].version = 1;
            }
            return okEnvelopeResponse(result);
        },
        () =>
            withMounted(async (ctx) => {
                const { click, upload, text } = controls(ctx);
                await ctx.render(row("retry"));
                await click("迁入文档");
                await upload();
                await click("确认迁入");
                expect(text()).toContain("目录已移动");
                expect(text()).toContain("目标文档：stable · 版本 1");
                expect(text()).not.toContain("确认迁入");
                await click("重新预览");
                expect(uploads[1].choices).toEqual([
                    { path: "预算.md", action: "create" },
                ]);
                await click("确认迁入");
                expect(text()).toContain("已迁入 2");
                expect(commits).toEqual(
                    [1, 2].map((index) => ({
                        batchId: uploads[0].batchId,
                        previewId: "preview-" + index,
                    })),
                );
                await click("完成");
            }),
    );
});

test("清单异常需主动按普通 Markdown 预览，响应丢失重开按原批次核对且账户隔离", async () => {
    let last: DocumentImportPreview;
    const commits: unknown[] = [];
    await withMockFetch(
        async (input, init) => {
            const url = String(input);
            if (url === "/api/document-notebooks")
                return okEnvelopeResponse([]);
            if (url.endsWith("/preview")) {
                const form = init?.body as FormData;
                const options = JSON.parse(String(form.get("options")));
                last = example(options, options.plain ? "plain" : "bad");
                last.manifest = options.plain ? "ignored" : "invalid";
                if (!options.plain) last.items = [];
                return okEnvelopeResponse(last);
            }
            if (url.endsWith("/import")) {
                commits.push(JSON.parse(String(init?.body)));
                throw new TypeError("offline");
            }
            if (init?.method === "DELETE") return okEnvelopeResponse({});
            if (url.endsWith(last.batchId))
                return okEnvelopeResponse({
                    ...last,
                    items: last.items.map((item) => ({
                        ...item,
                        status: "success",
                        version: 1,
                    })),
                });
            throw new Error(url);
        },
        () =>
            withMounted(async (ctx) => {
                const { click, upload, text } = controls(ctx);
                await ctx.render(row("original"));
                await click("迁入文档");
                await upload();
                expect(text()).not.toContain("确认迁入");
                await click("按普通 Markdown 预览");
                expect(text()).toContain("保留 Markdown 首行");
                await click("确认迁入");
                expect(text()).toContain("结果未确定");
                await click("取消并保留核对记录");
                expect(await getLocal(batchKey("original") + last.batchId)).toMatchObject({
                    previewId: "plain",
                });
                await ctx.render(null);
                await ctx.render(row("other"));
                await click("迁入文档");
                expect(text()).not.toContain("核对批次");
                await ctx.render(null);
                await ctx.render(row("original"));
                await click("迁入文档");
                await click("核对批次");
                expect(text()).toContain("目标文档：copy · 版本 1");
                expect(commits).toEqual([
                    { batchId: last.batchId, previewId: "plain" },
                ]);
                await click("完成");
            }),
    );
});

test("重新预览先占用本机修订，旧窗口取消或重新选择不影响随后提交", async () => {
    const userId = "old-window";
    const original = { batchId: "shared", paths: ["预算.md"], previewId: "P1" };
    const key = batchKey(userId) + original.batchId;
    await setLocal(key, original);
    let attempts = 0;
    await withMockFetch(async (input, init) => {
        if (String(input) === "/api/document-notebooks") return okEnvelopeResponse([]);
        if (init?.body instanceof FormData) {
            attempts++;
            const options = JSON.parse(String(init.body.get("options")));
            expect(options.previousPreviewId).toBe("P1");
            expect(options.requestId).toBeTruthy();
            await replaceBatch(userId, original);
            await expect(replaceBatch(userId, original, {
                ...original, requestId: "other",
            })).rejects.toThrow("本机批次已变化");
            expect(await getLocal(key)).toMatchObject({ requestId: options.requestId });
            return okEnvelopeResponse({ ...example(options, "P2"), requestId: options.requestId });
        }
        if (init?.method === "POST") {
            expect(await getLocal(key)).toMatchObject({ previewId: "P2" });
            const result = example(original, "P2");
            result.items[0].status = "success";
            return okEnvelopeResponse(result);
        }
        return okEnvelopeResponse(example(original, "P1"));
    }, () => withMounted(async (ctx) => {
        const { click, upload, text } = controls(ctx);
        await ctx.render(row(userId));
        await click("迁入文档");
        await click("核对批次");
        await upload();
        await click("确认迁入");
        expect(text()).toContain("已迁入 1");
        expect(attempts).toBe(1);
        await click("完成");
        expect(await getLocal(key)).toBeUndefined();
    }));
});

test("替换预览丢响应，重开后按请求身份核对并以服务器新预览继续", async () => {
    const userId = "lost-preview";
    const original = { batchId: "handoff", paths: ["预算.md"], previewId: "P1" };
    const key = batchKey(userId) + original.batchId;
    await setLocal(key, original);
    let latest = example(original, "P1");
    const uploads: DocumentImportOptions[] = [];
    await withMockFetch(async (input, init) => {
        if (String(input) === "/api/document-notebooks") return okEnvelopeResponse([]);
        if (init?.body instanceof FormData) {
            const options = JSON.parse(String(init.body.get("options")));
            uploads.push(options);
            latest = {
                ...example(options, "P" + (uploads.length + 1)),
                requestId: options.requestId,
                executed: false,
            };
            if (uploads.length === 1) throw new TypeError("offline");
        }
        return okEnvelopeResponse(latest);
    }, () => withMounted(async (ctx) => {
        const { click, upload, text } = controls(ctx);
        await ctx.render(row(userId));
        await click("迁入文档");
        await click("核对批次");
        await upload();
        expect(text()).toContain("结果未确定");
        expect((await getLocal<Batch>(key))?.requestId).toBe(uploads[0].requestId);
        await ctx.render(null);
        await ctx.render(row(userId));
        await click("迁入文档");
        await click("核对批次");
        expect(text()).not.toContain("结果未确定");
        expect(text()).not.toContain("确认迁入");
        await upload();
        expect(uploads[1].previousPreviewId).toBe("P2");
        expect(uploads[1].requestId).not.toBe(uploads[0].requestId);
        expect(text()).toContain("确认迁入");
        await click("取消迁入");
    }));
});

test("未送达的提交先排除迟到执行，再允许同批次重新预览", async () => {
    const uploads: DocumentImportOptions[] = [];
    const cancelled: string[] = [];
    let sent = 0;
    await withMockFetch(async (input, init) => {
        if (String(input) === "/api/document-notebooks") return okEnvelopeResponse([]);
        if (init?.body instanceof FormData) {
            const options = JSON.parse(String(init.body.get("options")));
            uploads.push(options);
            return okEnvelopeResponse(example(options, "preview-" + uploads.length));
        }
        if (init?.method === "DELETE") {
            cancelled.push(String(input));
            return cancelled.length === 1
                ? errorEnvelopeResponse("执行状态已变化，请重新核对", 409)
                : okEnvelopeResponse(null);
        }
        if (init?.method === "POST") {
            sent++;
            throw new TypeError("offline");
        }
        return okEnvelopeResponse({ ...example(uploads[0], "preview-1"), executed: false });
    }, () => withMounted(async (ctx) => {
        const { click, upload, text } = controls(ctx);
        await ctx.render(row("unsent"));
        await click("迁入文档");
        await upload();
        await click("确认迁入");
        await click("核对批次");
        expect(text()).toContain("结果未确定");
        expect(text()).not.toContain("确认迁入");
        await click("核对批次");
        expect(text()).not.toContain("结果未确定");
        expect(text()).not.toContain("确认迁入");
        const path = `/api/portability/documents/${uploads[0].batchId}/preview-1/ready`;
        expect(cancelled).toEqual([path, path]);
        await click("重新预览");
        expect(uploads[1]).toMatchObject({
            batchId: uploads[0].batchId, previousPreviewId: "preview-1",
        });
        expect(text()).toContain("确认迁入");
        expect(sent).toBe(1);
        await click("取消迁入");
    }));
});

test("预览中目标转私密会销毁正文、冲突与覆盖确认，迟到响应不能回填", async () => {
    let update: Parameters<DocumentEventSubscriptions["subscribeAll"]>[0];
    const events: DocumentEventSubscriptions = {
        subscribeAll(listener) {
            update = listener;
            return () => {};
        },
        subscribeLock: () => () => {},
        subscribe: () => () => {},
        dispose() {},
    };
    let calls = 0;
    const revoke = () =>
        update({ documentId: "old", version: 3, updatedAt: 123 });
    await withMockFetch(
        async (input, init) => {
            if (String(input) === "/api/document-notebooks")
                return okEnvelopeResponse([]);
            if (!(init?.body instanceof FormData)) throw new Error("缺少迁入表单");
            const options = JSON.parse(String(init.body.get("options")));
            const result = example(
                { ...options, choices: [{ action: "overwrite" }] },
                "preview",
            );
            if (++calls === 2) revoke();
            return okEnvelopeResponse(result);
        },
        () =>
            withMounted(async (ctx) => {
                const { click, upload, text } = controls(ctx);
                await ctx.render(row("privacy", events));
                await click("迁入文档");
                await upload();
                expect(text()).toContain("旧款项");
                await ctx.actFlush(revoke);
                expect(text()).not.toContain("旧款项");
                expect(text()).not.toContain("同名，内容不同");
                expect(text()).not.toContain("确认更新并迁入");
                await click("重新预览");
                expect(text()).toContain("权限已变化");
                expect(text()).not.toContain("旧款项");
                expect(text()).not.toContain("确认更新并迁入");
            }),
    );
});

test("关闭未提交的预览释放对应临时空间，冲突翻页保留选择", async () => {
    let deleted = "";
    let preview: DocumentImportPreview;
    await withMockFetch(async (input, init) => {
        if (init?.method === "DELETE") {
            deleted = String(input);
            return okEnvelopeResponse(null);
        }
        if (!(init?.body instanceof FormData)) return okEnvelopeResponse([]);
        preview = example(JSON.parse(String(init.body.get("options"))), "owned");
        const item = preview.items[0];
        preview.conflictGroups = [Array.from({ length: 80 }, (_, i) => ({
            ...item.conflicts[0], id: "target-" + i,
        }))];
        item.conflicts = [];
        item.conflictGroups = [0];
        return okEnvelopeResponse(preview);
    }, () => withMounted(async (ctx) => {
        const { click, upload } = controls(ctx);
        await ctx.render(row("release"));
        await click("迁入文档");
        await upload();
        const select = ctx.mustQuery<HTMLSelectElement>(
            'select[aria-label="预算.md 的处理方式"]', ctx.document,
        );
        expect(select.options.length).toBeLessThan(80);
        await click("下一页冲突文档");
        await ctx.actFlush(() => {
            select.value = "overwrite:target-10";
            select.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await click("上一页冲突文档");
        expect(select.value).toBe("overwrite:target-10");
        await ctx.actFlush(() => {
            select.dispatchEvent(new KeyboardEvent("keydown", {
                key: "Escape", bubbles: true, cancelable: true,
            }));
        });
        expect(deleted).toBe(`/api/portability/documents/${preview.batchId}/owned`);
    }));
});

test("成功回执忽略同版本自回声，撤权仍清空，旧窗口不能删除新提交", async () => {
    let update: Parameters<DocumentEventSubscriptions["subscribeAll"]>[0];
    const events: DocumentEventSubscriptions = {
        subscribeAll(listener) {
            update = listener;
            return () => {};
        },
        subscribeLock: () => () => {},
        subscribe: () => () => {},
        dispose() {},
    };
    let result: DocumentImportPreview;
    await withMockFetch(async (_input, init) => {
        if (init?.body instanceof FormData) {
            result = example(JSON.parse(String(init.body.get("options"))), "first");
            return okEnvelopeResponse(result);
        }
        if (init?.method === "DELETE") return errorEnvelopeResponse("过期", 404);
        if (init?.method !== "POST") return okEnvelopeResponse([]);
        result.items[0].status = "success";
        result.items[0].version = 4;
        return okEnvelopeResponse(result);
    }, () => withMounted(async (ctx) => {
        const { click, upload, text } = controls(ctx);
        await ctx.render(row("echo", events));
        await click("迁入文档");
        await upload();
        await click("确认迁入");
        const echo = { documentId: "copy", version: 4, updatedAt: 123 };
        await ctx.actFlush(() => update(echo));
        expect(text()).toContain("目标文档：copy · 版本 4");
        await ctx.actFlush(() => update({ ...echo, restricted: true }));
        expect(text()).not.toContain("目标文档：copy");
        const key = batchKey("echo") + result.batchId;
        const newer = { batchId: result.batchId, paths: ["新.md"], previewId: "second" };
        await setLocal(key, newer);
        await click("取消迁入");
        expect(await getLocal(key)).toEqual(newer);
    }));
});

test("过期批次逐项核对，失权回执不视为未迁入也不影响后续项", async () => {
    const responses = [
        errorEnvelopeResponse("expired", 404),
        errorEnvelopeResponse("gone", 404),
        errorEnvelopeResponse("locked", 423),
        okEnvelopeResponse({ documentId: "saved", version: 4 }),
        okEnvelopeResponse(null),
    ];
    await withMockFetch(
        async (_input, init) => {
            expect(new Headers(init?.headers).get("X-Expected-User-Id")).toBe(
                "owner",
            );
            return responses.shift()!;
        },
        async () => {
            const batch = {
                batchId: "lost",
                paths: ["删除.md", "锁定.md", "完成.md", "失败.md"],
            };
            const result = await recoverBatch(
                "owner",
                batch,
                new AbortController().signal,
            );
            expect(result.unavailable).toEqual(new Set(["删除.md", "锁定.md"]));
            expect(result.receipts).toEqual([
                expect.stringContaining("删除.md：无法核实"),
                expect.stringContaining("锁定.md：无法核实"),
                "完成.md：已迁入 saved · 版本 4",
                "失败.md：无迁入记录",
            ]);
        },
    );
});
