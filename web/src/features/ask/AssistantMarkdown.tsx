import {
    type ReactNode,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { Check, Code2, Copy, Download, Eye, Maximize2 } from "lucide-react";
import ReactMarkdown from "react-markdown";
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
import { prepareSvgPreview } from "./svg-preview.ts";
import "../../components/searcher/markdown.css";
import "./ask-answer.css";

export { computeHorizontalOverflow };

function useHorizontalOverflowFade(wrapRef: React.RefObject<HTMLElement | null>) {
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
}: {
    className?: string;
    lang: string;
    code: string;
}) {
    const wrapRef = useRef<HTMLDivElement>(null);
    const preRef = useHorizontalOverflowFade(wrapRef);
    return (
        <div ref={wrapRef} className="ask-codeblock__body">
            <pre
                ref={preRef as React.RefObject<HTMLPreElement>}
                className="ask-codeblock__pre"
                tabIndex={0}
                role="region"
                aria-label="代码块"
            >
                <HighlightedCode className={className} lang={lang} code={code} />
            </pre>
        </div>
    );
}

function ScrollableTable({ children }: { children?: ReactNode }) {
    const wrapRef = useRef<HTMLDivElement>(null);
    const scrollRef = useHorizontalOverflowFade(wrapRef);
    return (
        <div ref={wrapRef} className="ask-table-wrap">
            <div
                ref={scrollRef as React.RefObject<HTMLDivElement>}
                className="ask-table-scroll"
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
            <div className="ask-codeblock__header">
                <div className="ask-codeblock__header-left">
                    <span className="ask-codeblock__lang">
                        {lang || "svg"}
                    </span>
                    <div
                        ref={svgTabsRef}
                        className="ask-svg-preview__tabs"
                        role="group"
                        aria-label="SVG 视图切换"
                    >
                        <button
                            type="button"
                            className="ask-svg-preview__tab"
                            aria-pressed={showPreview}
                            disabled={renderFailed}
                            onClick={() => setMode("preview")}
                        >
                            <Eye
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>预览</span>
                        </button>
                        <button
                            type="button"
                            className="ask-svg-preview__tab"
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
                <div className="ask-codeblock__actions">
                    {showPreview && (
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setLightboxOpen(true)}
                            className="ask-codeblock__copy-btn"
                            aria-label="放大查看 SVG 图像"
                        >
                            <Maximize2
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
                        <Download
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
                        <CopyIcon
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>{copied ? "已复制" : "复制"}</span>
                    </Button>
                </div>
            </div>
            {copyError && (
                <p role="alert" className="ask-codeblock__error">
                    复制失败
                </p>
            )}
            {renderFailed && (
                <p role="status" className="ask-svg-preview__fallback-note">
                    SVG 渲染失败，已切换至源码
                </p>
            )}
            {showPreview && blobUrl
                ? (
                    <div
                        className="ask-svg-preview__stage"
                        role="region"
                        aria-label="SVG 图像预览区域"
                    >
                        <button
                            type="button"
                            className="ask-svg-preview__canvas-btn"
                            onClick={() => setLightboxOpen(true)}
                            aria-label="点击放大查看 SVG 图像"
                        >
                            <img
                                src={blobUrl}
                                alt="SVG 图像预览"
                                className="ask-svg-preview__img"
                                onError={() => {
                                    setRenderFailed(true);
                                    setMode("code");
                                }}
                            />
                        </button>
                    </div>
                )
                : (
                    <ScrollableCodePre
                        className={className}
                        lang={lang || "svg"}
                        code={rawText}
                    />
                )}

            <Dialog open={lightboxOpen} onOpenChange={setLightboxOpen}>
                <DialogContent className="ask-svg-lightbox">
                    <DialogHeader>
                        <DialogTitle>SVG 图像预览</DialogTitle>
                    </DialogHeader>
                    <div className="ask-svg-lightbox__body">
                        {blobUrl && (
                            <img
                                src={blobUrl}
                                alt="SVG 图像放大预览"
                                className="ask-svg-lightbox__img"
                            />
                        )}
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}

function CodeBlock({
    className,
    children,
}: {
    className?: string;
    children?: React.ReactNode;
}) {
    const [copied, setCopied] = useState(false);
    const [copyError, setCopyError] = useState(false);
    const match = /language-(\w+)/.exec(className || "");
    const lang = match ? match[1] : "";
    const rawText = String(children ?? "");
    const rawCode = rawText.replace(/\n$/, "");
    const svgPreview = useMemo(
        () => prepareSvgPreview(lang, rawCode),
        [lang, rawCode],
    );

    if (!match && !rawText.includes("\n")) {
        return <code className="ask-inline-code">{children}</code>;
    }

    if (svgPreview.ok) {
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
            <div className="ask-codeblock__header">
                <span className="ask-codeblock__lang">{lang}</span>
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
                <p role="alert" className="ask-codeblock__error">
                    复制失败
                </p>
            )}
            <ScrollableCodePre
                className={className}
                lang={lang}
                code={rawText}
            />
        </div>
    );
}

/** Assistant answer body, shared by the Ask thread and the home answer card. */
export function AssistantMarkdown({ text }: { text: string }) {
    return (
        <div className="ask-assistant-body markdown">
            <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                rehypePlugins={[rehypeSanitize]}
                components={{
                    pre: ({ children }) => <>{children}</>,
                    code: CodeBlock,
                    table: ({ children }) => (
                        <ScrollableTable>{children}</ScrollableTable>
                    ),
                    a: ({ href, children }) => (
                        <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="ask-markdown-link"
                        >
                            {children}
                        </a>
                    ),
                }}
            >
                {text}
            </ReactMarkdown>
        </div>
    );
}
