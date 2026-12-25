/**
 * 49 lazy-loaded high-frequency workspace 16×16 integer-grid pixel glyphs.
 * Loaded strictly on demand when `data-visual-style="retro"` is active so
 * initial static JS stays at 0 extra bytes across non-retro styles.
 */
export type RetroPixelExtIconName =
    | "copy"
    | "chevron-down"
    | "chevron-right"
    | "chevron-up"
    | "chevron-left"
    | "more-horizontal"
    | "pencil"
    | "file-text"
    | "rotate-ccw"
    | "download"
    | "upload"
    | "arrow-up"
    | "arrow-down"
    | "arrow-left"
    | "arrow-right"
    | "arrow-up-right"
    | "external-link"
    | "eye"
    | "eye-off"
    | "minus"
    | "panel-left-close"
    | "panel-left-open"
    | "pin"
    | "star"
    | "paperclip"
    | "alert-circle"
    | "terminal"
    | "layout-template"
    | "square-pen"
    | "at-sign"
    | "clock"
    | "book-open"
    | "check-square"
    | "folder-plus"
    | "monitor"
    | "contrast"
    | "image"
    | "message-square"
    | "calculator"
    | "users"
    | "layers"
    | "layout-dashboard"
    | "hard-drive-download"
    | "undo"
    | "redo"
    | "link"
    | "quote"
    | "sun"
    | "moon";

export const RETRO_PIXEL_EXT_PATHS: Readonly<
    Record<RetroPixelExtIconName, string>
> = {
    copy: "M2 2h8v2H4v6H2zM5 5h9v9H5zM7 7v5h5V7z",
    "chevron-down":
        "M2 5h2v2H2zM4 7h2v2H4zM6 9h4v2H6zM10 7h2v2h-2zM12 5h2v2h-2z",
    "chevron-right":
        "M5 2h2v2H5zM7 4h2v2H7zM9 6h2v4H9zM7 10h2v2H7zM5 12h2v2H5z",
    "chevron-up":
        "M2 9h2v2H2zM4 7h2v2H4zM6 5h4v2H6zM10 7h2v2h-2zM12 9h2v2h-2z",
    "chevron-left":
        "M9 2h2v2H9zM7 4h2v2H7zM5 6h2v4H5zM7 10h2v2H7zM9 12h2v2H9z",
    "more-horizontal": "M2 7h2v2H2zM7 7h2v2H7zM12 7h2v2h-2z",
    pencil:
        "M10 2h2v1h1v1h1v2h-1v1h-1v1h-1v1h-1v1H9v1H8v1H7v1H6v1H2v-4h1V9h1V8h1V7h1V6h1V5h1V4h1V3h1zM9 6h2v1h-1v1H9v1H8v1H7v1H5v-1h1V9h1V8h1V7h1z",
    "file-text":
        "M3 1h7v1h1v1h1v1h1v11H3zM5 3v10h6V5H9V3zM6 7h4v1H6zM6 9h4v1H6zM6 11h3v1H6z",
    "rotate-ccw":
        "M6 2h6v1h1v1h1v8h-1v1h-1v1H4v-1H3v-1H2v-2h2v1h1v1h6v-1h1V5h-1V4H6v1H5v1h2v2H2V3h2v1h1V3h1z",
    download:
        "M7 2h2v6h2v2H9v2H7v-2H5V8h2zM2 12h12v2H2z",
    upload: "M7 2h2v2h2v2H9v6H7V6H5V4h2zM2 12h12v2H2z",
    "arrow-up": "M7 2h2v2h2v2h2v2h-2V6H9v8H7V6H5v2H3V6h2V4h2z",
    "arrow-down": "M7 2h2v8h2V8h2v2h-2v2H9v2H7v-2H5v-2H3V8h2v2h2z",
    "arrow-left": "M7 3h2v2H7v2h7v2H7v2h2v2H7v-2H5V9H3V7h2V5h2z",
    "arrow-right": "M7 3h2v2h2v2h2v2h-2v2H9v2H7v-2h2V9H2V7h7V5H7z",
    "arrow-up-right": "M5 3h8v8h-2V7h-1v1H9v1H8v1H7v1H6v1H4v-2h1V9h1V8h1V7h1V6h1V5H5z",
    "external-link":
        "M9 2h5v5h-2V5h-1v1h-1v1H9v1H8V7h1V6h1V5h1V4H9zM2 4h5v2H4v6h6V9h2v5H2z",
    eye: "M4 4h8v1h2v1h1v4h-1v1h-2v1H4v-1H2v-1H1V6h1V5h2zM4 6v4h8V6zM7 7h2v2H7z",
    "eye-off":
        "M2 2h2v2H2zM4 4h2v2H4zM6 6h2v2H6zM8 8h2v2H8zM10 10h2v2h-2zM12 12h2v2h-2zM7 4h5v1h2v1h1v4h-1v1h-1V9h-1V7h-1V6H7zM2 6h1v1H2v2h1v1h1v1h6v1H4v-1H2v-1H1V6z",
    minus: "M3 7h10v2H3z",
    "panel-left-close":
        "M1 2h14v12H1zM3 4v8h3V4zM8 4v8h5V4zM10 6h2v1h-1v2h1v1h-2V9H9V7h1z",
    "panel-left-open":
        "M1 2h14v12H1zM3 4v8h3V4zM8 4v8h5V4zM9 6h2v1h1v2h-1v1H9V9h1V7H9z",
    pin: "M5 2h6v2h-1v3h2v2H9v5H7V9H4V7h2V4H5z",
    star: "M7 1h2v3h2v1h4v2h-2v2h-1v1h1v4h-2v-1H9v-1H7v1H5v1H3v-4h1V9H3V7H1V5h4V4h2z",
    paperclip:
        "M5 2h6v2H5zM3 4h2v8H3zM11 4h2v9h-2zM5 12h6v2H5zM7 5h2v6H7zM5 10h2v2H5z",
    "alert-circle":
        "M5 1h6v1h2v1h1v2h1v6h-1v2h-1v1h-2v1H5v-1H3v-1H2v-2H1V5h1V3h1V2h2zM5 3v1H4v1H3v6h1v1h1v1h6v-1h1v-1h1V5h-1V4h-1V3zM7 4h2v5H7zM7 10h2v2H7z",
    terminal: "M1 2h14v12H1zM3 4v8h10V4zM4 5h2v1h1v2H6v1H4V8h1V6H4zM8 9h4v1H8z",
    "layout-template": "M1 2h14v4H1zM3 4h10V3H3zM1 7h6v7H1zM3 9v3h2V9zM8 7h7v7H8zM10 9v3h3V9z",
    "square-pen": "M2 2h7v2H4v8h8V7h2v7H2zM11 2h2v1h1v2h-1v1h-1v1h-1v1h-1v1H9v1H7V8h1V7h1V6h1V5h1V4h1zM6 9h2v1H6z",
    "at-sign": "M5 2h6v1h2v1h1v2h1v4h-1v1h-3v-1h-1v-1H9v1H6V9H5V6h1V5h4v4h1v1h1V6h-1V5h-1V4H5v1H4v1H3v4h1v1h1v1h4v2H5v-1H3v-1H2v-2H1V6h1V4h1V3h2zM7 7v2h2V7z",
    clock: "M5 1h6v1h2v1h1v2h1v6h-1v2h-1v1h-2v1H5v-1H3v-1H2v-2H1V5h1V3h1V2h2zM5 3v1H4v1H3v6h1v1h1v1h6v-1h1v-1h1V5h-1V4h-1V3zM7 4h2v4h3v2H7z",
    "book-open": "M1 3h5v1h1v1h2V4h1V3h5v10h-5v1H6v-1H1zM3 5v6h4v1h1V6H7V5zM9 6v6h1v-1h3V5h-3v1z",
    "check-square": "M1 1h14v14H1zM3 3v10h10V3zM11 5h1v2h-1v2h-1v2H9v1H7v-1H6v-1H5V9H4V7h2v1h1v1h1V8h1V6h1V5z",
    "folder-plus": "M1 3h5v1h1v1h8v8H1zM3 6v5h10V6zM7 7h2v1h1v1H9v1H7V9H6V8h1z",
    monitor: "M1 2h14v9H1zM3 4v5h10V4zM6 12h4v1h2v2H4v-2h2z",
    contrast: "M5 1h6v1h2v1h1v2h1v6h-1v2h-1v1h-2v1H5v-1H3v-1H2v-2H1V5h1V3h1V2h2zM5 3v1H4v1H3v6h1v1h1v1h3V3z",
    image: "M1 2h14v12H1zM3 4v8h10V4zM5 5h2v2H5zM4 11v-1h1V9h1V8h1v1h1v1h1V9h1V8h1v1h1v2z",
    "message-square": "M2 2h12v10H6v1H5v1H3v-2H2zM4 4v6h8V4zM5 6h6v1H5zM5 8h4v1H5z",
    calculator: "M3 1h10v14H3zM5 3v2h6V3zM5 7h2v2H5zM9 7h2v2H9zM5 11h2v2H5zM9 11h2v2H9z",
    users: "M4 2h4v1h1v3H8v1H4V6H3V3h1zM10 3h3v1h1v2h-1v1h-3V6H9V4h1zM2 9h8v1h1v4H1v-4h1zM11 9h3v1h1v4h-3v-3h-1z",
    layers: "M7 2h2v1h2v1h2v1h2v2h-2v1h-2v1H9v1H7V9H5V8H3V7H1V5h2V4h2V3h2zM7 4v1H5v1h2v1h2V6h2V5H9V4zM2 9h2v1h2v1h4v-1h2V9h2v2h-2v1h-2v1H6v-1H4v-1H2z",
    "layout-dashboard": "M2 2h5v7H2zM9 2h5v4H9zM9 8h5v6H9zM2 11h5v3H2z",
    "hard-drive-download": "M7 1h2v4h2v2H9v1H7V7H5V5h2zM2 9h12v6H2zM4 11v2h8v-2zM10 12h1v1h-1z",
    undo: "M5 3h2v2H5v1h6v1h2v1h1v4h-1v1h-1v1H9v-2h2v-1h1V9h-1V8H5v1h2v2H5v-1H4V9H3V8H2V6h1V5h1V4h1z",
    redo: "M9 3h2v1h1v1h1v1h1v2h-1v1h-1v1h-1v1H9V9h2V8H5v1H4v2h1v1h2v2H4v-1H3v-1H2V8h1V7h2V6h6V5H9z",
    link: "M3 5h5v2H5v2h3v2H3V9H2V7h1zM8 5h5v2h1v2h-1v2H8V9h3V7H8zM6 7h4v2H6z",
    quote: "M2 3h5v5H6v2H5v2H3v-2h1V8H2zM9 3h5v5h-1v2h-1v2h-2v-2h1V8H9z",
    sun: "M7 1h2v2H7zM7 13h2v2H7zM1 7h2v2H1zM13 7h2v2h-2zM3 3h2v2H3zM11 3h2v2h-2zM3 11h2v2H3zM11 11h2v2h-2zM5 5h6v6H5z",
    moon: "M6 2h4v1H8v1H7v2H6v4h1v2h2v1h2v1H6v-1H4v-1H3v-2H2V6h1V4h1V3h2zM12 3h1v1h1v1h-1v1h-1V5h-1V4h1z",
};
