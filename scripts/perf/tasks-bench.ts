import assert from "node:assert/strict";
import { settlePresentation } from "../../web/e2e/helpers/browser.ts";
import { scopedEnv } from "../../web/e2e/helpers/fake-ai.ts";
import { ensureSidebarOpen } from "../../web/e2e/helpers/library.ts";
import {
    openAuthenticatedPage,
    openE2eHarness,
} from "../../web/e2e/helpers/production-app.ts";

const docs = 180;
const open = docs * 2;
const total = docs * 3;

function latency(samples: number[]) {
    const sorted = samples.toSorted((a, b) => a - b);
    return {
        p50: sorted[Math.ceil(sorted.length * 0.5) - 1],
        p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
        samples,
    };
}

/** Exercise the built app with normal Chromium JIT, a real API and an isolated store. */
export async function runTasksBench() {
    using _env = scopedEnv("NODE_ENV", "test");
    await using harness = await openE2eHarness({
        browser: { args: ["--no-sandbox"] },
    });
    await using session = await openAuthenticatedPage(harness, {
        username: "perf_tasks",
        path: "/?view=notes",
        contextOptions: {
            viewport: { width: 1440, height: 900 },
            reducedMotion: "reduce",
            colorScheme: "light",
        },
        beforeGoto: async ({ user }) => {
            await harness.app.store.nativeTransaction((db) => {
                const insert = db.prepare(`INSERT INTO documents (
                    id, user_id, title, display_title, snippet, meta_synced,
                    open_task_count, total_task_count, current_body,
                    current_version, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, 1, 2, 3, ?, 1, ?, ?)`);
                for (let i = 0; i < docs; i++) {
                    const title = `项目笔记 ${String(i + 1).padStart(3, "0")}`;
                    const text = `请结合 #设计 的记录，检查发布文件、提交历史和测试结果。参考 [文档](/documents/d${(i + 1) % docs})。`;
                    const body = `# ${title}\n\n${text}\n\n## 本周计划\n\n` +
                        `- [ ] 更新进度 ${i + 1}\n  - [x] 整理备注 ${i + 1}\n` +
                        `- [ ] 记录反馈 ${i + 1}\n\n\`\`\`md\n- [ ] 示例\n\`\`\`\n`;
                    const time = 1_700_000_000_000 + i;
                    insert.run(`d${i}`, user.id, title, title, text, body, time, time);
                }
            });
        },
    });
    const { page, context } = session;
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let requests = 0;
    page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/documents/tasks/overview") {
            requests++;
        }
    });
    await ensureSidebarOpen(page);
    const view = page.locator('[data-documents-overview="tasks"]');
    const rows = view.locator(".documents-tasks-row");
    const input = view.locator(".documents-tasks-quick-add__input");
    const filters = view.locator('[role="group"] button');
    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    async function cpu() {
        const { metrics } = await cdp.send("Performance.getMetrics");
        const ms = (name: string) => {
            const metric = metrics.find((item) => item.name === name);
            assert(metric, `Missing browser performance metric: ${name}`);
            return metric.value * 1000;
        };
        return { script: ms("ScriptDuration"), main: ms("TaskDuration") };
    }

    const trigger = page.locator('[data-notes-view="tasks"]');
    // Playwright's locator retry interval can dominate openMs. Also record
    // the actual click-to-DOM interval in the page, without polling.
    await trigger.evaluate((button, expected) => {
        button.addEventListener("click", () => {
            const start = performance.now();
            const observer = new MutationObserver(() => {
                if (document.querySelectorAll(".documents-tasks-row").length !== expected) return;
                observer.disconnect();
                performance.measure("tasks-ready", { start });
            });
            observer.observe(document.body, { childList: true, subtree: true });
        }, { once: true, capture: true });
    }, open);
    const start = performance.now();
    await trigger.click();
    await rows.nth(open - 1).waitFor({ state: "attached" });
    const openMs = performance.now() - start;
    await settlePresentation(page, view);
    const initialRequests = requests;
    const rowsReadyMs = await page.evaluate(() =>
        performance.getEntriesByName("tasks-ready", "measure")[0].duration
    );
    assert.equal(await rows.count(), open);

    await input.focus();
    await page.keyboard.type("ab");
    await settlePresentation(page, view);
    const wall: number[] = [], script: number[] = [], main: number[] = [];
    const text = "cdefghijklmnopqrstuv";
    for (const key of text) {
        const before = await cpu();
        const pressed = performance.now();
        await page.keyboard.press(key);
        wall.push(performance.now() - pressed);
        const after = await cpu();
        script.push(after.script - before.script);
        main.push(after.main - before.main);
    }
    assert.equal(await input.inputValue(), "ab" + text);
    await input.fill("");
    // Mounting completed rows and removing them have different costs.
    const openToAll: number[] = [], allToOpen: number[] = [];
    for (let i = 0; i < 6; i++) {
        const showAll = i % 2 === 0;
        await filters.nth(showAll ? 1 : 0).focus();
        await settlePresentation(page, view);
        const pressed = performance.now();
        await page.keyboard.press("Space");
        assert.equal(await rows.count(), showAll ? total : open);
        (showAll ? openToAll : allToOpen).push(performance.now() - pressed);
    }

    await settlePresentation(page, view);
    const first = rows.first();
    const name = await first.locator(".documents-tasks-text").innerText();
    const checkbox = first.getByRole("checkbox");
    const docId = await view.locator("[data-task-group-id]").first()
        .getAttribute("data-task-group-id");
    assert(docId);
    const clicked = performance.now();
    const [toggleToPatchMs] = await Promise.all([
        page.waitForResponse((res) =>
            res.request().method() === "PATCH" &&
            new URL(res.url()).pathname === `/api/documents/${docId}`
        ).then((response) => {
            assert.equal(response.status(), 200);
            return performance.now() - clicked;
        }),
        checkbox.click(),
    ]);
    await page.waitForFunction((count) =>
        document.querySelectorAll(".documents-tasks-row").length === count,
        open - 1,
    );
    await filters.nth(1).click();
    const checked = view.getByRole("checkbox", { name, exact: true });
    assert.equal(await checked.getAttribute("aria-checked"), "true");
    assert.equal(await rows.count(), total);
    assert.deepEqual(errors, []);
    return {
        docs, open, total, openMs, rowsReadyMs, initialRequests,
        keyWall: latency(wall), keyScript: latency(script), keyTask: latency(main),
        filterOpenToAll: latency(openToAll),
        filterAllToOpen: latency(allToOpen),
        toggleToPatchMs,
    };
}
