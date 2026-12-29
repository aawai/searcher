import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import {
    assert,
    assertEquals,
    assertNotEquals,
    assertStringIncludes,
} from "@std/assert";
import type { Page, Route } from "playwright";
import {
    AUTH_CREDENTIAL_RULES,
    AUTH_USERNAME_PATTERN,
} from "../../src/shared/contracts.ts";
import { layoutThemes } from "./helpers/evidence.ts";
import { openE2eHarness } from "./helpers/production-app.ts";

async function openAuthFixture() {
    const harness = await openE2eHarness({ domOnly: true });
    const { page } = await harness.newPage({ colorScheme: "light", reducedMotion: "reduce" });
    return {
        origin: harness.origin,
        page,
        [Symbol.asyncDispose]: () => harness.close(),
    };
}

async function visit(page: Page, origin: string, path: string) {
    const response = await page.goto(origin + path);
    assertEquals(response?.status(), 200, path);
    await page.locator("#auth-username").waitFor();
}

type Availability = "unavailable" | "closed" | "open";

function fulfillRegisterAvailability(route: Route, state: Availability) {
    const status = state === "unavailable" ? 503 : 200;
    const body = state === "unavailable"
        ? { code: 503, status: false, message: "注册状态暂不可用" }
        : {
            code: 200,
            status: true,
            data: { allowRegistration: state === "open" },
        };
    return route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(body),
    });
}

const waitForTheme = (page: Page, theme: "light" | "dark") =>
    page.waitForFunction(
        (expected) => document.documentElement.dataset.theme === expected,
        theme,
    );

async function assertAuthGeometry(
    target: Page,
    origin: string,
    path: string,
    width: number,
    colorScheme: "light" | "dark",
) {
    await visit(target, origin, path);
    await waitForTheme(target, colorScheme);
    const geometry = await target.locator(".narrow-form").last().evaluate(
        (surface) => {
            const rect = surface.getBoundingClientRect();
            const max = parseFloat(
                getComputedStyle(surface).getPropertyValue("--layout-auth-max"),
            );
            const controls = [
                ...surface.querySelectorAll("input, button[type=submit]"),
            ].map((el) => {
                const { left, right } = el.getBoundingClientRect();
                return { left, right };
            });
            const lefts = (selector: string) =>
                [...surface.querySelectorAll(selector)].map((el) =>
                    el.getBoundingClientRect().left
                );
            return {
                width: rect.width,
                left: rect.left,
                right: rect.right,
                max,
                controls,
                axes: lefts("h1, form, .auth-footer"),
                labelAxes: lefts("form label"),
                overflow: document.documentElement.scrollWidth > innerWidth,
            };
        },
    );
    const scenario = `${path} ${width}px ${colorScheme}`;
    assert(geometry.width <= geometry.max, `${scenario} narrow surface`);
    assert(!geometry.overflow, `${scenario} horizontal overflow`);
    assert(
        geometry.left > 0 && geometry.right < width,
        `${scenario} page gutters`,
    );
    for (const control of geometry.controls) {
        assert(
            control.left >= geometry.left && control.right <= geometry.right,
            `${scenario} control containment`,
        );
    }
    assert(
        geometry.axes.every((left) => Math.abs(left - geometry.axes[0]) < 1),
        `${scenario} content axis`,
    );
    assert(
        geometry.labelAxes.length > 0 &&
            geometry.labelAxes.every((left) =>
                Math.abs(left - geometry.labelAxes[0]) < 1 &&
                Math.abs(left - geometry.axes[0]) < 1
            ),
        `${scenario} field label axis`,
    );
}

async function assertSwitchLink(
    target: Page,
    origin: string,
    path: string,
    name: string,
    colorScheme: "light" | "dark",
) {
    await visit(target, origin, path);
    await waitForTheme(target, colorScheme);
    const link = target.locator(".auth-footer")
        .getByRole("link", { name, exact: true });
    await link.waitFor();
    const accent = await target.evaluate(() => {
        const probe = document.createElement("span");
        probe.style.color = "var(--accent)";
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
    });
    const appearance = () =>
        link.evaluate((el) => {
            const style = getComputedStyle(el);
            return { color: style.color, decoration: style.textDecorationLine };
        });
    const scenario = `${path} ${colorScheme}`;
    const resting = await appearance();
    assertEquals(resting.color, accent, `${scenario} link color`);
    assertEquals(resting.decoration, "none", `${scenario} resting link`);
    await link.hover();
    assertEquals(
        (await appearance()).decoration,
        "underline",
        `${scenario} hovered link`,
    );
}

test("auth registration exposes accessible credential rules and invalid states", async () => {
    await using fx = await openAuthFixture();
    const { origin, page } = fx;
    await visit(page, origin, "/register");

    const fields = [
        {
            input: page.locator("#auth-username"),
            hint: page.locator("#auth-username-hint"),
            hintId: "auth-username-hint",
            rules: AUTH_CREDENTIAL_RULES.username,
            invalid: "ab",
        },
        {
            input: page.locator("#auth-password"),
            hint: page.locator("#auth-password-hint"),
            hintId: "auth-password-hint",
            rules: AUTH_CREDENTIAL_RULES.password,
            invalid: "short",
        },
    ] as const;

    for (const { input, hint, hintId, rules } of fields) {
        assertEquals(await hint.isVisible(), true);
        assertEquals(await input.getAttribute("aria-describedby"), hintId);
        assertStringIncludes(
            await hint.textContent() ?? "",
            `${rules.minLength}–${rules.maxLength}`,
        );
        assertEquals(
            await input.getAttribute("minlength"),
            String(rules.minLength),
        );
        assertEquals(
            await input.getAttribute("maxlength"),
            String(rules.maxLength),
        );
    }

    const username = fields[0].input;
    assertEquals(await username.getAttribute("pattern"), AUTH_USERNAME_PATTERN);
    await username.fill(" Alice ");
    assertEquals(
        await username.evaluate((el) =>
            (el as HTMLInputElement).checkValidity()
        ),
        true,
    );

    for (const { input, hint, invalid } of fields) {
        const restingColor = await hint.evaluate((el) =>
            getComputedStyle(el).color
        );
        await input.fill(invalid);
        await input.blur();
        assertEquals(await input.getAttribute("aria-invalid"), "true");
        assertNotEquals(
            await hint.evaluate((el) => getComputedStyle(el).color),
            restingColor,
        );
    }
});

test("registration status 503 is not open and can recover after retry", async () => {
    await using fx = await openAuthFixture();
    const { origin, page } = fx;
    let availability: Availability = "unavailable";
    let registrationPosts = 0;
    await page.route("**/api/auth/register", async (route) => {
        const method = route.request().method();
        if (method === "GET") {
            await fulfillRegisterAvailability(route, availability);
            return;
        }
        if (method === "POST") registrationPosts += 1;
        await route.continue();
    });

    await visit(page, origin, "/register");
    const submit = page.locator('form button[type="submit"]');
    const blockedSubmission = page.getByRole("alert");
    const assertBlocked = async (expectedText: string) => {
        await page.getByText(expectedText, { exact: false }).waitFor();
        assertEquals(await submit.isDisabled(), true);
        await page.locator(".narrow-form form").evaluate((form) => {
            (form as HTMLFormElement).requestSubmit();
        });
        await blockedSubmission.waitFor();
        assertStringIncludes(
            await blockedSubmission.textContent() ?? "",
            expectedText,
        );
        assertEquals(registrationPosts, 0);
    };

    await page.locator('[data-auth-status="unknown"]').waitFor();
    assertEquals(await submit.isDisabled(), true);
    await page.locator("#auth-username").fill("auth_recovery_199");
    await page.locator("#auth-display-name").fill("Auth Recovery");
    await page.locator("#auth-password").fill("Auth-recovery-password-199!");
    await assertBlocked("无法获取注册状态，请重试");

    availability = "closed";
    await page.locator('[data-auth-action="retry"]').click();
    await assertBlocked("当前未开放注册");

    availability = "open";
    await page.locator('[data-auth-action="retry"]').click();
    await page.waitForFunction(() => {
        const button = document.querySelector<HTMLButtonElement>(
            '.narrow-form form button[type="submit"]',
        );
        return button !== null && !button.disabled;
    });

    await submit.click();
    await page.waitForURL(origin + "/");
    assertEquals(registrationPosts, 1);
});

test("login keeps the form in place and gates only the register link", async () => {
    await using fx = await openAuthFixture();
    const { origin, page } = fx;
    let availability: "unavailable" | "closed" = "closed";
    const check = Promise.withResolvers<void>();
    let pendingCheck = check.promise;
    await page.route("**/api/auth/register", async (route) => {
        if (route.request().method() !== "GET") {
            await route.continue();
            return;
        }
        await pendingCheck;
        await fulfillRegisterAvailability(route, availability);
    });
    const registerLink = page.locator('a[href^="/register"]');
    const statusMessages = page.locator(
        ".auth-body :is([role=status], [role=alert])",
    );
    const usernameTop = () =>
        page.locator("#auth-username").evaluate((el) =>
            el.getBoundingClientRect().top
        );
    const assertSteady = async (label: string, expectedTop?: number) => {
        assertEquals(await registerLink.count(), 0, label);
        assertEquals(await statusMessages.count(), 0, label);
        if (expectedTop !== undefined) {
            assertEquals(await usernameTop(), expectedTop, "form position");
        }
    };

    await visit(page, origin, "/login");
    const pendingTop = await usernameTop();
    await assertSteady("pending check");

    const closedResponse = page.waitForResponse("**/api/auth/register");
    check.resolve();
    await closedResponse;
    await page.evaluate(() =>
        new Promise((resolve) => requestAnimationFrame(resolve))
    );
    await assertSteady("closed registration", pendingTop);

    availability = "unavailable";
    pendingCheck = Promise.resolve();
    const unavailableResponse = page.waitForResponse("**/api/auth/register");
    await visit(page, origin, "/login");
    await unavailableResponse;
    await assertSteady("unknown registration", pendingTop);
});

test("login reports empty fields in their rows without submitting", async () => {
    await using fx = await openAuthFixture();
    const { origin, page } = fx;
    let loginPosts = 0;
    await page.route("**/api/auth/login", async (route) => {
        loginPosts += 1;
        await route.continue();
    });
    await visit(page, origin, "/login");
    assertEquals(await page.title(), "登录 · Searcher");
    const username = page.locator("#auth-username");
    const password = page.locator("#auth-password");
    const submit = page.locator('form button[type="submit"]');
    const focusedId = () => page.evaluate(() => document.activeElement?.id);

    await submit.click();
    assertEquals(await focusedId(), "auth-username");
    assertEquals(await username.getAttribute("aria-invalid"), "true");
    assertEquals(
        await page.locator("#auth-username-hint").getByRole("alert")
            .textContent(),
        "请输入用户名或邮箱",
    );

    await username.fill("someone");
    await submit.click();
    assertEquals(await focusedId(), "auth-password");
    assertEquals(await username.getAttribute("aria-invalid"), null);
    assertEquals(await password.getAttribute("aria-invalid"), "true");
    assertEquals(
        await page.locator("#auth-password-hint").getByRole("alert")
            .textContent(),
        "请输入密码",
    );
    assertEquals(loginPosts, 0);
});

test("login accepts an email longer than the username limit", async () => {
    await using fx = await openAuthFixture();
    const { origin, page } = fx;
    const email = `${"longidentifier".repeat(3)}@example.com`;
    const password = "Long-email-password-199!";
    const registered = await page.request.post(`${origin}/api/auth/register`, {
        headers: { origin },
        data: {
            username: "long_email_user",
            email,
            displayName: "Long Email",
            password,
        },
    });
    assertEquals(registered.status(), 200);
    const logout = await page.request.post(`${origin}/api/auth/logout`, {
        headers: { origin },
    });
    assertEquals(logout.status(), 200);

    await visit(page, origin, "/login");
    const identifier = page.locator("#auth-username");
    await identifier.fill(email);
    assertEquals(await identifier.inputValue(), email);
    await page.locator("#auth-password").fill(password);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL(`${origin}/`);
});

test("login invalid credentials point to the administrator reset", async () => {
    await using fx = await openAuthFixture();
    const { origin, page } = fx;
    await visit(page, origin, "/login");
    assertEquals(
        await page.locator("#auth-username").getAttribute("pattern"),
        null,
    );
    await page.locator("#auth-username").fill("missing_auth_user_199");
    await page.locator("#auth-password").fill("Incorrect-password-199!");
    await page.locator('form button[type="submit"]').click();
    const error = page.getByRole("alert");
    await error.waitFor();
    assertEquals(
        await error.textContent(),
        "用户名、邮箱或密码错误。忘记密码请联系管理员重置。",
    );
});

test("auth surfaces keep responsive geometry and accent switch links in both themes", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    const { origin } = harness;

    await runE2eStep("auth surfaces retain responsive geometry", async () => {
        await harness.withPage({}, async (target) => {
            for (const colorScheme of layoutThemes()) {
                await target.emulateMedia({
                    colorScheme,
                    reducedMotion: "reduce",
                });
                for (const width of [390, 768, 1440]) {
                    await target.setViewportSize({ width, height: 900 });
                    for (const path of ["/login", "/register"]) {
                        await assertAuthGeometry(
                            target,
                            origin,
                            path,
                            width,
                            colorScheme,
                        );
                    }
                }
            }
        });
    });

    await runE2eStep(
        "auth switch links use the accent color and underline on hover",
        async () => {
            await harness.withPage({}, async (target) => {
                for (const colorScheme of ["light", "dark"] as const) {
                    await target.emulateMedia({ colorScheme });
                    for (
                        const [path, name] of [
                            ["/login", "注册"],
                            ["/register", "登录"],
                        ] as const
                    ) {
                        await assertSwitchLink(
                            target,
                            origin,
                            path,
                            name,
                            colorScheme,
                        );
                    }
                }
            });
        },
    );
});
