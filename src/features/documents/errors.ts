import type { DocumentDto } from "../../shared/documents.ts";

export class DocumentNotFoundError extends Error {
    constructor(message = "文档不存在") {
        super(message);
        this.name = "DocumentNotFoundError";
    }
}
export class DocumentValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "DocumentValidationError";
    }
}
export class DocumentConflictError extends Error {
    public readonly currentDocument: DocumentDto;

    constructor(currentDocument: DocumentDto) {
        super("文档版本冲突");
        this.name = "DocumentConflictError";
        this.currentDocument = currentDocument;
    }
}
export class DocumentHomeOrderConflictError extends Error {
    constructor(message = "首页文档列表已变更，请刷新后重试") {
        super(message);
        this.name = "DocumentHomeOrderConflictError";
    }
}
