import { aiStage } from "@shared/ai/rollout.ts";
import { ConfirmedAccountProvider } from "../../app/confirmed-account.tsx";
import { expect, test } from "vitest";
import { withMounted } from "../../testing/react.ts";
import {
    okEnvelopeResponse,
    errorEnvelopeResponse,
    requestPath,
    withMockFetch,
    flushMicrotasks,
} from "../../testing/helpers.ts";
import { parseSourceFile } from "./source-import.ts";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { SpaceSources } from "./SpaceSources.tsx";
import { SourcePicker } from "./SourcePicker.tsx";
import type { SourceSelection } from "@shared/ai/sources.ts";

test("source: folder candidates stay local until confirmation; unselected document is never submitted", async () => {
    const writes: unknown[] = [];
    const docs = ["规则", "秘密"].map((title, i) => ({
        title,
        documentId: "d" + i,
        documentVersion: 2,
        folderId: "folder",
        folder: "待办",
        size: 40,
        preview: title + "正文",
    }));
    await withMockFetch(
        (async (input, init) => {
            if (init?.method === "POST") {
                if (typeof init.body !== "string") throw new Error("资料导入需要 JSON 请求体");
                writes.push(JSON.parse(init.body));
                return okEnvelopeResponse({
                    sourceId: "s",
                    versionId: "v",
                    revision: 1,
                });
            }
            return okEnvelopeResponse(
                requestPath(input).endsWith("/candidates")
                    ? { documents: docs, attachments: [] }
                    : { items: [], used: 0, name: "工作" },
            );
        }) as typeof fetch,
        () =>
            withMounted(async (ctx) => {
                await ctx.render(<EscapeLayerProvider><SpaceSources spaceId="a" /></EscapeLayerProvider>);
                const click = async (text: string) =>
                    ctx.actFlush(async () => {
                        [...ctx.host.querySelectorAll("button")]
                            .find((el) => el.textContent?.includes(text))!
                            .click();
                        await flushMicrotasks(6);
                    });
                await click("添加到空间资料");
                await ctx.actFlush(async () => {
                    ctx.mustQuery<HTMLButtonElement>('[data-ask-field="source-kind"]').click();
                    await flushMicrotasks(6);
                });
                const docOption = Array.from(
                    ctx.document.querySelectorAll<HTMLElement>('[role="option"]'),
                ).find((el) => el.textContent?.includes("文档与文件夹"));
                expect(docOption).toBeTruthy();
                await ctx.actFlush(async () => {
                    docOption!.click();
                    await flushMicrotasks(6);
                });
                expect(ctx.host.textContent).toContain("秘密");
                await ctx.actFlush(() =>
                    ctx.host
                        .querySelector<HTMLElement>('[role="checkbox"]')!
                        .click(),
                );
                expect(writes).toEqual([]);
                await click("确认添加");
                expect(writes).toEqual([
                    {
                        kind: "document",
                        title: "规则",
                        documentId: "d0",
                        documentVersion: 2,
                    },
                ]);
            }),
    );
});

test("source: picker submits only the explicitly selected version and never another space", async () => {
    const rows = ["a", "b"].map((spaceId) => ({
        spaceId,
        sourceId: spaceId,
        versionId: "v" + spaceId,
        version: 3,
        title: "资料" + spaceId,
        revision: 4,
    }));
    let value: SourceSelection[] = [];
    await withMockFetch(
        (async () => okEnvelopeResponse(rows)) as typeof fetch,
        () =>
            withMounted(async (ctx) => {
                await ctx.render(
                    <SourcePicker
                        spaceId="a"
                        value={value}
                        onChange={(items) => (value = items)}
                    />,
                );
                expect(ctx.host.textContent).not.toContain("资料b");
                await ctx.actFlush(() =>
                    ctx.host
                        .querySelector<HTMLElement>('[role="checkbox"]')!
                        .click(),
                );
                expect(value).toEqual([
                    { sourceId: "a", versionId: "va", revision: 4 },
                ]);
            }),
    );
});

test("资料选版：共享原文的关联独立勾选", async () => {
    const links = ["a", "b"].map((sourceId) => ({ sourceId, versionId: "shared", revision: 1 }));
    let selected = links.slice(0, 1);
    await withMockFetch(async (path) => okEnvelopeResponse(requestPath(path).endsWith("/sources") ? links : []), () =>
        withMounted(async (ctx) => {
            await ctx.render(<SourcePicker spaceId={null} value={selected} onChange={(next) => (selected = next)} />);
            await ctx.actFlush(() => ctx.host.querySelectorAll<HTMLElement>('[role="checkbox"]')[1].click());
            expect(selected).toEqual(links);
        }),
    );
});

test("当前版撤权后仍可查看、下载和勾选授权的历史版", async () => {
    const previous = {
        sourceId: "s", versionId: "old", revision: 3, version: 1, spaceId: "a",
        title: "旧资料", current: false, available: true, assetId: "asset", gaps: [],
    };
    const current = { ...previous, current: true, versionId: "blocked", version: 2,
        title: "资料不可用", available: false, assetId: null };
    let selected: SourceSelection[] = [];
    await withMockFetch(async (path) => {
        if (requestPath(path).endsWith("/s/old")) return okEnvelopeResponse({
            version: previous, history: [current, previous],
            chunks: [{ chunkId: "c", text: "历史原文" }],
        });
        return okEnvelopeResponse(requestPath(path).includes("/spaces/")
            ? { items: [{ id: "s", title: current.title, current, revision: 3 }] }
            : [previous]);
    }, () => withMounted(async (ctx) => {
        await ctx.render(
            <EscapeLayerProvider>
                <SpaceSources spaceId="a" />
                <SourcePicker spaceId="a" value={selected} onChange={(next) => (selected = next)} />
            </EscapeLayerProvider>,
        );
        await ctx.actFlush(() => ctx.mustQuery('[role="checkbox"]').click());
        expect(selected).toEqual([{ sourceId: "s", versionId: "old", revision: 3 }]);
        expect(ctx.mustQuery("a[download]").getAttribute("href")).toContain("/s/old/download");
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="view-source"]').click());
        expect(ctx.document.body.textContent).toContain("历史原文");
        expect(ctx.document.querySelector('a[href*="blocked"]')).toBeNull();
    }));
});
test("source: local preview distinguishes UTF-8 code, binary and empty input", async () => {
    await expect(
        parseSourceFile(new File(["const n=1"], "test.ts")),
    ).resolves.toMatchObject({ text: "const n=1" });
    await expect(
        parseSourceFile(new File([new Uint8Array([1, 0, 2])], "bad.txt")),
    ).rejects.toThrow("二进制");
    await expect(parseSourceFile(new File([], "blank.pdf"))).rejects.toThrow(
        "为空",
    );
});

test.each([
    ["read", "write", false],
    ["write", "read", false],
    ["write", "write", true],
] as const)(
    "spaces %s / knowledge %s: keep existing sources and cleanup without allowing sends",
    async (spaces, knowledge, writable) => {
        const current = {
            spaceId: "a",
            sourceId: "s",
            versionId: "v",
            version: 1,
            title: "路线",
            revision: 1,
            current: true,
            available: true,
        };
        await withMockFetch(
            (async (input) => {
                const url = requestPath(input);
                if (url.endsWith("/rollout"))
                    return okEnvelopeResponse({
                        ...aiStage("send"),
                        spaces,
                        knowledge,
                    });
                if (url.endsWith("/ai/sources"))
                    return okEnvelopeResponse([current]);
                return okEnvelopeResponse({
                    items: [
                        {
                            id: "s",
                            title: current.title,
                            current,
                            pending: { status: "failed" },
                        },
                        {
                            id: "q",
                            title: "计划",
                            pending: { status: "running" },
                        },
                    ],
                });
            }) as typeof fetch,
            () =>
                withMounted(async (ctx) => {
                    await ctx.render(
                        <ConfirmedAccountProvider owner="u">
                            <SpaceSources spaceId="a" />
                            <SourcePicker
                                spaceId="a"
                                value={[]}
                                onChange={() => {}}
                            />
                        </ConfirmedAccountProvider>,
                    );
                    const text = ctx.host.textContent!;
                    expect(text.includes("添加到空间资料")).toBe(writable);
                    expect(text.includes("重建索引")).toBe(writable);
                    for (const label of [
                        "查看与比较",
                        "取消索引",
                        "放弃此版本",
                        "解除关联",
                    ])
                        expect(text).toContain(label);
                    expect(
                        ctx
                            .mustQuery<HTMLElement>('[role="checkbox"]')
                            .matches('[disabled],[aria-disabled="true"]'),
                    ).toBe(true);
                }),
        );
    },
);

test.each(["document", "attachment"])("切换导入方式后 %s 撤权，旧版预览和提交入口同步失效", async (kind) => {
    let version = 1;
    await withMockFetch(async (input) => okEnvelopeResponse(
        requestPath(input).endsWith("/candidates")
            ? { documents: [{ documentId: "d", documentVersion: version, title: "私有标题", preview: "私有正文", size: 10 }],
                attachments: version === 1 ? [{ messageId: "m", attachmentIndex: 0, title: "私有标题", conversation: "私有对话", preview: "私有正文", size: 10 }] : [] }
            : { items: [], used: 0, name: "工作" },
    ), () => withMounted(async (ctx) => {
        await ctx.render(<EscapeLayerProvider><SpaceSources spaceId="a" /></EscapeLayerProvider>);
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="add-source"]').click());
        const sourceLabels: Record<string, string> = {
            file: "本地文件",
            text: "粘贴文字",
            document: "文档与文件夹",
            attachment: "已有附件",
            reuse: "复用其他空间资料",
        };
        const choose = async (value: string) => {
            await ctx.actFlush(() => ctx.mustQuery<HTMLButtonElement>('[data-ask-field="source-kind"]').click());
            const option = Array.from(ctx.document.querySelectorAll<HTMLElement>('[role="option"]'))
                .find((el) => el.textContent?.includes(sourceLabels[value] ?? value));
            expect(option).toBeTruthy();
            await ctx.actFlush(() => option!.click());
        };
        await choose(kind);
        await ctx.actFlush(() => ctx.mustQuery('[role="checkbox"]').click());
        await choose("file");
        expect(ctx.host.textContent).toContain("私有正文");
        version++;
        await ctx.actFlush(() => { window.dispatchEvent(new Event("searcher:auth-expired")); });
        expect(ctx.host.textContent).not.toContain("私有正文");
        expect(ctx.host.textContent).not.toContain("私有标题");
        expect(ctx.host.textContent).not.toContain("私有对话");
        expect(ctx.mustQuery<HTMLButtonElement>('[data-ask-action="import-source"]').disabled).toBe(true);
    }));
});

test("回退历史版后可移除同修订失效版本，不误删可用历史选择", async () => {
    const base = { sourceId: "s", revision: 4 };
    const old = { ...base, versionId: "old" };
    const latest = { ...base, versionId: "blocked" };
    const historical = { ...old, version: 1, available: true, spaceId: "a" };
    let selected = [latest, old];
    await withMockFetch(async (input) => okEnvelopeResponse(requestPath(input).endsWith("/history")
        ? [historical, { ...latest, available: false }]
        : [{ ...historical, version: 2, versionId: "fallback" }]), () => withMounted(async (ctx) => {
        await ctx.render(<SourcePicker spaceId="a" value={selected} onChange={(next) => (selected = next)} />);
        const buttons = [...ctx.host.querySelectorAll("button")].filter((b) => b.textContent?.includes("移除已变更"));
        expect(buttons).toHaveLength(1);
        await ctx.actFlush(() => buttons[0]!.click());
        expect(selected).toEqual([old]);
    }));
});

test.each([null, "pending"])("解除关联使用打开确认时的待索引版本 %s", async (pendingId) => {
    let pending: string | null = pendingId;
    const writes: unknown[] = [];
    await withMockFetch(async (_input, init) => {
        if (init?.method === "DELETE") writes.push((await new Response(init.body).json()));
        return okEnvelopeResponse({ items: [{ id: "s", title: pending === "another" ? "资料不可用" : "保密名称", revision: 2,
            pending: pending ? { versionId: pending, status: "failed" } : null }] });
    }, () => withMounted(async (ctx) => {
        await ctx.render(<EscapeLayerProvider><SpaceSources spaceId="a" /></EscapeLayerProvider>);
        await ctx.actFlush(() => [...ctx.host.querySelectorAll("button")].find((b) => b.textContent === "解除关联")!.click());
        expect(ctx.document.querySelector('[role="alertdialog"]')?.textContent).toContain("保密名称");
        pending = "another";
        await ctx.actFlush(() => { window.dispatchEvent(new Event("searcher:auth-expired")); });
        expect(ctx.document.querySelector('[role="alertdialog"]')?.textContent).not.toContain("保密名称");
        await ctx.actFlush(() => [...ctx.document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((b) => b.textContent === "解除关联")!.click());
        expect(writes).toEqual([{ revision: 2, pendingId }]);
    }));
});

test.each([true, false])("首项上传期间刷新，第二项等待候选重新核验：授权 %s", async (allowed) => {
    const first = Promise.withResolvers<void>();
    const reload = Promise.withResolvers<void>();
    const writes: string[] = [];
    let refreshing = false;
    const documents = ["甲", "乙"].map((title) => ({
        documentId: title, documentVersion: 1, title, size: 1, preview: title,
    }));
    await withMockFetch(async (input, init) => {
        if (init?.method === "POST") {
            writes.push((await new Response(init.body).json()).documentId);
            if (writes.length === 1) await first.promise;
            return okEnvelopeResponse({ sourceId: "s", versionId: "v", revision: 1 });
        }
        if (requestPath(input).endsWith("/candidates")) {
            if (refreshing) await reload.promise;
            return okEnvelopeResponse({ documents: refreshing && !allowed ? [] : documents, attachments: [] });
        }
        return okEnvelopeResponse({ items: [], used: 0, name: "工作" });
    }, () => withMounted(async (ctx) => {
        await ctx.render(<EscapeLayerProvider><SpaceSources spaceId="a" /></EscapeLayerProvider>);
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="add-source"]').click());
        await ctx.actFlush(() => ctx.mustQuery<HTMLButtonElement>('[data-ask-field="source-kind"]').click());
        const docOpt = Array.from(ctx.document.querySelectorAll<HTMLElement>('[role="option"]'))
            .find((el) => el.textContent?.includes("文档与文件夹"));
        expect(docOpt).toBeTruthy();
        await ctx.actFlush(() => docOpt!.click());
        for (const box of ctx.host.querySelectorAll<HTMLElement>('[role="checkbox"]'))
            await ctx.actFlush(() => box.click());
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="import-source"]').click());
        refreshing = true;
        await ctx.actFlush(() => { window.dispatchEvent(new Event("searcher:auth-expired")); });
        await ctx.actFlush(() => first.resolve());
        expect(writes).toEqual(["甲"]);
        await ctx.actFlush(() => reload.resolve());
        expect(writes).toEqual(allowed ? ["甲", "乙"] : ["甲"]);
        if (!allowed) expect(ctx.host.textContent).toContain("资料已变更或不可用");
    }));
});

test("资料列表刷新失败和重试均保留未提交的选择", async () => {
    let failed = false;
    await withMockFetch(async (input) => {
        if (requestPath(input).endsWith("/candidates"))
            return okEnvelopeResponse({ documents: [{ documentId: "d", documentVersion: 1, title: "草稿", size: 1, preview: "内容" }], attachments: [] });
        return failed ? errorEnvelopeResponse("暂不可用") : okEnvelopeResponse({ items: [], used: 0, name: "工作" });
    }, () => withMounted(async (ctx) => {
        await ctx.render(<EscapeLayerProvider><SpaceSources spaceId="a" /></EscapeLayerProvider>);
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="add-source"]').click());
        await ctx.actFlush(() => ctx.mustQuery<HTMLButtonElement>('[data-ask-field="source-kind"]').click());
        const docOpt = Array.from(ctx.document.querySelectorAll<HTMLElement>('[role="option"]'))
            .find((el) => el.textContent?.includes("文档与文件夹"));
        expect(docOpt).toBeTruthy();
        await ctx.actFlush(() => docOpt!.click());
        await ctx.actFlush(() => ctx.mustQuery('[role="checkbox"]').click());
        failed = true;
        await ctx.actFlush(() => { window.dispatchEvent(new Event("searcher:auth-expired")); });
        const confirm = () => ctx.mustQuery<HTMLButtonElement>('[data-ask-action="import-source"]');
        expect(confirm().disabled).toBe(true);
        failed = false;
        await ctx.actFlush(() => [...ctx.host.querySelectorAll("button")].find((b) => b.textContent === "加载失败，重试")!.click());
        expect(confirm().disabled).toBe(false);
        expect(ctx.host.querySelector("pre")?.textContent).toContain("内容");
    }));
});
