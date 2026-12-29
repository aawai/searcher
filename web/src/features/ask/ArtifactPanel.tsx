import type { DocumentDto } from "@shared/documents.ts";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
} from "../../components/ui/dialog.tsx";
import { Button } from "../../components/ui/button.tsx";
import { usePageHost } from "../../app/page-host.tsx";
import { routes } from "../../app/routes.ts";
import { ArtifactList } from "./ArtifactList.tsx";

export { ArtifactList };
export { SaveToNoteDialog as ArtifactPanel } from "./SaveToNoteDialog.tsx";

export function DocumentArtifacts({
    document,
    onClose,
}: {
    document: DocumentDto;
    onClose: () => void;
}) {
    const { navigate } = usePageHost();
    return (
        <Dialog
            open
            onOpenChange={(open) => {
                if (!open) onClose();
            }}
        >
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>成果与对话</DialogTitle>
                </DialogHeader>
                <ArtifactList
                    document={document}
                    onOpenMessage={(id, messageId) => {
                        onClose();
                        void navigate(
                            routes.askConversation(id) +
                                "?message=" +
                                encodeURIComponent(messageId),
                        );
                    }}
                />
                <DialogFooter>
                    <Button variant="outline" onClick={onClose}>
                        关闭
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
