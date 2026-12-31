export class AiServiceError extends Error {
    readonly statusCode: number;
    readonly code?: string;

    constructor(message: string, statusCode = 400, code?: string) {
        super(message);
        this.name = "AiServiceError";
        this.statusCode = statusCode;
        this.code = code;
    }
}
