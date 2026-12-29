import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { withMounted } from "../../testing/react.ts";
import type { OmniboxItem } from "./omnibox-model.ts";

test("OmniboxListbox: ignores shifted pointer clicks without matching pointerdown on the item", () =>
    withMounted(async ({ document, render, actFlush }) => {
        const [{ Autocomplete }, { OmniboxListbox }] = await Promise.all([
            import("@ui-sdk/react/autocomplete"),
            import("./OmniboxListbox.tsx"),
        ]);

        const selected: string[] = [];
        const items: OmniboxItem[] = [
            { kind: "online", text: "hello world" },
            { kind: "online", text: "hello again" },
        ];

        await render(
            <div>
                <input id="external-input" />
                <Autocomplete open filter={false} value="hello">
                    <OmniboxListbox
                        id="test-listbox"
                        view={{
                            groups: [{
                                id: "web",
                                label: "网页",
                                items,
                            }],
                            selection: null,
                            matchingQuery: "hello",
                            onlineUnavailable: false,
                            engine: "bing",
                        }}
                        onSelect={(item) => {
                            if (item.kind === "online") {
                                selected.push(item.text);
                            }
                        }}
                    />
                </Autocomplete>
            </div>,
            20,
        );

        const firstOption = document.getElementById("test-listbox-0")!;
        const externalInput = document.getElementById("external-input")!;

        // 1. Ghost/shifted click (detail: 1) without prior pointerdown on the option
        await actFlush(() => {
            firstOption.dispatchEvent(
                new MouseEvent("click", {
                    bubbles: true,
                    cancelable: true,
                    detail: 1,
                }),
            );
        });
        assertEquals(selected, []);

        // 2. Real pointerdown + click on the same option succeeds
        await actFlush(() => {
            firstOption.dispatchEvent(
                new PointerEvent("pointerdown", {
                    bubbles: true,
                    cancelable: true,
                }),
            );
            firstOption.dispatchEvent(
                new MouseEvent("click", {
                    bubbles: true,
                    cancelable: true,
                    detail: 1,
                }),
            );
        });
        assertEquals(selected, ["hello world"]);

        // 3. Pointerdown on another element clears prior option press
        await actFlush(() => {
            firstOption.dispatchEvent(
                new PointerEvent("pointerdown", {
                    bubbles: true,
                    cancelable: true,
                }),
            );
            externalInput.dispatchEvent(
                new PointerEvent("pointerdown", {
                    bubbles: true,
                    cancelable: true,
                }),
            );
            firstOption.dispatchEvent(
                new MouseEvent("click", {
                    bubbles: true,
                    cancelable: true,
                    detail: 1,
                }),
            );
        });
        assertEquals(selected, ["hello world"]);

        // 4. Keyboard / assistive-tech synthetic click (detail: 0) still selects
        await actFlush(() => {
            firstOption.dispatchEvent(
                new MouseEvent("click", {
                    bubbles: true,
                    cancelable: true,
                    detail: 0,
                }),
            );
        });
        assertEquals(selected, ["hello world", "hello world"]);
    }));

test("OmniboxListbox: only the current keyboard target explains Enter", () =>
    withMounted(async ({ document, render }) => {
        const [{ Autocomplete }, { OmniboxListbox }] = await Promise.all([
            import("@ui-sdk/react/autocomplete"),
            import("./OmniboxListbox.tsx"),
        ]);
        const { omniboxItemKey } = await import("./omnibox-model.ts");
        const target: OmniboxItem = { kind: "history", text: "hello world" };
        for (const source of ["keyboard", "pointer"] as const) {
            await render(
                <Autocomplete open filter={false} value="hello">
                    <OmniboxListbox
                        id="action-listbox"
                        keyboardAction="search"
                        view={{
                            groups: [{
                                id: "web",
                                label: "网页",
                                items: [{ kind: "online", text: "hello" }, target],
                            }],
                            selection: { key: omniboxItemKey(target), source },
                            matchingQuery: "hello",
                            onlineUnavailable: false,
                            engine: "bing",
                        }}
                    />
                </Autocomplete>,
                20,
            );
            const hints = document.querySelectorAll("[role=option] kbd");
            assertEquals(hints.length, source === "keyboard" ? 1 : 0);
            if (source === "keyboard") {
                assertEquals(hints[0].closest("[role=option]")?.id, "action-listbox-1");
                assertEquals(hints[0].closest("[aria-hidden=true]")?.textContent?.includes("搜索"), true);
            }
        }
    }));

test("OmniboxListbox: renders calculator item with tabular value and copy state", () =>
    withMounted(async ({ document, render, actFlush }) => {
        const [{ Autocomplete }, { OmniboxListbox }] = await Promise.all([
            import("@ui-sdk/react/autocomplete"),
            import("./OmniboxListbox.tsx"),
        ]);

        const picked: string[] = [];
        const calcItem: OmniboxItem = {
            kind: "calculator",
            result: { expression: "128*32", value: 4096, formatted: "4096" },
        };

        await render(
            <Autocomplete open filter={false} value="128*32">
                <OmniboxListbox
                    id="calc-listbox"
                    keyboardAction="copy-calculation"
                    view={{
                        groups: [{
                            id: "calculator",
                            label: "计算结果",
                            items: [calcItem],
                        }],
                        selection: { key: "calculator:128*32", source: "keyboard" },
                        matchingQuery: "128*32",
                        onlineUnavailable: false,
                        engine: "bing",
                        copiedCalculation: {
                            expression: "128*32",
                            status: "copied",
                        },
                    }}
                    onSelect={(item) => {
                        if (item.kind === "calculator") {
                            picked.push(item.result.formatted);
                        }
                    }}
                />
            </Autocomplete>,
            20,
        );

        const option = document.getElementById("calc-listbox-0")!;
        assertEquals(option.textContent?.includes("= 4096"), true);
        assertEquals(option.textContent?.includes("128*32"), true);
        assertEquals(option.textContent?.includes("已复制"), true);
        assertEquals(option.querySelector("kbd"), null);

        await actFlush(() => {
            option.dispatchEvent(
                new PointerEvent("pointerdown", {
                    bubbles: true,
                    cancelable: true,
                }),
            );
            option.dispatchEvent(
                new MouseEvent("click", {
                    bubbles: true,
                    cancelable: true,
                    detail: 1,
                }),
            );
        });
        assertEquals(picked, ["4096"]);
    }));
