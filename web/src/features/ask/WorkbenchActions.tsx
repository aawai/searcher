import { Checkbox } from "../../components/ui/checkbox.tsx";
import { useEffect, useMemo, useState } from "react";
import { useAiAccess } from "./ai-access.tsx";
import { sourceAiRange } from "../documents/editor-ai-range.ts";
import type { MessageContext } from "@shared/ai/context.ts";
import type { AiSpace, SpaceSummary } from "@shared/ai/spaces.ts";
import {
    DOCUMENT_TITLE_MAX_LENGTH,
    type DocumentDto,
    type DocumentPageDto,
} from "@shared/documents.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
} from "../../components/ui/dialog.tsx";
import { Textarea } from "../../components/ui/textarea.tsx";
import { Input } from "../../components/ui/input.tsx";
import { usePageHost } from "../../app/page-host.tsx";
import { routes } from "../../app/routes.ts";
import {
    MAX_MENTIONED_NOTES,
    type MentionedNoteItem,
} from "./NoteMentionPicker.tsx";
import {
    buildNoteMarkdown,
    deriveSuggestedNoteTitle,
    useArtifactSave,
    useArtifactSession,
    formatSaveToNoteError,
} from "./save-to-note.ts";
import { useSpaceResource } from "./space-resource.ts";
import type { SourceCitation } from "./types.ts";
import {
    templates,
    variables,
    fillTemplate,
    todoLines,
    parseSnippet,
    workbenchDocument,
    type WorkbenchDraft,
} from "../omnibox/workbench.ts";
export type { WorkbenchDraft };

interface WorkbenchProps {
    onClose: () => void;
    draft: string;
    spaceId?: string | null;
    notes?: readonly MentionedNoteItem[];
    lockedSpace?: boolean;
    toolsLocked?: boolean;
    onApply: (value: WorkbenchDraft) => void;
}
type Panel = "templates" | "documents" | "snippets" | "current" | "spaces";
interface Template {
    name: string;
    body: string;
    image?: boolean;
    spaceId?: string;
}
const row = "flex flex-wrap items-center gap-1";
const column = "flex min-w-0 flex-col gap-2";
const muted = "text-[var(--muted)] text-sm";
function duplicateNumbers<T extends { id: string }>(items: readonly T[], key: (item: T) => string) {
    const last = new Map<string, string>();
    const numbers = new Map<string, number>();
    for (const item of items) {
        const name = key(item);
        const previous = last.get(name);
        if (previous !== undefined) {
            const position = numbers.get(previous) ?? 1;
            if (position === 1) numbers.set(previous, position);
            numbers.set(item.id, position + 1);
        }
        last.set(name, item.id);
    }
    return numbers;
}

function SpaceChoice({
    spaces,
    labels,
    value,
    onChange,
}: {
    spaces: AiSpace[];
    labels: ReadonlyMap<string, string>;
    value?: string;
    onChange: (value?: string) => void;
}) {
    return (
        <div className={column}>
            <Button
                variant="ghost"
                aria-pressed={!value}
                onClick={() => onChange()}
            >
                独立对话{!value ? " ✓" : ""}
            </Button>
            {spaces.map((space) => (
                <Button
                    key={space.id}
                    variant="ghost"
                    className="min-h-11 h-auto whitespace-normal break-all"
                    data-ask-space-id={space.id}
                    aria-pressed={value === space.id}
                    onClick={() => onChange(space.id)}
                >
                    {labels.get(space.id) ?? space.name}
                    {space.id === value ? " ✓" : ""}
                </Button>
            ))}
        </div>
    );
}

function DocumentChoices({
    snippets,
    onChoose,
    disabled,
}: {
    snippets: boolean;
    onChoose: (id: string) => void;
    disabled: boolean;
}) {
    const [query, setQuery] = useState("");
    const [term, setTerm] = useState("");
    const [pages, setPages] = useState<string[]>([]);
    useEffect(() => {
        const timer = setTimeout(() => {
            setTerm(query.trim());
            setPages([]);
        }, 200);
        return () => clearTimeout(timer);
    }, [query]);
    const params = new URLSearchParams({ limit: "12" });
    if (snippets) params.set("scope", "snippets");
    else if (term) params.set("q", term);
    else params.set("scope", "recent");
    const cursor = pages.at(-1);
    if (cursor) params.set("cursor", cursor);
    const list = useSpaceResource<DocumentPageDto>(
        "/api/documents" + (term ? "/search" : "") + "?" + params,
        0,
    );
    const items = list.data?.items.filter(
        (item) => !item.isLocked && !item.locked,
    );
    const next = list.data?.nextCursor;
    const duplicates = duplicateNumbers(items ?? [], (doc) => doc.displayTitle);
    return (
        <div className={column}>
            {!snippets && (
                <Input
                    aria-label="搜索文档"
                    placeholder="搜索文档标题或内容"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                />
            )}
            {list.error && (
                <p role="alert">
                    {list.error}{" "}
                    <Button variant="ghost" onClick={list.refresh}>
                        重试
                    </Button>
                </p>
            )}
            {list.loading && <span role="status">正在加载…</span>}
            {items?.length === 0 && (
                <span className={muted}>
                    {snippets
                        ? "片段库中没有可用片段。可将回答存为片段，在正文中用 {{变量名}} 标记填空。"
                        : "没有可引用的文档"}
                </span>
            )}
            {items?.map((doc) => (
                <Button
                    variant="ghost"
                    disabled={disabled || query.trim() !== term}
                    key={doc.id}
                    data-ask-document-id={doc.id}
                    onClick={() => onChoose(doc.id)}
                    className="h-auto min-h-11 flex-col items-start text-left gap-0"
                >
                    <span className="max-w-full whitespace-normal break-all">
                        {doc.displayTitle}
                        {duplicates.has(doc.id) && " · 文档 " + duplicates.get(doc.id)}
                    </span>
                    <span className={muted + " max-w-full truncate"}>
                        {doc.notebookName ??
                            (doc.kind === "snippet" ? "片段库" : "文档库")}
                        {duplicates.has(doc.id) && doc.snippet && " · " + doc.snippet}
                    </span>
                </Button>
            ))}
            <div className={row}>
                {pages.length > 0 && (
                    <Button
                        variant="ghost"
                        onClick={() => setPages(pages.slice(0, -1))}
                    >
                        上一页
                    </Button>
                )}
                {next && (
                    <Button
                        variant="ghost"
                        onClick={() => setPages([...pages, next])}
                    >
                        下一页
                    </Button>
                )}
            </div>
        </div>
    );
}

function TemplateEditor({
    template,
    input,
    onCancel,
    onUse,
}: {
    template: Template;
    input: string;
    onCancel: () => void;
    onUse: (draft: string) => void;
}) {
    const keys = variables(template.body);
    const [fields, setFields] = useState(() => new Map([
        ["目标语言", "中文"],
        ["对比维度", "共同点、差异和适用条件"],
    ]));
    // Only one variable can use the workbench draft; a custom snippet may use both.
    const primary = keys.includes("内容") ? "内容" : keys.find((key) => key === "画面描述");
    const parameters = keys.filter((key) => key !== primary);
    const values = primary ? new Map(fields).set(primary, input) : fields;
    const result = fillTemplate(template.body, values);
    const draft = primary ? result : [result, input].filter(Boolean).join("\n");
    return (
        <div className={column}>
            <strong className="break-all">/{template.name}</strong>
            {parameters.map((key) => (
                <label key={key}>
                    {key}
                    <Textarea
                        rows={2}
                        value={fields.get(key) ?? ""}
                        onChange={(e) =>
                            setFields(new Map(fields).set(key, e.target.value))
                        }
                    />
                </label>
            ))}
            <div
                className="whitespace-pre-wrap break-words max-h-44 overflow-y-auto"
                aria-label="填入预览"
            >
                {draft}
            </div>
            <div className={row}>
                <Button variant="ghost" onClick={onCancel}>
                    返回
                </Button>
                <Button
                    disabled={!template.image && !draft.trim()}
                    data-ask-action="template-apply"
                    onClick={() => onUse(draft)}
                >
                    填入草稿
                </Button>
            </div>
        </div>
    );
}


export default function WorkbenchDialog(props: WorkbenchProps) {
    const session = useArtifactSession();
    if (session === null) return null;
    return <Workbench key={session?.generation} {...props} events={session?.documentEvents} />;
}

function Workbench({
    draft,
    spaceId,
    notes = [],
    lockedSpace,
    toolsLocked,
    onClose,
    onApply,
    events,
}: WorkbenchProps & { events?: NonNullable<ReturnType<typeof useArtifactSession>>["documentEvents"] }) {
    const can = useAiAccess();
    const canChooseSpace = can("spaces", "send");
    const canUseKnowledge = can("knowledge", "send");
    const canImage = can("images", "send");
    const [text, setText] = useState(draft === "/" ? "" : draft);
    const [refs, setRefs] = useState<Array<MentionedNoteItem & { withdrawn?: boolean }>>(() => [...notes]);
    const [accessRevision, setAccessRevision] = useState(0);
    const [space, setSpace] = useState<string | undefined>(
        spaceId ?? undefined,
    );
    const [tool, setTool] = useState<WorkbenchDraft["tool"]>();
    const [image, setImage] = useState(false);
    const [panel, setPanel] = useState<Panel>(
        draft.startsWith("@空间") && canChooseSpace && !lockedSpace
            ? "spaces"
            : draft.startsWith("@当前文档")
              ? "current"
              : draft.startsWith("@文档")
                ? "documents"
                : "templates",
    );
    const [template, setTemplate] = useState<Template>();
    const [selected, setSelected] = useState<string>();
    const [range, setRange] = useState<{ start: number; end: number }>();
    const [issue, setIssue] = useState("");
    const spaces = useSpaceResource<SpaceSummary[]>(
        canChooseSpace ? "/api/ai/spaces" : null,
        0,
    );
    const availableSpaces = useMemo(() => {
        if (!canChooseSpace) return;
        return canUseKnowledge ? spaces.data : spaces.data?.filter((s) => s.sourceCount === 0);
    }, [canChooseSpace, canUseKnowledge, spaces.data]);
    const [current] = useState(workbenchDocument);
    const docId = panel === "current" ? current : selected;
    const doc = useSpaceResource<DocumentDto>(
        docId ? "/api/documents/" + encodeURIComponent(docId) : null,
        0,
    );
    useEffect(() => {
        if (!events) return;
        const withdraw = (id?: string) => {
            // Unmount list requests and the preview even if their GET returns
            // after revocation. Keep the user's own unsent question intact.
            setAccessRevision((n) => n + 1);
            if (docId && (!id || docId === id)) {
                setSelected(undefined);
                setRange(undefined);
                setTemplate(undefined);
                setPanel((current) => current === "current" ? "documents" : current);
                setIssue("文档已不可用，请重新选择。");
            }
            setRefs((items) => items.some((item) => !id || item.id === id)
                ? items.map((item) => id && item.id !== id ? item : {
                    id: item.id, displayTitle: "失效的文档引用", withdrawn: true,
                })
                : items);
        };
        const stopUpdate = events.subscribeAll(({ documentId, restricted }) => {
            if (restricted) withdraw(documentId);
        });
        const stopLock = events.subscribeLock(({ documentId }) => withdraw(documentId));
        return () => { stopUpdate(); stopLock(); };
    }, [docId, events]);
    const labels = useMemo(() => {
        const items = availableSpaces ?? [];
        const numbers = duplicateNumbers(items, (s) => s.name);
        const result = new Map<string, string>();
        for (const item of items) {
            const number = numbers.get(item.id);
            if (number) result.set(item.id, `${item.name} · 空间 ${number} · ${item.conversationCount} 个对话`);
        }
        return result;
    }, [availableSpaces]);
    const noteNumbers = useMemo(() => duplicateNumbers(refs, (note) => note.displayTitle), [refs]);
    const activeSpace = availableSpaces?.find((s) => s.id === space);
    const source = doc.data;
    const snippet =
        source && panel === "snippets"
            ? parseSnippet(
                  source.kind === "snippet"
                      ? source.body
                      : (source.primaryCommand ?? source.body),
              )
            : undefined;
    const binding = snippet?.spaceId;
    const bound = availableSpaces?.find((s) => s.id === binding);
    const unavailable =
        binding && (!bound || (lockedSpace && binding !== space));
    function show(next: Panel) {
        setPanel(next);
        setSelected(undefined);
        setRange(undefined);
        setTemplate(undefined);
        setIssue("");
    }
    function addDocument(item: DocumentDto) {
        const rest = refs.filter((n) => n.id !== item.id);
        if (rest.length >= MAX_MENTIONED_NOTES) {
            setIssue(
                "最多引用 " + MAX_MENTIONED_NOTES + " 份文档，请先移除一份。",
            );
            return;
        }
        const raw = range && sourceAiRange(item.body, range.start, range.end);
        setRefs([
            ...rest,
            {
                id: item.id,
                version: item.version,
                displayTitle: item.displayTitle,
                ...(raw && { start: raw.start, end: raw.end }),
            },
        ]);
        setText(text.replace(/^@(?:当前文档|文档)(?:\s+|$)/u, ""));
        show("documents");
    }
    const marker = /^\/(\S+)(?:\s+|$)/u.exec(text);
    const availableTemplates = canImage
        ? templates
        : templates.filter((t) => !t.image);
    const actions = marker
        ? availableTemplates.filter((t) => t.name.startsWith(marker[1]))
        : availableTemplates;
    return (
        <Dialog
            open
            onOpenChange={(value) => {
                if (!value) onClose();
            }}
        >
            <DialogContent
                className="max-h-[90dvh] flex flex-col gap-3"
                scrollable
            >
                <DialogHeader>
                    <DialogTitle>AI 工作台</DialogTitle>
                </DialogHeader>
                <div className={column + " overflow-y-auto p-1"}>
                    <Textarea
                        rows={3}
                        aria-label="工作台草稿"
                        data-ask-action="workbench-draft"
                        placeholder="输入问题，或选择 / 快捷操作"
                        value={text}
                        onChange={(e) => setText(e.target.value)}
                    />
                    <div className={row}>
                        {canChooseSpace && !lockedSpace && (
                            <Button
                                variant="ghost"
                                onClick={() => show("spaces")}
                            >
                                @空间
                            </Button>
                        )}
                        <Button
                            variant="ghost"
                            onClick={() => show("documents")}
                        >
                            @文档
                        </Button>
                        {current && (
                            <Button
                                variant="ghost"
                                onClick={() => show("current")}
                            >
                                @当前文档
                            </Button>
                        )}
                        <Button
                            variant="ghost"
                            onClick={() => show("templates")}
                        >
                            / 快捷操作
                        </Button>
                        <Button
                            variant="ghost"
                            onClick={() => show("snippets")}
                        >
                            / 片段
                        </Button>
                    </div>
                    {space && (
                        <p className="break-all">
                            空间：
                            {(activeSpace && (labels.get(activeSpace.id) ?? activeSpace.name)) ??
                                (spaces.loading ? "加载中…" : "不可用")}
                        </p>
                    )}
                    {refs.map((note) => (
                        <Button
                            variant="outline"
                            className="min-h-11 h-auto whitespace-normal break-all"
                            key={note.id}
                            onClick={() =>
                                setRefs(refs.filter((n) => n.id !== note.id))
                            }
                        >
                            移除 {note.displayTitle}
                            {noteNumbers.has(note.id) && " · 引用 " + noteNumbers.get(note.id)}
                            {note.version ? " · v" + note.version : ""}
                            {note.start !== undefined
                                ? " · 选区 " + (note.start + 1) + "–" + note.end
                                : ""}
                        </Button>
                    ))}
                    {spaces.error && (
                        <p role="alert">
                            {spaces.error}
                            <Button variant="ghost" onClick={spaces.refresh}>
                                重试
                            </Button>
                        </p>
                    )}
                    {panel === "spaces" && availableSpaces && (
                        <SpaceChoice
                            spaces={availableSpaces}
                            labels={labels}
                            value={space}
                            onChange={(id) => {
                                setSpace(id);
                                setText(text.replace(/^@空间(?:\s+|$)/u, ""));
                                show("templates");
                            }}
                        />
                    )}
                    {template ? (
                        <TemplateEditor
                            template={template}
                            input={
                                marker?.[1] === template.name
                                    ? text.slice(marker[0].length)
                                    : text
                            }
                            onCancel={() => setTemplate(undefined)}
                            onUse={(value) => {
                                setText(value);
                                setImage(Boolean(template.image));
                                if (template.image) setTool(undefined);
                                if (template.spaceId)
                                    setSpace(template.spaceId);
                                show("templates");
                            }}
                        />
                    ) : panel === "templates" ? (
                        <div className={row}>
                            {(actions.length
                                ? actions
                                : availableTemplates
                            ).map((item) => (
                                <Button
                                    key={item.name}
                                    data-ask-template={
                                        item.image ? "image" : undefined
                                    }
                                    variant="outline"
                                    onClick={() => setTemplate(item)}
                                >
                                    /{item.name}
                                </Button>
                            ))}
                        </div>
                    ) : null}
                    {!template &&
                        (panel === "documents" || panel === "snippets") &&
                        !selected && (
                            <DocumentChoices
                                key={panel + ":" + accessRevision}
                                snippets={panel === "snippets"}
                                onChoose={setSelected}
                                disabled={doc.loading}
                            />
                        )}
                    {panel === "current" && !current && (
                        <p>请先打开要引用的文档。</p>
                    )}
                    {docId && !template && (
                        <div className={column}>
                            {doc.loading && <p role="status">正在读取…</p>}
                            {doc.error && (
                                <p role="alert">
                                    {doc.error}
                                    <Button
                                        variant="ghost"
                                        onClick={doc.refresh}
                                    >
                                        重试
                                    </Button>
                                </p>
                            )}
                            {source &&
                                (source.isLocked || source.locked ? (
                                    <p>文档已锁定</p>
                                ) : (
                                    <>
                                        <strong className="break-all">
                                            {source.displayTitle} · 已保存 v
                                            {source.version}
                                        </strong>
                                        {snippet ? (
                                            <>
                                                <pre className="whitespace-pre-wrap break-all max-h-44 overflow-y-auto">
                                                    {snippet.body}
                                                </pre>
                                                {binding && (
                                                    <p>
                                                        绑定空间：
                                                        {(bound && (labels.get(bound.id) ?? bound.name)) ?? (spaces.loading ? "加载中…" : "不可用")}
                                                        {unavailable
                                                            ? "。请在对应空间使用。"
                                                            : ""}
                                                    </p>
                                                )}
                                                <Button
                                                    disabled={Boolean(
                                                        unavailable,
                                                    )}
                                                    onClick={() =>
                                                        setTemplate({
                                                            name: source.displayTitle,
                                                            ...snippet,
                                                        })
                                                    }
                                                >
                                                    使用片段
                                                    {binding
                                                        ? "并选择绑定空间"
                                                        : ""}
                                                </Button>
                                            </>
                                        ) : (
                                            <>
                                                <Textarea
                                                    aria-label="文档正文，可选择要引用的部分"
                                                    readOnly
                                                    value={source.body}
                                                    rows={5}
                                                    onSelect={(event) => {
                                                        const {
                                                            selectionStart:
                                                                start,
                                                            selectionEnd: end,
                                                        } = event.currentTarget;
                                                        setRange(
                                                            start === end
                                                                ? undefined
                                                                : {
                                                                      start,
                                                                      end,
                                                                  },
                                                        );
                                                    }}
                                                />
                                                <Button
                                                    data-ask-action="reference-document"
                                                    onClick={() =>
                                                        addDocument(source)
                                                    }
                                                >
                                                    {range
                                                        ? "引用选区（" +
                                                          (range.end -
                                                              range.start) +
                                                          " 字符）"
                                                        : "引用文档"}
                                                </Button>
                                            </>
                                        )}
                                    </>
                                ))}
                            <Button
                                variant="ghost"
                                onClick={() =>
                                    show(
                                        panel === "current"
                                            ? "documents"
                                            : panel,
                                    )
                                }
                            >
                                返回列表
                            </Button>
                        </div>
                    )}
                    {issue && <p role="alert">{issue}</p>}
                    {image ? (
                        <div>
                            <Button
                                variant="outline"
                                onClick={() => setImage(false)}
                            >
                                生图 · 切回对话
                            </Button>
                            {refs.length > 0 && (
                                <p>生图不会读取文档，请先移除引用。</p>
                            )}
                        </div>
                    ) : (
                        <div className={row}>
                            {(["apps", "webSearch"] as const).map((id) => (
                                <Button
                                    key={id}
                                    variant={tool === id ? "default" : "ghost"}
                                    disabled={toolsLocked}
                                    aria-pressed={tool === id}
                                    onClick={() =>
                                        setTool(tool === id ? undefined : id)
                                    }
                                >
                                    {id === "apps"
                                        ? "只读检索应用"
                                        : "只读检索网页"}
                                </Button>
                            ))}
                        </div>
                    )}
                    <p className={muted}>
                        只填入草稿，不会立即发送。
                        {toolsLocked ? "正在保存对话设置，暂不能更改检索工具。" :
                            tool ? "提交时需确认检索权限。" : "模板不会开启工具。"}
                    </p>
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>
                        取消
                    </Button>
                    <Button
                        data-ask-action="apply-workbench"
                        disabled={
                            !!template ||
                            !!(tool && toolsLocked) ||
                            refs.some((ref) => ref.withdrawn) ||
                            Boolean(space && !activeSpace) ||
                            (image && (!canImage || refs.length > 0))
                        }
                        onClick={() =>
                            onApply({
                                draft: text,
                                notes: refs,
                                spaceId: space,
                                image,
                                tool,
                            })
                        }
                    >
                        {image ? "打开生图" : "带入对话"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

interface AnswerProps {
    conversationId: string;
    messageId: string;
    text: string;
    spaceId?: string | null;
    context?: MessageContext;
    sources?: readonly SourceCitation[];
    initialAction?: "todo" | "snippet";
    onClose?: () => void;
}
export function WorkbenchAnswerActions(props: AnswerProps) {
    const can = useAiAccess();
    const session = useArtifactSession();
    const [action, setAction] = useState(props.initialAction);
    if (session === null) return null;
    const close = () => {
        setAction(undefined);
        props.onClose?.();
    };
    return (
        <>
            {can("artifacts", "write") && !props.initialAction && (
                <>
                    <Button variant="ghost" onClick={() => setAction("todo")}>
                        提取待办
                    </Button>
                    <Button
                        variant="ghost"
                        onClick={() => setAction("snippet")}
                    >
                        存为片段
                    </Button>
                </>
            )}
            {action && (
                <SaveAction
                    key={JSON.stringify([session?.generation, session?.userId, props.messageId, action])}
                    session={session}
                    {...props}
                    action={action}
                    onClose={close}
                />
            )}
        </>
    );
}
function SaveAction({
    messageId,
    conversationId,
    text,
    spaceId,
    context,
    sources,
    action,
    onClose,
    session,
}: AnswerProps & { action: "todo" | "snippet"; onClose: () => void; session: Exclude<ReturnType<typeof useArtifactSession>, null> }) {
    const { attempt, saveAnswer, checkReceipt, matchesAttempt, forget } = useArtifactSave(session, messageId, action);
    const { navigate } = usePageHost();
    const can = useAiAccess();
    const writable = can("artifacts", "write");
    const canBind = can("spaces", "write");
    const todo = action === "todo";
    const [original] = useState(() => (todo ? todoLines(text).join("\n") : text));
    const [body, setBody] = useState(original);
    const [title, setTitle] = useState(() => deriveSuggestedNoteTitle(text));
    const [bind, setBind] = useState(false);
    const [saved, setSaved] = useState<string>();
    const [checkedVersion, setCheckedVersion] = useState<number>();
    const [untouchedReload, setUntouchedReload] = useState(!!attempt);
    const protectDraft = !!checkedVersion && !saved;
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const blocked =
        context?.mode === "strict" && context.verification !== "verified";
    function submission() {
        const content = todo
            ? body
                  .split(/\r?\n/u)
                  .map((s) => s.trim())
                  .filter(Boolean)
                  .map((line) => "- [ ] " + line)
                  .join("\n")
            : (canBind && bind && spaceId ? "@空间(" + spaceId + ")\n" : "") +
              body;
        const markdown = buildNoteMarkdown(content, sources, context);
        return {
            body: markdown,
            ...(body !== original && { source: "mixed" as const }),
            target: { mode: "create", title, kind: todo ? "doc" : "snippet", isHomeFixed: todo },
        } as const;
    }
    async function reconcile() {
        if (!attempt || busy || (session && !session.isCurrent())) return;
        setBusy(true);
        setError("");
        try {
            const receipt = await checkReceipt();
            if (session && !session.isCurrent()) return;
            setCheckedVersion(receipt.version);
            if (matchesAttempt(submission()) || untouchedReload)
                setSaved(receipt.documentId);
        } catch (e) {
            if (!session || session.isCurrent()) setError(formatSaveToNoteError(e, "create"));
        } finally {
            setBusy(false);
        }
    }
    async function save() {
        if (!writable || busy || blocked || !messageId || (session && !session.isCurrent())) return;
        setBusy(true);
        setError("");
        try {
            const receipt = await saveAnswer(submission());
            if (!session || session.isCurrent()) {
                setCheckedVersion(undefined);
                setSaved(receipt.documentId);
            }
        } catch (e) {
            if (!session || session.isCurrent()) setError(formatSaveToNoteError(e, "create"));
        } finally {
            setBusy(false);
        }
    }
    return (
        <Dialog
            open
            onOpenChange={(value) => {
                if (!value && !busy && !protectDraft) onClose();
            }}
        >
            <DialogContent scrollable>
                <DialogHeader>
                    <DialogTitle>{todo ? "提取待办" : "存为片段"}</DialogTitle>
                </DialogHeader>
                {saved ? (
                    <div className={column}>
                        <p role="status">{checkedVersion ? `已核对上次提交（v${checkedVersion}）` : `已保存「${title}」`}</p>
                        <Button
                            onClick={() => {
                                if (session && !session.isCurrent()) return;
                                onClose();
                                void navigate(routes.home, {
                                    state: { openDocumentId: saved },
                                });
                            }}
                        >
                            打开{todo ? "待办文档" : "片段"}
                        </Button>
                        <Button
                            variant="ghost"
                            onClick={() => {
                                onClose();
                                void navigate(
                                    routes.askConversation(conversationId) +
                                        "?message=" +
                                        encodeURIComponent(messageId),
                                );
                            }}
                        >
                            返回原回答
                        </Button>
                    </div>
                ) : (
                    <div className={column}>
                        <Input
                            aria-label="标题"
                            maxLength={DOCUMENT_TITLE_MAX_LENGTH}
                            value={title}
                            disabled={busy}
                            onValueChange={(value) => { setTitle(value); setUntouchedReload(false); }}
                        />
                        <label>
                            {todo
                                ? "每行一项，确认后将固定到首页"
                                : "片段正文，可用 {{变量名}} 标记填空"}
                            <Textarea
                                rows={8}
                                value={body}
                                disabled={busy}
                                onValueChange={(value) => { setBody(value); setUntouchedReload(false); }}
                            />
                        </label>
                        {canBind && !todo && spaceId && (
                            <label className={row}>
                                <Checkbox
                                    checked={bind}
                                    disabled={busy}
                                    onCheckedChange={(next) => { setBind(next); setUntouchedReload(false); }}
                                />
                                绑定当前空间
                            </label>
                        )}
                        {protectDraft && <p role="status">已核对上次提交（v{checkedVersion}）。当前草稿未提交，可继续编辑。</p>}
                        {attempt && (
                            <p role="status">保存结果待核实。请核对上次提交，或用原内容重试。放弃核对不会撤销已完成的写入。</p>
                        )}
                        {blocked && <p role="alert">请先核验引用。</p>}
                        {error && <p role="alert">{error}</p>}
                    </div>
                )}
                <DialogFooter>
                    <Button variant="ghost" disabled={busy} onClick={onClose}>
                        {saved ? "关闭" : protectDraft ? "丢弃草稿" : "取消"}
                    </Button>
                    {attempt && (
                        <Button variant="outline" disabled={busy} onClick={() => void reconcile()}>
                            核对上次提交
                        </Button>
                    )}
                    {attempt && (
                        <Button variant="ghost" disabled={busy} onClick={() => { void forget(); onClose(); }}>
                            放弃核对
                        </Button>
                    )}
                    {writable && !saved && (
                        <Button
                            disabled={
                                busy || blocked || !title.trim() || !body.trim()
                            }
                            onClick={save}
                        >
                            {busy ? "保存中…" : "保存"}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
