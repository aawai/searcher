import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { withTestApp } from "../../testing/helpers.ts";
import { SystemSettingsStore } from "../system/settings-store.ts";
import { WebAppIconService } from "../webapp-icons/service.ts";
import type { WebAppDto } from "./service.ts";

test("webapp icon backfill preserves manual edits and never blocks creation", async () => {
    let finishFetch: (() => void) | undefined;
    let fetchStarted: (() => void) | undefined;
    let failFetch = false;
    let calls = 0;

    class Icons extends WebAppIconService {
        override async fetchAndSaveFromWebsite(
            userId: string | null,
            _url: string,
        ) {
            calls++;
            fetchStarted?.();
            if (failFetch) throw new Error("Website unavailable");
            const gate = Promise.withResolvers<void>();
            finishFetch = gate.resolve;
            await gate.promise;
            return {
                id: "real-icon",
                ownerUserId: userId,
                contentType: "image/png",
                size: 1,
                sha256: "hash",
                relativePath: "real-icon.png",
                createdAt: 1,
                url: "/api/webapp-icons/real-icon",
                siteName: "Website",
            };
        }
    }

    try {
        await withTestApp(async (ctx) => {
            const { token } = await ctx.registerUser("iconcontract");
            const item = await ctx.ok<WebAppDto>("/api/webapps", {
                method: "POST",
                token,
                body: { name: "Fast creation", url: "https://example.com" },
            });
            assertEquals(calls, 0);

            const startFetch = () => {
                const gate = Promise.withResolvers<void>();
                fetchStarted = gate.resolve;
                return {
                    pending: ctx.ok<WebAppDto>(
                        `/api/webapps/${item.id}/fetch-icon`,
                        { method: "POST", token },
                    ),
                    started: gate.promise,
                };
            };

            const first = startFetch();
            await first.started;
            // Must complete while external fetch is still pending
            await ctx.ok<WebAppDto>(`/api/webapps/${item.id}`, {
                method: "PATCH",
                token,
                body: { iconAssetId: "manual", iconSource: "upload" },
            });
            finishFetch!();
            assertEquals((await first.pending).iconAssetId, "manual");
            assertEquals(
                (await ctx.ok<WebAppDto>(`/api/webapps/${item.id}`, { token }))
                    .iconSource,
                "upload",
            );

            await ctx.ok(`/api/webapps/${item.id}/fetch-icon`, {
                method: "POST",
                token,
            });
            assertEquals(calls, 1);

            await ctx.ok(`/api/webapps/${item.id}`, {
                method: "PATCH",
                token,
                body: { iconAssetId: null, iconSource: "default" },
            });
            failFetch = true;
            assertEquals(
                (await ctx.request(`/api/webapps/${item.id}/fetch-icon`, {
                    method: "POST",
                    token,
                })).status,
                400,
            );
            assertEquals(
                (await ctx.ok<WebAppDto>(`/api/webapps/${item.id}`, { token }))
                    .iconAssetId,
                null,
            );

            failFetch = false;
            const stale = startFetch();
            await stale.started;
            await ctx.ok(`/api/webapps/${item.id}`, {
                method: "PATCH",
                token,
                body: { url: "https://changed.example/" },
            });
            finishFetch!();
            assertEquals((await stale.pending).iconAssetId, null);

            const next = startFetch();
            await next.started;
            finishFetch!();
            const backfilled = await next.pending;
            assertEquals(backfilled.iconAssetId, "real-icon");
            assertEquals(backfilled.iconSource, "website");
        }, {
            settings: new SystemSettingsStore(":memory:"),
            icons: new Icons(),
        });
    } finally {
        finishFetch?.();
    }
});
