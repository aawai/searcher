import type React from "react";
import type { EngineId } from "@shared/engines.ts";
import type { UpdateDocumentInput } from "@shared/documents.ts";
import type { HomeContinueDto, UserDto } from "@shared/contracts.ts";
import type { Appearance } from "../../app/state.tsx";
import type { Reachability } from "../../components/searcher/SearcherSearchInput.tsx";
import type {
    ExtendedWebApp,
    WebAppGroup,
} from "../app-library/library-types.ts";
import type { AppLibraryController } from "../app-library/useAppLibraryActions.ts";
import type { LibraryRequest } from "../library/library-request.ts";
import type { SearchQuickCommand } from "../shortcuts/shortcut-catalog.ts";
import type { InlineAnswer } from "../inline-ai/useInlineAnswer.ts";
import type { MastheadWallpaper } from "../home-masthead/HomeMasthead.tsx";
import type { HomeNoteItem } from "./home-notes.ts";
import type { HomeViewport } from "./home-viewport.ts";

export interface HomeLayoutProps {
    user: UserDto | null;
    engine: EngineId;
    setEngine: (engine: EngineId) => void;
    reachability: Reachability;
    isCheckingConnections: boolean;
    onCheckConnections: () => Promise<void>;
    search: (
        query: string,
        newTab: boolean,
        override?: { engine?: EngineId },
    ) => void;
    apps: ExtendedWebApp[];
    groups: WebAppGroup[];
    appsStatus: "loading" | "ready" | "offline" | "error";
    appsError: string;
    onReloadApps: () => void;
    library: AppLibraryController;
    notesLoading: boolean;
    homeNotes: HomeNoteItem[];
    isManagingApps: boolean;
    setIsManagingApps: React.Dispatch<React.SetStateAction<boolean>>;
    openApp: (
        app: {
            name: string;
            url: string;
            openMode?: "current" | "new_tab" | "global" | null;
        },
    ) => void;
    openEditApp: (app: ExtendedWebApp, expandIcon?: boolean) => void;
    openCreateApp: (groupId?: string) => void;
    softDeleteApp: (app: ExtendedWebApp) => Promise<void>;
    openNote: (note: HomeNoteItem) => void;
    deleteNote: (note: HomeNoteItem) => Promise<void>;
    updateNote: (
        note: HomeNoteItem,
        patch: Omit<UpdateDocumentInput, "version">,
    ) => Promise<void>;
    reorderNotes: (ids: string[]) => Promise<void>;
    toggleTask: (note: HomeNoteItem, index: number, checked: boolean) => void;
    openLibrary: (request: LibraryRequest) => void;
    openDocument: (id: string) => void;
    aiAvailable: boolean;
    inlineAnswer: InlineAnswer;
    onSearchCommand: (command: SearchQuickCommand) => void;
    onCapture: (text: string) => Promise<boolean>;
    appearance: Appearance;
    scheme: "light" | "dark";
    wallpaper: MastheadWallpaper;
    showContinue: boolean;
    continueCandidates: HomeContinueDto | null;
    viewport: HomeViewport;
}
