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
import { useHomeLeaveGuard, useNotesLeaveIntent } from "./use-home-leave-guard.ts";
import type { DocumentsRoute } from "../features/workspace/workspace-state.ts";

test("迟到的私密重锁不能关闭新文档、重开的同名窗口或执行被替代的切换", async () => {
    await withMounted(async ({ render, document }) => {
        const session = { isCurrent: () => true };
        const a: DocumentsRoute = { view: "documents/edit", id: "a" };
        const b: DocumentsRoute = { view: "documents/edit", id: "b" };
        const original = document.createElement("div");
        let request!: ReturnType<typeof useNotesLeaveIntent>;
        function Host({ route, node }: { route: DocumentsRoute; node: HTMLElement }) {
            request = useNotesLeaveIntent(node, route, session);
            return null;
        }
        const delayed = () => {
            const gate = Promise.withResolvers<boolean>();
            const decision = request({ id: "a", leave: () => gate.promise });
            return () => {
                gate.resolve(true);
                return decision;
            };
        };
        await render(<Host route={a} node={original} />);
        const close = delayed();
        await render(<Host route={b} node={original} />);
        assertEquals(await close(), false);
        await render(<Host route={a} node={original} />);
        const switchDocument = delayed();
        await render(<Host route={a} node={document.createElement("div")} />);
        assertEquals(await switchDocument(), false);
        const lock = Promise.withResolvers<boolean>();
        let attempts = 0;
        const guard = { id: "a", leave: () => {
            attempts++;
            return lock.promise;
        } };
        const firstClose = request(guard, "close");
        const duplicate = request(guard, "close");
        const afterPurge = request(null, "close");
        lock.resolve(true);
        assertEquals(await Promise.all([firstClose, duplicate, afterPurge]), [true, false, false]);
        assertEquals(attempts, 1);
        const superseded = delayed();
        assertEquals(request(null), null);
        assertEquals(await superseded(), false);
        const current = delayed();
        assertEquals(await current(), true);
    });
});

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
