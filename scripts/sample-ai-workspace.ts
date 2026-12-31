// node --import ./scripts/node-aliases.ts scripts/sample-ai-workspace.ts [small|plan]
import { strict as assert } from "node:assert";
import { cpus, release, totalmem } from "node:os";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { AiBlobStore } from "../src/internal/storage/binary-asset-store.ts";
import { encryptApiKey } from "../src/features/ai/crypto.ts";
import { AiSpaceService } from "../src/features/ai/space-service.ts";
import {
    readLimits,
    updateLimits,
    usageReport,
} from "../src/features/ai/usage-ledger.ts";
import { seedImageGallery } from "../src/testing/ai-gallery.ts";
import { launchBrowser } from "../web/e2e/helpers/browser.ts";
import { scopedEnv, startFakeAiProvider } from "../web/e2e/helpers/fake-ai.ts";
import {
    authenticateContext,
    seedAiSessionUser,
    startProductionApp,
} from "../web/e2e/helpers/production-app.ts";

const scale = process.argv[2] ?? "small";
if (!["small", "plan"].includes(scale)) throw Error("使用 small 或 plan");
const concurrency = scale === "small" ? 2 : 5;
const count = scale === "small" ? 20 : 1000;
const viewport = { width: 1440, height: 960 };
const model = "mock-model-standard";
const firstWords = "你好，";
const keys = "sampletyping";
const now = () => performance.now();
const started = Promise.withResolvers<void>();
let dispatches = 0;
using _mode = scopedEnv("NODE_ENV", "test");
using _key = scopedEnv("ENCRYPTION_KEY", "ai-workspace-local-only");
await using fake = await startFakeAiProvider({
    modelId: model,
    firstWords,
    onChat: (body) => {
        if (body.stream && ++dispatches === concurrency) started.resolve();
    },
});
const aiBlobs = new AiBlobStore(":memory:");
await using app = await startProductionApp({ aiBlobs });
const user = await seedAiSessionUser(app, "ai_workspace", {
    plainAppearance: true,
});
const cipher = await encryptApiKey("sk-sample");
await app.store.nativeTransaction((db) => {
    db.prepare(
        "UPDATE ai_providers SET base_url=?,encrypted_api_key=? WHERE id=?",
    ).run(fake.origin + "/v1", cipher, user.providerId);
    for (const scope of ["user:" + user.id, "provider:" + user.providerId]) {
        const { limits, revision } = readLimits(db, scope);
        updateLimits(
            db,
            scope,
            { ...limits, maxConcurrent: concurrency },
            revision,
        );
    }
});
const space = await new AiSpaceService(app.store).create(user.id, {
    name: "Studio",
});
const original = await seedImageGallery(
    app.store,
    aiBlobs,
    user.id,
    { id: user.providerId, name: "Mock Stable Provider" },
    space,
    count,
);
await using browser = await launchBrowser({
    args: [
        "--no-sandbox",
        "--disable-background-networking",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ],
});
const context = await browser.newContext({ viewport });
await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === app.origin
        ? route.continue()
        : route.abort(),
);
await authenticateContext(context, app, user);
const page = await context.newPage();
const metrics = await context.newCDPSession(page);
await metrics.send("Performance.enable");
async function timings() {
    const { metrics: values } = await metrics.send("Performance.getMetrics");
    return Object.fromEntries(values.map((m) => [m.name, m.value]));
}
page.setDefaultTimeout(5000);
const errors: string[] = [];
page.on("pageerror", (error) => errors.push(String(error)));
const usage = () =>
    app.store.nativeTransaction((db) => {
        const { calls, totals, reservedMs, unknown, outstanding } = usageReport(
            db,
            user.id,
        );
        return { calls, totals, reservedMs, unknown, outstanding };
    });
const action = (name: string) =>
    page.locator('[data-ask-action="' + name + '"]');
const running = page.locator('.ask-sidebar__item[data-streaming="true"]');
async function sampleTasks() {
    const unlock = fake.hold();
    try {
        const start = now();
        await Promise.all(
            Array.from({ length: concurrency }, async (_, i) => {
                const submit = (headers: Record<string, string>) => context.request.post(
                    app.origin + "/api/ai/tasks",
                    {
                        headers: { Origin: app.origin, ...headers },
                        data: { requestKey: "parallel-" + i, kind: "chat", payload: { message: "sample-" + i } },
                    },
                );
                let res = await submit({});
                if (res.status() === 428) {
                    const { data } = await res.json();
                    assert.equal(data.kind, "ai-cost-confirmation");
                    res = await submit({ "X-AI-Confirmation": data.token });
                }
                if (!res.ok()) throw Error(await res.text());
            }),
        );
        const limit = Promise.withResolvers<never>();
        AbortSignal.timeout(5000).addEventListener(
            "abort",
            () => limit.reject(Error("Only " + dispatches + " streams opened")),
            { once: true },
        );
        await Promise.race([started.promise, limit.promise]);
        const startedMs = now() - start;
        const queue = await app.store.nativeTransaction((db) =>
            db
                .prepare(
                    "SELECT started_at-created_at AS ms FROM ai_tasks WHERE user_id=? AND status='running' ORDER BY created_at",
                )
                .all(user.id)
                .map((row) => Number(row.ms)),
        );
        assert.equal(queue.length, concurrency);
        const peak = await usage();
        await page.goto(app.origin + "/ask/" + user.conversationId);
        await running.nth(concurrency - 1).waitFor();
        const composer = page.locator(".ask-composer__textarea");
        await composer.focus();
        const mountedHistory = await page
            .locator(".ask-sidebar [data-ask-conversation]")
            .count();
        const totalHistory = await app.store.nativeTransaction((db) =>
            Number(
                db
                    .prepare(
                        "SELECT count(*) AS n FROM ai_conversations WHERE user_id=? AND deleted_at IS NULL AND history_enabled=1",
                    )
                    .get(user.id)?.n,
            ),
        );
        assert(
            mountedHistory && (count < 1000 || mountedHistory < totalHistory),
        );
        const counters = await timings();
        const requests: string[] = [];
        page.on("request", (request) =>
            requests.push(new URL(request.url()).pathname),
        );
        const input: number[] = [];
        const keyMs: number[] = [];
        let value = "";
        for (const key of keys) {
            const startKey = now();
            await page.keyboard.press(key);
            keyMs.push(now() - startKey);
            await page.evaluate(
                () =>
                    new Promise<void>((resolve) => {
                        requestAnimationFrame(() =>
                            requestAnimationFrame(() => resolve()),
                        );
                    }),
            );
            value += key;
            assert.equal(await composer.inputValue(), value);
            input.push(now() - startKey);
        }
        const after = await timings();
        const duringInput = {
            keys: keyMs,
            requests: requests.length,
            scriptMs: (after.ScriptDuration - counters.ScriptDuration) * 1000,
            layoutMs: (after.LayoutDuration - counters.LayoutDuration) * 1000,
            styleMs:
                (after.RecalcStyleDuration - counters.RecalcStyleDuration) *
                1000,
            busyMs: (after.TaskDuration - counters.TaskDuration) * 1000,
        };
        const sorted = input.toSorted((a, b) => a - b);
        const p = (n: number) => sorted[Math.ceil(input.length * n) - 1];
        assert.equal(await running.count(), concurrency);
        await running.first().locator("[data-ask-conversation]").click();
        const stop = action("stop");
        await stop.waitFor();
        const answer = page.locator(".ask-assistant-msg-container").filter({ hasText: firstWords });
        await answer.waitFor();
        const receipt = answer.locator("[data-ask-status]");
        assert.equal(await receipt.count(), 0);
        const aborts = fake.abortCount();
        const cancelStart = now();
        const [cancelledUpstreamMs, cancelledUiMs] = await Promise.all([
            fake.abortedSince(aborts).then(() => now() - cancelStart),
            Promise.all([
                receipt.waitFor(),
                stop.waitFor({ state: "hidden" }),
            ]).then(() => now() - cancelStart),
            stop.click(),
        ]);
        const cancelledUiStatus = await receipt.getAttribute("data-ask-status");
        unlock();
        await running.first().waitFor({ state: "detached" });
        const outcomes = await app.store.nativeTransaction((db) => db.prepare(
            `SELECT t.status, EXISTS (SELECT 1 FROM ai_task_attempts a WHERE a.task_id=t.id
              AND (a.status='unknown' OR a.receipt_conflict=1)) AS uncertain
             FROM ai_tasks t WHERE t.user_id=? AND t.kind='chat' ORDER BY t.status`,
        ).all(user.id));
        assert.deepEqual(outcomes.map((row) => row.status), ["cancelled", ...Array<string>(concurrency - 1).fill("succeeded")]);
        assert.equal(cancelledUiStatus, outcomes[0].uncertain ? "unknown" : "interrupted");
        assert.equal(dispatches, concurrency);
        await page.locator('[data-ask-conversation="' + user.conversationId + '"]').click();
        await page.waitForFunction((value) => document.querySelector<HTMLTextAreaElement>(".ask-composer__textarea")?.value === value, keys);
        return {
            dispatches,
            queue,
            startedMs,
            peak,
            end: await usage(),
            mountedHistory,
            totalHistory,
            cancelledUpstreamMs,
            cancelledUiMs,
            cancelledUiStatus,
            input: { raw: input, p50: p(0.5), p95: p(0.95), duringInput },
            succeeded: concurrency - 1,
            cancelled: 1,
        };
    } finally {
        unlock();
    }
}
async function sampleGallery() {
    const thumbs: string[] = [];
    const originals: string[] = [];
    const files: Promise<number>[] = [];
    page.on("request", (req) => {
        const url = new URL(req.url());
        if (/^\/api\/ai\/images\/[^/]+\/file$/.test(url.pathname))
            (url.searchParams.get("view") === "grid"
                ? thumbs
                : originals
            ).push(url.pathname);
    });
    page.on("response", (res) => {
        const url = new URL(res.url());
        if (
            url.pathname.endsWith("/file") &&
            url.searchParams.get("view") === "grid"
        )
            files.push(res.body().then((bytes) => bytes.length));
    });
    const open = now();
    await action("image-gallery").click();
    const grid = page.locator(".image-gallery__wall img");
    await grid.first().waitFor();
    const visible = await grid.evaluateAll(
        async (images: HTMLImageElement[]) => {
            const bounds = images[0]
                .closest(".image-studio")!
                .getBoundingClientRect();
            const shown = images.filter((img) => {
                const rect = img.getBoundingClientRect();
                return rect.bottom > bounds.top && rect.top < bounds.bottom;
            });
            await Promise.all(shown.map((img) => img.decode()));
            return shown.length;
        },
    );
    const firstScreenMs = now() - open;
    const first = {
        mounted: await grid.count(),
        visible,
        thumbs: thumbs.length,
        originals: originals.length,
        responses: files.length,
        bytes: (await Promise.all(files)).reduce((a, b) => a + b, 0),
    };
    assert(
        first.visible > 0 &&
            first.mounted <= count &&
            first.thumbs <= first.mounted,
    );
    assert.equal(first.originals, 0);
    await grid.first().click();
    const compare = page.locator(".image-studio-compare img");
    await compare.first().waitFor();
    await action("image-more").click();
    await action("image-versions").click();
    const other = page.locator(
        '.image-studio button[aria-pressed="false"]',
    );
    await other.waitFor();
    const switchStart = now();
    await other.click();
    await compare.nth(1).evaluate((img: HTMLImageElement) => img.decode());
    const switchMs = now() - switchStart;
    assert.equal(originals.length, 0);
    const path = "/api/ai/images/image-" + (count - 2) + "/file";
    const selected = page.waitForResponse(
        (res) =>
            new URL(res.url()).pathname === path &&
            new URL(res.url()).searchParams.get("view") === "original",
    );
    await compare.nth(1).click();
    const bytes = await (await selected).body();
    await page
        .locator(".ask-image-lightbox__img")
        .evaluate((img: HTMLImageElement) => img.decode());
    assert.deepEqual(originals, [path]);
    assert(bytes.equals(original));
    return {
        firstScreenMs,
        first,
        switchMs,
        originals: originals.length,
        selectedBytes: bytes.length,
    };
}
const tasks = await sampleTasks();
const gallery = await sampleGallery();
assert.deepEqual(errors, []);
console.log(
    JSON.stringify(
        {
            scale,
            concurrency,
            count,
            viewport,
            model,
            keys,
            warmup: 0,
            repeats: 1,
            seed: "workspace-v1/every-second-image-is-edit",
            browser: browser.version(),
            cpu: cpus()[0]?.model,
            ramBytes: totalmem(),
            os: process.platform + " " + release(),
            node: process.version,
            build: createHash("sha256")
                .update(
                    await readFile(
                        new URL("../web/dist/index.html", import.meta.url),
                    ),
                )
                .digest("hex"),
            cache: "fresh Chromium, routing disables HTTP cache; in-memory files",
            timing: "ms; creation to claim per task; key to 2 RAF + checked value with held SSE; stop to upstream abort and UI receipt; gallery click to visible decode; version click to second decode",
            tasks,
            gallery,
            errors,
        },
        null,
        2,
    ),
);
await context.close();
