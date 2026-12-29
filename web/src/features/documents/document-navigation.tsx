import { createContext, useState } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import type { ReadingPoint } from "./document-reading.ts";

interface Visit {
    id: string;
    point?: ReadingPoint;
}
export const DocumentVisit = createContext<Visit | null>(null);

interface Trail {
    userId: string;
    active: string | null;
    visits: Visit[];
    index: number;
    pending?: Visit;
}

// Only a committed route change moves the cursor. A blocked leave, failed save
// or delayed navigation must not discard the forward branch.
export function visitDocument(
    trail: Trail,
    userId: string,
    id: string | null,
): Trail {
    if (trail.userId !== userId)
        trail = { userId, active: null, visits: [], index: -1 };
    if (id === trail.active) return trail;
    if (!id) return { ...trail, active: null, pending: undefined };
    if (trail.pending?.id === id) {
        return {
            userId,
            active: id,
            visits: trail.visits,
            index: trail.visits.indexOf(trail.pending),
        };
    }
    if (trail.visits[trail.index]?.id === id)
        return { ...trail, active: id, pending: undefined };
    const visits = trail.visits.slice(
        Math.max(0, trail.index - 48),
        trail.index + 1,
    );
    visits.push({ id });
    return { userId, active: id, visits, index: visits.length - 1 };
}

export function useDocumentTrail(
    userId: string,
    id: string | null,
    open: (id: string) => Promise<boolean>,
) {
    const [previous, setTrail] = useState<Trail>({
        userId,
        active: null,
        visits: [],
        index: -1,
    });
    const trail = visitDocument(previous, userId, id);
    if (previous !== trail) setTrail(trail);
    const go = async (pending: Visit) => {
        if (trail.pending) return;
        setTrail({ ...trail, pending });
        let opened = false;
        try {
            opened = await open(pending.id);
        } finally {
            if (!opened) {
                setTrail((current) =>
                    current.pending === pending
                        ? { ...current, pending: undefined }
                        : current,
                );
            }
        }
    };
    const back = trail.visits[trail.index - 1];
    const forward = trail.visits[trail.index + 1];
    return {
        visit: id ? trail.visits[trail.index] : null,
        controls:
            id && (back || forward) ? (
                <>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="window-frame__button touch-target"
                        data-document-travel="back"
                        aria-label="返回上一篇文档"
                        title="返回上一篇文档"
                        disabled={!back || !!trail.pending}
                        onClick={() => void go(back)}
                    >
                        <ArrowLeft className="icon-sm" />
                    </Button>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="window-frame__button touch-target"
                        data-document-travel="forward"
                        aria-label="前进到下一篇文档"
                        title="前进到下一篇文档"
                        disabled={!forward || !!trail.pending}
                        onClick={() => void go(forward)}
                    >
                        <ArrowRight className="icon-sm" />
                    </Button>
                </>
            ) : null,
    };
}
