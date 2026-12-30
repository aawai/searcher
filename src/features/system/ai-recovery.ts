import type { DatabaseSync } from "node:sqlite";
import { aiRestoreBlock } from "../../db/ai-restore.ts";
import { configurationId, type ProviderRow } from "../ai/capability-policy.ts";
import type { ModelPurpose } from "../../shared/ai/capability.ts";
import { expire, redact } from "../ai/task-state.ts";
import { freezeBackupTasks } from "./ai-backup.ts";

export function markAiSnapshot(db: DatabaseSync) {
    db.prepare("INSERT OR IGNORE INTO ai_restore_state(id,lineage) VALUES(1,?)")
        .run(crypto.randomUUID());
}

// Only copy protection data, never attach the untrusted archive to the live DB.
// Column names come from constant projections or the running schema, not the zip.
function stage(live: DatabaseSync, copy: DatabaseSync, name: string, query: string, key: string) {
    const rows = live.prepare(query);
    const fields = rows.columns().map(c => `"${c.name.replaceAll('"', '""')}"`);
    copy.exec(`CREATE TEMP TABLE ${name}(${fields.join(",")}, PRIMARY KEY(${key})) WITHOUT ROWID`);
    const insert = copy.prepare(`INSERT INTO ${name} VALUES (${fields.map(() => "?").join(",")})`);
    for (const row of rows.iterate()) insert.run(...Object.values(row));
}

function stageLedger(live: DatabaseSync, copy: DatabaseSync) {
    stage(live, copy, "owners", `SELECT id,created_at,disabled,soft_deleted_at FROM users`, "id");
    stage(live, copy, "jobs", `SELECT id,user_id,key_hash,request_hash,kind,
        generation,seq,status,terminal_at,created_at,updated_at,conversation_id,
        payload_json IS NOT NULL AS has_body,
        CASE WHEN json_valid(target_json) THEN json_object(
            'authorizationVersion',json_extract(target_json,'$.authorizationVersion'),
            'recipients',json_extract(target_json,'$.recipients'),
            'providerId',coalesce(nullif(provider_id,''),json_extract(target_json,'$.providerId')),
            'modelId',coalesce(nullif(model_id,''),json_extract(target_json,'$.modelId'))) END AS auth
        FROM ai_tasks`, "id");
    copy.exec("CREATE INDEX jobs_owner ON jobs(user_id)");
    stage(live, copy, "attempts", "SELECT * FROM ai_task_attempts", "id");
    stage(live, copy, "limits_now", "SELECT * FROM ai_usage_limits", "scope");
}

function incomplete(copy: DatabaseSync) {
    return !!copy.prepare(`SELECT 1 FROM ai_tasks t LEFT JOIN jobs j ON j.id=t.id
        WHERE j.id IS NULL OR j.user_id<>t.user_id OR j.key_hash<>t.key_hash
        UNION ALL SELECT 1 FROM ai_task_attempts a LEFT JOIN attempts b ON b.id=a.id
        WHERE b.id IS NULL OR a.user_id<>b.user_id OR a.task_id<>b.task_id OR a.ordinal<>b.ordinal
            OR (a.dispatched_at IS NOT NULL AND b.dispatched_at IS NULL)
            OR (a.cost_micros IS NOT NULL AND a.cost_micros IS NOT b.cost_micros)
        UNION ALL SELECT 1 FROM ai_usage_limits l LEFT JOIN limits_now n ON l.scope=n.scope
            WHERE n.scope IS NULL OR n.revision<l.revision
        UNION ALL SELECT 1 FROM jobs j LEFT JOIN owners o ON j.user_id=o.id WHERE o.id IS NULL
        UNION ALL SELECT 1 FROM attempts a LEFT JOIN jobs j ON j.id=a.task_id
            WHERE j.id IS NULL OR j.user_id<>a.user_id LIMIT 1`).get();
}

function reconcileRestrictions(live: DatabaseSync, copy: DatabaseSync) {
    // Ledger lineage rotates on quarantine. Revocations instead follow the
    // account incarnation, and a failed probe follows its exact configuration.
    copy.exec(`DELETE FROM ai_capability_checks WHERE reason IS NULL OR configuration_id='';
        UPDATE users AS u SET disabled=max(u.disabled,o.disabled),
            soft_deleted_at=coalesce(u.soft_deleted_at,o.soft_deleted_at)
        FROM owners o WHERE u.id=o.id AND u.created_at=o.created_at
            AND (o.disabled OR o.soft_deleted_at IS NOT NULL);
        DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE disabled OR soft_deleted_at IS NOT NULL)`);
    stage(live, copy, "checks_now", `SELECT c.model_pk,c.purpose,c.configuration_id,c.checked_at,c.reason,p.owner_user_id
        FROM ai_capability_checks c JOIN ai_models m ON m.id=c.model_pk JOIN ai_providers p ON p.id=m.provider_id
        WHERE c.reason IS NOT NULL AND c.configuration_id<>''`, "model_pk,purpose");
    const save = copy.prepare(`INSERT OR REPLACE INTO ai_capability_checks(model_pk,purpose,configuration_id,checked_at,reason)
        VALUES(?,?,?,?,?)`);
    for (const r of copy.prepare(`SELECT n.*,p.id,p.scope,p.base_url,p.encrypted_api_key,p.protocol,p.auth_mode,p.discovery_mode,
            m.model_id,m.metadata_json,m.supports_text,m.supports_streaming,m.supports_vision,m.supports_tools
        FROM checks_now n JOIN ai_models m ON m.id=n.model_pk JOIN ai_providers p ON p.id=m.provider_id
        WHERE p.owner_user_id IS n.owner_user_id AND (p.scope='system' OR EXISTS(
            SELECT 1 FROM owners o JOIN users u ON u.id=o.id AND u.created_at=o.created_at WHERE o.id=p.owner_user_id))`).iterate()) {
        const id = configurationId({
            id: String(r.id), ownerUserId: r.owner_user_id as string | null, scope: r.scope as ProviderRow["scope"],
            baseUrl: String(r.base_url), encryptedApiKey: String(r.encrypted_api_key), enabled: true,
            protocol: r.protocol as ProviderRow["protocol"], authMode: r.auth_mode as ProviderRow["authMode"],
            discoveryMode: r.discovery_mode as ProviderRow["discoveryMode"],
        }, {
            id: String(r.model_pk), modelId: String(r.model_id), metadataJson: r.metadata_json as string | null,
            enabled: true, visibleToUsers: true, supportsText: !!r.supports_text, supportsStreaming: !!r.supports_streaming,
            supportsVision: !!r.supports_vision, supportsTools: !!r.supports_tools,
        }, r.purpose as ModelPurpose);
        if (id === r.configuration_id) save.run(r.model_pk, r.purpose, id, r.checked_at, r.reason);
    }
}
function reconcileLedger(copy: DatabaseSync, now: number, blocked: boolean) {
    // An ID collision is not evidence of ownership. Fail before replacing either
    // account, rather than attaching private charges or allowing duplicate keys.
    if (copy.prepare(`SELECT 1 FROM users u JOIN owners o ON o.id=u.id
        JOIN jobs j ON j.user_id=u.id WHERE o.created_at<>u.created_at
        UNION ALL SELECT 1 FROM ai_tasks t JOIN jobs j ON t.id=j.id
            WHERE t.user_id<>j.user_id OR t.key_hash<>j.key_hash
        UNION ALL SELECT 1 FROM ai_task_attempts a JOIN attempts b ON a.id=b.id
            WHERE a.user_id<>b.user_id OR a.task_id<>b.task_id OR a.ordinal<>b.ordinal LIMIT 1`).get())
        throw new Error("AI 账户或尝试归属冲突，未还原。请先核实原实例记录。");

    // A new account can own a shared hold even when the administrator is
    // restoring an older user list. Never bring back its credentials or role.
    copy.prepare(`INSERT INTO users(id,username,display_name,password_hash,disabled,created_at,updated_at)
        SELECT o.id,'retired-'||lower(hex(randomblob(16))),'已隔离的用量记录','',1,o.created_at,?
        FROM owners o WHERE NOT EXISTS(SELECT 1 FROM users u WHERE u.id=o.id)
        AND EXISTS(SELECT 1 FROM jobs j WHERE j.user_id=o.id)`).run(now);
    copy.exec(`INSERT INTO ai_tasks(id,user_id,key_hash,kind,provider_id,model_id,budget_json,confirmed,
            status,generation,seq,created_at,updated_at,terminal_at)
        SELECT id,user_id,key_hash,'','','','{}',0,
            CASE WHEN status='succeeded' THEN 'running' ELSE status END,generation,seq,
            created_at,updated_at,terminal_at
        FROM jobs WHERE id NOT IN (SELECT id FROM ai_tasks);
        UPDATE ai_tasks AS t SET generation=max(t.generation,j.generation)+1,seq=max(t.seq,j.seq)+1,
            -- A later success has no corresponding result in the archive.
            -- Freeze it against the merged attempts before publishing the copy.
            status=CASE WHEN j.status='succeeded' AND t.status<>'succeeded' THEN 'running' ELSE j.status END,
            updated_at=j.updated_at,terminal_at=coalesce(t.terminal_at,j.terminal_at)
            FROM jobs j WHERE j.id=t.id;
        DELETE FROM ai_task_attempts AS old WHERE EXISTS(
            SELECT 1 FROM attempts a WHERE a.id=old.id
            AND (a.dispatched_at IS NOT NULL OR old.dispatched_at IS NULL)
            AND (old.cost_micros IS NULL OR old.cost_micros IS a.cost_micros));
        INSERT INTO ai_task_attempts SELECT * FROM attempts WHERE id NOT IN (SELECT id FROM ai_task_attempts);
        DELETE FROM ai_usage_limits WHERE EXISTS(SELECT 1 FROM limits_now n
            WHERE n.scope=ai_usage_limits.scope AND n.revision>=ai_usage_limits.revision);
        INSERT OR IGNORE INTO ai_usage_limits SELECT * FROM limits_now;
        DELETE FROM ai_cost_consents;`);
    freezeBackupTasks(copy, now);
    // Only the authorization of unresolved attempts survives for post-snapshot
    // tasks; do not materialize their prompts even in temporary tables.
    copy.exec(`UPDATE ai_tasks AS t SET target_json=json_set(j.auth,'$.recipients',json((
            SELECT json_group_array(DISTINCT json_object('providerId',a.provider_id,'modelId',a.model_id))
            FROM ai_task_attempts a CROSS JOIN json_each(j.auth,'$.recipients') r
            WHERE a.task_id=j.id AND a.user_id=j.user_id AND a.status IN ('unknown','settled')
            AND a.cost_micros IS NULL AND r.value->>'providerId'=a.provider_id AND r.value->>'modelId'=a.model_id
        ))),kind=j.kind FROM jobs j
        WHERE j.id=t.id AND t.payload_json IS NULL AND EXISTS(
            SELECT 1 FROM ai_task_attempts a WHERE a.task_id=t.id
            AND a.status IN ('unknown','settled') AND a.cost_micros IS NULL);
        UPDATE ai_tasks AS t SET target_json=NULL,kind='' WHERE t.payload_json IS NULL
            AND t.target_json IS NOT NULL AND NOT EXISTS(
                SELECT 1 FROM ai_task_attempts a WHERE a.task_id=t.id
                AND a.status IN ('unknown','settled') AND a.cost_micros IS NULL)`);
    for (const row of copy.prepare(`SELECT id FROM ai_tasks t WHERE payload_json IS NOT NULL AND
        (? OR NOT EXISTS(SELECT 1 FROM jobs j JOIN owners o ON o.id=j.user_id WHERE j.id=t.id
            AND o.soft_deleted_at IS NULL AND j.has_body AND j.request_hash=t.request_hash
            AND j.conversation_id IS t.conversation_id))`).all(Number(blocked)))
        redact(copy, String(row.id));
}

function pruneContent(live: DatabaseSync, copy: DatabaseSync, sameInstance: boolean) {
    stage(live, copy, "chats", `SELECT id,user_id FROM ai_conversations WHERE history_enabled=1
        AND temporary_delete_pending=0 AND deleted_at IS NULL`, "id");
    stage(live, copy, "messages_now", "SELECT id,conversation_id FROM ai_messages", "id");
    stage(live, copy, "holds", `SELECT asset_id,kind,holder_id,h.conversation_id,user_id FROM ai_asset_holds h
        JOIN ai_blobs b ON b.id=h.asset_id WHERE b.state NOT IN ('pending','deleting')`, "asset_id,kind,holder_id");
    stage(live, copy, "versions", "SELECT id,user_id FROM ai_source_versions", "id");
    stage(live, copy, "links", "SELECT id,user_id,message_id FROM ai_artifact_links", "id");
    stage(live, copy, "docs", "SELECT id,user_id,is_locked,deleted_at FROM documents", "id");
    stage(live, copy, "source_links", `SELECT l.source_id,l.version_id,s.user_id FROM ai_source_links l
        JOIN ai_sources s ON s.id=l.source_id`, "source_id,version_id");
    stage(live, copy, "receipts", `SELECT id,user_id,digest,document_id,version,created_at
        FROM ai_artifact_receipts`, "id");
    stage(live, copy, "memories", "SELECT id,user_id FROM ai_memories", "id");
    // A removed conversation hold invalidates request attachments even when
    // another independent save still protects the same physical original.
    for (const task of copy.prepare(`SELECT id FROM ai_tasks t WHERE payload_json IS NOT NULL AND EXISTS(
        SELECT 1 FROM ai_asset_holds h WHERE h.conversation_id=t.conversation_id AND NOT EXISTS(
            SELECT 1 FROM holds l WHERE l.asset_id=h.asset_id AND l.kind=h.kind
            AND l.holder_id=h.holder_id AND l.conversation_id=h.conversation_id AND l.user_id=t.user_id))`).all())
        redact(copy, String(task.id));
    copy.exec(`DELETE FROM ai_conversations AS c WHERE NOT EXISTS(
            SELECT 1 FROM chats l JOIN owners o ON o.id=l.user_id WHERE l.id=c.id AND l.user_id=c.user_id
            AND o.soft_deleted_at IS NULL);
        DELETE FROM ai_messages AS m WHERE NOT EXISTS(SELECT 1 FROM messages_now n
            WHERE n.id=m.id AND n.conversation_id=m.conversation_id);
        DELETE FROM ai_asset_holds AS h WHERE NOT EXISTS(SELECT 1 FROM holds l JOIN ai_blobs b ON b.id=l.asset_id
            JOIN owners o ON o.id=b.user_id WHERE l.asset_id=h.asset_id AND l.kind=h.kind AND l.holder_id=h.holder_id
            AND l.conversation_id IS h.conversation_id AND b.user_id=l.user_id AND o.soft_deleted_at IS NULL);
        DELETE FROM ai_messages AS m WHERE EXISTS(SELECT 1 FROM json_each(m.parts_json) p
            WHERE p.type='object' AND p.value->>'$.type'='attachment'
                AND (json_type(p.value,'$.data') IS NOT 'text' OR p.value->>'$.data'='')
                AND NOT EXISTS(SELECT 1 FROM ai_asset_holds h
                WHERE h.kind='conversation' AND h.asset_id=p.value->>'$.id' AND h.conversation_id=m.conversation_id));
        DELETE FROM ai_images WHERE NOT EXISTS(SELECT 1 FROM ai_asset_holds h
            WHERE h.kind='image' AND h.asset_id=ai_images.asset_id AND h.holder_id=ai_images.id);
        DELETE FROM ai_source_versions AS v WHERE NOT EXISTS(SELECT 1 FROM versions l JOIN owners o ON o.id=l.user_id
            WHERE l.id=v.id AND l.user_id=v.user_id AND o.soft_deleted_at IS NULL)
            OR (asset_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM ai_asset_holds h
            WHERE h.kind='source' AND h.asset_id=v.asset_id AND h.holder_id=v.id));
        DELETE FROM ai_source_links AS l WHERE NOT EXISTS(
            SELECT 1 FROM source_links n JOIN ai_sources s ON s.id=n.source_id AND s.user_id=n.user_id
            JOIN ai_source_versions v ON v.id=n.version_id AND v.user_id=n.user_id
            WHERE n.source_id=l.source_id AND n.version_id=l.version_id);
        UPDATE ai_sources AS s SET current_id=NULL WHERE current_id IS NOT NULL AND NOT EXISTS(
            SELECT 1 FROM ai_source_links WHERE source_id=s.id AND version_id=s.current_id);
        UPDATE ai_sources AS s SET pending_id=NULL WHERE pending_id IS NOT NULL AND NOT EXISTS(
            SELECT 1 FROM ai_source_links WHERE source_id=s.id AND version_id=s.pending_id);
        DELETE FROM ai_sources WHERE current_id IS NULL AND pending_id IS NULL;
        DELETE FROM ai_source_versions AS v WHERE NOT EXISTS(
            SELECT 1 FROM ai_source_links WHERE version_id=v.id);
        DELETE FROM ai_blobs WHERE NOT EXISTS(SELECT 1 FROM ai_asset_holds h WHERE h.asset_id=ai_blobs.id);
        DELETE FROM ai_memories AS m WHERE NOT EXISTS(SELECT 1 FROM memories l JOIN owners o ON o.id=l.user_id
            WHERE l.id=m.id AND l.user_id=m.user_id AND o.soft_deleted_at IS NULL);
        DELETE FROM ai_document_snapshots WHERE NOT EXISTS(SELECT 1 FROM docs d
            WHERE d.id=ai_document_snapshots.document_id AND d.is_locked=0 AND d.deleted_at IS NULL);
        DELETE FROM ai_research WHERE task_id NOT IN (SELECT id FROM ai_tasks WHERE payload_json IS NOT NULL);
        UPDATE ai_conversations SET active_leaf_message_id=NULL WHERE active_leaf_message_id NOT IN (SELECT id FROM ai_messages);
        UPDATE ai_artifact_receipts SET undo_json=NULL;`);
    // Losing a dispatched attempt rotates lineage. An identical independent
    // receipt still proves this document existed here before its deletion.
    copy.prepare(`DELETE FROM documents AS d WHERE EXISTS(
        SELECT 1 FROM ai_artifact_receipts a WHERE a.document_id=d.id AND a.user_id=d.user_id
            AND (? OR EXISTS(SELECT 1 FROM receipts r JOIN owners o ON o.id=r.user_id
                JOIN users u ON u.id=o.id AND u.created_at=o.created_at
                WHERE r.id=a.id AND r.user_id=a.user_id AND r.document_id=a.document_id
                AND r.digest=a.digest AND r.version=a.version AND r.created_at=a.created_at)))
        AND NOT EXISTS(SELECT 1 FROM docs l WHERE l.id=d.id AND l.user_id=d.user_id)`).run(Number(sameInstance));
    copy.exec(`
        UPDATE documents AS d SET deleted_at=l.deleted_at FROM docs l
            JOIN owners o ON o.id=l.user_id JOIN users u ON u.id=o.id AND u.created_at=o.created_at
            WHERE d.id=l.id AND d.user_id=l.user_id AND d.deleted_at IS NULL AND l.deleted_at IS NOT NULL
            AND EXISTS(SELECT 1 FROM ai_artifact_receipts a WHERE a.document_id=d.id AND a.user_id=d.user_id);
        INSERT INTO ai_artifact_receipts(id,user_id,digest,document_id,version,created_at)
            SELECT r.id,r.user_id,r.digest,r.document_id,r.version,r.created_at FROM receipts r
            JOIN owners o ON o.id=r.user_id JOIN users u ON u.id=o.id AND u.created_at=o.created_at
            WHERE true
            ON CONFLICT(id) DO UPDATE SET digest=excluded.digest WHERE ai_artifact_receipts.user_id=excluded.user_id;
        DELETE FROM ai_artifact_links AS a WHERE NOT EXISTS(SELECT 1 FROM links l
            WHERE l.id=a.id AND l.user_id=a.user_id AND l.message_id IS a.message_id)`);
    if (sameInstance) copy.exec(`
        DELETE FROM ai_providers WHERE owner_user_id IS NOT NULL AND NOT EXISTS(
            SELECT 1 FROM owners o WHERE o.id=ai_providers.owner_user_id AND o.soft_deleted_at IS NULL);
        DELETE FROM ai_web_search_configs WHERE owner_user_id IS NOT NULL AND NOT EXISTS(
            SELECT 1 FROM owners o WHERE o.id=ai_web_search_configs.owner_user_id AND o.soft_deleted_at IS NULL);
        DELETE FROM ai_spaces WHERE NOT EXISTS(
            SELECT 1 FROM owners o WHERE o.id=ai_spaces.user_id AND o.soft_deleted_at IS NULL)`);
}

// Called on the private candidate under DatabaseStore.exclusiveRestore, after
// migration/validation and before any candidate file is installed.
export function reconcileAiRestore(live: DatabaseSync, copy: DatabaseSync, snapshotAt: number, now: number, preTasks: boolean) {
    copy.exec("PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON");
    const lineage = live.prepare("SELECT lineage FROM ai_restore_state WHERE id=1").get()?.lineage;
    const archived = copy.prepare("SELECT lineage FROM ai_restore_state WHERE id=1").get()?.lineage;
    stageLedger(live, copy);
    const previous = aiRestoreBlock(live);
    const source = aiRestoreBlock(copy);
    const sameInstance = typeof lineage === "string" && lineage.length > 0 && archived === lineage;
    const blocked = !sameInstance || !!previous || !!source || incomplete(copy);
    const boundary = Math.min(snapshotAt, previous?.snapshotAt ?? snapshotAt, source?.snapshotAt ?? snapshotAt);
    reconcileRestrictions(live, copy);
    reconcileLedger(copy, now, blocked);
    // Pre-task formats contain only user-owned history, not paid job payloads.
    if (!preTasks || sameInstance) pruneContent(live, copy, sameInstance);
    else copy.exec(`DELETE FROM ai_conversations WHERE history_enabled=0 OR deleted_at IS NOT NULL
        OR temporary_delete_pending=1;
        DELETE FROM ai_blobs WHERE NOT EXISTS(SELECT 1 FROM ai_asset_holds h WHERE h.asset_id=ai_blobs.id)`);
    if (!blocked) {
        stage(live, copy, "shared", `SELECT id,shared_usage_pending,updated_at FROM ai_providers
            WHERE scope='system'`, "id");
        copy.exec(`UPDATE ai_providers AS p SET shared_usage_pending=1 WHERE scope='system'
            AND NOT EXISTS(SELECT 1 FROM shared s WHERE s.id=p.id AND s.shared_usage_pending=0
                AND s.updated_at=p.updated_at)`);
    }
    expire(copy, now);
    copy.exec("DELETE FROM ai_restore_state");
    copy.prepare("INSERT INTO ai_restore_state(id,lineage,snapshot_at,blocked_at) VALUES(1,?,?,?)")
        .run(blocked ? crypto.randomUUID() : lineage, boundary, blocked ? now : null);
    if (blocked) copy.exec("UPDATE ai_providers SET shared_usage_pending=1 WHERE scope='system'");
    copy.exec("INSERT INTO ai_search_fts(ai_search_fts) VALUES('rebuild'); VACUUM");
    if (copy.prepare("PRAGMA foreign_key_check").get()) throw new Error("AI 保护记录关联不完整，未还原");
    return blocked ? boundary : null;
}
