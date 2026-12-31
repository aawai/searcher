import type { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { dispatchAttempt, reserveAttempt, settleAttempt } from "./task-attempt.ts";
import type { TaskRow } from "./task-state.ts";
import { TEST_USER, withAiTestStore } from "./test-helpers.ts";

const now = Date.UTC(2026, 0, 10);
const quote = { reservedTokens: 10, upperMicros: 100, currency: "USD", priceVersion: "v1", durationMs: 1000 };

function seed(db: DatabaseSync) {
    const budget = { maxCalls: 5, maxImages: 0, maxDurationMs: 60000, maxCostMicros: null, currency: "USD" };
    const task = db.prepare(`insert into ai_tasks(id,user_id,key_hash,kind,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at,started_at)
        values('task',?,'hash','chat','public-web','model',?,0,'running',?,?,?) returning *`)
        .get(TEST_USER.id, JSON.stringify(budget), now, now, now) as TaskRow;
    return { task, id: reserveAttempt(db, task, 1, quote, now) };
}

test("同序号预占仅在 Token 数量相同时可复用", () =>
    withAiTestStore(async store => store.nativeTransaction(db => {
        const { task, id } = seed(db);
        for (const reservedTokens of [9, 11]) {
            expect(() => reserveAttempt(db, task, 1, { ...quote, reservedTokens }, now)).toThrow(/预占信息变化/);
        }
        expect(reserveAttempt(db, task, 1, quote, now)).toBe(id);
    })));

test.each([4, 5])("迟到付款沿用首次结算的 6 输入、%i 输出 Token 判断是否允许继续派发", outputTokens =>
    withAiTestStore(async store => store.nativeTransaction(db => {
        const { task, id } = seed(db);
        dispatchAttempt(db, task, id, now);
        const receipt = { upstreamId: "request", currency: "USD", priceVersion: "v1" };
        expect(settleAttempt(db, task.id, id, { ...receipt, inputTokens: 6, outputTokens }, now + 1)).toBe(true);
        expect(settleAttempt(db, task.id, id, { ...receipt, costMicros: 20, inputTokens: outputTokens === 4 ? 20 : 0 }, now + 2)).toBe(true);
        const next = reserveAttempt(db, task, 2, quote, now + 3);
        if (outputTokens === 5) {
            expect(() => dispatchAttempt(db, task, next, now + 3)).toThrow(/调用超出预估/);
        } else {
            expect(dispatchAttempt(db, task, next, now + 3)).toBe(now + 3 + quote.durationMs);
        }
    })));
