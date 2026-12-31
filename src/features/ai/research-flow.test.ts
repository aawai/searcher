import { expect, it, vi } from "vitest";
import { readBackground, saveBackground } from "./context-references.ts";
import {
    collectChatStream,
    confirmTestCharge,
    sseResponse,
    sseContent,
    SSE_DONE,
    withAiService,
    TEST_USER,
    SECOND_USER,
} from "./test-helpers.ts";
import type { AiService } from "./service.ts";
import { Hono } from "hono";
import { responseMiddleware } from "../../internal/hono/middleware/response.ts";
import { Routes } from "../../internal/hono/routes.ts";
import type { AppEnv, AppDeps } from "../../serve/env.ts";
import { registerResearchRoutes } from "./research.route.ts";
import { channel } from "./research-executor.ts";
import { controlResearch } from "./research.route.ts";
import { readRecord, saveReport, report } from "./research-state.ts";
import { redact } from "./task-state.ts";
import { fetchWebpage, WEBPAGE_FETCH_TIMEOUT_MS } from "./webpage-fetch.ts";
import type { ResearchRequest, ResearchScope } from "@shared/ai/research.ts";
import type { DatabaseStore } from "../../db/database.ts";
import type { AiTaskService } from "./task-service.ts";

const user = TEST_USER.id;
const first = "https://8.8.8.8/a";
const second = "https://8.8.4.4/b";
const source = () =>
    new Response("第一份独立证据", {
        headers: { "Content-Type": "text/plain" },
    });
const analysis = () =>
    Response.json({
        choices: [
            {
                message: {
                    content: JSON.stringify({
                        analysis: [{ text: "根据证据推断", refs: ["W1"] }],
                        disputes: [],
                        uncovered: "",
                    }),
                },
            },
        ],
        usage: { prompt_tokens: 42, completion_tokens: 8 },
    });
async function fixture(
    run: (
        tasks: AiTaskService,
        store: DatabaseStore,
        p: ResearchRequest,
        out: string[],
        service: AiService,
        app: Hono<AppEnv>,
    ) => Promise<void>,
    send: (url: string, init?: RequestInit) => Response | Promise<Response> = (
        url,
    ) => (url.endsWith("/chat/completions") ? analysis() : source()),
) {
    const out: string[] = [];
    return withAiService(
        {
            mock: {
                models: ["gpt-4o"],
                onRequest: (url, init) => {
                    if (url.endsWith("/models")) return null;
                    out.push(url);
                    return send(url, init);
                },
            },
        },
        async ({ store, service, providerId }) => {
            await service.refreshProviderModels(user, providerId);
            const [model] = await service.listModels(user, providerId);
            await store.nativeTransaction((db) =>
                db
                    .prepare(
                        "insert into ai_conversations(id,user_id,title,created_at,updated_at) values('r',?,'仅测试',1,1)",
                    )
                    .run(user),
            );
            const p: ResearchRequest = {
                plan: "对比两份资料",
                approved: true,
                pages: [first, second],
                sources: [],
                modelPk: model.id,
                configurationId: model.configurationId!,
                web: false,
                search: null,
                spaceId: null,
                conversationId: "r",
                revision: 0,
                branchRevision: 0,
            };
            const routes = new Routes<AppEnv>();
            const app = new Hono<AppEnv>();
            app.use("*", responseMiddleware);
            registerResearchRoutes(
                routes,
                {
                    store,
                    origin: "http://localhost",
                    auth: {} as AppDeps["auth"],
                },
                service,
            );
            routes.mount(app, [
                async (c, next) => {
                    c.set(
                        "user",
                        c.req.header("x-test-viewer") ? SECOND_USER : TEST_USER,
                    );
                    await next();
                },
            ]);
            await run(service.tasks, store, p, out, service, app);
        },
    );
}
function amend(app: Hono<AppEnv>, taskId: string, revision: number, scope: ResearchScope, headers: Record<string, string> = {}) {
    return app.request(`/api/ai/research/${taskId}/control`, {
        method: "POST", headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ scope, requestKey: "research-edit", revision, paused: false }),
    });
}
const request = (payload: ResearchRequest, maxCalls = 4) => ({
    kind: "research",
    payload,
    requestKey: "key",
    confirmUnknownCost: true,
    budget: { maxCalls },
});
it("逐跳校验源站，禁止跳往相似域名或其他端口", async () => {
    for (const other of [
        "https://a.example.org.evil.com/",
        "https://a.example.org:8443/",
        "http://a.example.org/",
    ]) {
        const urls: string[] = [];
        const root = "https://a.example.org";
        await expect(
            fetchWebpage(root, {
                allowedOrigins: new Set([root]),
                allowDnsLookup: false,
                fetchFn: async (input) => {
                    urls.push(String(input));
                    return Response.redirect(
                        urls.length === 1 ? root + "/next" : other,
                    );
                },
            }),
        ).rejects.toThrow("超出允许站点");
        expect(urls).toEqual([root + "/", root + "/next"]);
    }
});
it("预算耗尽后不再访问下一站，部分证据可幂等保存，隔离其他用户", () =>
    fixture(async (tasks, store, p, out) => {
        const t = await tasks.submit(user, request(p, 1));
        const result = await tasks.wait(user, t.taskId);
        expect(out).toEqual([first]);
        expect(result.status).toBe("partial");
        expect(result.attempts[0].costMicros).toBeNull();
        await store.nativeTransaction((db) => {
            expect(() => saveReport(db, SECOND_USER.id, t.taskId, 2)).toThrow();
            expect(readRecord(db, user, t.taskId).messageId).toBeTruthy();
            const mid = saveReport(db, user, t.taskId, 3);
            expect(saveReport(db, user, t.taskId, 4)).toBe(mid);
            const row = db
                .prepare("select status,content from ai_messages where id=?")
                .get(mid);
            expect(row?.status).toBe("interrupted");
            expect(row?.content).toContain("调用预算耗尽");
            expect(row?.content).not.toContain("第一份独立证据");
            expect(readRecord(db, user, t.taskId).state.evidence[0].text).toBe(
                "第一份独立证据",
            );
        });
    }));
it("暂停、修改方向并删站后仅向确认的服务商发送保留证据，结算 token", async () => {
    const gate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    await fixture(
        async (tasks, store, p, out, _service, app) => {
            const { taskId } = await tasks.submit(user, request(p));
            await started.promise;
            await store.nativeTransaction((db) => {
                controlResearch(db, user, taskId, 0, true);
                expect(() =>
                    controlResearch(db, user, taskId, 0, false),
                ).toThrow();
                expect(() =>
                    controlResearch(db, user, taskId, 1, false, {
                        ...p,
                        pages: ["https://evil.org/"],
                    }),
                ).toThrow();
            });
            gate.resolve();
            const approved = await confirmTestCharge(headers => amend(app, taskId, 1, {
                plan: "仅查首站", sources: [], pages: [first], web: false,
            }, headers));
            expect(approved.status).toBe(200);
            const t = await tasks.wait(user, taskId);
            expect(t.attempts.at(-1)?.inputTokens).toBe(42);
            expect(t.status).toBe("succeeded");
            expect(out.filter((url) => url === first)).toHaveLength(1);
            expect(out).not.toContain(second);
            expect(out.at(-1)).toBe(
                "https://api.example.com/v1/chat/completions",
            );
            const s = await store.nativeTransaction(
                (db) => readRecord(db, user, taskId).state,
            );
            expect(report(s)).toContain("根据证据推断 [W1]");
            expect(s.request.plan).toBe("仅查首站");
        },
        async (url) => {
            if (url === first) {
                started.resolve();
                await gate.promise;
                return source();
            }
            return analysis();
        },
    );
});
it("综合请求只返回异步受理时保留编号和未决占额，同键不重发", () =>
    fixture(async (tasks, _store, p, out) => {
        const submitted = await tasks.submit(user, request(p));
        const task = await tasks.wait(user, submitted.taskId);
        expect(task.status).toBe("unknown");
        expect(task.attempts.at(-1)).toMatchObject({ status: "unknown", upstreamId: "job-202" });
        expect(task.attempts.map(attempt => attempt.status)).toEqual(["settled", "settled", "unknown"]);
        // Neither page fetch nor the accepted synthesis supplied a monetary receipt.
        expect(await tasks.usage(user)).toMatchObject({ calls: p.pages.length + 1, possibleCalls: 0, outstanding: p.pages.length + 1 });
        expect((await tasks.submit(user, request(p))).taskId).toBe(submitted.taskId);
        expect(out.filter(url => url.endsWith("/chat/completions"))).toHaveLength(1);
    }, url => url.endsWith("/chat/completions")
        ? Response.json({ id: "job-202", status: "pending" }, { status: 202 }) : source()));

it("网络断开后保留已完成证据，不重复收费或继续转发", () =>
    fixture(
        async (tasks, store, p, out) => {
            const { taskId } = await tasks.submit(user, request(p));
            expect((await tasks.wait(user, taskId)).status).toBe("unknown");
            expect(out).toEqual([first, second]);
            expect((await tasks.submit(user, request(p))).taskId).toBe(taskId);
            expect(
                await store.nativeTransaction(
                    (db) => readRecord(db, user, taskId).state.evidence[0]?.url,
                ),
            ).toBe(first);
        },
        (url) => {
            if (url === second) throw new Error("network");
            return source();
        },
    ));
it("取消时忽略迟到结果，停止派发", async () => {
    const gate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    await fixture(
        async (tasks, store, p, out) => {
            const { taskId } = await tasks.submit(user, request(p));
            await started.promise;
            await tasks.cancel(user, taskId);
            gate.resolve();
            await tasks.wait(user, taskId);
            expect(out).toEqual([first]);
            expect(
                await store.nativeTransaction(
                    (db) => readRecord(db, user, taskId).state.evidence,
                ),
            ).toEqual([]);
        },
        async () => {
            started.resolve();
            await gate.promise;
            return source();
        },
    );
});
it("全网无授权、模型版本变更和硬费用限额均在外发前拒绝", () =>
    fixture(async (tasks, _store, p, out) => {
        await expect(
            tasks.submit(user, request({ ...p, web: true })),
        ).rejects.toThrow();
        await expect(
            tasks.submit(user, request({ ...p, configurationId: "old" })),
        ).rejects.toThrow();
        const t = await tasks.submit(user, {
            ...request(p),
            budget: { maxCostMicros: 1 },
        });
        await tasks.wait(user, t.taskId);
        expect(out).toEqual([]);
    }));
async function jointSources(service: AiService, store: DatabaseStore, p: ResearchRequest) {
    await service.webSearch.saveAdminConfig("admin-1", {
        providerType: "searxng",
        enabled: true,
        baseUrl: "https://search.example.org",
    });
    p.web = true;
    p.search = channel(
        await service.webSearch.resolveActiveExternalConfig(),
    );
    p.pages = [];
    p.plan = "产量";
    p.sources = [{ sourceId: "s", versionId: "v", revision: 1 }];
    await store.nativeTransaction((db) => {
        db.prepare(
            "insert into ai_spaces(id,user_id,name,created_at,updated_at) values('space',?,'样本',1,1)",
        ).run(user);
        db.prepare(
            "insert into ai_sources(id,user_id,space_id,title,revision,current_id,updated_at) values('s',?,'space','私有资料',1,'v',1)",
        ).run(user);
        db.prepare(
            "insert into ai_source_versions(id,user_id,title,kind,digest,size,characters,chunks,gaps,extractor,created_at) values('v',?,'私有资料','text','sum',18,6,1,'[]','text',1)",
        ).run(user);
        db.exec(
            "insert into ai_source_links(source_id,version_id,version) values('s','v',1); insert into ai_source_chunks(id,version_id,ordinal,start,location,body) values('chunk','v',0,0,'第一段','内部产量上升'); insert into ai_messages(id,conversation_id,role,content,created_at) values('old','r','user','不应外发的对话',1)",
        );
    });
}

it.each(["网页", "搜索"])("%s 仅受理时不核销、不继续综合，保留上游编号并防重", mode =>
    fixture(async (tasks, store, p, out, service) => {
        await jointSources(service, store, p);
        if (mode === "网页") {
            p.pages = [first];
            p.web = false;
            p.search = null;
        }
        const { taskId } = await tasks.submit(user, request(p));
        const task = await tasks.wait(user, taskId);
        expect(task.status).toBe("unknown");
        expect(task.attempts).toMatchObject([{ status: "unknown", upstreamId: "external-202" }]);
        expect((await tasks.usage(user))).toMatchObject({ calls: 1, possibleCalls: 0 });
        expect((await tasks.submit(user, request(p))).taskId).toBe(taskId);
        expect(out).toHaveLength(1);
        expect(out[0]).toContain(mode === "网页" ? first : "/search?");
    }, () => Response.json({ job_id: "external-202" }, { status: 202 })));

it.each(["保留", "移除", "暂停再继续"])("首跳在途时%s重定向网页，不重放首跳或向已移除地址派发", async change => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const redirected = first + "/redirect";
    await fixture(async (tasks, store, p, out, service, app) => {
        await jointSources(service, store, p);
        p.pages = [first];
        p.web = false;
        p.search = null;
        if (change === "暂停再继续") vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
        const { taskId } = await tasks.submit(user, request(p, 3));
        await started.promise;
        const removed = change === "移除";
        const scope = { plan: p.plan, sources: removed ? p.sources : [], pages: removed ? [] : [first], web: false };
        try {
            if (change === "暂停再继续") {
                await store.nativeTransaction(db => controlResearch(db, user, taskId, 0, true));
                release.resolve();
                await vi.waitFor(async () => expect((await tasks.get(user, taskId)).attempts[0].status).toBe("settled"));
                await vi.advanceTimersByTimeAsync(WEBPAGE_FETCH_TIMEOUT_MS + 500);
                expect(out).toEqual([first]);
            }
            const response = await amend(app, taskId, change === "暂停再继续" ? 1 : 0, scope);
            expect(response.status).toBe(200);
        } finally {
            release.resolve();
            if (change === "暂停再继续") vi.useRealTimers();
        }
        const done = await tasks.wait(user, taskId);
        expect(out).toEqual([first, ...(removed ? [] : [redirected]), "https://api.example.com/v1/chat/completions"]);
        expect(done.status).toBe("succeeded");
    }, async (url, init) => {
        if (url === first) {
            started.resolve();
            await release.promise;
            return Response.redirect(redirected);
        }
        if (url === redirected) return source();
        expect(String(init?.body).includes("内部产量上升")).toBe(change === "移除");
        const refs = [change === "移除" ? "S1" : "W1"];
        return Response.json({ choices: [{ message: { content: JSON.stringify({ analysis: [{ text: "结论", refs }], disputes: [], uncovered: "" }) } }] });
    });
});

it.each(["收窄资料", "更改计划", "关闭联网"])("搜索在途时%s，只合并仍获授权的结果", async (change) => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let body = "";
    await fixture(
        async (tasks, store, p, out, service, app) => {
            await jointSources(service, store, p);
            const { taskId } = await tasks.submit(user, request(p));
            await started.promise;
            try {
                const scope = {
                    plan: change === "更改计划" ? "新计划" : p.plan,
                    sources: change === "关闭联网" ? p.sources : [],
                    pages: [],
                    web: change !== "关闭联网",
                };
                const response = await amend(app, taskId, 0, scope);
                expect(response.status).toBe(200);
            } finally {
                release.resolve();
            }
            await tasks.wait(user, taskId);
            const s = await store.nativeTransaction((db) => readRecord(db, user, taskId).state);
            const queries = out.filter((url) => url.includes("/search?"))
                .map((url) => new URL(url).searchParams.get("q"));
            expect(queries).toEqual(change === "更改计划" ? ["产量", "新计划"] : ["产量"]);
            expect(s.completed.includes("search")).toBe(change !== "关闭联网");
            expect(body.includes("内部产量上升")).toBe(change === "关闭联网");
            expect(body.includes("首次检索内容")).toBe(change === "收窄资料");
            expect(body.includes("新方向内容")).toBe(change === "更改计划");
        },
        async (url, init) => {
            if (url.includes("/search?")) {
                started.resolve();
                await release.promise;
                const initial = new URL(url).searchParams.get("q") === "产量";
                return Response.json({ results: [{
                    title: "参考", url: "https://example.org",
                    content: initial ? "首次检索内容" : "新方向内容",
                }] });
            }
            body = String(init?.body);
            return analysis();
        },
    );
});

it("研究按模型容量预留并发送推理输出上限", async () => {
    let body = "";
    await fixture(
        async (tasks, store, p, _out, service) => {
            await store.nativeTransaction((db) => db.prepare(
                "UPDATE ai_models SET metadata_json=json_patch(metadata_json, ?) WHERE id=?",
            ).run(JSON.stringify({ contextLength: 4096, strictReasoning: true }), p.modelPk));
            p.configurationId = (await service.listModels(user))[0].configurationId!;
            const { taskId } = await tasks.submit(user, request(p));
            expect((await tasks.wait(user, taskId)).status).toBe("succeeded");
            expect(JSON.parse(body)).toMatchObject({ max_completion_tokens: 1024 });
            expect(JSON.parse(body)).not.toHaveProperty("max_tokens");
        },
        (url, init) => {
            if (!url.endsWith("/chat/completions")) return source();
            body = String(init?.body);
            return analysis();
        },
    );
});

it("联合研究只把计划交给全网搜索，冲突双方可核验，保存消息保留原文锚点", async () => {
    let modelPayload = "";
    let replay = "";
    await fixture(
        async (tasks, store, p, out, service) => {
            await jointSources(service, store, p);
            const { taskId } = await tasks.submit(user, request(p));
            const t = await tasks.wait(user, taskId);
            expect(t.status).toBe("succeeded");
            expect(out).toEqual([
                "https://search.example.org/search?q=" +
                    encodeURIComponent("产量") +
                    "&format=json",
                "https://api.example.com/v1/chat/completions",
            ]);
            expect(modelPayload).toContain("内部产量上升");
            expect(modelPayload).not.toContain("不应外发的对话");
            const mid = await store.nativeTransaction((db) => {
                const mid = readRecord(db, user, taskId).messageId!;
                expect(saveReport(db, user, taskId, 5)).toBe(mid);
                const row = db
                    .prepare(
                        "select content,context_json from ai_messages where id=?",
                    )
                    .get(mid)!;
                expect(row.content).toContain("上升 [S1]；下滑 [W1]");
                expect(
                    JSON.parse(String(row.context_json)).citations[0],
                ).toMatchObject({
                    chunkId: "chunk",
                    versionId: "v",
                    sourceId: "s",
                });
                expect(row.content).not.toContain("内部产量上升");
                expect(row.content).not.toContain("私有资料");
                expect(JSON.parse(String(row.context_json))).toMatchObject({
                    spaceId: null,
                    verification: "verified",
                    references: [{ type: "source", id: "s", versionId: "v", revision: 1 }],
                });
                saveBackground(db, user, "r", {
                    expectedRevision: 0,
                    expectedBranchRevision: 1,
                    summary: { throughId: mid, text: "旧摘要内部产量上升" },
                }, Date.now());
                expect(readBackground(db, user, "r", Date.now()).summary?.valid).toBe(true);
                db.exec("delete from ai_source_links where source_id='s'");
                expect(readBackground(db, user, "r", Date.now()).summary?.valid).not.toBe(true);
                return mid;
            });
            await expect(tasks.get(user, taskId)).rejects.toThrow();
            expect(await service.searchConversationMessages(user, "r", "内部产量上升")).toEqual([]);
            expect(await service.searchConversationMessages(user, "r", "私有资料")).toEqual([]);
            expect(await service.searchConversationMessages(user, "r", "内外口径不同")).toMatchObject([{ messageId: mid }]);
            await collectChatStream(service.streamChat(user, {
                conversationId: "r",
                expectedBranchRevision: 1,
                expectedRevision: 1,
                parentMessageId: mid,
                message: "现在继续",
            }));
            expect(replay).toContain("现在继续");
            expect(replay).not.toMatch(/内部产量上升|旧摘要|内外口径不同/);
        },
        (url, init) => {
            if (url.startsWith("https://search.example.org"))
                return Response.json({
                    results: [
                        {
                            title: "行业资料",
                            url: "https://example.org",
                            content: "公开产量下滑",
                        },
                    ],
                });
            if (modelPayload) {
                replay = String(init?.body);
                return sseResponse([sseContent("新回答"), SSE_DONE]);
            }
            modelPayload = String(init?.body);
            return Response.json({
                choices: [
                    {
                        message: {
                            content: JSON.stringify({
                                analysis: [{ text: "内外口径不同", refs: ["S1", "W1"] }],
                                disputes: [{
                                    left: { text: "上升", refs: ["S1"] },
                                    right: { text: "下滑", refs: ["W1"] },
                                }],
                                uncovered: "",
                            }),
                        },
                    },
                ],
            });
        },
    );
});
const supported = { text: "收入上升", refs: ["W1"] };
const missing = { text: "成本下降", refs: [] };
it.each([
    { analysis: [supported, missing], disputes: [] },
    { analysis: [{ ...supported, text: "收入上升。成本下降。" }], disputes: [] },
    { analysis: [supported], disputes: [{ left: supported, right: missing }] },
    { analysis: [supported], disputes: [{ left: missing, right: supported }] },
    { analysis: "收入上升 [W1]。成本下降。", disputes: "甲称盈利，乙称亏损" },
])("论断或争议缺少依据时任务和消息均为部分报告 %#", (claims) =>
    fixture(
        async (tasks, store, p) => {
            const { taskId } = await tasks.submit(user, request(p));
            expect((await tasks.wait(user, taskId)).status).toBe("partial");
            await store.nativeTransaction((db) => {
                const mid = readRecord(db, user, taskId).messageId!;
                expect(saveReport(db, user, taskId, 5)).toBe(mid);
                const row = db.prepare("select status,context_json from ai_messages where id=?").get(mid)!;
                expect(row.status).toBe("interrupted");
                expect(JSON.parse(String(row.context_json)).verification).toBe("partial");
            });
        },
        (url) => url.endsWith("/chat/completions")
            ? Response.json({ choices: [{ message: { content: JSON.stringify({ ...claims, uncovered: "" }) } }] })
            : source(),
    ));

it("部分报告只保存缺口原因，不复制资料标题、网址参数、提取与模型返回的私密信息", () =>
    fixture(
        async (tasks, store, p) => {
            p.pages = [first + "?token=secret"];
            p.sources = [{ sourceId: "s", versionId: "v", revision: 1 }];
            await store.nativeTransaction((db) => {
                db.prepare("insert into ai_spaces(id,user_id,name,created_at,updated_at) values('space',?,'样本',1,1)").run(user);
                db.prepare("insert into ai_sources(id,user_id,space_id,title,revision,current_id,updated_at) values('s',?,'space','私有标题',1,'v',1)").run(user);
                db.prepare("insert into ai_source_versions(id,user_id,title,kind,digest,size,characters,chunks,gaps,extractor,created_at) values('v',?,'私有标题','text','sum',18,6,2,?,'text',1)").run(user, JSON.stringify(["提取机密"]));
                db.exec("insert into ai_source_links(source_id,version_id,version) values('s','v',1); insert into ai_source_chunks(id,version_id,ordinal,start,location,body) values('chunk','v',0,0,'第一段','内部产量上升'),('chunk2','v',1,6,'第二段','新数据')");
            });
            const { taskId } = await tasks.submit(user, request(p));
            expect((await tasks.wait(user, taskId)).status).toBe("partial");
            await store.nativeTransaction((db) => {
                const mid = readRecord(db, user, taskId).messageId!;
                expect(saveReport(db, user, taskId, 5)).toBe(mid);
                const row = db.prepare("select content,projection from ai_messages where id=?").get(mid)!;
                expect(row.content).toContain("检索 1/2 段");
                expect(row.content).toContain("正文节选");
                expect(row.content).toContain("模型指出仍有未覆盖内容");
                expect(JSON.stringify(row)).not.toMatch(/私有标题|token=|secret|提取机密|模型机密|8\.8\.8\.8/);
            });
        },
        (url) => url.endsWith("/chat/completions")
            ? Response.json({ choices: [{ message: { content: JSON.stringify({ analysis: [supported], disputes: [], uncovered: "模型机密" }) } }] })
            : new Response("证据".repeat(1200), { headers: { "Content-Type": "text/plain" } }),
    ));

it("限站的跳转逐次计量，虚构引用不能作为核验报告", () =>
    fixture(
        async (tasks, store, p, out) => {
            p.pages = [first];
            const { taskId } = await tasks.submit(user, request(p));
            const t = await tasks.wait(user, taskId);
            expect(out).toEqual([
                first,
                first + "/redirect",
                "https://api.example.com/v1/chat/completions",
            ]);
            expect(t.attempts.map((a) => a.providerId)).toEqual([
                "https://8.8.8.8",
                "https://8.8.8.8",
                t.providerId,
            ]);
            expect(t.status).toBe("partial");
            const state = await store.nativeTransaction(
                (db) => readRecord(db, user, taskId).state,
            );
            expect(state.analysis).toBeUndefined();
            expect(state.gaps.join("")).toContain("引用未通过核验");
        },
        (url) =>
            url === first
                ? Response.redirect(first + "/redirect")
                : url.endsWith("/chat/completions")
                  ? Response.json({
                        choices: [
                            {
                                message: {
                                    content: JSON.stringify({
                                        analysis: [{ text: "虚构", refs: ["W2"] }],
                                        disputes: [],
                                        uncovered: "",
                                    }),
                                },
                            },
                        ],
                    })
                  : source(),
    ));
it("研究历史只隐藏已失效资料对应的计划，保留同对话其他报告", () =>
    fixture(async (tasks, store, p, _out, service, app) => {
        const firstTask = await tasks.submit(user, request(p));
        await tasks.wait(user, firstTask.taskId);
        const current = await store.nativeTransaction((db) =>
            db.prepare("select revision,branch_revision from ai_conversations where id='r'").get()!,
        );
        await jointSources(service, store, p);
        const secondTask = await tasks.submit(user, {
            ...request({ ...p, plan: "保密计划", web: false, search: null, pages: [first],
                revision: Number(current.revision), branchRevision: Number(current.branch_revision) }),
            requestKey: "second",
        });
        await tasks.wait(user, secondTask.taskId);
        const history = async () => (await (await app.request("/api/ai/research/history/r")).json()).data;
        expect(await history()).toHaveLength(2);
        await store.nativeTransaction((db) => db.exec("delete from ai_source_links where source_id='s'"));
        expect(await history()).toEqual([{ taskId: firstTask.taskId, plan: "对比两份资料", createdAt: expect.any(Number) }]);
        expect((await app.request("/api/ai/research/" + firstTask.taskId)).status).toBe(200);
    }));

it("研究自动写入一次，非所有者不可见，清理运行记录后仍可查看完整报告", () =>
    fixture(async (tasks, store, p, _out, _service, app) => {
        const { taskId } = await tasks.submit(user, request(p));
        await tasks.wait(user, taskId);
        const path = "/api/ai/research/" + taskId;
        const history = "/api/ai/research/history/r";
        const other = { headers: { "x-test-viewer": "other" } };
        expect((await (await app.request(history)).json()).data[0]).toMatchObject({
            taskId, plan: p.plan,
        });
        expect((await (await app.request(history, other)).json()).data).toEqual(
            [],
        );
        expect((await app.request(path, other)).status).toBe(404);
        expect(
            (await app.request(path + "/save", { ...other, method: "POST" }))
                .status,
        ).toBe(404);
        const response = await app.request(path);
        expect(response.status).toBe(200);
        const progress = (await (await app.request(path + "?view=progress")).json()).data;
        expect(progress).toMatchObject({ status: "succeeded", evidenceCount: 2 });
        expect(progress).not.toHaveProperty("request");
        expect(progress).not.toHaveProperty("evidence");
        expect(progress).not.toHaveProperty("report");
        const record = (await response.json()).data;
        expect(record.report).toContain("根据证据推断 [W1]");
        expect(record.messageId).toBeTruthy();
        const saved = await app.request(path + "/save", { method: "POST" });
        expect((await saved.json()).data.messageId).toBe(record.messageId);
        await store.nativeTransaction((db) => {
            redact(db, taskId);
            const rows = db.prepare("select id,content,context_json,parts_json from ai_messages where task_id=?").all(taskId);
            expect(rows).toHaveLength(1);
            const [row] = rows;
            expect(row.id).toBe(record.messageId);
            expect(row.content).toContain("根据证据推断 [W1]");
            expect(JSON.parse(String(row.context_json))).toMatchObject({ verification: "verified", expectedCalls: 3 });
            expect(JSON.parse(String(row.parts_json))).toMatchObject([
                { type: "research-report", taskId, title: p.plan, evidenceCount: 2 },
                { type: "sources", sources: [{ url: first }, { url: second }] },
            ]);
            expect(db.prepare("select active_leaf_message_id,branch_revision from ai_conversations where id='r'").get())
                .toMatchObject({ active_leaf_message_id: record.messageId, branch_revision: 1 });
        });
        expect((await app.request(path)).status).toBe(404);
    }));

it("没有成果写入权限时不自动保存，恢复权限后仍禁止覆盖变更后的分支", () =>
    fixture(async (tasks, store, p, _out, _service, app) => {
        vi.stubEnv("AI_ROLLOUT", "*=send,artifacts=read");
        let taskId: string;
        try {
            ({ taskId } = await tasks.submit(user, request(p)));
            expect((await tasks.wait(user, taskId)).status).toBe("succeeded");
            await store.nativeTransaction((db) => {
                expect(readRecord(db, user, taskId).messageId).toBeNull();
                db.exec("update ai_conversations set branch_revision=1 where id='r'");
            });
        } finally {
            vi.unstubAllEnvs();
        }
        const path = "/api/ai/research/" + taskId;
        expect(
            (await app.request(path + "/save", { method: "POST" })).status,
        ).toBe(409);
    }));

it.each([
    { original: false, refs: [["S1"]], verified: false },
    { original: true, refs: [["S1"]], verified: false },
    { original: true, refs: [["S1"], ["S2"]], verified: false },
    { original: true, refs: [["S1", "S2"]], verified: true },
])("AI 转述仅作线索，原件=$original，推断引用=$refs", async ({ original, refs, verified }) => {
    let sent: { generated: boolean; text: string }[] = [];
    await fixture(
        async (tasks, store, p, _out, _service, app) => {
            p.pages = [];
            p.plan = "产量";
            p.spaceId = "lab";
            await store.nativeTransaction((db) => {
                db.prepare("insert into ai_spaces(id,user_id,name,created_at,updated_at) values('lab',?,'实验室',1,1)").run(user);
                db.exec("update ai_conversations set space_id='lab' where id='r'");
                for (const id of original ? ["ai", "raw"] : ["ai"]) {
                    const version = id + "1";
                    p.sources.push({ sourceId: id, versionId: version, revision: 1 });
                    db.prepare("insert into ai_sources(id,user_id,space_id,title,revision,current_id,updated_at) values(?,?,'lab',?,1,?,1)").run(id, user, id, version);
                    db.prepare("insert into ai_source_versions(id,user_id,title,kind,digest,size,characters,chunks,gaps,extractor,created_at,generated) values(?,?,?,?,?,18,6,1,'[]','text',1,?)").run(
                        version, user, id, id === "ai" ? "answer" : "text", id,
                        id === "ai" ? JSON.stringify({
                            messageId: "origin", conversationId: "r", modelId: "m", providerId: "p",
                            evidence: [{ id: "raw", versionId: "raw1" }],
                        }) : null,
                    );
                    db.prepare("insert into ai_source_links(source_id,version_id,version) values(?,?,1)").run(id, version);
                    db.prepare("insert into ai_source_chunks(id,version_id,ordinal,start,location,body) values(?,?,0,0,'第一段',?)").run(id, version, id + "产量上升");
                }
            });
            const { taskId } = await tasks.submit(user, request(p));
            const t = await tasks.wait(user, taskId);
            expect(t.status).toBe(verified ? "succeeded" : "partial");
            expect(sent[0]).toMatchObject({ generated: true, text: "ai产量上升" });
            if (original) expect(sent[1]).toMatchObject({ generated: false, text: "raw产量上升" });
            const path = "/api/ai/research/" + taskId;
            const record = (await (await app.request(path)).json()).data;
            expect(record.report).toContain("不计入独立佐证");
            if (!verified) expect(record.report).toContain("缺少独立原始证据，未核验");
            await store.nativeTransaction((db) => {
                const mid = saveReport(db, user, taskId, 3);
                const row = db.prepare("select context_json from ai_messages where id=?").get(mid)!;
                const ctx = JSON.parse(String(row.context_json));
                expect(ctx.spaceId).toBe("lab");
                expect(ctx.retrieved[0].generated).toBe(true);
                expect(ctx.verification).toBe(verified ? "verified" : "partial");
                expect(ctx.citations.map((c: {generated: boolean}) => c.generated)).toEqual(verified ? [true, false] : []);
                db.exec("update ai_conversations set space_id=null where id='r'");
            });
            expect((await app.request(path)).status).toBe(404);
        },
        (_url, init) => {
            sent = JSON.parse(JSON.parse(String(init?.body)).messages[1].content).evidence;
            return Response.json({ choices: [{ message: { content: JSON.stringify({
                analysis: refs.map((keys, index) => ({ text: index ? "另一结论" : "趋势上升", refs: keys })),
                disputes: [], uncovered: "",
            }) } }] });
        },
    );
});
