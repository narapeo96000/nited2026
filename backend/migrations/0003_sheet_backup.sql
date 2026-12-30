-- คิวสำรองลง Google Sheet: ทุกการเขียนของระบบที่ใช้ D1 เป็นหลักจะเข้าคิวใน transaction เดียวกับข้อมูล จึงไม่มีรายการตกหล่น
-- คิวเก็บแค่ว่า "รายการใดเปลี่ยน" ตอนส่งจะอ่านค่าล่าสุดเสมอ แก้หลายครั้งติดกันจึงส่งครั้งเดียว
CREATE TABLE sheet_outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,   -- เพิ่มขึ้นเสมอ ฝั่งชีตใช้กันข้อมูลเก่ามาทับข้อมูลใหม่
  entity TEXT NOT NULL CHECK (entity IN ('evaluation','organization','user')),
  entity_id INTEGER NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  queued_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE (entity, entity_id)
) STRICT;
CREATE INDEX ix_outbox_due ON sheet_outbox(tries, seq);
INSERT INTO settings(key, value) VALUES ('backup:lease', '0');

CREATE VIEW v_evaluation_master AS       -- ระบบที่แบบนิเทศนี้สังกัด ใช้ D1 เป็นหลักหรือยัง
SELECT e.id FROM evaluations e JOIN visits v ON v.id = e.visit_id JOIN organizations o ON o.id = v.org_id
JOIN settings s ON s.key = 'master:' || o.type_code WHERE s.value = '"d1"';

CREATE TRIGGER tg_bk_legacy_i AFTER INSERT ON legacy_records WHEN EXISTS (SELECT 1 FROM v_evaluation_master WHERE id = NEW.evaluation_id) BEGIN
  DELETE FROM sheet_outbox WHERE entity = 'evaluation' AND entity_id = NEW.evaluation_id;
  INSERT INTO sheet_outbox(entity, entity_id) VALUES ('evaluation', NEW.evaluation_id);
END;
CREATE TRIGGER tg_bk_legacy_u AFTER UPDATE ON legacy_records WHEN EXISTS (SELECT 1 FROM v_evaluation_master WHERE id = NEW.evaluation_id) BEGIN
  DELETE FROM sheet_outbox WHERE entity = 'evaluation' AND entity_id = NEW.evaluation_id;
  INSERT INTO sheet_outbox(entity, entity_id) VALUES ('evaluation', NEW.evaluation_id);
END;
CREATE TRIGGER tg_bk_eval_del AFTER UPDATE OF deleted_at ON evaluations
WHEN NEW.deleted_at IS NOT OLD.deleted_at AND EXISTS (SELECT 1 FROM v_evaluation_master WHERE id = NEW.id) BEGIN
  DELETE FROM sheet_outbox WHERE entity = 'evaluation' AND entity_id = NEW.id;
  INSERT INTO sheet_outbox(entity, entity_id) VALUES ('evaluation', NEW.id);
END;
CREATE TRIGGER tg_bk_org_i AFTER INSERT ON organizations WHEN (SELECT value FROM settings WHERE key = 'master:' || NEW.type_code) = '"d1"' BEGIN
  INSERT INTO sheet_outbox(entity, entity_id) VALUES ('organization', NEW.id);
END;
CREATE TRIGGER tg_bk_org_u AFTER UPDATE OF register, deleted_at ON organizations
WHEN (NEW.register <> OLD.register OR NEW.deleted_at IS NOT OLD.deleted_at) AND (SELECT value FROM settings WHERE key = 'master:' || NEW.type_code) = '"d1"' BEGIN
  DELETE FROM sheet_outbox WHERE entity = 'organization' AND entity_id = NEW.id;
  INSERT INTO sheet_outbox(entity, entity_id) VALUES ('organization', NEW.id);
END;
CREATE TRIGGER tg_bk_user_role AFTER INSERT ON user_roles WHEN (SELECT value FROM settings WHERE key = 'master:users') = '"d1"' BEGIN
  DELETE FROM sheet_outbox WHERE entity = 'user' AND entity_id = NEW.user_id;
  INSERT INTO sheet_outbox(entity, entity_id) VALUES ('user', NEW.user_id);
END;
CREATE TRIGGER tg_bk_user_u AFTER UPDATE OF username, password_hash, status ON users WHEN (SELECT value FROM settings WHERE key = 'master:users') = '"d1"' BEGIN
  DELETE FROM sheet_outbox WHERE entity = 'user' AND entity_id = NEW.id;
  INSERT INTO sheet_outbox(entity, entity_id) VALUES ('user', NEW.id);
END;
CREATE TRIGGER tg_bk_people_u AFTER UPDATE OF full_name, phone ON people
WHEN (SELECT value FROM settings WHERE key = 'master:users') = '"d1"' AND EXISTS (SELECT 1 FROM users WHERE person_id = NEW.id) BEGIN
  DELETE FROM sheet_outbox WHERE entity = 'user' AND entity_id IN (SELECT id FROM users WHERE person_id = NEW.id);
  INSERT INTO sheet_outbox(entity, entity_id) SELECT 'user', id FROM users WHERE person_id = NEW.id;
END;
