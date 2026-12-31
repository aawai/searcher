import {
    createContext,
    createRef,
    PureComponent,
    memo,
    type ReactNode,
    useContext,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { Check, Code2, Copy, Download, Eye, Maximize2 } from "lucide-react";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSanitize from "rehype-sanitize";
import { Button } from "../../components/ui/button.tsx";
import { useSlidingIndicator } from "../../components/ui/use-sliding-indicator.ts";
import {
    bindHorizontalOverflowFade,
    computeHorizontalOverflow,
} from "../../lib/horizontal-overflow-fade.ts";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import { HighlightedCode } from "./HighlightedCode.tsx";
import { splitMarkdownBlocks } from "./markdown-blocks.ts";
import { prepareSvgPreview } from "./svg-preview.ts";

export { computeHorizontalOverflow, splitMarkdownBlocks };

function useHorizontalOverflowFade(
    wrapRef: React.RefObject<HTMLElement | null>,
) {
    const scrollRef = useRef<HTMLElement | null>(null);
    useLayoutEffect(() => {
        const scroller = scrollRef.current;
        const wrap = wrapRef.current;
        if (!scroller || !wrap) return;
        return bindHorizontalOverflowFade(wrap, scroller);
    }, [wrapRef]);
    return scrollRef;
}

function ScrollableCodePre({
    className,
    lang,
    code,
    readOnly,
}: {
    className?: string;
    lang: string;
    code: string;
    readOnly?: boolean;
}) {
    const wrapRef = useRef<HTMLDivElement>(null);
    const preRef = useHorizontalOverflowFade(wrapRef);
    return (
        <div
            ref={wrapRef}
            className="ask-codeblock__body overflow-fade-x relative max-w-full"
        >
            <pre
                ref={preRef as React.RefObject<HTMLPreElement>}
                className="ask-codeblock__pre overflow-x-auto"
                tabIndex={0}
                role="region"
                aria-label="代码块"
            >
                {readOnly ? (
                    <code className={className}>{code}</code>
                ) : (
                    <HighlightedCode
                        className={className}
                        lang={lang}
                        code={code}
                    />
                )}
            </pre>
        </div>
    );
}

function ScrollableTable({ children }: { children?: ReactNode }) {
    const wrapRef = useRef<HTMLDivElement>(null);
    const scrollRef = useHorizontalOverflowFade(wrapRef);
    return (
        <div
            ref={wrapRef}
            className="ask-table-wrap overflow-fade-x relative max-w-full"
        >
            <div
                ref={scrollRef as React.RefObject<HTMLDivElement>}
                className="ask-table-scroll max-w-full overflow-x-auto"
                tabIndex={0}
                role="region"
                aria-label="回复中的表格"
            >
                <table>{children}</table>
            </div>
        </div>
    );
}

function SvgCodeBlock({
    lang,
    className,
    rawText,
    rawCode,
    sanitizedSvg,
}: {
    lang: string;
    className?: string;
    rawText: string;
    rawCode: string;
    sanitizedSvg: string;
}) {
    const [mode, setMode] = useState<"preview" | "code">("preview");
    const [renderFailed, setRenderFailed] = useState(false);
    const [lightboxOpen, setLightboxOpen] = useState(false);
    const [copied, setCopied] = useState(false);
    const [copyError, setCopyError] = useState(false);
    const [blobUrl, setBlobUrl] = useState<string | null>(null);

    useEffect(() => {
        setRenderFailed(false);
        const blob = new Blob([sanitizedSvg], {
            type: "image/svg+xml;charset=utf-8",
        });
        const url = URL.createObjectURL(blob);
        setBlobUrl(url);
        return () => {
            URL.revokeObjectURL(url);
        };
    }, [sanitizedSvg]);

    async function handleCopy() {
        setCopyError(false);
        try {
            await navigator.clipboard.writeText(rawCode);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            setCopyError(true);
        }
    }

    function handleDownload() {
        if (!blobUrl) return;
        const a = document.createElement("a");
        a.href = blobUrl;
        a.download = "diagram.svg";
        document.body.appendChild(a);
        a.click();
        a.remove();
    }

    const showPreview = mode === "preview" && !renderFailed && Boolean(blobUrl);
    const svgTabsRef = useRef<HTMLDivElement>(null);
    useSlidingIndicator(
        svgTabsRef,
        '.ask-svg-preview__tab[aria-pressed="true"]',
        true,
        [showPreview, renderFailed],
    );
    const CopyIcon = copied ? Check : Copy;

    return (
        <div className="ask-codeblock ask-codeblock--svg">
            <div className="ask-codeblock__header flex min-h-[34px] flex-wrap items-center justify-between gap-2 gap-y-1 py-1 pr-1.5 pl-3">
                <div className="ask-codeblock__header-left flex min-w-0 shrink-0 items-center gap-1.5">
                    <span className="ask-codeblock__lang shrink-0 tracking-[0.01em] whitespace-nowrap text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]">
                        {lang || "svg"}
                    </span>
                    <div
                        ref={svgTabsRef}
                        data-indicator-variant="thumb"
                        className="ask-svg-preview__tabs sliding-indicator inline-flex shrink-0 items-center rounded-[var(--radius-pill)] p-0.5"
                        role="group"
                        aria-label="SVG 视图切换"
                    >
                        <button
                            type="button"
                            className="ask-svg-preview__tab inline-flex min-h-[22px] shrink-0 cursor-pointer items-center gap-1 rounded-[var(--radius-pill)] border-0 bg-transparent px-2 text-[length:var(--font-metadata-size)] leading-none font-medium whitespace-nowrap"
                            aria-pressed={showPreview}
                            disabled={renderFailed}
                            onClick={() => setMode("preview")}
                        >
                            <ChromeIcon
                                name="eye"
                                fallback={Eye}
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>预览</span>
                        </button>
                        <button
                            type="button"
                            className="ask-svg-preview__tab inline-flex min-h-[22px] shrink-0 cursor-pointer items-center gap-1 rounded-[var(--radius-pill)] border-0 bg-transparent px-2 text-[length:var(--font-metadata-size)] leading-none font-medium whitespace-nowrap"
                            aria-pressed={!showPreview}
                            onClick={() => setMode("code")}
                        >
                            <Code2
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>代码</span>
                        </button>
                    </div>
                </div>
                <div className="ask-codeblock__actions ml-auto flex min-w-0 shrink-0 flex-nowrap items-center justify-end gap-1">
                    {showPreview && (
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setLightboxOpen(true)}
                            className="ask-codeblock__copy-btn"
                            aria-label="放大查看 SVG 图像"
                        >
                            <ChromeIcon
                                name="expand"
                                fallback={Maximize2}
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>放大</span>
                        </Button>
                    )}
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={handleDownload}
                        disabled={!blobUrl}
                        className="ask-codeblock__copy-btn"
                        aria-label="下载 SVG 图像"
                    >
                        <ChromeIcon
                            name="download"
                            fallback={Download}
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>下载</span>
                    </Button>
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={handleCopy}
                        className="ask-codeblock__copy-btn"
                        aria-label={copied ? "已复制代码" : "复制代码"}
                    >
                        <ChromeIcon
                            name={copied ? "check" : "copy"}
                            fallback={CopyIcon}
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>{copied ? "已复制" : "复制"}</span>
                    </Button>
                </div>
            </div>
            {copyError && (
                <p
                    role="alert"
                    className="ask-codeblock__error m-0 px-3 py-1 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--danger)]"
                >
                    复制失败
                </p>
            )}
            {renderFailed && (
                <p
                    role="status"
                    className="ask-svg-preview__fallback-note m-0 px-3 py-1.5 text-[length:var(--font-metadata-size)] text-[var(--muted)]"
                >
                    SVG 渲染失败，已切换至源码
                </p>
            )}
            {showPreview && blobUrl ? (
                <div
                    className="ask-svg-preview__stage p-3"
                    role="region"
                    aria-label="SVG 图像预览区域"
                >
                    <button
                        type="button"
                        className="ask-svg-preview__canvas-btn flex w-full items-center justify-center rounded-[var(--radius-sm)] p-3"
                        onClick={() => setLightboxOpen(true)}
                        aria-label="点击放大查看 SVG 图像"
                    >
                        <img
                            src={blobUrl}
                            alt="SVG 图像预览"
                            className="ask-svg-preview__img block h-auto max-h-[480px] max-w-full object-contain"
                            onError={() => {
                                setRenderFailed(true);
                                setMode("code");
                            }}
                        />
                    </button>
                </div>
            ) : (
                <ScrollableCodePre
                    className={className}
                    lang={lang || "svg"}
                    code={rawText}
                />
            )}

            <Dialog open={lightboxOpen} onOpenChange={setLightboxOpen}>
                <DialogContent className="ask-svg-lightbox flex flex-col gap-3">
                    <DialogHeader className="flex-none">
                        <DialogTitle>SVG 图像预览</DialogTitle>
                    </DialogHeader>
                    <div className="ask-svg-lightbox__body flex min-h-0 flex-1 items-center justify-center overflow-auto rounded p-4">
                        {blobUrl && (
                            <img
                                src={blobUrl}
                                alt="SVG 图像放大预览"
                                className="ask-svg-lightbox__img block h-auto max-h-full max-w-full object-contain"
                            />
                        )}
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}

const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLUGINS = [rehypeSanitize];

type MarkdownTree = Parameters<ReturnType<typeof rehypeSanitize>>[0];

// Replace resource nodes before React can mount or preload them, including nested linked images.
function rehypeReadOnlyResources() {
    function rewrite(parent: Pick<MarkdownTree, "children">) {
        for (const [index, node] of parent.children.entries()) {
            if (node.type !== "element") continue;
            if (node.tagName === "img" || node.tagName === "source") {
                const alt = node.properties.alt;
                parent.children[index] = {
                    type: "text",
                    value: node.tagName === "source" ? "" :
                        typeof alt === "string" && alt.trim() ? alt : "图片未加载",
                };
                continue;
            }
            if (node.tagName === "picture") {
                node.tagName = "span";
                node.properties = {};
            }
            rewrite(node);
        }
    }
    return (tree: MarkdownTree) => rewrite(tree);
}

const READ_ONLY_PLUGINS = [rehypeSanitize, rehypeReadOnlyResources];
const InPreContext = createContext(false);

function CodeBlock({
    className,
    children,
    readOnly,
}: {
    readOnly?: boolean;
    className?: string;
    children?: React.ReactNode;
}) {
    const inPre = useContext(InPreContext);
    const [copied, setCopied] = useState(false);
    const [copyError, setCopyError] = useState(false);
    const match = /language-(\w+)/.exec(className || "");
    const lang = match ? match[1] : "";
    const rawText = String(children ?? "");
    const rawCode = rawText.replace(/\n$/, "");
    const svgPreview = useMemo(
        () => readOnly ? null : prepareSvgPreview(lang, rawCode),
        [lang, rawCode, readOnly],
    );

    if (!inPre && !match && !rawText.includes("\n")) {
        return <code className="ask-inline-code">{children}</code>;
    }

    if (svgPreview?.ok) {
        return (
            <SvgCodeBlock
                lang={lang}
                className={className}
                rawText={rawText}
                rawCode={rawCode}
                sanitizedSvg={svgPreview.sanitized}
            />
        );
    }

    async function handleCopy() {
        setCopyError(false);
        try {
            await navigator.clipboard.writeText(rawCode);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            setCopyError(true);
        }
    }

    const CopyIcon = copied ? Check : Copy;
    return (
        <div className="ask-codeblock">
            <div className="ask-codeblock__header flex min-h-[34px] items-center justify-between gap-2 py-1 pr-1.5 pl-3">
                <span className="ask-codeblock__lang shrink-0 tracking-[0.01em] whitespace-nowrap text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]">
                    {lang}
                </span>
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleCopy}
                    className="ask-codeblock__copy-btn"
                    aria-label={copied ? "已复制代码" : "复制代码"}
                >
                    <CopyIcon
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                    <span>{copied ? "已复制" : "复制"}</span>
                </Button>
            </div>
            {copyError && (
                <p
                    role="alert"
                    className="ask-codeblock__error m-0 px-3 py-1 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--danger)]"
                >
                    复制失败
                </p>
            )}
            <ScrollableCodePre
                className={className}
                lang={lang}
                code={rawText}
                readOnly={readOnly}
            />
        </div>
    );
}

function MarkdownPre({ children }: { children?: ReactNode }) {
    return <InPreContext.Provider value>{children}</InPreContext.Provider>;
}

function MarkdownTable({ children }: { children?: ReactNode }) {
    return <ScrollableTable>{children}</ScrollableTable>;
}

function MarkdownLink({
    href,
    children,
}: {
    href?: string;
    children?: ReactNode;
}) {
    return (
        <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="ask-markdown-link"
        >
            {children}
        </a>
    );
}

const MARKDOWN_COMPONENTS: Components = {
    pre: MarkdownPre,
    code: CodeBlock,
    table: MarkdownTable,
    a: MarkdownLink,
};

const READ_ONLY_COMPONENTS: Components = {
    ...MARKDOWN_COMPONENTS,
    code: ({ className, children }) => (
        <CodeBlock className={className} readOnly>{children}</CodeBlock>
    ),
    a: ({ href, children }) => href?.trim()
        ? <MarkdownLink href={href}>{children}</MarkdownLink>
        : <>{children}</>,
};

const MarkdownBlock = memo(function MarkdownBlock({
    content,
    readOnly,
}: {
    content: string;
    readOnly?: boolean;
}) {
    return (
        <ReactMarkdown
            remarkPlugins={REMARK_PLUGINS}
            rehypePlugins={readOnly ? READ_ONLY_PLUGINS : REHYPE_PLUGINS}
            components={readOnly ? READ_ONLY_COMPONENTS : MARKDOWN_COMPONENTS}
        >
            {content}
        </ReactMarkdown>
    );
});

interface AssistantMarkdownProps {
    text: string;
    readOnly?: boolean;
}

interface SelectionSnapshot {
    start: number;
    backwards: boolean;
    text: string;
}

/** React replaces the text node's value while streaming. Chromium collapses its live range on that mutation. */
export class AssistantMarkdown extends PureComponent<
    AssistantMarkdownProps,
    object,
    SelectionSnapshot | null
> {
    readonly #root = createRef<HTMLDivElement>();
    getSnapshotBeforeUpdate(): SelectionSnapshot | null {
        const root = this.#root.current!;
        const selection = root.ownerDocument.getSelection();
        if (!selection || selection.isCollapsed || selection.rangeCount !== 1)
            return null;
        const range = selection.getRangeAt(0);
        if (!root.contains(range.commonAncestorContainer)) return null;
        const before = range.cloneRange();
        before.selectNodeContents(root);
        before.setEnd(range.startContainer, range.startOffset);
        const text = range.toString();
        return text
            ? {
                  start: before.toString().length,
                  text,
                  backwards:
                      selection.anchorNode === range.endContainer &&
                      selection.anchorOffset === range.endOffset,
              }
            : null;
    }
    componentDidUpdate(
        _props: Readonly<AssistantMarkdownProps>,
        _state: object,
        previous: SelectionSnapshot | null,
    ) {
        if (!previous) return;
        const root = this.#root.current!;
        const doc = root.ownerDocument;
        const selection = doc.getSelection();
        if (!selection || selection.toString() === previous.text) return;
        const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const range = doc.createRange();
        const end = previous.start + previous.text.length;
        let offset = 0;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const next = offset + (node as Text).length;
            if (previous.start >= offset && previous.start < next)
                range.setStart(node, previous.start - offset);
            if (end <= next) {
                range.setEnd(node, end - offset);
                // Never move the selection to different text when Markdown structure changes.
                if (range.toString() !== previous.text) return;
                if (previous.backwards)
                    selection.setBaseAndExtent(
                        range.endContainer,
                        range.endOffset,
                        range.startContainer,
                        range.startOffset,
                    );
                else
                    selection.setBaseAndExtent(
                        range.startContainer,
                        range.startOffset,
                        range.endContainer,
                        range.endOffset,
                    );
                return;
            }
            offset = next;
        }
    }
    render() {
        return (
            <div
                ref={this.#root}
                className="ask-assistant-body markdown min-w-0"
                data-ask-read-only={this.props.readOnly || undefined}
            >
                {splitMarkdownBlocks(this.props.text).map((block, index) => (
                    <MarkdownBlock
                        key={index}
                        content={block}
                        readOnly={this.props.readOnly}
                    />
                ))}
            </div>
        );
    }
}
