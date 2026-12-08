-- A browser can retry or rename a finished round without inserting a second score.
ALTER TABLE one_to_fifty_scores ADD COLUMN round_id TEXT;
CREATE UNIQUE INDEX idx_one_to_fifty_client_round ON one_to_fifty_scores(client_id, round_id);
