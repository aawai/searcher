import { assert } from "@std/assert";
import type {
    Browser,
    BrowserContext,
    Locator,
    Page,
    Request,
    Response,
} from "playwright";
import { launchBrowser, type RectBox } from "./browser.ts";
import {
    apiRequest,
    type ProductionAppInstance,
    registerUser,
    startProductionApp,
} from "./production-app.ts";

export type Box = RectBox;

export interface CreateNoteInput {
    /** `null`/omitted creates an untitled note whose display title is its body. */
    title?: string | null;
    body: string;
    isHomeFixed?: boolean;
    homeSortOrder?: number;
}

/** Registers a fresh account and leaves the page on the home surface. */
export async function registerHomeNoteUser(
    page: Page,
    origin: string,
    username: string,
): Promise<void> {
    await registerUser(page, origin, {
        username,
        password: "Home-notes-285!",
        waitForSelector: "main",
    });
}

/** Creates a note through the API; the caller owns reloads. */
export function createHomeNote(
    page: Page,
    input: CreateNoteInput,
): Promise<{ id: string; version: number }> {
    return apiRequest<{ id: string; version: number }>(
        page,
        "/api/documents",
        "POST",
        {
            title: input.title ?? null,
            body: input.body,
            isHomeFixed: input.isHomeFixed ?? true,
            homeSortOrder: input.homeSortOrder ?? 0,
        },
    );
}

export function homeNote(page: Page, title: string): Locator {
    return page.locator(".home-masthead__entry").filter({
        hasText: title,
    }).first();
}

export async function waitForNoteCards(
    page: Page,
    count: number,
): Promise<void> {
    await page.waitForFunction(
        (expected) =>
            document.querySelectorAll(".home-masthead__entry").length ===
                expected,
        count,
    );
}

export async function reloadHome(page: Page): Promise<void> {
    await page.reload();
    await page.locator("main").first().waitFor();
}

/** Grabs a masthead entry and drags vertically with the mouse. */
export async function dragWithMouse(
    page: Page,
    entry: Locator,
    dx: number,
    dy: number,
): Promise<void> {
    const box = await entry.boundingBox();
    assert(box, "drag entry has no box");
    const x = box.x + 24;
    const y = box.y + box.height / 2;
    const length = Math.hypot(dx, dy) || 1;
    const nudge = 8;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(
        x + (dx / length) * nudge,
        y + (dy / length) * nudge,
    );
    const steps = 10;
    for (let step = 1; step <= steps; step++) {
        await page.mouse.move(
            x + (dx * step) / steps,
            y + (dy * step) / steps,
        );
        await page.waitForTimeout(16);
    }
    await page.mouse.up();
}

function isHomeOrderWrite(request: Request): boolean {
    return request.method() === "PATCH" &&
        /\/api\/documents\/home-order$/.test(request.url());
}

export function homeOrderPatch(page: Page): Promise<Response> {
    return page.waitForResponse(
        (response) => isHomeOrderWrite(response.request()) && response.ok(),
    );
}

export function captureHomeOrderWrites(page: Page): {
    writes: () => ReadonlyArray<{ ids: string[] }>;
    reset: () => void;
} {
    let writes: Array<{ ids: string[] }> = [];
    page.on("request", (request) => {
        if (!isHomeOrderWrite(request)) return;
        const raw = request.postData();
        if (!raw) return;
        try {
            const parsed: unknown = JSON.parse(raw);
            if (
                typeof parsed === "object" && parsed !== null &&
                "ids" in parsed && Array.isArray(parsed.ids) &&
                parsed.ids.every((id) => typeof id === "string")
            ) writes.push({ ids: parsed.ids });
        } catch { /* ignore invalid payload */ }
    });
    return {
        writes: () => writes,
        reset: () => {
            writes = [];
        },
    };
}

export interface HomeNotesFixture extends AsyncDisposable {
    app: ProductionAppInstance;
    browser: Browser;
    context: BrowserContext;
    page: Page;
    close: () => Promise<void>;
}

/** Starts a production app with one signed-in account at the requested viewport. */
export async function openHomeNotesFixture(
    options: {
        viewport: { width: number; height: number };
        colorScheme?: "light" | "dark";
        hasTouch?: boolean;
    },
): Promise<HomeNotesFixture> {
    const app = await startProductionApp();
    const browser = await launchBrowser({
        ignoreDefaultArgs: ["--hide-scrollbars"],
    });
    const context = await browser.newContext({
        viewport: options.viewport,
        colorScheme: options.colorScheme ?? "light",
        hasTouch: options.hasTouch ?? false,
    });
    const page = await context.newPage();
    await registerHomeNoteUser(
        page,
        app.origin,
        `notes_${crypto.randomUUID().slice(0, 8)}`,
    );
    const close = async () => {
        await context.close();
        await browser.close();
        await app.close();
    };
    return {
        app,
        browser,
        context,
        page,
        close,
        [Symbol.asyncDispose]: close,
    };
}
