-- Upgrade the recorded v1 fixture to the delivered basket format.
CREATE TABLE library_meta (key TEXT PRIMARY KEY,value INTEGER NOT NULL);
INSERT INTO library_meta VALUES ('basket_revision',9);
ALTER TABLE materials ADD COLUMN annotations_json TEXT NOT NULL DEFAULT '{"schemaVersion":1,"items":[],"crops":[]}';
ALTER TABLE materials ADD COLUMN source_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE drafts ADD COLUMN input_material_seqs TEXT NOT NULL DEFAULT '[]';
ALTER TABLE drafts ADD COLUMN decisions_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE save_operations ADD COLUMN pending_effects_json TEXT;
INSERT INTO assets(id,relative_path,width,height,mime,kind) VALUES ('33333333-3333-4333-8333-333333333333','assets/33333333-3333-4333-8333-333333333333.png',4,3,'image/png','original');
INSERT INTO materials(id,original_asset_id,status,edit_seq,state_seq,in_basket,basket_order,created_at,annotations_json,source_json)
VALUES ('44444444-4444-4444-8444-444444444444','33333333-3333-4333-8333-333333333333','ignored',7,4,1,5,10,'{"schemaVersion":1,"items":[],"crops":[{"cropId":"55555555-5555-4555-8555-555555555555","rect":{"x":1,"y":1,"width":2,"height":2}}]}','{"appName":"Legacy reader"}');
UPDATE assets SET material_id='44444444-4444-4444-8444-444444444444';
PRAGMA user_version = 2;
