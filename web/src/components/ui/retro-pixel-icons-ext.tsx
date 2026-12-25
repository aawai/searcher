/**
 * 27 lazy-loaded high-frequency workspace 16×16 integer-grid pixel glyphs.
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
    | "terminal";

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
};
