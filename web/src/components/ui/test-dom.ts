import { Window } from "happy-dom";

declare global {
    var __UI_SDK_STRICT__: boolean | undefined;
}

const DOM_GLOBALS = [
    "window",
    "document",
    "navigator",
    "open",
    "Document",
    "HTMLDocument",
    "DocumentFragment",
    "ShadowRoot",
    "Node",
    "NodeFilter",
    "NodeIterator",
    "TreeWalker",
    "Element",
    "CharacterData",
    "Text",
    "Range",
    "Selection",
    "DOMRect",
    "DOMRectReadOnly",
    "DOMParser",
    "HTMLElement",
    "SVGElement",
    "HTMLDivElement",
    "HTMLButtonElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLAnchorElement",
    "HTMLSpanElement",
    "HTMLFormElement",
    "HTMLFieldSetElement",
    "HTMLLabelElement",
    "HTMLLegendElement",
    "HTMLSelectElement",
    "HTMLOptionElement",
    "HTMLDialogElement",
    "HTMLIFrameElement",
    "HTMLImageElement",
    "HTMLOutputElement",
    "HTMLParagraphElement",
    "HTMLHeadingElement",
    "HTMLStyleElement",
    "HTMLSlotElement",
    "HTMLTemplateElement",
    "Event",
    "UIEvent",
    "CustomEvent",
    "MouseEvent",
    "KeyboardEvent",
    "PointerEvent",
    "FocusEvent",
    "InputEvent",
    "SubmitEvent",
    "TouchEvent",
    "WheelEvent",
    "getComputedStyle",
    "matchMedia",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "MutationObserver",
    "IntersectionObserver",
    "CSS",
    "CSSStyleSheet",
    "localStorage",
    "sessionStorage",
    "ProgressEvent",
] as const;

class StubResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
}

export interface UiSdkDomEnv {
    win: Window;
    document: Document;
    restore: () => void;
}

export function setupUiSdkDom(options?: { url?: string }): UiSdkDomEnv {
    const win = new Window({ url: options?.url ?? "https://localhost:3000" });
    const winRecord = win as unknown as Record<string, unknown>;
    const globalRecord = globalThis as unknown as Record<string, unknown>;

    const htmlElProto = win.HTMLElement.prototype as unknown as Record<
        string,
        unknown
    >;
    htmlElProto.showPopover = function () {};
    htmlElProto.hidePopover = function () {};

    const elProto = win.Element.prototype as unknown as Record<string, unknown>;
    elProto.getAnimations = () => [];
    elProto.scrollIntoView = function () {};
    elProto.checkVisibility = () => true;
    elProto.getClientRects = () => [] as unknown as DOMRectList;

    const docRecord = win.document as unknown as Record<string, unknown>;
    docRecord.elementFromPoint = () => null;
    docRecord.elementsFromPoint = () => [];

    winRecord.ResizeObserver = StubResizeObserver;

    const style = win.document.createElement("style");
    style.textContent = "[popover] { display: block !important }";
    win.document.head.append(style);

    // happy-dom exposes a per-Window Document wrapper that is not in win.document's prototype chain.
    let docProto: unknown = Object.getPrototypeOf(win.document);
    while (docProto && typeof docProto === "object") {
        const ctor = (docProto as { constructor?: { name?: string } })
            .constructor;
        if (ctor?.name === "Document") {
            winRecord.Document = ctor;
            break;
        }
        docProto = Object.getPrototypeOf(docProto);
    }

    const originals = new Map<string, PropertyDescriptor | undefined>();
    const keysToInstall = [
        ...DOM_GLOBALS,
        "ResizeObserver",
        "addEventListener",
        "removeEventListener",
        "dispatchEvent",
    ] as const;
    for (const key of keysToInstall) {
        originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        const rawValue = key === "window"
            ? win.self
            : key === "addEventListener" || key === "removeEventListener" ||
                    key === "dispatchEvent"
            ? (win[key] as (...args: unknown[]) => unknown).bind(win)
            : winRecord[key];
        Object.defineProperty(globalThis, key, {
            value: rawValue,
            configurable: true,
            writable: true,
        });
    }

    const originalAct = globalRecord.IS_REACT_ACT_ENVIRONMENT;
    const originalStrict = globalThis.__UI_SDK_STRICT__;
    globalRecord.IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.__UI_SDK_STRICT__ = true;

    return {
        win,
        document: win.document as unknown as Document,
        restore() {
            for (const [key, desc] of originals) {
                if (desc) {
                    Object.defineProperty(globalThis, key, desc);
                } else {
                    delete globalRecord[key];
                }
            }
            if (originalAct !== undefined) {
                globalRecord.IS_REACT_ACT_ENVIRONMENT = originalAct;
            } else {
                delete globalRecord.IS_REACT_ACT_ENVIRONMENT;
            }
            if (originalStrict !== undefined) {
                globalThis.__UI_SDK_STRICT__ = originalStrict;
            } else {
                delete globalRecord.__UI_SDK_STRICT__;
            }
            win.close();
        },
    };
}
