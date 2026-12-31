import {
    captureDraftCleanup,
    clearAccountDrafts,
    renewDraftSession,
    epochKey,
    ownerPrefix,
    hasAccountDrafts,
} from "../../app/session-drafts.ts";
import { test, expect, vi } from "vitest";
import { withDom } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import { needsConfirmation } from "./leave-loss.ts";
import { DraftStore, safeReferences, type DraftScope } from "./draft-store.ts";
import { useConversationDraft } from "./useConversationDraft.ts";
import { DraftNotice } from "./draft-notice.tsx";
import { useAskDraft } from "./useAskDraft.ts";
import {
    selectedAnswer,
    SelectionActions,
    SideThreadActions,
} from "./SelectionActions.tsx";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";

const scope: DraftScope = {
    conversationId: "chat",
    newId: "",
    branchId: "leaf",
};
const body = (text: string) => ({ text, refs: [], attachments: false });

test("two tabs from one base keep both successors; logout isolates other owners and rejects delayed writes", async () => {
    await withDom(() => {
        const a = new DraftStore("a"),
            b = new DraftStore("a"),
            other = new DraftStore("b");
        const closeA = a.connect(() => {});
        const base = a.save(scope, false, undefined, body("original"));
        const closeB = b.connect(() => {}),
            closeOther = other.connect(() => {});
        try {
            a.save(scope, false, base, body("one"));
            b.save(scope, false, base, body("two"));
            other.save(scope, false, undefined, body("private"));
            const reopened = new DraftStore("a");
            const disconnect = reopened.connect(() => {});
            expect(
                reopened
                    .list()
                    .map((r) => r.text)
                    .sort(),
            ).toEqual(["one", "two"]);
            disconnect();
            clearAccountDrafts("a");
            reopened.save(scope, false, base, body("late"));
            expect(hasAccountDrafts("a")).toBe(false);
            expect(hasAccountDrafts("b")).toBe(true);
            expect(a.list()).toEqual([]);
        } finally {
            closeA();
            closeB();
            closeOther();
        }
    });
});

for (const renewed of [false, true]) test("failed logout keeps concurrent edits after " + (renewed ? "renewal" : "expiry"), async () => {
    await withDom(() => {
        const writer = new DraftStore("retry");
        const close = writer.connect(() => {});
        const finish = captureDraftCleanup("retry");
        writer.save(scope, false, undefined, body("edited while waiting"));
        if (renewed) renewDraftSession("retry");
        finish(false);
        if (!renewed) {
            renewDraftSession("retry");
            expect(writer.active).toBe(true);
        }
        close();
        const next = new DraftStore("retry");
        const disconnect = next.connect(() => {});
        expect(next.list().map(r => r.text)).toEqual(["edited while waiting"]);
        disconnect();
    });
});

test("an interrupted remote logout isolates drafts only until its marker expires", async () => {
    await withDom(async () => {
        const id = "interrupted";
        const old = new DraftStore(id);
        const close = old.connect(() => {});
        old.save(scope, false, undefined, body("recover me"));
        close();
        vi.resetModules();
        const remote = await import("../../app/session-drafts.ts");
        remote.captureDraftCleanup(id);
        const [marker] = remote.draftKeys(window.localStorage, ownerPrefix(id) + "logout:");
        const now = Date.now();
        renewDraftSession(id);
        const fresh = new DraftStore(id);
        const disconnect = fresh.connect(() => {});
        expect(fresh.list()).toEqual([]);
        fresh.save(scope, false, undefined, body("new"));
        disconnect();
        const clock = vi.spyOn(Date, "now").mockReturnValue(now + 301_000);
        try {
            renewDraftSession(id);
            const recovered = new DraftStore(id);
            const stop = recovered.connect(() => {});
            expect(recovered.list().map(r => r.text).sort()).toEqual(["new", "recover me"]);
            expect(window.localStorage.getItem(marker)).toBeNull();
            stop();
        } finally {
            clock.mockRestore();
        }
    });
});

test("overlapping logout starts agree on the login that takes over during cleanup", async () => {
    await withDom(async () => {
        const id = "simultaneous";
        const storage = window.localStorage;
        const first = ownerPrefix(id) + "data:old";
        storage.setItem(first, "old");
        vi.resetModules();
        const second = await import("../../app/session-drafts.ts");
        vi.resetModules();
        const active = await import("../../app/session-drafts.ts");
        const { DraftStore: ActiveStore } = await import("./draft-store.ts");
        const fresh = new ActiveStore(id);
        let close: (() => void) | undefined;
        let finishSecond: ((ok: boolean) => void) | undefined;
        let started = false;
        const set = storage.setItem.bind(storage);
        const remove = storage.removeItem.bind(storage);
        const write = vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
            // Both tabs read the old state before either has published its slot.
            if (!started && key.startsWith(ownerPrefix(id) + "logout:")) {
                started = true;
                finishSecond = second.captureDraftCleanup(id);
            }
            if (key === epochKey(id) && storage.getItem(first)) throw new Error("quota");
            set(key, value);
        });
        const sweep = vi.spyOn(storage, "removeItem").mockImplementation((key) => {
            if (key === first && !close) {
                active.renewDraftSession(id);
                close = fresh.connect(() => {});
                fresh.save(scope, false, undefined, body("new login"));
            }
            remove(key);
        });
        try {
            const finish = captureDraftCleanup(id);
            finish(true);
            expect(fresh.epoch).toBeTruthy();
            expect(storage.getItem(epochKey(id))).toBe(fresh.epoch);
            finishSecond!(true);
            const reopened = new ActiveStore(id);
            const stop = reopened.connect(() => {});
            expect(reopened.epoch).toBe(fresh.epoch);
            expect(reopened.list().map(r => r.text)).toEqual(["new login"]);
            stop();
        } finally {
            close?.();
            write.mockRestore();
            sweep.mockRestore();
        }
    });
});

test("logout fences another window writing during the data sweep", async () => {
    await withDom(() => {
        const writer = new DraftStore("race");
        const disconnect = writer.connect(() => {});
        writer.save(scope, false, undefined, body("initial"));
        disconnect(); // another window does not share the logout registry
        const storage = window.localStorage;
        const remove = storage.removeItem.bind(storage);
        let attempted = false;
        const spy = vi.spyOn(storage, "removeItem").mockImplementation((key) => {
            remove(key);
            if (attempted) return;
            attempted = true;
            writer.save(scope, false, undefined, body("concurrent"));
        });
        try {
            clearAccountDrafts("race");
            expect(attempted).toBe(true);
            expect(writer.active).toBe(false);
            expect(storage.getItem(epochKey("race"))).toBeTruthy();
            expect(hasAccountDrafts("race")).toBe(false);
        } finally {
            spy.mockRestore();
        }
    });
});

test("a broken document range cannot be restored as full-document access", () => {
    const selected = { type: "document" as const, id: "doc", version: 2, start: 0, end: 7100 };
    const note = { ...selected, snippet: "private", displayTitle: "private" };
    expect(safeReferences([
        note,
        { ...selected, version: undefined },
        { ...selected, start: undefined },
        { ...selected, end: undefined },
        { ...selected, start: 7100 },
    ])).toEqual([selected]);
});

test("only whitelisted identifiers survive a restart, never attachment payloads, quoted content, temporary text or credentials", async () => {
    await withDom(() => {
        const store = new DraftStore("user");
        const close = store.connect(() => {});
        const ref = {
            messageId: "m",
            start: 1,
            end: 6,
            quote: "full quotation",
        };
        const data = {
            text: "unsent",
            refs: [ref, { messageId: "bad", start: -2, end: 1 }],
            attachments: true,
            limits: {
                mode: "strict" as const,
                reading: "full" as const,
                skipSummary: true,
                excludeHistoricalImages: true,
                omittedIds: ["doc-1"],
                excerptMessageIds: ["answer-1"],
                excludeMemoryIds: ["off-1"],
                hadBackground: true,
                background: "secret additional context",
            },
            files: ["file content"],
            apiKey: "secret",
        };
        store.save(scope, false, undefined, data);
        store.save(
            { ...scope, branchId: "credential" },
            false,
            undefined,
            body("API_KEY=not-a-real-key"),
        );
        expect(store.protectedDrafts).toBe(true);
        store.save(
            { ...scope, branchId: "other" },
            true,
            undefined,
            body("temporary"),
        );
        close();
        const copy = new DraftStore("user");
        const disconnect = copy.connect(() => {});
        try {
            expect(copy.list(true)).toEqual([]);
            expect(copy.list()[0]).toMatchObject({
                text: "unsent",
                refs: [{ messageId: "m", start: 1, end: 6 }],
                limits: {
                    mode: "strict",
                    reading: "full",
                    skipSummary: true,
                    excludeHistoricalImages: true,
                    omittedIds: ["doc-1"],
                    excerptMessageIds: ["answer-1"],
                    excludeMemoryIds: ["off-1"],
                    hadBackground: true,
                },
                attachments: true,
            });
            const storage = window.localStorage;
            const raw = Array.from({ length: storage.length }, (_, i) =>
                storage.getItem(storage.key(i)!),
            ).join("");
            expect(raw).not.toMatch(
                /temporary|quotation|file content|secret|not-a-real-key/,
            );
        } finally {
            disconnect();
        }
    });
});

test.each([false, true])("only an accepted image moves the live editor with its files and private background (temporary %s)", async temporary => {
    await withMounted(async ({ render, actFlush }) => {
        let draft!: ReturnType<typeof useConversationDraft>;
        const restore = vi.fn();
        function Editor({ id, leaf }: { id: string | null; leaf: string | null }) {
            draft = useConversationDraft({ accountId: "writer", conversationId: id, branchId: leaf, temporary,
                onRestore: restore, validateReference: () => true });
            return null;
        }
        await render(<Editor id={null} leaf={null} />);
        const key = draft.composerKey;
        const refs = [{ messageId: "passage" }];
        await actFlush(() => draft.change("unsent", refs, 1, { hadBackground: true }));
        restore.mockClear();
        draft.followImage("bound", "first");
        await render(<Editor id="bound" leaf={null} />);
        await actFlush(() => draft.change("newer"));
        await render(<Editor id="bound" leaf="first" />);
        draft.followImage("bound", "second");
        await render(<Editor id="bound" leaf="second" />);
        expect(draft.current).toMatchObject({ text: "newer", refs, attachments: true,
            limits: { hadBackground: true }, scope: { conversationId: "bound", branchId: "second" } });
        expect(draft.missing).toBe(false);
        expect(restore).not.toHaveBeenCalled();
        expect(draft.composerKey).toBe(key);
        draft.followImage("bound", "third");
        await render(<Editor id="bound" leaf="side:other" />);
        expect(draft.current).toBeUndefined();
        expect(draft.composerKey).not.toBe(key);
        await actFlush(() => draft.change("side draft"));
        await render(<Editor id="bound" leaf="third" />);
        expect(draft.current).toBeUndefined();
        await render(<Editor id="bound" leaf="second" />);
        expect(draft.current?.text).toBe("newer");
        expect(draft.missing).toBe(true);
    });
});

test("branch restore validates stale references, old acknowledgement cannot remove edits, temporary conversion clears siblings", async () => {
    await withMounted(async ({ render, actFlush }) => {
        let d!: ReturnType<typeof useConversationDraft>;
        const restored = vi.fn();
        function Editor({
            branchId,
            temporary = false,
        }: {
            branchId: string;
            temporary?: boolean;
        }) {
            d = useConversationDraft({
                accountId: "owner",
                conversationId: "chat",
                branchId,
                temporary,
                onRestore: restored,
                validateReference: (r) =>
                    "messageId" in r && r.messageId === "valid",
            });
            return null;
        }
        await render(<Editor branchId="a" />);
        await actFlush(() => d.change("sent"));
        let ack!: ReturnType<typeof d.capture>;
        await actFlush(() => { ack = d.capture(); });
        await actFlush(() =>
            d.change(
                "new",
                [{ messageId: "valid" }, { messageId: "missing" }],
                1,
            ),
        );
        await actFlush(ack);
        await render(<Editor branchId="b" />);
        expect(restored).toHaveBeenLastCalledWith("", [], undefined);
        await actFlush(() => d.change("sibling"));
        await render(<Editor branchId="a" />);
        expect(restored).toHaveBeenLastCalledWith(
            "new",
            [{ messageId: "valid" }],
            undefined,
        );
        expect(d.missing).toBe(true);
        expect(d.invalid).toBe(true);
        await actFlush(() => d.attachments(1));
        expect(d.missing).toBe(false);
        expect(d.current?.attachments).toBe(true);
        await render(<Editor branchId="a" temporary />);
        expect(d.current?.text).toBe("new");
        await render(null);
        expect(hasAccountDrafts("owner")).toBe(false);
    });
});

test("independent new windows recover explicitly, and storage denial leaves a copyable in-memory draft", async () => {
    await withMounted(async ({ render, actFlush }) => {
        let d!: ReturnType<typeof useConversationDraft>;
        function Editor() {
            d = useConversationDraft({
                accountId: "a",
                conversationId: null,
                branchId: null,
                temporary: false,
                onRestore: () => {},
                validateReference: () => true,
            });
            return null;
        }
        await render(<Editor />);
        await actFlush(() => d.change("password=secret"));
        await actFlush(d.newDraft);
        expect(d.current).toBeUndefined();
        expect(needsConfirmation({ streaming: false, temporary: false, attachments: false, imageDraft: false, draft: d.hasMemoryDrafts }, "close")).toBe(true);
        await actFlush(() => d.choose(d.alternatives[0]));
        await actFlush(() => d.change("first"));
        expect(d.hasMemoryDrafts).toBe(false);
        await actFlush(d.newDraft);
        expect(d.current).toBeUndefined();
        await actFlush(() => d.change("second"));
        await render(null);
        await render(<Editor />);
        expect(d.alternatives.map((r) => r.text).sort()).toEqual([
            "first",
            "second",
        ]);
        await actFlush(() =>
            d.choose(d.alternatives.find((r) => r.text === "first")!),
        );
        expect(d.current?.text).toBe("first");
        const failure = vi
            .spyOn(window.localStorage, "setItem")
            .mockImplementation(() => {
                throw new Error("quota");
            });
        try {
            await actFlush(() => d.change("copy me"));
            expect(d.failed).toBe(true);
            expect(d.current?.text).toBe("copy me");
            expect(d.hasMemoryDrafts).toBe(true);
            await actFlush(() => d.change("copy me too"));
            expect(d.current?.text).toBe("copy me too");
            await render(<Editor />);
            expect(d.versions.map((r) => r.text)).toEqual(["copy me too"]);
        } finally {
            failure.mockRestore();
        }
        const persisted = () => {
            const store = new DraftStore("a");
            const close = store.connect(() => {});
            const texts = store.list().map((r) => r.text).sort();
            close();
            return texts;
        };
        expect(persisted()).toEqual(["first", "second"]);
        await actFlush(() => d.change("recovered"));
        expect(persisted()).toEqual(["recovered", "second"]);
        expect(d.hasMemoryDrafts).toBe(false);
    });
});

test("a space draft moves to memory before its local copy is erased", async () => {
    await withMounted(async ({ render, actFlush }) => {
        let draft!: ReturnType<typeof useConversationDraft>;
        function Editor({ temporary = false }) {
            draft = useConversationDraft({
                accountId: "alice",
                conversationId: null,
                branchId: temporary ? null : "space:work",
                temporary,
                validateReference: () => true,
                onRestore: () => {},
            });
            return null;
        }
        await render(<Editor />);
        const ref = { type: "document" as const, id: "abc", version: 1 };
        await actFlush(() => draft.change("in progress", [ref], 0, { mode: "strict" }));
        await render(<Editor temporary />);
        expect(draft.current).toMatchObject({
            text: "in progress",
            refs: [ref],
            limits: { mode: "strict" },
            scope: { branchId: null },
        });
        await render(null);
        expect(hasAccountDrafts("alice")).toBe(false);
    });
});

test("unverified and switched accounts never inherit restored text or delayed callbacks", async () => {
    await withMounted(async ({ render, actFlush }) => {
        let d!: ReturnType<typeof useConversationDraft>;
        const restored = vi.fn();
        function Editor({ owner }: { owner: string | null }) {
            d = useConversationDraft({
                accountId: owner,
                conversationId: "c",
                branchId: null,
                temporary: false,
                onRestore: restored,
                validateReference: () => true,
            });
            return null;
        }
        await render(<Editor owner="one" />);
        await actFlush(() => d.change("only one"));
        let ack!: ReturnType<typeof d.capture>;
        await actFlush(() => { ack = d.capture(); });
        const change = d.change;
        await render(<Editor owner={null} />);
        expect(restored).toHaveBeenLastCalledWith("", [], undefined);
        await render(<Editor owner="two" />);
        await actFlush(() => {
            d.change("only two");
            ack();
            change("late");
        });
        expect(d.current?.text).toBe("only two");
        await render(<Editor owner="one" />);
        expect(restored).toHaveBeenLastCalledWith("only one", [], undefined);
        const forget = d.forget;
        await render(<Editor owner="two" />);
        await actFlush(() => forget("c"));
        expect(d.current?.text).toBe("only two");
        await render(null);
        expect(hasAccountDrafts("one")).toBe(false);
        expect(hasAccountDrafts("two")).toBe(true);
    });
});

test("answer toolbar uses live selection, dispatches explicit action and rejects changed answer", async () => {
    await withMounted(async ({ render, actFlush, document, mustQuery }) => {
        const onAction = vi.fn();
        await render(
            <EscapeLayerProvider>
                <section>
                    <p data-answer-id="reply">answer</p>
                    <SelectionActions onAction={onAction} />
                </section>
            </EscapeLayerProvider>,
        );
        const select = () => {
            const range = document.createRange();
            range.selectNodeContents(mustQuery("p"));
            const selection = document.getSelection()!;
            selection.removeAllRanges();
            selection.addRange(range);
            document.dispatchEvent(new window.Event("selectionchange"));
        };
        await actFlush(select);
        const button = (label: string) =>
            Array.from(document.querySelectorAll("button")).find(
                (b) => b.textContent === label,
            )!;
        expect(Array.from(document.querySelectorAll("button"), (b) => b.textContent))
            .toEqual(["追问", "复制", "更多"]);
        await actFlush(() => button("更多").click());
        expect(onAction).not.toHaveBeenCalled();
        await actFlush(() => button("单独讨论").click());
        expect(onAction).toHaveBeenCalledWith("side", {
            messageId: "reply",
            start: 0,
            end: 6,
            text: "answer",
        });
        await actFlush(select);
        await actFlush(() => button("更多").click());
        await actFlush(() => {
            mustQuery("p").textContent = "changed";
            button("单独讨论").click();
        });
        expect(onAction).toHaveBeenCalledOnce();
    });
});

test("selection is trimmed and anchored to one answer, even across inline markup", async () => {
    await withDom(({ document }) => {
        const host = document.createElement("section");
        host.innerHTML =
            '<p data-answer-id="a">one <b> two </b>end</p><p data-answer-id="b">other</p>';
        document.body.append(host);
        const range = document.createRange();
        range.selectNodeContents(host.querySelector("b")!);
        expect(selectedAnswer(host, range)).toEqual({
            messageId: "a",
            start: 5,
            end: 8,
            text: "two",
        });
        range.setEnd(host.lastChild!.firstChild!, 2);
        expect(selectedAnswer(host, range)).toBeNull();
    });
});

test.each([true, false])("分离的新稿仍可编辑，但确认发送前不能删除任一冲突版本（受理：%s）", accepted =>
    withMounted(async ({ render, actFlush, host }) => {
        let draft!: ReturnType<typeof useConversationDraft>;
        function Editor() {
            draft = useConversationDraft({
                accountId: "owner", conversationId: "chat", branchId: null, temporary: false,
                onRestore: vi.fn(), validateReference: () => true,
            });
            return <EscapeLayerProvider><DraftNotice draft={draft} /></EscapeLayerProvider>;
        }
        await render(<Editor />);
        await actFlush(() => draft.change("审核中的原稿"));
        const original = draft.current!;
        let settle!: ReturnType<typeof draft.capture>;
        await actFlush(() => { settle = draft.capture(); });
        await actFlush(() => draft.change("新稿"));
        const buttons = () => Array.from(host.querySelectorAll<HTMLButtonElement>("details button"));
        expect(buttons().map(b => b.disabled)).toEqual([true, true]);
        await actFlush(() => draft.choose(original));
        expect(draft.current?.text).toBe("新稿");
        await actFlush(() => draft.change("仍可编辑的新稿"));
        await actFlush(() => settle(accepted));
        if (accepted) {
            expect(draft.versions.map(v => v.text)).toEqual(["仍可编辑的新稿"]);
            expect(buttons()).toHaveLength(0);
        } else {
            expect(buttons().map(b => b.disabled)).toEqual([false, false]);
            await actFlush(() => draft.choose(original));
            expect(draft.current?.text).toBe("审核中的原稿");
        }
    }));

test.each([true, false])("等待发送确认时不允许清除，回执成功：%s", (accepted) =>
    withMounted(async ({ render, actFlush, mustQuery }) => {
        let draft!: ReturnType<typeof useConversationDraft>;
        function Editor() {
            draft = useConversationDraft({
                accountId: "owner", conversationId: "chat", branchId: null, temporary: false,
                onRestore: vi.fn(), validateReference: () => true,
            });
            return <EscapeLayerProvider><DraftNotice draft={draft} /></EscapeLayerProvider>;
        }
        await render(<Editor />);
        const { getVersion, clear } = draft;
        let ack!: ReturnType<typeof draft.capture>;
        await actFlush(() => {
            draft.change("正文");
            const initial = getVersion();
            draft.change("正文", [{ messageId: "ref" }]);
            expect(getVersion()).not.toBe(initial);
            draft.attachments(1);
            const one = getVersion();
            draft.attachments(2);
            expect(getVersion()).not.toBe(one);
            const two = getVersion();
            draft.attachments(2);
            draft.change("正文");
            expect(getVersion()).toBe(two);
            ack = draft.capture();
            clear();
        });
        expect(draft.getVersion).toBe(getVersion);
        expect(getVersion()).toBe(draft.current);
        const button = mustQuery<HTMLButtonElement>('[data-ask-action="clear-draft"]');
        expect(button.disabled).toBe(true);
        await actFlush(() => button.click());
        expect(draft.current?.text).toBe("正文");
        await actFlush(() => ack(accepted));
        if (accepted) {
            expect(draft.current).toBeUndefined();
            expect(draft.canUndoClear).toBe(false);
        } else {
            expect(draft.current?.text).toBe("正文");
            expect(draft.missing).toBe(true);
            expect(button.disabled).toBe(false);
            await actFlush(() => button.click());
            expect(draft.canUndoClear).toBe(true);
            await actFlush(draft.undoClear);
            expect(draft.current?.refs).toEqual([{ messageId: "ref" }]);
        }
    }));

test("撤销清除恢复范围引用并重新筛除失效引用，附件仍需重选", () =>
    withMounted(async ({ render, actFlush }) => {
        let draft!: ReturnType<typeof useConversationDraft>;
        const restore = vi.fn();
        function Editor({ owner }: { owner: string }) {
            draft = useConversationDraft({
                accountId: owner, conversationId: "c", branchId: "leaf", temporary: false,
                onRestore: restore,
                validateReference: (ref) => "messageId" in ref && ref.messageId === "kept",
            });
            return null;
        }
        await render(<Editor owner="one" />);
        const range = { messageId: "kept", start: 1, end: 4 };
        await actFlush(() => draft.change("问题", [range, { messageId: "revoked" }], 1, { mode: "strict" }));
        await actFlush(draft.clear);
        await actFlush(draft.undoClear);
        expect(restore).toHaveBeenLastCalledWith("问题", [range], { mode: "strict" });
        expect(draft.invalid).toBe(true);
        expect(draft.missing).toBe(true);
        await actFlush(draft.clear);
        const stale = draft.undoClear;
        await render(<Editor owner="two" />);
        await actFlush(stale);
        expect(draft.current).toBeUndefined();
        expect(restore).toHaveBeenLastCalledWith("", [], undefined);
    }));

test("撤销清除恢复本轮正文、背景和限制，不覆盖后续编辑或跨分支恢复", () =>
    withMounted(async ({ render, actFlush, document, mustQuery }) => {
        let editor!: ReturnType<typeof useAskDraft>;
        const inputRef = { current: "" };
        function Editor({ branchId }: { branchId: string }) {
            editor = useAskDraft({
                accountId: "owner", conversationId: "chat", branchId, spaceId: null,
                temporary: false, inputRef, onNewDraft: vi.fn(),
                replaceDraft: (text) => { inputRef.current = text; },
            });
            return <EscapeLayerProvider><DraftNotice draft={editor.draft} /></EscapeLayerProvider>;
        }
        await render(<Editor branchId="a" />);
        const selection = { mode: "strict" as const, background: "仅内存背景", skipSummary: true };
        await actFlush(() => editor.replace("正文", selection));
        await actFlush(() => editor.onDraftChange("最新正文"));
        expect(document.body.textContent).not.toContain("草稿仅存本机");
        const clear = () => actFlush(() => mustQuery('[data-ask-action="clear-draft"]').click());
        await clear();
        expect(inputRef.current).toBe("");
        expect(document.querySelector('[role="alertdialog"]')).toBeNull();
        await actFlush(() => mustQuery('[data-ask-action="undo-clear-draft"]').click());
        expect(inputRef.current).toBe("最新正文");
        expect(editor.selection).toEqual(selection);
        expect(editor.draft.current?.limits).toMatchObject({ mode: "strict", skipSummary: true });
        expect(JSON.stringify(editor.draft.current)).not.toContain("仅内存背景");
        await clear();
        const undo = editor.draft.undoClear;
        await actFlush(() => editor.onDraftChange("新输入"));
        await actFlush(undo);
        expect(inputRef.current).toBe("新输入");
        await clear();
        const stale = editor.draft.undoClear;
        await render(<Editor branchId="b" />);
        await actFlush(stale);
        expect(inputRef.current).toBe("");
        expect(document.querySelector('[data-ask-action="undo-clear-draft"]')).toBeNull();
    }));

test("side thread brings back only explicit conclusions without a preview dialog", async () => {
    await withMounted(async ({ render, actFlush, mustQuery, document }) => {
        const bring = vi.fn(),
            back = vi.fn(),
            discard = vi.fn();
        await render(
            <EscapeLayerProvider>
                <SideThreadActions
                    conclusions={[
                        { id: "1", text: "one" },
                        { id: "2", text: "two" },
                    ]}
                    onReturn={back}
                    onDiscard={discard}
                    onBring={bring}
                />
            </EscapeLayerProvider>,
        );
        await actFlush(() => mustQuery("summary").click());
        await actFlush(() =>
            mustQuery('label:nth-of-type(2) [role="checkbox"]').click(),
        );
        await actFlush(() => mustQuery("details > button").click());
        expect(document.querySelector('[role="alertdialog"]')).toBeNull();
        expect(bring).toHaveBeenCalledWith(["2"]);
        expect(discard).not.toHaveBeenCalled();
        await actFlush(() => mustQuery(".ask-side-actions > button").click());
        expect(back).toHaveBeenCalledOnce();
    });
});
