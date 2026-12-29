import { mkdir, stat, writeFile } from "node:fs/promises";
import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { Page } from "playwright";
import type { PreferencesDto } from "../../src/shared/contracts.ts";
import {
    apiRequest,
    loginAndVisit,
    openE2eHarness,
} from "./helpers/production-app.ts";

function toBase64(bytes: Uint8Array): string {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(
            ...bytes.subarray(i, Math.min(i + 8192, bytes.length)),
        );
    }
    return btoa(binary);
}

async function writeCanvasPng(
    page: Page,
    path: string,
    width: number,
    height: number,
    focalX?: number,
) {
    const data = await page.evaluate(({ w, h, x }) => {
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d")!;
        if (x === undefined) {
            ctx.fillRect(0, 0, w, h);
        } else {
            ctx.fillStyle = "#162330";
            ctx.fillRect(0, 0, w, h);
            ctx.fillStyle = "#ff1010";
            ctx.fillRect(x * w - 55, 250, 110, 400);
        }
        return canvas.toDataURL("image/png").split(",")[1];
    }, { w: width, h: height, x: focalX });
    await writeFile(
        path,
        Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
    );
}

test("daily ink preview follows local midnight and returning to the tab", async () => {
    await using harness = await openE2eHarness();
    const { page } = await harness.newPage({
        timezoneId: "Asia/Shanghai",
        reducedMotion: "reduce",
    });
    await page.clock.install({ time: new Date("2026-12-21T15:59:00Z") });
    await page.goto(harness.origin + "/settings/appearance");
    const preview = page.locator('[data-appearance-preset="xuan-ink"] svg');
    await preview.waitFor();
    const currentSpecies = () => preview.evaluate((svg) =>
        Array.from(document.querySelectorAll<HTMLElement>(".botanical-choice"))
            .find((choice) => svg.isEqualNode(choice.querySelector("svg")))
            ?.dataset.species
    );
    const first = await currentSpecies();
    assert(first && first !== "auto");
    await page.clock.fastForward(61_000);
    await page.waitForFunction((previous) => {
        const glyph = document.querySelector('[data-appearance-preset="xuan-ink"] svg');
        return glyph && !glyph.isEqualNode(document.querySelector(
            `.botanical-choice[data-species="${previous}"] svg`,
        ));
    }, first);
    const next = await currentSpecies();
    assert(next && next !== first && next !== "auto");
    await page.clock.setSystemTime(new Date("2026-12-23T01:00:00Z"));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForFunction((expected) =>
        document.querySelector('[data-appearance-preset="xuan-ink"] svg')
            ?.isEqualNode(document.querySelector(
                `.botanical-choice[data-species="${expected}"] svg`,
            )), first);
});

test("retro image wallpaper keeps date and group dividers legible", async () => {
    await using harness = await openE2eHarness();
    const user = await harness.app.seedAskFixtureUser();
    const { page } = await harness.newPage({
        viewport: { width: 1440, height: 900 },
        reducedMotion: "reduce",
    });
    await loginAndVisit(page, harness.origin, "/settings/appearance", user);
    await page.locator('[data-visual-style-option="retro"]').click();
    const path = `${harness.app.tempDir}/retro.png`;
    await writeCanvasPng(page, path, 640, 360, 0.5);
    await page.getByTestId("wallpaper-file-input").setInputFiles(path);
    await page.getByTestId("wallpaper-current-badge").waitFor();
    await page.getByTestId("wallpaper-dark-mode-follow").click();
    await page.locator('[data-dock-id="home"]').click();
    for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        const masthead = page.locator(
            `[data-theme="${scheme}"][data-visual-style="retro"] .home-masthead[data-mode="side"][data-wallpaper-image="true"]`,
        );
        const column = masthead.locator(`.home-masthead__column[data-ink-polarity="${scheme}"]`);
        const group = column.locator(".home-masthead__section-head").first();
        await group.waitFor({ state: "visible" });
        const { ink, divider, text, dots } = await column.evaluate((el) => {
            const date = el.querySelector(".home-masthead__date-side")!;
            const heading = el.querySelector(".home-masthead__section-head")!;
            const ink = getComputedStyle(date).borderInlineStartColor;
            const ctx = document.createElement("canvas").getContext("2d")!;
            const rgba = (color: string) => {
                ctx.clearRect(0, 0, 1, 1);
                ctx.fillStyle = color;
                ctx.fillRect(0, 0, 1, 1);
                return Array.from(ctx.getImageData(0, 0, 1, 1).data);
            };
            return {
                ink,
                divider: rgba(ink),
                text: rgba(getComputedStyle(el).color),
                dots: getComputedStyle(heading, "::after").backgroundImage,
            };
        });
        assertStringIncludes(dots, ink);
        assert(divider[3] / 255 >= 0.2, `Divider too faint: ${ink}`);
        // Canvas unpremultiplication rounds translucent channels.
        assert(
            divider.slice(0, 3).every((v, i) => Math.abs(v - text[i]) <= 3),
            `${scheme} divider ${divider} must follow column ink ${text}`,
        );
    }
});
test("production wallpaper composition, lifecycle and sync E2E", async () => {
    await using harness = await openE2eHarness({
        app: {
            tempPrefix: "searcher_wallpaper_e2e_",
            wallpaperHistoryLimit: 5,
        },
    });
    const { app, origin } = harness;
    const files = app.tempDir;
    const evidenceDir = "artifacts/wallpaper";
    await mkdir(evidenceDir, { recursive: true });

    const { context, page } = await harness.newPage({
        viewport: { width: 1440, height: 900 },
        reducedMotion: "reduce",
    });
    await context.tracing.start({ screenshots: true, snapshots: true });
    harness.cleanup.defer(async () => {
        try {
            await context.tracing.stop({ path: `${evidenceDir}/trace.zip` });
        } catch {
            // Context may be already closed
        }
    });

    const username = "wallpaper_tester";
    const password = "Wallpaper-password-75!";
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    const signIn = (target: Page = page) =>
        loginAndVisit(target, origin, "/", { username, password });
    const prefs = (target: Page = page) =>
        apiRequest<PreferencesDto>(target, "/api/preferences");
    const waitCurrent = (source: string | null, target: Page = page) =>
        target.waitForFunction(async (expected) => {
            const result = await (await fetch("/api/preferences")).json();
            return result.data.backgroundImage === expected;
        }, source);
    const openHistoryMenu = async (id: string, actionTestId: string) => {
        await page.getByTestId(`wallpaper-menu-trigger-${id}`).click();
        await page.getByTestId(actionTestId).click();
    };

    const upload = async (focalX: number) => {
        const path = `${files}/subject-${focalX}.png`;
        await writeCanvasPng(page, path, 1600, 900, focalX);
        await page.getByTestId("wallpaper-file-input").setInputFiles(path);
        // e2e-copy-ok: localized feedback/confirm dialog contract assertion
        await page.getByTestId("wallpaper-toast").filter({ hasText: "已上传" })
            .waitFor();
        const source = (await prefs()).backgroundImage;
        assert(source && source.startsWith("/api/wallpaper/"));
        return source;
    };

    const subjectVisible = async (target: Page, selector: string) => {
        await target.evaluate(() =>
            Promise.allSettled(
                document.getAnimations().filter((a) =>
                    Number.isFinite(a.effect?.getComputedTiming().endTime)
                ).map((a) => a.finished),
            )
        );
        const base64 = toBase64(await target.locator(selector).screenshot());
        const count = await target.evaluate(async (encoded) => {
            const image = new Image();
            image.src = "data:image/png;base64," + encoded;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = image.width;
            canvas.height = image.height;
            const ctx = canvas.getContext("2d")!;
            ctx.drawImage(image, 0, 0);
            const { data } = ctx.getImageData(0, 0, image.width, image.height);
            let red = 0;
            for (let i = 0; i < data.length; i += 4) {
                if (data[i] > 150 && data[i + 1] < 90 && data[i + 2] < 90) {
                    red++;
                }
            }
            return red;
        }, base64);
        assert(
            count > 100,
            "The off-center red subject must remain visible in the actual rendered screenshot",
        );
    };

    const registration = await context.request.post(
        `${origin}/api/auth/register`,
        {
            headers: { Origin: origin },
            data: {
                username,
                password,
                displayName: "Wallpaper tester",
                email: "wallpaper@example.com",
            },
        },
    );
    assertEquals(registration.status(), 200);
    await context.clearCookies();
    await signIn();
    await page.goto(`${origin}/settings/appearance`);
    await page.getByTestId("wallpaper-input").waitFor();

    let left = "";
    let right = "";

    await runE2eStep(
        "off-center subjects survive desktop/mobile preview, apply and refresh",
        async () => {
            const input = page.getByTestId("wallpaper-input");
            const applyBtn = page.getByTestId("wallpaper-apply-btn");
            const assertUploadedDraftState = async (contextLabel: string) => {
                assertEquals(await input.inputValue(), "", contextLabel);
                const placeholder = await input.getAttribute("placeholder");
                assert(
                    Boolean(placeholder && placeholder.includes("HTTPS")),
                    `${contextLabel}: placeholder should prompt HTTPS image link`,
                );
                assert(
                    await applyBtn.isDisabled(),
                    `${contextLabel}: apply button should be disabled when empty`,
                );
            };

            for (const focalX of [0.2, 0.8]) {
                const source = await upload(focalX);
                await assertUploadedDraftState("after upload");
                await input.press("Enter");
                assertEquals(
                    (await prefs()).backgroundImage,
                    source,
                    "Submitting empty draft via Enter must preserve current uploaded wallpaper",
                );

                await page.reload();
                await input.waitFor();
                await assertUploadedDraftState("after reload");

                if (focalX === 0.2) {
                    left = source;
                    const remote = "https://images.unsplash.com/photo-custom";
                    await input.fill(remote);
                    assert(!await applyBtn.isDisabled());
                    await input.press("Enter");
                    await waitCurrent(remote);
                    assertEquals((await prefs()).backgroundImage, remote);
                    assertEquals(await input.inputValue(), remote);
                    assert(await applyBtn.isDisabled());

                    await openHistoryMenu(
                        source.split("/").pop()!,
                        "wallpaper-menu-set-current",
                    );
                    await waitCurrent(source);
                    assertEquals(await input.inputValue(), "");
                    assert(await applyBtn.isDisabled());
                } else {
                    right = source;
                }

                await page.getByTestId("wallpaper-current-adjust-focal-btn")
                    .click();
                const desktop = page.getByTestId("wallpaper-preview-desktop");
                await desktop.waitFor();
                await page.waitForFunction(() => {
                    const dialog = document.querySelector(
                        '[data-testid="wallpaper-preview-dialog"]',
                    );
                    return dialog instanceof Element &&
                        dialog.getAnimations({ subtree: true }).every(
                            (a) => a.playState !== "running",
                        );
                });
                const box = await desktop.boundingBox();
                assert(box);
                await desktop.click({
                    position: { x: box.width * focalX, y: box.height * 0.5 },
                });
                await subjectVisible(
                    page,
                    '[data-testid="wallpaper-preview-mobile"]',
                );
                await page.setViewportSize({ width: 390, height: 844 });
                await subjectVisible(
                    page,
                    '[data-testid="wallpaper-preview-mobile"]',
                );
                const savedResponse = page.waitForResponse((r) =>
                    r.request().method() === "PATCH" && r.url().endsWith(source)
                );
                await page.getByTestId("wallpaper-preview-save-btn").click();
                const saved = await savedResponse;
                assertEquals(saved.status(), 200, await saved.text());
                await page.getByTestId("wallpaper-preview-dialog").waitFor({
                    state: "hidden",
                });

                const composition =
                    (await prefs()).wallpaperPresentations[source].composition;
                assert(Math.abs(composition.focalX - focalX) < 0.015);
                await page.reload();
                await page.getByTestId("wallpaper-current-badge").waitFor();
                assertEquals(
                    (await prefs()).wallpaperPresentations[source].composition,
                    composition,
                );
                await page.goto(`${origin}/`);
                await page.getByTestId("home-wallpaper-surface-image")
                    .waitFor();
                await subjectVisible(
                    page,
                    '[data-testid="home-wallpaper-surface-image"]',
                );
                await page.setViewportSize({ width: 1440, height: 900 });
                await page.goto(`${origin}/settings/appearance`);
                await page.getByTestId("wallpaper-input").waitFor();
            }
        },
    );

    await runE2eStep(
        "fresh device login restores cloud selection and asset-specific composition",
        () =>
            harness.withPage(
                { viewport: { width: 390, height: 844 } },
                async (mobile) => {
                    await signIn(mobile);
                    await mobile.getByTestId("home-wallpaper-surface-image")
                        .waitFor();
                    await waitCurrent(right, mobile);
                    assert(
                        Math.abs(
                            (await prefs(mobile)).wallpaperPresentations[right]
                                .composition.focalX - 0.8,
                        ) < 0.015,
                    );
                    await subjectVisible(
                        mobile,
                        '[data-testid="home-wallpaper-surface-image"]',
                    );
                },
            ),
    );

    await runE2eStep(
        "history primary action previews, menu selects, clear does not delete",
        async () => {
            const leftId = left.split("/").pop()!;
            await page.getByTestId(`wallpaper-card-preview-btn-${leftId}`)
                .click();
            await page.getByTestId("wallpaper-preview-dialog").waitFor();
            assertEquals((await prefs()).backgroundImage, right);
            await page.getByTestId("wallpaper-preview-apply-btn").click();
            await waitCurrent(left);
            assert(
                Math.abs(
                    (await prefs()).wallpaperPresentations[left].composition
                        .focalX - 0.2,
                ) < 0.015,
            );
            await page.getByTestId("wallpaper-clear-btn").click();
            await waitCurrent(null);
            assertEquals(
                await page.getByTestId(`wallpaper-history-item-${leftId}`)
                    .count(),
                1,
            );
            await openHistoryMenu(leftId, "wallpaper-menu-set-current");
            await waitCurrent(left);
        },
    );

    await runE2eStep(
        "delete failure preserves selection; non-current and current deletion have distinct consequences",
        async () => {
            const leftId = left.split("/").pop()!;
            const rightId = right.split("/").pop()!;
            await page.route(`**/api/wallpaper/${leftId}`, async (route) => {
                if (route.request().method() === "DELETE") {
                    await route.fulfill({
                        status: 500,
                        contentType: "application/json",
                        body: JSON.stringify({
                            success: false,
                            error: "删除失败",
                        }),
                    });
                } else await route.continue();
            });
            await openHistoryMenu(leftId, "wallpaper-menu-delete");
            assertStringIncludes(
                await page.getByTestId("wallpaper-delete-dialog").innerText(),
                "恢复默认背景",
            );
            await page.getByTestId("wallpaper-delete-confirm-btn").click();
            await page.getByTestId("wallpaper-toast").waitFor();
            assertEquals(
                await page.getByTestId(`wallpaper-history-item-${leftId}`)
                    .count(),
                1,
            );
            assertEquals((await prefs()).backgroundImage, left);
            await page.getByTestId("wallpaper-delete-cancel-btn").click();
            await page.unroute(`**/api/wallpaper/${leftId}`);

            await openHistoryMenu(rightId, "wallpaper-menu-delete");
            assertStringIncludes(
                await page.getByTestId("wallpaper-delete-dialog").innerText(),
                "无法恢复",
            );
            await page.getByTestId("wallpaper-delete-confirm-btn").click();
            await page.getByTestId(`wallpaper-history-item-${rightId}`).waitFor(
                { state: "detached" },
            );
            assertEquals((await prefs()).backgroundImage, left);

            await openHistoryMenu(leftId, "wallpaper-menu-delete");
            await page.getByTestId("wallpaper-delete-confirm-btn").click();
            await page.getByTestId(`wallpaper-history-item-${leftId}`).waitFor({
                state: "detached",
            });
            await waitCurrent(null);
            assertEquals(
                (await prefs()).wallpaperPresentations[left],
                undefined,
            );
            await page.goto(`${origin}/`);
            assertEquals(
                await page.getByTestId("home-wallpaper-surface").getAttribute(
                    "data-wallpaper-image",
                ),
                null,
            );
            await page.goto(`${origin}/settings/appearance`);
        },
    );

    await runE2eStep(
        "URL draft does not PATCH; failed sync recovers and rapid changes retain the latest value",
        async () => {
            const patchResponses: number[] = [];
            page.on("response", (res) => {
                if (
                    res.url().endsWith("/api/preferences") &&
                    res.request().method() === "PATCH"
                ) patchResponses.push(res.status());
            });
            const input = page.getByTestId("wallpaper-input");
            await input.fill("https://");
            await input.pressSequentially("example.com/test.png", { delay: 5 });
            assertEquals(patchResponses, []);
            await page.getByTestId("wallpaper-apply-btn").click();
            await waitCurrent("https://example.com/test.png");

            let fail = true;
            let holdNext = true;
            const held = Promise.withResolvers<void>();
            const release = Promise.withResolvers<void>();
            await page.route("**/api/preferences", async (route) => {
                if (route.request().method() === "PATCH" && fail) {
                    fail = false;
                    await route.fulfill({
                        status: 503,
                        contentType: "application/json",
                        body: JSON.stringify({
                            success: false,
                            error: "暂时无法同步",
                        }),
                    });
                } else {
                    if (route.request().method() === "PATCH" && holdNext) {
                        holdNext = false;
                        held.resolve();
                        await release.promise;
                    }
                    await route.continue();
                }
            });
            await input.fill("https://example.com/recovered.png");
            await page.getByTestId("wallpaper-apply-btn").click();
            await page.locator(
                '.connection-banner[data-banner-kind="sync"]',
            ).waitFor();
            // e2e-copy-ok: explicit a11y/label contract assertion
            const theme = page.getByRole("button", { name: /^切换到/ });
            await theme.click();
            await held.promise;
            await theme.click();
            release.resolve();
            await waitCurrent("https://example.com/recovered.png");
            await page.locator(
                '.connection-banner[data-banner-kind="sync"]',
            ).waitFor({
                state: "detached",
            });
            await page.waitForFunction(async () => {
                const result = await (await fetch("/api/preferences")).json();
                const resolvedTheme = result.data.theme === "system"
                    ? matchMedia("(prefers-color-scheme: dark)").matches
                        ? "dark"
                        : "light"
                    : result.data.theme;
                return document.documentElement.dataset.theme === resolvedTheme;
            });
            assert(!patchResponses.includes(400));
            await page.unroute("**/api/preferences");
        },
    );

    await runE2eStep(
        "anonymous remote URL and local upload survive reload without touching cloud preferences",
        async () => {
            const cloudBefore = await prefs();
            await harness.withPage({}, async (guest) => {
                await guest.goto(`${origin}/settings/appearance`);
                await guest.getByTestId("wallpaper-guest-notice").waitFor();
                const remote =
                    "https://images.unsplash.com/photo-guest-restore";
                await guest.getByTestId("wallpaper-input").fill(remote);
                await guest.getByTestId("wallpaper-apply-btn").click();
                await guest.getByTestId("wallpaper-toast").waitFor();
                await guest.reload();
                await guest.waitForFunction(
                    (value) =>
                        (document.querySelector(
                            '[data-testid="wallpaper-input"]',
                        ) as HTMLInputElement)?.value === value,
                    remote,
                );
                await guest.getByTestId("wallpaper-file-input").setInputFiles(
                    `${files}/subject-0.2.png`,
                );
                await guest.getByTestId("wallpaper-toast").filter({
                    // e2e-copy-ok: localized feedback/confirm dialog contract assertion
                    hasText: "已应用壁纸",
                }).waitFor();
                await guest.reload();
                await guest.getByTestId("wallpaper-current-adjust-focal-btn")
                    .waitFor();
                assertEquals(
                    await guest.getByTestId("wallpaper-current-preview")
                        .getAttribute("data-substrate"),
                    "image",
                );
                await guest.goto(`${origin}/`);
                await guest.waitForFunction(() => {
                    const surface = document.querySelector(
                        '[data-testid="home-wallpaper-surface-image"]',
                    );
                    return surface && getComputedStyle(surface).backgroundImage
                        .includes("data:image/png;base64,");
                });
                assertStringIncludes(
                    await guest.getByTestId("home-wallpaper-surface-image")
                        .evaluate((el) => getComputedStyle(el).backgroundImage),
                    "data:image/png;base64,",
                );
            });
            assertEquals(await prefs(), cloudBefore);
        },
    );

    let uploadedSource = "";
    await runE2eStep("clearing wallpaper detaches current preview", async () => {
        await page.goto(`${origin}/settings/appearance`);
        await page.getByTestId("wallpaper-input").waitFor();
        uploadedSource = await upload(0.3);
        await waitCurrent(uploadedSource);
        await page.getByTestId("wallpaper-clear-btn").click();
        await waitCurrent(null);
        await page.getByTestId("wallpaper-current-preview-image").waitFor({
            state: "detached",
        });
        const preview = page.getByTestId("wallpaper-current-preview");
        if (await preview.count() > 0) {
            assertEquals(
                await preview.getAttribute("data-substrate"),
                "canvas",
                "Remaining preview stage must be the botanical canvas, not an image",
            );
        }
        assertEquals(
            await page.getByTestId("wallpaper-current-adjust-focal-btn")
                .count(),
            0,
            "Adjust focal button must be detached when wallpaper is cleared",
        );
    });

    await runE2eStep(
        "focal composition dialog persists adjusted focal point",
        async () => {
            await openHistoryMenu(
                uploadedSource.split("/").pop()!,
                "wallpaper-menu-set-current",
            );
            await waitCurrent(uploadedSource);
            await page.goto(`${origin}/settings/appearance`);
            const adjustBtn = page.getByTestId(
                "wallpaper-current-adjust-focal-btn",
            );
            await adjustBtn.waitFor();
            await adjustBtn.click();
            await page.getByTestId("wallpaper-preview-dialog").waitFor();

            const focalHint = page.getByTestId("wallpaper-focal-hint");
            await focalHint.waitFor();
            assert(
                (await focalHint.textContent())?.includes("搜索框"),
                "Focal hint must describe the home search box footprint",
            );
            await page.getByTestId("wallpaper-cover-band").waitFor();

            const desktop = page.getByTestId("wallpaper-preview-desktop");
            const box = await desktop.boundingBox();
            assert(box);
            await desktop.click({
                position: { x: box.width * 0.7, y: box.height * 0.4 },
            });
            const savedResponse = page.waitForResponse((r) =>
                r.request().method() === "PATCH" &&
                r.url().endsWith(uploadedSource)
            );
            await page.getByTestId("wallpaper-preview-save-btn").click();
            await savedResponse;
            await page.getByTestId("wallpaper-preview-dialog").waitFor({
                state: "hidden",
            });
            const pres = (await prefs()).wallpaperPresentations[uploadedSource];
            assert(
                Math.abs(pres.composition.focalX - 0.7) < 0.05,
                "Updated focal point must be persisted",
            );
        },
    );

    await runE2eStep("capture visual evidence for Main verification", async () => {
        for (
            const [path, testId, file] of [
                ["/", "home-wallpaper-surface", "home-wallpaper.png"],
                [
                    "/settings/appearance",
                    "wallpaper-current-preview",
                    "settings-live-preview.png",
                ],
            ] as const
        ) {
            await page.goto(origin + path);
            await page.getByTestId(testId).waitFor();
            const proof = `${evidenceDir}/${file}`;
            await page.screenshot({ path: proof });
            assert(await stat(proof));
        }
    });
    assertEquals(errors, []);
});

// 1.4.13 (#370 B5): the hover-revealed card menu covers part of the thumbnail,
// so Escape hides it without moving the pointer or closing settings.
test("壁纸卡片悬停菜单可用 Escape 关闭，移开再悬停恢复", async () => {
    await using harness = await openE2eHarness();
    const user = await harness.app.seedAskFixtureUser();
    const { page } = await harness.newPage({
        viewport: { width: 1440, height: 900 },
    });
    await loginAndVisit(page, harness.origin, "/settings/appearance", user);
    const path = `${harness.app.tempDir}/card.png`;
    await writeCanvasPng(page, path, 640, 360);
    await page.getByTestId("wallpaper-file-input").setInputFiles(path);
    const card = page.locator(".wallpaper-card").first();
    await card.scrollIntoViewIfNeeded();
    const settle = (value: string) =>
        page.waitForFunction(
            (expected) =>
                getComputedStyle(
                    document.querySelector(".wallpaper-card__menu-trigger")!,
                ).opacity === expected,
            value,
        );

    await card.locator(".wallpaper-card__thumbnail").hover();
    await settle("1");
    await page.keyboard.press("Escape");
    await settle("0");
    assert(await page.locator('[data-window-id="settings"]').isVisible());
    await page.mouse.move(0, 0);
    await card.locator(".wallpaper-card__thumbnail").hover();
    await settle("1");
});
