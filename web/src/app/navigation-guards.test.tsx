import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import { act, useLayoutEffect, useState } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { withMounted } from "../testing/react.ts";
import {
    NavigationGuardProvider,
    useDestructiveAction,
    useNavigationBarrier,
    useNavigationGuard,
} from "./navigation-guards.tsx";

test("后台回交在取消后恢复，在批准后仍等待实际路由提交", async () => {
    await withMounted(async ctx => {
        const loading = Promise.withResolvers<void>();
        let busy!: () => boolean;
        let attempted = 0;
        function Owner() {
            const read = useNavigationBarrier();
            const requestAction = useDestructiveAction();
            const guard = useNavigationGuard({ blocks: () => true, warnOnUnload: () => false });
            useLayoutEffect(() => { busy = read; }, [read]);
            return guard ? <><button id="cancel" onClick={guard.reset} />
                <button id="approve" onClick={guard.proceed} /></>
                : <button id="request" onClick={() => requestAction(() => { attempted++; })} />;
        }
        const router = createMemoryRouter([{
            path: "*", element: <NavigationGuardProvider><Owner /></NavigationGuardProvider>,
            loader: ({ request }) => new URL(request.url).pathname === "/ask" ? loading.promise.then(() => null) : null,
            hydrateFallbackElement: null,
        }], { initialEntries: ["/ask/first"] });
        try {
            await ctx.render(<RouterProvider router={router} />);
            const next = () => ctx.actFlush(() => { void router.navigate("/ask"); });
            await next();
            assert(busy());
            await ctx.actFlush(() => ctx.mustQuery("#cancel").click());
            assert(!busy());
            // Confirming an account operation is not evidence of a route change.
            await ctx.actFlush(() => ctx.mustQuery("#request").click());
            assert(busy());
            await ctx.actFlush(() => ctx.mustQuery("#approve").click());
            assertEquals(attempted, 1);
            assert(!busy());
            assertEquals(router.state.location.pathname, "/ask/first");
            await next();
            await ctx.actFlush(() => ctx.mustQuery("#approve").click());
            assertEquals(router.state.location.pathname, "/ask/first");
            assert(busy());
            await ctx.actFlush(() => loading.resolve());
            assertEquals(router.state.location.pathname, "/ask");
            assert(!busy());
        } finally {
            loading.resolve();
            router.dispose();
        }
    });
});

test("navigation guards preserve the original destination until every owner approves", async () => {
    await withMounted(async (ctx) => {
        let additionalGuard = false;
        let relocked = false;
        function Owner({ name }: { name: string }) {
            const [content, setContent] = useState("draft");
            const blocked = useNavigationGuard({
                blocks: ({ nextLocation }) =>
                    (nextLocation.pathname === "/ask/2" ||
                        nextLocation.pathname === "/login") &&
                    (name !== "first" || !relocked) &&
                    (name !== "third" || additionalGuard),
                warnOnUnload: () => false,
                onCommit: () => setContent("discarded"),
            });
            return (
                <div id={name} data-destination={blocked?.location.pathname}>
                    <span id={`${name}-content`}>{content}</span>
                    {blocked && (
                        <>
                            <button
                                type="button"
                                id={`${name}-approve`}
                                onClick={blocked.proceed}
                            >
                                approve
                            </button>
                            <button
                                type="button"
                                id={`${name}-cancel`}
                                onClick={blocked.reset}
                            >
                                cancel
                            </button>
                        </>
                    )}
                </div>
            );
        }

        function DestructiveAction() {
            const request = useDestructiveAction();
            const [count, setCount] = useState(0);
            return (
                <button
                    id="destructive"
                    type="button"
                    onClick={() => request(() => setCount((v) => v + 1))}
                >
                    {count}
                </button>
            );
        }

        const router = createMemoryRouter([{
            path: "*",
            element: (
                <NavigationGuardProvider>
                    <Owner name="first" />
                    <Owner name="second" />
                    <Owner name="third" />
                    <DestructiveAction />
                </NavigationGuardProvider>
            ),
        }], { initialEntries: ["/?view=notes"] });

        const nav = (to: string | number) =>
            act(async () => {
                if (typeof to === "number") await router.navigate(to);
                else await router.navigate(to);
            });
        const click = async (id: string) => {
            const button = ctx.document.getElementById(id);
            assert(button, `missing ${id}`);
            await act(async () => {
                (button as unknown as HTMLButtonElement).click();
                await Promise.resolve();
            });
        };
        const text = (id: string) =>
            ctx.document.getElementById(id)?.textContent;
        const dest = (id: string) =>
            ctx.document.getElementById(id)?.getAttribute("data-destination");

        try {
            await act(() =>
                ctx.root.render(<RouterProvider router={router} />)
            );
            await nav("/ask/2");
            assertEquals(router.state.location.search, "?view=notes");
            assertEquals([dest("first"), dest("second")], ["/ask/2", null]);

            await nav("/trash");
            assertEquals(router.state.location.search, "?view=notes");
            assertEquals(dest("first"), "/ask/2");

            await click("first-approve");
            assert(ctx.document.getElementById("second"));
            assertEquals(text("first-content"), "draft");

            await click("second-cancel");
            assertEquals(router.state.location.search, "?view=notes");
            assertEquals(
                [text("first-content"), text("second-content")],
                ["draft", "draft"],
            );

            await nav("/ask/2");
            await nav("/trash");
            await click("first-approve");
            await click("second-approve");
            assertEquals(router.state.location.pathname, "/ask/2");
            assertEquals(
                [text("first-content"), text("second-content")],
                ["discarded", "discarded"],
            );

            await nav("/trash");
            assertEquals(router.state.location.pathname, "/trash");

            await nav(-1);
            assertEquals(router.state.location.pathname, "/trash");
            await click("first-approve");
            await click("second-cancel");
            assertEquals(router.state.location.pathname, "/trash");

            await nav(-1);
            await click("first-approve");
            await click("second-approve");
            assertEquals(router.state.location.pathname, "/ask/2");
            await nav(1);
            assertEquals(router.state.location.pathname, "/trash");

            // An owner becoming dangerous after the first approval cannot inherit it.
            await nav(-1);
            await click("first-approve");
            additionalGuard = true;
            await click("second-approve");
            assertEquals(router.state.location.pathname, "/trash");
            assertEquals(text("third-content"), "draft");

            additionalGuard = false;
            await click("destructive");
            await click("first-approve");
            await click("second-cancel");
            assertEquals(text("destructive"), "0");

            // Replacing the relocked owner with a new blocker is not consent.
            await click("destructive");
            relocked = true;
            await click("first-approve");
            additionalGuard = true;
            await click("second-approve");
            assertEquals(text("destructive"), "0");

            relocked = false;
            additionalGuard = false;
            await click("destructive");
            relocked = true;
            await nav("/competing");
            assertEquals(router.state.location.pathname, "/trash");
            await click("first-approve");
            await click("second-approve");
            assertEquals(text("destructive"), "1");
            assertEquals(router.state.location.pathname, "/trash");
        } finally {
            router.dispose();
        }
    });
});
