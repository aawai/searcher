import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import type { Page } from "playwright";
import { documents } from "../../src/db/schema.ts";
import {
    apiRequest,
    authenticateContext,
    openE2eHarness,
    type ProductionAppInstance,
} from "./helpers/production-app.ts";

interface Note {
    id: string;
    title: string | null;
    body: string;
    isHomeFixed: boolean;
    isFavorite: boolean;
}

async function activeNotes(page: Page): Promise<Note[]> {
    const { items } = await apiRequest<{ items: { id: string }[] }>(
        page,
        "/api/documents?limit=50",
    );
    return await Promise.all(
        items.map(({ id }) => apiRequest<Note>(page, `/api/documents/${id}`)),
    );
}

async function storedNoteCount(app: ProductionAppInstance): Promise<number> {
    return (await app.store.run((db) => db.select().from(documents).all()))
        .length;
}

const shareUrl = (origin: string, fields: Record<string, string>) =>
    `${origin}/share?${new URLSearchParams(fields)}`;

test("share target records the shared page as a note #238", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    const user = await harness.app.seedAskFixtureUser({
        username: "share_target",
        password: "Share-target-pass-238!",
    });

    await runE2eStep("signed in: the note appears with 撤销", async () => {
        await harness.withPage({}, async (page) => {
            await authenticateContext(page.context(), harness.app, { id: user.userId });
            await page.goto(shareUrl(harness.origin, {
                title: "Example Domain",
                text: "Worth reading",
                url: "https://example.com/a",
            }));
            await page.locator('[data-toast-kind="undo"]').filter({
                hasText: "Example Domain",
            }).waitFor();
            assertEquals(page.url(), harness.origin + "/");
            const [note] = await activeNotes(page);
            assertEquals(note.title, "Example Domain");
            assertEquals(note.body, "https://example.com/a\n\nWorth reading");
            assertEquals(note.isHomeFixed, false);
            assertEquals(note.isFavorite, false);

            // The share was consumed: a reload records nothing again.
            await page.reload();
            await page.locator("main").waitFor();
            await page.locator('[data-toast-kind="undo"]').waitFor({
                state: "detached",
            });
            assertEquals((await activeNotes(page)).length, 1);

            await page.goto(shareUrl(harness.origin, {
                title: "Second share",
                url: "https://example.com/b",
            }));
            const secondToast = page.locator('[data-toast-kind="undo"]').filter(
                { hasText: "Second share" },
            );
            await secondToast.waitFor();
            await secondToast.locator('[data-toast-action="undo"]').click();
            await secondToast.waitFor({ state: "detached" });
            assertEquals(
                (await activeNotes(page)).map((item) => item.title),
                ["Example Domain"],
            );
        });
    });

    await runE2eStep(
        "guest: nothing reaches the server until sign-in, then it is recorded",
        async () => {
            const before = await storedNoteCount(harness.app);
            await harness.withPage({}, async (page) => {
                const leaks: string[] = [];
                page.on("request", (req) => {
                    const sent = [
                        req.url(),
                        req.postData() ?? "",
                        req.headers()["referer"] ?? "",
                    ].join(" ");
                    if (
                        sent.includes("guest-secret-238") &&
                        new URL(req.url()).pathname !== "/share"
                    ) leaks.push(`${req.method()} ${req.url()}`);
                });
                await page.goto(shareUrl(harness.origin, {
                    title: "Guest share",
                    text: "guest-secret-238",
                    url: "https://example.com/g",
                }));
                await page.waitForURL(`${harness.origin}/login?next=%2Fshare`);
                await page.locator("#auth-username").waitFor();
                assertEquals(await storedNoteCount(harness.app), before);

                await page.locator("#auth-username").fill(user.username);
                await page.locator("#auth-password").fill(user.password);
                await page.locator('form button[type="submit"]').click();
                await page.locator('[data-toast-kind="undo"]').filter({
                    hasText: "Guest share",
                }).waitFor();
                assertEquals(page.url(), harness.origin + "/");
                const note = (await activeNotes(page)).find((item) =>
                    item.title === "Guest share"
                );
                assert(note, "guest share recorded after sign-in");
                assertEquals(
                    note.body,
                    "https://example.com/g\n\nguest-secret-238",
                );
                assertEquals(
                    leaks.filter((leak) =>
                        !leak.startsWith("POST ") ||
                        !leak.endsWith("/api/documents")
                    ),
                    [],
                    "only the sign-in's note creation carries the share",
                );
                assertEquals(
                    await page.evaluate(() => ({
                        pending: sessionStorage.getItem(
                            "searcher:share:pending",
                        ),
                        leaked: Object.values(sessionStorage).some((v) =>
                            v.includes("guest-secret-238")
                        ),
                    })),
                    { pending: null, leaked: false },
                );
            });
        },
    );
});
