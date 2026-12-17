import {
    type ComponentPropsWithoutRef,
    type ReactNode,
    useMemo,
    useRef,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import { remarkSafeHtmlImage } from "./resizable-image-remark.ts";
import {
    normalizeSafeHexColor,
    remarkSafeTextStyle,
} from "./text-style-remark.ts";

const noteSanitizeSchema = {
    ...defaultSchema,
    attributes: {
        ...(defaultSchema.attributes ?? {}),
        span: [
            ...(defaultSchema.attributes?.span ?? []),
            "dataTextColor",
            "dataBgColor",
            "dataColorPreset",
            "dataBgPreset",
        ],
    },
};

export interface NoteMarkdownProps {
    body?: string | null;
    /** Makes task checkboxes interactive; index is the task's position in the body. */
    onToggleTask?: (index: number, checked: boolean) => void;
    /** Tooltip for read-only task boxes, e.g. while the note is being edited. */
    taskLockedTitle?: string;
}

type MdProps<K extends keyof React.JSX.IntrinsicElements> =
    & ComponentPropsWithoutRef<K>
    & { node?: unknown };

export function NoteMarkdown(
    { body, onToggleTask, taskLockedTitle }: NoteMarkdownProps,
): ReactNode {
    const latest = useRef({ onToggleTask, taskLockedTitle });
    latest.current = { onToggleTask, taskLockedTitle };
    // Stable renderer types preserve focused task controls across optimistic updates.
    const components = useMemo(() => ({
        a: ({ href, children, onClick, node: _n, ...props }: MdProps<"a">) => (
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
        ),
        pre: ({ children, node: _n, ...props }: MdProps<"pre">) => (
            <pre {...props} tabIndex={0} role="region" aria-label="代码块">
                {children}
            </pre>
        ),
        table: ({ children, node: _n, ...props }: MdProps<"table">) => (
            <table {...props} tabIndex={0}>{children}</table>
        ),
        span: ({ children, node: _n, className, ...props }: MdProps<"span">) => {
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
                    if (
                        !latest.current.onToggleTask ||
                        !className?.split(" ").includes("task-list-item")
                    ) return;
                    const target = event.target;
                    if (
                        !(target instanceof Element) ||
                        target.closest("li") !== event.currentTarget ||
                        target.closest("a")
                    ) return;
                    event.currentTarget.querySelector<HTMLInputElement>(
                        ":scope > input[type='checkbox']",
                    )?.click();
                }}
            >
                {children}
            </li>
        ),
        input: ({
            type,
            checked,
            disabled: _d,
            onClick,
            node: _n,
            ...props
        }: MdProps<"input">) => {
            if (type !== "checkbox") return <input {...props} type={type} />;
            const { onToggleTask, taskLockedTitle } = latest.current;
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
    const content = body ?? "";
    if (!content) return null;

    return (
        <ReactMarkdown
            remarkPlugins={[
                remarkGfm,
                remarkBreaks,
                remarkSafeHtmlImage,
                remarkSafeTextStyle,
            ]}
            rehypePlugins={[[rehypeSanitize, noteSanitizeSchema]]}
            components={components}
        >
            {content}
        </ReactMarkdown>
    );
}
