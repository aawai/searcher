import { test } from "vitest";
import { assertEquals, assertExists } from "@std/assert";
import { useState } from "react";
import { withUi } from "./test-helpers.ts";

test("Phase 1 controls: Badge, Separator, Button (and Popover trigger render)", () =>
    withUi(async ({ document, host, render, actFlush }, ui) => {
        let clicks = 0;
        let disabledClicks = 0;

        await render(
            <ui.EscapeLayerProvider>
                <ui.Badge variant="secondary" className="custom-badge">
                    3
                </ui.Badge>
                <ui.Badge
                    variant="destructive"
                    className="outer"
                    render={<a href="#err" className="inner" />}
                >
                    Error
                </ui.Badge>
                <ui.Separator orientation="vertical" />
                <ui.Separator decorative />
                <ui.Button variant="default" onClick={() => (clicks += 1)}>
                    Save
                </ui.Button>
                <ui.Button disabled onClick={() => (disabledClicks += 1)}>
                    Disabled
                </ui.Button>
                <ui.Button variant="link" render={<a href="/docs" />}>
                    Docs
                </ui.Button>
                <ui.Popover>
                    <ui.PopoverTrigger
                        render={
                            <ui.Button variant="outline">
                                Open Popover
                            </ui.Button>
                        }
                    />
                    <ui.PopoverContent>Popover body</ui.PopoverContent>
                </ui.Popover>
            </ui.EscapeLayerProvider>,
        );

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

        await actFlush(() => {
            buttons[0].click();
            buttons[1].click();
            buttons[3].click();
        });

        assertEquals(clicks, 1);
        assertEquals(disabledClicks, 0);
        assertEquals(
            document.body.textContent?.includes("Popover body"),
            true,
        );
    }));

test("Phase 1 controls: Input and Textarea value, search variant, and change callbacks", () =>
    withUi(async ({ env, host, render, actFlush, mustQuery }, ui) => {
        const inputValues: string[] = [];
        const textareaValues: string[] = [];

        const Harness = () => {
            const [text, setText] = useState("");
            const [note, setNote] = useState("");
            return (
                <>
                    <ui.Input
                        placeholder="Search"
                        variant="search"
                        value={text}
                        onValueChange={(next) => {
                            inputValues.push(next);
                            setText(next);
                        }}
                    />
                    <ui.Input
                        placeholder="Margin"
                        type="number"
                        value={20}
                        onChange={() => {}}
                    />
                    <ui.Textarea
                        placeholder="Notes"
                        value={note}
                        onValueChange={(next) => {
                            textareaValues.push(next);
                            setNote(next);
                        }}
                    />
                </>
            );
        };

        await render(<Harness />);

        const inputs = host.querySelectorAll<HTMLInputElement>(
            '[data-slot="input"]',
        );
        const textarea = mustQuery<HTMLTextAreaElement>(
            '[data-slot="textarea"]',
            host,
        );
        assertEquals(inputs.length, 2);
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

        await actFlush(() => {
            inputSetter.call(inputs[0], "hello");
            inputs[0].dispatchEvent(new Event("input", { bubbles: true }));
            textareaSetter.call(textarea, "line 1");
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
        });

        assertEquals(inputValues, ["hello"]);
        assertEquals(inputs[0].hasAttribute("data-filled"), true);
        assertEquals(textareaValues, ["line 1"]);
        assertEquals(textarea.hasAttribute("data-filled"), true);
    }));

test("Phase 1 controls: Checkbox and Switch toggle via click and Space key", () =>
    withUi(async ({ host, render, actFlush, mustQuery }, ui) => {
        const checkboxLog: boolean[] = [];
        const switchLog: boolean[] = [];

        const Harness = () => {
            const [checked, setChecked] = useState(false);
            const [enabled, setEnabled] = useState(false);
            return (
                <>
                    <ui.Checkbox
                        aria-label="Accept"
                        checked={checked}
                        onCheckedChange={(next) => {
                            checkboxLog.push(next);
                            setChecked(next);
                        }}
                    />
                    <ui.Checkbox
                        aria-label="Locked"
                        disabled
                        checked={false}
                        onCheckedChange={(next) => checkboxLog.push(next)}
                    />
                    <ui.Switch
                        aria-label="Dark mode"
                        size="sm"
                        checked={enabled}
                        onCheckedChange={(next) => {
                            switchLog.push(next);
                            setEnabled(next);
                        }}
                    />
                </>
            );
        };

        await render(<Harness />);

        const checkboxes = host.querySelectorAll<HTMLButtonElement>(
            '[data-slot="checkbox"]',
        );
        const sw = mustQuery<HTMLButtonElement>('[data-slot="switch"]', host);
        assertEquals(checkboxes.length, 2);
        assertEquals(sw.getAttribute("data-size"), "sm");
        assertEquals(checkboxes[0].getAttribute("aria-checked"), "false");
        assertEquals(
            checkboxes[0].querySelector('[data-slot="checkbox-indicator"]'),
            null,
        );

        await actFlush(() => {
            checkboxes[0].click();
            checkboxes[1].click();
            sw.click();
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

        await actFlush(() => {
            sw.click();
            checkboxes[0].click();
        });

        assertEquals(switchLog, [true, false]);
        assertEquals(sw.hasAttribute("data-unchecked"), true);
        assertEquals(checkboxLog, [true, false]);
        assertEquals(checkboxes[0].hasAttribute("data-unchecked"), true);
        assertEquals(
            checkboxes[0].querySelector('[data-slot="checkbox-indicator"]'),
            null,
        );
    }));

test("Phase 1 controls: RadioGroup and Tabs keyboard navigation and state attributes", () =>
    withUi(async ({ host, render, actFlush, keyDown, mustQuery }, ui) => {
        const radioLog: string[] = [];
        const tabLog: string[] = [];

        const Harness = () => {
            const [mode, setMode] = useState<"day" | "week" | "month">("day");
            const [tab, setTab] = useState<"general" | "sync" | "off">(
                "general",
            );
            return (
                <>
                    <ui.RadioGroup
                        variant="segmented"
                        aria-label="Range"
                        value={mode}
                        onValueChange={(next) => {
                            radioLog.push(next);
                            setMode(next);
                        }}
                    >
                        <ui.RadioGroupItem value="day">Day</ui.RadioGroupItem>
                        <ui.RadioGroupItem value="week">Week</ui.RadioGroupItem>
                        <ui.RadioGroupItem value="month">
                            Month
                        </ui.RadioGroupItem>
                    </ui.RadioGroup>
                    <ui.Tabs
                        value={tab}
                        onValueChange={(next) => {
                            tabLog.push(next);
                            setTab(next);
                        }}
                    >
                        <ui.TabsList variant="line">
                            <ui.TabsTrigger value="general">
                                General
                            </ui.TabsTrigger>
                            <ui.TabsTrigger value="sync">Sync</ui.TabsTrigger>
                            <ui.TabsTrigger value="off" disabled>
                                Off
                            </ui.TabsTrigger>
                        </ui.TabsList>
                        <ui.TabsContent value="general">
                            General panel
                        </ui.TabsContent>
                        <ui.TabsContent value="sync">Sync panel</ui.TabsContent>
                        <ui.TabsContent value="off">Off panel</ui.TabsContent>
                    </ui.Tabs>
                </>
            );
        };

        await render(<Harness />);

        const radioGroup = mustQuery('[data-slot="radio-group"]', host);
        assertEquals(radioGroup.getAttribute("data-variant"), "segmented");
        const radios = host.querySelectorAll<HTMLButtonElement>(
            '[data-slot="radio"]',
        );
        assertEquals(radios.length, 3);
        assertEquals(radios[0].hasAttribute("data-checked"), true);

        await actFlush(() => {
            radios[0].focus();
            keyDown(radios[0], "ArrowRight");
        });

        assertEquals(radioLog, ["week"]);
        assertEquals(radios[1].hasAttribute("data-checked"), true);
        assertEquals(radios[1].getAttribute("aria-checked"), "true");
        await actFlush(() => {
            keyDown(radios[1], "ArrowRight");
        });
        await actFlush(() => {
            keyDown(radios[2], "ArrowLeft");
        });
        assertEquals(radioLog, ["week", "month", "week"]);
        assertEquals(radios[1].ownerDocument.activeElement === radios[1], true);
        assertEquals(radios[2].getAttribute("aria-checked"), "false");

        const tabs = host.querySelectorAll<HTMLButtonElement>(
            '[data-slot="tabs-tab"]',
        );
        assertEquals(tabs.length, 3);
        assertEquals(tabs[0].hasAttribute("data-selected"), true);
        assertEquals(tabs[2].hasAttribute("data-disabled"), true);
        assertEquals(host.textContent?.includes("General panel"), true);

        await actFlush(() => {
            tabs[0].focus();
            keyDown(tabs[0], "ArrowRight");
        });

        assertEquals(tabLog, ["sync"]);
        assertEquals(tabs[1].hasAttribute("data-selected"), true);
        assertEquals(tabs[1].getAttribute("aria-selected"), "true");
        assertEquals(
            host.querySelector('[data-slot="tabs-panel"][data-selected]')
                ?.textContent,
            "Sync panel",
        );
    }));

test("Phase 1 controls: Slider keyboard stepping, commit callback, and multi-thumb", () =>
    withUi(async ({ host, render, actFlush, keyDown, mustQuery }, ui) => {
        const changes: number[] = [];
        const commits: number[] = [];

        const Harness = () => {
            const [val, setVal] = useState(20);
            return (
                <>
                    <ui.Slider
                        aria-label="Opacity"
                        min={0}
                        max={100}
                        step={10}
                        value={val}
                        format={(n) => `${n}%`}
                        onValueChange={(next) => {
                            const num = Array.isArray(next) ? next[0] : next;
                            changes.push(num);
                            setVal(num);
                        }}
                        onValueCommit={(next) => {
                            const num = Array.isArray(next) ? next[0] : next;
                            commits.push(num);
                        }}
                    />
                    <ui.Slider
                        aria-label="Price"
                        min={0}
                        max={100}
                        defaultValue={[20, 80]}
                    />
                </>
            );
        };

        await render(<Harness />);

        const sliders = host.querySelectorAll('[data-slot="slider"]');
        assertEquals(sliders.length, 2);

        const track = mustQuery('[data-slot="slider-track"]', sliders[0]);
        const thumb = mustQuery('[data-slot="slider-thumb"]', track);
        const rangeInput = mustQuery<HTMLInputElement>(
            'input[type="range"]',
            thumb,
        );
        assertEquals(rangeInput.getAttribute("aria-label"), "Opacity");
        assertEquals(rangeInput.getAttribute("aria-valuetext"), "20%");
        assertEquals(rangeInput.value, "20");

        await actFlush(() => {
            rangeInput.focus();
            keyDown(rangeInput, "ArrowRight");
        });
        await actFlush(() => {
            rangeInput.dispatchEvent(
                new KeyboardEvent("keyup", {
                    key: "ArrowRight",
                    bubbles: true,
                    cancelable: true,
                }),
            );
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
    }));
