import { readFile } from "node:fs/promises";
import { test } from "vitest";
import { assert, assertEquals, assertMatch } from "@std/assert";

const CSS_PATH = new URL("./ask-workspace.css", import.meta.url);

test("ask-workspace.css: @container ask-composer (max-width: 559px) overrides base inline-tools and model-trigger", async () => {
    const css = await readFile(CSS_PATH, "utf8");

    const baseInlineToolsIndex = css.indexOf(".ask-composer__inline-tools {");
    const baseModelTriggerIndex = css.indexOf(
        ".ask-composer-surface .model-trigger {",
    );
    const narrowContainerIndex = css.indexOf(
        "@container ask-composer (max-width: 559px) {",
    );
    const wideContainerIndex = css.indexOf(
        "@container ask-composer (min-width: 560px) {",
    );

    assert(baseInlineToolsIndex !== -1, "Missing base .ask-composer__inline-tools rule");
    assert(baseModelTriggerIndex !== -1, "Missing base .ask-composer-surface .model-trigger rule");
    assert(narrowContainerIndex !== -1, "Missing @container ask-composer (max-width: 559px)");
    assert(wideContainerIndex !== -1, "Missing @container ask-composer (min-width: 560px)");

    assert(
        baseInlineToolsIndex < narrowContainerIndex,
        "Base .ask-composer__inline-tools must appear before @container ask-composer (max-width: 559px)",
    );
    assert(
        baseModelTriggerIndex < narrowContainerIndex,
        "Base .ask-composer-surface .model-trigger must appear before @container ask-composer (max-width: 559px)",
    );
    assert(
        baseModelTriggerIndex < wideContainerIndex,
        "Base .ask-composer-surface .model-trigger must appear before @container ask-composer (min-width: 560px)",
    );

    const narrowEnd = css.indexOf("\n}", narrowContainerIndex);
    assert(narrowEnd !== -1);
    const narrowBlock = css.slice(narrowContainerIndex, narrowEnd + 2);
    assertMatch(
        narrowBlock,
        /\.ask-composer__inline-tools[\s\S]*?display:\s*none;/,
    );
    assertMatch(
        narrowBlock,
        /\.ask-composer-surface\s+\.model-trigger\s*\{[^}]*padding-inline:\s*6px\s+4px;/,
    );
});

test("ask workspace: the header keeps its own row and never fades the first reading line", async () => {
    const css = await readFile(CSS_PATH, "utf8");
    assertMatch(css, /\.ask-header\s*\{\s*position:\s*relative;[^}]*flex-shrink:\s*0;/);
    assertEquals(/\.ask-header\s*\{[^{}]*position:\s*absolute;/.test(css), false);
    assertEquals(css.includes(".ask-thread:has(.ask-thread__viewport)::before"), false);
    assertMatch(css, /\.ask-user-msg-container\s*\{[^}]*padding-top:\s*var\(--space-2\);/);
});

test("ask workspace: search takes the full row in narrow hosts and sidebar-constrained panes", async () => {
    const css = await readFile(CSS_PATH, "utf8");
    assertMatch(css, /\.ask-page-shell\[data-host-narrow="true"\]\s+\.ask-header\[data-search-open="true"\]\s+\.ask-header__right > :not\(\.ask-inline-search\)\s*\{\s*display: none;/);
    assertMatch(css, /@container ask-workspace \(width < 640px\)\s*\{\s*\.ask-header\s*\{[^}]*\[data-search-open="true"\] \.ask-header__right > :not\(\.ask-inline-search\)\s*\{\s*display: none;/);
});

test("ask composer popovers: anchor to composer container, prevent horizontal overflow, and stack reasoning selector cleanly", async () => {
    const askCss = await readFile(CSS_PATH, "utf8");
    const mentionCss = await readFile(
        new URL("./note-mention-picker.css", import.meta.url), "utf8");
    const composerTsx = await readFile(
        new URL("./SearcherComposer.tsx", import.meta.url), "utf8");
    const mentionTsx = await readFile(
        new URL("./NoteMentionPicker.tsx", import.meta.url), "utf8");

    // Settings panel prevents horizontal overflow and tracks --anchor-width with 240px floor
    const panelStart = askCss.indexOf(
        '[data-slot="popover-content"].ask-composer__settings-panel {',
    );
    assert(panelStart !== -1, "Missing settings panel CSS rule");
    const panelEnd = askCss.indexOf("\n}", panelStart);
    const panelBlock = askCss.slice(panelStart, panelEnd + 2);
    assertMatch(panelBlock, /overflow-x:\s*hidden;/);
    assert(
        panelBlock.includes("max(240px, var(--anchor-width, 320px))"),
        "Settings panel must clamp --anchor-width with a 240px floor",
    );

    // .ask-composer__section must stack vertically with top padding
    const sectionStart = askCss.indexOf(".ask-composer__section {");
    assert(sectionStart !== -1, "Missing .ask-composer__section rule");
    const sectionEnd = askCss.indexOf("\n}", sectionStart);
    const sectionBlock = askCss.slice(sectionStart, sectionEnd + 2);
    assertMatch(sectionBlock, /flex-direction:\s*column;/);
    assertMatch(sectionBlock, /padding-top:\s*var\(--space-3\);/);

    // Segmented reasoning group must override min-width: 44px with higher specificity
    assertMatch(
        askCss,
        /\[data-slot="radio-group"\]\[data-variant="segmented"\]\.ask-composer__reasoning-group\s*\{[\s\S]*?display:\s*grid;[\s\S]*?width:\s*100%;[\s\S]*?min-width:\s*0;[\s\S]*?& \.radio-item\s*\{[\s\S]*?min-width:\s*0;/,
    );

    // The portaled panel must fit the SDK collision boundary without a viewport breakpoint.
    assertMatch(panelBlock, /width:[^;]*var\(--available-width,/);
    assertMatch(panelBlock, /max-height:[^;]*var\(--available-height,/);
    assert(
        mentionCss.includes("max(240px, var(--anchor-width, 320px))"),
        "Note mention popover must clamp --anchor-width with a 240px floor",
    );
    assertMatch(
        mentionCss,
        /@media\s*\(max-width:\s*520px\)\s*\{[\s\S]*?\.note-mention-popover\s*\{[^}]*max\(240px,\s*var\(--anchor-width,\s*320px\)\)/,
    );

    // Both PopoverContents pass anchor + collisionPadding={12}
    assertMatch(
        composerTsx,
        /anchor=\{composerAnchorEl\s*\?\?\s*undefined\}/,
    );
    assertMatch(
        composerTsx,
        /popoverAnchor=\{composerAnchorEl\}/,
    );
    assertMatch(
        composerTsx,
        /collisionPadding=\{12\}/,
    );
    assertMatch(
        mentionTsx,
        /anchor=\{popoverAnchor\s*\?\?\s*undefined\}/,
    );
    assertMatch(
        mentionTsx,
        /collisionPadding=\{12\}/,
    );
});
