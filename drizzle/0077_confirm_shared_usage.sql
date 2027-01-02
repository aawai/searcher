-- Old shared providers defaulted to approved even when the deployment restricted use.
UPDATE `ai_providers` SET `shared_usage_pending` = 1 WHERE `scope` = 'system' AND `shared_usage_pending` = 0;
