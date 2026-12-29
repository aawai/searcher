import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { withHappyDomRoot } from "../../testing/helpers.ts";
import { DocumentVisit } from "./document-navigation.tsx";
import { requestSection, sectionAnchors } from "./document-section.ts";
import { useDocumentReading } from "./use-document-reading.ts";

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => vi.unstubAllGlobals());

const body = "# 第一章\n\n原始位置\n\n# 第二章\n\n临时命中";
function Reader({
    temporary,
    privateNote,
    user,
    markdown = body,
}: {
    temporary: boolean;
    privateNote: boolean;
    user: string;
    markdown?: string;
}) {
    const area = useRef<HTMLDivElement>(null);
    const textarea = useRef<HTMLTextAreaElement>(null);
    const editor = useRef(null);
    useDocumentReading({
        userId: user,
        documentId: "a",
        version: 1,
        epoch: 0,
        ready: true,
        body: markdown,
        temporary,
        privateNote,
        inaccessible: false,
        source: true,
        editorReady: 0,
        editor,
        area,
        textarea,
    });
    return (
        <div ref={area}>
            <textarea
                ref={textarea}
                defaultValue={markdown.replace(/\r\n/g, "\n")}
            />
        </div>
    );
}

test("source reading: temporary hits do not replace a selection, account isolation and relock purge", () =>
    withHappyDomRoot(
        async ({ root, win }) => {
            vi.stubGlobal("localStorage", win.localStorage);
            const owner = createRoot(root);
            const visit = { id: "a" };
            const render = (
                temporary = false,
                privateNote = false,
                user = "one",
            ) =>
                act(() =>
                    owner.render(
                        <DocumentVisit.Provider
                            value={user === "one" ? visit : null}
                        >
                            <Reader
                                key={user}
                                temporary={temporary}
                                privateNote={privateNote}
                                user={user}
                            />
                        </DocumentVisit.Provider>,
                    ),
                );
            try {
                await render();
                const ta = root.querySelector("textarea")!;
                Object.defineProperty(ta.parentElement, "clientHeight", {
                    value: 320,
                });
                ta.focus();
                ta.setSelectionRange(7, 11);
                ta.scrollTop = 240;
                await render(true);
                ta.setSelectionRange(18, 22);
                ta.scrollTop = 810;
                await render();
                expect([
                    ta.selectionStart,
                    ta.selectionEnd,
                    ta.scrollTop,
                ]).toEqual([7, 11, 240]);
                expect(win.localStorage.length).toBe(1);
                expect(
                    win.localStorage.getItem(win.localStorage.key(0)!),
                ).not.toContain("原始位置");
                await render(false, false, "two");
                expect(root.querySelector("textarea")!.selectionStart).toBe(0);
                await render(false, true);
                expect(win.localStorage.length).toBe(0);
                expect(visit).not.toHaveProperty("point");
            } finally {
                await act(() => owner.unmount());
            }
        },
        { raf: true },
    ));

test("three source visits retain focus even when the only interaction is scrolling", () =>
    withHappyDomRoot(
        async ({ root, win }) => {
            vi.stubGlobal("localStorage", win.localStorage);
            const owner = createRoot(root);
            const visit = { id: "a" };
            try {
                for (let i = 0; i < 3; i++) {
                    await act(() =>
                        owner.render(
                            <DocumentVisit.Provider value={visit}>
                                <Reader
                                    temporary={false}
                                    privateNote={false}
                                    user="one"
                                />
                            </DocumentVisit.Provider>,
                        ),
                    );
                    const ta = root.querySelector("textarea")!;
                    Object.defineProperty(ta.parentElement, "clientHeight", {
                        value: 320,
                    });
                    if (!i) {
                        ta.focus();
                        ta.setSelectionRange(7, 11);
                    }
                    expect(ta.ownerDocument.activeElement === ta).toBe(true);
                    expect([ta.selectionStart, ta.selectionEnd]).toEqual([
                        7, 11,
                    ]);
                    ta.dispatchEvent(
                        new ta.ownerDocument.defaultView!.Event("scroll"),
                    );
                    await act(() => owner.render(null));
                }
            } finally {
                await act(() => owner.unmount());
            }
        },
        { raf: true },
    ));

test.each([body, body.replaceAll("\n", "\r\n")])(
    "explicit section navigation wins over the last source selection %#",
    (markdown) =>
        withHappyDomRoot(
            async ({ root, win }) => {
                const owner = createRoot(root);
                const visit = { id: "a" };
                const render = (key: number) =>
                    act(() =>
                        owner.render(
                            <DocumentVisit.Provider value={visit}>
                                <Reader
                                    key={key}
                                    markdown={markdown}
                                    temporary={false}
                                    privateNote={false}
                                    user="one"
                                />
                            </DocumentVisit.Provider>,
                        ),
                    );
                try {
                    await render(1);
                    const ta = root.querySelector("textarea")!;
                    Object.defineProperty(ta.parentElement, "clientHeight", {
                        value: 320,
                    });
                    ta.focus();
                    ta.setSelectionRange(7, 11);
                    await act(() => owner.render(null));
                    const chapter = sectionAnchors(markdown)[1];
                    requestSection("one", "a", chapter.key);
                    await render(2);
                    const { promise, resolve } = Promise.withResolvers<void>();
                    win.requestAnimationFrame(() => resolve());
                    await act(() => promise);
                    expect(root.querySelector("textarea")!.selectionStart).toBe(
                        body.indexOf("# 第二章"),
                    );
                } finally {
                    await act(() => owner.unmount());
                }
            },
            { raf: true },
        ),
);
