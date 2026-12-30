import { useMemo, useState } from "react";
import {
    TriggerMenu,
    TriggerMenuContent,
    TriggerMenuItem,
    TriggerMenuList,
    TriggerMenuStatus,
    type TextEditorAdapter,
    type TriggerDefinition,
    type TriggerMenuDataItem,
} from "@ui-sdk/react/trigger-menu";
import { useEscapeLayer } from "../../components/ui/escape-layer-stack.tsx";
import { defaultPortalContainer } from "../../components/ui/portal-container.ts";
import { fillTemplate, templates } from "../omnibox/workbench.ts";

export function ComposerCommands({ editor, onImage }: {
    editor: TextEditorAdapter;
    onImage?: (prompt: string) => void;
}) {
    const [open, setOpen] = useState(false);
    useEscapeLayer(open, undefined, "overlay");
    const images = !!onImage;
    const triggers = useMemo<TriggerDefinition[]>(() => [{
        char: "/",
        spaces: true,
        maxLength: 20000,
        pattern: /[^\r\n]/u,
        items: templates.filter((t) => !t.image || images).map(({ name }) => ({ value: name, label: name })),
        filter: (item, query) => {
            const name = query.split(/\s/u, 1)[0];
            return name === query ? item.value.startsWith(name) : item.value === name;
        },
    }], [images]);
    return (
        <TriggerMenu
            editor={editor}
            container={defaultPortalContainer()}
            triggers={triggers}
            autoHighlight
            onOpenChange={setOpen}
            onSelect={(name, details) => {
                const template = templates.find((item) => item.name === name)!;
                const { start, end, query } = details.match;
                const argument = query.replace(/^\S+\s*/u, "");
                if (template.image) {
                    details.preventDefault();
                    const field = editor.element as HTMLTextAreaElement;
                    onImage?.(field.value.slice(0, start) + argument + field.value.slice(end));
                    return;
                }
                const expanded = fillTemplate(template.body, new Map([["内容", argument]]));
                details.insert(expanded);
                const variable = /\{\{[^}]+\}\}/u.exec(template.body);
                if (variable && variable[0] !== "{{内容}}") {
                    const offset = start + variable.index;
                    const field = editor.element as HTMLTextAreaElement;
                    requestAnimationFrame(() => {
                        if (field.isConnected && field.value.slice(offset, offset + variable[0].length) === variable[0])
                            field.setSelectionRange(offset, offset + variable[0].length);
                    });
                }
            }}
        >
            <span className="sr-only"><TriggerMenuStatus /></span>
            <TriggerMenuContent className="ask-command-menu menu-popup" side="top" sideOffset={6} collisionPadding={12}>
                <TriggerMenuList aria-label="填入草稿，不会发送">
                    {(state) => (state.items as TriggerMenuDataItem[]).map((item) => (
                        <TriggerMenuItem key={item.value} value={item.value} label={item.label} className="menu-item">
                            /{item.label}
                        </TriggerMenuItem>
                    ))}
                </TriggerMenuList>
            </TriggerMenuContent>
        </TriggerMenu>
    );
}
