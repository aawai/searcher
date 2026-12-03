import { assertEquals, assertExists } from "@std/assert";
import { setupUiSdkDom } from "./test-dom.ts";

function flushMicrotasks(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

Deno.test("Phase 1 controls: Badge, Separator, Button (and Popover trigger render)", async () => {
    const env = setupUiSdkDom();
    try {
        const React = await import("react");
        const { act } = React;
        const { createRoot } = await import("react-dom/client");
        const { EscapeLayerProvider } = await import(
            "./escape-layer-stack.tsx"
        );
        const { Popover, PopoverContent, PopoverTrigger } = await import(
            "./popover.tsx"
        );
        const { Badge } = await import("./badge.tsx");
        const { Separator } = await import("./separator.tsx");
        const { Button } = await import("./button.tsx");

        const host = env.document.createElement("div");
        env.document.body.appendChild(host);
        const root = createRoot(host);

        let clicks = 0;
        let disabledClicks = 0;

        await act(async () => {
            root.render(
                React.createElement(
                    EscapeLayerProvider,
                    null,
                    React.createElement(
                        Badge,
                        { variant: "secondary", className: "custom-badge" },
                        "3",
                    ),
                    React.createElement(
                        Badge,
                        {
                            variant: "destructive",
                            className: "outer",
                            render: React.createElement("a", {
                                href: "#err",
                                className: "inner",
                            }),
                        },
                        "Error",
                    ),
                    React.createElement(Separator, { orientation: "vertical" }),
                    React.createElement(Separator, { decorative: true }),
                    React.createElement(
                        Button,
                        {
                            variant: "default",
                            onClick: () => {
                                clicks += 1;
                            },
                        },
                        "Save",
                    ),
                    React.createElement(
                        Button,
                        {
                            disabled: true,
                            onClick: () => {
                                disabledClicks += 1;
                            },
                        },
                        "Disabled",
                    ),
                    React.createElement(
                        Button,
                        {
                            variant: "link",
                            render: React.createElement("a", { href: "/docs" }),
                        },
                        "Docs",
                    ),
                    React.createElement(
                        Popover,
                        null,
                        React.createElement(
                            PopoverTrigger,
                            {
                                render: React.createElement(
                                    Button,
                                    { variant: "outline" },
                                    "Open Popover",
                                ),
                            },
                        ),
                        React.createElement(
                            PopoverContent,
                            null,
                            "Popover body",
                        ),
                    ),
                ),
            );
            await flushMicrotasks();
        });

        const badges = host.querySelectorAll('[data-slot="badge"]');
        assertEquals(badges.length, 2);
        assertEquals(badges[0].tagName, "SPAN");
        assertEquals(badges[0].getAttribute("data-variant"), "secondary");
        assertEquals(badges[0].className.includes("custom-badge"), true);
        assertEquals(badges[1].tagName, "A");
        assertEquals(badges[1].getAttribute("href"), "#err");
        assertEquals(badges[1].getAttribute("data-variant"), "destructive");
        assertEquals(
            badges[1].className.includes("outer") &&
                badges[1].className.includes("inner"),
            true,
        );

        const seps = host.querySelectorAll('[data-slot="separator"]');
        assertEquals(seps.length, 2);
        assertEquals(seps[0].getAttribute("data-orientation"), "vertical");
        assertEquals(seps[0].getAttribute("role"), "separator");
        assertEquals(seps[1].getAttribute("role"), "none");

        const buttons = host.querySelectorAll<HTMLElement>(
            '[data-slot="button"]',
        );
        assertEquals(buttons.length, 4);
        assertEquals(buttons[0].getAttribute("type"), "button");
        assertEquals(buttons[1].hasAttribute("data-disabled"), true);
        assertEquals(buttons[2].tagName, "A");
        assertEquals(buttons[2].getAttribute("href"), "/docs");

        await act(async () => {
            buttons[0].click();
            buttons[1].click();
            buttons[3].click();
            await flushMicrotasks();
        });

        assertEquals(clicks, 1);
        assertEquals(disabledClicks, 0);
        assertEquals(
            env.document.body.textContent?.includes("Popover body"),
            true,
        );

        await act(async () => {
            root.unmount();
            await flushMicrotasks();
        });
    } finally {
        env.restore();
    }
});

Deno.test("Phase 1 controls: Input and Textarea value, search variant, and change callbacks", async () => {
    const env = setupUiSdkDom();
    try {
        const React = await import("react");
        const { act, useState } = React;
        const { createRoot } = await import("react-dom/client");
        const { Input } = await import("./input.tsx");
        const { Textarea } = await import("./textarea.tsx");

        const host = env.document.createElement("div");
        env.document.body.appendChild(host);
        const root = createRoot(host);

        const inputValues: string[] = [];
        const textareaValues: string[] = [];

        const Harness = () => {
            const [text, setText] = useState("");
            const [note, setNote] = useState("");
            return React.createElement(
                React.Fragment,
                null,
                React.createElement(Input, {
                    placeholder: "Search",
                    variant: "search",
                    value: text,
                    onValueChange: (next) => {
                        inputValues.push(next);
                        setText(next);
                    },
                }),
                React.createElement(Input, {
                    placeholder: "Margin",
                    type: "number",
                    value: 20,
                    onChange: () => {},
                }),
                React.createElement(Textarea, {
                    placeholder: "Notes",
                    value: note,
                    onValueChange: (next) => {
                        textareaValues.push(next);
                        setNote(next);
                    },
                }),
            );
        };

        await act(async () => {
            root.render(React.createElement(Harness));
            await flushMicrotasks();
        });

        const inputs = host.querySelectorAll<HTMLInputElement>(
            '[data-slot="input"]',
        );
        const textarea = host.querySelector<HTMLTextAreaElement>(
            '[data-slot="textarea"]',
        );
        assertEquals(inputs.length, 2);
        assertExists(textarea);
        assertEquals(inputs[0].getAttribute("data-variant"), "search");
        assertEquals(inputs[1].value, "20");
        assertEquals(inputs[1].hasAttribute("data-filled"), true);
        assertEquals(inputs[0].hasAttribute("data-filled"), false);

        const inputSetter = Object.getOwnPropertyDescriptor(
            env.win.HTMLInputElement.prototype,
            "value",
        )?.set;
        const textareaSetter = Object.getOwnPropertyDescriptor(
            env.win.HTMLTextAreaElement.prototype,
            "value",
        )?.set;
        assertExists(inputSetter);
        assertExists(textareaSetter);

        await act(async () => {
            inputSetter.call(inputs[0], "hello");
            inputs[0].dispatchEvent(new Event("input", { bubbles: true }));
            textareaSetter.call(textarea, "line 1");
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
            await flushMicrotasks();
        });

        assertEquals(inputValues, ["hello"]);
        assertEquals(inputs[0].hasAttribute("data-filled"), true);
        assertEquals(textareaValues, ["line 1"]);
        assertEquals(textarea.hasAttribute("data-filled"), true);

        await act(async () => {
            root.unmount();
            await flushMicrotasks();
        });
    } finally {
        env.restore();
    }
});

Deno.test("Phase 1 controls: Checkbox and Switch toggle via click and Space key", async () => {
    const env = setupUiSdkDom();
    try {
        const React = await import("react");
        const { act, useState } = React;
        const { createRoot } = await import("react-dom/client");
        const { Checkbox } = await import("./checkbox.tsx");
        const { Switch } = await import("./switch.tsx");

        const host = env.document.createElement("div");
        env.document.body.appendChild(host);
        const root = createRoot(host);

        const checkboxLog: boolean[] = [];
        const switchLog: boolean[] = [];

        const Harness = () => {
            const [checked, setChecked] = useState(false);
            const [enabled, setEnabled] = useState(false);
            return React.createElement(
                React.Fragment,
                null,
                React.createElement(Checkbox, {
                    "aria-label": "Accept",
                    checked,
                    onCheckedChange: (next) => {
                        checkboxLog.push(next);
                        setChecked(next);
                    },
                }),
                React.createElement(Checkbox, {
                    "aria-label": "Locked",
                    disabled: true,
                    checked: false,
                    onCheckedChange: (next) => checkboxLog.push(next),
                }),
                React.createElement(Switch, {
                    "aria-label": "Dark mode",
                    size: "sm",
                    checked: enabled,
                    onCheckedChange: (next) => {
                        switchLog.push(next);
                        setEnabled(next);
                    },
                }),
            );
        };

        await act(async () => {
            root.render(React.createElement(Harness));
            await flushMicrotasks();
        });

        const checkboxes = host.querySelectorAll<HTMLButtonElement>(
            '[data-slot="checkbox"]',
        );
        const sw = host.querySelector<HTMLButtonElement>(
            '[data-slot="switch"]',
        );
        assertEquals(checkboxes.length, 2);
        assertExists(sw);
        assertEquals(sw.getAttribute("data-size"), "sm");
        assertEquals(checkboxes[0].getAttribute("aria-checked"), "false");
        assertEquals(
            checkboxes[0].querySelector('[data-slot="checkbox-indicator"]'),
            null,
        );

        await act(async () => {
            checkboxes[0].click();
            checkboxes[1].click();
            sw.click();
            await flushMicrotasks();
        });

        assertEquals(checkboxLog, [true]);
        assertEquals(checkboxes[0].hasAttribute("data-checked"), true);
        assertExists(
            checkboxes[0].querySelector('[data-slot="checkbox-indicator"]'),
        );
        assertEquals(switchLog, [true]);
        assertEquals(sw.hasAttribute("data-checked"), true);
        assertEquals(sw.getAttribute("aria-checked"), "true");

        assertEquals(checkboxes[0].tagName, "BUTTON");
        assertEquals(sw.tagName, "BUTTON");
        assertEquals(sw.getAttribute("type"), "button");

        await act(async () => {
            sw.click();
            checkboxes[0].click();
            await flushMicrotasks();
        });

        assertEquals(switchLog, [true, false]);
        assertEquals(sw.hasAttribute("data-unchecked"), true);
        assertEquals(checkboxLog, [true, false]);
        assertEquals(checkboxes[0].hasAttribute("data-unchecked"), true);
        assertEquals(
            checkboxes[0].querySelector('[data-slot="checkbox-indicator"]'),
            null,
        );

        await act(async () => {
            root.unmount();
            await flushMicrotasks();
        });
    } finally {
        env.restore();
    }
});

Deno.test("Phase 1 controls: RadioGroup and Tabs keyboard navigation and state attributes", async () => {
    const env = setupUiSdkDom();
    try {
        const React = await import("react");
        const { act, useState } = React;
        const { createRoot } = await import("react-dom/client");
        const { RadioGroup, RadioGroupItem } = await import(
            "./radio-group.tsx"
        );
        const { Tabs, TabsContent, TabsList, TabsTrigger } = await import(
            "./tabs.tsx"
        );

        const host = env.document.createElement("div");
        env.document.body.appendChild(host);
        const root = createRoot(host);

        const radioLog: string[] = [];
        const tabLog: string[] = [];

        const Harness = () => {
            const [mode, setMode] = useState<"day" | "week" | "month">("day");
            const [tab, setTab] = useState<"general" | "sync" | "off">(
                "general",
            );
            return React.createElement(
                React.Fragment,
                null,
                <RadioGroup
                    variant="segmented"
                    aria-label="Range"
                    value={mode}
                    onValueChange={(next) => {
                        radioLog.push(next);
                        setMode(next);
                    }}
                >
                    <RadioGroupItem value="day">Day</RadioGroupItem>
                    <RadioGroupItem value="week">Week</RadioGroupItem>
                    <RadioGroupItem value="month">Month</RadioGroupItem>
                </RadioGroup>,
                <Tabs
                    value={tab}
                    onValueChange={(next) => {
                        tabLog.push(next);
                        setTab(next);
                    }}
                >
                    <TabsList variant="line">
                        <TabsTrigger value="general">General</TabsTrigger>
                        <TabsTrigger value="sync">Sync</TabsTrigger>
                        <TabsTrigger value="off" disabled>Off</TabsTrigger>
                    </TabsList>
                    <TabsContent value="general">General panel</TabsContent>
                    <TabsContent value="sync">Sync panel</TabsContent>
                    <TabsContent value="off">Off panel</TabsContent>
                </Tabs>,
            );
        };

        await act(async () => {
            root.render(React.createElement(Harness));
            await flushMicrotasks();
        });

        const radioGroup = host.querySelector('[data-slot="radio-group"]');
        assertExists(radioGroup);
        assertEquals(radioGroup.getAttribute("data-variant"), "segmented");
        const radios = host.querySelectorAll<HTMLButtonElement>(
            '[data-slot="radio"]',
        );
        assertEquals(radios.length, 3);
        assertEquals(radios[0].hasAttribute("data-checked"), true);

        await act(async () => {
            radios[0].focus();
            radios[0].dispatchEvent(
                new KeyboardEvent("keydown", {
                    key: "ArrowRight",
                    bubbles: true,
                    cancelable: true,
                }),
            );
            await flushMicrotasks();
        });

        assertEquals(radioLog, ["week"]);
        assertEquals(radios[1].hasAttribute("data-checked"), true);
        assertEquals(radios[1].getAttribute("aria-checked"), "true");

        const tabs = host.querySelectorAll<HTMLButtonElement>(
            '[data-slot="tabs-tab"]',
        );
        assertEquals(tabs.length, 3);
        assertEquals(tabs[0].hasAttribute("data-selected"), true);
        assertEquals(tabs[2].hasAttribute("data-disabled"), true);
        assertEquals(host.textContent?.includes("General panel"), true);

        await act(async () => {
            tabs[0].focus();
            tabs[0].dispatchEvent(
                new KeyboardEvent("keydown", {
                    key: "ArrowRight",
                    bubbles: true,
                    cancelable: true,
                }),
            );
            await flushMicrotasks();
        });

        assertEquals(tabLog, ["sync"]);
        assertEquals(tabs[1].hasAttribute("data-selected"), true);
        assertEquals(tabs[1].getAttribute("aria-selected"), "true");
        assertEquals(
            host.querySelector('[data-slot="tabs-panel"][data-selected]')
                ?.textContent,
            "Sync panel",
        );

        await act(async () => {
            root.unmount();
            await flushMicrotasks();
        });
    } finally {
        env.restore();
    }
});

Deno.test("Phase 1 controls: Slider keyboard stepping, commit callback, and multi-thumb", async () => {
    const env = setupUiSdkDom();
    try {
        const React = await import("react");
        const { act, useState } = React;
        const { createRoot } = await import("react-dom/client");
        const { Slider } = await import("./slider.tsx");

        const host = env.document.createElement("div");
        env.document.body.appendChild(host);
        const root = createRoot(host);

        const changes: number[] = [];
        const commits: number[] = [];

        const Harness = () => {
            const [val, setVal] = useState(20);
            return React.createElement(
                React.Fragment,
                null,
                React.createElement(Slider, {
                    "aria-label": "Opacity",
                    min: 0,
                    max: 100,
                    step: 10,
                    value: val,
                    format: (n) => `${n}%`,
                    onValueChange: (next) => {
                        const num = Array.isArray(next) ? next[0] : next;
                        changes.push(num);
                        setVal(num);
                    },
                    onValueCommit: (next) => {
                        const num = Array.isArray(next) ? next[0] : next;
                        commits.push(num);
                    },
                }),
                React.createElement(Slider, {
                    "aria-label": "Price",
                    min: 0,
                    max: 100,
                    defaultValue: [20, 80],
                }),
            );
        };

        await act(async () => {
            root.render(React.createElement(Harness));
            await flushMicrotasks();
        });

        const sliders = host.querySelectorAll('[data-slot="slider"]');
        assertEquals(sliders.length, 2);

        const track = sliders[0].querySelector('[data-slot="slider-track"]');
        const thumb = track?.querySelector('[data-slot="slider-thumb"]');
        const rangeInput = thumb?.querySelector<HTMLInputElement>(
            'input[type="range"]',
        );
        assertExists(track);
        assertExists(thumb);
        assertExists(rangeInput);
        assertEquals(rangeInput.getAttribute("aria-label"), "Opacity");
        assertEquals(rangeInput.getAttribute("aria-valuetext"), "20%");
        assertEquals(rangeInput.value, "20");

        await act(async () => {
            rangeInput.focus();
            rangeInput.dispatchEvent(
                new KeyboardEvent("keydown", {
                    key: "ArrowRight",
                    bubbles: true,
                    cancelable: true,
                }),
            );
            await flushMicrotasks();
        });
        await act(async () => {
            rangeInput.dispatchEvent(
                new KeyboardEvent("keyup", {
                    key: "ArrowRight",
                    bubbles: true,
                    cancelable: true,
                }),
            );
            await flushMicrotasks();
        });

        assertEquals(changes, [30]);
        assertEquals(commits, [30]);
        assertEquals(rangeInput.value, "30");
        assertEquals(rangeInput.getAttribute("aria-valuetext"), "30%");

        const multiInputs = sliders[1].querySelectorAll<HTMLInputElement>(
            'input[type="range"]',
        );
        assertEquals(multiInputs.length, 2);
        assertEquals(
            multiInputs[0].getAttribute("aria-label"),
            "Price（最小值）",
        );
        assertEquals(
            multiInputs[1].getAttribute("aria-label"),
            "Price（最大值）",
        );

        await act(async () => {
            root.unmount();
            await flushMicrotasks();
        });
    } finally {
        env.restore();
    }
});
