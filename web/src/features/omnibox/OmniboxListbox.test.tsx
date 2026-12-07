import { assertEquals } from "@std/assert";
import { withMounted } from "../../testing/react.ts";
import type { OmniboxItem } from "./omnibox-model.ts";

Deno.test("OmniboxListbox: ignores shifted pointer clicks without matching pointerdown on the item", () =>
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
