import { $markSchema, $remark } from "@milkdown/utils";

import {
    buildTextStyleOpenTag,
    matchBgColorPreset,
    matchTextColorPreset,
    normalizeSafeHexColor,
    remarkSafeTextStyle,
} from "../../../components/searcher/text-style-remark.ts";

/** Remark plugin pairing safe `<span style="...">...</span>` into `textStyle` mdast nodes. */
export const remarkTextStylePlugin = $remark(
    "remarkTextStyle",
    () => remarkSafeTextStyle,
);

/** Milkdown mark schema for whitelisted text color and background highlight. */
export const textStyleSchema = $markSchema("textStyle", () => ({
    attrs: {
        color: { default: "", validate: "string" },
        backgroundColor: { default: "", validate: "string" },
    },
    parseDOM: [
        {
            tag: "span[style], span[data-text-color], span[data-bg-color]",
            getAttrs: (dom) => {
                if (!(dom instanceof HTMLElement)) return false;
                const color = normalizeSafeHexColor(
                    dom.getAttribute("data-text-color") || dom.style.color,
                );
                const backgroundColor = normalizeSafeHexColor(
                    dom.getAttribute("data-bg-color") ||
                        dom.style.backgroundColor,
                );
                if (!color && !backgroundColor) return false;
                return { color, backgroundColor };
            },
        },
    ],
    toDOM: (mark) => {
        const color = normalizeSafeHexColor(mark.attrs.color);
        const backgroundColor = normalizeSafeHexColor(
            mark.attrs.backgroundColor,
        );
        const attrs: Record<string, string> = {
            class: "editor-text-style",
        };
        const styleParts: string[] = [];
        if (color) {
            styleParts.push(`color: ${color}`);
            attrs["data-text-color"] = color;
            const preset = matchTextColorPreset(color);
            if (preset) attrs["data-color-preset"] = preset;
        }
        if (backgroundColor) {
            styleParts.push(`background-color: ${backgroundColor}`);
            attrs["data-bg-color"] = backgroundColor;
            const preset = matchBgColorPreset(backgroundColor);
            if (preset) attrs["data-bg-preset"] = preset;
        }
        if (styleParts.length > 0) {
            attrs.style = styleParts.join("; ");
        }
        return ["span", attrs, 0];
    },
    parseMarkdown: {
        match: (node) => node.type === "textStyle",
        runner: (state, node, markType) => {
            const record = node as Record<string, unknown>;
            const data = record.data as Record<string, unknown> | undefined;
            const color = normalizeSafeHexColor(
                record.color ?? data?.color ?? "",
            );
            const backgroundColor = normalizeSafeHexColor(
                record.backgroundColor ?? data?.backgroundColor ?? "",
            );
            if (!color && !backgroundColor) {
                state.next(node.children);
                return;
            }
            state.openMark(markType, { color, backgroundColor });
            state.next(node.children);
            state.closeMark(markType);
        },
    },
    toMarkdown: {
        match: (mark) => mark.type.name === "textStyle",
        runner: (state, mark) => {
            const color = normalizeSafeHexColor(mark.attrs.color);
            const backgroundColor = normalizeSafeHexColor(
                mark.attrs.backgroundColor,
            );
            if (!color && !backgroundColor) return;
            state.withMark(mark, "textStyle", undefined, {
                color,
                backgroundColor,
            });
        },
    },
}));

/** remark-stringify handler serializing `textStyle` phrasing nodes to external-compatible HTML spans. */
export function textStyleRemarkHandler(
    node: Record<string, unknown>,
    _parent: unknown,
    state: {
        containerPhrasing: (
            n: Record<string, unknown>,
            info: Record<string, unknown>,
        ) => string;
    },
    info: Record<string, unknown>,
): string {
    const inner = state.containerPhrasing(node, info);
    const open = buildTextStyleOpenTag(
        typeof node.color === "string" ? node.color : "",
        typeof node.backgroundColor === "string" ? node.backgroundColor : "",
    );
    return open ? `${open}${inner}</span>` : inner;
}
