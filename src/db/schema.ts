import { desc, sql } from "drizzle-orm";
import {
    type AnySQLiteColumn,
    blob,
    check,
    index,
    integer,
    primaryKey,
    real,
    sqliteTable,
    text,
    uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
    DARK_WALLPAPER_MODES,
    THEME_IDS,
    VISUAL_STYLE_IDS,
} from "../shared/contracts.ts";

export const users = sqliteTable("users", {
    id: text("id").primaryKey(),
    username: text("username").notNull().unique(),
    email: text("email").unique(),
    displayName: text("display_name").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: text("role", { enum: ["user", "admin"] }).notNull().default("user"),
    disabled: integer("disabled", { mode: "boolean" }).notNull().default(false),
    mustChangePassword: integer("must_change_password", { mode: "boolean" })
        .notNull().default(false),
    authVersion: integer("auth_version").notNull().default(1),
    softDeletedAt: integer("soft_deleted_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
}, (t) => [
    check("users_role_check", sql`${t.role} in ('user', 'admin')`),
    index("users_soft_deleted_at_idx").on(t.softDeletedAt),
]);

export const sessions = sqliteTable("sessions", {
    tokenHash: text("token_hash").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id, {
        onDelete: "cascade",
    }),
    authVersion: integer("auth_version").notNull(),
    lastActiveAt: integer("last_active_at"),
    userAgent: text("user_agent"),
    ip: text("ip"),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at").notNull(),
}, (t) => [
    index("sessions_user_idx").on(t.userId),
    index("sessions_expires_at_idx").on(t.expiresAt),
]);

export const preferences = sqliteTable("preferences", {
    userId: text("user_id").primaryKey().references(() => users.id, {
        onDelete: "cascade",
    }),
    defaultEngine: text("default_engine", {
        enum: ["google", "bing", "baidu", "duckduckgo"],
    }).notNull().default("bing"),
    theme: text("theme", { enum: THEME_IDS })
        .notNull().default("system"),
    accent: text("accent", {
        enum: [
            "wallpaper",
            "blue",
            "teal",
            "violet",
            "rose",
            "orange",
            "mono",
        ],
    }).notNull().default("wallpaper"),
    searchShape: text("search_shape", {
        enum: ["rounded", "pill"],
    }).default("rounded"),
    glassIntensity: text("glass_intensity", {
        enum: ["off", "soft", "regular", "clear"],
    }).notNull().default("regular"),
    visualStyle: text("visual_style", {
        enum: VISUAL_STYLE_IDS,
    }).notNull().default("standard"),
    tabIcon: text("tab_icon", { enum: ["editorial", "keycap"] })
        .notNull().default("editorial"),
    backgroundImage: text("background_image"),
    darkWallpaperMode: text("dark_wallpaper_mode", {
        enum: DARK_WALLPAPER_MODES,
    }).notNull().default("follow"),
    darkBackgroundImage: text("dark_background_image"),
    botanicalScene: text("botanical_scene"),
    searchTarget: text("search_target", { enum: ["same", "new"] })
        .notNull().default("same"),
    searchHistoryEnabled: integer("search_history_enabled", { mode: "boolean" })
        .notNull().default(false),
    showHomeDate: integer("show_home_date", { mode: "boolean" })
        .notNull().default(true),
    showHomeTime: integer("show_home_time", { mode: "boolean" })
        .notNull().default(false),
    showHomeContinue: integer("show_home_continue", { mode: "boolean" })
        .notNull().default(true),
    homeMastheadCollapsed: integer("home_masthead_collapsed", {
        mode: "boolean",
    }).notNull().default(true),
    showAppLabels: integer("show_app_labels", { mode: "boolean" })
        .notNull().default(true),
    aiGenerationDefaults: text("ai_generation_defaults"),
    wallpaperCompositions: text("wallpaper_compositions"),
    wallpaperPresentations: text("wallpaper_presentations"),
    dock: text("dock"),
}, (t) => [
    check(
        "preferences_engine_check",
        sql`${t.defaultEngine} in ('google','bing','baidu','duckduckgo')`,
    ),
    check(
        "preferences_theme_check",
        sql`${t.theme} in (${
            sql.raw(THEME_IDS.map((id) => `'${id}'`).join(","))
        })`,
    ),
    check(
        "preferences_accent_check",
        sql`${t.accent} in ('wallpaper','blue','teal','violet','rose','orange','mono')`,
    ),
    check(
        "preferences_shape_check",
        sql`${t.searchShape} in ('rounded','pill')`,
    ),
    check(
        "preferences_glass_intensity_check",
        sql`${t.glassIntensity} in ('off','soft','regular','clear')`,
    ),
    check(
        "preferences_visual_style_check",
        sql`${t.visualStyle} in (${
            sql.raw(VISUAL_STYLE_IDS.map((id) => `'${id}'`).join(","))
        })`,
    ),
    check(
        "preferences_tab_icon_check",
        sql`${t.tabIcon} in ('editorial','keycap')`,
    ),
    check(
        "preferences_search_target_check",
        sql`${t.searchTarget} in ('same','new')`,
    ),
    check(
        "preferences_dark_wallpaper_mode_check",
        sql`${t.darkWallpaperMode} in ('follow','ambient','canvas','custom')`,
    ),
]);

export const bookmarks = sqliteTable(
    "bookmarks",
    {
        id: text("id").primaryKey(),
        userId: text("user_id").notNull().references(() => users.id, {
            onDelete: "cascade",
        }),
        title: text("title").notNull(),
        url: text("url").notNull(),
        createdAt: integer("created_at").notNull(),
        updatedAt: integer("updated_at").notNull(),
    },
    (
        t,
    ) => [
        uniqueIndex("bookmarks_user_url_idx").on(t.userId, t.url),
        index("bookmarks_user_idx").on(t.userId),
    ],
);

export const webappGroups = sqliteTable("webapp_groups", {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id, {
        onDelete: "cascade",
    }),
    name: text("name").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    folderSize: text("folder_size", {
        enum: ["small", "large"],
    }).notNull().default("small"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
}, (t) => [
    index("webapp_groups_user_idx").on(t.userId),
    check(
        "webapp_groups_folder_size_check",
        sql`${t.folderSize} in ('small', 'large')`,
    ),
]);

export const webapps = sqliteTable("webapps", {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id, {
        onDelete: "cascade",
    }),
    name: text("name").notNull(),
    url: text("url").notNull(),
    groupId: text("group_id").references(() => webappGroups.id, {
        onDelete: "set null",
    }),
    iconAssetId: text("icon_asset_id"),
    iconSource: text("icon_source", {
        enum: ["website", "upload", "url", "ai", "default"],
    }).notNull().default("website"),
    sortOrder: integer("sort_order").notNull().default(0),
    openMode: text("open_mode", {
        enum: ["global", "current", "new_tab"],
    }).notNull().default("global"),
    deletedAt: integer("deleted_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
}, (t) => [
    index("webapps_user_idx").on(t.userId),
    index("webapps_group_idx").on(t.groupId),
    index("webapps_deleted_at_idx").on(t.deletedAt),
    index("webapps_user_live_sort_idx").on(
        t.userId,
        desc(t.sortOrder),
        desc(t.createdAt),
    ).where(sql`${t.deletedAt} is null`),
    check(
        "webapps_icon_source_check",
        sql`${t.iconSource} in ('website','upload','url','ai','default')`,
    ),
    check(
        "webapps_open_mode_check",
        sql`${t.openMode} in ('global','current','new_tab')`,
    ),
]);

export const auditLogs = sqliteTable("audit_logs", {
    id: text("id").primaryKey(),
    actorUserId: text("actor_user_id").references(() => users.id, {
        onDelete: "set null",
    }),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id"),
    metadataJson: text("metadata_json"),
    createdAt: integer("created_at").notNull(),
}, (t) => [
    index("audit_logs_actor_idx").on(t.actorUserId),
    index("audit_logs_action_idx").on(t.action),
    index("audit_logs_created_at_idx").on(t.createdAt),
]);

export const searchHistory = sqliteTable("search_history", {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id, {
        onDelete: "cascade",
    }),
    query: text("query").notNull(),
    engineId: text("engine_id", {
        enum: ["google", "bing", "baidu", "duckduckgo"],
    }).notNull(),
    createdAt: integer("created_at").notNull(),
}, (t) => [
    index("search_history_user_idx").on(t.userId),
    index("search_history_created_at_idx").on(t.createdAt),
    index("search_history_user_created_idx").on(t.userId, desc(t.createdAt)),
    check(
        "search_history_engine_check",
        sql`${t.engineId} in ('google','bing','baidu','duckduckgo')`,
    ),
]);

export const documentNotebooks = sqliteTable("document_notebooks", {
    hierarchyRevision: integer("hierarchy_revision").notNull().default(1),
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id, {
        onDelete: "cascade",
    }),
    parentId: text("parent_id").references(
        (): AnySQLiteColumn => documentNotebooks.id,
        { onDelete: "set null" },
    ),
    name: text("name").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
}, (t) => [
    index("document_notebooks_user_idx").on(t.userId),
    index("document_notebooks_parent_idx").on(t.parentId),
    index("document_notebooks_user_parent_sort_idx").on(
        t.userId,
        t.parentId,
        t.sortOrder,
    ),
]);

export const documents = sqliteTable("documents", {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id, {
        onDelete: "cascade",
    }),
    notebookId: text("notebook_id").references(() => documentNotebooks.id, {
        onDelete: "set null",
    }),
    title: text("title"),
    displayTitle: text("display_title").notNull().default(""),
    snippet: text("snippet").notNull().default(""),
    metaSynced: integer("meta_synced").notNull().default(0),
    kind: text("kind", { enum: ["doc", "inbox", "snippet"] }).notNull()
        .default("doc"),
    openTaskCount: integer("open_task_count").notNull().default(0),
    totalTaskCount: integer("total_task_count"),
    primaryCommand: text("primary_command"),
    primaryCommandLang: text("primary_command_lang"),
    currentBody: text("current_body").notNull().default(""),
    currentVersion: integer("current_version").notNull().default(1),
    contentSource: text("content_source", { enum: ["manual", "ai", "mixed"] }),
    positionRevision: integer("position_revision").notNull().default(1),
    isFavorite: integer("is_favorite", { mode: "boolean" }).notNull().default(
        false,
    ),
    isHomeFixed: integer("is_home_fixed", { mode: "boolean" }).notNull()
        .default(false),
    homeSortOrder: integer("home_sort_order").notNull().default(0),
    isLocked: integer("is_locked", { mode: "boolean" }).notNull().default(
        false,
    ),
    lockedAt: integer("locked_at"),
    sortOrder: integer("sort_order").notNull().default(0),
    lastOpenedAt: integer("last_opened_at"),
    deletedAt: integer("deleted_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
}, (t) => [
    index("documents_user_idx").on(t.userId),
    index("documents_notebook_idx").on(t.notebookId),
    index("documents_deleted_at_idx").on(t.deletedAt),
    index("documents_user_updated_idx").on(t.userId, t.updatedAt),
    index("documents_user_last_opened_idx").on(t.userId, t.lastOpenedAt),
    index("documents_user_notebook_sort_idx").on(
        t.userId,
        t.notebookId,
        t.sortOrder,
    ),
    index("documents_user_kind_idx").on(t.userId, t.kind, t.deletedAt),
    index("documents_user_list_idx").on(
        t.userId,
        t.deletedAt,
        desc(t.isFavorite),
        desc(t.updatedAt),
        desc(t.id),
    ),
    index("documents_user_home_fixed_idx").on(
        t.userId,
        t.homeSortOrder,
        t.createdAt,
        t.id,
    ).where(sql`${t.isHomeFixed} = 1 and ${t.deletedAt} is null`),
    index("documents_user_open_tasks_idx").on(
        t.userId,
        t.openTaskCount,
    ).where(sql`${t.totalTaskCount} > 0 and ${t.deletedAt} is null`),
    index("documents_user_pending_meta_idx").on(t.userId).where(
        sql`(${t.totalTaskCount} is null or ${t.metaSynced} = 0) and ${t.deletedAt} is null`,
    ),
    uniqueIndex("documents_user_inbox_unique").on(t.userId).where(
        sql`${t.kind} = 'inbox' and ${t.deletedAt} is null`,
    ),
    check("documents_kind_check", sql`${t.kind} in ('doc','inbox','snippet')`),
    check("documents_open_task_count_check", sql`${t.openTaskCount} >= 0`),
    check(
        "documents_total_task_count_check",
        sql`${t.totalTaskCount} is null or ${t.totalTaskCount} >= 0`,
    ),
]);

export const documentVersions = sqliteTable("document_versions", {
    protected: integer("protected", { mode: "boolean" }).notNull().default(false),
    source: text("source", { enum: ["manual", "ai", "mixed"] }),
    id: text("id").primaryKey(),
    documentId: text("document_id").notNull().references(() => documents.id, {
        onDelete: "cascade",
    }),
    userId: text("user_id").notNull().references(() => users.id, {
        onDelete: "cascade",
    }),
    version: integer("version").notNull(),
    title: text("title"),
    body: text("body").notNull(),
    reason: text("reason", {
        enum: [
            "snapshot",
            "manual",
            "conflict_resolution",
            "restore",
            "system",
        ],
    }).notNull(),
    createdAt: integer("created_at").notNull(),
}, (t) => [
    index("document_versions_document_idx").on(t.documentId),
    index("document_versions_user_idx").on(t.userId),
    index("document_versions_doc_reason_created_idx").on(
        t.documentId,
        t.reason,
        desc(t.createdAt),
        desc(t.version),
    ),
    uniqueIndex("document_versions_document_version_unique").on(
        t.documentId,
        t.version,
    ),
    check(
        "document_versions_reason_check",
        sql`${t.reason} in ('snapshot','manual','conflict_resolution','restore','system')`,
    ),
]);

// Keep tombstones after permanent deletion: a lost response must never recreate a document.
export const documentOperations = sqliteTable("document_operations", {
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["create", "copy", "update", "import"] }).notNull(),
    requestId: text("request_id").notNull(),
    fingerprint: text("fingerprint").notNull(),
    documentId: text("document_id").notNull(),
    version: integer("version").notNull(),
    createdAt: integer("created_at").notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.kind, t.requestId] })]);

// Count committed physical bytes until removal succeeds, even after a document is gone.
export const documentAssetReclaims = sqliteTable("document_asset_reclaims", {
    storageRef: text("storage_ref").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    byteSize: integer("byte_size").notNull(),
    createdAt: integer("created_at").notNull(),
}, (t) => [index("document_asset_reclaims_user_idx").on(t.userId)]);

// A removed import destination must invalidate retries instead of resolving a new folder by name.
export const documentImportFolders = sqliteTable("document_import_folders", {
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    batchId: text("batch_id").notNull(),
    sourceKey: text("source_key").notNull(),
    targetId: text("target_id").notNull(),
    hierarchyRevision: integer("hierarchy_revision").notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.batchId, t.sourceKey] })]);

export const documentSettings = sqliteTable("document_settings", {
    documentId: text("document_id").primaryKey().references(
        () => documents.id,
        { onDelete: "cascade" },
    ),
    userId: text("user_id").notNull().references(() => users.id, {
        onDelete: "cascade",
    }),
    paperSize: text("paper_size", { enum: ["a4", "letter"] }).notNull().default(
        "a4",
    ),
    orientation: text("orientation", { enum: ["portrait", "landscape"] })
        .notNull().default("portrait"),
    marginTopMm: real("margin_top_mm").notNull().default(20),
    marginRightMm: real("margin_right_mm").notNull().default(20),
    marginBottomMm: real("margin_bottom_mm").notNull().default(20),
    marginLeftMm: real("margin_left_mm").notNull().default(20),
    updatedAt: integer("updated_at").notNull(),
}, (t) => [
    check(
        "document_settings_paper_check",
        sql`${t.paperSize} in ('a4','letter')`,
    ),
    check(
        "document_settings_orientation_check",
        sql`${t.orientation} in ('portrait','landscape')`,
    ),
    check(
        "document_settings_margins_check",
        sql`${t.marginTopMm} between 5 and 50 and ${t.marginRightMm} between 5 and 50 and ${t.marginBottomMm} between 5 and 50 and ${t.marginLeftMm} between 5 and 50`,
    ),
]);

export const documentAssets = sqliteTable("document_assets", {
    pasteExpiresAt: integer("paste_expires_at"),
    pasteKey: text("paste_key"),
    mounted: integer("mounted", { mode: "boolean" }).notNull().default(true),
    detached: integer("detached", { mode: "boolean" }).notNull().default(false),
    id: text("id").primaryKey(),
    documentId: text("document_id").notNull().references(() => documents.id, {
        onDelete: "cascade",
    }),
    userId: text("user_id").notNull().references(() => users.id, {
        onDelete: "cascade",
    }),
    kind: text("kind", {
        enum: ["image", "file"],
    }).notNull().default("image"),
    mimeType: text("mime_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    sha256: text("sha256").notNull(),
    originalName: text("original_name").notNull(),
    // All document assets (images & files) are stored on disk under data/document-assets/ (`fs:<id>.bin`).
    storageRef: text("storage_ref").notNull(),
    createdAt: integer("created_at").notNull(),
}, (t) => [
    index("document_assets_document_idx").on(t.documentId),
    index("document_assets_user_idx").on(t.userId),
    index("document_assets_doc_kind_created_idx").on(
        t.documentId,
        t.kind,
        t.createdAt,
    ),
    index("document_assets_user_kind_idx").on(t.userId, t.kind),
    check(
        "document_assets_kind_check",
        sql`${t.kind} in ('image','file')`,
    ),
    check(
        "document_assets_mime_check",
        sql`length(trim(${t.mimeType})) > 0`,
    ),
    check(
        "document_assets_size_check",
        sql`${t.byteSize} between 1 and 26214400`,
    ),
    check(
        "document_assets_storage_ref_check",
        sql`${t.storageRef} like 'fs:%'`,
    ),
]);

export const userAvatars = sqliteTable("user_avatars", {
    userId: text("user_id").primaryKey().references(() => users.id, {
        onDelete: "cascade",
    }),
    avatarId: text("avatar_id").notNull().unique(),
    originalMimeType: text("original_mime_type", {
        enum: ["image/png", "image/jpeg", "image/webp", "image/avif"],
    }).notNull(),
    originalByteSize: integer("original_byte_size").notNull(),
    originalWidth: integer("original_width").notNull(),
    originalHeight: integer("original_height").notNull(),
    originalStorageRef: text("original_storage_ref"),
    originalSha256: text("original_sha256"),
    originalData: blob("original_data", { mode: "buffer" }),
    displayMimeType: text("display_mime_type", {
        enum: ["image/webp", "image/png"],
    }).notNull(),
    displayByteSize: integer("display_byte_size").notNull(),
    displaySize: integer("display_size").notNull(),
    displayStorageRef: text("display_storage_ref"),
    displaySha256: text("display_sha256"),
    displayData: blob("display_data", { mode: "buffer" }),
    cropX: real("crop_x").notNull(),
    cropY: real("crop_y").notNull(),
    cropSize: real("crop_size").notNull(),
    updatedAt: integer("updated_at").notNull(),
}, (t) => [
    index("user_avatars_user_avatar_idx").on(t.userId, t.avatarId),
    check(
        "user_avatars_original_mime_check",
        sql`${t.originalMimeType} in ('image/png','image/jpeg','image/webp','image/avif')`,
    ),
    check(
        "user_avatars_display_mime_check",
        sql`${t.displayMimeType} in ('image/webp','image/png')`,
    ),
    check(
        "user_avatars_original_size_check",
        sql`${t.originalByteSize} between 1 and 10485760`,
    ),
    check(
        "user_avatars_display_size_check",
        sql`${t.displayByteSize} between 1 and 1048576`,
    ),
    check(
        "user_avatars_crop_check",
        sql`${t.cropX} >= 0 and ${t.cropY} >= 0 and ${t.cropSize} > 0 and ${t.cropSize} <= 1`,
    ),
    check(
        "user_avatars_original_storage_check",
        sql`(${t.originalStorageRef} is not null and ${t.originalStorageRef} like 'fs:%') or ${t.originalData} is not null`,
    ),
    check(
        "user_avatars_display_storage_check",
        sql`(${t.displayStorageRef} is not null and ${t.displayStorageRef} like 'fs:%') or ${t.displayData} is not null`,
    ),
]);

export const documentFtsMap = sqliteTable("document_fts_map", {
    ftsRowid: integer("fts_rowid").primaryKey({ autoIncrement: true }),
    documentId: text("document_id").notNull().unique().references(
        () => documents.id,
        { onDelete: "cascade" },
    ),
});

export const documentTags = sqliteTable("document_tags", {
    documentId: text("document_id").notNull().references(() => documents.id, {
        onDelete: "cascade",
    }),
    userId: text("user_id").notNull().references(() => users.id, {
        onDelete: "cascade",
    }),
    tag: text("tag").notNull(),
}, (t) => [
    primaryKey({ columns: [t.documentId, t.tag] }),
    index("document_tags_user_tag_doc_idx").on(
        t.userId,
        t.tag,
        t.documentId,
    ),
]);

export const documentLinks = sqliteTable("document_links", {
    sourceDocumentId: text("source_document_id").notNull().references(
        () => documents.id,
        { onDelete: "cascade" },
    ),
    userId: text("user_id").notNull().references(() => users.id, {
        onDelete: "cascade",
    }),
    targetNorm: text("target_norm").notNull(),
    rawTarget: text("raw_target").notNull(),
}, (t) => [
    primaryKey({
        columns: [t.sourceDocumentId, t.targetNorm, t.rawTarget],
    }),
    index("document_links_user_target_idx").on(t.userId, t.targetNorm),
    index("document_links_source_idx").on(t.sourceDocumentId),
]);

export const userDocumentLocks = sqliteTable("user_document_locks", {
    userId: text("user_id").primaryKey().references(() => users.id, {
        onDelete: "cascade",
    }),
    passwordHash: text("password_hash").notNull(),
    autoLockPolicy: text("auto_lock_policy", {
        enum: ["on_leave", "idle_5m", "idle_10m", "idle_30m"],
    }).notNull().default("idle_10m"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
}, (t) => [
    check(
        "user_document_locks_policy_check",
        sql`${t.autoLockPolicy} in ('on_leave','idle_5m','idle_10m','idle_30m')`,
    ),
]);
