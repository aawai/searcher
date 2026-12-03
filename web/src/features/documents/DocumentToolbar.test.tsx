import { assertEquals } from "@std/assert";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { setupUiSdkDom } from "../../components/ui/test-dom.ts";
import { DocumentToolbar } from "./DocumentToolbar.tsx";

function setupDom() {
    const env = setupUiSdkDom();
    return {
        document: env.win.document,
        restore: env.restore,
    };
}

Deno.test("DocumentToolbar: places group dividers between groups, never inside a group", async () => {
    const dom = setupDom();
    try {
        const container = dom.document.createElement("div");
        dom.document.body.appendChild(container);
        const root = createRoot(container as unknown as Element);
        await act(() => {
            root.render(
                <DocumentToolbar
                    onCommand={() => {}}
                    onInsertPageBreak={() => {}}
                    onUploadImage={() => {}}
                />,
            );
        });

        const groups = container.querySelectorAll(
            ".document-editor-toolbar-group",
        );
        const dividersInsideGroups = container.querySelectorAll(
            ".document-editor-toolbar-group .document-editor-toolbar-divider",
        );
        const topLevelDividers = container.querySelectorAll(
            ".document-editor-toolbar > .document-editor-toolbar-divider",
        );

        assertEquals(groups.length, 6);
        assertEquals(dividersInsideGroups.length, 0);
        assertEquals(topLevelDividers.length, 5);

        await act(() => {
            root.unmount();
        });
    } finally {
        dom.restore();
    }
});

Deno.test("DocumentToolbar: active command buttons use ghost variant with aria-pressed instead of subtle outline", async () => {
    const dom = setupDom();
    try {
        const container = dom.document.createElement("div");
        dom.document.body.appendChild(container);
        const root = createRoot(container as unknown as Element);
        await act(() => {
            root.render(
                <DocumentToolbar
                    onCommand={() => {}}
                    onInsertPageBreak={() => {}}
                    onUploadImage={() => {}}
                    activeCommands={{ bold: true, italic: false }}
                />,
            );
        });

        const boldBtn = container.querySelector(
            'button[aria-label="粗体"]',
        ) as HTMLButtonElement | null;
        assertEquals(boldBtn !== null, true);
        assertEquals(boldBtn?.getAttribute("aria-pressed"), "true");
        assertEquals(boldBtn?.classList.contains("button--ghost"), true);
        assertEquals(boldBtn?.classList.contains("button--subtle"), false);

        await act(() => {
            root.unmount();
        });
    } finally {
        dom.restore();
    }
});
