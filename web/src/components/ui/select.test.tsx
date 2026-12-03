import { assertEquals, assertExists } from "@std/assert";
import { setupUiSdkDom } from "./test-dom.ts";

function flush(ms = 0): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

Deno.test("Select renders combobox trigger, opens grouped options, selects value and registers Escape layer", async () => {
    const env = setupUiSdkDom();
    const React = await import("react");
    const { act, useState } = React;
    const { createRoot } = await import("react-dom/client");
    const {
        Select,
        SelectContent,
        SelectGroup,
        SelectGroupLabel,
        SelectItem,
        SelectTrigger,
        SelectValue,
    } = await import("./select.tsx");
    const { EscapeLayerProvider, useEscapeLayerActive } = await import(
        "./escape-layer-stack.tsx"
    );

    const host = env.document.createElement("div");
    env.document.body.appendChild(host);
    const root = createRoot(host);

    const items = [
        { value: "bing", label: "Bing" },
        { value: "google", label: "Google" },
    ];

    const Harness = () => {
        const [value, setValue] = useState<string>("bing");
        const overlayActive = useEscapeLayerActive("overlay");
        return (
            <div data-overlay-active={String(overlayActive)}>
                <Select
                    items={items}
                    value={value}
                    onValueChange={(next) => {
                        if (next !== null) setValue(next);
                    }}
                >
                    <SelectTrigger id="engine-select" aria-label="搜索引擎">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectGroup>
                            <SelectGroupLabel>常用引擎</SelectGroupLabel>
                            <SelectItem value="bing">Bing</SelectItem>
                            <SelectItem value="google">Google</SelectItem>
                        </SelectGroup>
                    </SelectContent>
                </Select>
            </div>
        );
    };

    try {
        await act(async () => {
            root.render(
                <EscapeLayerProvider>
                    <Harness />
                </EscapeLayerProvider>,
            );
            await flush();
        });

        const wrapper = host.querySelector<HTMLElement>(
            "[data-overlay-active]",
        );
        const trigger = host.querySelector<HTMLElement>(
            '[data-slot="select-trigger"]',
        );
        assertExists(wrapper);
        assertExists(trigger);
        assertEquals(trigger.getAttribute("role"), "combobox");
        assertEquals(trigger.getAttribute("id"), "engine-select");
        assertEquals(wrapper.getAttribute("data-overlay-active"), "false");

        assertEquals(trigger.textContent?.trim(), "Bing");

        await act(async () => {
            trigger.click();
            await flush(10);
        });

        assertEquals(wrapper.getAttribute("data-overlay-active"), "true");
        const groupLabel = env.document.body.querySelector(
            '[data-slot="select-group-label"]',
        );
        assertExists(groupLabel);
        assertEquals(groupLabel.textContent, "常用引擎");

        const options = Array.from(
            env.document.body.querySelectorAll<HTMLElement>(
                '[data-slot="select-item"]',
            ),
        );
        assertEquals(options.length, 2);
        const firstIndicator = options[0].querySelector(".menu-item-indicator");
        const secondIndicator = options[1].querySelector(
            ".menu-item-indicator",
        );
        assertExists(firstIndicator);
        assertExists(secondIndicator);
        assertEquals(options[0].getAttribute("aria-selected"), "true");
        assertEquals(options[0].hasAttribute("data-selected"), true);
        assertEquals(options[1].getAttribute("aria-selected"), "false");
        assertEquals(options[1].hasAttribute("data-selected"), false);

        const googleItem = options[1];
        await act(async () => {
            googleItem.dispatchEvent(
                new KeyboardEvent("keydown", {
                    key: "ArrowDown",
                    bubbles: true,
                }),
            );
            await flush();
        });
        await act(async () => {
            googleItem.click();
            await flush(20);
        });

        assertEquals(wrapper.getAttribute("data-overlay-active"), "false");
        assertEquals(trigger.textContent?.trim(), "Google");
    } finally {
        await act(async () => {
            root.unmount();
            await flush(20);
        });
        env.restore();
    }
});
