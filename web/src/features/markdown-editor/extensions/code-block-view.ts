import { $prose } from "@milkdown/utils";
import type { Node as ProseNode } from "@milkdown/prose/model";
import { Plugin, PluginKey } from "@milkdown/prose/state";
import type { EditorView, NodeView } from "@milkdown/prose/view";

import { SUPPORTED_CODE_LANGUAGES } from "../../../lib/code-highlight/code-languages.ts";
import { bindHorizontalOverflowFade } from "../../../lib/horizontal-overflow-fade.ts";

class DocumentCodeBlockView implements NodeView {
    readonly dom: HTMLElement;
    readonly contentDOM: HTMLElement;
    private readonly header: HTMLElement;
    private readonly bodyWrap: HTMLElement;
    private readonly pre: HTMLElement;
    private readonly langSelect: HTMLSelectElement;
    private readonly copyBtn: HTMLButtonElement;
    private readonly cleanupOverflow: () => void;
    private node: ProseNode;
    private readonly view: EditorView;
    private readonly getPos: () => number | undefined;
    private copyTimer: ReturnType<typeof setTimeout> | null = null;
    private customOption: HTMLOptionElement | null = null;

    constructor(
        node: ProseNode,
        view: EditorView,
        getPos: () => number | undefined,
    ) {
        this.node = node;
        this.view = view;
        this.getPos = getPos;

        const doc = view.dom.ownerDocument;
        this.dom = doc.createElement("div");
        this.dom.className = "document-code-block";

        this.header = doc.createElement("div");
        this.header.className = "document-code-block__header";
        this.header.setAttribute("contenteditable", "false");
        this.header.setAttribute("data-editor-chrome", "true");

        this.langSelect = doc.createElement("select");
        this.langSelect.className = "document-code-block__lang-select";
        this.langSelect.setAttribute("aria-label", "选择代码语言");
        for (const opt of SUPPORTED_CODE_LANGUAGES) {
            const option = doc.createElement("option");
            option.value = opt.value;
            option.textContent = opt.label;
            this.langSelect.appendChild(option);
        }
        this.langSelect.addEventListener("change", this.handleLanguageChange);

        this.copyBtn = doc.createElement("button");
        this.copyBtn.type = "button";
        this.copyBtn.className = "document-code-block__copy-btn";
        this.copyBtn.setAttribute("aria-label", "复制代码");
        this.copyBtn.textContent = "复制";
        this.copyBtn.addEventListener("pointerdown", (e) => {
            e.preventDefault();
        });
        this.copyBtn.addEventListener("click", this.handleCopy);

        this.header.append(this.langSelect, this.copyBtn);

        this.bodyWrap = doc.createElement("div");
        this.bodyWrap.className = "document-code-block__body";
        const pre = doc.createElement("pre");
        pre.className = "document-code-block__pre";
        pre.setAttribute("spellcheck", "false");
        const code = doc.createElement("code");
        code.setAttribute("spellcheck", "false");
        code.setAttribute("autocorrect", "off");
        code.setAttribute("autocapitalize", "off");
        pre.appendChild(code);
        this.pre = pre;
        this.bodyWrap.appendChild(pre);

        this.dom.append(this.header, this.bodyWrap);
        this.contentDOM = code;

        this.syncLanguage(node);
        this.cleanupOverflow = bindHorizontalOverflowFade(
            this.bodyWrap,
            this.pre,
        );
    }

    private syncLanguage(node: ProseNode): void {
        const lang = typeof node.attrs.language === "string"
            ? node.attrs.language
            : "";
        this.dom.setAttribute("data-language", lang);

        const hasBuiltIn = SUPPORTED_CODE_LANGUAGES.some((opt) =>
            opt.value === lang
        );
        if (lang && !hasBuiltIn) {
            if (!this.customOption) {
                this.customOption = this.view.dom.ownerDocument.createElement(
                    "option",
                );
                this.langSelect.appendChild(this.customOption);
            }
            this.customOption.value = lang;
            this.customOption.textContent = lang;
        } else if (this.customOption) {
            this.customOption.remove();
            this.customOption = null;
        }

        if (this.langSelect.value !== lang) {
            this.langSelect.value = lang;
        }
    }

    private handleLanguageChange = (): void => {
        const pos = this.getPos();
        if (typeof pos !== "number") return;
        const language = this.langSelect.value;
        const tr = this.view.state.tr.setNodeMarkup(pos, undefined, {
            ...this.node.attrs,
            language,
        });
        this.view.dispatch(tr);
        this.view.focus();
    };

    private handleCopy = async (): Promise<void> => {
        const text = this.node.textContent;
        try {
            await globalThis.navigator?.clipboard?.writeText(text);
            this.copyBtn.textContent = "已复制";
            this.copyBtn.setAttribute("data-copied", "true");
            if (this.copyTimer) clearTimeout(this.copyTimer);
            this.copyTimer = setTimeout(() => {
                this.copyBtn.textContent = "复制";
                this.copyBtn.removeAttribute("data-copied");
                this.copyTimer = null;
            }, 1500);
        } catch {
            // Clipboard may be unavailable in restricted contexts.
        }
    };

    update(node: ProseNode): boolean {
        if (node.type.name !== "code_block") return false;
        this.node = node;
        this.syncLanguage(node);
        if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(() => {
                this.pre.dispatchEvent(new Event("scroll"));
            });
        }
        return true;
    }

    stopEvent(event: Event): boolean {
        const target = event.target;
        return target instanceof Node && this.header.contains(target);
    }

    ignoreMutation(mutation: { target: Node; type: string }): boolean {
        if (
            mutation.target === this.header ||
            this.header.contains(mutation.target)
        ) {
            return true;
        }
        if (
            (mutation.target === this.dom ||
                mutation.target === this.bodyWrap) &&
            mutation.type === "attributes"
        ) {
            return true;
        }
        return false;
    }

    destroy(): void {
        this.cleanupOverflow();
        if (this.copyTimer) {
            clearTimeout(this.copyTimer);
            this.copyTimer = null;
        }
        this.langSelect.removeEventListener(
            "change",
            this.handleLanguageChange,
        );
        this.copyBtn.removeEventListener("click", this.handleCopy);
    }
}

export const codeBlockViewPlugin = $prose(() =>
    new Plugin({
        key: new PluginKey("documentCodeBlockView"),
        props: {
            nodeViews: {
                code_block: (node, view, getPos) =>
                    new DocumentCodeBlockView(node, view, getPos),
            },
        },
    })
);
