import {
    type CSSProperties,
    lazy,
    Suspense,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { usePageHost } from "../../app/page-host.tsx";
import type { SafeRect } from "./home-viewport.ts";
import type { HomeLayoutProps } from "./types.ts";
import { SearcherSearchInput } from "../../components/searcher/SearcherSearchInput.tsx";
import {
    HomeAppLibrary,
    type HomeAppLibraryHandle,
} from "../app-library/HomeAppLibrary.tsx";
import { HomeMasthead } from "../home-masthead/HomeMasthead.tsx";

const LazyInlineAnswerCard = lazy(() =>
    import("../inline-ai/InlineAnswerCard.tsx").then((m) => ({
        default: m.InlineAnswerCard,
    }))
);

export function ZenLayout(props: HomeLayoutProps) {
    const {
        user,
        apps,
        groups,
        appearance,
        inlineAnswer,
        openApp,
        openLibrary,
        openDocument,
        viewport,
    } = props;
    const { active } = usePageHost();
    const { viewportWidth, availableRect } = viewport;
    const heroRef = useRef<HTMLElement>(null);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const [inlineAnswerEverOpened, setInlineAnswerEverOpened] = useState(
        () => inlineAnswer.view !== null,
    );
    useEffect(() => {
        if (inlineAnswer.view !== null && !inlineAnswerEverOpened) {
            setInlineAnswerEverOpened(true);
        }
    }, [inlineAnswer.view, inlineAnswerEverOpened]);
    // Closing the card, by button or Escape, returns focus to the search box.
    const answerWasOpen = useRef(false);
    useEffect(() => {
        if (active && answerWasOpen.current && !inlineAnswer.open) {
            searchInputRef.current?.focus();
        }
        answerWasOpen.current = inlineAnswer.open;
    }, [active, inlineAnswer.open]);
    const [searchRect, setSearchRect] = useState<SafeRect | null>(null);
    // While the narrow masthead sheet is open the search box docks to this rect.
    const [searchDock, setSearchDock] = useState<SafeRect | null>(null);
    useLayoutEffect(() => {
        const hero = heroRef.current;
        const searchElement = hero?.querySelector<HTMLElement>(
            ".search-form-wrap",
        );
        if (!hero || !searchElement) return;
        const measure = () => {
            // While the sheet is open the box is translated toward its dock;
            // subtract the live translation so the rect stays the layout
            // anchor even when the anchor moves (viewport height, keyboard).
            const box = searchElement.getBoundingClientRect();
            const transform = getComputedStyle(searchElement).transform;
            const shiftY = transform === "none"
                ? 0
                : new DOMMatrixReadOnly(transform).m42;
            const next = box.width > 0 && box.height > 0
                ? {
                    x: Math.round(box.left),
                    y: Math.round(box.top - shiftY),
                    width: Math.round(box.width),
                    height: Math.round(box.height),
                }
                : null;
            setSearchRect((previous) => {
                if (!previous || !next) {
                    return previous === next ? previous : next;
                }
                return previous.x === next.x &&
                        previous.y === next.y &&
                        previous.width === next.width &&
                        previous.height === next.height
                    ? previous
                    : next;
            });
        };
        measure();
        const observer = new ResizeObserver(measure);
        // The border box: the anchor is the hero's top padding, which moves
        // (and on phones animates) without changing the content box.
        observer.observe(hero, { box: "border-box" });
        observer.observe(searchElement);
        addEventListener("resize", measure);
        return () => {
            observer.disconnect();
            removeEventListener("resize", measure);
        };
    }, [availableRect, viewportWidth]);

    const libraryRef = useRef<HomeAppLibraryHandle>(null);
    const webFolders = useMemo(
        () => groups.map((group) => ({ id: group.id, name: group.name })),
        [groups],
    );
    const libraryView = user && (
        <HomeAppLibrary
            ref={libraryRef}
            apps={apps}
            groups={groups}
            status={props.appsStatus}
            error={props.appsError}
            onRetry={props.onReloadApps}
            showGrid={appearance.showHomeApps}
            showPlate={appearance.showHomeAppPlate}
            showAppLabels={appearance.showAppLabels}
            managing={props.isManagingApps}
            onManagingChange={props.setIsManagingApps}
            library={props.library}
            onOpenApp={openApp}
            onEditApp={props.openEditApp}
            onCreateApp={props.openCreateApp}
            onDeleteApp={(app) => void props.softDeleteApp(app)}
            onOpenLibraryApps={() => openLibrary("apps")}
        />
    );
    // Distance from the search box's anchor to its dock above the open sheet.
    const dockShift = searchDock && searchRect
        ? searchDock.y - searchRect.y
        : null;
    const isZenCanvas = !(user && appearance.showHomeApps);

    return (
        <>
            <section
                className="hero"
                aria-label="搜索"
                ref={heroRef}
                data-home-zen={isZenCanvas ? "true" : undefined}
                data-masthead-sheet={dockShift === null ? undefined : "open"}
                data-inline-answer={inlineAnswer.open ? "open" : undefined}
                style={dockShift === null ? undefined : {
                    "--masthead-dock-shift": `${dockShift}px`,
                } as CSSProperties}
            >
                <SearcherSearchInput
                    active={active}
                    engine={props.engine}
                    onEngineChange={props.setEngine}
                    inputRef={searchInputRef}
                    onSubmit={props.search}
                    onAskAi={(text) => void inlineAnswer.ask(text)}
                    disabled={props.isManagingApps}
                    reachability={props.reachability}
                    onCheck={props.onCheckConnections}
                    isChecking={props.isCheckingConnections}
                    signedIn={Boolean(user)}
                    aiAvailable={props.aiAvailable}
                    webApps={apps}
                    webFolders={webFolders}
                    onOpenApp={openApp}
                    onOpenFolder={(id) => libraryRef.current?.openFolder(id)}
                    onOpenDocument={openDocument}
                    onCommand={(command) => {
                        if (command.target.type === "apps") {
                            openLibrary("apps");
                        } else props.onSearchCommand(command);
                    }}
                    onCapture={user ? props.onCapture : undefined}
                />
                {(inlineAnswer.view !== null || inlineAnswerEverOpened) && (
                    <Suspense fallback={null}>
                        <LazyInlineAnswerCard
                            view={inlineAnswer.view}
                            conversation={inlineAnswer.conversation}
                            onClose={inlineAnswer.close}
                            onOpenDocument={openDocument}
                        />
                    </Suspense>
                )}
            </section>

            {user && appearance.showHomeApps && (
                <section
                    className="pinned-area"
                    aria-label="首页应用"
                    data-masthead-sheet={dockShift === null
                        ? undefined
                        : "open"}
                    inert={dockShift !== null}
                >
                    {libraryView}
                </section>
            )}
            {user && !appearance.showHomeApps && libraryView}
            <HomeMasthead
                user={user}
                notes={props.homeNotes}
                notesLoading={props.notesLoading}
                showDate={appearance.showHomeDate}
                showTime={appearance.showHomeTime}
                showContinue={props.showContinue}
                continueCandidates={props.continueCandidates}
                collapsedByDefault={appearance.homeMastheadCollapsed}
                scheme={props.scheme}
                wallpaper={props.wallpaper}
                viewportWidth={viewportWidth}
                availableRect={availableRect}
                searchRect={searchRect}
                onOpenNote={props.openNote}
                onOpenDocument={openDocument}
                onOpenNotes={() => openLibrary("notes")}
                onToggleTask={props.toggleTask}
                onUnpin={(note) =>
                    void props.updateNote(note, { isHomeFixed: false })}
                onDelete={props.deleteNote}
                onReorder={props.reorderNotes}
                onSearchDockChange={setSearchDock}
            />
        </>
    );
}
