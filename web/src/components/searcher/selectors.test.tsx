import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { withMounted } from "../../testing/react.ts";

// @ui-sdk/core evaluates `isBrowser` at module load time, so UI modules must be
// imported after `withMounted` installs the DOM globals.
async function loadSelectors() {
    const [escape, textarea, botanical, conflict, engine, model] = await Promise
        .all([
            import("../ui/escape-layer-stack.tsx"),
            import("../ui/textarea.tsx"),
            import("./BotanicalSceneChoices.tsx"),
            import("./ConflictDialog.tsx"),
            import("./EngineSelector.tsx"),
            import("./ModelSelector.tsx"),
        ]);
    return {
        ...escape,
        ...textarea,
        ...botanical,
        ...conflict,
        ...engine,
        ...model,
    };
}

test("ConflictDialog: side-by-side panels, collapsed manual merge by default, and primary copy CTA", () =>
    withMounted(async ({ document, render, actFlush, mustQuery }) => {
        const { ConflictDialog, EscapeLayerProvider, Textarea } =
            await loadSelectors();

        await render(
            <EscapeLayerProvider>
                <ConflictDialog
                    open
                    serverVersion={{
                        title: "云端",
                        body: "server",
                        version: 2,
                    }}
                    localTitle="本地"
                    localBody="local"
                    onResolve={async () => {}}
                    onDismiss={() => {}}
                    mergeContent={
                        <Textarea
                            id="conflict-merge-input"
                            placeholder="编辑合并后的正文"
                            value="local"
                            onChange={() => {}}
                        />
                    }
                    onMerge={async () => {}}
                />
            </EscapeLayerProvider>,
            20,
        );

        const footerButtons = Array.from(
            document.querySelectorAll(".conflict-actions button"),
        ).map((el) => el.textContent?.trim());
        assertEquals(footerButtons, [
            "暂不处理",
            "用云端版本",
            "用本地修改",
            "另存副本",
        ]);
        assertEquals(document.body.textContent?.includes("复制草稿"), false);

        // Both comparison panels are mounted for wide-screen side-by-side view.
        assertEquals(
            document.querySelectorAll(".conflict-compare-grid .conflict-panel")
                .length,
            2,
        );
        assertEquals(
            document.querySelectorAll(
                ".conflict-compare-grid .conflict-panel[hidden]",
            ).length,
            0,
        );
        assertEquals(document.querySelector('[role="tablist"]'), null);

        // Manual merge area is collapsed by default and opens on click.
        assertEquals(
            document.body.textContent?.includes("保存合并"),
            false,
        );
        const mergeToggle = mustQuery<HTMLButtonElement>(
            ".conflict-merge-toggle",
        );
        assertEquals(mergeToggle.getAttribute("aria-expanded"), "false");
        await actFlush(() => mergeToggle.click());
        assertEquals(mergeToggle.getAttribute("aria-expanded"), "true");
        assertEquals(
            document.body.textContent?.includes("保存合并"),
            true,
        );
    }));

test("ModelSelector: marks the selected model with radio menuitem state when opened", () =>
    withMounted(async ({ document, render, actFlush, mustQuery }) => {
        const { EscapeLayerProvider, ModelSelector } = await loadSelectors();

        await render(
            <EscapeLayerProvider>
                <ModelSelector
                    models={[
                        {
                            id: "m1",
                            label: "Model One",
                            provider: "Provider A",
                        },
                        {
                            id: "m2",
                            label: "Model Two",
                            provider: "Provider B",
                        },
                    ]}
                    selected="m2"
                    onChange={() => {}}
                />
            </EscapeLayerProvider>,
        );

        const trigger = mustQuery<HTMLButtonElement>(".model-trigger");
        await actFlush(() => trigger.click(), 20);

        const radioItems = Array.from(
            document.querySelectorAll('[role="menuitemradio"]'),
        );
        assertEquals(radioItems.length, 2);
        assertEquals(radioItems[0].getAttribute("aria-checked"), "false");
        assertEquals(radioItems[1].getAttribute("aria-checked"), "true");
    }));

test("EngineSelector: differentiates reachability failure beyond color and exposes tooltip metadata", () =>
    withMounted(async ({ render, actFlush, mustQuery }) => {
        const { EngineSelector, EscapeLayerProvider } = await loadSelectors();

        await render(
            <EscapeLayerProvider>
                <EngineSelector
                    engine="bing"
                    onEngineChange={() => {}}
                    reachability={{
                        google: {
                            ok: false,
                            checkedAt: 1700000000000,
                            latency: 500,
                        },
                        bing: {
                            ok: true,
                            checkedAt: 1700000000000,
                            latency: 42,
                        },
                    }}
                />
            </EscapeLayerProvider>,
        );

        const trigger = mustQuery<HTMLButtonElement>(".search-engine");
        assertEquals(trigger.getAttribute("data-menu-open"), null);
        await actFlush(() => trigger.click(), 20);
        assertEquals(trigger.getAttribute("data-menu-open"), "true");

        // Failed status uses a distinct non-dot error indicator (svg icon), while online keeps status-dot.
        const failedIndicator = mustQuery(".engine-status--failed");
        mustQuery(".engine-status--online .status-dot.online");
        assertEquals(failedIndicator.querySelector("svg") !== null, true);
    }));

test("BotanicalSceneChoices: renders 6 specimen SVG tiles, reflects selection, and notifies hover preview", () =>
    withMounted(async ({ document, render, actFlush, mustQuery }) => {
        const { BotanicalSceneChoices } = await loadSelectors();
        const selectedCalls: string[] = [];
        const previewCalls: Array<string | null> = [];

        await render(
            <BotanicalSceneChoices
                value="maple"
                onValueChange={(next) => selectedCalls.push(next)}
                onPreviewSpecies={(sp) => previewCalls.push(sp)}
                testId="botanical-choices-test"
                itemTestIdPrefix="botanical-tile"
            />,
        );

        const tiles = Array.from(
            document.querySelectorAll(".botanical-choice"),
        );
        assertEquals(tiles.length, 6);
        assertEquals(
            tiles.every(
                (t) => t.querySelector("svg.botanical-choice-glyph") !== null,
            ),
            true,
        );
        const captions = tiles.map((t) =>
            t.querySelector(".botanical-choice-caption")?.textContent?.trim()
        );
        assertEquals(captions, [
            "每日",
            "银杏",
            "红枫",
            "尤加利",
            "寒梅",
            "蕨类",
        ]);

        const mapleTile = mustQuery('[data-testid="botanical-tile-maple"]');
        const plumTile = mustQuery('[data-testid="botanical-tile-plum"]');
        assertEquals(mapleTile.hasAttribute("data-checked"), true);
        assertEquals(plumTile.hasAttribute("data-checked"), false);

        await actFlush(() => {
            plumTile.dispatchEvent(
                new MouseEvent("mouseover", { bubbles: true }),
            );
            plumTile.click();
            plumTile.dispatchEvent(
                new MouseEvent("mouseout", { bubbles: true }),
            );
        });

        assertEquals(selectedCalls, ["plum"]);
        assertEquals(previewCalls.includes("plum"), true);
    }));
