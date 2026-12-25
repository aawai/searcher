import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { act, useRef, useState } from "react";
import {
    createMemoryRouter,
    Outlet,
    RouterProvider,
    useLocation,
    useNavigate,
} from "react-router-dom";
import type {
    AppSessionNavigation,
    AppSessionRouteIntent,
} from "../components/searcher/AppSessionProvider.tsx";
import { flushMicrotasks } from "../testing/helpers.ts";
import { withMounted } from "../testing/react.ts";
import { NavigationGuardProvider } from "./navigation-guards.tsx";
import { useHomeLeaveGuard } from "./use-home-leave-guard.ts";

test("useHomeLeaveGuard: blocks dirty external note when app form is closed and dirty lazy app session when open", async () => {
    await withMounted(async (ctx) => {
        let externalDirty = true;
        let blockedIntent: AppSessionRouteIntent | null = null;
        let committed = 0;
        let currentPath = "/";
        let goTo: ((to: string) => void) | null = null;
        let setFormMode:
            | ((
                next: {
                    sessionKey: string;
                    session: AppSessionNavigation | null;
                },
            ) => void)
            | null = null;

        function Harness() {
            const location = useLocation();
            const navigate = useNavigate();
            const [mode, setMode] = useState<{
                sessionKey: string;
                session: AppSessionNavigation | null;
            }>({ sessionKey: "", session: null });
            currentPath = location.pathname;
            goTo = (to) => navigate(to);
            setFormMode = setMode;
            const navRef = useRef<AppSessionNavigation | null>(null);
            navRef.current = mode.session;
            useHomeLeaveGuard({
                sessionKey: mode.sessionKey,
                navigationRef: navRef,
                revision: mode.session?.isDirty ? 1 : 0,
                onRouteBlocked: (intent) => {
                    blockedIntent = intent;
                },
                onRouteCommitted: () => {
                    committed++;
                },
                isExternalDirty: () => externalDirty,
            });
            return <div id="path">{location.pathname}</div>;
        }

        const router = createMemoryRouter([
            {
                path: "/",
                element: (
                    <NavigationGuardProvider>
                        <Outlet />
                    </NavigationGuardProvider>
                ),
                children: [
                    { index: true, element: <Harness /> },
                    { path: "other", element: <div id="other">OTHER</div> },
                ],
            },
        ], { initialEntries: ["/"] });

        await act(async () => {
            ctx.root.render(<RouterProvider router={router} />);
            await flushMicrotasks(4);
        });

        // 1. App form closed, external note dirty -> blocks navigation without AppSessionProvider.
        await act(async () => {
            goTo!("/other");
            await flushMicrotasks(4);
        });
        assertEquals(currentPath, "/");
        assertEquals(blockedIntent !== null, true);

        await act(async () => {
            blockedIntent!.reset();
            await flushMicrotasks(4);
        });
        assertEquals(blockedIntent, null);
        assertEquals(currentPath, "/");

        // 2. App form open and dirty (external clean) -> blocks and commits on proceed().
        externalDirty = false;
        await act(async () => {
            setFormMode!({
                sessionKey: "u1:edit:app-1",
                session: {
                    isDirty: true,
                    isSubmitting: false,
                    hasDialog: false,
                    dismissDialog: () => {},
                },
            });
            await flushMicrotasks(4);
        });
        await act(async () => {
            goTo!("/other");
            await flushMicrotasks(4);
        });
        assertEquals(currentPath, "/");
        assertEquals(blockedIntent !== null, true);

        await act(async () => {
            blockedIntent!.proceed();
            await flushMicrotasks(4);
        });
        assertEquals(committed, 1);
        assertEquals(ctx.query("#other")?.textContent, "OTHER");
    });
});
