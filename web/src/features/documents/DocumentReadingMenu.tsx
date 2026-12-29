import { BookOpen, Maximize, Minimize } from "lucide-react";
import {
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import type { ReadingPreferences } from "./device-preferences.ts";

const sizes = ["small", "normal", "large"] as const;

export function DocumentReadingMenu(props: {
    canEnter: boolean;
    readOnly: boolean;
    quiet: boolean;
    owner: string;
    onReadOnly: () => void;
    onQuiet: () => void;
    preferences: ReadingPreferences;
    onPreferences: (next: ReadingPreferences) => void;
}) {
    const QuietIcon = props.quiet ? Minimize : Maximize;
    return (
        <>
            {!props.readOnly && (
                <DropdownMenuItem
                    data-notes-action="enter-readonly"
                    disabled={!props.canEnter}
                    onClick={props.onReadOnly}
                >
                    <BookOpen className="icon-sm" aria-hidden="true" />
                    进入只读
                </DropdownMenuItem>
            )}
            <DropdownMenuItem
                data-notes-action="toggle-quiet"
                onClick={props.onQuiet}
            >
                <QuietIcon className="icon-sm" aria-hidden="true" />
                {props.quiet ? "退出减干扰" : "减干扰"}
            </DropdownMenuItem>
            <DropdownMenuSub>
                <DropdownMenuSubTrigger data-notes-action="reading-settings">
                    阅读设置
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent
                    data-document-editor-owner={props.owner}
                >
                    {(["font", "width"] as const).map((key) => (
                        <DropdownMenuRadioGroup
                            key={key}
                            value={`${key}-${props.preferences[key]}`}
                            onValueChange={(next) => {
                                const choice = sizes.find(
                                    (size) => next === `${key}-${size}`,
                                );
                                if (choice)
                                    props.onPreferences({
                                        ...props.preferences,
                                        [key]: choice,
                                    });
                            }}
                        >
                            <DropdownMenuLabel>
                                {key === "font" ? "字号" : "正文宽度"}
                            </DropdownMenuLabel>
                            {sizes.map((value, index) => (
                                <DropdownMenuRadioItem
                                    key={value}
                                    value={`${key}-${value}`}
                                    data-notes-action={`${key}-${value}`}
                                    closeOnClick={false}
                                >
                                    {
                                        (key === "font"
                                            ? ["小", "标准", "大"]
                                            : ["窄", "标准", "宽"]
                                        )[index]
                                    }
                                </DropdownMenuRadioItem>
                            ))}
                        </DropdownMenuRadioGroup>
                    ))}
                </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
        </>
    );
}
