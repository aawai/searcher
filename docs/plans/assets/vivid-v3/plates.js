// Static design plates. The controls outside the frame change the sample, not application state.
const paths = {
    home: "M3 10 12 3l9 7v11h-6v-8H9v8H3Z",
    grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
    book: "M5 3h14v18H5zM8 3v18m4-13h4m-4 4h4",
    star: "m10 4 2.2 6.8L19 13l-6.8 2.2L10 22l-2.2-6.8L1 13l6.8-2.2ZM19 2v6m-3-3h6",
    gear: "m10 2-.7 2.6-2.5 1.5-2.6-.7-2 3.6 2 1.9v2.4l-2 1.9 2 3.5 2.6-.7 2.5 1.5.7 2.5h4l.7-2.5 2.5-1.5 2.6.7 2-3.5-2-1.9v-2.4l2-1.9-2-3.6-2.6.7-2.5-1.5L14 2ZM15.5 12a3.5 3.5 0 1 0-7 0 3.5 3.5 0 1 0 7 0",
    trash: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7",
    sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1",
    moon: "M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z",
    search: "M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0ZM16 16l5 5",
    down: "m6 9 6 6 6-6",
    back: "m14 5-7 7 7 7",
    plus: "M12 4v16M4 12h16",
    send: "M12 20V4m-7 7 7-7 7 7",
    close: "M5 5l14 14M19 5 5 19",
    paper: "M5 2h9l5 5v15H5ZM14 2v6h5M9 12h6m-6 4h6",
    folder: "M2 5h8l2 3h10v12H2z",
    clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2",
    check: "M3 12l6 6L21 6",
    task: "M4 4h16v16H4Zm4 8 3 3 5-6",
    code: "m8 6-6 6 6 6m8-12 6 6-6 6M14 3l-4 18",
    reply: "M21 5v10H4m5-5-5 5 5 5",
    copy: "M8 8h12v13H8zM4 16H3V3h12v1",
    more: "M5 12h.6m6 0h.6m6 0h.6",
    expand: "M9 4H4v5M15 4h5v5M4 15v5h5m6 0h5v-5",
    minimize: "M4 16h16",
    maximize: "M4 4h16v16H4z",
    side: "M3 4h18v16H3ZM9 4v16",
    chat: "M3 4h18v13H9l-5 4v-4H3Z",
    edit: "m5 15 12-12 4 4L9 19l-6 2ZM14 6l4 4",
    link: "M10 13a5 5 0 0 1 1-6l3-3a5 5 0 0 1 7 7l-3 3m-4-3a5 5 0 0 1-1 6l-3 3a5 5 0 0 1-7-7l3-3",
    tune: "M3 6h4m5 0h9M7 4h5v4H7ZM3 17h9m5 0h4m-9-2h5v4h-5Z",
    color: "M13 2A10 10 0 1 0 9 22c4 0 1-5 4-5h3c8 0 7-14-3-15ZM7 11h.5M10 7h.5m5 0h.5m2 4h.5",
    key: "M2 5h20v14H2zM6 9h.4m3.6 0h.4m3.6 0h.4m3.6 0h.4M7 14h10",
    add: "M11 4H4v16h16v-7M10 14l1-4 8-8 3 3-8 8Z",
    globe: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 12h18M12 3q-8 9 0 18 8-9 0-18Z",
    attach: "m20 11-9 9a5 5 0 0 1-7-7L15 2a3.5 3.5 0 0 1 5 5L10 17a2 2 0 0 1-3-3l9-9",
};
const icon = (name, size = 18) =>
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${name === "more" ? 3 : 1.9}" stroke-linecap="square" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
const marks =
    '<i class="reg tl"></i><i class="reg tr"></i><i class="reg bl"></i><i class="reg br"></i><i class="swatches"></i>';
const tools = (...names) => names.map((name) => icon(name, 17)).join("");
function shell(active, night) {
    return `<div class="top"><strong>S<i class="dot"></i></strong>${icon(night ? "moon" : "sun", 19)}${icon("grid")}<span class="avatar">林</span></div>
    <div class="dock">${["home", "grid", "book", "star", "gear", "trash"].map((item, i) => `<span class="${active === i ? "on" : ""}">${icon(item, 21)}</span>`).join("")}</div>`;
}
function masthead(variant) {
    const [day, weekday] = [
        ["29", "二"],
        ["29", "二"],
        ["1", "二"],
        ["11", "五"],
        ["31", "四"],
    ][variant];
    const tasks =
        variant === 4
            ? [
                  "确认冬季山行摄影笔记第二版的封面与出血尺寸",
                  "把 12 张底片编入索引",
                  "核对纸张克重",
              ]
            : ["核对校样中的山名", "整理 12 张底片"];
    return `<div class="mast"><div class="date"><strong>${day}</strong><i class="dot"></i><div>星期${weekday}<b>十二月</b></div></div>
    ${
        variant === 1
            ? ""
            : `<div class="resume"><span>继续对话</span>雪线以上的颜色</div><div class="listhead">待办 <b>${tasks.length}</b></div>
        ${tasks.map((t) => `<div class="todo"><i></i><span>${t}</span></div>`).join("")}<div class="todo muted">${icon("plus", 14)}添加待办</div>`
    }</div>`;
}
function results(selected, phone, command) {
    const rows = [
        ["paper", "雪线以上：冬季摄影手记"],
        ["paper", "雪线与树线的区别"],
        [
            command ? "chat" : "star",
            command ? "雪线以上的颜色" : "询问 AI：雪线",
        ],
    ];
    return `<div class="results"><small>文档</small>${rows.map(([glyph, text], i) => `${i === 2 ? `<small>${command ? "对话" : "AI"}</small>` : ""}<div class="choice ${selected && i === 0 ? "chosen" : ""}">${icon(glyph)}<span>${text}</span>${selected && i === 0 && !phone ? `<b>${icon("reply", 14)}打开</b>` : ""}</div>`).join("")}</div>`;
}
function searchPlate(phase, phone) {
    const command = phase === 5;
    const ai = phase === 4;
    const focused = phase > 0 && !ai;
    const query =
        phase === 6
            ? "123+456"
            : ai
              ? "雪线以上，怎么保留雪的层次？"
              : focused
                ? "雪线"
                : "搜索";
    return `<div class="searchset ${command ? "command" : ""} phase-${phase}">
    <div class="query">${command ? icon("search", 21) : `<div class="engine">${icon("globe", 19)}${icon("down", 12)}</div>`}
    <div class="field ${focused ? "registered" : ""}"><span>${query}</span></div>
    ${command ? "" : `<div class="submit">${icon("search", 19)}</div>`}</div>
    ${[2, 3, 5].includes(phase) ? results(phase !== 2, phone, command) : ""}
    ${phase === 6 ? `<div class="results"><small>计算</small><div class="choice">${icon("copy")}<strong>= 579</strong><span class="copied">${icon("check", 16)}已复制</span></div></div>` : ""}
    ${ai ? `<div class="inline"><div class="between">${icon("star")}<span>雪线以上，怎么保留雪的层次？</span>${icon("close", 16)}</div><p>先看直方图的右端。让雪面接近白色，但别让高光连成一整片。再检查背光处的蓝色是否还保留纹理。</p><small>来源　文档　雪线以上：冬季摄影手记</small><div class="between">${icon("copy", 16)}复制　 存为文档<span></span>继续对话</div></div>` : ""}</div>`;
}
function front(id, step, phone) {
    const photo = id === "photo" || (phone && step === 3);
    const phase =
        id === "search" || id === "photo" ? step : phone && step < 3 ? step : 0;
    return `${photo ? '<div class="photo"><img src="snow-hut.webp" alt=""></div>' : '<div class="rule"></div>'}
        <div class="${photo ? "matte" : ""} ${phase > 0 ? "working" : ""}">${masthead(id === "home" ? step : 0)}</div>
        ${phase === 5 ? '<div class="scrim"></div>' : ""}${searchPlate(phase, phone)}`;
}
function sidebar(rows, selected, focus = false) {
    return rows
        .map((r, i) =>
            typeof r === "string"
                ? `<div class="group">${r}</div>`
                : `<div class="sideitem ${selected === i ? "selected" : ""} ${selected === i && focus ? "outline" : ""}">${icon(r[0], 17)}<span>${r[1]}</span></div>`,
        )
        .join("");
}
const filterBox = `<div class="filter">${icon("search", 16)}搜索</div>`;
function notes(reading) {
    return `${reading ? "" : `<aside>${filterBox}${sidebar([["task", "待办"], ["code", "片段"], ["clock", "最近"], "笔记本", ["folder", "摄影手记"], ["paper", "雪线以上"], ["paper", "林间的蓝色"], ["paper", "沿海公路"], ["folder", "编辑工作"]], 5)}</aside>`}
    <div class="body doc"><div class="tools"><span>摄影手记　/　雪线以上</span>${reading ? tools("edit", "more") : tools("clock", "link", "more")}</div>
    <article class="${reading ? "reading" : ""}"><h2>雪线以上</h2>
    ${reading ? "" : `<div class="editbar"><b>H1</b><b>B</b><em>I</em><u>U</u><s>S</s><i></i>${tools("link", "code", "task", "more")}</div>`}
    <p>翻过最后一道山脊时，云层突然散开。整片雪坡上，只有一座红色的小屋和一行弯向它的脚印。</p>
    <blockquote>让画面安静下来的，往往是留白里的那一点颜色。</blockquote>
    <h3>冬季摄影手记</h3><p>下午的光线从左侧斜穿过来。用 50 mm 镜头取景，山屋落在右侧三分线附近。对比两次曝光，第二张的雪面更接近当时的亮度。${reading ? "" : '<i class="caret"></i>'}</p>
    <table><thead><tr><th>底片</th><th>光圈</th><th>快门</th><th>补偿</th></tr></thead><tbody><tr><td>014</td><td>ƒ/8</td><td>1/500 s</td><td>+0.3 EV</td></tr><tr><td>015</td><td>ƒ/8</td><td>1/250 s</td><td>+1.3 EV</td></tr></tbody></table>
    <p class="checkline">${icon("task")}选出跨页照片，保留左侧的山脊。</p></article></div>`;
}
function conversation(variant) {
    const code = variant === 2;
    return `<aside><div class="new">${icon("add", 17)}新建对话</div>${filterBox}${sidebar(["今天", ["chat", "雪线以上的颜色"], ["chat", "画册装订方式"], "昨天", ["chat", "整理底片编号"], ["chat", "色彩与留白"], ["chat", "翻译展览前言"]], 1)}</aside>
    <div class="body chat"><div class="tools"><span>雪线以上的颜色</span>${tools("search", "more")}</div>
    <article>${
        code
            ? ""
            : `<div class="prompt ${variant === 1 ? "solid" : ""}">这组照片怎么排？</div>
    <p>先用远景交代雪坡的尺度，再把读者带到小屋前。</p>`
    }
    <div class="prompt">${code ? "想按拍摄顺序整理文件。请用 JavaScript 生成三位底片编号，并保留原始文件名。" : "这组照片要印成一本小册子，共 12 张。请把雪坡、小屋和足迹分成三个段落，给每段留一点空白。"}</div>
    ${
        code
            ? `<h3>先生成编号，再核对顺序</h3><p>保留原名，另建一个用于排版的索引。</p><div class="codebox"><div><b>JavaScript</b>${icon("copy", 16)}</div><pre><strong>const</strong> index = files.map((name, i) =&gt; ({
  id: String(i + 1).padStart(3, <em>'0'</em>),
  name,
}));</pre></div><p>例如，第一张的索引是 <code>001</code>，文件名没有改动。</p>`
            : `<h3>让读者沿着足迹走进画面</h3><p><b>雪坡 · 4 张</b>　用两张横幅远景开场。第一幅保留天空，第二幅让山脊越过中缝。</p><p><b>小屋 · 3 张</b>　先让红屋顶成为远处的色点，再切到木墙与窗框的特写。</p><p><b>足迹 · 5 张</b>　以一页近景开始，最后用一张没有脚印的雪地收尾。</p>`
    }
    <div class="source">${icon("paper", 15)}雪线以上：冬季摄影手记</div></article>
    <div class="composer"><span>继续提问</span><div>${icon("attach", 17)}<span></span>${icon("send", 18)}</div></div></div>`;
}
function settings(ink, night, focus) {
    const choices = (labels, i) =>
        `<div class="segments">${labels.map((l, j) => `<span class="${i === j ? "active" : ""}">${l}</span>`).join("")}</div>`;
    const colors = ["blue", "teal", "violet", "orange", "rose", "mono"];
    return `<aside><div class="account"><span class="avatar">林</span>林溪</div>${sidebar(
        [
            ["tune", "通用"],
            ["color", "外观"],
            ["key", "快捷键"],
        ],
        1,
        focus,
    )}</aside>
    <div class="body prefs"><h3>界面风格</h3><section><h4>氛围预设</h4><div class="presets">
    ${[
        ["水墨节气", "节气 · 墨蓝 · 通透"],
        ["鲜明撞色", "硬边 · 双墨 · 复古印刷"],
        ["柔光鹅卵石", "琢石 · 温润 · 器物"],
        ["点阵像素", "点阵 · 黑白 · 信号红"],
    ]
        .map(([name, tag], i) => {
            const selected = i === 1 && ink === "rose";
            return `<div class="preset ${selected ? "picked" : ""}"><div class="mini p${i}"><i></i></div><span><b>${name}</b><small>${tag}</small></span>${selected ? "<strong>当前</strong>" : ""}</div>`;
        })
        .join("")}</div>
    <div class="setting">明暗模式${choices(["系统", "浅色", "深色"], night ? 2 : 1)}</div><div class="setting">视觉风格${choices(["标准", "鲜明撞色", "柔光鹅卵石", "点阵像素"], 1)}</div>
    <div class="setting">强调色<div class="inks">${colors.map((key) => `<i data-ink="${key}">${ink === key ? icon("check", 15) : ""}</i>`).join("")}${icon("color", 21)}</div></div></section>
    <h3>壁纸与插画</h3><section><div class="setting">壁纸来源${choices(["纯色", "图片"], 0)}</div><div class="setting">每日插画<span class="toggle"></span></div></section></div>`;
}
function library(folder) {
    const apps = folder
        ? ["Unsplash", "Pexels", "Behance", "Pinterest", "Flickr"]
        : [
              "摄影",
              "Wikipedia",
              "GitHub",
              "Readwise",
              "Figma",
              "Are.na",
              "Linear",
              "Notion",
              "DeepL",
              "MDN",
              "Vimeo",
          ];
    return `<div class="body library"><div class="tools"><b>${folder ? icon("back") + "摄影" : "应用库"}</b><span></span>${filterBox}${icon("more")}</div><div class="tiles">${[...apps, "添加"].map((a, i) => `<div class="tile"><div class="tileface ${a === "添加" ? "add" : ""}">${a === "摄影" ? icon("folder", 29) : a === "添加" ? icon("plus", 26) : a[0]}</div>${a}</div>`).join("")}</div></div>`;
}
function frame(kind, content, back = false, small = false) {
    const title = ["", "应用", "文档", "AI", "设置"][kind];
    return `<div class="frame kind-${kind} ${small ? "smaller" : ""} ${back ? "back" : ""}"><div class="bar">${[2, 3].includes(kind) ? icon("side", 16) : ""}<b>${title}</b><div class="winbuttons">${tools("expand", "minimize", "maximize", "close")}</div></div><div class="workspace">${content}</div></div>`;
}
function drawPlate(id, step, ink, night, mobile) {
    let active = 0,
        content = "";
    switch (id) {
        case "document":
            active = 2;
            content = frame(2, notes(step === 1));
            break;
        case "ask":
            active = 3;
            content = frame(3, conversation(step));
            break;
        case "settings":
            active = 4;
            content = frame(4, settings(ink, night, step === 1));
            break;
        case "apps":
            active = 1;
            content = frame(1, library(step === 1));
            break;
        case "windows":
            active = step === 0 ? 3 : 2;
            content =
                frame(2, notes(false), active !== 2, true) +
                frame(3, conversation(0), active !== 3, true);
            break;
        case "mobile":
            return step === 1
                ? frame(2, notes(true))
                : frame(3, conversation(step));
        default:
            content = front(id, step, mobile);
    }
    return marks + shell(active, night) + content;
}
