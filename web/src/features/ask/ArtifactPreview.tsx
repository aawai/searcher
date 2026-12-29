import { useMemo } from "react";
import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import mermaidUrl from "mermaid/dist/mermaid.min.js?url";
import rendererUrl from "./artifact-diagram.js?url&no-inline";
import { prepareSvgPreview } from "./svg-preview.ts";
import "../../components/searcher/markdown.css";

const escapeText = (s: string) =>
    s
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
function Mermaid({ code }: { code: string }) {
    const frame = useMemo(() => {
        const scripts = [mermaidUrl, rendererUrl].map(
            (url) => new URL(url, window.location.href).href,
        );
        return (
            "<!doctype html><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; img-src data:; script-src " +
            scripts.map((url) => escapeText(url.split("?")[0])).join(" ") +
            '"><body style="background:white"><div id="diagram">' +
            escapeText(code) +
            "</div>" +
            scripts
                .map((url) => '<script src="' + escapeText(url) + '"></script>')
                .join("")
        );
    }, [code]);
    return (
        <iframe
            className="w-full border-0 bg-white"
            height="360"
            title="Mermaid 图表"
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            srcDoc={frame}
        />
    );
}
function Svg({ code }: { code: string }) {
    const result = prepareSvgPreview("svg", code);
    return result.ok ? (
        <img
            alt="SVG 图形"
            className="max-h-96 max-w-full"
            src={
                "data:image/svg+xml;charset=utf-8," +
                encodeURIComponent(result.sanitized)
            }
        />
    ) : (
        <pre>{code}</pre>
    );
}
export default function ArtifactPreview({ body }: { body: string }) {
    if (body.trimStart().startsWith("<svg")) return <Svg code={body} />;
    return (
        <div className="markdown artifact-preview">
            <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                rehypePlugins={[rehypeSanitize]}
                skipHtml
                components={{
                    img: ({ alt }) => <span>{alt || "图片"}</span>,
                    a: ({ children }) => (
                        <span className="underline">{children}</span>
                    ),
                    pre: ({ children }) => (
                        <div className="overflow-x-auto">{children}</div>
                    ),
                    code: ({ className, children }) => {
                        if (typeof children !== "string")
                            return <code>{children}</code>;
                        const code = children;
                        if (className === "language-mermaid")
                            return <Mermaid code={code} />;
                        if (className === "language-svg")
                            return <Svg code={code} />;
                        return className || code.includes("\n") ? (
                            <pre>
                                <code>{code}</code>
                            </pre>
                        ) : (
                            <code>{children}</code>
                        );
                    },
                }}
            >
                {body}
            </ReactMarkdown>
        </div>
    );
}
