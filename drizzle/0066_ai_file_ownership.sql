-- A legacy path may be shared with another database. State changes (notably
-- missing and pending) must not turn a borrowed path into a deletion ticket.
INSERT OR IGNORE INTO ai_asset_deletions(storage_ref)
 SELECT 'shared:' || storage_ref FROM ai_blobs
 WHERE storage_ref IS NOT NULL AND state IN ('legacy','missing','pending','deleting');
--> statement-breakpoint
CREATE TRIGGER ai_asset_borrow AFTER INSERT ON ai_blobs
WHEN NEW.storage_ref IS NOT NULL AND NEW.state IN ('legacy','missing')
BEGIN
 INSERT OR IGNORE INTO ai_asset_deletions(storage_ref) VALUES('shared:' || NEW.storage_ref);
END;
--> statement-breakpoint
CREATE TRIGGER ai_asset_takeover AFTER UPDATE OF storage_ref ON ai_blobs
WHEN OLD.storage_ref IS NOT NULL AND OLD.storage_ref IS NOT NEW.storage_ref
BEGIN
 INSERT OR IGNORE INTO ai_asset_deletions(storage_ref)
 SELECT OLD.storage_ref WHERE OLD.state='missing' AND NOT EXISTS
   (SELECT 1 FROM ai_asset_deletions WHERE storage_ref='shared:' || OLD.storage_ref);
 DELETE FROM ai_asset_deletions WHERE storage_ref='shared:' || OLD.storage_ref;
END;
--> statement-breakpoint
DROP TRIGGER ai_asset_unlink;
--> statement-breakpoint
CREATE TRIGGER ai_asset_unlink AFTER DELETE ON ai_blobs WHEN OLD.storage_ref IS NOT NULL
BEGIN
 INSERT OR IGNORE INTO ai_asset_deletions(storage_ref)
 SELECT OLD.storage_ref WHERE NOT EXISTS
   (SELECT 1 FROM ai_asset_deletions WHERE storage_ref='shared:' || OLD.storage_ref);
 DELETE FROM ai_asset_deletions WHERE storage_ref='shared:' || OLD.storage_ref;
END;
