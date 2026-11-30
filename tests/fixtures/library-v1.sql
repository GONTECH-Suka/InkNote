-- The first delivered library format, before material basket metadata was added.
CREATE TABLE notes (id TEXT PRIMARY KEY,relative_path TEXT NOT NULL UNIQUE,title_cache TEXT NOT NULL,body_search_cache TEXT NOT NULL,updated_at INTEGER NOT NULL);
CREATE TABLE drafts (id TEXT PRIMARY KEY,intent TEXT NOT NULL,target_note_id TEXT REFERENCES notes(id),lifecycle TEXT NOT NULL,body_markdown TEXT NOT NULL,attachment_asset_ids TEXT NOT NULL,edit_seq INTEGER NOT NULL,saved_seq INTEGER,context_epoch INTEGER NOT NULL DEFAULT 0,active_operation_id TEXT,updated_at INTEGER NOT NULL);
CREATE UNIQUE INDEX one_target_draft ON drafts(target_note_id) WHERE lifecycle IN ('active','retained');
CREATE TABLE save_operations (operation_id TEXT PRIMARY KEY,draft_id TEXT NOT NULL REFERENCES drafts(id),submitted_seq INTEGER NOT NULL,attempt_no INTEGER NOT NULL DEFAULT 0,intent TEXT NOT NULL,target_note_id TEXT,context_epoch INTEGER NOT NULL,note_id TEXT NOT NULL,target_ref TEXT NOT NULL,phase TEXT NOT NULL,base_hash TEXT,expected_hash TEXT,stage_ref TEXT,error_code TEXT,result_json TEXT,recovery_draft_id TEXT,warnings_json TEXT,UNIQUE(draft_id,submitted_seq));
CREATE UNIQUE INDEX one_target_operation ON save_operations(note_id) WHERE phase IN ('preparing','prepared');
CREATE TABLE assets (id TEXT PRIMARY KEY,relative_path TEXT NOT NULL UNIQUE,width INTEGER NOT NULL,height INTEGER NOT NULL,mime TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'original',material_id TEXT REFERENCES materials(id));
CREATE TABLE materials (id TEXT PRIMARY KEY,original_asset_id TEXT NOT NULL REFERENCES assets(id),status TEXT NOT NULL DEFAULT 'pending',edit_seq INTEGER NOT NULL DEFAULT 0,state_seq INTEGER NOT NULL DEFAULT 0,in_basket INTEGER NOT NULL DEFAULT 1,basket_order INTEGER NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE note_assets (note_id TEXT NOT NULL REFERENCES notes(id),asset_id TEXT NOT NULL REFERENCES assets(id),PRIMARY KEY(note_id,asset_id));
INSERT INTO notes VALUES ('11111111-1111-4111-8111-111111111111','notes/legacy.md','升级前笔记','旧正文',10);
INSERT INTO drafts VALUES ('22222222-2222-4222-8222-222222222222','edit','11111111-1111-4111-8111-111111111111','retained','# 未正式保存的旧草稿','[]',2,1,1,NULL,20);
PRAGMA application_id = 1229867854;
PRAGMA user_version = 1;
