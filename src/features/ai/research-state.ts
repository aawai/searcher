import { projectMessage } from "@shared/ai/projection.ts";
import type { DatabaseSync } from "node:sqlite";
import * as v from "valibot";
import type {
    ResearchState,
    ResearchRequest,
    ResearchScope,
} from "@shared/ai/research.ts";
import type { MessageContentPart } from "@shared/ai/types.ts";
import type { MessageContext } from "@shared/ai/context.ts";
import { retentionMs } from "./task-state.ts";
import { AiServiceError } from "./errors.ts";
import {
    freezeSources,
    guardSources,
    searchSources,
    readSourceBatch,
} from "./source-read.ts";

export const id = v.pipe(v.string(), v.nonEmpty(), v.maxLength(256));
export const revision = v.pipe(v.number(), v.integer(), v.minValue(0));
export const scopeFields = {
    plan: v.pipe(v.string(), v.trim(), v.nonEmpty(), v.maxLength(2000)),
    sources: v.pipe(
        v.array(v.strictObject({ sourceId: id, versionId: id, revision })),
        v.maxLength(12),
    ),
    pages: v.pipe(
        v.array(v.pipe(v.string(), v.maxLength(2048), v.url())),
        v.maxLength(10),
    ),
    web: v.boolean(),
};
const schema = v.strictObject({
    ...scopeFields,
    conversationId: id,
    revision,
    branchRevision: revision,
    spaceId: v.nullable(id),
    modelPk: id,
    configurationId: id,
    search: v.nullable(v.strictObject({ name: id, version: id })),
    approved: v.literal(true),
});
export function parseResearch(payload: unknown): ResearchRequest {
    const res = v.safeParse(schema, payload);
    if (!res.success)
        throw new AiServiceError("请确认研究计划、接收方及资料范围");
    const p = res.output;
    if (!p.sources.length && !p.pages.length && !p.web)
        throw new AiServiceError("请选择研究来源");
    if (
        p.web !== !!p.search ||
        new Set(p.pages).size !== p.pages.length ||
        new Set(p.sources.map((s) => s.versionId)).size !== p.sources.length
    )
        throw new AiServiceError("研究范围无效");
    for (const page of p.pages) {
        const url = new URL(page);
        if (url.protocol !== "https:" || url.username || url.password)
            throw new AiServiceError("限站仅支持不含账号密码的 HTTPS 地址");
    }
    return p;
}
export function scopeOf(
    db: DatabaseSync,
    userId: string,
    p: ResearchRequest,
    branch = true,
) {
    const c = db
        .prepare(
            "select * from ai_conversations where user_id=? and id=? and deleted_at is null and history_enabled=1",
        )
        .get(userId, p.conversationId);
    if (!c) throw new AiServiceError("已保存的对话不存在", 404);
    if (
        c.space_id !== p.spaceId ||
        (branch &&
            (c.revision !== p.revision ||
                c.branch_revision !== p.branchRevision ||
                c.closed_at !== null))
    )
        throw new AiServiceError("对话或分支已更改，请重新确认", 409);
    if (
        branch &&
        p.spaceId &&
        (p.web || p.pages.length) &&
        db
            .prepare(
                "select 1 from ai_spaces where user_id=? and id=? and tool_preference='off'",
            )
            .get(userId, p.spaceId)
    )
        throw new AiServiceError("空间已关闭工具，无法读取网页", 409);
    return freezeSources(db, userId, p.spaceId, p.sources);
}
export function readRecord(db: DatabaseSync, userId: string, taskId: string, now = Date.now()) {
    const row = db
        .prepare(
            `select r.state,r.revision,r.message_id from ai_research r
             join ai_tasks t on t.id=r.task_id and t.user_id=r.user_id and t.conversation_id=r.conversation_id
             join ai_conversations c on c.id=r.conversation_id and c.user_id=r.user_id
             where r.task_id=? and r.user_id=? and t.payload_json is not null
             and (t.terminal_at is null or t.terminal_at>?) and c.history_enabled=1 and c.deleted_at is null`,
        )
        .get(taskId, userId, now - retentionMs);
    if (!row) throw new AiServiceError("研究不存在", 404);
    const state: ResearchState = JSON.parse(String(row.state));
    // Earlier reports used free-form gaps and did not verify individual claims.
    if (!state.reportVersion) {
        if (state.gaps.length || state.finished) {
            state.gaps = ["旧版报告未逐项核验，请重新研究"];
        }
        state.reportVersion = 2;
    }
    return {
        state,
        revision: Number(row.revision),
        messageId: row.message_id as string | null,
    };
}
export function persist(
    db: DatabaseSync,
    userId: string,
    taskId: string,
    state: ResearchState,
    change = false,
) {
    db.prepare(
        "update ai_research set state=?,revision=revision+? where user_id=? and task_id=?",
    ).run(JSON.stringify(state), Number(change), userId, taskId);
}
export function pageLabel(scope: ResearchScope, page: string) {
    return "网页 " + (scope.pages.indexOf(page) + 1);
}
// Page ordinals are relative to the approved list and can change on narrowing.
export function retainedGaps(state: ResearchState, next: ResearchScope, onlyPage?: string) {
    const gaps: string[] = [];
    for (const page of onlyPage ? [onlyPage] : next.pages) {
        const prefix = pageLabel(state.request, page) + "：";
        for (const gap of state.gaps) {
            if (gap.startsWith(prefix))
                gaps.push(pageLabel(next, page) + "：" + gap.slice(prefix.length));
        }
    }
    if (!onlyPage && state.completed.includes("search"))
        gaps.push(...state.gaps.filter((gap) => gap.startsWith("全网：")));
    return gaps;
}
export function narrow(state: ResearchState, next: ResearchScope) {
    const p = state.request;
    if (
        (next.web && !p.web) ||
        next.pages.some((u) => !p.pages.includes(u)) ||
        next.sources.some(
            (s) =>
                !p.sources.some(
                    (t) =>
                        s.sourceId === t.sourceId &&
                        s.versionId === t.versionId &&
                        s.revision === t.revision,
                ),
        )
    )
        throw new AiServiceError("运行中只能收窄范围，增加来源请重新研究", 409);
    const request = parseResearch({
        ...p,
        ...next,
        search: next.web ? p.search : null,
    });
    state.evidence = state.evidence.filter((e) =>
        e.page
            ? next.pages.includes(e.page)
            : e.query
              ? next.web && next.plan === p.plan
              : false,
    );
    state.completed = state.completed.filter(
        (k) =>
            next.pages.includes(k) ||
            (k === "search" && next.web && next.plan === p.plan),
    );
    state.gaps = retainedGaps(state, next);
    state.request = request;
    state.analysis = undefined;
    state.disputes = undefined;
}
export function gather(db: DatabaseSync, userId: string, s: ResearchState) {
    const scope = scopeOf(db, userId, s.request);
    guardSources(db, scope);
    for (const [index, version] of scope.versions.entries()) {
        const label = "资料 " + (index + 1);
        const single = { ...scope, versions: [version] };
        const matches = searchSources(db, single, s.request.plan, 2);
        const chunks = matches.length
            ? matches
            : readSourceBatch(db, single, version.versionId, 0, 1);
        if (!matches.length)
            s.gaps.push(
                label +
                    (chunks.length
                        ? "：未命中计划关键词，仅取首段"
                        : "：无可读文本"),
            );
        if (chunks.length < version.chunks)
            s.gaps.push(
                label +
                    "：检索 " +
                    chunks.length +
                    "/" +
                    version.chunks +
                    " 段",
            );
        if (version.gaps.length) s.gaps.push(label + "：资料提取不完整");
        for (const chunk of chunks) {
            const { text, index: ordinal, ...anchor } = chunk;
            const key = "S" + (s.evidence.length + 1);
            const excerpt = text.slice(0, 1200);
            if (excerpt.length < text.length)
                s.gaps.push(
                    label + "：第 " + (ordinal + 1) + " 段节选",
                );
            s.evidence.push({
                key,
                title: chunk.title,
                text: excerpt,
                anchor: { ...anchor, key, end: anchor.start + excerpt.length },
            });
        }
    }
    s.completed.push("local");
}
function evidenceIndex(s: ResearchState) {
    const section = (web: boolean) =>
        s.evidence
            .filter((e) => !!e.url === web)
            .map(
                (e) =>
                    "[" +
                    e.key +
                    "] " +
                    e.title.replace(/[\n\r]/g, " ").replaceAll("![", "!\\[") +
                    (e.anchor
                        ? " · v" +
                          e.anchor.version +
                          " " +
                          e.anchor.location +
                          (e.anchor.generated ? "（AI 生成）" : "")
                        : " · " + e.url),
            )
            .join("\n\n") || "没有可用证据";
    return [
        "## 资料索引",
        section(false),
        "## 网络证据",
        section(true),
    ];
}
// Source lists and excerpts belong to the separately authorized research view.
export function report(s: ResearchState, includeIndex = true) {
    return [
        "# " + (s.finished && !s.gaps.length ? "研究报告" : "部分研究报告"),
        s.request.plan,
        ...(includeIndex ? evidenceIndex(s) : []),
        ...(s.evidence.some((e) => e.anchor?.generated)
            ? ["AI 生成资料仅作转述，不计入独立佐证。"]
            : []),
        "## 推断",
        s.analysis || "未完成交叉分析",
        "## 争议",
        s.disputes || "尚未核验，不代表没有分歧",
        "## 未覆盖",
        s.gaps
            .concat(s.finished ? [] : ["任务未完成，后续步骤未核验"])
            .join("\n\n") || "范围外资料未检索",
    ].join("\n\n");
}
export function saveReport(
    db: DatabaseSync,
    userId: string,
    taskId: string,
    now: number,
    mode: "manual" | "commit" = "manual",
) {
    const { state: s, messageId } = readRecord(db, userId, taskId, now);
    const p = s.request;
    if (messageId) {
        scopeOf(db, userId, p, false);
        return messageId;
    }
    const scope = scopeOf(db, userId, p);
    if (!s.evidence.length) throw new AiServiceError("尚无可保存证据", 409);
    const task = db
        .prepare(
            "select status,provider_id,model_id from ai_tasks where user_id=? and id=?",
        )
        .get(userId, taskId);
    // The executor commits the report before the task's terminal update in the same transaction.
    if (!task || (mode === "commit"
        ? task.status !== "running" || !s.finished || s.paused
        : ["running", "queued", "cancel_requested"].includes(String(task.status))))
        throw new AiServiceError("请先停止研究", 409);
    if (mode === "manual" && task.status !== "succeeded" && task.status !== "partial")
        s.finished = false;
    const retrieved = s.evidence.flatMap((e) => (e.anchor ? [e.anchor] : []));
    const context: MessageContext = {
        spaceId: p.spaceId,
        mode: "combined",
        reading: "relevant",
        references: scope.versions.map((v) => ({
            type: "source",
            id: v.sourceId,
            title: v.title,
            version: v.version,
            versionId: v.versionId,
            revision: v.revision,
            policy: "once",
        })),
        retrieved,
        citations: retrieved.filter(({ key }) =>
            s.analysis?.includes("[" + key + "]") ||
            s.disputes?.includes("[" + key + "]"),
        ),
        coverage: scope.versions.map((v) => ({
            sourceId: v.sourceId,
            versionId: v.versionId,
            title: v.title,
            expected: v.chunks,
            processed: retrieved.filter((c) => c.versionId === v.versionId)
                .length,
            failed: [],
            gaps: v.gaps,
        })),
        memories: [],
        historyIds: [],
        recipient: String(task.provider_id),
        model: String(task.model_id),
        estimatedTokens: s.synthesis?.estimatedTokens ?? 0,
        capacity: s.synthesis?.capacity ?? null,
        reservedTokens: s.synthesis?.reservedTokens ?? 0,
        expectedCalls: Number(
            db
                .prepare(
                    "select count(*) n from ai_task_attempts where task_id=? and dispatched_at is not null",
                )
                .get(taskId)?.n,
        ),
        verification: s.finished && !s.gaps.length ? "verified" : "partial",
    };
    const mid = crypto.randomUUID();
    const body = report(s, false);
    const parts: MessageContentPart[] = [
        { type: "research-report", taskId, title: p.plan, evidenceCount: s.evidence.length },
    ];
    // Preserve web attribution without retaining excerpts, URL parameters or page titles.
    const sources = s.evidence.flatMap(({ key, url }) => {
        if (!url) return [];
        const { origin, hostname, pathname } = new URL(url);
        return [{ type: "web" as const, title: key + " · " + hostname, url: origin + pathname }];
    });
    if (sources.length) parts.push({ type: "sources", sources });
    db.prepare(
        "insert into ai_messages(id,conversation_id,parent_message_id,role,content,status,provider_id,model_id,task_id,context_json,parts_json,projection,input_tokens,output_tokens,created_at) select ?,id,active_leaf_message_id,'assistant',?,?,(select id from ai_providers where id=?),?,?,?,?,?,?,?,? from ai_conversations where id=? and user_id=?",
    ).run(
        mid,
        body,
        s.finished && !s.gaps.length ? "complete" : "interrupted",
        context.recipient,
        context.model,
        taskId,
        JSON.stringify(context),
        JSON.stringify(parts),
        projectMessage(
            "assistant",
            [p.plan, s.analysis, s.disputes].filter(Boolean).join("\n\n"),
        ),
        s.synthesis?.inputTokens ?? null,
        s.synthesis?.outputTokens ?? null,
        now,
        p.conversationId,
        userId,
    );
    db.prepare(
        "update ai_conversations set active_leaf_message_id=?,branch_revision=branch_revision+1,updated_at=? where id=? and user_id=?",
    ).run(mid, now, p.conversationId, userId);
    db.prepare(
        "update ai_research set message_id=? where task_id=? and user_id=?",
    ).run(mid, taskId, userId);
    return mid;
}
