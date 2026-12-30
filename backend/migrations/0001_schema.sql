-- ฐานข้อมูลกลางระบบนิเทศออนไลน์ จ.นราธิวาส (nited-core)
-- เอนจิน: Cloudflare D1 (SQLite)  วันที่เก็บเป็น ค.ศ. ISO-8601  ปีการศึกษาเก็บเป็น พ.ศ.
-- หลักการ: เพิ่มสังกัด / แบบนิเทศ / ข้อคำถาม / รอบนิเทศ = เพิ่มแถว ไม่ต้องแก้ตาราง

-- ===== 1. ข้อมูลอ้างอิง =====
CREATE TABLE areas (                       -- จังหวัด > อำเภอ > ตำบล
  id INTEGER PRIMARY KEY,
  parent_id INTEGER REFERENCES areas(id),
  level TEXT NOT NULL CHECK (level IN ('province','district','subdistrict')),
  name TEXT NOT NULL CHECK (name = trim(name) AND name <> ''),
  lat_min REAL, lat_max REAL, lng_min REAL, lng_max REAL,   -- กรอบไว้ตรวจพิกัดที่น่าจะผิด
  UNIQUE (parent_id, level, name)
) STRICT;

CREATE TABLE area_aliases (                -- สะกดต่างกันแต่เป็นที่เดียวกัน เช่น สุไหงโกลก
  parent_id INTEGER NOT NULL REFERENCES areas(id),
  alias TEXT NOT NULL,
  area_id INTEGER NOT NULL REFERENCES areas(id),
  PRIMARY KEY (parent_id, alias)
) STRICT, WITHOUT ROWID;

CREATE TABLE org_types (                   -- เอกชน / ปอเนาะ / ตาดีกา / มัธยม / ประถม / ฯลฯ
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  attrs_schema TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(attrs_schema)),  -- นิยามช่องเฉพาะประเภท ใช้สร้างฟอร์ม
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))
) STRICT, WITHOUT ROWID;

-- ===== 2. สถานศึกษา =====
CREATE TABLE organizations (
  id INTEGER PRIMARY KEY,
  type_code TEXT NOT NULL REFERENCES org_types(code),
  official_code TEXT NOT NULL CHECK (official_code = trim(official_code) AND official_code <> '' AND official_code NOT GLOB '*[^A-Za-z0-9-]*'),
  name TEXT NOT NULL CHECK (trim(name) <> ''),
  subtype TEXT,                            -- เช่น สามัญ / สามัญควบคู่ศาสนา
  area_id INTEGER REFERENCES areas(id),    -- ตำบล หรืออำเภอถ้าไม่ทราบตำบล
  address TEXT,
  phone TEXT CHECK (phone IS NULL OR (phone GLOB '0[0-9]*' AND length(phone) BETWEEN 9 AND 10 AND phone NOT GLOB '*[^0-9]*')),
  head_name TEXT,
  lat REAL CHECK (lat BETWEEN 5 AND 21),
  lng REAL CHECK (lng BETWEEN 97 AND 106),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','unregistered','closed')),
  attrs TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(attrs)),   -- มัสยิด เลขทะเบียน วุฒิ ห้องเรียน ฯลฯ
  register TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(register)),   -- ค่าตามที่กรอกในทะเบียนเดิม หน้าเว็บเดิมอ่านจากช่องนี้ คอลัมน์อื่นคำนวณจากช่องนี้
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  deleted_at TEXT,
  UNIQUE (type_code, official_code),
  CHECK ((lat IS NULL) = (lng IS NULL))
) STRICT;
CREATE INDEX ix_org_area ON organizations(area_id);

CREATE TABLE org_counts (                  -- จำนวนครู/ผู้เรียน แยกรายปี ไม่เขียนทับของเก่า
  org_id INTEGER NOT NULL REFERENCES organizations(id),
  academic_year INTEGER NOT NULL CHECK (academic_year BETWEEN 2500 AND 2700),
  term INTEGER NOT NULL DEFAULT 0 CHECK (term BETWEEN 0 AND 3),      -- 0 = ทั้งปี
  metric TEXT NOT NULL,                    -- staff_total, staff_male, student_total, student_foreign ...
  value INTEGER NOT NULL CHECK (value >= 0),
  source TEXT,
  PRIMARY KEY (org_id, academic_year, term, metric)
) STRICT, WITHOUT ROWID;

-- ===== 3. คน บัญชี สิทธิ์ =====
CREATE TABLE people (                      -- ผู้นิเทศทุกคน แม้ไม่มีบัญชีเข้าใช้
  id INTEGER PRIMARY KEY,
  full_name TEXT NOT NULL CHECK (trim(full_name) <> ''),
  position TEXT, agency TEXT, phone TEXT,
  merged_into INTEGER REFERENCES people(id),   -- รวมชื่อที่พิมพ์ต่างกันโดยไม่ทำลายประวัติ
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
) STRICT;
CREATE INDEX ix_people_name ON people(full_name);

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  person_id INTEGER NOT NULL UNIQUE REFERENCES people(id),
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL CHECK (instr(password_hash,'$') > 0),   -- ไม่รับรหัสผ่านแบบข้อความ
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','disabled')),
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1)),
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
) STRICT;

CREATE TABLE user_identities (             -- เข้าสู่ระบบทางอื่น เช่น LINE, Google
  provider TEXT NOT NULL, subject TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  linked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY (provider, subject)
) STRICT, WITHOUT ROWID;

CREATE TABLE roles (code TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT, WITHOUT ROWID;
CREATE TABLE role_permissions (
  role_code TEXT NOT NULL REFERENCES roles(code),
  permission TEXT NOT NULL,                -- evaluation.create, evaluation.edit_any, org.edit, user.approve ...
  PRIMARY KEY (role_code, permission)
) STRICT, WITHOUT ROWID;
CREATE TABLE user_roles (                  -- คนเดียวหลายบทบาท จำกัดขอบเขตได้
  user_id INTEGER NOT NULL REFERENCES users(id),
  role_code TEXT NOT NULL REFERENCES roles(code),
  scope_type TEXT NOT NULL DEFAULT 'all' CHECK (scope_type IN ('all','org_type','area','organization')),
  scope_value TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (user_id, role_code, scope_type, scope_value),
  CHECK ((scope_type = 'all') = (scope_value = ''))
) STRICT, WITHOUT ROWID;

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,             -- เก็บเฉพาะ SHA-256 ของ token
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_sessions_user ON sessions(user_id);
CREATE INDEX ix_sessions_exp ON sessions(expires_at);
CREATE TABLE login_attempts (key TEXT PRIMARY KEY, failures INTEGER NOT NULL, reset_at INTEGER NOT NULL) STRICT, WITHOUT ROWID;

-- ===== 4. แบบนิเทศ (นิยามเป็นข้อมูล มีเวอร์ชัน) =====
CREATE TABLE forms (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  org_type_code TEXT REFERENCES org_types(code),   -- NULL = ใช้ได้ทุกสังกัด
  sort INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE grade_schemes (code TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT, WITHOUT ROWID;
CREATE TABLE grade_bands (
  scheme_code TEXT NOT NULL REFERENCES grade_schemes(code),
  min_pct REAL NOT NULL CHECK (min_pct BETWEEN 0 AND 100),
  label TEXT NOT NULL,
  PRIMARY KEY (scheme_code, min_pct)
) STRICT, WITHOUT ROWID;
CREATE TABLE form_versions (
  id INTEGER PRIMARY KEY,
  form_id INTEGER NOT NULL REFERENCES forms(id),
  version_no INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','retired')),
  is_scored INTEGER NOT NULL DEFAULT 1 CHECK (is_scored IN (0,1)),
  na_policy TEXT NOT NULL DEFAULT 'exclude' CHECK (na_policy IN ('exclude','zero')),  -- ตัดออกจากคะแนนเต็ม หรือคิดเป็น 0
  partial_policy TEXT NOT NULL DEFAULT 'zero' CHECK (partial_policy IN ('zero','no_pct')),  -- ตอบไม่ครบ: คิดข้อที่ขาดเป็น 0 หรือยังไม่ออกร้อยละ
  grade_scheme TEXT REFERENCES grade_schemes(code),
  published_at TEXT,
  UNIQUE (form_id, version_no)
) STRICT;
CREATE UNIQUE INDEX ux_form_published ON form_versions(form_id) WHERE status = 'published';  -- ใช้งานได้ทีละเวอร์ชัน

CREATE TABLE scales (id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL) STRICT;
CREATE TABLE scale_options (
  scale_id INTEGER NOT NULL REFERENCES scales(id),
  value TEXT NOT NULL,                     -- '2','1','0','NA' หรือข้อความตัวเลือก
  label TEXT NOT NULL,
  score REAL,                              -- NULL = ไม่มีคะแนน
  is_na INTEGER NOT NULL DEFAULT 0 CHECK (is_na IN (0,1)),
  sort INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (scale_id, value)
) STRICT, WITHOUT ROWID;

CREATE TABLE form_items (
  id INTEGER PRIMARY KEY,
  form_version_id INTEGER NOT NULL REFERENCES form_versions(id),
  parent_id INTEGER REFERENCES form_items(id),     -- ด้าน > หัวข้อย่อย > ข้อ ลึกกี่ชั้นก็ได้
  code TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('section','scale','select','multi','text','number','date','file','table')),
  prompt TEXT NOT NULL,
  hint TEXT,
  scale_id INTEGER REFERENCES scales(id),
  counts INTEGER NOT NULL DEFAULT 0 CHECK (counts IN (0,1)),   -- นำไปคิดร้อยละหรือไม่
  weight REAL NOT NULL DEFAULT 1 CHECK (weight > 0),
  max_score REAL,                          -- คะแนนเต็มของข้อ (ก่อนคูณ weight)
  required INTEGER NOT NULL DEFAULT 0 CHECK (required IN (0,1)),
  config TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(config)),   -- เงื่อนไขการแสดง, max length, เฉพาะ subtype
  sort INTEGER NOT NULL DEFAULT 0,
  UNIQUE (form_version_id, code),
  CHECK (kind <> 'scale' OR (scale_id IS NOT NULL AND max_score IS NOT NULL)),
  CHECK (counts = 0 OR kind = 'scale')
) STRICT;

-- ===== 5. งานนิเทศ =====
CREATE TABLE programs (code TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1) STRICT, WITHOUT ROWID;
CREATE TABLE rounds (
  id INTEGER PRIMARY KEY,
  program_code TEXT NOT NULL REFERENCES programs(code),
  academic_year INTEGER NOT NULL CHECK (academic_year BETWEEN 2560 AND 2700),
  round_no INTEGER NOT NULL,
  name TEXT NOT NULL,
  starts_on TEXT, ends_on TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('planned','open','closed')),
  UNIQUE (program_code, academic_year, round_no)
) STRICT;

CREATE TABLE visits (                      -- ออกนิเทศ 1 ครั้ง กรอกได้หลายแบบ
  id INTEGER PRIMARY KEY,
  org_id INTEGER NOT NULL REFERENCES organizations(id),
  round_id INTEGER NOT NULL REFERENCES rounds(id),
  visit_date TEXT CHECK (visit_date IS NULL OR (date(visit_date) = visit_date AND visit_date BETWEEN '2017-01-01' AND '2156-12-31')),
  seq INTEGER NOT NULL DEFAULT 1,          -- ตั้งใจนิเทศซ้ำวันเดียวกันจึงใช้ 2, 3
  status TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('planned','done','cancelled')),
  context TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(context)),  -- ผู้ให้ข้อมูล ชั้น วิชา จำนวน ณ วันนิเทศ
  source TEXT NOT NULL DEFAULT 'app' CHECK (source IN ('app','sheet')),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  deleted_at TEXT,
  CHECK (source = 'sheet' OR visit_date IS NOT NULL)     -- ข้อมูลใหม่ต้องมีวันที่นิเทศ
) STRICT;
CREATE UNIQUE INDEX ux_visit ON visits(org_id, round_id, visit_date, seq) WHERE deleted_at IS NULL;
CREATE INDEX ix_visit_round ON visits(round_id, visit_date);

CREATE TABLE visit_members (
  visit_id INTEGER NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES people(id),
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('lead','member')),
  PRIMARY KEY (visit_id, person_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_member_person ON visit_members(person_id);

CREATE TABLE evaluations (                 -- แบบนิเทศ 1 ฉบับของการนิเทศ 1 ครั้ง
  id INTEGER PRIMARY KEY,
  visit_id INTEGER NOT NULL REFERENCES visits(id),
  form_version_id INTEGER NOT NULL REFERENCES form_versions(id),
  request_id TEXT NOT NULL UNIQUE,         -- หน้าเว็บสร้างครั้งเดียวต่อการกรอก กดซ้ำ/เน็ตหลุดก็ไม่ซ้ำ
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted')),
  score REAL, max_score REAL, pct INTEGER, grade TEXT,   -- ฐานข้อมูลคิดให้ตอนส่ง
  version INTEGER NOT NULL DEFAULT 1,      -- กันแก้ทับกัน
  created_by INTEGER REFERENCES users(id),
  updated_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  missing INTEGER NOT NULL DEFAULT 0,      -- จำนวนข้อที่คิดคะแนนแต่ยังไม่ตอบ
  submitted_at TEXT,
  deleted_at TEXT
) STRICT;
CREATE UNIQUE INDEX ux_eval_visit_form ON evaluations(visit_id, form_version_id) WHERE deleted_at IS NULL;
CREATE INDEX ix_eval_form ON evaluations(form_version_id, status);
CREATE INDEX ix_eval_updated ON evaluations(updated_at);

CREATE TABLE answers (
  evaluation_id INTEGER NOT NULL REFERENCES evaluations(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES form_items(id),
  value TEXT,                              -- ตัวเลือก / ข้อความ / JSON array สำหรับ multi
  note TEXT,
  PRIMARY KEY (evaluation_id, item_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE legacy_records (              -- ข้อมูลตามรูปแบบที่หน้าเว็บเดิมใช้ ลบตารางนี้ได้เมื่อเลิกใช้หน้าเว็บเดิม
  evaluation_id INTEGER PRIMARY KEY REFERENCES evaluations(id) ON DELETE CASCADE,
  form_type TEXT NOT NULL,
  part_scores TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(part_scores)),
  level TEXT NOT NULL DEFAULT '',          -- ใช้เมื่อไม่มีร้อยละ เช่น ไม่ประเมิน
  details TEXT NOT NULL CHECK (json_valid(details)),
  org_name TEXT NOT NULL DEFAULT '',
  supervisor TEXT NOT NULL DEFAULT '',
  last_editor TEXT NOT NULL DEFAULT '',
  last_edit_at TEXT,
  content_hash TEXT NOT NULL,              -- กันกดบันทึกซ้ำ และข้ามแถวที่ไม่เปลี่ยนตอนนำเข้า
  unmapped TEXT CHECK (unmapped IS NULL OR json_valid(unmapped))   -- ค่าที่ไม่ตรงกับข้อในแบบ ต้องให้คนตรวจ
) STRICT;

CREATE TABLE action_items (                -- แผนพัฒนาและการติดตาม ค้นหางานค้างได้
  id INTEGER PRIMARY KEY,
  org_id INTEGER NOT NULL REFERENCES organizations(id),
  evaluation_id INTEGER REFERENCES evaluations(id),
  issue TEXT NOT NULL CHECK (trim(issue) <> ''), action TEXT, owner_name TEXT,
  due_on TEXT CHECK (due_on IS NULL OR date(due_on) = due_on),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','doing','done','dropped')),
  followed_visit_id INTEGER REFERENCES visits(id), result TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
) STRICT;
CREATE INDEX ix_action_open ON action_items(status, due_on);
CREATE INDEX ix_action_org ON action_items(org_id);

CREATE TABLE attachments (                 -- ตัวไฟล์อยู่ R2/Drive ตารางนี้เก็บที่อยู่
  id INTEGER PRIMARY KEY,
  org_id INTEGER NOT NULL REFERENCES organizations(id),
  evaluation_id INTEGER REFERENCES evaluations(id),
  storage TEXT NOT NULL CHECK (storage IN ('r2','drive')),
  storage_key TEXT NOT NULL, file_name TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER,
  uploaded_by INTEGER REFERENCES users(id),
  uploaded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  deleted_at TEXT,
  UNIQUE (storage, storage_key)
) STRICT;
CREATE INDEX ix_attach_org ON attachments(org_id);
CREATE INDEX ix_attach_eval ON attachments(evaluation_id) WHERE evaluation_id IS NOT NULL;

-- ===== 6. ระบบ =====
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL CHECK (json_valid(value)), updated_at TEXT) STRICT, WITHOUT ROWID;
CREATE TABLE revisions (scope TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0) STRICT, WITHOUT ROWID;  -- เลขเปลี่ยน = แคชเก่าใช้ไม่ได้
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  actor_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL, entity TEXT NOT NULL, entity_id INTEGER,
  before TEXT CHECK (before IS NULL OR json_valid(before)),
  after TEXT CHECK (after IS NULL OR json_valid(after))
) STRICT;
CREATE INDEX ix_audit_entity ON audit_log(entity, entity_id);
CREATE TABLE import_rows (                 -- เก็บเฉพาะแถวชีตที่นำเข้าไม่ได้หรือต้องให้คนตรวจ
  id INTEGER PRIMARY KEY,
  sheet TEXT NOT NULL, row_key TEXT NOT NULL,
  raw TEXT NOT NULL CHECK (json_valid(raw)),
  entity TEXT, entity_id INTEGER,
  issue TEXT,                              -- NULL = ผ่าน
  UNIQUE (sheet, row_key)
) STRICT;
CREATE INDEX ix_import_issue ON import_rows(issue) WHERE issue IS NOT NULL;

-- ===== 7. กติกาที่ฐานข้อมูลบังคับเอง =====
-- แบบที่ประกาศใช้แล้วแก้ข้อไม่ได้ ต้องออกเวอร์ชันใหม่ คะแนนเก่าจึงไม่เพี้ยน
CREATE TRIGGER tg_items_ins BEFORE INSERT ON form_items
WHEN (SELECT status FROM form_versions WHERE id = NEW.form_version_id) <> 'draft'
BEGIN SELECT RAISE(ABORT, 'FORM_LOCKED'); END;
CREATE TRIGGER tg_items_upd BEFORE UPDATE ON form_items
WHEN (SELECT status FROM form_versions WHERE id = OLD.form_version_id) <> 'draft'
BEGIN SELECT RAISE(ABORT, 'FORM_LOCKED'); END;
CREATE TRIGGER tg_items_del BEFORE DELETE ON form_items
WHEN (SELECT status FROM form_versions WHERE id = OLD.form_version_id) <> 'draft'
BEGIN SELECT RAISE(ABORT, 'FORM_LOCKED'); END;
CREATE TRIGGER tg_formver_upd BEFORE UPDATE ON form_versions
WHEN OLD.status <> 'draft' AND (NEW.status = 'draft' OR NEW.na_policy <> OLD.na_policy OR NEW.is_scored <> OLD.is_scored OR NEW.grade_scheme IS NOT OLD.grade_scheme)
BEGIN SELECT RAISE(ABORT, 'FORM_LOCKED'); END;

-- คำตอบต้องเป็นข้อของแบบนั้น และค่าต้องอยู่ในตัวเลือก
CREATE TRIGGER tg_ans_ins BEFORE INSERT ON answers BEGIN
  SELECT RAISE(ABORT, 'EVALUATION_LOCKED') WHERE (SELECT status FROM evaluations WHERE id = NEW.evaluation_id) <> 'draft';
  SELECT RAISE(ABORT, 'ITEM_NOT_IN_FORM') WHERE (SELECT form_version_id FROM form_items WHERE id = NEW.item_id)
    IS NOT (SELECT form_version_id FROM evaluations WHERE id = NEW.evaluation_id);
  SELECT RAISE(ABORT, 'BAD_OPTION') FROM form_items i
   WHERE i.id = NEW.item_id AND i.kind IN ('scale','select') AND NEW.value IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM scale_options o WHERE o.scale_id = i.scale_id AND o.value = NEW.value);
END;
CREATE TRIGGER tg_ans_upd BEFORE UPDATE OF value, note, item_id, evaluation_id ON answers
BEGIN SELECT RAISE(ABORT, 'USE_REPLACE'); END;      -- แก้คำตอบ = ลบแล้วใส่ใหม่ใน batch เดียว
CREATE TRIGGER tg_ans_del BEFORE DELETE ON answers
WHEN (SELECT status FROM evaluations WHERE id = OLD.evaluation_id) <> 'draft'
BEGIN SELECT RAISE(ABORT, 'EVALUATION_LOCKED'); END;

-- กันแก้ทับกัน: ผู้แก้ต้องส่ง version = เลขที่เห็น + 1 ถ้ามีคนแก้ไปก่อน batch ทั้งชุดถูกยกเลิก
CREATE TRIGGER tg_eval_version BEFORE UPDATE OF version ON evaluations WHEN NEW.version <> OLD.version + 1
BEGIN SELECT RAISE(ABORT, 'VERSION_CONFLICT'); END;
CREATE TRIGGER tg_org_version BEFORE UPDATE OF version ON organizations WHEN NEW.version <> OLD.version + 1
BEGIN SELECT RAISE(ABORT, 'VERSION_CONFLICT'); END;
CREATE TRIGGER tg_eval_reopen BEFORE UPDATE OF status ON evaluations
WHEN OLD.status = 'submitted' AND NEW.status = 'draft' AND NEW.version = OLD.version
BEGIN SELECT RAISE(ABORT, 'VERSION_CONFLICT'); END;

-- ส่งแบบ: ห้ามแบบว่าง แล้วคิดคะแนนให้ (ตอบไม่ครบส่งได้ ดู partial_policy)
CREATE TRIGGER tg_eval_insert BEFORE INSERT ON evaluations WHEN NEW.status <> 'draft'
BEGIN SELECT RAISE(ABORT, 'START_AS_DRAFT'); END;
CREATE TRIGGER tg_eval_check BEFORE UPDATE OF status ON evaluations WHEN NEW.status = 'submitted' AND OLD.status = 'draft'
BEGIN
  SELECT RAISE(ABORT, 'EMPTY_EVALUATION') WHERE NOT EXISTS (
    SELECT 1 FROM answers WHERE evaluation_id = NEW.id AND trim(coalesce(value,'')) NOT IN ('','[]'));
END;
CREATE TRIGGER tg_eval_score AFTER UPDATE OF status ON evaluations WHEN NEW.status = 'submitted' AND OLD.status = 'draft'
BEGIN
  UPDATE evaluations SET (score, max_score, missing, pct) = (
    SELECT CASE WHEN count(value) > 0 THEN coalesce(sum(CASE WHEN is_na THEN 0 ELSE opt_score * weight END), 0) END,
           sum(CASE WHEN is_na = 1 AND na_policy = 'exclude' THEN 0 ELSE max_score * weight END),
           count(*) - count(value),
           CASE WHEN count(value) = 0 OR (partial_policy = 'no_pct' AND count(value) < count(*)) THEN NULL ELSE
             CAST(round(100.0 * coalesce(sum(CASE WHEN is_na THEN 0 ELSE opt_score * weight END), 0)
               / nullif(sum(CASE WHEN is_na = 1 AND na_policy = 'exclude' THEN 0 ELSE max_score * weight END), 0)) AS INTEGER) END
    FROM (SELECT i.max_score, i.weight, v.na_policy, v.partial_policy, a.value, o.score AS opt_score, coalesce(o.is_na, 0) AS is_na
          FROM form_items i JOIN form_versions v ON v.id = i.form_version_id
          LEFT JOIN answers a ON a.evaluation_id = NEW.id AND a.item_id = i.id
          LEFT JOIN scale_options o ON o.scale_id = i.scale_id AND o.value = a.value
          WHERE i.form_version_id = NEW.form_version_id AND i.counts = 1)),
    submitted_at = coalesce(submitted_at, strftime('%Y-%m-%dT%H:%M:%SZ','now')), updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
  WHERE id = NEW.id;
  UPDATE evaluations SET grade = (SELECT b.label FROM grade_bands b JOIN form_versions v ON v.grade_scheme = b.scheme_code
      WHERE v.id = NEW.form_version_id AND b.min_pct <= evaluations.pct ORDER BY b.min_pct DESC LIMIT 1) WHERE id = NEW.id;
END;

-- ประวัติการแก้ไข ลบหรือแก้ย้อนหลังไม่ได้
CREATE TRIGGER tg_audit_u BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'AUDIT_READONLY'); END;
CREATE TRIGGER tg_audit_d BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'AUDIT_READONLY'); END;
-- เปิดแก้แบบที่ส่งแล้ว: เก็บภาพคำตอบเดิมทั้งชุดเอง ไม่ต้องพึ่งโค้ดหน้าบ้าน
CREATE TRIGGER tg_eval_snapshot BEFORE UPDATE OF status ON evaluations WHEN OLD.status = 'submitted' AND NEW.status = 'draft'
BEGIN
  INSERT INTO audit_log(actor_id, action, entity, entity_id, before) VALUES (NEW.updated_by, 'reopen', 'evaluation', OLD.id,
    json_object('version', OLD.version, 'score', OLD.score, 'pct', OLD.pct,
      'answers', json((SELECT json_group_array(json_array(item_id, value, note)) FROM answers WHERE evaluation_id = OLD.id)),
      'legacy', (SELECT json_object('form_type', form_type, 'level', level, 'last_editor', last_editor, 'last_edit_at', last_edit_at, 'details', json(details))
                 FROM legacy_records WHERE evaluation_id = OLD.id)));
END;
CREATE TRIGGER tg_eval_softdel AFTER UPDATE OF deleted_at ON evaluations WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
BEGIN INSERT INTO audit_log(actor_id, action, entity, entity_id) VALUES (NEW.updated_by, 'delete', 'evaluation', OLD.id); END;

-- ===== 8. มุมมองสำหรับหน้าเว็บ =====
CREATE VIEW v_evaluations AS
SELECT e.id, e.status, e.score, e.max_score, e.pct, e.grade, e.version, e.updated_at, e.created_by,
       v.id AS visit_id, v.visit_date, r.program_code, r.academic_year, r.round_no, r.name AS round_name,
       o.id AS org_id, o.type_code, o.official_code, o.name AS org_name, o.area_id, f.code AS form_code, f.name AS form_name, fv.version_no
FROM evaluations e JOIN visits v ON v.id = e.visit_id JOIN rounds r ON r.id = v.round_id
JOIN organizations o ON o.id = v.org_id JOIN form_versions fv ON fv.id = e.form_version_id JOIN forms f ON f.id = fv.form_id
WHERE e.deleted_at IS NULL AND v.deleted_at IS NULL;

CREATE VIEW v_stats AS                     -- หน้า Portal และแดชบอร์ดทุกสังกัด
SELECT type_code, academic_year, round_no, form_code, count(*) AS evaluations, count(DISTINCT org_id) AS organizations, round(avg(pct)) AS avg_pct,
       sum(grade = 'ดีมาก') AS very_good, sum(grade = 'ดี') AS good, sum(grade = 'พอใช้') AS fair, sum(grade = 'ต้องปรับปรุง') AS improve
FROM v_evaluations WHERE status = 'submitted' GROUP BY 1, 2, 3, 4;

CREATE VIEW v_data_issues AS               -- รายการที่ต้องให้คนตรวจ
SELECT 'coordinate_outside_area' AS issue, 'organization' AS entity, o.id AS entity_id, o.name AS detail
  FROM organizations o JOIN areas a ON a.level = 'province' WHERE o.lat IS NOT NULL AND o.deleted_at IS NULL
   AND NOT (o.lat BETWEEN a.lat_min AND a.lat_max AND o.lng BETWEEN a.lng_min AND a.lng_max)
UNION ALL SELECT 'missing_visit_date', 'visit', v.id, o.name FROM visits v JOIN organizations o ON o.id = v.org_id WHERE v.visit_date IS NULL AND v.deleted_at IS NULL
UNION ALL SELECT 'answer_not_in_form', 'evaluation', evaluation_id, org_name FROM legacy_records WHERE unmapped IS NOT NULL
UNION ALL SELECT issue, 'import_row', id, sheet || ' ' || row_key FROM import_rows WHERE issue IS NOT NULL;
