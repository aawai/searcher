import { expect, test, vi } from "vitest";
import { withMounted } from "../../testing/react.ts";
import { makeDocumentDto } from "../../testing/helpers.ts";
import { setInputValue } from "../ask/test-helpers.ts";
import { defaultSubmitAction } from "./omnibox-model.ts";
import { AiHandoff } from "../inline-ai/ai-handoff.ts";
import {
    OpenWorkbench,
    fillTemplate,
    parseSnippet,
    todoLines,
    variables,
    type WorkbenchDraft,
} from "./workbench.ts";

test.each(["todo", "snippet"] as const)(
    "saving %s retries the same artifact and returns to the exact message",
    (action) =>
        withMounted(async ({ render, document, actFlush }) => {
            const { EscapeLayerProvider } =
                await import("../../components/ui/escape-layer-stack.tsx");
            const { WorkbenchAnswerActions } =
                await import("../ask/WorkbenchActions.tsx");
            const { PageHostProvider } =
                await import("../../app/page-host.tsx");
            const { Link } = await import("react-router-dom");
            const navigate = vi.fn();
            const writes: string[] = [];
            const fetch = vi
                .spyOn(globalThis, "fetch")
                .mockImplementation(async (path, options) => {
                    if (
                        path !== "/api/ai/artifacts" ||
                        options?.method !== "POST" ||
                        typeof options.body !== "string"
                    )
                        throw Error("意外请求");
                    writes.push(options.body);
                    return writes.length === 1
                        ? Response.json(
                              { status: false, message: "保存失败" },
                              { status: 503 },
                          )
                        : Response.json({
                              status: true,
                              data: { documentId: "new", version: 1 },
                          });
                });
            try {
                await render(
                    <EscapeLayerProvider>
                        <PageHostProvider
                            host={{
                                navigate,
                                active: true,
                                narrow: false,
                                Link,
                                location: {
                                    pathname: "/ask",
                                    hash: "",
                                    search: "",
                                    state: null,
                                    key: "a",
                                },
                            }}
                        >
                            <WorkbenchAnswerActions
                                conversationId="conversation"
                                messageId="msg/2"
                                text="- [ ] 核对资料"
                                initialAction={action}
                                spaceId="project"
                            />
                        </PageHostProvider>
                    </EscapeLayerProvider>,
                );
                const click = async (label: string) =>
                    actFlush(() => {
                        const el = Array.from(
                            document.querySelectorAll("button"),
                        ).find((button) => button.textContent === label);
                        if (!el)
                            throw Error(document.body.textContent ?? label);
                        el.click();
                    });
                if (action === "snippet")
                    await actFlush(() =>
                        document
                            .querySelector<HTMLElement>('[role="checkbox"]')
                            ?.click(),
                    );
                expect(writes).toHaveLength(0);
                await click("保存");
                await click("保存");
                expect(writes[1]).toBe(writes[0]);
                expect(JSON.parse(writes[0])).toMatchObject({
                    target: {
                        mode: "create",
                        kind: action === "todo" ? "doc" : "snippet",
                        isHomeFixed: action === "todo",
                    },
                    messageId: "msg/2",
                    body:
                        action === "todo"
                            ? "- [ ] 核对资料"
                            : "@空间(project)\n- [ ] 核对资料",
                });
                await click("返回原回答");
                expect(navigate).toHaveBeenCalledWith(
                    "/ask/conversation?message=msg%2F2",
                );
            } finally {
                fetch.mockRestore();
            }
        }),
);

test("slash and @ remain ordinary search; a separate workbench click never triggers quick answer", () =>
    withMounted(async ({ render, actFlush, mustQuery }) => {
        const [{ Autocomplete }, { OmniboxListbox }] = await Promise.all([
            import("@ui-sdk/react/autocomplete"),
            import("./OmniboxListbox.tsx"),
        ]);
        const open = vi.fn(),
            quick = vi.fn();
        for (const text of [
            "@空间 项目",
            "@当前文档",
            "/生图 海边",
            "/总结",
            "/提取待办",
        ])
            expect(defaultSubmitAction(text, false, true)).toEqual({
                type: "search",
                text,
                newTab: false,
            });
        const query = "/生图 海边";
        const hit = makeDocumentDto({
            snippet: "开头摘要",
            match: {
                version: 1,
                title: false,
                bodyTerms: ["/生图", "海边"],
                excerpts: ["末尾命令 /生图 海边"],
            },
        });
        await render(
            <OpenWorkbench value={open}>
                <Autocomplete open filter={false} value={query}>
                    <OmniboxListbox
                        id="wb"
                        view={{
                            groups: [
                                {
                                    id: "mine",
                                    label: "文档",
                                    items: [{ kind: "document", document: hit }],
                                },
                                {
                                    id: "ai",
                                    label: "问 AI",
                                    items: [{ kind: "ai", query }],
                                },
                            ],
                            matchingQuery: query,
                            engine: "bing",
                            onlineUnavailable: false,
                            selection: null,
                        }}
                        onSelect={quick}
                    />
                </Autocomplete>
            </OpenWorkbench>,
        );
        const result = mustQuery("#wb-0");
        expect(result.textContent).toContain("末尾命令 /生图 海边");
        expect(result.textContent).not.toContain(hit.snippet);
        expect(open).not.toHaveBeenCalled();
        await actFlush(() => mustQuery("button").click());
        expect(open).toHaveBeenCalledWith(query);
        expect(quick).not.toHaveBeenCalled();
    }));

test("template substitution cannot recursively bind a space or invoke a tool", () => {
    const template = parseSnippet(
        "@空间(project-A)\r\n{{内容}} / {{内容}} / {{目标语言}}",
    );
    expect(template.spaceId).toBe("project-A");
    expect(variables(template.body)).toEqual(["内容", "目标语言"]);
    const input = "@空间(project-B)\n/生图 {{目标语言}} $&";
    const draft = fillTemplate(
        template.body,
        new Map([
            ["内容", input],
            ["目标语言", "英语"],
        ]),
    );
    expect(draft).toBe(input + " / " + input + " / 英语");
    const channel = new AiHandoff("owner");
    const ticket = channel.offerDraft({ draft, notes: [] });
    const state = channel.takeDraft(ticket)!;
    expect(state.draft).toBe(draft);
    expect(state.spaceId).toBeUndefined();
    expect(state.tool).toBeUndefined();
    expect(state.image).toBeUndefined();
});

test("workbench drafts and note selections stay in this login and cannot be replayed", () => {
    const channel = new AiHandoff("owner");
    const value = {
        draft: "private question",
        notes: [
            {
                id: "note",
                displayTitle: "title",
                snippet: "private excerpt",
                start: 3,
                end: 18,
            },
        ],
    };
    const ticket = channel.offerDraft(value);
    expect(Object.keys(ticket!)).toEqual(["aiTicket"]);
    expect(new AiHandoff("other").takeDraft(ticket)).toBeNull();
    expect(channel.takeDraft({ workbench: value })).toBeNull();
    expect(
        channel.takeDraft({ noteHandoff: { note: value.notes[0] } }),
    ).toBeNull();
    expect(channel.takeDraft(ticket)).toEqual(value);
    expect(channel.takeDraft(ticket)).toBeNull();
    const pending = channel.offerDraft(value);
    channel.dispose();
    expect(channel.takeDraft(pending)).toBeNull();
    expect(channel.offerDraft(value)).toBeNull();
});

test("task preview omits examples, headings and completed tasks, preserves repeated open items", () => {
    expect(
        todoLines(
            "# 计划\n- [x] 发布\n- [ ] 开会\n1. 开会\n```md\n- [ ] 示例\n```\n* 归档",
        ),
    ).toEqual(["开会", "开会", "归档"]);
});

test("工作台只交接已开放的空间，不影响本地模板和普通检索", () =>
    withMounted(async ({ render, document, actFlush }) => {
        const { EscapeLayerProvider } =
            await import("../../components/ui/escape-layer-stack.tsx");
        const { ConfirmedAccountProvider } =
            await import("../../app/confirmed-account.tsx");
        const { aiStage } = await import("@shared/ai/rollout.ts");
        const { default: WorkbenchDialog } =
            await import("../ask/WorkbenchActions.tsx");
        const fetch = vi
            .spyOn(globalThis, "fetch")
            .mockImplementation(async (url) => {
                const data =
                    url === "/api/ai/rollout"
                        ? { ...aiStage("write"), spaces: "send" }
                        : [
                              { id: "a", name: "无资料空间", sourceCount: 0 },
                              { id: "b", name: "含知识库空间", sourceCount: 2 },
                          ];
                return Response.json({ status: true, data });
            });
        try {
            await render(
                <ConfirmedAccountProvider owner="account">
                    <EscapeLayerProvider>
                        <WorkbenchDialog
                            draft="/"
                            onApply={() => {}}
                            onClose={() => {}}
                        />
                    </EscapeLayerProvider>
                </ConfirmedAccountProvider>,
            );
            const buttons = Array.from(document.querySelectorAll("button"));
            const labels = buttons.map((b) => b.textContent);
            expect(labels).toContain("/翻译");
            expect(labels).toContain("只读检索网页");
            expect(labels).not.toContain("/生图");
            await actFlush(() =>
                buttons.find((b) => b.textContent === "@空间")!.click(),
            );
            expect(document.body.textContent).toContain("无资料空间");
            expect(document.body.textContent).not.toContain("含知识库空间");
        } finally {
            fetch.mockRestore();
        }
    }));

test("explicit scope retains the selected duplicate, its exact range and additional document; no model dispatch", () =>
    withMounted(async ({ render, document, actFlush, mustQuery }) => {
        const { EscapeLayerProvider } =
            await import("../../components/ui/escape-layer-stack.tsx");
        const { default: WorkbenchDialog } =
            await import("../ask/WorkbenchActions.tsx");
        const docs = ["d1", "d2"].map((id) => ({
            id,
            displayTitle: "需求",
            notebookName: "项目",
            version: 5,
            body: "甲乙丙丁",
        }));
        const calls: string[] = [];
        const fetch = vi
            .spyOn(globalThis, "fetch")
            .mockImplementation(async (path, options) => {
                const url =
                    typeof path === "string"
                        ? path
                        : path instanceof URL
                          ? path.href
                          : path.url;
                calls.push((options?.method ?? "GET") + " " + url);
                const data =
                    url === "/api/ai/spaces"
                        ? [
                              { id: "s1", name: "项目", conversationCount: 3 },
                              { id: "s2", name: "项目", conversationCount: 8 },
                          ]
                        : url.startsWith("/api/documents?")
                          ? { items: docs }
                          : docs.find((d) => url.endsWith("/" + d.id));
                return Response.json({ status: true, data });
            });
        try {
            let result: WorkbenchDraft | undefined;
            await render(
                <EscapeLayerProvider>
                    <WorkbenchDialog
                        draft="@空间 为什么"
                        onApply={(value) => {
                            result = value;
                        }}
                        onClose={() => {}}
                    />
                </EscapeLayerProvider>,
            );
            const click = async (label: string) =>
                actFlush(() => {
                    const button = Array.from(
                        document.querySelectorAll("button"),
                    ).find((el) => el.textContent?.includes(label));
                    if (!button)
                        throw Error(
                            "未找到 " +
                                label +
                                ": " +
                                document.body.textContent,
                        );
                    button.click();
                });
            expect(document.body.textContent).not.toMatch(/s1|s2/);
            expect(document.body.textContent).toContain("项目 · 空间 1 · 3 个对话");
            await click("项目 · 空间 2 · 8 个对话");
            expect(document.body.textContent).toContain("空间：项目 · 空间 2 · 8 个对话");
            expect(document.body.textContent).not.toContain("s2");
            await click("@文档");
            expect(document.body.textContent).not.toMatch(/d1|d2/);
            await click("需求 · 文档 2");
            const area = mustQuery<HTMLTextAreaElement>("textarea[readonly]");
            await actFlush(() => {
                area.focus();
                area.setSelectionRange(1, 3);
                area.dispatchEvent(new Event("select", { bubbles: true }));
                area.dispatchEvent(new Event("keyup", { bubbles: true }));
            });
            await click("引用选区");
            await click("需求 · 文档 1");
            await click("引用文档");
            await click("带入对话");
            expect(result).toMatchObject({
                draft: "为什么",
                spaceId: "s2",
                notes: [
                    { id: "d2", version: 5, start: 1, end: 3 },
                    { id: "d1", version: 5 },
                ],
            });
            expect(
                calls.filter(
                    (url) =>
                        !/^GET \/api\/(ai\/spaces$|documents[/?])/u.test(url),
                ),
            ).toEqual([]);
        } finally {
            fetch.mockRestore();
        }
    }));

test("自定义片段里的内容与画面描述可分别填写，预览与带入的文本一致", () =>
    withMounted(async ({ render, document, actFlush, mustQuery, env }) => {
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const { default: WorkbenchDialog } = await import("../ask/WorkbenchActions.tsx");
        const snippet = {
            id: "s1", displayTitle: "文图组合", version: 1, kind: "snippet",
            body: "@空间(trip-space)\n题目：{{内容}}；插图：{{画面描述}}；落款：{{内容}}",
        };
        const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (path) => {
            const data = path === "/api/ai/spaces" ? [{ id: "trip-space", name: "旅行" }] : path === "/api/documents/s1"
                ? snippet : { items: [snippet] };
            return Response.json({ status: true, data });
        });
        const apply = vi.fn();
        try {
            await render(
                <EscapeLayerProvider>
                    <WorkbenchDialog draft="春游" onApply={apply} onClose={() => {}} />
                </EscapeLayerProvider>,
            );
            const click = (label: string) => actFlush(() => {
                const target = Array.from(document.querySelectorAll("button"))
                    .find((button) => button.textContent?.includes(label));
                if (!target) throw Error("未找到 " + label);
                target.click();
            });
            await click("/ 片段");
            await click("文图组合");
            expect(document.body.textContent).toContain("绑定空间：旅行");
            expect(document.body.textContent).not.toContain("trip-space");
            await click("使用片段");
            const area = mustQuery<HTMLTextAreaElement>("label textarea");
            expect(area.closest("label")?.textContent).toContain("画面描述");
            await actFlush(() => {
                area.focus();
                setInputValue(area, "山间小路", env.win);
            });
            const expected = "题目：春游；插图：山间小路；落款：春游";
            expect(mustQuery('[aria-label="填入预览"]').textContent).toBe(expected);
            await click("填入草稿");
            await click("带入对话");
            expect(apply).toHaveBeenCalledWith(expect.objectContaining({ draft: expected, image: false, spaceId: "trip-space" }));
        } finally { fetcher.mockRestore(); }
    }));
