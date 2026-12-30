import type { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { defaultAiBlobStore } from "./attachments.ts";
import { prepareChat } from "./chat-plan.ts";
import { stageTurn } from "./chat-persistence.ts";
import { ActiveStreamTracker } from "./active-stream-tracker.ts";
import { comparisonView } from "./comparison-store.ts";
import { AiConversationService } from "./conversation-service.ts";
import { readRecord, saveReport } from "./research-state.ts";
import { AiSpaceService } from "./space-service.ts";
import { AiTaskService } from "./task-service.ts";
import { expire, retentionMs } from "./task-state.ts";
import { AiTemporaryLeaseService } from "./temporary-lease-service.ts";
import { PNG_1X1_DATA_URL, SECOND_USER, TEST_USER, withAiService, withAiTestStore } from "./test-helpers.ts";

const owner = TEST_USER.id;
const foreign = SECOND_USER.id;
const start = 1_700_000_000_000;
const deadline = start + retentionMs;
const target = { providerId: "p", modelId: "m", authorizationVersion: "v1" };

function conversation(db: DatabaseSync) {
    db.prepare(`insert into ai_conversations(id,user_id,title,created_at,updated_at)
        values('c',?,'对话',?,?)`).run(owner, start, start);
    db.exec(`insert into ai_messages(id,conversation_id,role,content,created_at)
        values('q','c','user','保留的消息',1)`);
}
function seed(db: DatabaseSync, id: string, status: string, kind = "chat") {
    db.prepare(`insert into ai_tasks(id,user_id,key_hash,request_hash,kind,payload_json,target_json,
        provider_id,model_id,conversation_id,budget_json,confirmed,status,progress_json,result_id,reason,created_at,updated_at)
        values(?,?,?,'hash',?,'{"message":"原稿","question":{"id":"q"},"attachments":["副本"]}',?,
        'p','m','c','{}',1,?,'{"text":"进度"}','pointer','原因',?,?)`).run(
        id, owner, id, kind, JSON.stringify({ ...target, conversationId: "c", advance: { revision: 1 },
            recipients: [{ providerId: "second", modelId: "alternate", private: "副本" }, { providerId: "unused", modelId: "unused" }] }),
        status, start, start,
    );
}
function attempt(db: DatabaseSync, id: string, status: "unknown" | "settled") {
    db.prepare(`insert into ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,status,
        upper_micros,currency,price_version,upstream_id,images,prepared_at,dispatched_at,input_tokens)
        values(?,?,?,1,'second','alternate',?,100,'USD','version','receipt',0,?,?,7)`)
        .run(id, id, owner, status, start, start);
}

it("空闲服务无需新请求即可清理到期正文，未决派发凭证继续保留", () =>
    withAiTestStore(async (store) => {
        let now = deadline - 1;
        const tasks = new AiTaskService({ store, now: () => now });
        await store.nativeTransaction((db) => {
            conversation(db);
            seed(db, "idle", "unknown");
            attempt(db, "idle", "unknown");
        });
        const record = () => store.nativeTransaction((db) => db.prepare(
            "select payload_json,progress_json,request_hash,upstream_id from ai_tasks t join ai_task_attempts a on a.task_id=t.id where t.id='idle'",
        ).get());
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        try {
            await tasks.recover();
            expect((await record())?.payload_json).toContain("原稿");
            now = deadline;
            await vi.advanceTimersByTimeAsync(60_000);
            expect(await record()).toMatchObject({
                payload_json: null, progress_json: null, request_hash: null, upstream_id: "receipt",
            });
        } finally {
            await tasks.shutdown();
            vi.useRealTimers();
        }
    }));

it("首次非活动时间固定；缺价、未决及后续状态变更不续期，活动任务和已保存消息不清理", () =>
    withAiTestStore(async (store) => {
        await store.nativeTransaction((db) => {
            conversation(db);
            const terminal = ["succeeded", "failed", "cancelled", "partial", "unknown"];
            const active = ["queued", "running", "cancel_requested"];
            for (const status of [...terminal, ...active]) seed(db, status, status);
            attempt(db, "succeeded", "settled");
            attempt(db, "unknown", "unknown");
            db.prepare(`update ai_tasks set updated_at=?,status=case when id='failed' then 'partial' else status end`)
                .run(deadline - 1);
            expire(db, deadline - 1);
            expect(db.prepare("select count(*) n from ai_tasks where payload_json is not null").get()?.n).toBe(8);
            expire(db, deadline);
            expire(db, deadline + 1);
            const row = db.prepare("select * from ai_tasks where id=?");
            for (const id of terminal) {
                const t = row.get(id)!;
                expect(t).toMatchObject({ key_hash: id, terminal_at: start, payload_json: null, request_hash: null,
                    progress_json: null, result_id: null, reason: null, conversation_id: null, generation: 1 });
                if (id === "unknown" || id === "succeeded") {
                    expect(JSON.parse(String(t.target_json))).toEqual({ ...target,
                        recipients: [{ providerId: "second", modelId: "alternate" }] });
                    expect(db.prepare("select * from ai_task_attempts where task_id=?").get(id)).toMatchObject({
                        upstream_id: "receipt", upper_micros: 100, input_tokens: 7, cost_micros: null,
                    });
                } else expect(t.target_json).toBeNull();
            }
            for (const id of active) expect(row.get(id)?.payload_json).toContain("原稿");
            expect(db.prepare("select content from ai_messages where id='q'").get()?.content).toBe("保留的消息");
        });
    }));

it("跨越清理周期边界后原问题、事件及重复请求不可取，不会再次执行", () =>
    withAiTestStore(async (store) => {
        let now = start;
        let executions = 0;
        const tasks = new AiTaskService({ store, now: () => now });
        tasks.register("chat", {
            async authorize() { return target; },
            async execute(ctx) {
                executions++;
                await ctx.checkpoint({ text: "进度" });
                return { status: "failed" };
            },
        });
        try {
            const request = { kind: "chat", requestKey: "same", payload: { message: "原问题" } };
            const { taskId } = await tasks.submit(owner, request);
            const done = await tasks.wait(owner, taskId);
            expect(done).toMatchObject({ status: "failed", expiresAt: deadline });
            now = deadline - 1;
            expect(await tasks.originalQuestion(owner, taskId)).toEqual({ message: "原问题" });
            await expect(tasks.originalQuestion(foreign, taskId)).rejects.toMatchObject({ statusCode: 404 });
            expect((await tasks.submit(owner, request)).taskId).toBe(taskId);
            await expect(tasks.submit(owner, { ...request, payload: { message: "不同" } })).rejects.toMatchObject({ statusCode: 409 });
            now++;
            await expect(tasks.originalQuestion(owner, taskId)).rejects.toMatchObject({ statusCode: 404 });
            await expect(tasks.observe(owner, taskId).next()).rejects.toMatchObject({ statusCode: 404 });
            await expect(tasks.submit(owner, request)).rejects.toMatchObject({ statusCode: 409 });
            expect(await tasks.recent(owner)).toEqual([]);
            expect(executions).toBe(1);
        } finally {
            await tasks.shutdown();
        }
    }));

it("研究和比较直读在清理器运行前也必须过期，不能再保存报告或推进分支", () =>
    withAiTestStore(async (store) => {
        await store.nativeTransaction((db) => {
            conversation(db);
            seed(db, "study", "partial", "research");
            seed(db, "compare", "unknown", "comparison");
            db.prepare(`insert into ai_research(task_id,user_id,conversation_id,state,created_at)
                values('study',?,'c','{"reportVersion":2,"evidence":[{"text":"中间材料"}]}',?)`).run(owner, start);
            expect(readRecord(db, owner, "study", deadline - 1).state.evidence[0].text).toBe("中间材料");
            expect(() => readRecord(db, foreign, "study", deadline - 1)).toThrow("研究不存在");
            expect(comparisonView(db, owner, "c", "q", deadline - 1).tasks[0].progress).toEqual({ text: "进度" });
            expect(comparisonView(db, owner, "c", "q", deadline).tasks).toEqual([]);
            expect(() => saveReport(db, owner, "study", deadline)).toThrow("研究不存在");
            expect(db.prepare("select branch_revision from ai_conversations where id='c'").get()?.branch_revision).toBe(0);
            expire(db, deadline);
            expect(db.prepare("select state from ai_research").get()).toBeUndefined();
        });
    }));

it("范围变更拒绝活动任务，冻结未决写回，缺少金额不阻止整理，恢复对话不复活任务", () =>
    withAiTestStore(async (store) => {
        const service = new AiConversationService({ store, now: () => start + 1,
            getAiBlobs() { throw new Error("没有附件"); } });
        await store.nativeTransaction((db) => {
            conversation(db);
            seed(db, "in-flight", "queued");
            seed(db, "pending", "cancelled");
            attempt(db, "pending", "unknown");
            seed(db, "no-price", "succeeded");
            attempt(db, "no-price", "settled");
        });
        const convert = () => service.updateConversation(owner, "c", {
            historyEnabled: false, expectedRevision: 0, confirmTemporary: true,
        });
        await expect(service.deleteConversation(foreign, "c")).rejects.toMatchObject({ statusCode: 404 });
        await expect(convert()).rejects.toMatchObject({ statusCode: 409 });
        await store.nativeTransaction((db) => db.exec("update ai_tasks set status='cancelled' where id='in-flight'"));
        expect((await convert()).historyEnabled).toBe(false);
        await store.nativeTransaction((db) => {
            expect(db.prepare("select payload_json,generation from ai_tasks where id='pending'").get())
                .toMatchObject({ payload_json: null, generation: 1 });
            expect(db.prepare("select status,upper_micros from ai_task_attempts where id='pending'").get())
                .toMatchObject({ status: "unknown", upper_micros: 100 });
        });
        await service.updateConversation(owner, "c", { historyEnabled: true, expectedRevision: 1 });
        await service.deleteConversation(owner, "c");
        await service.restoreConversation(owner, "c");
        expect((await service.getConversation(owner, "c")).messages[0].content).toBe("保留的消息");
        await store.nativeTransaction((db) => {
            expect(db.prepare("select id from ai_tasks where payload_json is not null").get()).toBeUndefined();
            expect(db.prepare("select count(*) n from ai_task_attempts").get()?.n).toBe(2);
        });
    }));

it("删除空间也不能绕过范围保护；批量移出前冻结未决任务，不释放预占", () =>
    withAiTestStore(async (store) => {
        const spaces = new AiSpaceService(store, () => start);
        const space = await spaces.create(owner, { name: "研究" });
        await store.nativeTransaction((db) => {
            conversation(db);
            db.prepare("update ai_conversations set space_id=? where id='c'").run(space.id);
            seed(db, "busy", "running");
            seed(db, "pending", "unknown");
            attempt(db, "pending", "unknown");
        });
        const impact = await spaces.impact(owner, space.id);
        const remove = () => spaces.remove(owner, space.id, space.revision, impact.token);
        await expect(remove()).rejects.toMatchObject({ statusCode: 409 });
        await store.nativeTransaction((db) => {
            expect(db.prepare("select payload_json from ai_tasks where id='pending'").get()?.payload_json).toContain("原稿");
            db.exec("update ai_tasks set status='cancelled' where id='busy'");
        });
        expect((await remove()).detached).toBe(1);
        await store.nativeTransaction((db) => {
            expect(db.prepare("select payload_json from ai_tasks where id='pending'").get()?.payload_json).toBeNull();
            expect(db.prepare("select status,upper_micros from ai_task_attempts where id='pending'").get())
                .toMatchObject({ status: "unknown", upper_micros: 100 });
        });
    }));

it("暂存附件期间租约到期，不能写入消息或保留附件", () =>
    withAiService({ now: () => start, mock: { models: [{ id: "gpt-4o", supports_text: true,
        supports_vision: true, supports_streaming: true }] } }, async ({ store, service }) => {
        const plan = await prepareChat({ store, providers: service.providers,
            webSearch: service.webSearch, now: () => start }, owner, {
            message: "临时问题", historyEnabled: false,
            attachments: [{ id: "img", name: "one.png", mimeType: "image/png", type: "image", data: PNG_1X1_DATA_URL }],
        });
        await store.nativeTransaction((db) => {
            conversation(db);
            db.exec("update ai_conversations set history_enabled=0");
            db.prepare("insert into ai_temporary_leases(id,conversation_id,user_id,expires_at) values('holder','c',?,?)").run(owner, start + 1);
            seed(db, "in-flight", "running");
        });
        let now = start;
        const blobs = defaultAiBlobStore(store);
        const stage = (id: string) => stageTurn(store, blobs, plan, owner, "c", start, { id, now: () => now++ });
        await expect(stage("in-flight")).rejects.toMatchObject({ statusCode: 404 });
        await store.nativeTransaction((db) => {
            expire(db, now);
            db.prepare("update ai_temporary_leases set expires_at=?").run(now + 100);
        });
        await expect(stage("in-flight")).rejects.toMatchObject({ statusCode: 409 });
        await store.nativeTransaction((db) => {
            expect(db.prepare("select id from ai_messages where task_id='in-flight'").get()).toBeUndefined();
            expect(db.prepare("select id from ai_blobs").get()).toBeUndefined();
        });
    }));

it("活跃流只能延迟物理删除；临时租约到期后即使重新获取也不能恢复任务", () =>
    withAiTestStore(async (store) => {
        const activeStreams = new ActiveStreamTracker();
        const leases = new AiTemporaryLeaseService({ store, now: () => start, activeStreams });
        await store.nativeTransaction((db) => {
            conversation(db);
            db.exec("update ai_conversations set history_enabled=0");
            db.prepare("insert into ai_temporary_leases(id,conversation_id,user_id,expires_at) values('expired','c',?,?)").run(owner, start);
            seed(db, "old", "unknown");
            attempt(db, "old", "unknown");
        });
        activeStreams.register("c");
        const current = await leases.acquireTemporaryLease(owner, "c");
        await store.nativeTransaction((db) => {
            expect(db.prepare("select payload_json from ai_tasks where id='old'").get()?.payload_json).toBeNull();
            seed(db, "current", "running");
        });
        await leases.purgeTemporaryConversation(owner, "c", current.id);
        await store.nativeTransaction((db) => {
            expect(db.prepare("select status,payload_json from ai_tasks where id='current'").get())
                .toMatchObject({ status: "cancelled", payload_json: null });
            expect(db.prepare("select status from ai_task_attempts where id='old'").get()?.status).toBe("unknown");
        });
        await leases.finishStream("c");
    }));
