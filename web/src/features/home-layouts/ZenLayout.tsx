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
import { usePresence } from "../../components/ui/presence.ts";
import type { SafeRect } from "./home-viewport.ts";
import type { HomeLayoutProps } from "./types.ts";
import { SearcherSearchInput } from "../../components/searcher/SearcherSearchInput.tsx";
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
        openFolder,
        openLibrary,
        openDocument,
        viewport,
    } = props;
    const { active } = usePageHost();
    const { viewportWidth, availableRect } = viewport;
    const [searchFocused, setSearchFocused] = useState(false);
    const raised = searchFocused || inlineAnswer.open;
    // Hold the smaller peek clearance until the returning hero settles.
    const { ref: heroRef, mounted: reserveLift } = usePresence<HTMLElement>(raised);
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
    const [anchor, setAnchor] = useState<
        (SafeRect & { restShift: number }) | null
    >(null);
    const anchorRef = useRef<HTMLDivElement>(null);
    const phoneLayout = useRef<boolean | null>(null);
    // While the narrow masthead sheet is open the search box docks to this rect.
    const [searchDock, setSearchDock] = useState<SafeRect | null>(null);
    useLayoutEffect(() => {
        const hero = heroRef.current;
        const searchElement = hero?.querySelector<HTMLElement>(
            ".search-form-wrap",
        );
        const spacer = anchorRef.current;
        if (!hero || !searchElement || !spacer) return;
        const onFocus = () => setSearchFocused(true);
        const onBlur = (event: FocusEvent) => {
            if (!(event.relatedTarget instanceof Node && searchElement.contains(event.relatedTarget))) {
                setSearchFocused(false);
            }
        };
        setSearchFocused(searchElement.matches(":focus-within"));
        searchElement.addEventListener("focusin", onFocus);
        searchElement.addEventListener("focusout", onBlur);
        const measure = () => {
            const style = getComputedStyle(hero);
            const restShift = parseFloat(style.marginBottom);
            const phone = restShift > 0;
            // The spacer switches immediately. Never interpolate the old layout's
            // translation on top of the new padding at the phone breakpoint.
            if (phoneLayout.current !== null && phoneLayout.current !== phone) {
                for (const motion of hero.getAnimations()) {
                    if (motion instanceof CSSTransition && motion.transitionProperty === "transform") {
                        motion.cancel();
                    }
                }
            }
            phoneLayout.current = phone;
            const box = searchElement.getBoundingClientRect();
            if (!box.width || !box.height) {
                setAnchor(null);
                return;
            }
            // Serialized transform matrices lose precision during transitions.
            const y = spacer.getBoundingClientRect().bottom;
            const x = box.left;
            const { width, height } = box;
            setAnchor((previous) =>
                previous && previous.x === x && previous.y === y &&
                        previous.width === width && previous.height === height &&
                        previous.restShift === restShift
                    ? previous
                    : { x, y, width, height, restShift }
            );
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(spacer);
        observer.observe(searchElement);
        addEventListener("resize", measure);
        return () => {
            searchElement.removeEventListener("focusin", onFocus);
            searchElement.removeEventListener("focusout", onBlur);
            observer.disconnect();
            removeEventListener("resize", measure);
        };
    }, [availableRect, viewportWidth, heroRef]);

    const webFolders = useMemo(
        () => groups.map((group) => ({ id: group.id, name: group.name })),
        [groups],
    );
    const dockShift = searchDock && anchor ? searchDock.y - anchor.y : null;
    const searchRect = useMemo(
        () => anchor && !reserveLift && anchor.restShift
            ? { ...anchor, y: anchor.y + anchor.restShift }
            : anchor,
        [anchor, reserveLift],
    );

    return (
        <>
            <div ref={anchorRef} className="hero-anchor" aria-hidden="true" />
            <section
                className="hero w-full flex flex-col items-center"
                aria-label="搜索"
                ref={heroRef}
                data-masthead-sheet={dockShift === null ? undefined : "open"}
                data-raised={raised ? "" : undefined}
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
                    reachability={props.reachability}
                    onCheck={props.onCheckConnections}
                    isChecking={props.isCheckingConnections}
                    signedIn={Boolean(user)}
                    aiAvailable={props.aiAvailable}
                    webApps={apps}
                    webFolders={webFolders}
                    onOpenApp={openApp}
                    onOpenFolder={openFolder}
                    onOpenDocument={openDocument}
                    onCommand={(command) => {
                        if (command.target.type === "apps") {
                            openLibrary("apps");
                        } else props.onSearchCommand(command);
                    }}
                    onCapture={user ? props.onCapture : undefined}
                    onAppend={user ? props.onAppend : undefined}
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

            <HomeMasthead
                user={user}
                notes={props.homeNotes}
                inboxNote={props.inboxNote}
                notesLoading={props.notesLoading}
                onTaskDocumentUpdated={props.onTaskDocumentUpdated}
                showDate={appearance.showHomeDate}
                showTime={appearance.showHomeTime}
                showContinue={props.showContinue}
                continueCandidates={props.continueCandidates}
                visualStyle={appearance.visualStyle}
                collapsedByDefault={appearance.homeMastheadCollapsed}
                scheme={props.scheme}
                wallpaper={props.wallpaper}
                viewportWidth={viewportWidth}
                availableRect={availableRect}
                searchRect={searchRect}
                onOpenNote={props.openNote}
                onOpenDocument={openDocument}
                onOpenConversationOrigin={props.onOpenConversationOrigin}
                onOpenNotes={(origin) => openLibrary("notes", origin)}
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
