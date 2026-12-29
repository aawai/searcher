// Runs only in the opaque-origin preview iframe. Never bind Mermaid's event handlers.
const target = document.getElementById("diagram");
const text = target.textContent;
const renderer = globalThis.mermaid;
renderer.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    maxTextSize: 50000,
    maxEdges: 500,
    flowchart: { htmlLabels: false },
    suppressErrorRendering: true,
});
renderer
    .render("graph", text)
    .then(({ svg }) => {
        const image = document.createElement("img");
        image.alt = "Mermaid 图表";
        image.src =
            "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
        image.style.maxWidth = "100%";
        target.replaceChildren(image);
    })
    .catch(() => {
        target.textContent = "图表语法有误，请检查源代码。";
    });
