import { expect, test, vi } from "vitest";
import { type ReactNode, useRef, useState } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { SessionsSection } from "../features/account/SessionsSection.tsx";
import { NavigationGuardProvider, useNavigationPending } from "./navigation-guards.tsx";
import { useHomeLeaveGuard, useNotesLeaveIntent, usePrivateLockGuard } from "./use-home-leave-guard.ts";
import { DocumentLockSection } from "../features/account/DocumentLockSection.tsx";
import { clearCachedDocumentLockStatus } from "../features/documents/document-lock-api.ts";
import type { AppSessionRouteIntent } from "../components/searcher/AppSessionProvider.tsx";
import { withMounted } from "../testing/react.ts";
import { EscapeLayerProvider } from "../components/ui/escape-layer-stack.tsx";
import { SecurityPasswordSection } from "../features/account/SecurityPasswordSection.tsx";
import { setInputValue } from "../features/ask/test-helpers.ts";
import * as network from "../lib/api.ts";
import { okEnvelopeResponse } from "../testing/helpers.ts";
import type { PageHost } from "./page-host.tsx";
import { hasAccountDrafts, ownerPrefix, renewDraftSession } from "./session-drafts.ts";

function guardedAccount(section: ReactNode) {
    let dirty = true;
    let decision: AppSessionRouteIntent | null = null;
    const session = { isCurrent: () => true };
    const route = { view: "documents/edit", id: "private" } as const;
    let relock: () => void;
    function Home() {
        const [revision, setRevision] = useState(0);
        const privateOwner = useRef({
            id: route.id,
            leave: () => new Promise<boolean>((resolve) => {
                decision = { proceed: () => resolve(true), reset: () => resolve(false) };
            }),
        });
        const requestLeave = useNotesLeaveIntent(null, route, session);
        usePrivateLockGuard(privateOwner, requestLeave);
        relock = () => {
            dirty = false;
            setRevision((value) => value + 1);
        };
        useHomeLeaveGuard({
            sessionKey: "",
            navigationRef: useRef(null),
            revision,
            onRouteBlocked: (intent) => { decision = intent; },
            isExternalDirty: () => dirty,
        });
        const pending = useNavigationPending();
        return pending ? <output data-leave-pending /> : null;
    }
    const router = createMemoryRouter([{
        path: "*",
        element: (
            <NavigationGuardProvider>
                <Home />
                <EscapeLayerProvider>{section}</EscapeLayerProvider>
            </NavigationGuardProvider>
        ),
    }]);
    return {
        router,
        relock: () => relock(),
        stay: () => decision!.reset(),
        discard: () => {
            dirty = false;
            decision!.proceed();
        },
    };
}

test.each(["change", "reset", "relock", "policy"])("私密设置 %s 先保护未保存输入，拒绝后不撤权", async (action) => {
    await withMounted(async ({ env, render, actFlush, mustQuery, document }) => {
        const status = {
            hasPassword: true,
            autoLockPolicy: "idle_10m",
            unlocked: true,
            expiresAt: Date.now() + 60_000,
            unlockedDocumentId: "private",
            encryptionAvailable: true,
        };
        const fetch = vi.spyOn(globalThis, "fetch")
            .mockResolvedValueOnce(okEnvelopeResponse(status))
            .mockResolvedValueOnce(okEnvelopeResponse({ ...status, unlocked: false }));
        const account = guardedAccount(<DocumentLockSection isCurrent={() => true} />);
        try {
            await render(<RouterProvider router={account.router} />);
            const submit = async () => {
                if (action === "policy") {
                    await actFlush(() => mustQuery("[data-account-doc-lock-policy]").click());
                    await actFlush(() => mustQuery('[data-account-doc-lock-policy-option="idle_5m"]').click());
                } else if (action === "relock") {
                    await actFlush(() => mustQuery('[data-account-doc-lock-action="relock"]').click());
                } else {
                    await actFlush(() => {
                        mustQuery("form").dispatchEvent(
                            new window.Event("submit", { bubbles: true, cancelable: true }),
                        );
                    });
                }
            };
            if (action === "change" || action === "reset") {
                await actFlush(() => mustQuery('[data-account-doc-lock-action="' + action + '"]').click());
                await actFlush(() => {
                    for (const input of document.querySelectorAll<HTMLInputElement>("form input")) {
                        input.focus();
                        setInputValue(input, "Updated#67128", env.win);
                    }
                });
            }
            await submit();
            expect(fetch).toHaveBeenCalledOnce();
            await actFlush(account.stay);
            expect(fetch).toHaveBeenCalledOnce();
            await submit();
            expect(fetch).toHaveBeenCalledOnce();
            await actFlush(account.discard);
            expect(fetch).toHaveBeenCalledTimes(2);
            const target = action === "change" || action === "reset" ? "password" : action;
            expect(fetch.mock.calls[1][0]).toContain("/api/documents/lock/" + target);
        } finally {
            account.router.dispose();
            fetch.mockRestore();
            clearCachedDocumentLockStatus();
        }
    });
});

test("当前设备退出需等待私密文档处理，取消不撤销登录", async () => {
    await withMounted(async ({ render, actFlush, mustQuery }) => {
        network.bindApiAccount("alice");
        const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(okEnvelopeResponse({
            devices: [{ id: "d1", isCurrent: true, userAgent: "browser", createdAt: 1 }],
        }));
        const logout = vi.fn().mockResolvedValue(false);
        const account = guardedAccount(
            <SessionsSection
                host={{ navigate: vi.fn() } as unknown as PageHost}
                userId="alice"
                logout={logout}
                authSession={{ generation: 1, isCurrent: () => true }}
                mountedRef={{ current: true }}
                isCurrent={() => true}
            />,
        );
        try {
            await render(<RouterProvider router={account.router} />);
            const confirm = async () => {
                await actFlush(() => mustQuery(".account-device-item button").click());
                await actFlush(() => mustQuery("[data-agent-confirm]").click());
                expect(logout).not.toHaveBeenCalled();
            };
            await confirm();
            await actFlush(account.stay);
            expect(logout).not.toHaveBeenCalled();
            await confirm();
            await actFlush(account.relock);
            expect(logout).not.toHaveBeenCalled();
            await actFlush(account.discard);
            expect(logout).toHaveBeenCalledExactlyOnceWith({ force: true });
        } finally {
            account.router.dispose();
            fetch.mockRestore();
            network.bindApiAccount(null);
        }
    });
});

test.each([false, true])("password success clears only the departing generation (renewed: %s)", async (renewed) => {
    await withMounted(async ({ env, render, actFlush, mustQuery }) => {
        for (const owner of ["alice", "bob"])
            window.localStorage.setItem(ownerPrefix(owner) + "data:draft", "unsent");
        network.bindApiAccount("alice");
        const request = Promise.withResolvers<Response>();
        const fetch = vi.spyOn(globalThis, "fetch").mockReturnValue(request.promise);
        const logout = vi.fn();
        let current = true;
        const account = guardedAccount(
            <SecurityPasswordSection
                host={{ navigate: vi.fn() } as unknown as PageHost}
                userId="alice"
                logout={logout}
                isForcedReset={false}
                isCurrent={() => current}
            />,
        );
        try {
            await render(<RouterProvider router={account.router} />);
            await actFlush(() => mustQuery("button").click());
            await actFlush(() => {
                for (const field of ["current", "new", "confirm"]) {
                    const input = mustQuery<HTMLInputElement>("#account-" + field + "-password");
                    input.focus();
                    setInputValue(
                        input,
                        field === "current" ? "Previous#3491" : "Updated#67128",
                        env.win,
                    );
                }
            });
            const submit = () => actFlush(() => {
                mustQuery("form").dispatchEvent(
                    new window.Event("submit", { bubbles: true, cancelable: true }),
                );
            });
            await submit();
            expect(mustQuery("[data-leave-pending]")).toBeTruthy();
            expect(fetch).not.toHaveBeenCalled();
            await actFlush(account.stay);
            expect(fetch).not.toHaveBeenCalled();
            await submit();
            expect(fetch).not.toHaveBeenCalled();
            await actFlush(account.discard);
            expect(fetch).toHaveBeenCalledOnce();
            expect(hasAccountDrafts("alice")).toBe(true);
            current = false;
            network.bindApiAccount(renewed ? "alice" : null);
            const newer = ownerPrefix("alice") + "data:newer";
            if (renewed) {
                renewDraftSession("alice");
                window.localStorage.setItem(newer, "new input");
            }
            await actFlush(() => request.resolve(okEnvelopeResponse({ ok: true })));
            expect(window.localStorage.getItem(ownerPrefix("alice") + "data:draft")).toBeNull();
            if (renewed) expect(window.localStorage.getItem(newer)).toBe("new input");
            expect(hasAccountDrafts("alice")).toBe(renewed);
            expect(hasAccountDrafts("bob")).toBe(true);
            expect(logout).not.toHaveBeenCalled();
        } finally {
            account.router.dispose();
            fetch.mockRestore();
            network.bindApiAccount(null);
        }
    });
});
