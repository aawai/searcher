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

test("ask-workspace.css: @media (pointer: coarse) does not inflate specificity of composer icon buttons over max-width: 520px", async () => {
    const css = await readFile(CSS_PATH, "utf8");

    const coarseStart = css.indexOf("@media (pointer: coarse) {");
    assert(coarseStart !== -1, "Missing @media (pointer: coarse)");
    const coarseEnd = css.indexOf("\n@media ", coarseStart + 1);
    const coarseBlock = css.slice(
        coarseStart,
        coarseEnd === -1 ? css.length : coarseEnd,
    );

    // Find the :is(...) rule block containing .ask-composer__icon-btn
    const iconBtnIndex = coarseBlock.indexOf(".ask-composer__icon-btn");
    assert(iconBtnIndex !== -1, "Missing .ask-composer__icon-btn in pointer: coarse");
    const ruleStart = coarseBlock.lastIndexOf(":is(", iconBtnIndex - 60);
    const ruleEnd = coarseBlock.indexOf("{", iconBtnIndex);
    assert(ruleStart !== -1 && ruleEnd !== -1);
    const selectorList = coarseBlock.slice(ruleStart, ruleEnd);

    assertEquals(
        selectorList.includes(".ask-header__drawer-toggle"),
        false,
        "Must not bundle .ask-header [data-slot=\"button\"].ask-header__drawer-toggle inside composer button :is(...) list",
    );
    assert(
        coarseBlock.includes(
            '.ask-header [data-slot="button"].ask-header__drawer-toggle',
        ),
        "Drawer toggle must remain sized to --control-height with --touch-hit-size hit area in pointer: coarse",
    );
});

test("ask-workspace.css: thread top fade gradient is scoped to desktop floating header and user message has base top padding", async () => {
    const css = await readFile(CSS_PATH, "utf8");

    const desktopMediaIndex = css.indexOf("@media (min-width: 768px) {");
    assert(desktopMediaIndex !== -1, "Missing @media (min-width: 768px)");

    // Top-level dock gradient must stay outside desktop media query
    const dockGradientIndex = css.indexOf(".ask-thread__dock-gradient {");
    assert(
        dockGradientIndex !== -1 && dockGradientIndex < desktopMediaIndex,
        ".ask-thread__dock-gradient must remain defined at top level",
    );

    // Top fade ::before must NOT exist globally before @media (min-width: 768px)
    const topFadeSelector = ".ask-thread:has(.ask-thread__viewport)::before";
    const firstTopFadeIndex = css.indexOf(topFadeSelector);
    assert(firstTopFadeIndex !== -1, "Missing thread top fade rule");
    assert(
        firstTopFadeIndex > desktopMediaIndex,
        "Thread top fade ::before must only appear inside @media (min-width: 768px) for the floating desktop header",
    );
    const desktopSection = css.slice(desktopMediaIndex);
    assert(
        desktopSection.includes(
            ".ask-page-shell:not([data-host-narrow=\"true\"])",
        ),
        "Desktop floating header scope must exclude narrow hosts",
    );

    // Base .ask-user-msg-container must carry padding-top: var(--space-2)
    const baseUserMsgIndex = css.indexOf(".ask-user-msg-container {");
    assert(baseUserMsgIndex !== -1 && baseUserMsgIndex < desktopMediaIndex);
    const baseUserMsgEnd = css.indexOf("\n}", baseUserMsgIndex);
    assert(baseUserMsgEnd !== -1);
    const baseUserMsgBlock = css.slice(baseUserMsgIndex, baseUserMsgEnd + 2);
    assertMatch(
        baseUserMsgBlock,
        /padding-top:\s*var\(--space-2\);/,
    );
});

test("ask-workspace.css: desktop data-search-open does not resurrect hidden header buttons and hides siblings only on narrow/mobile", async () => {
    const css = await readFile(CSS_PATH, "utf8");

    const desktopMediaIndex = css.indexOf("@media (min-width: 768px) {");
    const mobileMediaIndex = css.indexOf("@media (max-width: 767px) {");
    assert(desktopMediaIndex !== -1 && mobileMediaIndex !== -1);

    const desktopSection = css.slice(desktopMediaIndex);
    assertEquals(
        desktopSection.includes("> :not(.ask-inline-search)"),
        false,
        "Desktop floating header must not force display: inline-flex on hidden sibling buttons",
    );

    const beforeDesktop = css.slice(0, desktopMediaIndex);
    assertMatch(
        beforeDesktop,
        /\.ask-page-shell\[data-host-narrow="true"\]\s+\.ask-header\[data-search-open="true"\]\s+\.ask-header__right\s*>\s*:not\(\.ask-inline-search\)\s*\{[^}]*display:\s*none;/,
    );

    const mobileSection = css.slice(mobileMediaIndex, desktopMediaIndex);
    assertMatch(
        mobileSection,
        /&\[data-search-open="true"\]\s+\.ask-header__right\s*>\s*:not\(\.ask-inline-search\)\s*\{[^}]*display:\s*none;/,
    );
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

    // Mobile settings panel and mention popover track anchor width with 240px floor
    const narrowStart = askCss.indexOf("@media (max-width: 520px) {");
    assert(narrowStart !== -1);
    const narrowAskBlock = askCss.slice(narrowStart);
    assertMatch(
        narrowAskBlock,
        /\[data-slot="popover-content"\]\.ask-composer__settings-panel\s*\{[^}]*max\(240px,\s*var\(--anchor-width,\s*320px\)\)/,
    );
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
