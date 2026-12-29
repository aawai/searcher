const scenes = {
    home: [
        "纯画布",
        ["日常", "无待办", "一位日期", "窄数字", "长标题"],
        "看日期、待办与搜索的先后顺序。空白时不补装饰。",
    ],
    photo: [
        "照片壁纸",
        ["展签", "输入中"],
        "检查装帧留边、亮雪压光与实色展签。照片只用于校样。",
    ],
    search: [
        "搜索与命令",
        ["静息", "输入", "联想", "键盘选择", "AI 回答", "命令面板", "复制反馈"],
        "逐步切换：谁获得焦点？回车会执行哪项动作？",
    ],
    document: [
        "文档",
        ["编辑", "阅读"],
        "同一份中英混排笔记，比较收栏前后的行长与层级。",
    ],
    ask: [
        "AI 对话",
        ["批注纸", "短问实色", "代码与来源"],
        "对照短问的两种处理。长问不随文字增多而扩大主墨面积。",
    ],
    settings: [
        "外观设置",
        ["当前位置", "键盘焦点"],
        "对照当前导航与键盘落点。换色后预设不必保持选中。",
    ],
    apps: [
        "应用库",
        ["全部", "文件夹"],
        "查看图标、缺省字母、文件夹和添加入口的区分。",
    ],
    windows: [
        "多窗口",
        ["AI 在前", "文档在前"],
        "切换前后层，观察标题方标、阴影和任务栏是否一致。",
    ],
    phone: [
        "手机首页",
        ["刊头", "输入", "联想", "照片"],
        "触屏不展示回车动作签。短屏样稿用虚拟视口示意键盘占位。",
    ],
    mobile: [
        "手机 AI 与文档",
        ["AI 对话", "文档", "代码与来源"],
        "检查长问、表格、代码和底部输入区在窄屏的阅读顺序。",
    ],
};
const byId = (id) => document.getElementById(id);
const scene = byId("scene"),
    ink = byId("ink"),
    width = byId("width");
const plate = byId("plate"),
    viewport = byId("viewport"),
    sheet = byId("sheet");
const variants = byId("variants"),
    dark = byId("dark"),
    actual = byId("actual");
const ids = Object.keys(scenes);
ids.forEach((id, i) =>
    scene.add(
        new Option(`${String(i + 1).padStart(2, "0")}  ${scenes[id][0]}`, id),
    ),
);
const hash = new URLSearchParams(location.hash.slice(1));
if (ids.includes(hash.get("scene"))) scene.value = hash.get("scene");
if ([...ink.options].some((o) => o.value === hash.get("ink")))
    ink.value = hash.get("ink");
dark.ariaPressed = String(hash.get("dark") === "1");
let step = 0;
function fit() {
    const [w, h] = width.value.split("×").map(Number);
    const factor =
        actual.ariaPressed === "true"
            ? 1
            : Math.min(
                  1,
                  (viewport.clientWidth - 16) / w,
                  (viewport.clientHeight - 16) / h,
              );
    sheet.style.width = `${w * factor}px`;
    sheet.style.height = `${h * factor}px`;
    plate.style.transform = `scale(${factor})`;
    byId("scale").textContent =
        `示例内容 · 非产品界面　${Math.round(factor * 100)}%`;
}
function render() {
    const id = scene.value;
    const [name, states, note] = scenes[id];
    const night = dark.ariaPressed === "true";
    const [w, h] = width.value.split("×").map(Number);
    const mobile = id === "phone" || id === "mobile";
    for (const [i, btn] of [...variants.children].entries())
        btn.ariaPressed = String(i === step);
    document.body.classList.toggle("night", night);
    plate.dataset.ink = ink.value;
    plate.className = `${mobile ? "phone" : "desktop"}${h < 600 ? " short" : ""}`;
    plate.style.width = `${w}px`;
    plate.style.height = `${h}px`;
    plate.setAttribute(
        "aria-label",
        `${name}，${states[step]}，${night ? "深色" : "浅色"}，${ink.selectedOptions[0].text}，${width.value}`,
    );
    const previous = plate.dataset.state;
    plate.dataset.state = id + "-" + step;
    plate.classList.toggle(
        "transition",
        previous?.startsWith(id + "-") && previous !== plate.dataset.state,
    );
    plate.innerHTML = drawPlate(id, step, ink.value, night, mobile);
    const pressable = id === "search" && step === 1;
    byId("press").hidden = !pressable;
    byId("note").textContent = pressable
        ? "按住试压键，比较提交键下沉和回弹。不提交查询。"
        : note;
    history.replaceState(
        null,
        "",
        "#" +
            new URLSearchParams({
                scene: id,
                step,
                ink: ink.value,
                dark: night ? 1 : 0,
                size: width.value,
            }),
    );
    fit();
}
function pick(state = 0, size = "") {
    const mobile = ["phone", "mobile"].includes(scene.value);
    const options = mobile
        ? ["390×844", "360×800", "320×568", "390×454"]
        : ["1280×800", "1440×900"];
    width.replaceChildren(...options.map((v) => new Option(v, v)));
    if (options.includes(size)) width.value = size;
    const states = scenes[scene.value][1];
    step =
        Number.isInteger(state) && state >= 0 && state < states.length
            ? state
            : 0;
    variants.replaceChildren(
        ...states.map((label, i) => {
            const btn = document.createElement("button");
            btn.textContent = label;
            btn.onclick = () => {
                step = i;
                render();
            };
            return btn;
        }),
    );
    viewport.scrollTo(0, 0);
    render();
}
for (const [id, delta] of [
    ["prev", -1],
    ["next", 1],
])
    byId(id).onclick = () => {
        scene.selectedIndex =
            (scene.selectedIndex + delta + ids.length) % ids.length;
        pick(0, width.value);
    };
scene.onchange = () => pick(0, width.value);
ink.onchange = width.onchange = render;
dark.onclick = () => {
    dark.ariaPressed = String(dark.ariaPressed !== "true");
    render();
};
actual.onclick = () => {
    actual.ariaPressed = String(actual.ariaPressed !== "true");
    fit();
};
pick(Number(hash.get("step")), hash.get("size"));
new ResizeObserver(fit).observe(viewport);
