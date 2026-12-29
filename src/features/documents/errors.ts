import type { DocumentDto } from "../../shared/documents.ts";

export class DocumentNotFoundError extends Error {
    constructor(message = "文档不存在") {
        super(message);
        this.name = "DocumentNotFoundError";
    }
}
export class DocumentVersionNotFoundError extends DocumentNotFoundError {
    constructor() {
        super("指定历史版本不存在");
        this.name = "DocumentVersionNotFoundError";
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
export class DocumentPositionConflictError extends Error {
    constructor(message = "位置已变化，请刷新后重新确认") {
        super(message);
        this.name = "DocumentPositionConflictError";
    }
}
export class DocumentHomeOrderConflictError extends Error {
    constructor(message = "首页文档列表已变更，请刷新后重试") {
        super(message);
        this.name = "DocumentHomeOrderConflictError";
    }
}
export class DocumentLockedError extends Error {
    constructor(message = "此文档已锁定，请先输入密码解锁") {
        super(message);
        this.name = "DocumentLockedError";
    }
}
export class DocumentEncryptionUnavailableError extends Error {
    constructor(message = "服务器未配置加密密钥，请联系管理员处理") {
        super(message);
        this.name = "DocumentEncryptionUnavailableError";
    }
}
export class DocumentLockInvalidPasswordError extends Error {
    constructor(message = "密码不正确") {
        super(message);
        this.name = "DocumentLockInvalidPasswordError";
    }
}
export class DocumentLockConflictError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "DocumentLockConflictError";
    }
}
