import { assertExists } from "@std/assert";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
    flush,
    flushMicrotasks,
    keyDown,
    setupUiSdkDom,
    type UiSdkDomEnv,
} from "./helpers.ts";

export { flush, flushMicrotasks, keyDown, setupUiSdkDom, type UiSdkDomEnv };

const nativeSetTimeout = globalThis.setTimeout;

export interface MountedDomContext {
    env: UiSdkDomEnv;
    document: Document;
    host: HTMLDivElement;
    root: Root;
    render: (node: ReactNode, settleMs?: number) => Promise<void>;
    actFlush: (
        fn: () => void | Promise<void>,
        settleMs?: number,
    ) => Promise<void>;
    keyDown: (
        target: EventTarget,
        key: string,
        init?: KeyboardEventInit,
    ) => KeyboardEvent;
    query: <E extends Element = HTMLElement>(
        selector: string,
        scope?: ParentNode,
    ) => E | null;
    mustQuery: <E extends Element = HTMLElement>(
        selector: string,
        scope?: ParentNode,
    ) => E;
}

export async function withMounted<T>(
    fn: (ctx: MountedDomContext) => Promise<T> | T,
    options?: { url?: string },
): Promise<T> {
    const env = setupUiSdkDom(options);
    const host = env.document.createElement("div");
    env.document.body.appendChild(host);
    const root = createRoot(host);

    const ctx: MountedDomContext = {
        env,
        document: env.document,
        host,
        root,
        async render(node: ReactNode, settleMs = 0): Promise<void> {
            await act(async () => {
                root.render(node);
                await flush(settleMs);
            });
        },
        async actFlush(
            action: () => void | Promise<void>,
            settleMs = 0,
        ): Promise<void> {
            await act(async () => {
                await action();
                await flush(settleMs);
            });
        },
        keyDown,
        query<E extends Element = HTMLElement>(
            selector: string,
            scope: ParentNode = env.document,
        ): E | null {
            return scope.querySelector<E>(selector);
        },
        mustQuery<E extends Element = HTMLElement>(
            selector: string,
            scope: ParentNode = env.document,
        ): E {
            const el = scope.querySelector<E>(selector);
            assertExists(el, `Expected element matching "${selector}"`);
            return el;
        },
    };

    try {
        return await fn(ctx);
    } finally {
        await act(async () => {
            root.unmount();
            // Drain @ui-sdk/core Node-compat setTimeout(..., 0) focus-return
            // timers (clamped to >=1ms) while DOM globals are still mounted.
            await new Promise<void>((resolve) =>
                nativeSetTimeout(resolve, 10)
            );
        });
        host.remove();
        env.restore();
    }
}
