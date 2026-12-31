import type { Page } from "playwright";
import { expect } from "vitest";
import { projectMessage } from "../../../src/shared/ai/projection.ts";
import { AiSpaceService } from "../../../src/features/ai/space-service.ts";
import type { AiBlobStore } from "../../../src/internal/storage/binary-asset-store.ts";
import { seedImageGallery } from "../../../src/testing/ai-gallery.ts";
import { action, dialog, input, shot, viewport } from "./ai-conversation.ts";
import { identitySample, readSample, seedReading } from "./ai-workspace-samples.ts";
import { workspacePhotos } from "./ai-photos.ts";
import { visibleAction } from "./ai-panels.ts";
import { settlePresentation } from "./browser.ts";
import type { E2eHarness } from "./production-app.ts";
import { runE2eStep } from "./step.ts";

const prompt = ("Coast study 25 / " + identitySample.title.repeat(130)).slice(0, 4000);

export async function seedGalleryReading(harness: E2eHarness, aiBlobs: AiBlobStore,
    user: Parameters<typeof seedReading>[1] & { id: string }) {
    await seedReading(harness, user);
    const space = await new AiSpaceService(harness.app.store).create(user.id, { name: "North reef" });
    const photos = await workspacePhotos();
    await seedImageGallery(harness.app.store, aiBlobs, user.id,
        { id: user.providerId, name: identitySample.provider }, space, 30, photos);
    await harness.app.store.nativeTransaction((db) => {
        db.prepare("UPDATE ai_messages SET projection=? WHERE id=?").run(projectMessage("assistant", readSample.long), user.assistantMessageId);
        db.prepare("UPDATE ai_conversations SET space_id=? WHERE id IN (?, 'coast-previous')").run(space.id, user.conversationId);
        const update = db.prepare("UPDATE ai_images SET created_at=?,prompt=?,size=? WHERE id=?");
        const noon = new Date(2026, 9, 21, 12).getTime();
        for (let n = 0; n < 30; n++) {
            // Two dates, the first 26 images split across a 24-item page.
            // Every odd ID edits the preceding original and is a millisecond newer.
            const created = noon - 2 * Math.floor(n / 2) + n % 2;
            update.run(created - (n < 26 ? 0 : 86400000),
                n === 25 ? prompt : n === 29 ? "Reserve" : "Coast study " + n,
                n === 1 ? "auto" : photos[n % photos.length].size, "image-" + n);
        }
    });
    return { original: photos[25 % photos.length].bytes, spaceId: space.id };
}

export async function readFromGallery(page: Page, origin: string, user: Parameters<typeof seedReading>[1], sample: Awaited<ReturnType<typeof seedGalleryReading>>) {
    const requests: string[] = [];
    const pages: string[] = [];
    const event = (url: string) => {
        const { pathname, searchParams } = new URL(url);
        if (pathname === "/api/ai/images" && searchParams.get("q") === "Coast study")
            pages.push(searchParams.has("cursor") ? "next" : "first");
        if (pathname.startsWith("/api/ai/images/") && pathname.endsWith("/file"))
            requests.push(pathname.split("/").at(-2) + ":" + searchParams.get("view"));
    };
    page.on("request", req => event(req.url()));
    const tile = (index: number) => page.locator('[data-ask-gallery-image="image-' + index + '"]');
    const gallery = page.locator('[data-ask-gallery="grid"]');
    const search = page.locator('[data-ask-field="gallery-search"]');
    const pending = Promise.withResolvers<void>();
    const offline = (url: URL) => url.pathname === "/api/ai/images/image-0/file" && url.searchParams.get("view") === "grid";
    await page.route(offline, route => route.fulfill({ status: 503 }));
    const delayed = (url: URL) => url.pathname === "/api/ai/images/image-1/file" && url.searchParams.get("view") === "grid";
    await page.route(delayed, async route => {
        await pending.promise;
        await route.continue();
    });
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    const record: Record<string, unknown> = {};

    await runE2eStep("delayed auto-size photography, failed thumbnail and same-day pagination", async () => {
        await page.bringToFront();
        await page.locator('[data-answer-id="' + user.assistantMessageId + '"]').waitFor();
        await input(page).waitFor();
        await settlePresentation(page);
        await action(page, "image-gallery").press("Enter");
        await gallery.waitFor();
        await tile(0).waitFor();
        const retry = action(page, "retry-thumbnail");
        try {
            await retry.waitFor();
            await expect.poll(() => requests).toContain("image-1:grid");
            await settlePresentation(page);
            const first = await tile(1).boundingBox();
            expect(await tile(1).getAttribute("aria-busy")).toBe("true");
            await shot(page, "gallery-retry");
            expect(await tile(1).locator("img").evaluate((el: HTMLImageElement) => el.complete)).toBe(false);
            await page.unroute(offline);
            await retry.press("Enter");
            await tile(0).locator("img").evaluate((node: HTMLImageElement) => node.decode());
            pending.resolve();
            await tile(1).locator("img").evaluate((node: HTMLImageElement) => node.decode());
            await settlePresentation(page);
            await page.unroute(delayed);
            expect(await tile(1).getAttribute("aria-busy")).toBe("false");
            const loaded = await tile(1).boundingBox();
            expect(loaded).toEqual(first);
            expect(requests.filter(x => x === "image-0:grid")).toHaveLength(2);
            expect(requests.every(x => x.endsWith(":grid"))).toBe(true);
            record.placeholder = { first, loaded };
        } finally {
            pending.resolve();
        }
        const response = page.waitForResponse(r => new URL(r.url()).searchParams.get("q") === "Coast study");
        await search.fill("Coast study");
        const payload = (await (await response).json()).data;
        expect(payload.total).toBe(29);
        expect(payload.next).toBeTruthy();
        const more = action(page, "gallery-more");
        await more.press("Enter");
        await tile(28).waitFor();
        expect(pages).toEqual(["first", "next"]);
        expect(await gallery.locator("[data-ask-gallery-image]").count()).toBe(29);
        expect(await gallery.locator("[data-ask-gallery-day]").count()).toBe(2);
        expect(await tile(29).count()).toBe(0);
        await page.setViewportSize({ width: 320, height: 844 });
        const target = tile(25);
        await target.scrollIntoViewIfNeeded();
        await target.locator("img").evaluate((el: HTMLImageElement) => el.decode());
        await settlePresentation(page);
        const wall = gallery.locator("[data-ask-gallery-scroll]");
        const position = await wall.evaluate(el => el.scrollTop);
        expect(position).toBeGreaterThan(0);
        expect(await target.evaluate(el => {
            const photo = el.querySelector("img")!.getBoundingClientRect();
            const caption = el.lastElementChild!.getBoundingClientRect();
            return photo.bottom <= caption.top && caption.bottom <= el.getBoundingClientRect().bottom + 1;
        })).toBe(true);
        await visibleAction(search);
        await visibleAction(target);
        await shot(page, "gallery-320-paged");
        await target.press("Enter");
        const panel = page.locator('[data-ask-image-detail="image-25"]');
        await panel.waitFor();
        const download = panel.locator("a[download]");
        await visibleAction(download);
        await visibleAction(action(page, "image-detail-more"));
        const url = new URL((await download.getAttribute("href"))!, origin);
        expect(url.pathname).toBe("/api/ai/images/image-25/file");
        expect(url.searchParams.get("view")).toBe("download");
        expect(await (await page.request.get(url.href)).body()).toEqual(sample.original);
        const expand = action(page, "image-expand-prompt");
        await expand.press("Enter");
        expect(await panel.locator("[data-ask-image-prompt]").textContent()).toContain(prompt);
        await expand.press("Enter");
        await shot(page, "gallery-long-prompt");
        await action(page, "image-back").press("Enter");
        await expect.poll(() => target.evaluate(el => el === document.activeElement)).toBe(true);
        const restored = await wall.evaluate(el => el.scrollTop);
        expect(Math.abs(restored - position)).toBeLessThanOrEqual(1);
        expect(await search.inputValue()).toBe("Coast study");
        record.pagination = { pages, position, restored, originalBytes: sample.original.length };
    });
    await runE2eStep("compare the exact parent, inspect thumbnails and return to the correct message", async () => {
        await tile(25).tap();
        await action(page, "image-compare").tap();
        const version = page.locator('[data-ask-image-version="image-24"] [data-ask-action="compare-version"]');
        await version.tap();
        const preview = page.locator("[data-ask-image-preview]");
        await expect.poll(() => preview.count()).toBe(2);
        const versions = await preview.evaluateAll(nodes => nodes.map(el => ({
            id: el.getAttribute("data-ask-image-preview"), y: el.getBoundingClientRect().y, bottom: el.getBoundingClientRect().bottom,
        })));
        expect(versions.map(x => x.id)).toEqual(["image-25", "image-24"]);
        expect(versions[0].bottom).toBeLessThanOrEqual(versions[1].y);
        await preview.first().scrollIntoViewIfNeeded();
        await shot(page, "gallery-compare-320");
        await version.tap();
        await action(page, "compare-gallery").tap();
        const pick = page.locator('[data-ask-gallery="thumb"]');
        const other = pick.locator('[data-ask-gallery-image="image-3"]');
        await other.waitFor();
        await other.scrollIntoViewIfNeeded();
        await other.locator("img").evaluate((node: HTMLImageElement) => node.decode());
        expect(await pick.locator("img").evaluateAll(nodes => nodes.every(img => new URL(img.src).searchParams.get("view") === "thumb"))).toBe(true);
        expect(requests).toContain("image-3:thumb");
        await shot(page, "gallery-picker");
        await other.tap();
        await page.locator('[data-ask-image-preview="image-3"]').waitFor();
        expect(requests.some(x => x.endsWith(":original"))).toBe(false);
        await action(page, "image-origin").tap();
        await dialog(page).waitFor({ state: "hidden" });
        await page.waitForURL(url => url.pathname === "/ask/task-25");
        const originImage = page.locator('[data-message-id="task-25"] img[src*="/images/image-25/"]');
        await originImage.waitFor();
        await originImage.evaluate((el: HTMLImageElement) => el.decode());
        await visibleAction(page.locator('[data-message-id="task-25"] button').filter({ has: page.locator('img[src*="/images/image-25/"]') }));
        await shot(page, "gallery-origin");
        record.versions = versions;
        record.files = requests.slice();
    });
    const drawer = page.locator("[data-ask-drawer]");
    const current = (id: string) => drawer.locator('[data-ask-conversation="' + id + '"]');
    const titleTime = (id: string) => current(id).locator("time[data-ask-conversation-time]");
    await runE2eStep("reveal the current conversation, then disambiguate equal titles by date and search snippet", async () => {
        await action(page, "history").first().tap();
        await drawer.waitFor();
        await settlePresentation(page);
        const original = current("task-25");
        expect(await original.getAttribute("aria-current")).toBe("page");
        await visibleAction(original);
        await shot(page, "history-current-320");
        const row = current(user.conversationId);
        await row.press("Home");
        await row.scrollIntoViewIfNeeded();
        const times = await Promise.all([user.conversationId, "coast-previous"].map(async id => {
            const time = titleTime(id);
            await time.waitFor();
            expect(await time.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
            expect(await current(id).textContent()).not.toContain(id);
            return time.innerText();
        }));
        expect(times[0]).not.toEqual(times[1]);
        record.disambiguation = times;
        await shot(page, "history-duplicates-320");
        const filters = drawer.locator('[data-ask-action="history-filter"]');
        const overlay = page.locator("[data-ask-history-filters]");
        for (const [width, height] of [[320, 844], [640, 375], [390, 844]]) {
            await page.setViewportSize({ width, height });
            await filters.press("Enter");
            await overlay.waitFor();
            await settlePresentation(page, overlay);
            expect(await overlay.evaluate(el => {
                const r = el.getBoundingClientRect();
                const host = el.closest("[data-ask-drawer]")!.getBoundingClientRect();
                const anchor = parseFloat(getComputedStyle(el).getPropertyValue("--anchor-height"));
                return anchor > 0 && r.left >= host.left - 1 && r.top >= host.top - 1 &&
                    r.right <= host.right + 1 && r.bottom <= host.bottom + 1 && el.scrollWidth <= el.clientWidth + 1;
            })).toBe(true);
            await visibleAction(overlay.locator("select").first());
            await shot(page, "history-filters-" + width);
            const last = overlay.locator('input[type="date"]').last();
            await last.scrollIntoViewIfNeeded();
            await visibleAction(last);
            await page.keyboard.press("Escape");
            await overlay.waitFor({ state: "hidden" });
            await expect.poll(() => filters.evaluate(el => el === document.activeElement)).toBe(true);
        }
        const toggle = drawer.locator('[data-ask-space-toggle="' + sample.spaceId + '"]');
        if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.press("Enter");
        const nested = drawer.locator('[data-ask-space-conversation="' + user.conversationId + '"]');
        await nested.waitFor();
        await nested.press("Enter");
        await drawer.waitFor({ state: "hidden" });
        await page.waitForURL(url => url.pathname === "/ask/" + user.conversationId);
        await input(page).waitFor();
        await action(page, "history").first().tap();
        await drawer.waitFor();
        if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.press("Enter");
        await expect.poll(() => nested.getAttribute("aria-current")).toBe("page");
        await nested.scrollIntoViewIfNeeded();
        await shot(page, "history-space-active");
        const query = drawer.locator('[data-ask-field="history-search"]');
        await query.fill(identitySample.title.slice(0, 6));
        const hits = drawer.getByRole("button").filter({ has: page.locator("[data-ask-history-snippet]") });
        await hits.nth(1).waitFor();
        await hits.nth(1).press("Home");
        expect(await hits.first().evaluate(el => document.activeElement === el)).toBe(true);
        await page.keyboard.press("ArrowDown");
        expect(await hits.nth(1).evaluate(el => document.activeElement === el)).toBe(true);
        await query.fill("nextInspection");
        const snippet = drawer.locator("[data-ask-history-snippet]").filter({ hasText: "nextInspection" });
        await snippet.waitFor();
        expect(await snippet.innerText()).toContain("stations");
        record.match = await snippet.innerText();
        const result = hits.filter({ hasText: "nextInspection" });
        await visibleAction(result);
        expect(await snippet.locator("mark").first().evaluate(el =>
            el.getBoundingClientRect().bottom <= el.parentElement!.getBoundingClientRect().bottom + 1,
        )).toBe(true);
        await shot(page, "history-match");
        await result.tap();
        await drawer.waitFor({ state: "hidden" });
        await page.locator('[data-answer-id="' + user.assistantMessageId + '"]').waitFor();
    });
    await runE2eStep("keyboard and touch scroll just the table; wrap still copies exact source", async () => {
        const answer = page.locator('[data-answer-id="' + user.assistantMessageId + '"]');
        expect(await answer.locator("p").first().evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBe(14);
        const tables = answer.locator('[data-ask-scroll="table"]');
        const table = tables.last();
        const block = answer.locator('[data-ask-overflow="table"]').last();
        await table.waitFor();
        await table.scrollIntoViewIfNeeded();
        await settlePresentation(page);
        expect(await tables.count()).toBe(2);
        expect(await tables.first().evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        expect(await block.getAttribute("data-overflow-right")).toBe("true");
        expect(await block.getAttribute("data-overflow-left")).toBeNull();
        await table.press("ArrowRight");
        const offset = () => table.evaluate(el => el.scrollLeft);
        await expect.poll(() => block.getAttribute("data-overflow-left")).toBe("true");
        await shot(page, "read-table-keyboard");
        const keyboard = await offset();
        const box = (await table.boundingBox())!;
        const cdp = await page.context().newCDPSession(page);
        const drag = (type: "touchStart" | "touchMove" | "touchEnd", pos = 0) => cdp.send("Input.dispatchTouchEvent", {
            type, touchPoints: type === "touchEnd" ? [] : [{ x: box.x + box.width * pos, y: box.y + box.height / 2 }],
        });
        try {
            await drag("touchStart", 0.86);
            for (const x of [0.78, 0.63, 0.46, 0.33, 0.15]) await drag("touchMove", x);
            await drag("touchEnd");
        } finally {
            await cdp.detach();
        }
        await expect.poll(offset).toBeGreaterThan(keyboard + 40);
        const touched = await offset();
        await page.emulateMedia({ forcedColors: "active" });
        await settlePresentation(page);
        const edge = await block.evaluate(el => {
            const marker = getComputedStyle(el, "::before");
            return { display: marker.display, opacity: marker.opacity, border: marker.borderInlineEndWidth, content: marker.content,
                gradient: marker.backgroundImage };
        });
        expect(edge.display).not.toBe("none");
        expect(edge.opacity).not.toBe("0");
        expect(edge.gradient).not.toContain("gradient");
        expect(parseFloat(edge.border)).toBeGreaterThan(0);
        await shot(page, "read-table-forced");
        await page.emulateMedia({ forcedColors: "none" });
        const code = answer.locator('[data-ask-scroll="code"]');
        const wrap = answer.locator('[data-ask-action="wrap-code"]');
        const copy = answer.locator('[data-ask-action="copy-code"]');
        const source = readSample.long.split("\x60\x60\x60ts\n")[1].split("\n\x60\x60\x60")[0];
        await wrap.scrollIntoViewIfNeeded();
        const dimensions = () => code.evaluate(el => ({ width: el.clientWidth, content: el.scrollWidth, height: el.clientHeight }));
        const before = await dimensions();
        expect(before.content).toBeGreaterThan(before.width);
        await wrap.press("Enter");
        await expect.poll(() => wrap.getAttribute("aria-pressed")).toBe("true");
        const wrapped = await dimensions();
        expect(wrapped.content).toBeLessThanOrEqual(wrapped.width + 1);
        expect(wrapped.height).toBeGreaterThan(before.height);
        await copy.tap();
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(source);
        await shot(page, "read-code-wrapped");
        await wrap.tap();
        await expect.poll(() => code.getAttribute("data-wrap")).toBe("false");
        const thread = page.locator('[data-ask-region="messages"]');
        for (const size of [{ width: 320, height: 844 }, { width: 640, height: 375 }, viewport]) {
            await page.setViewportSize(size);
            await settlePresentation(page);
            expect(await thread.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        }
        const link = answer.locator('a[href*="long-site-identifier-"]');
        await link.scrollIntoViewIfNeeded();
        await shot(page, "read-local-scroll");
        record.overflow = { keyboard, touched, edge, before, wrapped, copied: source.length };
    });
    return record;
}
