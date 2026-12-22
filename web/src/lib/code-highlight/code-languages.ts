export interface CodeLanguageOption {
    value: string;
    label: string;
}

export const SUPPORTED_CODE_LANGUAGES: readonly CodeLanguageOption[] = [
    { value: "", label: "纯文本" },
    { value: "typescript", label: "TypeScript" },
    { value: "javascript", label: "JavaScript" },
    { value: "xml", label: "HTML / XML" },
    { value: "css", label: "CSS" },
    { value: "json", label: "JSON" },
    { value: "bash", label: "Bash / Shell" },
    { value: "python", label: "Python" },
    { value: "sql", label: "SQL" },
    { value: "yaml", label: "YAML" },
    { value: "markdown", label: "Markdown" },
    { value: "rust", label: "Rust" },
    { value: "go", label: "Go" },
    { value: "java", label: "Java" },
    { value: "c", label: "C" },
    { value: "cpp", label: "C++" },
    { value: "diff", label: "Diff" },
    { value: "dockerfile", label: "Dockerfile" },
    { value: "http", label: "HTTP" },
    { value: "ini", label: "INI / TOML" },
    { value: "nginx", label: "Nginx" },
];

const LANGUAGE_ALIASES: Record<string, string> = {
    ts: "typescript",
    tsx: "typescript",
    typescript: "typescript",
    js: "javascript",
    jsx: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    javascript: "javascript",
    html: "xml",
    htm: "xml",
    xml: "xml",
    svg: "xml",
    css: "css",
    scss: "css",
    json: "json",
    jsonc: "json",
    sh: "bash",
    shell: "bash",
    zsh: "bash",
    bash: "bash",
    py: "python",
    python: "python",
    sql: "sql",
    yml: "yaml",
    yaml: "yaml",
    md: "markdown",
    markdown: "markdown",
    rs: "rust",
    rust: "rust",
    go: "go",
    golang: "go",
    java: "java",
    c: "c",
    h: "c",
    cpp: "cpp",
    cxx: "cpp",
    cc: "cpp",
    hpp: "cpp",
    "c++": "cpp",
    diff: "diff",
    patch: "diff",
    docker: "dockerfile",
    dockerfile: "dockerfile",
    http: "http",
    ini: "ini",
    toml: "ini",
    nginx: "nginx",
    conf: "nginx",
    text: "plaintext",
    txt: "plaintext",
    plaintext: "plaintext",
};

/** Maps user-entered language tags (e.g. `ts`, `py`, `html`) to registered highlight.js language ids. */
export function normalizeCodeLanguage(language: string | null | undefined): string {
    if (!language) return "";
    const key = language.trim().toLowerCase();
    return LANGUAGE_ALIASES[key] ?? "";
}
