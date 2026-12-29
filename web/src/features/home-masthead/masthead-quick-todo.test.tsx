import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type { Window } from "happy-dom";
import type { HomeNoteItem } from "../home-layouts/home-notes.ts";
import { makeDocumentDto } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import type { QuickAddTaskResult } from "./MastheadSections.tsx";
import {
    applyOptimisticQuickTodos,
    type OptimisticQuickTodoEntry,
    pruneReconciledQuickTodos,
} from "./masthead-quick-todo.ts";

function makeNote(overrides: Partial<HomeNoteItem> = {}): HomeNoteItem {
    return makeDocumentDto({
        id: "note-1",
        title: "今日待办",
        displayTitle: "今日待办",
        snippet: "",
        body: "- [x] 已完成事项\n- [ ] 现有待办",
        version: 2,
        isHomeFixed: true,
        homeSortOrder: 0,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
        ...overrides,
    });
}

function setInputValue(
    input: HTMLInputElement,
    value: string,
    win: Window,
): void {
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(
        win.HTMLInputElement.prototype,
        "value",
    )?.set;
    if (setter) {
        setter.call(input, value);
    } else {
        input.value = value;
    }
    input.dispatchEvent(
        new win.Event("input", { bubbles: true }) as unknown as Event,
    );
    input.dispatchEvent(
        new win.Event("change", { bubbles: true }) as unknown as Event,
    );
    input.dispatchEvent(
        new win.KeyboardEvent("keyup", {
            key: value.at(-1) ?? "a",
            bubbles: true,
        }) as unknown as KeyboardEvent,
    );
}

test("applyOptimisticQuickTodos & pruneReconciledQuickTodos: supports pending overlay, rapid multi-add, settle reconciliation, and rollback", () => {
    const baseNote = makeNote();
    const pendingA: OptimisticQuickTodoEntry = {
        id: "q-1",
        noteId: baseNote.id,
        text: "买手冲滤纸",
        baseVersion: 2,
        baseBody: baseNote.body,
        status: "pending",
    };
    const pendingB: OptimisticQuickTodoEntry = {
        id: "q-2",
        noteId: baseNote.id,
        text: "核对发布清单",
        baseVersion: 2,
        baseBody: baseNote.body,
        status: "pending",
    };

    const twoPending = applyOptimisticQuickTodos([baseNote], [
        pendingA,
        pendingB,
    ]);
    assertEquals(
        twoPending.notes[0].body,
        "- [x] 已完成事项\n- [ ] 现有待办\n- [ ] 买手冲滤纸\n- [ ] 核对发布清单",
    );
    assertEquals(twoPending.pendingCountsByNoteId.get(baseNote.id), 2);

    // First request settles with v3 while second is still pending.
    const savedDoc = makeNote({
        version: 3,
        body: "- [x] 已完成事项\n- [ ] 现有待办\n- [ ] 买手冲滤纸",
    });
    const settledA: OptimisticQuickTodoEntry = {
        ...pendingA,
        status: "settled",
        savedDocument: savedDoc,
    };
    const mixed = applyOptimisticQuickTodos([baseNote], [settledA, pendingB]);
    assertEquals(mixed.notes[0].version, 3);
    assertEquals(
        mixed.notes[0].body,
        "- [x] 已完成事项\n- [ ] 现有待办\n- [ ] 买手冲滤纸\n- [ ] 核对发布清单",
    );
    assertEquals(mixed.pendingCountsByNoteId.get(baseNote.id), 1);

    // Second request fails (removed); settled first stays visible until parent notes catches up.
    const afterRollbackB = applyOptimisticQuickTodos([baseNote], [settledA]);
    assertEquals(
        afterRollbackB.notes[0].body,
        "- [x] 已完成事项\n- [ ] 现有待办\n- [ ] 买手冲滤纸",
    );
    assertEquals(afterRollbackB.pendingCountsByNoteId.size, 0);

    // Parent notes catches up to v3 -> settled entry is pruned cleanly.
    assertEquals(pruneReconciledQuickTodos([baseNote], [settledA]).length, 1);
    assertEquals(pruneReconciledQuickTodos([savedDoc], [settledA]).length, 0);
});

test("MastheadSections quick-todo: renders optimistically on Enter and reconciles without duplication on success", () =>
    withMounted(
        async ({ env, document, render, actFlush, keyDown, mustQuery }) => {
            const [{ EscapeLayerProvider }, { MastheadSections }] =
                await Promise
                    .all([
                        import("../../components/ui/escape-layer-stack.tsx"),
                        import("./MastheadSections.tsx"),
                    ]);

            const note = makeNote();
            const deferred = Promise.withResolvers<QuickAddTaskResult>();
            const openCounts: number[] = [];
            const addCalls: Array<[string, string]> = [];

            const renderSections = (currentNotes: readonly HomeNoteItem[]) =>
                render(
                    <EscapeLayerProvider>
                        <MastheadSections
                            notes={currentNotes}
                            now={new Date(2026, 10, 3, 10, 0)}
                            onOpenNote={() => {}}
                            onToggleTask={() => {}}
                            onQuickAddTask={(noteId, text) => {
                                addCalls.push([noteId, text]);
                                return deferred.promise;
                            }}
                            onUnpin={() => {}}
                            onDelete={async () => {}}
                            onReorder={async () => {}}
                            onOpenTaskCountChange={(count) =>
                                openCounts.push(count)}
                        />
                    </EscapeLayerProvider>,
                );

            await renderSections([note]);

            assertEquals(
                mustQuery(".home-masthead__section-count").textContent,
                "1 / 2",
            );

            const input = mustQuery<HTMLInputElement>(
                ".home-masthead__quick-todo-input",
            );
            await actFlush(() => {
                setInputValue(input, "  购买手冲滤纸  ", env.win);
            });
            await actFlush(() => {
                keyDown(input, "Enter");
            });

            // Optimistic UI appears immediately before the network promise resolves.
            // Historical completed task starts collapsed; active list shows open + new optimistic task.
            assertEquals(addCalls, [["note-1", "购买手冲滤纸"]]);
            assertEquals(input.value, "");
            assertEquals(
                mustQuery(".home-masthead__section-count").textContent,
                "1 / 3",
            );
            assertEquals(openCounts.at(-1), 2);
            assertEquals(
                mustQuery('[data-masthead-action="toggle-completed"]')
                    .textContent,
                "已完成 1 项",
            );
            const optimisticItems = Array.from(
                document.querySelectorAll(".home-masthead__task"),
            );
            assertEquals(optimisticItems.length, 2);
            assertEquals(
                optimisticItems[1].querySelector(".home-masthead__task-text")
                    ?.textContent,
                "购买手冲滤纸",
            );
            assertEquals(
                optimisticItems[1].getAttribute("data-optimistic"),
                "true",
            );

            // Server acknowledges the PATCH; row stays rendered and clears optimistic state.
            const savedNote = makeNote({
                version: 3,
                body: `${note.body}\n- [ ] 购买手冲滤纸`,
            });
            await actFlush(() => {
                deferred.resolve({ ok: true, document: savedNote });
            }, 10);

            const settledItems = Array.from(
                document.querySelectorAll(".home-masthead__task"),
            );
            assertEquals(settledItems.length, 2);
            assertEquals(settledItems[1].getAttribute("data-optimistic"), null);
            assertEquals(
                mustQuery(".home-masthead__section-count").textContent,
                "1 / 3",
            );

            // Parent prop catches up via SSE; no duplicate task is rendered.
            await renderSections([savedNote]);
            assertEquals(
                document.querySelectorAll(".home-masthead__task").length,
                2,
            );
            assertEquals(
                mustQuery(".home-masthead__section-count").textContent,
                "1 / 3",
            );
        },
    ));

test("只读目标拒绝勾选与追加，不显示完成反馈，退出后保留原输入", () =>
    withMounted(async ({ env, render, actFlush, keyDown, mustQuery }) => {
        const [{ EscapeLayerProvider }, { MastheadSections }, guard] =
            await Promise.all([
                import("../../components/ui/escape-layer-stack.tsx"),
                import("./MastheadSections.tsx"),
                import("../documents/document-readonly.ts"),
            ]);
        const note = makeNote();
        const writes: string[] = [];
        await render(
            <EscapeLayerProvider>
                <MastheadSections
                    userId="reader"
                    notes={[note]}
                    now={new Date(2026, 10, 3, 10, 0)}
                    onOpenNote={() => {}}
                    onToggleTask={() => writes.push("toggle")}
                    onQuickAddTask={async (_id, text) => {
                        writes.push(text);
                        return { ok: true };
                    }}
                    onUnpin={() => {}}
                    onDelete={async () => {}}
                    onReorder={async () => {}}
                />
            </EscapeLayerProvider>,
        );
        const input = mustQuery<HTMLInputElement>(
            ".home-masthead__quick-todo-input",
        );
        await actFlush(() => setInputValue(input, "保留输入", env.win));
        await guard.enterDocumentReadOnly("reader", note.id, async () => true);
        try {
            await actFlush(() => {
                mustQuery<HTMLButtonElement>('[data-slot="checkbox"]').click();
                keyDown(input, "Enter");
            });
            assertEquals(writes, []);
            assertEquals(input.value, "保留输入");
            assertEquals(
                mustQuery(".home-masthead__quick-todo-error").textContent,
                guard.READ_ONLY_MESSAGE,
            );
            assertEquals(
                mustQuery(".home-masthead__section-count").getAttribute(
                    "data-cleared-pulse",
                ),
                null,
            );
        } finally {
            guard.exitDocumentReadOnly("reader", note.id);
        }
        await actFlush(() => {
            keyDown(input, "Enter");
        });
        assertEquals(writes, ["保留输入"]);
    }));

test("MastheadSections quick-todo: rolls back optimistic task, restores input, and shows inline error on failure", () =>
    withMounted(
        async (
            { env, document, render, actFlush, keyDown, mustQuery, query },
        ) => {
            const [{ EscapeLayerProvider }, { MastheadSections }] =
                await Promise
                    .all([
                        import("../../components/ui/escape-layer-stack.tsx"),
                        import("./MastheadSections.tsx"),
                    ]);

            const note = makeNote();
            const deferred = Promise.withResolvers<QuickAddTaskResult>();
            const openCounts: number[] = [];

            await render(
                <EscapeLayerProvider>
                    <MastheadSections
                        notes={[note]}
                        now={new Date(2026, 10, 3, 10, 0)}
                        onOpenNote={() => {}}
                        onToggleTask={() => {}}
                        onQuickAddTask={() => deferred.promise}
                        onUnpin={() => {}}
                        onDelete={async () => {}}
                        onReorder={async () => {}}
                        onOpenTaskCountChange={(count) =>
                            openCounts.push(count)}
                    />
                </EscapeLayerProvider>,
            );

            const input = mustQuery<HTMLInputElement>(
                ".home-masthead__quick-todo-input",
            );
            await actFlush(() => {
                setInputValue(input, "会失败的待办", env.win);
            });
            await actFlush(() => {
                keyDown(input, "Enter");
            });

            // Optimistically rendered while in flight (1 existing open + 1 pending).
            assertEquals(
                document.querySelectorAll(".home-masthead__task").length,
                2,
            );
            assertEquals(
                mustQuery(".home-masthead__section-count").textContent,
                "1 / 3",
            );
            assertEquals(openCounts.at(-1), 2);
            assertEquals(query(".home-masthead__quick-todo-error"), null);

            // Request fails -> optimistic task rolls back, count reverts, error alert shows, text restores.
            await actFlush(() => {
                deferred.resolve({ ok: false, message: "网络不可用" });
            }, 10);

            const afterRollback = Array.from(
                document.querySelectorAll(".home-masthead__task"),
            );
            assertEquals(afterRollback.length, 1);
            assertEquals(
                afterRollback.map((el) =>
                    el.querySelector(".home-masthead__task-text")?.textContent
                ),
                ["现有待办"],
            );
            assertEquals(
                mustQuery(".home-masthead__section-count").textContent,
                "1 / 2",
            );
            assertEquals(openCounts.at(-1), 1);
            assertEquals(
                mustQuery('[role="alert"].home-masthead__quick-todo-error')
                    .textContent?.includes("网络不可用"),
                true,
            );
            assertEquals(input.value, "会失败的待办");
        },
    ));

test("MastheadSections tasks-cleared: pulses counter notice, renders label & SVG stroke path on last task check", () =>
    withMounted(
        async ({ document, render, actFlush, mustQuery }) => {
            const [{ EscapeLayerProvider }, { MastheadSections }] =
                await Promise.all([
                    import("../../components/ui/escape-layer-stack.tsx"),
                    import("./MastheadSections.tsx"),
                ]);

            let currentNote = makeNote();
            let clearedCalls = 0;

            const renderSections = () =>
                render(
                    <EscapeLayerProvider>
                        <MastheadSections
                            notes={[currentNote]}
                            now={new Date(2026, 10, 3, 10, 0)}
                            onOpenNote={() => {}}
                            onToggleTask={(_note, _index, checked) => {
                                currentNote = makeNote({
                                    body: checked
                                        ? "- [x] 已完成事项\n- [x] 现有待办"
                                        : "- [x] 已完成事项\n- [ ] 现有待办",
                                });
                            }}
                            onUnpin={() => {}}
                            onDelete={async () => {}}
                            onReorder={async () => {}}
                            onTasksCleared={() => {
                                clearedCalls += 1;
                            }}
                        />
                    </EscapeLayerProvider>,
                );

            await renderSections();

            assertEquals(
                document.querySelectorAll(".home-masthead__task-label").length,
                1,
            );
            assertEquals(
                document.querySelectorAll(".checkbox-check-path").length,
                0,
            );
            assertEquals(
                mustQuery(".home-masthead__section-count").getAttribute(
                    "data-cleared-pulse",
                ),
                null,
            );

            const checkboxes = Array.from(
                document.querySelectorAll<HTMLButtonElement>(
                    '[data-slot="checkbox"]',
                ),
            );
            const dispatchedKinds: string[] = [];
            const originalDispatch = globalThis.dispatchEvent;
            globalThis.dispatchEvent = ((event: Event) => {
                const detail = (event as CustomEvent<{ kind?: string }>).detail;
                if (detail?.kind) dispatchedKinds.push(detail.kind);
                return true;
            }) as typeof globalThis.dispatchEvent;
            try {
                await actFlush(() => {
                    checkboxes[0].click();
                });
                await renderSections();
            } finally {
                globalThis.dispatchEvent = originalDispatch;
            }

            assertEquals(dispatchedKinds, ["tasks-cleared"]);
            assertEquals(clearedCalls, 1);
            const counter = mustQuery(".home-masthead__section-count");
            assertEquals(counter.getAttribute("data-cleared-pulse"), "true");
            assertEquals(counter.textContent, "今日已清零 · 2 / 2");
            assertEquals(
                document.querySelectorAll(".checkbox-check-path").length,
                1,
            );
            assertEquals(
                mustQuery('[data-masthead-action="toggle-completed"]')
                    .textContent,
                "已完成 1 项",
            );
        },
    ));

test("MastheadSections quick-todo target picker: survives blur before click, selects pinned doc, and submits to chosen target", () =>
    withMounted(
        async ({ env, document, render, actFlush, mustQuery }) => {
            const [{ EscapeLayerProvider }, { MastheadSections }] =
                await Promise.all([
                    import("../../components/ui/escape-layer-stack.tsx"),
                    import("./MastheadSections.tsx"),
                ]);

            const note = makeNote({
                id: "pinned-1",
                title: "发布清单",
                displayTitle: "发布清单",
                body: "- [ ] 既有任务",
            });
            const addCalls: Array<[string, string]> = [];

            await render(
                <EscapeLayerProvider>
                    <MastheadSections
                        notes={[note]}
                        defaultTodoTarget="inbox"
                        now={new Date(2026, 10, 3, 10, 0)}
                        onOpenNote={() => {}}
                        onToggleTask={() => {}}
                        onQuickAddTask={(targetId, text) => {
                            addCalls.push([targetId, text]);
                            return Promise.resolve({ ok: true });
                        }}
                        onUnpin={() => {}}
                        onDelete={async () => {}}
                        onReorder={async () => {}}
                    />
                </EscapeLayerProvider>,
            );

            const input = mustQuery<HTMLInputElement>(
                ".home-masthead__quick-todo-input",
            );
            // Simulate mobile touch sequence: input focuses, then blurs with relatedTarget=null before trigger click.
            await actFlush(() => {
                input.focus();
            });
            await actFlush(() => {
                input.dispatchEvent(
                    new env.win.FocusEvent("blur", {
                        bubbles: true,
                        relatedTarget: null as unknown as undefined,
                    }) as unknown as FocusEvent,
                );
            });

            const trigger = mustQuery<HTMLButtonElement>(
                "[data-masthead-todo-target]",
            );
            assertEquals(trigger.textContent?.trim(), "待办");
            await actFlush(() => {
                trigger.click();
            }, 10);

            const radioItems = Array.from(
                document.querySelectorAll<HTMLElement>(
                    '[role="menuitemradio"]',
                ),
            );
            assertEquals(radioItems.length, 2);
            await actFlush(() => {
                radioItems[1].click();
            }, 20);

            assertEquals(trigger.textContent?.trim(), "发布清单");
            assertEquals(trigger.getAttribute("data-non-default"), "true");

            await actFlush(() => {
                setInputValue(input, "移动端指定文档待办", env.win);
            });
            const submitBtn = mustQuery<HTMLButtonElement>(
                '[data-masthead-action="submit-todo"]',
            );
            await actFlush(() => {
                submitBtn.click();
            }, 10);

            assertEquals(addCalls, [["pinned-1", "移动端指定文档待办"]]);
        },
    ));

test("MastheadSections task groups: inbox tasks render without group header while pinned doc keeps its title header", () =>
    withMounted(
        async ({ document, render }) => {
            const [{ EscapeLayerProvider }, { MastheadSections }] =
                await Promise.all([
                    import("../../components/ui/escape-layer-stack.tsx"),
                    import("./MastheadSections.tsx"),
                ]);

            const inboxNote = makeNote({
                id: "inbox-1",
                kind: "inbox",
                title: "待办",
                displayTitle: "待办",
                isHomeFixed: false,
                body: "- [ ] 独立待办项",
            });
            const pinnedNote = makeNote({
                id: "pinned-1",
                kind: "doc",
                title: "项目计划",
                displayTitle: "项目计划",
                isHomeFixed: true,
                body: "- [ ] 文档待办项",
            });

            await render(
                <EscapeLayerProvider>
                    <MastheadSections
                        notes={[pinnedNote]}
                        inboxNote={inboxNote}
                        taskSources={[inboxNote, pinnedNote]}
                        defaultTodoTarget="inbox"
                        now={new Date(2026, 10, 3, 10, 0)}
                        onOpenNote={() => {}}
                        onToggleTask={() => {}}
                        onUnpin={() => {}}
                        onDelete={async () => {}}
                        onReorder={async () => {}}
                    />
                </EscapeLayerProvider>,
            );

            const headers = Array.from(
                document.querySelectorAll(".home-masthead__task-group-head"),
            ).map((el) => el.textContent);
            assertEquals(headers, ["项目计划"]);
            const sources = Array.from(
                document.querySelectorAll(".home-masthead__task-source"),
            ).map((el) => el.textContent);
            assertEquals(sources, ["待办", "项目计划"]);
        },
    ));
