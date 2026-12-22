import {
    createContext,
    type ReactNode,
    useContext,
} from "react";

export interface ModalRegistration {
    /** Unique identity for parent-child ordering inside the modal stack. */
    readonly id: symbol;
    /** 1-based depth in the window's modal stack (1 = bottom, >=2 = nested). */
    readonly depth: number;
    /** True when this registration is currently the top-most modal in the window. */
    readonly isTop: boolean;
    /** Marks this modal's overlay wrapper element so deeper modals can make it inert. */
    setElement: (element: HTMLElement | null) => void;
    /** Releases this modal lock and restores previous inert state. */
    release: () => void;
}

export interface WindowSurface {
    windowId: string;
    /** The `.window-frame__overlays` container inside this window. */
    overlayHost: HTMLElement | null;
    /** The owning `.window-frame` section element. */
    frameElement: HTMLElement | null;
    /** True when this window is the active foreground window. */
    active: boolean;
    /**
     * Acquires a window-scoped modal lock. Locks ONLY this window's titlebar
     * and content (never sibling windows, desktop, topbar, or dock). Nested
     * modals automatically mark lower modal wrappers inert.
     */
    acquireModal: (
        onChange?: (isTop: boolean, depth: number) => void,
        parentId?: symbol,
    ) => ModalRegistration;
    /**
     * Acquires a window-scoped drawer lock. Locks ONLY this window's content,
     * leaving the titlebar interactive so drawer toggle buttons keep working.
     * Passing `layerElement` also locks the drawer layer itself while any
     * window modal is open above it.
     */
    acquireDrawer: (layerElement?: HTMLElement | null) => () => void;
    /** Returns true if the given node is inside the currently top-most modal. */
    isTopModal: (element: HTMLElement | null) => boolean;
}

export interface WindowModalEntry {
    id: symbol;
    parentId?: symbol;
    element: HTMLElement | null;
    onChange?: (isTop: boolean, depth: number) => void;
}

interface InertSnapshot {
    count: number;
    hadInert: boolean;
}

/**
 * Manages ref-counted local `inert` locks for a single window frame so modals
 * and drawers never block sibling windows, the desktop, topbar, or dock.
 */
export function createWindowLockController(
    getFrame: () => HTMLElement | null,
) {
    const modals: WindowModalEntry[] = [];
    let drawerCount = 0;
    const drawerLayers = new Set<HTMLElement>();
    const inertMap = new WeakMap<HTMLElement, InertSnapshot>();
    const modalInertSet = new Set<HTMLElement>();

    const lockElement = (el: HTMLElement | null) => {
        if (!el) return;
        const current = inertMap.get(el);
        if (current) {
            current.count += 1;
            return;
        }
        inertMap.set(el, { count: 1, hadInert: el.inert });
        el.inert = true;
    };

    const unlockElement = (el: HTMLElement | null) => {
        if (!el) return;
        const current = inertMap.get(el);
        if (!current) return;
        if (current.count <= 1) {
            inertMap.delete(el);
            el.inert = current.hadInert;
        } else {
            current.count -= 1;
        }
    };

    const getParts = () => {
        const frame = getFrame();
        if (!frame) return { titlebar: null, content: null };
        const children = Array.from(frame.children) as HTMLElement[];
        return {
            titlebar: children.find((el) =>
                el.classList.contains("window-frame__titlebar")
            ) ?? null,
            content: children.find((el) =>
                el.classList.contains("window-frame__content")
            ) ?? null,
        };
    };

    const sortModalStack = () => {
        if (modals.length < 2) return;
        const byId = new Map<symbol, WindowModalEntry>();
        for (const entry of modals) byId.set(entry.id, entry);
        const depthOf = (entry: WindowModalEntry): number => {
            let d = 0;
            let cur: WindowModalEntry | undefined = entry;
            const seen = new Set<symbol>();
            while (cur?.parentId && !seen.has(cur.id)) {
                seen.add(cur.id);
                const parent = byId.get(cur.parentId);
                if (!parent) break;
                d += 1;
                cur = parent;
            }
            return d;
        };
        const ordered = modals
            .map((entry, idx) => ({ entry, idx, d: depthOf(entry) }))
            .sort((a, b) => (a.d !== b.d ? a.d - b.d : a.idx - b.idx))
            .map((item) => item.entry);
        modals.splice(0, modals.length, ...ordered);
    };

    const syncModalStack = () => {
        sortModalStack();
        for (const el of modalInertSet) {
            unlockElement(el);
        }
        modalInertSet.clear();
        for (let i = 0; i < modals.length - 1; i++) {
            const el = modals[i].element;
            if (el) {
                lockElement(el);
                modalInertSet.add(el);
            }
        }
        if (modals.length > 0) {
            for (const layer of drawerLayers) {
                lockElement(layer);
                modalInertSet.add(layer);
            }
        }
        for (let i = 0; i < modals.length; i++) {
            modals[i].onChange?.(i === modals.length - 1, i + 1);
        }
    };

    const acquireModal = (
        onChange?: (isTop: boolean, depth: number) => void,
        parentId?: symbol,
    ): ModalRegistration => {
        const entry: WindowModalEntry = {
            id: Symbol("window-modal"),
            parentId,
            element: null,
            onChange,
        };
        const { titlebar, content } = getParts();
        lockElement(titlebar);
        lockElement(content);
        modals.push(entry);
        syncModalStack();
        let released = false;

        return {
            id: entry.id,
            get depth() {
                const idx = modals.indexOf(entry);
                return idx >= 0 ? idx + 1 : 0;
            },
            get isTop() {
                return modals.length > 0 &&
                    modals[modals.length - 1].id === entry.id;
            },
            setElement(element: HTMLElement | null) {
                if (released || entry.element === element) return;
                entry.element = element;
                syncModalStack();
            },
            release() {
                if (released) return;
                released = true;
                const idx = modals.indexOf(entry);
                if (idx >= 0) modals.splice(idx, 1);
                unlockElement(titlebar);
                unlockElement(content);
                syncModalStack();
            },
        };
    };

    const acquireDrawer = (layerElement?: HTMLElement | null): () => void => {
        const { content } = getParts();
        drawerCount += 1;
        lockElement(content);
        if (layerElement) {
            drawerLayers.add(layerElement);
            if (modals.length > 0) {
                lockElement(layerElement);
                modalInertSet.add(layerElement);
            }
        }
        let released = false;
        return () => {
            if (released) return;
            released = true;
            drawerCount = Math.max(0, drawerCount - 1);
            if (layerElement) {
                drawerLayers.delete(layerElement);
                if (modalInertSet.delete(layerElement)) {
                    unlockElement(layerElement);
                }
            }
            unlockElement(content);
        };
    };

    const isTopModal = (element: HTMLElement | null): boolean => {
        if (!element || modals.length === 0) return false;
        return modals[modals.length - 1].element === element;
    };

    return {
        acquireModal,
        acquireDrawer,
        isTopModal,
        get modalCount() {
            return modals.length;
        },
        get drawerCount() {
            return drawerCount;
        },
    };
}

const WindowSurfaceContext = createContext<WindowSurface | null>(null);

export function WindowSurfaceProvider({
    value,
    children,
}: {
    value: WindowSurface | null;
    children: ReactNode;
}) {
    return (
        <WindowSurfaceContext.Provider value={value}>
            {children}
        </WindowSurfaceContext.Provider>
    );
}

export function useWindowSurface(): WindowSurface | null {
    return useContext(WindowSurfaceContext);
}
