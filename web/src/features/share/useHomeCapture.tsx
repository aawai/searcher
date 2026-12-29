import { useEffect, useRef, useState, type ComponentProps } from "react";
import { Button } from "../../components/ui/button.tsx";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import {
    captureChanged,
    forgetCapture,
    newCapture,
    pendingCaptures,
    runCapture,
    type Capture,
    type CaptureSession,
} from "./capture-operation.ts";
import type { SharedNote } from "./share-capture.ts";

interface CaptureView {
    session: CaptureSession;
    note: SharedNote;
    pending?: Capture;
    failure?: Error;
    onSaved?: () => void;
}

type CaptureModule = typeof import("./CaptureDialog.tsx");

// The journal and original text must outlive a failed chunk load, including
// when the user received a share just as the network went offline.
function CaptureWindow(props: ComponentProps<CaptureModule["CaptureDialog"]>) {
    const [loaded, setLoaded] = useState<CaptureModule>();
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        if (failed) return;
        let active = true;
        void import("./CaptureDialog.tsx").then(
            (module) => { if (active) setLoaded(module); },
            () => { if (active) setFailed(true); },
        );
        return () => { active = false; };
    }, [failed]);
    if (loaded) return <loaded.CaptureDialog {...props} />;
    if (!failed) return <span role="status" className="sr-only">正在打开保存窗口…</span>;
    return (
        <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }}>
            <DialogContent scrollable>
                <DialogHeader>
                    <DialogTitle>无法打开保存窗口</DialogTitle>
                </DialogHeader>
                <p role="alert">请检查网络后重试。关闭前可先复制原文。</p>
                <pre className="max-h-[45dvh] overflow-auto whitespace-pre-wrap break-words select-text">{props.note.body}</pre>
                <Button onClick={() => setFailed(false)}>重新加载</Button>
            </DialogContent>
        </Dialog>
    );
}

export function useHomeCapture(
    session: CaptureSession,
    confirmed: boolean,
    openDocument: (id: string) => void,
) {
    const [choosing, setChoosing] = useState(false);
    const [view, setView] = useState<CaptureView>();
    const [pending, setPending] = useState<Capture[]>([]);
    const editing = useRef<string | undefined>(undefined);
    const [reload, setReload] = useState(0);
    const memory = useRef(new Map<string, Capture>());
    const completions = useRef(new Map<string, () => void>());
    const owner = session.userId;
    useEffect(() => {
        if (!owner || !confirmed) return;
        let seq = 0;
        const refresh = () => {
            const request = ++seq;
            void pendingCaptures(owner).then(
                (items) => {
                    if (request !== seq || !session.isCurrent()) return;
                    const all = new Map(
                        items.map((item) => [item.requestId, item]),
                    );
                    for (const item of memory.current.values())
                        all.set(item.requestId, item);
                    setPending([...all.values()]);
                },
                () => {
                    if (request !== seq || !session.isCurrent()) return;
                    setPending([...memory.current.values()]);
                },
            );
        };
        refresh();
        window.addEventListener(captureChanged, refresh);
        window.addEventListener("focus", refresh);
        return () => {
            seq++;
            window.removeEventListener(captureChanged, refresh);
            window.removeEventListener("focus", refresh);
        };
    }, [owner, session, confirmed, reload]);
    useEffect(
        () => () => {
            memory.current.clear();
            completions.current.clear();
            setView(undefined);
            setChoosing(false);
            setPending([]);
        },
        [session],
    );

    function append(note: SharedNote, onSaved?: () => void) {
        const pending =
            onSaved &&
            [...memory.current.values()].find(
                (item) => completions.current.get(item.requestId) === onSaved,
            );
        editing.current = pending?.requestId;
        setView({ session, note: pending?.note ?? note, onSaved, pending });
    }
    async function create(note: SharedNote, onSaved?: () => void) {
        if (!owner || !session.isCurrent()) return;
        if (onSaved && [...completions.current.values()].includes(onSaved)) {
            append(note, onSaved);
            return;
        }
        const item = newCapture(owner, note, "manual");
        try {
            const result = await runCapture(session, item);
            await forgetCapture(item);
            if (session.isCurrent()) return result.doc;
        } catch (error) {
            if (!session.isCurrent()) return;
            memory.current.set(item.requestId, item);
            if (onSaved) completions.current.set(item.requestId, onSaved);
            editing.current = item.requestId;
            setView({
                session,
                note,
                pending: item,
                onSaved,
                failure: error instanceof Error ? error : undefined,
            });
        }
    }
    function resume(item: Capture) {
        editing.current = item.requestId;
        setChoosing(false);
        setView({
            session,
            note: item.note,
            pending: item,
            onSaved: completions.current.get(item.requestId),
        });
    }
    const next = pending.find((item) => item.userId === owner);
    const controls =
        !owner || !confirmed ? null : view?.session === session ? (
            <CaptureWindow
                key={view.pending?.requestId ?? "capture"}
                session={session}
                note={view.note}
                failure={view.failure}
                pending={view.pending}
                source={view.pending?.source ?? "manual"}
                onOpenDocument={openDocument}
                onSaved={view.onSaved}
                onPending={(item) => {
                    if (!session.isCurrent()) return;
                    if (editing.current) {
                        memory.current.delete(editing.current);
                        completions.current.delete(editing.current);
                    }
                    editing.current = item?.requestId;
                    if (item) {
                        memory.current.set(item.requestId, item);
                        if (view.onSaved)
                            completions.current.set(
                                item.requestId,
                                view.onSaved,
                            );
                    }
                }}
                onClose={() => {
                    editing.current = undefined;
                    setView(undefined);
                    setReload((n) => n + 1);
                }}
            />
        ) : next ? (
            <>
                <Button
                    className="fixed bottom-4 left-4 z-10"
                    variant="outline"
                    onClick={() =>
                        pending.length === 1 ? resume(next) : setChoosing(true)
                    }
                >
                    核对未同步记录（{pending.length}）
                </Button>
                {choosing && (
                    <Dialog open onOpenChange={setChoosing}>
                        <DialogContent>
                            <DialogHeader>
                                <DialogTitle>选择未同步记录</DialogTitle>
                            </DialogHeader>
                            <div className="flex max-h-[60dvh] min-w-0 flex-col overflow-y-auto">
                                {pending.map((item) => (
                                    <Button
                                        key={item.requestId}
                                        variant="ghost"
                                        className="min-h-11 shrink-0 justify-start"
                                        onClick={() => resume(item)}
                                    >
                                        <span>
                                            {item.undo
                                                ? "撤销追加"
                                                : item.target
                                                  ? "追加"
                                                  : "新建"}
                                        </span>
                                        <span className="truncate">
                                            {item.note.title ||
                                                item.note.body.slice(0, 80)}
                                        </span>
                                    </Button>
                                ))}
                            </div>
                        </DialogContent>
                    </Dialog>
                )}
            </>
        ) : null;
    return { append, create, controls };
}
