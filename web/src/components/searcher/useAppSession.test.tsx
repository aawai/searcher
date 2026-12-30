import { createRef, startTransition, Suspense, useLayoutEffect } from "react";
import { expect, test, vi } from "vitest";
import { api } from "../../lib/api.ts";
import { normalizeAppearance } from "../../app/state.tsx";
import { withMounted } from "../../testing/react.ts";
import { type AppSessionNavigation, AppSessionProvider, useAppSessionContext } from "./AppSessionProvider.tsx";
import { type AppSession, useAppSession } from "./useAppSession.ts";
import { type LogoSession, useLogoSession } from "./useLogoSession.ts";

test("a failed candidate download never uploads the HTTP error body", () =>
    withMounted(async ({ render, actFlush }) => {
        const onError = vi.fn();
        const onSelect = vi.fn();
        let logo: LogoSession;
        function Draft() {
            const current = useLogoSession({
                sessionKey: "app",
                enabled: true,
                iconEpoch: 1,
                request: api,
                siteName: "Site",
                onSelect,
                onError,
                onClose: vi.fn(),
            });
            useLayoutEffect(() => {
                logo = current;
            });
            return null;
        }
        const download = vi.spyOn(globalThis, "fetch")
            .mockResolvedValueOnce(Response.json({ status: true, data: { models: [], defaults: {} } }))
            .mockResolvedValueOnce(Response.json({ status: true, data: [] }))
            .mockResolvedValueOnce(Response.json({ status: true, data: {} }))
            .mockResolvedValue(new Response("Not found", { status: 404 }));
        try {
            await render(<Draft />);
            await actFlush(() => logo.choose({ dataUrl: "/missing", style: "flat" }, 0));
            expect(download.mock.calls.map(([url]) => url)).not.toContain(
                "/api/webapp-icons/upload",
            );
            expect(onSelect).not.toHaveBeenCalled();
            expect(onError).toHaveBeenCalledWith("HTTP 404");
            expect(logo!.busy).toBe(false);
            expect(logo!.selectedCandidateIndex).toBeNull();
        } finally {
            download.mockRestore();
        }
    }));

test("the leave guard protects a hidden draft until the provider unmounts", () =>
    withMounted(async ({ render, actFlush, host }) => {
        const navigationRef = createRef<AppSessionNavigation>();
        const suspended = new Promise<never>(() => {});
        const options = {
            sessionKey: "app",
            editingApp: null,
            defaultGroupId: "",
            groups: [],
            existingApps: [],
            appearance: normalizeAppearance({}),
            onClose: vi.fn(),
            onSaved: vi.fn(),
        };
        function Draft({ pause }: { pause: boolean }) {
            const session = useAppSessionContext();
            if (pause) throw suspended;
            return <button onClick={() => session.setAppName("draft")}>edit</button>;
        }
        const view = (pause: boolean) => (
            <Suspense fallback="waiting">
                <AppSessionProvider navigationRef={navigationRef} options={options}>
                    <Draft pause={pause} />
                </AppSessionProvider>
            </Suspense>
        );
        await render(view(false));
        await actFlush(() => host.querySelector("button")!.click());
        await render(view(true));
        expect(navigationRef.current?.isDirty).toBe(true);
        await render(null);
        expect(navigationRef.current).toBeNull();
    }));

test("a hidden draft resumes its icon request when Suspense reveals it again", () =>
    withMounted(async ({ render, actFlush, host }) => {
        const response = Promise.withResolvers<Response>();
        const suspended = new Promise<never>(() => {});
        const appearance = normalizeAppearance({});
        let session!: AppSession;
        function Draft({ pause }: { pause: boolean }) {
            const current = useAppSession({
                sessionKey: "app",
                editingApp: null,
                defaultGroupId: "",
                groups: [],
                existingApps: [],
                appearance,
                onClose: vi.fn(),
                onSaved: vi.fn(),
            });
            useLayoutEffect(() => { session = current; });
            if (pause) throw suspended;
            return null;
        }
        const view = (pause: boolean) => (
            <Suspense fallback="waiting"><Draft pause={pause} /></Suspense>
        );
        const fetchIcon = vi.spyOn(globalThis, "fetch").mockReturnValueOnce(response.promise);
        try {
            await render(view(false));
            await actFlush(() => session.setIconImageUrl("https://example.org/icon"));
            await actFlush(() => { void session.handleUseImageUrl(); });
            await render(view(true));
            expect(host.textContent).toBe("waiting");
            await render(view(false));
            await actFlush(() => response.resolve(Response.json({
                status: true,
                data: { id: "icon", url: "/icons/icon" },
            })));
            expect(session.iconPreviewUrl).toBe("/icons/icon");
            expect(session.isFetchingUrlIcon).toBe(false);
        } finally {
            fetchIcon.mockRestore();
        }
    }));

test("pending icon belongs to the committed draft, not a suspended or reopened app", () =>
    withMounted(async ({ render, root, actFlush }) => {
        const appearance = normalizeAppearance({});
        const suspended = new Promise<never>(() => {});
        let session: AppSession;
        function Draft({ id, pause }: { id: string; pause?: boolean }) {
            const current = useAppSession({
                sessionKey: id,
                editingApp: {
                    id,
                    name: id,
                    url: `https://${id}.example/`,
                    iconSource: "url",
                    iconAssetId: id,
                    iconUrl: `/icons/${id}`,
                },
                defaultGroupId: "",
                groups: [],
                existingApps: [],
                appearance,
                onClose: vi.fn(),
                onSaved: vi.fn(),
            });
            useLayoutEffect(() => {
                session = current;
            });
            if (pause) throw suspended;
            return <span>{current.iconPreviewUrl}</span>;
        }
        const view = (id: string, pause = false) => (
            <Suspense fallback={null}>
                <Draft id={id} pause={pause} />
            </Suspense>
        );
        const first = Promise.withResolvers<Response>();
        const second = Promise.withResolvers<Response>();
        const fetchIcon = vi.spyOn(globalThis, "fetch")
            .mockReturnValueOnce(first.promise)
            .mockReturnValueOnce(second.promise);
        const result = (id: string) => Response.json({
            status: true,
            data: { id, url: `/icons/${id}` },
        });
        try {
            await render(view("a"));
            await actFlush(() => session.setIconImageUrl("https://example.org/icon"));
            await actFlush(() => { void session.handleUseImageUrl(); });
            await actFlush(() => startTransition(() => root.render(view("b", true))));
            await actFlush(() => first.resolve(result("selected")));
            expect(session!.iconPreviewUrl).toBe("/icons/selected");
            await actFlush(() => { void session.handleUseImageUrl(); });
            const stale = session!.handleUseImageUrl;
            await render(view("b"));
            expect(session!.logo.referenceIcon?.assetId).toBe("b");
            await render(view("a"));
            await actFlush(() => second.resolve(result("late")));
            await actFlush(stale);
            expect(fetchIcon).toHaveBeenCalledTimes(2);
            expect(session!.iconPreviewUrl).toBe("/icons/a");
            expect(session!.isFetchingUrlIcon).toBe(false);
            expect(session!.isDirty).toBe(false);
        } finally {
            fetchIcon.mockRestore();
        }
    }));
