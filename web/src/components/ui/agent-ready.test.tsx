import { assertEquals, assertExists } from "@std/assert";
import { useState } from "react";
import { test } from "vitest";
import { flush } from "../../testing/react.ts";
import { withUi } from "./test-helpers.ts";

async function runStep(
    name: string,
    fn: () => Promise<void> | void,
): Promise<void> {
    try {
        await fn();
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        throw new Error(`[step: ${name}] ${msg}`, { cause: error });
    }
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

const ENGINE_ITEMS = [
    { value: "bing", label: "Bing" },
    { value: "google", label: "Google" },
    { value: "duckduckgo", label: "DuckDuckGo" },
];

test("Phase 5 agent-ready: snapshot labels, act across migrated controls, secret redaction, and confirm gate", () =>
    withUi(async ({ document, host, render, query }, ui) => {
        const [{ createAgent }, { SecretInput }] = await Promise.all([
            import("@ui-sdk/react/agent"),
            import("../searcher/SecretInput.tsx"),
        ]);

        let approveConfirm = false;
        let seenConfirmMessage: string | undefined;
        const agent = createAgent({
            allow: (step) => {
                if (!step.confirm) return true;
                seenConfirmMessage = step.confirm;
                return approveConfirm;
            },
        });
        const runAct = async (
            steps: Parameters<typeof agent.act>[0]["steps"],
        ) => {
            const res = await runWithoutActBatching(() => agent.act({ steps }));
            await flush();
            return res;
        };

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
                <ui.EscapeLayerProvider>
                    <main>
                        <ui.Input
                            aria-label="Workspace title"
                            placeholder="Enter title"
                            value={title}
                            onValueChange={setTitle}
                        />
                        <ui.Textarea
                            aria-label="Workspace notes"
                            placeholder="Enter notes"
                            value={notes}
                            onValueChange={setNotes}
                        />
                        <SecretInput
                            aria-label="Provider API key"
                            placeholder="Enter API key"
                            defaultVisible
                            value={apiKey}
                            onValueChange={setApiKey}
                        />
                        <ui.Select
                            items={ENGINE_ITEMS}
                            value={engine}
                            onValueChange={(next) => {
                                if (next !== null) setEngine(next);
                            }}
                        >
                            <ui.SelectTrigger aria-label="Search engine">
                                <ui.SelectValue />
                            </ui.SelectTrigger>
                            <ui.SelectContent>
                                {ENGINE_ITEMS.map((item) => (
                                    <ui.SelectItem
                                        key={item.value}
                                        value={item.value}
                                    >
                                        {item.label}
                                    </ui.SelectItem>
                                ))}
                            </ui.SelectContent>
                        </ui.Select>
                        <ui.Switch
                            aria-label="Enable auto sync"
                            checked={autoSync}
                            onCheckedChange={setAutoSync}
                        />
                        <ui.Checkbox
                            aria-label="Pin to home"
                            checked={pinned}
                            onCheckedChange={(next) => setPinned(next === true)}
                        />
                        <ui.RadioGroup
                            aria-label="Theme mode"
                            value={theme}
                            onValueChange={(next) => {
                                if (typeof next === "string") setTheme(next);
                            }}
                        >
                            <ui.RadioGroupItem value="light">
                                Light
                            </ui.RadioGroupItem>
                            <ui.RadioGroupItem value="dark">
                                Dark
                            </ui.RadioGroupItem>
                        </ui.RadioGroup>
                        <ui.Tabs
                            value={tab}
                            onValueChange={(next) => {
                                if (typeof next === "string") setTab(next);
                            }}
                        >
                            <ui.TabsList aria-label="Settings sections">
                                <ui.TabsTrigger value="general">
                                    General
                                </ui.TabsTrigger>
                                <ui.TabsTrigger value="advanced">
                                    Advanced
                                </ui.TabsTrigger>
                            </ui.TabsList>
                            <ui.TabsContent value="general">
                                General content
                            </ui.TabsContent>
                            <ui.TabsContent value="advanced">
                                Advanced content
                            </ui.TabsContent>
                        </ui.Tabs>
                        <ui.Slider
                            aria-label="Glass opacity"
                            min={0}
                            max={100}
                            step={5}
                            value={opacity}
                            onValueChange={(next) =>
                                setOpacity(
                                    Array.isArray(next) ? next[0] : next,
                                )}
                        />
                        <ui.Dialog>
                            <ui.DialogTrigger
                                render={
                                    <ui.Button variant="outline">
                                        Open details dialog
                                    </ui.Button>
                                }
                            />
                            <ui.DialogContent>
                                <ui.DialogTitle>
                                    Workspace details
                                </ui.DialogTitle>
                                <ui.DialogDescription>
                                    Summary of workspace configuration.
                                </ui.DialogDescription>
                            </ui.DialogContent>
                        </ui.Dialog>
                        <ui.Popover>
                            <ui.PopoverTrigger
                                render={
                                    <ui.Button variant="outline">
                                        Open quick info
                                    </ui.Button>
                                }
                            />
                            <ui.PopoverContent>
                                Quick info body
                            </ui.PopoverContent>
                        </ui.Popover>
                        <ui.DropdownMenu>
                            <ui.DropdownMenuTrigger
                                render={
                                    <ui.Button variant="outline">
                                        Open workspace menu
                                    </ui.Button>
                                }
                            />
                            <ui.DropdownMenuContent aria-label="Workspace actions">
                                <ui.DropdownMenuItem
                                    onClick={() => {
                                        latestState.menuActionCount += 1;
                                    }}
                                >
                                    Refresh index
                                </ui.DropdownMenuItem>
                            </ui.DropdownMenuContent>
                        </ui.DropdownMenu>
                        <ui.AlertDialog
                            open={deleteOpen}
                            onOpenChange={setDeleteOpen}
                        >
                            <ui.AlertDialogTrigger
                                render={
                                    <ui.Button variant="destructive">
                                        Remove workspace
                                    </ui.Button>
                                }
                            />
                            <ui.AlertDialogContent>
                                <ui.AlertDialogHeader>
                                    <ui.AlertDialogTitle>
                                        Delete workspace?
                                    </ui.AlertDialogTitle>
                                    <ui.AlertDialogDescription>
                                        This permanently deletes all workspace
                                        items.
                                    </ui.AlertDialogDescription>
                                </ui.AlertDialogHeader>
                                <ui.AlertDialogFooter>
                                    <ui.AlertDialogCancel>
                                        Keep workspace
                                    </ui.AlertDialogCancel>
                                    <ui.AlertDialogAction
                                        data-agent-confirm="永久删除工作区及其全部数据"
                                        onClick={() => {
                                            latestState.deleteCount += 1;
                                            setDeleteOpen(false);
                                        }}
                                    >
                                        Delete forever
                                    </ui.AlertDialogAction>
                                </ui.AlertDialogFooter>
                            </ui.AlertDialogContent>
                        </ui.AlertDialog>
                    </main>
                </ui.EscapeLayerProvider>
            );
        };

        await render(<AgentReadyHarness />);

        await runStep(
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
                assertEquals(
                    JSON.stringify(components).includes("sk-secret-initial"),
                    false,
                    "SecretInput value must not be leaked in snapshot even when visible",
                );
            },
        );

        await runStep(
            "act drives Input, Textarea, Select, Switch, Checkbox, RadioGroup, Tabs, Slider, and overlays",
            async () => {
                const result = await runAct([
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
                    { ref: "Pin to home", action: "setChecked", args: [true] },
                    { ref: "Theme mode", action: "setValue", args: ["Dark"] },
                    {
                        ref: "Settings sections",
                        action: "setValue",
                        args: ["Advanced"],
                    },
                    { ref: "Glass opacity", action: "setValue", args: [80] },
                    {
                        ref: "Open workspace menu",
                        action: "press",
                        args: ["Refresh index"],
                    },
                ]);

                assertEquals(result.ok, true, result.error?.message);
                assertEquals(latestState, {
                    title: "Atlas",
                    notes: "Migrated to ui-sdk",
                    apiKey: "sk-secret-initial",
                    engine: "google",
                    autoSync: true,
                    pinned: true,
                    theme: "dark",
                    tab: "advanced",
                    opacity: 80,
                    menuActionCount: 1,
                    deleteCount: 0,
                });
                assertEquals(
                    query<HTMLInputElement>(
                        'input[aria-label="Workspace title"]',
                        host,
                    )?.value,
                    "Atlas",
                );

                const overlayResult = await runAct([
                    { ref: "Open quick info", action: "open" },
                    { ref: "Open details dialog", action: "open" },
                ]);
                assertEquals(
                    overlayResult.ok,
                    true,
                    overlayResult.error?.message,
                );
                assertEquals(
                    document.body.textContent?.includes("Workspace details"),
                    true,
                );

                const closeOverlay = await runAct([
                    { ref: "Workspace details", action: "close" },
                ]);
                assertEquals(
                    closeOverlay.ok,
                    true,
                    closeOverlay.error?.message,
                );
            },
        );

        await runStep(
            "AlertDialog with data-agent-confirm blocks when refused and executes when approved",
            async () => {
                const removeSteps = [
                    {
                        ref: "Remove workspace",
                        action: "press" as const,
                        args: ["Delete forever"],
                    },
                ];

                approveConfirm = false;
                const refused = await runAct(removeSteps);
                assertEquals(refused.ok, false);
                assertEquals(seenConfirmMessage, "永久删除工作区及其全部数据");
                assertEquals(latestState.deleteCount, 0);
                assertEquals(query('[role="alertdialog"]'), null);

                approveConfirm = true;
                const approved = await runAct(removeSteps);
                assertEquals(approved.ok, true, approved.error?.message);
                assertEquals(latestState.deleteCount, 1);
            },
        );
    }));
