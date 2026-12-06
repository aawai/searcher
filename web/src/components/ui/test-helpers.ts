import { type MountedDomContext, withMounted } from "../../testing/react.ts";

// @ui-sdk/core evaluates `isBrowser` at module load time, so UI modules must be
// imported only after `withMounted` installs the happy-dom globals.
export async function loadUiModules() {
    const [
        alertDialog,
        badge,
        button,
        checkbox,
        ctxMenu,
        dialog,
        dropdown,
        escape,
        input,
        popover,
        radio,
        select,
        separator,
        sheet,
        slider,
        sw,
        tabs,
        textarea,
        tooltip,
    ] = await Promise.all([
        import("./alert-dialog.tsx"),
        import("./badge.tsx"),
        import("./button.tsx"),
        import("./checkbox.tsx"),
        import("./context-menu.tsx"),
        import("./dialog.tsx"),
        import("./dropdown-menu.tsx"),
        import("./escape-layer-stack.tsx"),
        import("./input.tsx"),
        import("./popover.tsx"),
        import("./radio-group.tsx"),
        import("./select.tsx"),
        import("./separator.tsx"),
        import("./sheet.tsx"),
        import("./slider.tsx"),
        import("./switch.tsx"),
        import("./tabs.tsx"),
        import("./textarea.tsx"),
        import("./tooltip.tsx"),
    ]);
    return {
        ...alertDialog,
        ...badge,
        ...button,
        ...checkbox,
        ...ctxMenu,
        ...dialog,
        ...dropdown,
        ...escape,
        ...input,
        ...popover,
        ...radio,
        ...select,
        ...separator,
        ...sheet,
        ...slider,
        ...sw,
        ...tabs,
        ...textarea,
        ...tooltip,
    };
}

export type UiModules = Awaited<ReturnType<typeof loadUiModules>>;

export function withUi<T>(
    fn: (ctx: MountedDomContext, ui: UiModules) => Promise<T> | T,
): Promise<T> {
    return withMounted(async (ctx) => fn(ctx, await loadUiModules()));
}

export function mousePointer(
    target: EventTarget,
    type: string,
    bubbles = true,
): void {
    target.dispatchEvent(
        new PointerEvent(type, { bubbles, pointerType: "mouse" }),
    );
}

export function hoverMouse(target: EventTarget): void {
    mousePointer(target, "pointerenter", false);
    mousePointer(target, "pointerover", true);
}

export function contextMenuAt(target: EventTarget, x: number, y: number): void {
    target.dispatchEvent(
        new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: x,
            clientY: y,
        }),
    );
}

export function touchPointer(
    target: EventTarget,
    type: "pointerdown" | "pointerup",
    x: number,
    y: number,
): void {
    target.dispatchEvent(
        new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerType: "touch",
            isPrimary: true,
            button: 0,
            clientX: x,
            clientY: y,
        }),
    );
}
