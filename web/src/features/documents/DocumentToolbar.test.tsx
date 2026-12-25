import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { withMounted } from "../../testing/react.ts";
import { DocumentToolbar } from "./DocumentToolbar.tsx";

const noopProps = {
    onCommand: () => {},
    onInsertPageBreak: () => {},
    onUploadImage: () => {},
};

test("DocumentToolbar: places group dividers between groups, never inside a group", () =>
    withMounted(async ({ host, render }) => {
        await render(<DocumentToolbar {...noopProps} />);

        assertEquals(
            host.querySelectorAll(".document-editor-toolbar-group").length,
            6,
        );
        assertEquals(
            host.querySelectorAll(
                ".document-editor-toolbar-group .document-editor-toolbar-divider",
            ).length,
            0,
        );
        assertEquals(
            host.querySelectorAll(
                ".document-editor-toolbar > .document-editor-toolbar-divider",
            ).length,
            5,
        );
    }));

test("DocumentToolbar: active command buttons use ghost variant with aria-pressed instead of subtle outline", () =>
    withMounted(async ({ host, render, mustQuery }) => {
        await render(
            <DocumentToolbar
                {...noopProps}
                activeCommands={{ bold: true, italic: false }}
            />,
        );

        const boldBtn = mustQuery<HTMLButtonElement>(
            'button[aria-label="粗体"]',
            host,
        );
        assertEquals(boldBtn.getAttribute("aria-pressed"), "true");
        assertEquals(boldBtn.classList.contains("button--ghost"), true);
        assertEquals(boldBtn.classList.contains("button--subtle"), false);
    }));

test("DocumentToolbar: renders attachment upload button when handler provided without adding extra group dividers", () =>
    withMounted(async ({ host, render, mustQuery }) => {
        let clicked = 0;
        await render(
            <DocumentToolbar
                {...noopProps}
                onUploadAttachment={() => {
                    clicked++;
                }}
            />,
        );

        assertEquals(
            host.querySelectorAll(".document-editor-toolbar-group").length,
            6,
        );
        const btn = mustQuery<HTMLButtonElement>(
            'button[data-notes-action="upload-attachment"]',
            host,
        );
        btn.click();
        assertEquals(clicked, 1);
    }));
