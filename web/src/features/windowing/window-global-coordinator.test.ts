import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { withMounted } from "../../testing/react.ts";
import { WindowGlobalCoordinator } from "./window-global-coordinator.ts";

interface FakeMutationRecord {
    type: "attributes" | "childList";
    target: Node;
    addedNodes: Node[];
    removedNodes: Node[];
}

class FakeMutationObserver {
    static instances: FakeMutationObserver[] = [];
    observed: Array<{ target: Node; options?: MutationObserverInit }> = [];
    disconnected = false;

    constructor(private readonly callback: (records: MutationRecord[]) => void) {
        FakeMutationObserver.instances.push(this);
    }

    observe(target: Node, options?: MutationObserverInit) {
        this.disconnected = false;
        this.observed.push({ target, options });
    }

    disconnect() {
        this.disconnected = true;
        this.observed = [];
    }

    trigger(records: FakeMutationRecord[]) {
        this.callback(records as unknown as MutationRecord[]);
    }
}

class FakeResizeObserver {
    static instances: FakeResizeObserver[] = [];
    observed: Element[] = [];
    disconnected = false;

    constructor(private readonly callback: () => void) {
        FakeResizeObserver.instances.push(this);
    }

    observe(target: Element) {
        this.disconnected = false;
        this.observed.push(target);
    }

    disconnect() {
        this.disconnected = true;
        this.observed = [];
    }

    trigger() {
        this.callback();
    }
}

test("WindowGlobalCoordinator: lazy attach, shared singletons, filtering, coalescing, and full disconnect", () =>
    withMounted(async ({ document }) => {
        const origMO = globalThis.MutationObserver;
        const origRO = globalThis.ResizeObserver;
        const origAdd = globalThis.addEventListener;
        const origRemove = globalThis.removeEventListener;
        const resizeHandlers = new Set<EventListenerOrEventListenerObject>();
        const dispatchResize = () => {
            for (const handler of resizeHandlers) {
                if (typeof handler === "function") {
                    handler(new Event("resize"));
                } else {
                    handler.handleEvent(new Event("resize"));
                }
            }
        };

        FakeMutationObserver.instances = [];
        FakeResizeObserver.instances = [];
        globalThis.MutationObserver =
            FakeMutationObserver as unknown as typeof MutationObserver;
        globalThis.ResizeObserver =
            FakeResizeObserver as unknown as typeof ResizeObserver;
        globalThis.addEventListener = ((
            type: string,
            listener: EventListenerOrEventListenerObject,
            options?: AddEventListenerOptions | boolean,
        ) => {
            if (type === "resize") resizeHandlers.add(listener);
            origAdd.call(globalThis, type, listener, options);
        }) as typeof globalThis.addEventListener;
        globalThis.removeEventListener = ((
            type: string,
            listener: EventListenerOrEventListenerObject,
            options?: EventListenerOptions | boolean,
        ) => {
            if (type === "resize") resizeHandlers.delete(listener);
            origRemove.call(globalThis, type, listener, options);
        }) as typeof globalThis.removeEventListener;

        try {
            const dock = document.createElement("div");
            dock.className = "dock-container";
            const ball = document.createElement("div");
            ball.className = "dock-ball";
            const content = document.createElement("div");
            content.className = "window-frame__content";
            const editor = document.createElement("div");
            editor.className = "ProseMirror";
            const thread = document.createElement("div");
            thread.className = "ask-thread";
            const unrelated = document.createElement("div");
            content.append(editor, thread);
            document.body.append(dock, ball, content, unrelated);

            const coordinator = new WindowGlobalCoordinator();
            let callsA = 0;
            let callsB = 0;

            // Zero observers or listeners before the first subscriber.
            assertEquals(coordinator.listenerCount, 0);
            assertEquals(FakeMutationObserver.instances.length, 0);
            assertEquals(FakeResizeObserver.instances.length, 0);
            assertEquals(resizeHandlers.size, 0);

            const unsubA = coordinator.subscribe(() => {
                callsA += 1;
            });
            assertEquals(coordinator.listenerCount, 1);
            assertEquals(FakeMutationObserver.instances.length, 2); // ball + body
            assertEquals(FakeResizeObserver.instances.length, 1);
            assertEquals(resizeHandlers.size, 1);

            const [ballObserver, bodyObserver] = FakeMutationObserver.instances;
            const [resizeObserver] = FakeResizeObserver.instances;
            assertEquals(ballObserver.observed.length, 1);
            assertEquals(ballObserver.observed[0].target, ball);
            assertEquals(bodyObserver.observed[0].target, document.body);
            assertEquals(resizeObserver.observed, [dock, ball]);

            // Second subscriber shares the exact same observers and resize listener.
            const unsubB = coordinator.subscribe(() => {
                callsB += 1;
            });
            assertEquals(coordinator.listenerCount, 2);
            assertEquals(FakeMutationObserver.instances.length, 2);
            assertEquals(FakeResizeObserver.instances.length, 1);
            assertEquals(resizeHandlers.size, 1);

            // Non-chrome mutations inside editor, AI thread, window content, and body are ignored.
            const child = document.createElement("p");
            bodyObserver.trigger([
                {
                    type: "childList",
                    target: editor,
                    addedNodes: [child],
                    removedNodes: [],
                },
                {
                    type: "childList",
                    target: thread,
                    addedNodes: [child],
                    removedNodes: [],
                },
                {
                    type: "childList",
                    target: content,
                    addedNodes: [child],
                    removedNodes: [],
                },
                {
                    type: "childList",
                    target: unrelated,
                    addedNodes: [child],
                    removedNodes: [],
                },
                {
                    type: "attributes",
                    target: unrelated,
                    addedNodes: [],
                    removedNodes: [],
                },
            ]);
            await Promise.resolve();
            assertEquals([callsA, callsB], [0, 0]);

            // Burst of chrome + resize + ball-style events coalesces to one call per listener.
            bodyObserver.trigger([
                {
                    type: "attributes",
                    target: dock,
                    addedNodes: [],
                    removedNodes: [],
                },
            ]);
            ballObserver.trigger([]);
            resizeObserver.trigger();
            dispatchResize();
            await Promise.resolve();
            assertEquals([callsA, callsB], [1, 1]);

            // Adding a chrome wrapper re-observes chrome nodes and notifies listeners.
            const wrapper = document.createElement("div");
            const banner = document.createElement("div");
            banner.className = "connection-banner";
            wrapper.appendChild(banner);
            document.body.appendChild(wrapper);
            bodyObserver.trigger([
                {
                    type: "childList",
                    target: document.body,
                    addedNodes: [wrapper],
                    removedNodes: [],
                },
            ]);
            await Promise.resolve();
            assertEquals(resizeObserver.observed, [dock, ball, banner]);
            assertEquals([callsA, callsB], [2, 2]);

            // Unsubscribing one keeps observers active for the remaining listener.
            unsubA();
            assertEquals(coordinator.listenerCount, 1);
            assertEquals(bodyObserver.disconnected, false);
            assertEquals(resizeObserver.disconnected, false);
            assertEquals(ballObserver.disconnected, false);
            assertEquals(resizeHandlers.size, 1);

            // Unsubscribing the last listener disconnects everything cleanly.
            unsubB();
            assertEquals(coordinator.listenerCount, 0);
            assertEquals(bodyObserver.disconnected, true);
            assertEquals(resizeObserver.disconnected, true);
            assertEquals(ballObserver.disconnected, true);
            assertEquals(resizeHandlers.size, 0);

            // Re-subscribing after disconnect cleanly attaches a fresh singleton set.
            const unsubC = coordinator.subscribe(() => {
                callsA += 10;
            });
            assertEquals(coordinator.listenerCount, 1);
            assertEquals(FakeMutationObserver.instances.length, 4);
            assertEquals(FakeResizeObserver.instances.length, 2);
            assertEquals(resizeHandlers.size, 1);
            dispatchResize();
            await Promise.resolve();
            assertEquals(callsA, 12);
            unsubC();
            assertEquals(resizeHandlers.size, 0);
        } finally {
            globalThis.MutationObserver = origMO;
            globalThis.ResizeObserver = origRO;
            globalThis.addEventListener = origAdd;
            globalThis.removeEventListener = origRemove;
        }
    }));
