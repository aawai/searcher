import { AsyncLocalStorage } from "node:async_hooks";
import type { DatabaseSync } from "node:sqlite";
import type { AiCostConfirmation } from "@shared/ai/confirmation.ts";
import type { TaskBudget, TaskRequest } from "@shared/ai/tasks.ts";
import { AiServiceError } from "./errors.ts";
import { describePrice, snapshotPrice } from "./pricing.ts";
import type { TaskTarget } from "./task-executor.ts";
import { digest } from "./task-state.ts";

type CostRequest = { path: string; token?: string };
const currentRequest = new AsyncLocalStorage<CostRequest>();

// HTTP input can never opt itself into the trusted in-process executor path.
export function withCostRequest<T>(request: CostRequest, run: () => T): T {
    return currentRequest.run(request, run);
}

export class CostConfirmationRequired extends AiServiceError {
    readonly data: AiCostConfirmation;

    constructor(data: AiCostConfirmation) {
        super("请核对接收方和可能产生的费用", 428);
        this.data = data;
    }
}

function dataScope(kind: string, target: TaskTarget, payload: unknown) {
    if (target.disclosure) return target.disclosure.scope;
    const data = payload as { referenceIconAssetId?: string; mode?: string; purpose?: string; size?: string; sources?: unknown[] };
    switch (kind) {
        case "image-generation": return `生成图片：提示词和图片参数（${data.size}）`;
        case "image-editing": return `编辑图片：提示词、所选原图和图片参数（${data.size}）`;
        case "logo": return data.referenceIconAssetId ? "图标编辑：图标描述、风格和指定参考图" : "图标生成：图标描述和风格";
        case "capability.probe": {
            if (data.purpose === "nativeWebSearch") return "验证原生联网：实际搜索 example.com 并请求引用";
            if (data.purpose === "imageEditing") return "验证图片编辑：发送测试原图和提示词，实际生成图片";
            if (data.purpose === "imageGeneration") return "验证图片生成：发送测试提示词，实际生成图片";
            const purpose = { vision: "视觉输入", chat: "对话", reasoning: "推理", tools: "工具调用" };
            return `验证${purpose[data.purpose as keyof typeof purpose]}：发送单项测试内容`;
        }
        case "research": return "深度研究：问题、研究计划、获准的资料和网页内容";
        case "comparison": {
            const content = data.mode === "parallel" ? "多模型对比：向所列模型发送同一问题" : "跨模型转发：向所列模型发送问题与选中的回答";
            return data.sources?.length ? `${content}及所选 ${data.sources.length} 份资料全文` : content;
        }
        default: return "本次请求及选定的上下文";
    }
}

function receiver(db: DatabaseSync, providerId: string, modelId: string, now: number) {
    const row = db.prepare(`SELECT name,base_url,protocol,auth_mode,encrypted_api_key,scope FROM ai_providers WHERE id=?`).get(providerId);
    if (!row) {
        const provider = providerId === "public-web" ? "公开网页" : providerId.replace(/^search:/, "");
        return { provider, model: modelId, binding: [providerId, modelId], rate: null };
    }
    const rate = snapshotPrice(db, providerId, modelId, now);
    const address = new URL(String(row.base_url));
    return {
        provider: `${row.name} · ${address.origin}${address.protocol === "http:" ? "（HTTP 明文）" : ""}`,
        model: modelId,
        binding: [providerId, modelId, row.base_url, row.protocol, row.auth_mode, row.encrypted_api_key,
            row.scope, rate?.source, rate?.version, rate?.currency],
        rate,
    };
}

function conditions(db: DatabaseSync, target: TaskTarget, now: number) {
    const receivers = [receiver(db, target.providerId, target.modelId, now)];
    for (const { providerId, modelId } of target.recipients ?? []) {
        if (receivers.some((r) => r.binding[0] === providerId && r.model === modelId)) continue;
        receivers.push(receiver(db, providerId, modelId, now));
    }
    return { receivers, hash: digest(receivers.map((r) => r.binding)) };
}

// Only hashes are retained until acceptance. A restart loses an unaccepted challenge,
// never a task key or an acknowledgement of ordinary chat terms.
export class CostConsents {
    readonly #pending = new Map<string, { binding: string; expires: number }>();

    admit(db: DatabaseSync, userId: string, request: TaskRequest, requestHash: string,
        target: TaskTarget, budget: TaskBudget, now: number, publication: number): boolean {
        if (request.kind === "source-index") return false;
        const http = currentRequest.getStore();
        const { receivers, hash } = conditions(db, target, now);
        target.costRisk = hash;
        // A local refusal neither needs consent nor grants it for a future model call.
        if (request.kind === "chat" && target.localOnly && !http?.token) return false;
        if (!http) return request.confirmUnknownCost === true;

        const scope = dataScope(request.kind, target, request.payload);
        const eachTime = request.kind !== "chat" || !!target.disclosure?.eachTime;
        const risk = digest([hash, scope, target.disclosure?.spaceId, eachTime]);
        const binding = digest([publication, userId, http.path, requestHash, target.authorizationVersion, risk, budget]);
        if (http.token) {
            const approval = this.#pending.get(http.token);
            if (!approval || approval.expires <= now || approval.binding !== binding)
                throw new AiServiceError("本次确认已失效或调用条件已变化，请重新核对", 409);
            this.#pending.delete(http.token);
            if (!eachTime) db.prepare(`INSERT OR IGNORE INTO ai_cost_consents(user_id,risk_hash,created_at) VALUES(?,?,?)`)
                .run(userId, risk, now);
            return true;
        }
        if (!eachTime && db.prepare("SELECT 1 FROM ai_cost_consents WHERE user_id=? AND risk_hash=?").get(userId, risk))
            return true;

        const token = crypto.randomUUID();
        if (this.#pending.size >= 1024) this.#pending.delete(this.#pending.keys().next().value!);
        this.#pending.set(token, { binding, expires: now + 5 * 60_000 });
        const details = request.payload as { size?: string; quality?: string };
        const recipients = receivers.map(({ provider, model, rate }, index) => {
            const price = describePrice(rate, index === 0 ? {
                inputTokens: target.disclosure?.estimatedInput,
                ...(budget.maxImages ? { images: budget.maxImages, size: details?.size, quality: details?.quality } : {}),
            } : undefined);
            return { provider, model, price };
        });
        throw new CostConfirmationRequired({
            kind: "ai-cost-confirmation", requestKey: request.requestKey, token, eachTime,
            recipients, scope, maximumCalls: budget.maxCalls, images: budget.maxImages,
        });
    }
}

export function checkCostConditions(db: DatabaseSync, target: TaskTarget, kind: string, now: number) {
    if (kind === "source-index") return;
    if (!target.costRisk || target.costRisk !== conditions(db, target, now).hash)
        throw new AiServiceError("服务商连接或计费条件已变化，请重新确认后再提交", 409);
}
