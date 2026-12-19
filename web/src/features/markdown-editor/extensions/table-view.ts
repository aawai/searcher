import { $prose } from "@milkdown/utils";
import type { Node as ProseNode } from "@milkdown/prose/model";
import { Plugin, PluginKey } from "@milkdown/prose/state";
import type { NodeView } from "@milkdown/prose/view";

import { bindHorizontalOverflowFade } from "../../../lib/horizontal-overflow-fade.ts";

class DocumentTableView implements NodeView {
    readonly dom: HTMLElement;
    readonly contentDOM: HTMLElement;
    private readonly scrollEl: HTMLElement;
    private readonly cleanupOverflow: () => void;

    constructor(doc: Document) {
        this.dom = doc.createElement("div");
        this.dom.className = "document-table-wrap";

        this.scrollEl = doc.createElement("div");
        this.scrollEl.className = "document-table-scroll";

        const table = doc.createElement("table");
        const tbody = doc.createElement("tbody");
        table.appendChild(tbody);
        this.scrollEl.appendChild(table);
        this.dom.appendChild(this.scrollEl);

        this.contentDOM = tbody;
        this.cleanupOverflow = bindHorizontalOverflowFade(
            this.dom,
            this.scrollEl,
        );
    }

    update(node: ProseNode): boolean {
        if (node.type.name !== "table") return false;
        if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(() => {
                this.scrollEl.dispatchEvent(new Event("scroll"));
            });
        }
        return true;
    }

    ignoreMutation(mutation: { target: Node; type: string }): boolean {
        return (
            (mutation.target === this.dom ||
                mutation.target === this.scrollEl) &&
            mutation.type === "attributes"
        );
    }

    destroy(): void {
        this.cleanupOverflow();
    }
}

export const tableViewPlugin = $prose(() =>
    new Plugin({
        key: new PluginKey("documentTableView"),
        props: {
            nodeViews: {
                table: (_node, view) =>
                    new DocumentTableView(view.dom.ownerDocument),
            },
        },
    })
);
