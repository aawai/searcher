import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { useState } from "react";
import { withUi } from "./test-helpers.ts";

test("Select renders combobox trigger, opens grouped options, selects value and registers Escape layer", () =>
    withUi(
        async (
            { document, host, render, actFlush, keyDown, mustQuery },
            ui,
        ) => {
            const items = [
                { value: "bing", label: "Bing" },
                { value: "google", label: "Google" },
            ];

            const Harness = () => {
                const [value, setValue] = useState<string>("bing");
                const overlayActive = ui.useEscapeLayerActive("overlay");
                return (
                    <div data-overlay-active={String(overlayActive)}>
                        <ui.Select
                            items={items}
                            value={value}
                            onValueChange={(next) => {
                                if (next !== null) setValue(next);
                            }}
                        >
                            <ui.SelectTrigger
                                id="engine-select"
                                aria-label="搜索引擎"
                            >
                                <ui.SelectValue />
                            </ui.SelectTrigger>
                            <ui.SelectContent>
                                <ui.SelectGroup>
                                    <ui.SelectGroupLabel>
                                        常用引擎
                                    </ui.SelectGroupLabel>
                                    <ui.SelectItem value="bing">
                                        Bing
                                    </ui.SelectItem>
                                    <ui.SelectItem value="google">
                                        Google
                                    </ui.SelectItem>
                                </ui.SelectGroup>
                            </ui.SelectContent>
                        </ui.Select>
                    </div>
                );
            };

            await render(
                <ui.EscapeLayerProvider>
                    <Harness />
                </ui.EscapeLayerProvider>,
            );

            const wrapper = mustQuery("[data-overlay-active]", host);
            const trigger = mustQuery('[data-slot="select-trigger"]', host);
            assertEquals(trigger.getAttribute("role"), "combobox");
            assertEquals(trigger.getAttribute("id"), "engine-select");
            assertEquals(wrapper.getAttribute("data-overlay-active"), "false");
            assertEquals(trigger.textContent?.trim(), "Bing");

            await actFlush(() => trigger.click(), 10);
            assertEquals(wrapper.getAttribute("data-overlay-active"), "true");
            assertEquals(
                mustQuery('[data-slot="select-group-label"]', document.body)
                    .textContent,
                "常用引擎",
            );

            const options = Array.from(
                document.body.querySelectorAll<HTMLElement>(
                    '[data-slot="select-item"]',
                ),
            );
            assertEquals(options.length, 2);
            for (const [idx, selected] of [[0, true], [1, false]] as const) {
                mustQuery(".menu-item-indicator", options[idx]);
                assertEquals(
                    options[idx].getAttribute("aria-selected"),
                    String(selected),
                );
                assertEquals(
                    options[idx].hasAttribute("data-selected"),
                    selected,
                );
            }

            const googleItem = options[1];
            await actFlush(() => {
                keyDown(googleItem, "ArrowDown");
            });
            await actFlush(() => googleItem.click(), 20);

            assertEquals(wrapper.getAttribute("data-overlay-active"), "false");
            assertEquals(trigger.textContent?.trim(), "Google");
        },
    ));
