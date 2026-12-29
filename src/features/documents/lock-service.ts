import { eq } from "drizzle-orm";
import type { DatabaseStore } from "../../db/database.ts";
import { userDocumentLocks, users } from "../../db/schema.ts";
import {
    getAppCryptoVault,
    isEncryptionKeyConfigured,
} from "../../internal/crypto/app-vault.ts";
import {
    DEFAULT_DOCUMENT_AUTO_LOCK_POLICY,
    DOCUMENT_LOCK_PASSWORD_MAX_LENGTH,
    DOCUMENT_LOCK_PASSWORD_MIN_LENGTH,
    DOCUMENT_LOCK_POLICIES,
    type DocumentAutoLockPolicy,
    type DocumentLockStatusDto,
} from "../../shared/documents.ts";
import type { AuthService } from "../auth/service.ts";
import { AuditService } from "../audit/service.ts";
import type { DocumentsEvents } from "./events.ts";
import {
    DocumentEncryptionUnavailableError,
    DocumentLockConflictError,
    DocumentLockInvalidPasswordError,
    DocumentValidationError,
} from "./errors.ts";
import {
    type DocumentLockGrantStore,
    hashLockSessionToken,
} from "./lock-grants.ts";

export interface DocumentLockServiceOptions {
    store: DatabaseStore;
    grants: DocumentLockGrantStore;
    auth: AuthService;
    events?: DocumentsEvents;
    audit?: AuditService;
    now?: () => number;
    encryptionKey?: string;
}

type LockRow = typeof userDocumentLocks.$inferSelect;

export class DocumentLockService {
    readonly #store: DatabaseStore;
    readonly #grants: DocumentLockGrantStore;
    readonly #auth: AuthService;
    readonly #events?: DocumentsEvents;
    readonly #audit: AuditService;
    readonly #now: () => number;
    readonly #encryptionKey?: string;

    constructor(options: DocumentLockServiceOptions) {
        this.#store = options.store;
        this.#grants = options.grants;
        this.#auth = options.auth;
        this.#events = options.events;
        this.#now = options.now ?? (() => Date.now());
        this.#audit = options.audit ?? new AuditService({
            store: options.store,
            now: this.#now,
        });
        this.#encryptionKey = options.encryptionKey;
    }

    #requireVault() {
        if (!isEncryptionKeyConfigured(this.#encryptionKey)) {
            throw new DocumentEncryptionUnavailableError();
        }
        return getAppCryptoVault(this.#encryptionKey);
    }

    #validatePassword(password: string, label = "私密文档密码"): void {
        if (typeof password !== "string") {
            throw new DocumentValidationError(`${label}必须为字符串`);
        }
        if (
            password.length < DOCUMENT_LOCK_PASSWORD_MIN_LENGTH ||
            password.length > DOCUMENT_LOCK_PASSWORD_MAX_LENGTH
        ) {
            throw new DocumentValidationError(
                `${label}长度须为 ${DOCUMENT_LOCK_PASSWORD_MIN_LENGTH}–${DOCUMENT_LOCK_PASSWORD_MAX_LENGTH} 个字符`,
            );
        }
    }

    #validatePolicy(policy: string): DocumentAutoLockPolicy {
        if (
            !(DOCUMENT_LOCK_POLICIES as readonly string[]).includes(policy)
        ) {
            throw new DocumentValidationError("自动锁定策略无效");
        }
        return policy as DocumentAutoLockPolicy;
    }

    async #readRow(userId: string): Promise<LockRow | null> {
        return await this.#store.read(async (db) => {
            const [row] = await db
                .select()
                .from(userDocumentLocks)
                .where(eq(userDocumentLocks.userId, userId))
                .limit(1)
                .all();
            return row ?? null;
        });
    }

    #buildStatus(
        userId: string,
        sessionToken: string | undefined,
        row: LockRow | null,
    ): DocumentLockStatusDto {
        const hasPassword = row !== null;
        const autoLockPolicy = row?.autoLockPolicy ??
            DEFAULT_DOCUMENT_AUTO_LOCK_POLICY;
        const grantStatus = hasPassword
            ? this.#grants.getStatus(userId, sessionToken)
            : {
                unlocked: false,
                expiresAt: null,
                unlockedDocumentId: null,
            };
        return {
            hasPassword,
            autoLockPolicy,
            unlocked: grantStatus.unlocked,
            expiresAt: grantStatus.expiresAt,
            unlockedDocumentId: grantStatus.unlockedDocumentId,
            encryptionAvailable: isEncryptionKeyConfigured(this.#encryptionKey),
        };
    }

    async getStatus(
        userId: string,
        sessionToken?: string,
    ): Promise<DocumentLockStatusDto> {
        const row = await this.#readRow(userId);
        return this.#buildStatus(userId, sessionToken, row);
    }

    async setupPassword(
        userId: string,
        sessionToken: string | undefined,
        input: {
            password: string;
            autoLockPolicy?: DocumentAutoLockPolicy;
            unlockSession?: boolean;
            documentId?: string;
        },
    ): Promise<DocumentLockStatusDto> {
        const vault = this.#requireVault();
        this.#validatePassword(input.password);
        const policy = input.autoLockPolicy
            ? this.#validatePolicy(input.autoLockPolicy)
            : DEFAULT_DOCUMENT_AUTO_LOCK_POLICY;

        const existing = await this.#readRow(userId);
        if (existing) {
            throw new DocumentLockConflictError("私密文档密码已设置");
        }

        const passwordHash = await vault.passwords.hash(input.password);
        const currentTime = this.#now();

        const inserted = await this.#store.run(async (db) => {
            return await db.transaction(async (tx) => {
                const [check] = await tx
                    .select({ userId: userDocumentLocks.userId })
                    .from(userDocumentLocks)
                    .where(eq(userDocumentLocks.userId, userId))
                    .limit(1)
                    .all();
                if (check) return null;
                const row: LockRow = {
                    userId,
                    passwordHash,
                    autoLockPolicy: policy,
                    createdAt: currentTime,
                    updatedAt: currentTime,
                };
                await tx.insert(userDocumentLocks).values(row).run();
                return row;
            });
        });

        if (!inserted) {
            throw new DocumentLockConflictError("私密文档密码已设置");
        }

        if (input.unlockSession !== false && sessionToken) {
            this.#grants.grant(userId, sessionToken, policy, input.documentId);
        }

        await this.#audit.log({
            actorUserId: userId,
            action: "document.lock.setup",
            targetType: "user_document_lock",
            targetId: userId,
            metadata: { autoLockPolicy: policy },
        });

        return this.#buildStatus(userId, sessionToken, inserted);
    }

    async changePassword(
        userId: string,
        sessionToken: string | undefined,
        input: {
            currentPassword: string;
            newPassword: string;
        },
    ): Promise<DocumentLockStatusDto> {
        const vault = this.#requireVault();
        this.#validatePassword(input.newPassword, "新私密文档密码");

        const existing = await this.#readRow(userId);
        if (!existing) {
            throw new DocumentValidationError("尚未设置私密文档密码");
        }

        const valid = await vault.passwords.verify(
            input.currentPassword,
            existing.passwordHash,
        );
        if (!valid) {
            throw new DocumentLockInvalidPasswordError("原私密文档密码不正确");
        }

        const nextHash = await vault.passwords.hash(input.newPassword);
        const currentTime = this.#now();

        const updated = await this.#store.run(async (db) => {
            await db
                .update(userDocumentLocks)
                .set({
                    passwordHash: nextHash,
                    updatedAt: currentTime,
                })
                .where(eq(userDocumentLocks.userId, userId))
                .run();
            return {
                ...existing,
                passwordHash: nextHash,
                updatedAt: currentTime,
            };
        });

        this.#grants.revokeUser(userId);
        this.#events?.emitLockChanged(userId, {
            type: "relocked",
            updatedAt: currentTime,
        });

        await this.#audit.log({
            actorUserId: userId,
            action: "document.lock.password_change",
            targetType: "user_document_lock",
            targetId: userId,
        });

        return this.#buildStatus(userId, sessionToken, updated);
    }

    async resetPasswordWithAccountPassword(
        userId: string,
        sessionToken: string | undefined,
        input: {
            accountPassword: string;
            newPassword: string;
        },
    ): Promise<DocumentLockStatusDto> {
        const vault = this.#requireVault();
        this.#validatePassword(input.newPassword, "新私密文档密码");

        const existing = await this.#readRow(userId);
        if (!existing) {
            throw new DocumentValidationError("尚未设置私密文档密码");
        }

        const userRow = await this.#store.read(async (db) => {
            const [row] = await db
                .select({ passwordHash: users.passwordHash })
                .from(users)
                .where(eq(users.id, userId))
                .limit(1)
                .all();
            return row ?? null;
        });
        if (!userRow) {
            throw new DocumentValidationError("用户不存在");
        }

        const valid = await this.#auth.verifyPassword(
            input.accountPassword,
            userRow.passwordHash,
        );
        if (!valid) {
            throw new DocumentLockInvalidPasswordError("账号登录密码不正确");
        }

        const nextHash = await vault.passwords.hash(input.newPassword);
        const currentTime = this.#now();

        const updated = await this.#store.run(async (db) => {
            await db
                .update(userDocumentLocks)
                .set({
                    passwordHash: nextHash,
                    updatedAt: currentTime,
                })
                .where(eq(userDocumentLocks.userId, userId))
                .run();
            return {
                ...existing,
                passwordHash: nextHash,
                updatedAt: currentTime,
            };
        });

        this.#grants.revokeUser(userId);
        this.#events?.emitLockChanged(userId, {
            type: "relocked",
            updatedAt: currentTime,
        });

        await this.#audit.log({
            actorUserId: userId,
            action: "document.lock.password_reset",
            targetType: "user_document_lock",
            targetId: userId,
        });

        return this.#buildStatus(userId, sessionToken, updated);
    }

    async updatePolicy(
        userId: string,
        sessionToken: string | undefined,
        policyInput: DocumentAutoLockPolicy,
    ): Promise<DocumentLockStatusDto> {
        const policy = this.#validatePolicy(policyInput);
        const existing = await this.#readRow(userId);
        if (!existing) {
            throw new DocumentValidationError("请先设置私密文档密码");
        }

        const currentTime = this.#now();
        const updated = await this.#store.run(async (db) => {
            await db
                .update(userDocumentLocks)
                .set({
                    autoLockPolicy: policy,
                    updatedAt: currentTime,
                })
                .where(eq(userDocumentLocks.userId, userId))
                .run();
            return {
                ...existing,
                autoLockPolicy: policy,
                updatedAt: currentTime,
            };
        });

        // Always revoke existing grants when policy changes so stricter policies take immediate effect.
        this.#grants.revokeUser(userId);
        this.#events?.emitLockChanged(userId, {
            type: "policy_changed",
            updatedAt: currentTime,
        });

        return this.#buildStatus(userId, sessionToken, updated);
    }

    async unlock(
        userId: string,
        sessionToken: string | undefined,
        input: { password: string; documentId?: string },
    ): Promise<DocumentLockStatusDto> {
        const vault = this.#requireVault();
        const existing = await this.#readRow(userId);
        if (!existing) {
            throw new DocumentValidationError("尚未设置私密文档密码");
        }

        const valid = await vault.passwords.verify(
            input.password,
            existing.passwordHash,
        );
        if (!valid) {
            throw new DocumentLockInvalidPasswordError();
        }

        if (sessionToken) {
            const previous = this.#grants.getStatus(
                userId,
                sessionToken,
            ).unlockedDocumentId;
            this.#grants.grant(
                userId,
                sessionToken,
                existing.autoLockPolicy,
                input.documentId,
            );
            if (
                previous &&
                existing.autoLockPolicy === "on_leave" &&
                previous !== input.documentId
            ) {
                this.#events?.emitLockChanged(
                    userId,
                    {
                        type: "relocked",
                        updatedAt: this.#now(),
                        documentId: previous,
                    },
                    hashLockSessionToken(sessionToken),
                );
            }
        }

        return this.#buildStatus(userId, sessionToken, existing);
    }

    async relock(
        userId: string,
        sessionToken?: string,
    ): Promise<DocumentLockStatusDto> {
        this.#grants.revokeSession(sessionToken);
        this.#events?.emitLockChanged(
            userId,
            {
                type: "relocked",
                updatedAt: this.#now(),
            },
            sessionToken ? hashLockSessionToken(sessionToken) : undefined,
        );
        const row = await this.#readRow(userId);
        return this.#buildStatus(userId, sessionToken, row);
    }

    async verifyPassword(userId: string, password: string): Promise<boolean> {
        const vault = this.#requireVault();
        const existing = await this.#readRow(userId);
        if (!existing) return false;
        return await vault.passwords.verify(password, existing.passwordHash);
    }
}
