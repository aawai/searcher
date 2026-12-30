import {
    type ComponentPropsWithoutRef,
    type ReactNode,
    createContext,
    useContext,
    useMemo,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import {
    normalizeTableAlign,
    normalizeTableColWidth,
} from "@shared/rich-table.ts";
import { remarkSafeHtmlImage } from "./resizable-image-remark.ts";
import { remarkSafeRichTable } from "./rich-table-remark.ts";
import {
    normalizeSafeHexColor,
    remarkSafeTextStyle,
} from "./text-style-remark.ts";

import { isSafeDocumentAssetId } from "@shared/document-attachments.ts";

const noteSanitizeSchema = {
    ...defaultSchema,
    tagNames: [...(defaultSchema.tagNames ?? []), "colgroup", "col"],
    attributes: {
        ...defaultSchema.attributes,
        table: [
            ...(defaultSchema.attributes?.table ?? []),
            "dataHasSpans",
            "dataHasColwidth",
        ],
        col: [
            ...(defaultSchema.attributes?.col ?? []),
            "dataColWidth",
        ],
        th: [
            ...(defaultSchema.attributes?.th ?? []),
            "colSpan",
            "rowSpan",
            "scope",
            "dataAlign",
        ],
        td: [
            ...(defaultSchema.attributes?.td ?? []),
            "colSpan",
            "rowSpan",
            "dataAlign",
        ],
        span: [
            ...(defaultSchema.attributes?.span ?? []),
            "dataTextColor",
            "dataBgColor",
            "dataColorPreset",
            "dataBgPreset",
        ],
        a: [
            ...(defaultSchema.attributes?.a ?? []),
            "download",
            "dataAttachmentLink",
            "dataInvalidAssetLink",
        ],
    },
};

function remarkDocumentAssetLinks(documentId?: string) {
    return () => (tree: unknown) => {
        const encodedDocId = documentId ? encodeURIComponent(documentId) : "";
        const walk = (node: unknown) => {
            if (!node || typeof node !== "object") return;
            const record = node as {
                type?: string;
                url?: string;
                title?: string | null;
                data?: { hProperties?: Record<string, unknown> };
                children?: unknown[];
            };
            if (
                record.type === "link" &&
                typeof record.url === "string" &&
                record.url.startsWith("asset://")
            ) {
                const rawId = record.url.slice("asset://".length).trim();
                if (encodedDocId && isSafeDocumentAssetId(rawId)) {
                    record.url = `/api/documents/${encodedDocId}/assets/${
                        encodeURIComponent(rawId)
                    }`;
                    record.data = {
                        ...record.data,
                        hProperties: {
                            ...record.data?.hProperties,
                            download: "",
                            dataAttachmentLink: "true",
                        },
                    };
                } else {
                    record.url = "#";
                    record.data = {
                        ...record.data,
                        hProperties: {
                            ...record.data?.hProperties,
                            dataInvalidAssetLink: "true",
                        },
                    };
                }
            }
            if (Array.isArray(record.children)) {
                for (const child of record.children) walk(child);
            }
        };
        walk(tree);
    };
}

export interface NoteMarkdownProps {
    body?: string | null;
    documentId?: string;
    /** Makes task checkboxes interactive; index is the task's position in the body. */
    onToggleTask?: (index: number, checked: boolean) => void;
    /** Tooltip for read-only task boxes, e.g. while the note is being edited. */
    taskLockedTitle?: string;
}

type MdProps<K extends keyof React.JSX.IntrinsicElements> =
    & ComponentPropsWithoutRef<K>
    & { node?: unknown };

const TaskOptions = createContext<Pick<NoteMarkdownProps, "onToggleTask" | "taskLockedTitle">>({});

export function NoteMarkdown(props: NoteMarkdownProps): ReactNode {
    const { body, documentId } = props;
    // Stable renderer types preserve focused task controls across optimistic updates.
    const components = useMemo(() => ({
        a: ({ href, children, onClick, node: _n, ...props }: MdProps<"a">) => {
            const isInvalidAsset = Boolean(
                (props as Record<string, unknown>)["data-invalid-asset-link"],
            );
            if (isInvalidAsset) {
                return (
                    <a
                        {...props}
                        href="#"
                        aria-disabled="true"
                        onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                        }}
                    >
                        {children}
                    </a>
                );
            }
            const isAttachment = Boolean(
                (props as Record<string, unknown>)["data-attachment-link"],
            );
            if (isAttachment) {
                return (
                    <a
                        {...props}
                        href={href}
                        download
                        rel="noopener"
                        className="markdown-attachment-link"
                        onClick={(e) => {
                            e.stopPropagation();
                            onClick?.(e);
                        }}
                    >
                        {children}
                    </a>
                );
            }
            return (
                <a
                    {...props}
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => {
                        e.stopPropagation();
                        onClick?.(e);
                    }}
                >
                    {children}
                </a>
            );
        },
        pre: ({ children, node: _n, ...props }: MdProps<"pre">) => (
            <pre {...props} tabIndex={0} role="region" aria-label="代码块">
                {children}
            </pre>
        ),
        table: ({ children, node: _n, ...props }: MdProps<"table">) => (
            <div
                className="markdown-table-scroll"
                tabIndex={0}
                role="region"
                aria-label="表格"
            >
                <table {...props}>{children}</table>
            </div>
        ),
        col: ({ node: _n, style, ...props }: MdProps<"col">) => {
            const rawWidth = (props as Record<string, unknown>)[
                "data-col-width"
            ];
            const width = normalizeTableColWidth(rawWidth);
            return (
                <col
                    {...props}
                    style={width !== null
                        ? { ...style, width: `${width}px` }
                        : style}
                />
            );
        },
        th: ({ children, node: _n, style, ...props }: MdProps<"th">) => {
            const align = normalizeTableAlign(
                (props as Record<string, unknown>)["data-align"],
            );
            return (
                <th
                    {...props}
                    style={align ? { ...style, textAlign: align } : style}
                >
                    {children}
                </th>
            );
        },
        td: ({ children, node: _n, style, ...props }: MdProps<"td">) => {
            const align = normalizeTableAlign(
                (props as Record<string, unknown>)["data-align"],
            );
            return (
                <td
                    {...props}
                    style={align ? { ...style, textAlign: align } : style}
                >
                    {children}
                </td>
            );
        },
        span: (
            { children, node: _n, className, ...props }: MdProps<"span">,
        ) => {
            const rawColor = (props as Record<string, unknown>)[
                "data-text-color"
            ];
            const rawBg = (props as Record<string, unknown>)["data-bg-color"];
            const color = normalizeSafeHexColor(rawColor);
            const backgroundColor = normalizeSafeHexColor(rawBg);
            if (!color && !backgroundColor) {
                return <span {...props} className={className}>{children}</span>;
            }
            const nextClass = className
                ? `${className} editor-text-style`
                : "editor-text-style";
            return (
                <span
                    {...props}
                    className={nextClass}
                    style={{
                        ...(color ? { color } : {}),
                        ...(backgroundColor ? { backgroundColor } : {}),
                    }}
                >
                    {children}
                </span>
            );
        },
        li: ({ children, className, node: _n, ...props }: MdProps<"li">) => (
            <li
                {...props}
                className={className}
                onClick={(event) => {
                    if (!className?.split(" ").includes("task-list-item")) return;
                    const target = event.target;
                    if (
                        !(target instanceof Element) ||
                        target.closest("li") !== event.currentTarget ||
                        target.closest("a")
                    ) return;
                    const box = event.currentTarget.querySelector<HTMLInputElement>(
                        ":scope > input[type='checkbox']",
                    );
                    if (box && !box.disabled) box.click();
                }}
            >
                {children}
            </li>
        ),
        input: function TaskInput({
            type,
            checked,
            disabled: _d,
            onClick,
            node: _n,
            ...props
        }: MdProps<"input">) {
            const { onToggleTask, taskLockedTitle } = useContext(TaskOptions);
            if (type !== "checkbox") return <input {...props} type={type} />;
            const stopClick = (e: React.MouseEvent<HTMLInputElement>) => {
                e.stopPropagation();
                onClick?.(e);
            };
            if (!onToggleTask) {
                return (
                    <input
                        {...props}
                        type="checkbox"
                        checked={checked}
                        aria-label={checked
                            ? "已完成任务（只读）"
                            : "未完成任务（只读）"}
                        disabled
                        readOnly
                        tabIndex={-1}
                        title={taskLockedTitle}
                        onClick={stopClick}
                    />
                );
            }
            return (
                <input
                    {...props}
                    type="checkbox"
                    checked={checked}
                    aria-label={checked
                        ? "已完成任务，点击标记为未完成"
                        : "未完成任务，点击标记为已完成"}
                    onChange={(e) => {
                        const boxes = e.currentTarget.closest(".markdown")
                            ?.querySelectorAll<HTMLInputElement>(
                                'input[type="checkbox"]',
                            );
                        const index = boxes
                            ? Array.from(boxes).indexOf(e.currentTarget)
                            : -1;
                        if (index >= 0) {
                            onToggleTask(index, e.currentTarget.checked);
                        }
                    }}
                    onClick={stopClick}
                />
            );
        },
    }), []);
    const remarkPlugins = useMemo(
        () => [
            remarkGfm,
            remarkBreaks,
            remarkSafeRichTable,
            remarkSafeHtmlImage,
            remarkSafeTextStyle,
            remarkDocumentAssetLinks(documentId),
        ],
        [documentId],
    );
    const content = body ?? "";
    if (!content) return null;

    return (
        <TaskOptions.Provider value={props}>
            <ReactMarkdown
                remarkPlugins={remarkPlugins}
                rehypePlugins={[[rehypeSanitize, noteSanitizeSchema]]}
                components={components}
            >
                {content}
            </ReactMarkdown>
        </TaskOptions.Provider>
    );
}
