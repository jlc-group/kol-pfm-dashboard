-- ============================================================
-- KOL Central Dashboard v2 — PostgreSQL Schema
-- ฐานข้อมูล: kol_dashboard
-- ============================================================
-- หลักการออกแบบ
--   • ทุกอย่างที่ค้นหา/กรอง/นับ = คอลัมน์จริง (ไม่ยัดลง JSON)
--   • JSONB ใช้เฉพาะข้อมูลที่ไม่มีรูปทรงตายตัวจริง ๆ (ad_groups, บรีฟรายสินค้า, สแตมป์ผลงาน)
--   • ของที่เดิมซ้อนอยู่ในแคมเปญ (ลิงก์เอเจนซี่ → ข้อความ → ไฟล์รายงาน) แยกเป็นตารางลูก
--     เพราะถูกเพิ่ม/แก้/ลบทีละรายการ ถ้าเก็บเป็นก้อน JSON จะชนกันเองเวลาหลายคนใช้พร้อมกัน
--   • ไฟล์อัปโหลดเก็บบนดิสก์ (โฟลเดอร์ uploads) ฐานข้อมูลเก็บแค่ metadata
--   • ทุก FK มี ON DELETE ชัดเจน — ลบแคมเปญแล้วข้อมูลลูกต้องไม่ค้างเป็นขยะ
-- ============================================================

-- ---------- teams ----------
CREATE TABLE IF NOT EXISTS teams (
    id          SERIAL PRIMARY KEY,
    name        VARCHAR(255) UNIQUE NOT NULL,
    description TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- users ----------
-- role/status ตรงกับ server/src/data/roles.js (4 role, 3 สถานะ)
-- brands / agency_tokens เป็นรายการสั้น ๆ ต่อผู้ใช้ ใช้ JSONB พอ
CREATE TABLE IF NOT EXISTS users (
    id            SERIAL PRIMARY KEY,
    username      VARCHAR(150) UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    full_name     VARCHAR(255),
    nickname      VARCHAR(255),
    role          VARCHAR(20)  NOT NULL DEFAULT 'member'
                  CHECK (role IN ('admin', 'manager', 'member', 'agency')),
    status        VARCHAR(20)  NOT NULL DEFAULT 'active'
                  CHECK (status IN ('pending', 'active', 'rejected')),
    brands        JSONB        NOT NULL DEFAULT '[]'::jsonb,
    agency_tokens JSONB        NOT NULL DEFAULT '[]'::jsonb,
    team_id       INTEGER REFERENCES teams(id) ON DELETE SET NULL,
    is_active     BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_users_team   ON users(team_id);
CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);
CREATE INDEX IF NOT EXISTS idx_users_role   ON users(role);

-- ---------- kols (ส่วนกลาง ทุกทีมเห็นเหมือนกัน) ----------
CREATE TABLE IF NOT EXISTS kols (
    id              SERIAL PRIMARY KEY,
    kol_code        VARCHAR(255) UNIQUE,
    name            VARCHAR(255) NOT NULL,
    username        VARCHAR(255),
    platform        VARCHAR(100),
    avatar          TEXT,
    followers       BIGINT       NOT NULL DEFAULT 0,
    engagement_rate NUMERIC(10,2),
    category        VARCHAR(150),
    tags            JSONB,
    contact_info    JSONB,
    extra_data      JSONB,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_kols_name     ON kols(name);
CREATE INDEX IF NOT EXISTS idx_kols_platform ON kols(platform);
CREATE INDEX IF NOT EXISTS idx_kols_category ON kols(category);

-- ---------- projects (แคมเปญ) ----------
-- ad_groups = โครงกลุ่มงาน (Platform/สินค้า/จำนวนคลิป/allocations) รูปทรงยืดหยุ่นตามการใช้งานจริง → JSONB
-- product_briefs / platform_briefs = บรีฟรายสินค้า/รายแพลตฟอร์ม (key เป็นชื่อสินค้า/แพลตฟอร์ม) → JSONB
CREATE TABLE IF NOT EXISTS projects (
    id               SERIAL PRIMARY KEY,
    team_id          INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    created_by       INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_by       INTEGER REFERENCES users(id) ON DELETE SET NULL,
    name             VARCHAR(500) NOT NULL,
    brand            VARCHAR(255),
    objective        TEXT,
    product          VARCHAR(255),
    products         JSONB       NOT NULL DEFAULT '[]'::jsonb,
    ad_groups        JSONB       NOT NULL DEFAULT '[]'::jsonb,
    owner            VARCHAR(255),
    creator          VARCHAR(255),
    brief_link       TEXT,
    brief_file       JSONB,
    product_briefs   JSONB       NOT NULL DEFAULT '{}'::jsonb,
    platform_briefs  JSONB       NOT NULL DEFAULT '{}'::jsonb,
    platform_budgets JSONB       NOT NULL DEFAULT '{}'::jsonb,
    kol_target       INTEGER     NOT NULL DEFAULT 0,
    budget           NUMERIC(18,2) NOT NULL DEFAULT 0,
    start_date       DATE,
    end_date         DATE,
    status           VARCHAR(50) NOT NULL DEFAULT 'Draft',
    description      TEXT,
    share_token      VARCHAR(255) UNIQUE,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_projects_team    ON projects(team_id);
CREATE INDEX IF NOT EXISTS idx_projects_brand   ON projects(brand);
CREATE INDEX IF NOT EXISTS idx_projects_status  ON projects(status);
CREATE INDEX IF NOT EXISTS idx_projects_created ON projects(created_at DESC);

-- campaign_type = 'kol' (จ้าง KOL ลงคลิป — มีเอเจนซี่ ยิงแอด มีรายงาน)
--               | 'other' (จ้างนางแบบ/นักแสดง/Live สด ฯลฯ — ไม่เข้าหน้าโฆษณาและรายงานแคมเปญ)
-- default 'kol' เพราะแคมเปญเดิมทั้งหมดคือแบบ KOL — เพิ่มคอลัมน์แล้วของเก่าต้องทำงานเหมือนเดิมทุกอย่าง
-- hire_items = รายการจ้างของแคมเปญ 'other' (ประเภทงาน/ชื่อผู้รับงาน/ค่าตัว/วันใช้งาน ...)
--              รูปทรงยังไม่นิ่ง และถูกอ่าน-เขียนทั้งก้อนพร้อมแคมเปญเสมอ → JSONB เหมือน ad_groups
-- ALTER แบบ IF NOT EXISTS: ฐานที่มีข้อมูลอยู่แล้วรัน `npm run setup-db` ซ้ำได้ ไม่กระทบข้อมูลเดิม
ALTER TABLE projects ADD COLUMN IF NOT EXISTS campaign_type VARCHAR(20) NOT NULL DEFAULT 'kol';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS hire_items    JSONB       NOT NULL DEFAULT '[]'::jsonb;
-- ไทม์ไลน์ล็อก + สินค้าพร้อมส่ง ของแคมเปญ KOL (30 พ.ย. 2026 · store/campaignTimeline.js)
-- timeline = { v, locked_at, created_day, anchor_date, lead_days, original:{start,end}, changes:[...] } · NULL = แคมเปญเดิมที่ยังไม่ล็อก
-- product_check = { items: { CODE: {status: ready|pending, eta, note, by_name, at} }, log: [...] } · NULL = ยังไม่เคยบอก
-- ไม่มี DEFAULT — แถวเดิมทั้งหมดเป็น NULL ทำงานเหมือนเดิม · เขียนผ่านเส้นของตัวเองเท่านั้น (ไม่อยู่ใน projectPatchData)
ALTER TABLE projects ADD COLUMN IF NOT EXISTS timeline      JSONB;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS product_check JSONB;
CREATE INDEX IF NOT EXISTS idx_projects_type ON projects(campaign_type);

-- ---------- project_kols (KOL ส่วนกลางที่ถูกหยิบเข้าแคมเปญ) ----------
CREATE TABLE IF NOT EXISTS project_kols (
    id          SERIAL PRIMARY KEY,
    project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kol_id      INTEGER NOT NULL REFERENCES kols(id)     ON DELETE CASCADE,
    fee         NUMERIC(18,2) NOT NULL DEFAULT 0,
    views       BIGINT  NOT NULL DEFAULT 0,
    likes       BIGINT  NOT NULL DEFAULT 0,
    comments    BIGINT  NOT NULL DEFAULT 0,
    shares      BIGINT  NOT NULL DEFAULT 0,
    post_link   TEXT,
    posted_date DATE,
    status      VARCHAR(50) NOT NULL DEFAULT 'Pending',
    notes       TEXT,
    added_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (project_id, kol_id)
);
CREATE INDEX IF NOT EXISTS idx_project_kols_project ON project_kols(project_id);
CREATE INDEX IF NOT EXISTS idx_project_kols_kol     ON project_kols(kol_id);

-- ---------- agency_links (ลิงก์งานของเอเจนซี่แต่ละราย) ----------
-- เดิมซ้อนอยู่ใน projects.agency_links[] — แยกออกมาเพราะ token ต้อง unique ทั้งระบบ
-- (resolveToken ค้นข้ามทุกแคมเปญ) และถูกเพิ่ม/ลบทีละอัน
CREATE TABLE IF NOT EXISTS agency_links (
    id             SERIAL PRIMARY KEY,
    project_id     INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    token          VARCHAR(255) UNIQUE NOT NULL,
    name           VARCHAR(255),
    groups         JSONB   NOT NULL DEFAULT '[]'::jsonb,
    products       JSONB   NOT NULL DEFAULT '[]'::jsonb,
    platforms      JSONB   NOT NULL DEFAULT '[]'::jsonb,
    kol_count      INTEGER NOT NULL DEFAULT 0,
    team_read_at   TIMESTAMPTZ,
    agency_read_at TIMESTAMPTZ,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_agency_links_project ON agency_links(project_id);
-- Platform ต่อกลุ่ม (30 พ.ย. 2026): { "<key กลุ่ม>": ["TikTok", "Facebook"] } — ตั้งเฉพาะกลุ่มที่ต่างจาก platforms (ค่ากลาง)
-- ค่าเริ่มต้น {} = ลิงก์เดิมทำงานเหมือนเดิมทุกอย่าง · โค้ดทนฐานที่ยังไม่มีคอลัมน์ (อ่าน = {} · ตั้งค่า = ตอบ 409)
ALTER TABLE agency_links ADD COLUMN IF NOT EXISTS group_platforms JSONB NOT NULL DEFAULT '{}'::jsonb;

-- ---------- agency_messages (แชททีม ↔ เอเจนซี่) ----------
-- id เป็นสตริงสั้นเดาไม่ได้ (เช่น 'rmf3k2a9x') ไม่ใช่เลขรัน — คงรูปแบบเดิมไว้
-- คอลัมน์ msg_from ชื่อไม่ตรงกับฟิลด์เดิม ("from") เพราะ from เป็นคำสงวนของ SQL
-- เวลาอ่านออกไปจะ alias กลับเป็น "from" ให้เหมือนเดิมทุกครั้ง
CREATE TABLE IF NOT EXISTS agency_messages (
    id         VARCHAR(64) PRIMARY KEY,
    link_id    INTEGER NOT NULL REFERENCES agency_links(id) ON DELETE CASCADE,
    msg_from   VARCHAR(20),
    by_name    VARCHAR(255),
    text       TEXT,
    image      TEXT,
    thumb      TEXT,
    at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    edited_at  TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_agency_messages_link ON agency_messages(link_id, at);

-- ---------- agency_reports (ไฟล์รายงานที่เอเจนซี่แนบ) ----------
CREATE TABLE IF NOT EXISTS agency_reports (
    id          VARCHAR(64) PRIMARY KEY,
    link_id     INTEGER NOT NULL REFERENCES agency_links(id) ON DELETE CASCADE,
    kind        VARCHAR(50),
    filename    TEXT,
    original    TEXT,
    url         TEXT,
    size        BIGINT,
    note        TEXT,
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agency_reports_link ON agency_reports(link_id);

-- ---------- submissions (รายชื่อ KOL ที่เอเจนซี่ส่งเข้ามา) ----------
-- ตารางกว้างโดยตั้งใจ: 1 แถว = 1 คลิป ของ 1 คน (คนเดียวกันผูกกันด้วย person_key)
-- ช่อง *_at / *_by คือรอยว่า "ใครแก้ลิงก์คลิป/Gencode/ID Post/วันลงงาน ล่าสุดเมื่อไหร่"
-- perf_stamp = ผลตัดสินคุ้ม/ไม่คุ้ม ที่ระบบล็อกไว้ ณ เวลาหนึ่ง ห้ามแก้จากภายนอก
CREATE TABLE IF NOT EXISTS submissions (
    id               SERIAL PRIMARY KEY,
    project_id       INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    agency_token     VARCHAR(255),
    person_key       VARCHAR(64),
    clip_no          INTEGER NOT NULL DEFAULT 1,
    clip_name        TEXT,
    account_name     TEXT,
    followers        NUMERIC(20,2) NOT NULL DEFAULT 0,
    platform         VARCHAR(100),
    product          VARCHAR(255),
    budget           NUMERIC(18,2) NOT NULL DEFAULT 0,
    agency           VARCHAR(255),
    link_account     TEXT,
    group_key        VARCHAR(255),
    tier             VARCHAR(100),
    content_type     VARCHAR(150),
    content_format   VARCHAR(150),
    status           VARCHAR(30)  NOT NULL DEFAULT 'submitted',
    approved         BOOLEAN      NOT NULL DEFAULT FALSE,
    draft_status     VARCHAR(100),
    draft_link       TEXT, draft_link2 TEXT, draft_link3 TEXT, draft_link4 TEXT, draft_link5 TEXT,
    feedback         TEXT, feedback2  TEXT, feedback3  TEXT, feedback4  TEXT, feedback5  TEXT,
    concept          TEXT,
    gen_date         TEXT,
    gencode          VARCHAR(255),
    gencode_at       TIMESTAMPTZ,
    gencode_by       VARCHAR(255),
    post_url         TEXT,
    post_url_at      TIMESTAMPTZ,
    post_url_by      VARCHAR(255),
    id_post          VARCHAR(255),
    id_post_at       TIMESTAMPTZ,
    id_post_by       VARCHAR(255),
    post_date        TEXT,
    post_date_at     TIMESTAMPTZ,
    post_date_by     VARCHAR(255),
    code_expire      INTEGER      NOT NULL DEFAULT 60,
    ad_status        VARCHAR(50)  NOT NULL DEFAULT 'ยังไม่ยิง',
    ad_spend         NUMERIC(18,2) NOT NULL DEFAULT 0,
    ad_reach         NUMERIC(20,2) NOT NULL DEFAULT 0,
    ad_start         TEXT,
    ad_end           TEXT,
    ad_note          TEXT,
    ad_synced_at     TIMESTAMPTZ,
    views            NUMERIC(20,2) NOT NULL DEFAULT 0,
    likes            NUMERIC(20,2) NOT NULL DEFAULT 0,
    comments         NUMERIC(20,2) NOT NULL DEFAULT 0,
    saves            NUMERIC(20,2) NOT NULL DEFAULT 0,
    shares           NUMERIC(20,2) NOT NULL DEFAULT 0,
    reposts          NUMERIC(20,2) NOT NULL DEFAULT 0,
    perf_synced_at   TEXT,
    perf_stamp       JSONB,
    perf_sources     JSONB,
    team_note        TEXT,
    agency_note      TEXT,
    submitted_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    decided_at       TIMESTAMPTZ,
    decided_by       VARCHAR(255),
    list_updated_at  TIMESTAMPTZ,
    work_updated_at  TIMESTAMPTZ,
    draft_updated_at TIMESTAMPTZ,
    updated_at       TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_submissions_project  ON submissions(project_id);
CREATE INDEX IF NOT EXISTS idx_submissions_token    ON submissions(agency_token);
CREATE INDEX IF NOT EXISTS idx_submissions_person   ON submissions(person_key);
CREATE INDEX IF NOT EXISTS idx_submissions_status   ON submissions(status);
CREATE INDEX IF NOT EXISTS idx_submissions_gencode  ON submissions(gencode);
CREATE INDEX IF NOT EXISTS idx_submissions_idpost   ON submissions(id_post);
-- ทีมตรวจข้อมูลโพสต์ที่เอเจนซี่กรอก (ลิงก์/วันที่/Gencode/ID Post/Code expire) ก่อนขึ้นหน้า Ads
-- post_check: NULL = ไม่ต้องตรวจ (ข้อมูลเดิมก่อนมีฟีเจอร์ / ทีมกรอกเอง) · pending รอทีมตรวจ · returned ทีมส่งกลับให้แก้ · ok ทีมยืนยันแล้ว
-- · changed เอเจนซี่แก้วันที่/Code expire หลังยิงแอด (ยังอยู่หน้า Ads มีป้ายให้ทีมรับทราบ)
-- post_check_changes = ช่องที่เอเจนซี่แก้หลังทีมยืนยัน { ช่อง: { from, to } } · ADD COLUMN IF NOT EXISTS รันซ้ำได้ ไม่แตะแถวเดิม
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS post_check         VARCHAR(20);
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS post_check_note    TEXT;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS post_check_by      VARCHAR(255);
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS post_check_at      TIMESTAMPTZ;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS post_check_changes JSONB;

-- Remark ต่อดราฟ — เอเจนซี่เขียนบอกทีมว่าดราฟรอบนั้นมีอะไรเพิ่มเติม (คนละช่องกับ feedback ที่ทีมเขียนบอกจุดแก้)
-- ทีมอ่านได้อย่างเดียว เส้น PUT ของทีมไม่รับช่องนี้ · คู่กับ draft_link / feedback ที่มีอยู่แล้ว รอบละ 1 ช่อง
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS draft_remark  TEXT;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS draft_remark2 TEXT;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS draft_remark3 TEXT;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS draft_remark4 TEXT;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS draft_remark5 TEXT;

-- Caption ของ KOL (ผู้ใช้สั่ง 30 ต.ค. 2026 "ในหน้าส่งดราฟ ขอเพิ่มช่องสำหรับใส่ Caption ของ KOL" · "ช่องเดียวพอ แยกออกมาจากดราฟ")
-- 1 คลิป 1 ช่อง ไม่ผูกกับดราฟรอบไหน · ทีมและเอเจนซี่กรอกได้ทั้งคู่ (หน้าต่างส่งดราฟ)
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS kol_caption TEXT;

-- ตะกร้ารายคน (ผู้ใช้สั่ง 16 พ.ย. 2026 "บางคนในแต่ละกลุ่มอาจมีทั้งคนที่ติดและไม่ติดตะกร้า") — TikTok เท่านั้น
-- NULL = ตามที่ตั้งไว้ในกลุ่ม (ชุด Content Type) · true / false = ตั้งรายคน (ทุกคลิปของคนนั้นค่าเดียวกัน · ทีมตั้งที่ปุ่มแก้ไขข้อมูล Account)
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS cart BOOLEAN;

-- ---------- payments (สถานะเอกสาร/การจ่ายต่อแคมเปญ+เอเจนซี่) ----------
CREATE TABLE IF NOT EXISTS payments (
    id             SERIAL PRIMARY KEY,
    project_id     INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    agency_name    VARCHAR(255),
    status         VARCHAR(50),
    payment_date   DATE,
    notes          TEXT,
    quotation      JSONB,
    quotation_link TEXT,
    invoice        JSONB,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_payments_project ON payments(project_id);

-- ---------- pay_batches (รอบทำจ่าย — สลิป 1 ใบ ครอบได้หลายงวด) ----------
CREATE TABLE IF NOT EXISTS pay_batches (
    id         SERIAL PRIMARY KEY,
    agency     VARCHAR(255),
    pay_date   DATE,
    note       TEXT,
    slip       JSONB,
    total      NUMERIC(18,2) NOT NULL DEFAULT 0,
    created_by VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_pay_batches_agency ON pay_batches(agency);

-- ---------- installments (งวดการจ่ายของแต่ละแคมเปญ+เอเจนซี่) ----------
-- batch_id ชี้ไปยังรอบทำจ่ายที่รวมงวดนี้ไปแล้ว — ลบรอบทิ้ง งวดต้องกลับมาเป็นค้างจ่าย
-- จึงเป็น ON DELETE SET NULL ไม่ใช่ CASCADE
CREATE TABLE IF NOT EXISTS installments (
    id           SERIAL PRIMARY KEY,
    project_id   INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    agency       VARCHAR(255),
    group_key    VARCHAR(255),
    manual_id    VARCHAR(64),
    no           INTEGER,
    "of"         INTEGER,
    title        TEXT,
    percent      NUMERIC(10,4),
    amount       NUMERIC(18,2) NOT NULL DEFAULT 0,
    due_date     DATE,
    status       VARCHAR(30) NOT NULL DEFAULT 'pending',
    batch_id     INTEGER REFERENCES pay_batches(id) ON DELETE SET NULL,
    invoice      JSONB,
    invoice_link TEXT,
    note         TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_installments_project ON installments(project_id);
CREATE INDEX IF NOT EXISTS idx_installments_batch   ON installments(batch_id);
CREATE INDEX IF NOT EXISTS idx_installments_status  ON installments(status);
CREATE INDEX IF NOT EXISTS idx_installments_agency  ON installments(agency);

-- ---------- rate_requests (คำขอเรตจากทีม) ----------
CREATE TABLE IF NOT EXISTS rate_requests (
    id           SERIAL PRIMARY KEY,
    team_id      INTEGER REFERENCES teams(id) ON DELETE SET NULL,
    brand        VARCHAR(255),
    kol_name     VARCHAR(255),
    link_account TEXT,
    platforms    JSONB NOT NULL DEFAULT '[]'::jsonb,
    products     JSONB NOT NULL DEFAULT '[]'::jsonb,
    budget       NUMERIC(18,2),
    no_budget    BOOLEAN NOT NULL DEFAULT FALSE,
    scope        TEXT,
    brief_link   TEXT,
    brief_note   TEXT,
    status       VARCHAR(50) NOT NULL DEFAULT 'open',
    created_by   VARCHAR(255),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rate_requests_brand ON rate_requests(brand);
-- ช่องคำตอบของคำขอเรต (ของเดิมสร้างได้อย่างเดียว ตอบกลับหรือปิดงานไม่ได้)
-- ใช้ ADD COLUMN IF NOT EXISTS เพื่อให้รันซ้ำกับฐานที่มีข้อมูลอยู่แล้วได้ ไม่กระทบแถวเดิม
ALTER TABLE rate_requests ADD COLUMN IF NOT EXISTS quoted_rate NUMERIC(18,2);
ALTER TABLE rate_requests ADD COLUMN IF NOT EXISTS answer_note TEXT;
ALTER TABLE rate_requests ADD COLUMN IF NOT EXISTS answered_by VARCHAR(255);
ALTER TABLE rate_requests ADD COLUMN IF NOT EXISTS answered_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_rate_requests_status ON rate_requests(status);
-- คำขอสอบถามราคามี 2 แบบที่กรอกคนละชุด: KOL (จ้างลงคลิปเป็นครั้ง) กับ Presenter (ใช้ภาพตามสัญญา)
ALTER TABLE rate_requests ADD COLUMN IF NOT EXISTS request_type VARCHAR(20) NOT NULL DEFAULT 'kol';
ALTER TABLE rate_requests ADD COLUMN IF NOT EXISTS contract_period VARCHAR(255);

-- ---------- activity_logs (ประวัติการแก้ไข) ----------
-- เก็บชื่อผู้ใช้/แคมเปญเป็นข้อความซ้ำไว้ด้วย เพราะประวัติต้องอ่านออกแม้ต้นทางถูกลบไปแล้ว
--
-- ตั้งใจ "ไม่ผูก foreign key" กับ users/teams/projects
-- เพราะนี่คือบันทึกประวัติ ไม่ใช่ข้อมูลที่มีชีวิต — ลบแคมเปญแล้วประวัติต้องคงเดิมทุกตัวอักษร
-- ถ้าผูก FK แบบ SET NULL ประวัติจะถูกแก้ย้อนหลังเมื่อของที่มันอ้างถึงหายไป ซึ่งทำให้หลักฐานเพี้ยน
-- (ถ้าผูกแบบ CASCADE ยิ่งแย่ ประวัติจะหายไปพร้อมกัน)
CREATE TABLE IF NOT EXISTS activity_logs (
    id           SERIAL PRIMARY KEY,
    user_id      INTEGER,
    user_name    VARCHAR(255),
    team_id      INTEGER,
    project_id   INTEGER,
    project_name VARCHAR(500),
    action       VARCHAR(100),
    summary      TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_project ON activity_logs(project_id);

-- ---------- trigger: updated_at ขยับเองทุกครั้งที่แก้ ----------
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['teams', 'users', 'kols', 'projects'] LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS trg_%1$s_updated ON %1$s', t);
        EXECUTE format(
            'CREATE TRIGGER trg_%1$s_updated BEFORE UPDATE ON %1$s
             FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t);
    END LOOP;
END $$;

-- ===== Talent Book: คนที่ทีมเพิ่มเข้าเอง (ไม่ต้องมีงาน) — ผู้ใช้สั่ง 29 ก.ย. 2026 =====
-- การ์ดในแท็บ Talent Book รวมคนพวกนี้กับคนที่มาจากงาน (ชื่อ + ประเภทงานเดียวกัน = การ์ดเดียว) ที่ store.hires.book()
-- ทุกคนในทีมเห็น (ไม่ผูกแบรนด์) · แก้/ลบได้เฉพาะคนที่เพิ่ม (created_by_id) และ admin
-- image / clip = ไฟล์ใน UPLOAD_DIR { filename, original, size, uploaded_at } แบบเดียวกับไฟล์ของงาน
-- CREATE TABLE IF NOT EXISTS — รันซ้ำได้ ไม่กระทบตารางอื่นและข้อมูลเดิม
CREATE TABLE IF NOT EXISTS talents (
    id             SERIAL PRIMARY KEY,
    name           VARCHAR(200) NOT NULL,
    kind           VARCHAR(100) NOT NULL,
    link           TEXT,
    contact        VARCHAR(200),
    agency         VARCHAR(200),
    rate           NUMERIC(18,2),
    rate_unit      VARCHAR(40),
    image          JSONB,
    image_link     TEXT,
    clip           JSONB,
    clip_link      TEXT,
    note           TEXT,
    created_by_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_by     VARCHAR(255),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- คนเดียวกัน (ชื่อ + ประเภทงาน ไม่สนตัวพิมพ์/ช่องว่างหัวท้าย) มีได้แถวเดียว — กันกดเพิ่มพร้อมกันสองคน (เส้น API แปลง 23505 เป็น 409)
CREATE UNIQUE INDEX IF NOT EXISTS talents_person_key ON talents ((lower(btrim(name))), (lower(btrim(kind))));
-- ช่องทางติดต่อ (ผู้ใช้สั่ง 30 ก.ย. 2026): contact_mode = 'self' ติดต่อเอง (contact_name + contact เบอร์/LINE)
--   | 'agency' ผ่านเอเจนซี่ (agency ชื่อเอเจนซี่ + contact_name คนที่ติดต่อกับเอเจนซี่ · ไม่มีเบอร์) | NULL = ยังไม่ได้เลือก
ALTER TABLE talents ADD COLUMN IF NOT EXISTS contact_mode VARCHAR(10);
ALTER TABLE talents ADD COLUMN IF NOT EXISTS contact_name VARCHAR(200);
-- Scope of work — ขอบเขตงานที่เรทราคานี้ครอบคลุม (ผู้ใช้สั่ง 30 ก.ย. 2026)
ALTER TABLE talents ADD COLUMN IF NOT EXISTS scope TEXT;
-- แบรนด์ที่คนนี้เหมาะ/เคยทำให้ (เลือกได้หลายแบรนด์ · บังคับเลือกในฟอร์ม · ไม่ผูกสิทธิ์การเห็น — ทุกคนในทีมยังเห็นการ์ด) 30 ก.ย. 2026
ALTER TABLE talents ADD COLUMN IF NOT EXISTS brands JSONB NOT NULL DEFAULT '[]'::jsonb;
-- ช่องทาง Social หลายช่องต่อคน (ผู้ใช้สั่ง 1 ต.ค. 2026): [{ platform, handle, url }] — server/src/data/talentSocials.js
--   แถวเก่ามีแค่ link (Account) ช่องเดียว: socials ว่าง = เส้น API แปลง link เป็น 1 ช่องทางตอนอ่าน · ตอนบันทึกยังเขียน link = ลิงก์ช่องทางแรก
ALTER TABLE talents ADD COLUMN IF NOT EXISTS socials JSONB NOT NULL DEFAULT '[]'::jsonb;
-- สินค้าที่คนนี้เหมาะ/เคยทำให้ (ผู้ใช้สั่ง 2 ต.ค. 2026): ["L8A", "BTA4-01", "ชื่อที่พิมพ์เอง"] — รหัสในคลังสินค้าของหน้าเว็บ
--   (client/src/data/products.js) หรือชื่อที่พิมพ์เองสำหรับแบรนด์ที่ยังไม่มีคลัง · ไม่บังคับ · ไม่ผูกสิทธิ์การเห็น
ALTER TABLE talents ADD COLUMN IF NOT EXISTS products JSONB NOT NULL DEFAULT '[]'::jsonb;
-- ช่วงเวลาที่จ้าง (ผู้ใช้สั่ง 2 ต.ค. 2026): ตั้งแต่ – ถึง · ไม่บังคับ · มีด้านเดียวได้ · มีทั้งคู่ = ถึง ต้องไม่ก่อน ตั้งแต่ (เส้น API ตรวจ)
ALTER TABLE talents ADD COLUMN IF NOT EXISTS hire_from DATE;
ALTER TABLE talents ADD COLUMN IF NOT EXISTS hire_to DATE;

-- ===== งานที่จ้างของคนใน Talent Book (ผู้ใช้สั่ง 1 ต.ค. 2026) — คนหนึ่งมีได้หลายงาน =====
-- แบรนด์ / วันที่จ้าง (หน้าเว็บโชว์เป็นเดือน/ปี) / ค่าตัวที่จ่ายจริง / Scope / ลิงก์ผลงาน / หมายเหตุ
-- เห็นตามสิทธิ์แบรนด์ · เพิ่ม/แก้/ลบได้เฉพาะคนที่แก้การ์ดนั้นได้ (คนที่เพิ่ม / admin) · ลบคนออกจาก Talent Book = งานหายตาม
CREATE TABLE IF NOT EXISTS talent_jobs (
    id             SERIAL PRIMARY KEY,
    talent_id      INTEGER NOT NULL REFERENCES talents(id) ON DELETE CASCADE,
    brand          VARCHAR(255) NOT NULL,
    hired_on       DATE NOT NULL,
    fee            NUMERIC(18,2),
    scope          TEXT,
    work_link      TEXT,
    note           TEXT,
    created_by_id  INTEGER,
    created_by     VARCHAR(255),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_talent_jobs_talent ON talent_jobs(talent_id);

-- ===== คลังสินค้า / Target ที่ Admin เพิ่ม-ซ่อนเองในหน้า Products & Targets (ผู้ใช้สั่ง 7 ต.ค. 2026) =====
-- เก็บเฉพาะส่วนที่ต่างจากรายการตั้งต้นในโค้ด (client/src/data/products.js) — ตารางว่าง = ทุกอย่างเหมือนเดิม
-- เป็นตารางเสริม (services/readiness.js OPTIONAL_TABLES): โค้ดขึ้นก่อนรัน setup-db ได้ เว็บใช้รายการตั้งต้น · บันทึกในหน้านี้ไม่ได้จนกว่าจะสร้างตาราง
-- ไม่มีการลบ — เอาออก = ซ่อน (hidden) แคมเปญเก่าที่เลือกไปแล้วยังอ่านได้ · รหัสสินค้าแก้ไม่ได้ (แคมเปญอ้างด้วยรหัส)
-- catalog_products: สินค้าที่เพิ่มใหม่ (name / brand ใช้จริง) หรือแถวซ่อนสินค้าตั้งต้น (ใช้แค่ hidden — ชื่อ/แบรนด์ยึดตามโค้ด)
CREATE TABLE IF NOT EXISTS catalog_products (
    code           VARCHAR(40) PRIMARY KEY,
    name           VARCHAR(200) NOT NULL,
    brand          VARCHAR(100) NOT NULL,
    hidden         BOOLEAN NOT NULL DEFAULT false,
    created_by_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_by     VARCHAR(255),
    updated_by     VARCHAR(255),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- catalog_targets: Target ที่เพิ่มให้สินค้า (ตั้งต้นหรือเพิ่มใหม่) หรือแถวซ่อน Target ตั้งต้น · ต่อสินค้าห้ามชื่อซ้ำ (ไม่สนตัวพิมพ์ / ช่องว่างหัวท้าย)
CREATE TABLE IF NOT EXISTS catalog_targets (
    id             SERIAL PRIMARY KEY,
    product_code   VARCHAR(40) NOT NULL,
    target         VARCHAR(100) NOT NULL,
    hidden         BOOLEAN NOT NULL DEFAULT false,
    created_by_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_by     VARCHAR(255),
    updated_by     VARCHAR(255),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS catalog_targets_key ON catalog_targets (product_code, (lower(btrim(target))));

-- Additive source evidence; preserves existing metrics and stamps.
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS perf_sources JSONB;

-- KOL PFM + รูปปกโพสต์ IG / FB จาก WeBoostX (19 ต.ค. 2026 · services/weboostxThumbs.js)
-- weboostx_pfm 0-10 = engagement จากแอดต่อ 1,000 impressions จัดอันดับในแบรนด์ + แพลตฟอร์ม · เกรด S/A/B/C/D ตามที่ WeBoostX ส่งมา
-- weboostx_thumbnail_path = path บนเครื่อง WeBoostX (ดึงด้วย key ฝั่ง server) · thumbnail_local = ชื่อไฟล์ใน UPLOAD_DIR/weboostx-thumbs
-- 3 คอลัมน์หลังเป็นข้อมูลภายใน ไม่ออกไปกับคำตอบ JSON ใด ๆ (data/privateFields.js)
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS weboostx_pfm NUMERIC(5,2);
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS weboostx_pfm_grade VARCHAR(1);
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS weboostx_thumbnail_path TEXT;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS thumbnail_local TEXT;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS thumbnail_fetched_at TIMESTAMPTZ;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS thumbnail_error TEXT;

-- ===== คนตรวจคลิป + หน้า "งานของฉัน" (27 ต.ค. 2026) =====
-- review_assign = { default: user_id, groups: { <group_key>: user_id } } — คนตรวจทั้งแคมเปญ / รายกลุ่ม (แยกจาก ad_groups ที่ฟอร์มแคมเปญเขียนทับ)
-- reviewer_id = คนตรวจเฉพาะคลิปนี้ (ว่าง = ตามกลุ่ม / แคมเปญ) · draft_checked_* = ใครกด Approve / ขอแก้ไข ดราฟล่าสุด (ป้าย "ตรวจแทน")
-- ข้อมูลภายในทีม — routes/agency.js ตัดออกก่อนส่งให้บัญชีเอเจนซี่
ALTER TABLE projects ADD COLUMN IF NOT EXISTS review_assign JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS reviewer_id INTEGER;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS draft_checked_by_id INTEGER;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS draft_checked_by VARCHAR(255);
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS draft_checked_at TIMESTAMPTZ;

-- ===== KOL ที่ได้มาฟรี / ไม่มีค่าตัว (27 ต.ค. 2026) =====
-- แคมเปญ KOL: ค่าตัว 0 + fee_free = ทีมยืนยันว่าได้ฟรี (ไม่ใช่ "ยังไม่ใส่ค่าตัว") · ตั้งพร้อมกันทุกคลิปของคน · ใส่ค่าตัว > 0 = ไม่ฟรีแล้ว
-- KOL รายคน (solo) ไม่ใช้คอลัมน์นี้ (ค่าตัว 0 = ได้ฟรีอยู่แล้ว)
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS fee_free BOOLEAN NOT NULL DEFAULT FALSE;

-- ===== สินค้าในเซ็ต (11 พ.ย. 2026) =====
-- หน้า Products & Targets ตั้งได้ว่ารหัสเซ็ต (เช่น JNPSET1) มีสินค้าอะไรข้างใน (JNP1, JNP2, JNP3) · '{}' = ไม่ใช่เซ็ต
-- ช่อง PRODUCTS หน้า Ads + ฟีดยิงแอดกางเซ็ตเป็นสินค้าข้างใน (store/productFamilies.js familyMapWith) · ป้ายใต้ชื่อ KOL ยังเป็นรหัสเซ็ต
-- ค่าเริ่มต้นคงที่ — PostgreSQL 11+ แก้แค่โครงตาราง ไม่เขียนแถวเดิม · โค้ดขึ้นก่อนรันได้ (อ่าน = ไม่มีเซ็ต · บันทึกเซ็ต = 503 บอกให้ setup-db)
ALTER TABLE catalog_products ADD COLUMN IF NOT EXISTS set_items TEXT[] NOT NULL DEFAULT '{}';

-- ===== Token ระบบต่อระบบ (11 พ.ย. 2026 · มาตรฐาน token ของ JLC) =====
-- ระบบอื่นที่มาดึงข้อมูลจาก KOL Dashboard (เช่น WeBoostX ดึงวันหมดสิทธิ์ยิงแอด) ใช้ token ที่ admin ออกให้จากหน้า "Token ระบบ"
-- เก็บเฉพาะ SHA-256 ของ token (token_hash) + 4 ตัวท้าย (token_hint) — ไม่เก็บตัวจริง · scope = ประตูที่ token เปิดได้ (หนึ่ง token หนึ่งประตู)
-- เพิกถอน = ใส่ revoked_at (ไม่ลบแถว) · last_used_at อัปเดตไม่ถี่กว่า 10 นาทีครั้ง
CREATE TABLE IF NOT EXISTS system_tokens (
    id             SERIAL PRIMARY KEY,
    name           VARCHAR(100) NOT NULL,
    scope          VARCHAR(40)  NOT NULL,
    token_hash     CHAR(64)     NOT NULL UNIQUE,
    token_hint     VARCHAR(8)   NOT NULL,
    created_by_id  INTEGER,
    created_by     VARCHAR(255),
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
    last_used_at   TIMESTAMPTZ,
    revoked_at     TIMESTAMPTZ,
    revoked_by     VARCHAR(255)
);
CREATE INDEX IF NOT EXISTS idx_system_tokens_scope ON system_tokens(scope) WHERE revoked_at IS NULL;

-- ===== เข้าสู่ระบบด้วย JLC SSO (8 ธ.ค. 2026) =====
-- sso_id = sub ของ JLC SSO (ผูกเข้าแถวเดิม users.id ไม่เปลี่ยน) · บัญชีที่เกิดจาก SSO ไม่มีรหัสผ่าน (password_hash = NULL)
-- เอเจนซี่ยังใช้รหัสผ่าน · รันบนฐานที่มีอยู่แล้ว: node scripts/migrate-sso.cjs --apply
ALTER TABLE users ADD COLUMN IF NOT EXISTS sso_id VARCHAR(64);
ALTER TABLE users ADD COLUMN IF NOT EXISTS sso_email VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS sso_linked_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_sso_id ON users(sso_id) WHERE sso_id IS NOT NULL;
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
