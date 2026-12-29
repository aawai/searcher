import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button.tsx";
import { useLocation, useNavigate } from "react-router-dom";
import { useAppState } from "../../app/state.tsx";
import { authPath, routes } from "../../app/routes.ts";
import { LoadingState } from "../../components/searcher/semantic.tsx";
import { PageShell } from "../../components/searcher/PageShell.tsx";
import {
    sharedNote,
    type SharedNoteHandoff,
    type SharedNote,
    stashSharedNote,
    takeSharedNote,
} from "./share-capture.ts";

/**
 * The manifest's GET share target. The shared fields leave the address bar at
 * once; a signed-in user continues to home, which records the note with the
 * quick-capture undo. A guest signs in first: the share waits in this tab's
 * sessionStorage and `/share` (without fields) picks it up afterwards.
 */
export function SharePage() {
    const { user } = useAppState();
    const location = useLocation();
    const navigate = useNavigate();
    const handled = useRef(false);
    const [failed, setFailed] = useState<SharedNote>();
    useEffect(() => {
        if (handled.current) return;
        handled.current = true;
        const stashed = takeSharedNote();
        const note = location.search
            ? sharedNote(new URLSearchParams(location.search))
            : stashed;
        if (!note) {
            void navigate(routes.home, { replace: true });
            return;
        }
        if (!user) {
            if (!stashSharedNote(note)) {
                setFailed(note);
                void navigate(routes.share, { replace: true });
                return;
            }
            void navigate(
                authPath("login", { pathname: routes.share, search: "" }),
                { replace: true },
            );
            return;
        }
        const handoff: SharedNoteHandoff = {
            sharedNote: note,
            ownerId: user.id,
        };
        void navigate(routes.home, { replace: true, state: handoff });
    }, [location.search, navigate, user]);
    return (
        <PageShell archetype="utility">
            {failed ? (
                <div className="mx-auto flex max-w-lg flex-col gap-3 p-4">
                    <p role="alert">
                        本机存储不可用。请先复制分享内容，再登录或重试。
                    </p>
                    <div
                        className="max-h-[50dvh] overflow-auto whitespace-pre-wrap break-words"
                        tabIndex={0}
                    >
                        {[failed.title, failed.body]
                            .filter(Boolean)
                            .join("\n\n")}
                    </div>
                    <Button
                        onClick={() => {
                            if (!stashSharedNote(failed)) return;
                            void navigate(
                                authPath("login", {
                                    pathname: routes.share,
                                    search: "",
                                }),
                                { replace: true },
                            );
                        }}
                    >
                        重试并登录
                    </Button>
                </div>
            ) : (
                <LoadingState>正在记录…</LoadingState>
            )}
        </PageShell>
    );
}
