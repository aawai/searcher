import { assertEquals, assertExists } from "@std/assert";
import { setupUiSdkDom } from "./test-dom.ts";

function flushMicrotasks(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

async function runWithoutActBatching<T>(fn: () => Promise<T>): Promise<T> {
    const scope = globalThis as Record<string, unknown>;
    const prev = scope.IS_REACT_ACT_ENVIRONMENT;
    scope.IS_REACT_ACT_ENVIRONMENT = false;
    try {
        return await fn();
    } finally {
        scope.IS_REACT_ACT_ENVIRONMENT = prev;
    }
}

Deno.test("Phase 5 agent-ready: snapshot labels, act across migrated controls, secret redaction, and confirm gate", async (t) => {
    const env = setupUiSdkDom();
    try {
        const React = await import("react");
        const { act, useState } = React;
        const { createRoot } = await import("react-dom/client");
        const { createAgent } = await import("@ui-sdk/react/agent");
        const { EscapeLayerProvider } = await import(
            "./escape-layer-stack.tsx"
        );
        const { Button } = await import("./button.tsx");
        const { Input } = await import("./input.tsx");
        const { Textarea } = await import("./textarea.tsx");
        const { Checkbox } = await import("./checkbox.tsx");
        const { Switch } = await import("./switch.tsx");
        const { RadioGroup, RadioGroupItem } = await import(
            "./radio-group.tsx"
        );
        const { Tabs, TabsContent, TabsList, TabsTrigger } = await import(
            "./tabs.tsx"
        );
        const { Slider } = await import("./slider.tsx");
        const {
            Select,
            SelectContent,
            SelectItem,
            SelectTrigger,
            SelectValue,
        } = await import("./select.tsx");
        const {
            Dialog,
            DialogContent,
            DialogDescription,
            DialogTitle,
            DialogTrigger,
        } = await import("./dialog.tsx");
        const { Popover, PopoverContent, PopoverTrigger } = await import(
            "./popover.tsx"
        );
        const {
            DropdownMenu,
            DropdownMenuContent,
            DropdownMenuItem,
            DropdownMenuTrigger,
        } = await import("./dropdown-menu.tsx");
        const {
            AlertDialog,
            AlertDialogAction,
            AlertDialogCancel,
            AlertDialogContent,
            AlertDialogDescription,
            AlertDialogFooter,
            AlertDialogHeader,
            AlertDialogTitle,
            AlertDialogTrigger,
        } = await import("./alert-dialog.tsx");
        const { SecretInput } = await import("../searcher/semantic.tsx");

        let approveConfirm = false;
        let seenConfirmMessage: string | undefined;
        const agent = createAgent({
            allow: (step) => {
                if (!step.confirm) return true;
                seenConfirmMessage = step.confirm;
                return approveConfirm;
            },
        });

        let latestState = {
            title: "",
            notes: "",
            apiKey: "",
            engine: "bing",
            autoSync: false,
            pinned: false,
            theme: "light",
            tab: "general",
            opacity: 50,
            menuActionCount: 0,
            deleteCount: 0,
        };

        const ENGINE_ITEMS = [
            { value: "bing", label: "Bing" },
            { value: "google", label: "Google" },
            { value: "duckduckgo", label: "DuckDuckGo" },
        ];

        const AgentReadyHarness = () => {
            const [title, setTitle] = useState("");
            const [notes, setNotes] = useState("");
            const [apiKey, setApiKey] = useState("sk-secret-initial");
            const [engine, setEngine] = useState("bing");
            const [autoSync, setAutoSync] = useState(false);
            const [pinned, setPinned] = useState(false);
            const [theme, setTheme] = useState("light");
            const [tab, setTab] = useState("general");
            const [opacity, setOpacity] = useState(50);
            const [deleteOpen, setDeleteOpen] = useState(false);

            latestState = {
                ...latestState,
                title,
                notes,
                apiKey,
                engine,
                autoSync,
                pinned,
                theme,
                tab,
                opacity,
            };

            return (
                <EscapeLayerProvider>
                    <main>
                        <Input
                            aria-label="Workspace title"
                            placeholder="Enter title"
                            value={title}
                            onValueChange={(next) => setTitle(next)}
                        />
                        <Textarea
                            aria-label="Workspace notes"
                            placeholder="Enter notes"
                            value={notes}
                            onValueChange={(next) => setNotes(next)}
                        />
                        <SecretInput
                            aria-label="Provider API key"
                            placeholder="Enter API key"
                            defaultVisible
                            value={apiKey}
                            onValueChange={(next) => setApiKey(next)}
                        />
                        <Select
                            items={ENGINE_ITEMS}
                            value={engine}
                            onValueChange={(next) => {
                                if (next !== null) setEngine(next);
                            }}
                        >
                            <SelectTrigger aria-label="Search engine">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {ENGINE_ITEMS.map((item) => (
                                    <SelectItem
                                        key={item.value}
                                        value={item.value}
                                    >
                                        {item.label}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        <Switch
                            aria-label="Enable auto sync"
                            checked={autoSync}
                            onCheckedChange={(next) => setAutoSync(next)}
                        />
                        <Checkbox
                            aria-label="Pin to home"
                            checked={pinned}
                            onCheckedChange={(next) => setPinned(next === true)}
                        />
                        <RadioGroup
                            aria-label="Theme mode"
                            value={theme}
                            onValueChange={(next) => {
                                if (typeof next === "string") setTheme(next);
                            }}
                        >
                            <RadioGroupItem value="light">
                                Light
                            </RadioGroupItem>
                            <RadioGroupItem value="dark">
                                Dark
                            </RadioGroupItem>
                        </RadioGroup>
                        <Tabs
                            value={tab}
                            onValueChange={(next) => {
                                if (typeof next === "string") setTab(next);
                            }}
                        >
                            <TabsList aria-label="Settings sections">
                                <TabsTrigger value="general">
                                    General
                                </TabsTrigger>
                                <TabsTrigger value="advanced">
                                    Advanced
                                </TabsTrigger>
                            </TabsList>
                            <TabsContent value="general">
                                General content
                            </TabsContent>
                            <TabsContent value="advanced">
                                Advanced content
                            </TabsContent>
                        </Tabs>
                        <Slider
                            aria-label="Glass opacity"
                            min={0}
                            max={100}
                            step={5}
                            value={opacity}
                            onValueChange={(next) => {
                                setOpacity(
                                    Array.isArray(next) ? next[0] : next,
                                );
                            }}
                        />
                        <Dialog>
                            <DialogTrigger
                                render={
                                    <Button variant="outline">
                                        Open details dialog
                                    </Button>
                                }
                            />
                            <DialogContent>
                                <DialogTitle>Workspace details</DialogTitle>
                                <DialogDescription>
                                    Summary of workspace configuration.
                                </DialogDescription>
                            </DialogContent>
                        </Dialog>
                        <Popover>
                            <PopoverTrigger
                                render={
                                    <Button variant="outline">
                                        Open quick info
                                    </Button>
                                }
                            />
                            <PopoverContent>Quick info body</PopoverContent>
                        </Popover>
                        <DropdownMenu>
                            <DropdownMenuTrigger
                                render={
                                    <Button variant="outline">
                                        Open workspace menu
                                    </Button>
                                }
                            />
                            <DropdownMenuContent aria-label="Workspace actions">
                                <DropdownMenuItem
                                    onClick={() => {
                                        latestState.menuActionCount += 1;
                                    }}
                                >
                                    Refresh index
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                        <AlertDialog
                            open={deleteOpen}
                            onOpenChange={setDeleteOpen}
                        >
                            <AlertDialogTrigger
                                render={
                                    <Button variant="destructive">
                                        Remove workspace
                                    </Button>
                                }
                            />
                            <AlertDialogContent>
                                <AlertDialogHeader>
                                    <AlertDialogTitle>
                                        Delete workspace?
                                    </AlertDialogTitle>
                                    <AlertDialogDescription>
                                        This permanently deletes all workspace
                                        items.
                                    </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                    <AlertDialogCancel>
                                        Keep workspace
                                    </AlertDialogCancel>
                                    <AlertDialogAction
                                        data-agent-confirm="永久删除工作区及其全部数据"
                                        onClick={() => {
                                            latestState.deleteCount += 1;
                                            setDeleteOpen(false);
                                        }}
                                    >
                                        Delete forever
                                    </AlertDialogAction>
                                </AlertDialogFooter>
                            </AlertDialogContent>
                        </AlertDialog>
                    </main>
                </EscapeLayerProvider>
            );
        };

        const host = env.document.createElement("div");
        env.document.body.appendChild(host);
        const root = createRoot(host);

        await act(async () => {
            root.render(React.createElement(AgentReadyHarness));
            await flushMicrotasks();
        });

        await t.step(
            "snapshot names every component and redacts SecretInput even when visible",
            () => {
                const components = agent
                    .snapshot()
                    .filter(
                        (entry) =>
                            !entry.offPage &&
                            entry.component !== "more" &&
                            entry.component !== "closed",
                    );
                for (const entry of components) {
                    assertExists(
                        entry.label,
                        `${entry.component} ${entry.ref} has no label`,
                    );
                    assertEquals(
                        entry.label.trim().length > 0,
                        true,
                        `${entry.component} ${entry.ref} has blank label`,
                    );
                }
                const labels = components.map((entry) => entry.label);
                for (
                    const expected of [
                        "Workspace title",
                        "Workspace notes",
                        "Provider API key",
                        "Search engine",
                        "Enable auto sync",
                        "Pin to home",
                        "Theme mode",
                        "Settings sections",
                        "Glass opacity",
                        "Open details dialog",
                        "Open quick info",
                        "Open workspace menu",
                        "Remove workspace",
                    ]
                ) {
                    assertEquals(
                        labels.includes(expected),
                        true,
                        `Expected "${expected}" in snapshot labels: ${
                            JSON.stringify(labels)
                        }`,
                    );
                }

                const serialized = JSON.stringify(components);
                assertEquals(
                    serialized.includes("sk-secret-initial"),
                    false,
                    "SecretInput value must not be leaked in snapshot even when visible",
                );
            },
        );

        await t.step(
            "act drives Input, Textarea, Select, Switch, Checkbox, RadioGroup, Tabs, Slider, and overlays",
            async () => {
                const result = await runWithoutActBatching(() =>
                    agent.act({
                        steps: [
                            {
                                ref: "Workspace title",
                                action: "setValue",
                                args: ["Atlas"],
                            },
                            {
                                ref: "Workspace notes",
                                action: "setValue",
                                args: ["Migrated to ui-sdk"],
                            },
                            {
                                ref: "Search engine",
                                action: "setValue",
                                args: ["Google"],
                            },
                            {
                                ref: "Enable auto sync",
                                action: "setChecked",
                                args: [true],
                            },
                            {
                                ref: "Pin to home",
                                action: "setChecked",
                                args: [true],
                            },
                            {
                                ref: "Theme mode",
                                action: "setValue",
                                args: ["Dark"],
                            },
                            {
                                ref: "Settings sections",
                                action: "setValue",
                                args: ["Advanced"],
                            },
                            {
                                ref: "Glass opacity",
                                action: "setValue",
                                args: [80],
                            },
                            {
                                ref: "Open workspace menu",
                                action: "press",
                                args: ["Refresh index"],
                            },
                        ],
                    })
                );
                await flushMicrotasks();

                assertEquals(result.ok, true, result.error?.message);
                assertEquals(latestState.title, "Atlas");
                assertEquals(latestState.notes, "Migrated to ui-sdk");
                assertEquals(latestState.engine, "google");
                assertEquals(latestState.autoSync, true);
                assertEquals(latestState.pinned, true);
                assertEquals(latestState.theme, "dark");
                assertEquals(latestState.tab, "advanced");
                assertEquals(latestState.opacity, 80);
                assertEquals(latestState.menuActionCount, 1);

                const titleInput = host.querySelector<HTMLInputElement>(
                    'input[aria-label="Workspace title"]',
                );
                assertEquals(titleInput?.value, "Atlas");

                const overlayResult = await runWithoutActBatching(() =>
                    agent.act({
                        steps: [
                            { ref: "Open quick info", action: "open" },
                            { ref: "Open details dialog", action: "open" },
                        ],
                    })
                );
                await flushMicrotasks();
                assertEquals(
                    overlayResult.ok,
                    true,
                    overlayResult.error?.message,
                );
                assertEquals(
                    env.document.body.textContent?.includes(
                        "Workspace details",
                    ),
                    true,
                );

                const closeOverlay = await runWithoutActBatching(() =>
                    agent.act({
                        steps: [{ ref: "Workspace details", action: "close" }],
                    })
                );
                await flushMicrotasks();
                assertEquals(
                    closeOverlay.ok,
                    true,
                    closeOverlay.error?.message,
                );
            },
        );

        await t.step(
            "AlertDialog with data-agent-confirm blocks when refused and executes when approved",
            async () => {
                const removeSteps = {
                    steps: [
                        {
                            ref: "Remove workspace",
                            action: "press",
                            args: ["Delete forever"],
                        },
                    ],
                };

                approveConfirm = false;
                const refused = await runWithoutActBatching(() =>
                    agent.act(removeSteps)
                );
                await flushMicrotasks();
                assertEquals(refused.ok, false);
                assertEquals(
                    seenConfirmMessage,
                    "永久删除工作区及其全部数据",
                );
                assertEquals(latestState.deleteCount, 0);
                assertEquals(
                    env.document.querySelector('[role="alertdialog"]'),
                    null,
                );

                approveConfirm = true;
                const approved = await runWithoutActBatching(() =>
                    agent.act(removeSteps)
                );
                await flushMicrotasks();
                assertEquals(approved.ok, true, approved.error?.message);
                assertEquals(latestState.deleteCount, 1);
            },
        );

        await act(async () => {
            root.unmount();
            await flushMicrotasks();
        });
    } finally {
        env.restore();
    }
});
