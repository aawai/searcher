import { assertEquals } from "@std/assert";
import { withMounted } from "../../testing/react.ts";
import { DocumentToolbar } from "./DocumentToolbar.tsx";

const noopProps = {
    onCommand: () => {},
    onInsertPageBreak: () => {},
    onUploadImage: () => {},
};

Deno.test("DocumentToolbar: places group dividers between groups, never inside a group", () =>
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

Deno.test("DocumentToolbar: active command buttons use ghost variant with aria-pressed instead of subtle outline", () =>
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
