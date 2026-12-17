const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const chatHub = require('../services/chatHub');
const store = require('../store');
const tiktokEvidence = require('../services/tiktokEvidenceSync');
const { authenticate, requireRole } = require('../middleware/auth');

const router = express.Router();
router.use(authenticate);

// ---------- ที่เก็บไฟล์บรีฟ (ใช้โฟลเดอร์ uploads ร่วมกัน) ----------
const { UPLOAD_DIR, uploadPath } = require('../config/uploads');
const {
    mergeHireItems, mergeBriefFiles, hireRowFee, cleanFee, cleanHeadcount, safeId,
    HIRE_BOOKED, BOOK_PENDING, BOOK_FEE, HIRE_JOB_CLOSED, hireBookings, newHireRow, payableWithoutFee, hireScope,
    PERSON_FIELDS, personPatch, releaseToRequest, bookingConfirm, bookingFeeDecision, bookingUnavailable, carryProductTargets, carryProductBudgets, carryProductConcepts,
    carryProductKols, carryProductBundles, carryNoGencode, carryCart, staleRowBlocks, normCampaignType, todayTH,
    linkGroupPlatforms, checkLinkGroupPlatforms, CART_PLATFORMS
} = require('../store/logic');
const { soloInput, buildSoloGroup, soloPersons, soloAccountsText, soloName, soloDeleteBlock } = require('../store/soloKol');
const timelineRules = require('../store/campaignTimeline');   // ไทม์ไลน์ล็อก + สินค้าพร้อมส่ง (30 พ.ย. 2026)
const { isMixedTier, mixedTierError } = require('../data/tiers');
const { entryAccountName } = require('../data/accountLink');   // ชื่อ Account มาจากลิงก์ตอนเพิ่มรายชื่อ (8 ธ.ค. 2026)
const { displayName, nameKey } = require('../data/userNames');   // ชื่อคนบันทึก = ชื่อที่แสดงก่อน (เจ้าของบัญชีตั้งเองได้ 28 ต.ค. 2026)
const { canUseMyWork } = require('../data/roles');
const { normalizeAssign } = require('../data/reviewers');
// KOL รายคน (campaign_type 'solo') — ข้อความเมื่อเส้นทั่วไปของแคมเปญถูกเรียกกับรายการ KOL รายคน
// (หน้าเว็บรุ่นเก่าที่เปิดค้างไว้ไม่รู้จักประเภทนี้ ฟอร์มแคมเปญจะสร้างกลุ่มใหม่ทับจนข้อมูลของ KOL รายคนหาย)
const SOLO_ONLY_MSG = 'รายการนี้เป็น KOL รายคน — แก้จากหน้าของ KOL คนนั้น (ถ้าเปิดหน้าเว็บค้างไว้นาน กด F5 ก่อน)';
const isSoloProject = p => !!p && p.campaign_type === 'solo';
const BOOKING_ACTIONS = ['confirm', 'unavailable', 'fee-approve', 'fee-reject'];
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
// รูปแนบในแชทกับเอเจนซี่ — รูปเท่านั้น
const chatImage = multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => cb(null, UPLOAD_DIR),
        filename: (req, file, cb) => cb(null, `chat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${path.extname(file.originalname)}`)
    }),
    limits: { fileSize: 8 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const ok = ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(path.extname(file.originalname).toLowerCase());
        cb(ok ? null : new Error('แนบได้เฉพาะรูปภาพ'), ok);
    }
});

const briefUpload = multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => cb(null, UPLOAD_DIR),
        filename: (req, file, cb) => cb(null, `brief_${safeId(req.params.id)}_${Date.now()}${path.extname(file.originalname)}`)
    }),
    limits: { fileSize: 20 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const ok = ['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.doc', '.docx', '.ppt', '.pptx'].includes(path.extname(file.originalname).toLowerCase());
        cb(ok ? null : new Error('รองรับ PDF, รูปภาพ, Word หรือ PowerPoint'), ok);
    }
});

// รูป/คอมการ์ดของผู้รับงานในแคมเปญงานจ้างอื่น ๆ — 1 ไฟล์ต่อ 1 คน (อัปใหม่ = แทนที่ของเดิม)
const hireImage = multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => cb(null, UPLOAD_DIR),
        filename: (req, file, cb) => cb(null, `hire_${safeId(req.params.id)}_${Date.now()}${path.extname(file.originalname)}`)
    }),
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const ok = ['.png', '.jpg', '.jpeg', '.webp', '.pdf'].includes(path.extname(file.originalname).toLowerCase());
        cb(ok ? null : new Error('รองรับรูปภาพ (PNG/JPG/WEBP) หรือไฟล์ PDF คอมการ์ด'), ok);
    }
});


// คลิปแนะนำตัวของคนที่ถูกเสนอเข้ามา — ไฟล์ใหญ่กว่ารูปมาก จึงแยกตัวรับไฟล์และเพดานขนาดออกจากกัน
const hireVideo = multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => cb(null, UPLOAD_DIR),
        filename: (req, file, cb) => cb(null, `hirevid_${safeId(req.params.id)}_${Date.now()}${path.extname(file.originalname)}`)
    }),
    // Cloudflare (แผนปกติ) รับอัปโหลดได้ไม่เกิน 100MB ต่อคำขอ — ตั้งต่ำกว่านั้นเผื่อหัวคำขอ ไม่งั้นไฟล์ใหญ่จะโดนตัดกลางทางแบบไม่มีข้อความ
    limits: { fileSize: 95 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const ok = ['.mp4', '.mov', '.m4v', '.webm'].includes(path.extname(file.originalname).toLowerCase());
        cb(ok ? null : new Error('รองรับคลิป MP4 / MOV / WEBM ขนาดไม่เกิน 95MB'), ok);
    }
});

// ป้ายสถานะงานในประวัติการแก้ไข — แคมเปญ KOL ยังใช้คำเดิม (หน้า KOL มีตัวเลือก "ร่าง" / "เสร็จสิ้น")
// งาน Talent: "ร่าง" กับ "กำลังทำ" ใช้ป้ายเดียวกัน (ตรงกับ JOB_STATUS_LABEL ฝั่งหน้าเว็บ)
const STATUS_LABEL = { Draft: 'ร่าง', Active: 'กำลังทำ', Completed: 'เสร็จสิ้น', Cancelled: 'ยกเลิก' };
const TALENT_STATUS_LABEL = { Draft: 'กำลังทำ', Active: 'กำลังทำ', Completed: 'จบแล้ว', Cancelled: 'ยกเลิก' };

// ตรวจว่าผู้ใช้มีสิทธิ์แก้ project นี้ไหม (admin ได้ทุกอัน, member เฉพาะทีมตัวเอง)
// คืน project ที่อ่านมาแล้วไปด้วย — เส้นที่ต้องใช้ชื่อ/ประเภท/สถานะงานไม่ต้องอ่านซ้ำอีกรอบ
async function canEditProject(req, projectId) {
    const proj = await store.projects.findByIdFull(projectId);
    if (!proj) return { ok: false, code: 404, message: 'ไม่พบ Project' };
    // สิทธิ์แก้ไขยึดตามแบรนด์ของแคมเปญ (admin แก้ได้ทุกแบรนด์ · manager / member เฉพาะแบรนด์ที่ได้รับ)
    if (!canSeeBrand(req.account || req.user, proj.brand)) {
        return { ok: false, code: 403, message: 'ไม่มีสิทธิ์แก้ไขแคมเปญของแบรนด์อื่น' };
    }
    return { ok: true, project: proj };
}

// ยอดเงินในข้อความประวัติของงานจ้าง (฿1,500) — แยกชื่อจาก baht ของส่วนค่าตัว KOL ท้ายไฟล์ (รูปแบบต่างกัน มีเทสต์ยึดไว้)
const hireBaht = n => '฿' + (Number(n) || 0).toLocaleString('th-TH');
// ข้อความตอนตั้งคนเป็น "ตกลงแล้ว" ทั้งที่ยังไม่มีค่าตัว — บอกชื่อคนให้หาแถวเจอในฟอร์มที่มีหลายคน
const needFeeMessage = row => {
    const who = String((row && (row.name || row.kind)) || '').trim().slice(0, 100) || 'คนที่ยังไม่ใส่ชื่อ';
    return `ใส่ค่าตัวของ "${who}" ก่อน จึงจะตั้งเป็น "ตกลงแล้ว" ได้`;
};
// ผู้ดูแลงาน (ชื่อคนในช่อง creator) ของงาน Talent — บังคับใส่ เพราะทีมใช้บัญชีร่วมกัน ระบบบอกเองไม่ได้ว่าใครดูแลงานนี้
// ข้อความต้องตรงกับฟอร์มฝั่งหน้าเว็บ (ฟอร์มสั้น / ฟอร์มเต็ม / ลิ้นชักข้อมูลงาน) · ชื่อรับแค่สตริง/ตัวเลข (object ถือว่าว่าง)
const NEED_OWNER_MSG = 'เลือกผู้ดูแลงาน';
const personName = v => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');

// ---------- เช็คสิทธิ์ก่อนรับไฟล์ ----------
// multer เขียนไฟล์ลงดิสก์ทันทีที่รับ ถ้าเช็คสิทธิ์ทีหลัง คนที่ไม่มีสิทธิ์ก็ส่งไฟล์ใหญ่ (คลิปถึง 95MB) มาให้เขียนลงเครื่องได้
// ด่านนี้วางไว้หน้า multer · ในตัว handler ยังเช็คซ้ำอีกชั้นเหมือนเดิม (กันสิทธิ์เปลี่ยนระหว่างอัป)
const guardEdit = (req, res, next) => canEditProject(req, req.params.id)
    .then(c => (c.ok ? next() : res.status(c.code).json({ status: 'error', message: c.message })))
    .catch(next);
// ไฟล์ของชื่อที่เสนอ: ต้องเข้าถึงใบนี้ได้ และเป็นคนเสนอชื่อนั้นเอง หรือทีมของแบรนด์
const guardCandidateFile = (req, res, next) => castingRow(req, req.params.id, req.params.key).then(acc => {
    if (!acc.ok) return res.status(acc.code).json({ status: 'error', message: acc.message });
    const cand = candsOf(acc.row).find(c => String(c.key) === String(req.params.ckey));
    if (!cand) return res.status(404).json({ status: 'error', message: 'ไม่พบชื่อที่เสนอนี้' });
    if (String(cand.by_id) !== String(req.user.id) && !acc.isOwner) {
        return res.status(403).json({ status: 'error', message: 'แก้ไฟล์ได้เฉพาะชื่อที่ตัวเองเสนอ' });
    }
    next();
}).catch(next);
// ด่านข้างบนใช้เฉพาะคำขอที่แนบไฟล์ — ข้อความล้วน (JSON) ให้ตัว handler เช็คสิทธิ์เองครั้งเดียวพอ
const onlyMultipart = guard => (req, res, next) =>
    (String(req.headers['content-type'] || '').startsWith('multipart/') ? guard(req, res, next) : next());
// ลบไฟล์ที่ multer เพิ่งเขียน (ใช้ตอนตีกลับหลังรับไฟล์แล้ว ไม่ให้ไฟล์ค้างในเครื่อง)
function dropUploads(req) {
    const files = [];
    if (req.file) files.push(req.file);
    if (req.files) Object.values(req.files).forEach(v => (Array.isArray(v) ? v : [v]).forEach(f => files.push(f)));
    files.forEach(f => { const p = f && f.filename ? uploadPath(f.filename) : null; if (p) fs.unlink(p, () => {}); });
}

// บันทึกประวัติ (ไม่ให้ error ของ log ไปกระทบ response หลัก)
async function record(req, id, action, summary, projectName, teamId) {
    try {
        let name = projectName, tid = teamId;
        if (name === undefined || tid === undefined) {
            const p = await store.projects.findByIdFull(id);
            if (p) { if (name === undefined) name = p.name; if (tid === undefined) tid = p.team_id; }
        }
        await store.activity.log({
            user_id: req.user.id, team_id: tid ?? req.user.team_id, action,
            project_id: Number(id) || null, project_name: name || null, summary
        });
    } catch { /* เงียบไว้ */ }
}

// ---------- งานจ้างอื่น ๆ: ตัวช่วยกลาง ----------
// คนจัดหาที่ฟอร์มเลือกมา → ตรวจกับฐานผู้ใช้จริง (ใช้งานอยู่ ไม่ใช่บัญชีเอเจนซี่) แล้วคืนชื่อที่ถูกต้อง
async function resolveAssignees(items) {
    const ids = [...new Set((Array.isArray(items) ? items : [])
        .map(it => it && it.assignee_id)
        .filter(v => v !== null && v !== undefined && v !== '')
        .map(String))];
    const users = {};
    for (const id of ids) {
        const u = await store.users.findById(id);
        if (u && u.is_active !== false && (u.status || 'active') === 'active' && u.role !== 'agency') {
            users[String(u.id)] = { id: u.id, name: u.nickname || u.full_name || u.username };
        }
    }
    return users;
}

// ชื่อไฟล์ที่ยังมีแถวไหนอ้างถึงอยู่ — คนที่ถูกเลือกไปแล้วใช้ไฟล์คอมการ์ดร่วมกับชื่อที่เสนอในใบ ห้ามลบไฟล์นั้น
function referencedFiles(items) {
    const set = new Set();
    (Array.isArray(items) ? items : []).forEach(it => {
        if (!it) return;
        if (it.image && it.image.filename) set.add(it.image.filename);
        (Array.isArray(it.candidates) ? it.candidates : []).forEach(c => {
            if (c && c.image && c.image.filename) set.add(c.image.filename);
            if (c && c.video && c.video.filename) set.add(c.video.filename);
        });
    });
    return set;
}

// ลบไฟล์เฉพาะเมื่อไม่มีแถวไหนใช้อยู่แล้ว และชื่อไฟล์ต้องอยู่ในโฟลเดอร์อัปโหลดจริงเท่านั้น
function removeFileIfUnused(meta, items) {
    if (!meta || !meta.filename) return;
    if (referencedFiles(items).has(meta.filename)) return;
    const p = uploadPath(meta.filename);
    if (p) fs.unlink(p, () => {});
}

// GET /api/projects — รายการ Project (admin เห็นหมด / manager, member เห็นเฉพาะแบรนด์ที่ได้รับ)
router.get('/', async (req, res, next) => {
    try {
        const scope = allowedBrands(req.account || req.user);
        const data = await store.projects.list(scope);
        res.json({ status: 'success', data });
    } catch (err) { next(err); }
});

// GET /api/projects/chats/all — รายการห้องแชททุกแคมเปญ (ไว้ทำกล่องแชทลอยที่อยู่ทุกหน้า)
router.get('/chats/all', async (req, res, next) => {
    try {
        const scope = allowedBrands(req.account || req.user);
        const data = await store.projects.listTeamChats(scope);
        res.json({ status: 'success', data });
    } catch (err) { next(err); }
});
// GET /api/projects/:id — รายละเอียด + KOL ใน project
router.get('/:id', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const data = await store.projects.findByIdFull(req.params.id);
        res.json({ status: 'success', data });
    } catch (err) { next(err); }
});

// POST /api/projects — สร้าง Project ให้ทีมของตัวเอง
router.post('/', async (req, res, next) => {
    try {
        const { name } = req.body;
        if (!name) return res.status(400).json({ status: 'error', message: 'กรุณาระบุชื่อ Project' });
        // KOL รายคนสร้างได้ทางเดียวคือ POST /projects/solo (ตรวจค่า + กลุ่ม + แถวคลิป + ค่าตัว) — เส้นนี้สร้างได้แค่แคมเปญ KOL / งาน Talent
        if (req.body.campaign_type === 'solo') return res.status(400).json({ status: 'error', message: 'เพิ่ม KOL รายคนจากปุ่ม "เพิ่ม KOL รายคน" ในหน้าแคมเปญ' });
        // สร้างได้เฉพาะแบรนด์ที่ตัวเองมีสิทธิ์ ไม่งั้นแคมเปญจะหายจากรายการของคนสร้างทันที (member ต้องระบุแบรนด์เสมอ)
        if (!canSeeBrand(req.account || req.user, req.body.brand)) {
            return res.status(403).json({ status: 'error', message: 'เลือกได้เฉพาะแบรนด์ที่คุณได้รับสิทธิ์' });
        }

        // member สร้างให้ทีมตัวเอง; admin ระบุ team_id ได้ (fallback = ทีมตัวเอง)
        const teamId = (req.user.role === 'admin' && req.body.team_id) ? req.body.team_id : req.user.team_id;
        if (!teamId) return res.status(400).json({ status: 'error', message: 'ผู้ใช้ยังไม่ได้สังกัดทีม' });

        const createFields = { ...req.body, team_id: teamId, created_by: req.user.id };
        // timeline / product_check สร้างที่ server เท่านั้น (ค่าที่หน้าเว็บส่งมาไม่ใช้)
        delete createFields.timeline; delete createFields.product_check;
        delete createFields.product_readiness; delete createFields.timeline_override; delete createFields.timeline_short;
        // แคมเปญ KOL (30 พ.ย. 2026): วันที่ 0 = วันนี้ · วันเริ่มลงคลิป ≥ วันเริ่มนับ + 21 วัน · บอกความพร้อมสินค้าทุกตัว · สร้างแล้วล็อกไทม์ไลน์
        if (normCampaignType(req.body.campaign_type) === 'kol') {
            const tl = timelineRules.buildCreateTimeline({
                start: req.body.start_date, end: req.body.end_date, today: todayTH(),
                groups: req.body.ad_groups, items: req.body.product_readiness,
                creator: req.body.creator, isAdmin: (req.account || req.user).role === 'admin',
                override: req.body.timeline_override, short: req.body.timeline_short, at: new Date().toISOString()
            });
            if (tl.error) return res.status(tl.error.code).json({ status: 'error', code: tl.error.key, message: tl.error.message, earliest: tl.error.earliest });
            createFields.creator = String(req.body.creator).trim();
            createFields.timeline = tl.timeline;
            if (tl.product_check) createFields.product_check = tl.product_check;
        }
        // ติดตะกร้า (11 พ.ย. 2026): จัดค่าให้ตรงตัว — TikTok = true / false / null · Platform อื่นไม่เก็บ (ยังไม่มีของเดิมให้ยก)
        if (Array.isArray(createFields.ad_groups)) createFields.ad_groups = carryCart(createFields.ad_groups, []);
        if (req.body.hire_items !== undefined && req.body.hire_items !== null && !Array.isArray(req.body.hire_items)) {
            return res.status(400).json({ status: 'error', message: 'รายการจ้างไม่ถูกต้อง' });
        }
        // งาน Talent ใหม่ต้องมีผู้ดูแลงาน (แคมเปญ KOL ไม่บังคับ) — เก็บชื่อที่ตัดช่องว่างแล้ว
        if (req.body.campaign_type === 'other') {
            const owner = personName(req.body.creator);
            if (!owner) return res.status(400).json({ status: 'error', message: NEED_OWNER_MSG });
            createFields.creator = owner;
        }
        // งาน Talent ใหม่: คนที่ตั้งเป็น "ตกลงแล้ว" ต้องมีค่าตัว (งานใหม่ไม่มีแถวเดิม ทุกแถวถือเป็นแถวใหม่)
        if (req.body.campaign_type === 'other' && Array.isArray(req.body.hire_items)) {
            const unpaid = payableWithoutFee([], req.body.hire_items);
            if (unpaid) return res.status(400).json({ status: 'error', message: needFeeMessage(unpaid) });
        }
        // ไฟล์ต้องมาจากเส้นอัปโหลดเท่านั้น — แคมเปญใหม่ยังไม่มีไฟล์ในฐาน ทุก file จึงเป็น null
        delete createFields.brief_file;
        if (req.body.product_briefs !== undefined) createFields.product_briefs = mergeBriefFiles({}, req.body.product_briefs);
        if (req.body.platform_briefs !== undefined) createFields.platform_briefs = mergeBriefFiles({}, req.body.platform_briefs);
        if (Array.isArray(req.body.hire_items)) {
            const users = await resolveAssignees(req.body.hire_items);
            createFields.hire_items = mergeHireItems([], req.body.hire_items, { userId: req.user.id, users, actor: actorName(req) });
            // งบของงานจ้างอื่น ๆ = ผลรวมรายการจ้าง คำนวณฝั่งนี้ ไม่เชื่อตัวเลขที่หน้าเว็บส่งมา
            if (req.body.campaign_type === 'other') {
                createFields.budget = createFields.hire_items.reduce((s, it) => s + hireRowFee(it), 0);
            }
        }
        delete createFields.expected_updated_at;
        const data = await store.projects.create(createFields);
        const tlNote = createFields.timeline
            ? ` · ลงคลิป ${createFields.start_date} → จบ ${createFields.end_date} (ล็อกไทม์ไลน์${createFields.timeline.override ? ' · admin ข้ามกติกา 3 สัปดาห์: ' + createFields.timeline.override.reason : ''}${createFields.timeline.short ? ' · งานสั้น (จบก่อน 1 เดือน): ' + createFields.timeline.short.note : ''})`
            : '';
        await record(req, data.id, 'create',
            (data.campaign_type === 'other' ? 'สร้างแคมเปญ (Talent)' : 'สร้างแคมเปญ') + tlNote, data.name, teamId);
        res.status(201).json({ status: 'success', data });
    } catch (err) { next(err); }
});

// KOL รายคน: คนตรวจ = ผู้ดูแลที่เลือกตอนเพิ่มรายชื่อ (ผู้ใช้สั่ง 28 ต.ค. 2026 "ชื่อคนตรวจในหน้า KOL รายคน ให้ยึดชื่อจากตอนเพิ่มรายชื่อ")
// ช่องผู้ดูแลเก็บเป็นชื่อ → จับคู่กับผู้ใช้ตอนบันทึก (ชื่อที่โชว์ตรงตัวก่อน แล้วค่อยไม่สนตัวพิมพ์ · ต้องเจอคนเดียว) → เก็บ id ที่ review_assign.default
// เก็บเป็น id = ผู้ดูแลเปลี่ยนชื่อที่แสดงทีหลังคนตรวจไม่หลุด · ตั้งได้เฉพาะคนที่มีหน้า My Work (ทีม Reviewer / Admin) และเห็นแบรนด์นี้
// ไม่เข้าเงื่อนไข = ไม่ตั้ง (ยังไม่มีคนตรวจ ตั้งเองที่ตารางได้เหมือนเดิม) · id หรือ null
async function soloOwnerReviewer(ownerName, brand) {
    const name = String(ownerName || '').trim();
    if (!name) return null;
    const users = (await store.users.listWithTeam())
        .filter(u => u && u.is_active !== false && (u.status || 'active') === 'active' && u.role !== 'agency');
    let hits = users.filter(u => displayName(u) === name);
    if (!hits.length) hits = users.filter(u => nameKey(displayName(u)) === nameKey(name));
    if (hits.length !== 1) return null;
    return canUseMyWork(hits[0]) && canSeeBrand(hits[0], brand) ? Number(hits[0].id) : null;
}

// POST /api/projects/solo — เพิ่ม KOL รายคน (จ้าง KOL เดี่ยว ไม่ต้องสร้างแคมเปญ · ผู้ใช้สั่ง 30 ก.ย. 2026)
// server สร้างแถวแคมเปญ campaign_type 'solo' + กลุ่มโฆษณา 1 กลุ่ม (1 บล็อก / Platform) + แถวคลิป (confirmed) ในทรานแซกชันเดียว
// กลุ่มสร้างที่นี่เท่านั้น (ไม่รับกลุ่มจากหน้าเว็บ) · ค่าตัวบังคับทุก Platform (0 = ได้ฟรี) · งบ = ค่าตัว × จำนวนคลิป ของแต่ละ Platform
// ไม่มีวันที่จ้าง/กำหนดลงงานแล้ว (รอบ 4) — วันที่ของรายการ = วันที่สร้าง (ตัวกรองปี/เดือนหน้าแคมเปญใช้ start/end_date)
router.post('/solo', async (req, res, next) => {
    try {
        const { input, error } = soloInput(req.body);
        if (error) return res.status(400).json({ status: 'error', message: error });
        if (!canSeeBrand(req.account || req.user, input.brand)) {
            return res.status(403).json({ status: 'error', message: 'เลือกได้เฉพาะแบรนด์ที่คุณได้รับสิทธิ์' });
        }
        const teamId = (req.user.role === 'admin' && req.body.team_id) ? req.body.team_id : req.user.team_id;
        if (!teamId) return res.status(400).json({ status: 'error', message: 'ผู้ใช้ยังไม่ได้สังกัดทีม' });
        const group = buildSoloGroup(input, 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
        const total = group.budget;
        const platform_budgets = {};
        group.blocks.forEach(b => { platform_budgets[b.platform] = b.budget; });
        const today = todayTH();
        const who = actorName(req);
        const { project, rows } = await store.projects.createSolo({
            team_id: teamId, created_by: req.user.id,
            name: soloName(input), brand: input.brand,
            objective: input.note, brief_link: input.brief_link,
            products: input.products, ad_groups: [group],
            owner: input.owner, creator: input.owner,
            platform_budgets,
            kol_target: 1, budget: total,
            start_date: today, end_date: today,
            status: 'Active'
        }, soloPersons(input, group.key), input.clip_names, who);
        // คนตรวจ = ผู้ดูแล (28 ต.ค. 2026) — ตั้งไม่สำเร็จไม่ขวางการเพิ่ม (ตั้งเองที่ตารางได้)
        try {
            const rid = await soloOwnerReviewer(input.owner, input.brand);
            if (rid) project.review_assign = await store.projects.setReviewAssign(project.id, { default: rid });
        } catch (e) { console.error(`KOL รายคน #${project.id}: ตั้งคนตรวจตามผู้ดูแลไม่สำเร็จ — ${e.message}`); }
        // ค่าตัวที่ตั้งตอนเพิ่มไม่ได้ผ่านเส้นแก้ค่าตัว — บันทึกยอดของทุก Platform ไว้ในประวัติให้ตรวจย้อนหลังได้
        const baht = n => '฿' + (Number(n) || 0).toLocaleString('th-TH');
        const parts = input.platforms.map(p =>
            `@${p.account_name} (${p.platform} · ${input.clips} คลิป · ${p.fee > 0 ? `${baht(p.fee)}/คลิป` : 'ได้ฟรี'})`);
        await record(req, project.id, 'create', `เพิ่ม KOL รายคน: ${parts.join(' · ')} · รวม ${baht(total)}`, project.name, teamId);
        res.status(201).json({ status: 'success', data: { project, rows } });
    } catch (err) { next(err); }
});

// PUT /api/projects/:id/solo — แก้ข้อมูลการจ้าง KOL รายคน (ช่วง 3 · รอบ 4 หลาย Platform)
// รับฟอร์มเดียวกับตอนเพิ่ม · ค่าตัวส่งมาเฉพาะ Platform ที่เพิ่มใหม่ (Platform เดิมแก้ที่ช่องค่าตัวในหน้า KOL → PUT /:id/fees)
// กลุ่มสร้างใหม่ที่ server (คงคีย์เดิม) · ไม่แตะวันที่ของรายการ
// หน้าเว็บก่อนรอบ 4 (แท็บเปิดค้าง) ส่งแบบแบน Platform เดียว (ไม่มี platforms[]) — ถ้าการจ้างมีหลาย Platform แล้ว
//   หรือส่ง Platform อื่นมา (สลับ Platform) ส่งต่อไปจะลบคลิปของ Platform ที่ฟอร์มเก่ามองไม่เห็น → 409 ให้กด F5 ก่อน
//   Platform เดียวเหมือนเดิมยังแก้ได้ · POST (เพิ่มใหม่) ยังรับแบบแบนตามเดิม
const SOLO_STALE_FORM_MSG = 'หน้าเว็บนี้เป็นรุ่นเก่า — กด F5 แล้วแก้อีกครั้ง';
const soloStoredPlatforms = g => {
    if (!g) return [];
    if (Array.isArray(g.platforms) && g.platforms.length) return g.platforms.filter(Boolean);
    const blocks = (Array.isArray(g.blocks) ? g.blocks : []).map(b => b && b.platform).filter(Boolean);
    if (blocks.length) return blocks;
    return g.platform ? [g.platform] : [];
};
router.put('/:id/solo', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        if (!isSoloProject(check.project)) return res.status(400).json({ status: 'error', message: 'รายการนี้ไม่ใช่ KOL รายคน' });
        const g0 = (check.project.ad_groups || [])[0] || {};
        if (!Array.isArray(req.body && req.body.platforms)) {
            const stored = [...new Set(soloStoredPlatforms(g0))];
            const flat = (req.body && req.body.platform) || '';
            const sent = typeof flat === 'string' ? flat.trim() : '';
            if (stored.length > 1 || (stored.length === 1 && sent !== stored[0])) {
                return res.status(409).json({ status: 'error', message: SOLO_STALE_FORM_MSG });
            }
        }
        const { input, error } = soloInput(req.body, { editing: true });
        if (error) return res.status(400).json({ status: 'error', message: error });
        if (!canSeeBrand(req.account || req.user, input.brand)) {
            return res.status(403).json({ status: 'error', message: 'เลือกได้เฉพาะแบรนด์ที่คุณได้รับสิทธิ์' });
        }
        // ส่งกลุ่มเดิมไปด้วย — ผู้รับเงิน (ติดต่อเอง) คงเป็นบัญชีของ Platform เดิม เพิ่ม Platform ที่เรียงมาก่อนไม่ย้ายงวดจ่าย
        const group = buildSoloGroup(input, g0.key || ('g' + Date.now().toString(36)), g0);
        const who = actorName(req);
        const out = await store.projects.updateSolo(req.params.id, {
            fields: {
                name: soloName(input), brand: input.brand, objective: input.note, brief_link: input.brief_link,
                products: input.products, owner: input.owner, updated_by: req.user.id
            },
            group,
            persons: soloPersons(input, group.key),
            clipNames: input.clip_names, codeExpire: input.code_expire
        }, who);
        if (out.error) return res.status(out.error.code).json({ status: 'error', message: out.error.message });
        // คนตรวจตามผู้ดูแล (28 ต.ค. 2026): เปลี่ยนผู้ดูแล → คนตรวจเปลี่ยนตาม · รายการที่ยังไม่มีคนตรวจ (เพิ่มก่อน 28 ต.ค.) กดแก้ไข-บันทึก = ตั้งให้
        // คนตรวจทั้งรายการที่ตั้งเองไว้เป็นคนอื่น (ไม่ใช่ผู้ดูแลเดิม) ไม่แตะ · คนตรวจรายคลิปไม่แตะเสมอ
        try {
            const cur = normalizeAssign(check.project.review_assign).default;
            if (!cur || cur === await soloOwnerReviewer(check.project.owner, check.project.brand)) {
                const rid = await soloOwnerReviewer(input.owner, input.brand);
                if (rid !== cur) out.project.review_assign = await store.projects.setReviewAssign(req.params.id, { default: rid });
            }
        } catch (e) { console.error(`KOL รายคน #${req.params.id}: ตั้งคนตรวจตามผู้ดูแลไม่สำเร็จ — ${e.message}`); }
        const extra = [
            ...(out.platforms_added || []).map(p => `เพิ่ม ${p}`),
            ...(out.platforms_removed || []).map(p => `เอา ${p} ออก`),
            out.added ? `เพิ่ม ${out.added} คลิป` : '',
            out.removed ? `ลด ${out.removed} คลิป` : ''
        ].filter(Boolean).join(' · ');
        await record(req, req.params.id, 'update', `แก้ข้อมูล KOL รายคน: ${soloAccountsText(input.platforms)}${extra ? ` (${extra})` : ''}`, out.project.name, out.project.team_id);
        res.json({ status: 'success', data: out.project });
    } catch (err) { next(err); }
});

// PUT /api/projects/:id — แก้ไข Project
router.put('/:id', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        // KOL รายคน: เส้นนี้แก้ได้แค่สถานะ (ยกเลิก / เปิดงานอีกครั้ง — ปุ่มปิดงานเอาออกแล้วในรอบ 4 แต่ยังรับ Completed ไว้ให้แถวเก่า)
        // ฟอร์มแคมเปญ (รวมถึงหน้าเว็บรุ่นเก่าที่เปิดค้าง) ส่งกลุ่มโฆษณาทั้งก้อนมาทับ — ข้อมูลของ KOL รายคนจะหาย
        if (isSoloProject(check.project)) {
            const keys = Object.keys(req.body || {}).filter(k => k !== 'expected_updated_at');
            if (!keys.length || keys.some(k => k !== 'status')) return res.status(400).json({ status: 'error', message: SOLO_ONLY_MSG });
            if (!['Active', 'Completed', 'Cancelled'].includes(req.body.status)) {
                return res.status(400).json({ status: 'error', message: 'สถานะไม่ถูกต้อง' });
            }
        }
        // ย้ายแคมเปญไปแบรนด์ที่ตัวเองไม่มีสิทธิ์ไม่ได้ (ส่งมาแค่ status ไม่ต้องตรวจ)
        if (Object.prototype.hasOwnProperty.call(req.body, 'brand') && !canSeeBrand(req.account || req.user, req.body.brand)) {
            return res.status(403).json({ status: 'error', message: 'เลือกได้เฉพาะแบรนด์ที่คุณได้รับสิทธิ์' });
        }
        // ไทม์ไลน์ล็อก (30 พ.ย. 2026): timeline / product_check แก้ผ่านเส้นนี้ไม่ได้เลย (มีเส้นของตัวเอง)
        // แคมเปญที่ล็อกแล้ว: วันที่ / ชื่อคนสร้างที่ต่างจากในฐาน = 409 (ค่าเท่าเดิม / ไม่ส่งมา = ผ่าน · หน้าเว็บที่เปิดค้างก่อน deploy ได้ข้อความให้ F5)
        delete req.body.timeline; delete req.body.product_check; delete req.body.product_readiness; delete req.body.timeline_override; delete req.body.timeline_short;
        const lockMsg = timelineRules.lockedFieldChange(check.project, req.body);
        if (lockMsg) return res.status(409).json({ status: 'error', code: 'TIMELINE_LOCKED', message: lockMsg });
        // สลับประเภทแคมเปญทีหลังไม่ได้ — แคมเปญ KOL ที่มีรายชื่อ/คลิป/ค่าแอดอยู่แล้ว
        // ถ้าเปลี่ยนเป็น 'other' ข้อมูลพวกนั้นจะหายจากหน้าโฆษณาและรายงานทันทีโดยไม่มีอะไรเตือน
        if (Object.prototype.hasOwnProperty.call(req.body, 'campaign_type')) {
            const cur = await store.projects.findByIdFull(req.params.id);
            const asked = normCampaignType(req.body.campaign_type);
            if (cur && normCampaignType(cur.campaign_type) !== asked) {
                return res.status(400).json({ status: 'error', message: 'เปลี่ยนประเภทแคมเปญหลังสร้างแล้วไม่ได้ — ให้สร้างแคมเปญใหม่แทน' });
            }
        }
        // งาน Talent: ล้างผู้ดูแลงานทิ้งไม่ได้ — ตรวจเฉพาะคำขอที่ส่งช่อง creator มา (เปลี่ยนสถานะ / บันทึกรายการจ้างอย่างเดียวไม่โดน)
        // งานเก่าที่เก็บชื่อไว้ในช่อง owner แล้วส่ง owner มาด้วย ยังผ่าน (หน้าเว็บอ่าน creator ก่อนแล้วค่อย owner)
        const isTalent = (check.project.campaign_type || 'kol') === 'other';
        // เทียบกับชื่อที่เก็บไว้จริง: งานเก่าที่ยังไม่มีผู้ดูแลงาน แล้วส่ง creator ว่างมา (เช่น หน้าเว็บที่เปิดค้างไว้ตั้งแต่ก่อนอัปเดต
        // ส่งทุกช่องของฟอร์มเสมอ) ไม่ได้ล้างอะไร — ให้บันทึกได้ ไม่งั้นแก้ค่าตัว/สถานะในงานนั้นไม่ได้จนกว่าจะรีเฟรช
        const hadOwner = !!(personName(check.project.creator) || personName(check.project.owner));
        if (isTalent && hadOwner && Object.prototype.hasOwnProperty.call(req.body, 'creator')) {
            const owner = personName(req.body.creator);
            if (!owner && !personName(req.body.owner)) {
                return res.status(400).json({ status: 'error', message: NEED_OWNER_MSG });
            }
        }
        const bodyKeys = Object.keys(req.body).filter(k => k !== 'expected_updated_at');
        const patch = { ...req.body, updated_by: req.user.id };
        delete patch.expected_updated_at;
        // เก็บชื่อผู้ดูแลงานแบบตัดช่องว่างแล้ว (ตรงกับตอนสร้างงาน) — ว่างได้เฉพาะงานเก่าที่ส่ง owner มาแทน
        if (isTalent && Object.prototype.hasOwnProperty.call(req.body, 'creator')) patch.creator = personName(req.body.creator) || null;
        const hasHire = Object.prototype.hasOwnProperty.call(req.body, 'hire_items');
        if (hasHire && !Array.isArray(req.body.hire_items)) {
            return res.status(400).json({ status: 'error', message: 'รายการจ้างไม่ถูกต้อง' });
        }
        // hire_items เขียนได้ทางเดียวคือ updateWithHireItems ด้านล่าง (ห้ามหลุดไปถึง store.update แบบทั้งก้อน)
        delete patch.hire_items;
        const curProject = await store.projects.findByIdFull(req.params.id);
        // งบของงานจ้างอื่น ๆ = ผลรวมรายการจ้างเสมอ ห้ามแก้ตัวเลขตรง ๆ (แคมเปญ KOL ยังส่งงบจริงจากฟอร์มได้ตามเดิม)
        if (curProject && (curProject.campaign_type || 'kol') === 'other') delete patch.budget;
        // ไฟล์บรีฟ: ฟอร์มส่ง file เดิมกลับมาทุกครั้ง — ยึดของในฐาน (ส่ง null = เอาออกได้)
        if (patch.product_briefs !== undefined) patch.product_briefs = mergeBriefFiles(curProject && curProject.product_briefs, patch.product_briefs);
        if (patch.platform_briefs !== undefined) patch.platform_briefs = mergeBriefFiles(curProject && curProject.platform_briefs, patch.platform_briefs);
        // ฟอร์มรุ่นเก่า (แท็บที่เปิดค้างจากก่อน deploy) ไม่ส่ง Target / งบ / Concept / จำนวน KOL ต่อสินค้า / ชุดสินค้า / กลุ่ม "-" ไม่ใช้ Gencode มา — ยกของเดิมมาต่อ ไม่ให้หายเงียบ
        // ชุดสินค้า (carryProductBundles) ต้องยกก่อน — งบ / จำนวนคน / Concept ของชุดอยู่ที่หัวชุด ตัวยกพวกนั้นอ่านชุดของบล็อก
        if (Array.isArray(patch.ad_groups) && curProject) {
            const stored = curProject.ad_groups;
            // แถวสินค้ารุ่น 2 (สินค้าเดียวกันอยู่ได้หลายแถว · 12 พ.ย. 2026): แท็บที่เปิดค้างก่อน deploy ไม่รู้จัก singles / ค่าต่อแถว
            // บันทึกทับบล็อกที่เป็นรุ่น 2 แล้ว = แถวที่ซ้อนกันและค่าของแต่ละแถวหาย → ไม่บันทึก บอกให้รีเฟรช (ยกค่าคืนแบบตัวอื่นไม่ได้ เพราะแท็บเก่าส่งรูปที่ผิดมาทั้งก้อน)
            const stale = staleRowBlocks(patch.ad_groups, stored);
            if (stale.length) {
                return res.status(409).json({ status: 'error', code: 'STALE_FORM',
                    message: `หน้าฟอร์มนี้เป็นรุ่นเก่า (เปิดค้างไว้ก่อนระบบอัปเดต) — กด F5 เพื่อโหลดหน้าใหม่แล้วแก้อีกครั้ง (${stale.join(', ')})` });
            }
            patch.ad_groups = carryNoGencode(carryProductKols(
                carryProductConcepts(carryProductBudgets(carryProductTargets(carryProductBundles(patch.ad_groups, stored), stored), stored), stored), stored), stored);
            // ติดตะกร้า (11 พ.ย. 2026): แท็บเก่าที่ไม่ส่ง cart → ยกค่าเดิมจากฐาน · ตัวอื่นแตะแค่คีย์ของตัวเอง ลำดับไม่มีผล
            patch.ad_groups = carryCart(patch.ad_groups, stored);
        }
        // รายการจ้างไม่เขียนทับทั้งก้อน: ต้องยืนยันว่าหน้าเว็บถือข้อมูลล่าสุดอยู่ แล้วรวมกับของในฐาน
        // (ชื่อที่คนจัดหาเสนอ / คนที่ถูกเลือกไปแล้ว / ไฟล์แนบ มาจากเส้นของมันเอง หน้าเว็บส่งทับไม่ได้)
        let data;
        if (hasHire) {
            if (!req.body.expected_updated_at) {
                return res.status(409).json({ status: 'error', code: 'STALE', message: 'ข้อมูลของงานนี้เพิ่งเปลี่ยน — โหลดค่าล่าสุดแล้วบันทึกอีกครั้ง' });
            }
            // ไม่มีค่าตัว ห้ามตั้งเป็น "ตกลงแล้ว" — ตรวจเฉพาะแถวที่ใหม่ / เปลี่ยนสถานะ / เปลี่ยนค่าตัวในครั้งนี้
            // (ของเก่าที่เป็นแบบนี้อยู่แล้วไม่บล็อก) · ตรวจใต้ล็อกเท่านั้น หลังเช็คว่าหน้าเว็บถือข้อมูลล่าสุด
            // ถ้าตรวจก่อน หน้าที่เปิดค้าง (ข้อมูลเก่า) จะได้ 400 เรื่องแถวที่ตัวเองไม่ได้แตะ แทนที่จะได้ 409 ให้โหลดใหม่
            let unpaid = null;
            const users = await resolveAssignees(req.body.hire_items);
            delete patch.budget;     // งบคำนวณใหม่จากรายการจ้างที่รวมแล้ว
            // รายการจ้าง + ช่องอื่นของงาน บันทึกพร้อมกันในทรานแซกชันเดียว (สำเร็จทั้งหมด หรือไม่บันทึกอะไรเลย)
            const saved = await store.projects.updateWithHireItems(req.params.id, patch, req.body.expected_updated_at, current => {
                unpaid = payableWithoutFee(current, req.body.hire_items);
                if (unpaid) return null;
                return mergeHireItems(current, req.body.hire_items, { userId: req.user.id, users, actor: actorName(req) });
            });
            if (unpaid) return res.status(400).json({ status: 'error', message: needFeeMessage(unpaid) });
            if (!saved) return res.status(404).json({ status: 'error', message: 'ไม่พบ Project' });
            if (saved.conflict) {
                return res.status(409).json({ status: 'error', code: 'STALE', message: 'ข้อมูลของงานนี้เพิ่งเปลี่ยนระหว่างที่เปิดอยู่ — โหลดค่าล่าสุดแล้วบันทึกอีกครั้ง' });
            }
            data = saved.row;
        } else {
            data = await store.projects.update(req.params.id, patch);
        }
        // ถ้าแก้แค่สถานะ บันทึกเป็น "เปลี่ยนสถานะ" มิฉะนั้นเป็น "แก้ไขข้อมูล"
        const summary = (bodyKeys.length === 1 && bodyKeys[0] === 'status')
            ? `เปลี่ยนสถานะเป็น ${((curProject && (curProject.campaign_type || 'kol') === 'other') ? TALENT_STATUS_LABEL : STATUS_LABEL)[req.body.status] || req.body.status}`
            : 'แก้ไขข้อมูลแคมเปญ';
        await record(req, req.params.id, 'update', summary, data.name, data.team_id);
        res.json({ status: 'success', data });
    } catch (err) { next(err); }
});

// ===== ไทม์ไลน์ล็อก + สินค้าพร้อมส่ง ของแคมเปญ KOL (30 พ.ย. 2026 · กติกาใน store/campaignTimeline.js) =====
const fmtDayTH = d => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || ''); return m ? `${Number(m[3])}/${Number(m[2])}/${m[1]}` : (d || '—'); };
const actorText = (byName, onBehalf, creator) => `โดย ${byName}${onBehalf && creator ? ` ทำแทน ${creator}` : ''}`;
// แคมเปญ KOL ที่แก้ได้ (สิทธิ์ตามแบรนด์) — KOL รายคน / งาน Talent ไม่มีกติกานี้
async function timelineProject(req, res) {
    const check = await canEditProject(req, req.params.id);
    if (!check.ok) { res.status(check.code).json({ status: 'error', message: check.message }); return null; }
    if (normCampaignType(check.project.campaign_type) !== 'kol') {
        res.status(400).json({ status: 'error', message: 'ไทม์ไลน์ล็อกใช้กับแคมเปญ KOL เท่านั้น' });
        return null;
    }
    return check.project;
}
const sendTimelineResult = (res, out) => {
    if (!out) return res.status(404).json({ status: 'error', message: 'ไม่พบแคมเปญ' }), true;
    if (out.error) return res.status(out.error.code || 400).json({ status: 'error', code: out.error.key, message: out.error.message, earliest: out.error.earliest }), true;
    return false;
};

// POST /api/projects/:id/timeline — เลื่อน / แก้ไทม์ไลน์ที่ล็อกแล้ว (ต้องมีเหตุผล + ชื่อคนเลื่อน)
router.post('/:id/timeline', async (req, res, next) => {
    try {
        const p = await timelineProject(req, res);
        if (!p) return;
        // มีคลิปลงแล้ว = เปลี่ยนได้แค่วันจบ (admin เปลี่ยนวันเริ่มได้)
        const subs = await store.submissions.listByProject(p.id);
        const hasPosted = subs.some(x => x.post_url && String(x.post_url).trim());
        const isAdmin = (req.account || req.user).role === 'admin';
        const out = await store.projects.updateTimeline(p.id, row => timelineRules.applyTimelineChange(row, req.body, {
            today: todayTH(), isAdmin, hasPosted, at: new Date().toISOString()
        }));
        if (sendTimelineResult(res, out)) return;
        const c = out.change;
        const what = [c.from.start !== c.to.start ? `ลงคลิป ${fmtDayTH(c.from.start)} → ${fmtDayTH(c.to.start)}` : '',
            c.from.end !== c.to.end ? `จบ ${fmtDayTH(c.from.end)} → ${fmtDayTH(c.to.end)}` : ''].filter(Boolean).join(' · ');
        await record(req, p.id, 'timeline',
            `${c.kind === 'typo' ? 'แก้วันที่กรอกผิด' : 'เลื่อนไทม์ไลน์'}: ${what} · เหตุผล: ${timelineRules.REASON_LABEL[c.reason_type]} — ${c.reason} (${actorText(c.by_name, c.on_behalf, p.creator)})${c.override ? ' · admin ข้ามกติกา 3 สัปดาห์: ' + c.override.reason : ''}`,
            p.name, p.team_id);
        res.json({ status: 'success', data: await store.projects.findByIdFull(p.id) });
    } catch (err) { next(err); }
});

// PUT /api/projects/:id/product-check — อัปเดตความพร้อมของสินค้า (ใครก็ได้ · ชื่อตั้งต้นคนสร้าง · ชื่ออื่นติ๊กทำแทน)
router.put('/:id/product-check', async (req, res, next) => {
    try {
        const p = await timelineProject(req, res);
        if (!p) return;
        const out = await store.projects.updateTimeline(p.id, row => timelineRules.applyProductCheck(row, req.body, {
            today: todayTH(), at: new Date().toISOString()
        }));
        if (sendTimelineResult(res, out)) return;
        await record(req, p.id, 'product_check', `สินค้าพร้อมส่ง: ${out.lines.join(' · ')} (${actorText(out.actor.byName, out.actor.onBehalf, p.creator)})`, p.name, p.team_id);
        res.json({ status: 'success', data: await store.projects.findByIdFull(p.id) });
    } catch (err) { next(err); }
});

// POST /api/projects/:id/timeline/lock — แคมเปญเดิม (สร้างก่อนมีกติกา) กดล็อกไทม์ไลน์เข้าระบบเอง
router.post('/:id/timeline/lock', async (req, res, next) => {
    try {
        const p = await timelineProject(req, res);
        if (!p) return;
        const out = await store.projects.updateTimeline(p.id, row => timelineRules.lockLegacyTimeline(row, { at: new Date().toISOString() }));
        if (sendTimelineResult(res, out)) return;
        await record(req, p.id, 'timeline', `ล็อกไทม์ไลน์ (แคมเปญเดิม): ลงคลิป ${fmtDayTH(p.start_date)} → จบ ${fmtDayTH(p.end_date)}`, p.name, p.team_id);
        res.json({ status: 'success', data: await store.projects.findByIdFull(p.id) });
    } catch (err) { next(err); }
});

// DELETE /api/projects/:id — ลบ Project · ลบได้เฉพาะ Admin (ผู้ใช้สั่ง 7 ต.ค. 2026 — ทีมลบแคมเปญเองไม่ได้แล้ว)
router.delete('/:id', requireRole('admin'), async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const proj = await store.projects.findByIdFull(req.params.id); // เก็บชื่อก่อนลบ
        // KOL รายคน: มีงานเกิดขึ้นแล้ว (ลงงาน / ยิงแอด / สแตมป์ / ตั้งงวดจ่าย) = ห้ามลบ (ลบแล้วคลิป ค่าแอด งวดจ่ายหายหมด) ให้ตั้งเป็นยกเลิกแทน
        if (isSoloProject(proj)) {
            const subs = await store.submissions.listByProject(req.params.id);
            const its = await store.installments.listByProject(req.params.id);
            const why = soloDeleteBlock(subs, its);
            if (why) return res.status(409).json({ status: 'error', message: `ลบไม่ได้ — ${why} · เปลี่ยนสถานะเป็น "ยกเลิก" แทน` });
        }
        await store.projects.remove(req.params.id);
        await record(req, req.params.id, 'delete', 'ลบแคมเปญ', proj ? proj.name : null, proj ? proj.team_id : undefined);
        res.json({ status: 'success', message: 'ลบ Project แล้ว' });
    } catch (err) { next(err); }
});

// POST /api/projects/:id/kols — เพิ่ม KOL เข้า Project
router.post('/:id/kols', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });

        const { kol_id, fee, views, status, notes } = req.body;
        if (!kol_id) return res.status(400).json({ status: 'error', message: 'กรุณาระบุ kol_id' });

        const data = await store.projectKols.add({ project_id: req.params.id, kol_id, fee, views, status, notes });
        const kol = await store.kols.findById(kol_id);
        await record(req, req.params.id, 'add_kol', `เพิ่ม KOL: ${kol ? kol.name : kol_id}`);
        res.status(201).json({ status: 'success', data });
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ status: 'error', message: err.message });
        next(err);
    }
});

// PUT /api/projects/:id/kols/:linkId — แก้ข้อมูลการใช้งาน KOL (งบ/วิว/ลิงก์ผลงาน/วันที่ลงงาน/สถานะ)
router.put('/:id/kols/:linkId', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const { fee, views, likes, comments, shares, post_link, posted_date, status, notes } = req.body;
        const data = await store.projectKols.update(req.params.linkId, req.params.id,
            { fee, views, likes, comments, shares, post_link, posted_date, status, notes });
        if (!data) return res.status(404).json({ status: 'error', message: 'ไม่พบรายการ' });
        await record(req, req.params.id, 'update_kol', 'แก้ข้อมูลผลงาน KOL');
        res.json({ status: 'success', data });
    } catch (err) { next(err); }
});

// DELETE /api/projects/:id/kols/:linkId — เอา KOL ออกจาก Project
router.delete('/:id/kols/:linkId', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        await store.projectKols.remove(req.params.linkId, req.params.id);
        await record(req, req.params.id, 'remove_kol', 'เอา KOL ออกจากแคมเปญ');
        res.json({ status: 'success', message: 'เอา KOL ออกจาก Project แล้ว' });
    } catch (err) { next(err); }
});

// POST /api/projects/:id/brief/upload — อัปโหลดไฟล์บรีฟ
router.post('/:id/brief/upload', guardEdit, (req, res, next) => {
    briefUpload.single('file')(req, res, async (err) => {
        if (err) return res.status(400).json({ status: 'error', message: err.message });
        if (!req.file) return res.status(400).json({ status: 'error', message: 'ไม่พบไฟล์' });
        try {
            const check = await canEditProject(req, req.params.id);
            if (!check.ok) {
                fs.unlink(path.join(UPLOAD_DIR, req.file.filename), () => {});
                return res.status(check.code).json({ status: 'error', message: check.message });
            }
            const meta = {
                filename: req.file.filename,
                original: Buffer.from(req.file.originalname, 'latin1').toString('utf8'),
                size: req.file.size,
                uploaded_at: new Date().toISOString()
            };
            const data = await store.projects.setBriefFile(req.params.id, meta);
            await record(req, req.params.id, 'brief', 'อัปโหลดไฟล์บรีฟ');
            res.json({ status: 'success', data });
        } catch (e) { next(e); }
    });
});

// GET /api/projects/:id/brief/file — เปิด/ดาวน์โหลดไฟล์บรีฟ
router.get('/:id/brief/file', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const project = await store.projects.findByIdFull(req.params.id);
        const meta = project && project.brief_file;
        if (!meta) return res.status(404).json({ status: 'error', message: 'ไม่พบไฟล์บรีฟ' });
        const filePath = uploadPath(meta.filename);
        if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ status: 'error', message: 'ไฟล์หายไป' });
        res.sendFile(filePath);
    } catch (err) { next(err); }
});

// POST /api/projects/:id/hires/:key/image — อัปโหลดรูป/คอมการ์ดของผู้รับงานหนึ่งคน (แคมเปญงานจ้างอื่น ๆ)
// key = รหัสแถวใน hire_items (ฝั่งหน้าเว็บสร้างไว้ตอนเพิ่มแถว) ไม่ใช่ลำดับ เพราะลำดับสลับได้เมื่อมีการลบแถว
router.post('/:id/hires/:key/image', guardEdit, (req, res, next) => {
    hireImage.single('file')(req, res, async (err) => {
        if (err) return res.status(400).json({ status: 'error', message: err.message });
        if (!req.file) return res.status(400).json({ status: 'error', message: 'ไม่พบไฟล์' });
        const dropUploaded = () => fs.unlink(path.join(UPLOAD_DIR, req.file.filename), () => {});
        let committed = false;
        try {
            const check = await canEditProject(req, req.params.id);
            if (!check.ok) { dropUploaded(); return res.status(check.code).json({ status: 'error', message: check.message }); }
            const meta = {
                filename: req.file.filename,
                original: Buffer.from(req.file.originalname, 'latin1').toString('utf8'),
                size: req.file.size,
                uploaded_at: new Date().toISOString()
            };
            // แก้ทีละแถวผ่าน patchHireItems (ล็อกแถว + คิดงบใหม่) — เดิมอ่านมาแล้วเขียนทับทั้งก้อน ทับงานคนอื่นได้
            let hit = null;
            const items = await store.projects.patchHireItems(req.params.id, req.params.key, (row, list) => {
                hit = row;
                return list.map(it => (String(it.key) === String(req.params.key) ? { ...it, image: meta } : it));
            });
            if (!items) { dropUploaded(); return res.status(404).json({ status: 'error', message: 'ไม่พบรายการจ้างนี้' }); }
            committed = true;
            // ไฟล์เดิมลบเฉพาะเมื่อไม่มีแถวไหนใช้อยู่แล้ว (คนที่ได้จากใบขอจัดหาใช้ไฟล์ร่วมกับชื่อที่เสนอ)
            if (hit) removeFileIfUnused(hit.image, items);
            await record(req, req.params.id, 'update', `อัปโหลดรูป/คอมการ์ดของ ${(hit && hit.name) || 'ผู้รับงาน'}`);
            res.json({ status: 'success', data: items });
        } catch (e) { if (!committed) dropUploaded(); next(e); }
    });
});

// GET /api/projects/:id/hires/:key/image — เปิดรูป/คอมการ์ดของผู้รับงานคนนั้น
router.get('/:id/hires/:key/image', async (req, res, next) => {
    try {
        // หน้างานเปิดรูปย่อทีละหลายคน — อ่านแค่งานนี้ (สิทธิ์เดียวกับ canEditProject: ตามแบรนด์)
        const project = await store.projects.findHireFiles(req.params.id);
        if (!project) return res.status(404).json({ status: 'error', message: 'ไม่พบ Project' });
        if (!canSeeBrand(req.account || req.user, project.brand)) {
            return res.status(403).json({ status: 'error', message: 'ไม่มีสิทธิ์แก้ไขแคมเปญของแบรนด์อื่น' });
        }
        const items = Array.isArray(project.hire_items) ? project.hire_items : [];
        const hit = items.find(it => String(it.key) === String(req.params.key));
        const meta = hit && hit.image;
        if (!meta) return res.status(404).json({ status: 'error', message: 'ยังไม่มีรูปของผู้รับงานคนนี้' });
        const filePath = uploadPath(meta.filename);
        if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ status: 'error', message: 'ไฟล์หายไป' });
        res.sendFile(filePath);
    } catch (err) { next(err); }
});

// ---------- งานจัดหา (ใบขอจัดหาของแคมเปญงานจ้างอื่น ๆ) ----------
// ใบขอจัดหา = แถวใน hire_items ที่ mode === 'casting' มีสองฝั่ง: "คนขอ" (requested_by_id) กับ "คนรับผิดชอบหา" (assignee_id)
// ทุกเส้นด้านล่างแก้ทีละแถวผ่าน store.projects.patchHireItems (ล็อกแถวในทรานแซกชัน)
// ห้ามให้เส้นพวกนี้ไปใช้ PUT /projects/:id ทั้งก้อนแบบหน้าเว็บ เพราะสองฝั่งทำงานคนละเวลา ฝั่งที่บันทึกทีหลังจะทับอีกฝั่งเงียบ ๆ
const CAST_FIND = 'กำลังหา';
const CAST_PROPOSED = 'เสนอชื่อแล้ว';
const CAST_DONE = 'ตกลงแล้ว';
const CAND_NEW = 'เสนอ';
const CAND_PICKED = 'เลือกแล้ว';
const CAND_DROPPED = 'ไม่เอา';

const rnd = () => Math.random().toString(36).slice(2, 9);
const txt = v => { const s = v == null ? '' : String(v).trim(); return s || null; };
const candsOf = it => (Array.isArray(it.candidates) ? it.candidates : []);
const leftOf = it => Math.max(0, (Number(it.headcount) || 1) - (Number(it.filled) || 0));
// ชื่อที่เอาไว้โชว์ว่า "ใครทำ" — req.user มาจาก token ซึ่งไม่มีชื่อเล่น ต้องอ่านจาก req.account (ข้อมูลสดจากฐาน)
const actorName = req => (req.account && (req.account.nickname || req.account.full_name)) || req.user.username;

// คนที่ยุ่งกับใบขอจัดหาได้: คนที่แก้แคมเปญนี้ได้ (ฝั่งคนขอ) หรือคนที่ถูกมอบหมายให้หา (ฝั่งคนจัดหา)
// คนจัดหาอาจไม่มีสิทธิ์แบรนด์นี้ — ตั้งใจให้แตะได้เฉพาะ "ใบที่ถูกมอบหมายให้" ไม่ได้เปิดทั้งแคมเปญให้
async function castingRow(req, projectId, key) {
    const project = await store.projects.findByIdFull(projectId);
    if (!project) return { ok: false, code: 404, message: 'ไม่พบ Project' };
    const row = (Array.isArray(project.hire_items) ? project.hire_items : [])
        .find(it => String(it.key) === String(key));
    if (!row) return { ok: false, code: 404, message: 'ไม่พบใบขอให้หานี้' };
    if (row.mode !== 'casting') return { ok: false, code: 400, message: 'รายการนี้ไม่ใช่ใบขอให้หา' };
    const isOwner = canSeeBrand(req.account || req.user, project.brand);
    const isAssignee = row.assignee_id != null && String(row.assignee_id) === String(req.user.id);
    if (!isOwner && !isAssignee) return { ok: false, code: 403, message: 'ไม่มีสิทธิ์เข้าถึงใบขอให้หานี้' };
    return { ok: true, project, row, isOwner, isAssignee };
}

// แบบเบาสำหรับเส้นเปิดรูป/คลิป (อ่านอย่างเดียว) — สิทธิ์เหมือน castingRow ทุกอย่าง แต่อ่านแค่งานนี้
// แกลเลอรีในใบขอให้หาเปิดรูปทีละหลายชื่อ ถ้าแต่ละรูปโหลดทั้งฐาน (findByIdFull) ฐานกลางจะหนัก
async function castingRowFiles(req, projectId, key) {
    const project = await store.projects.findHireFiles(projectId);
    if (!project) return { ok: false, code: 404, message: 'ไม่พบ Project' };
    const row = (Array.isArray(project.hire_items) ? project.hire_items : [])
        .find(it => String(it.key) === String(key));
    if (!row) return { ok: false, code: 404, message: 'ไม่พบใบขอให้หานี้' };
    if (row.mode !== 'casting') return { ok: false, code: 400, message: 'รายการนี้ไม่ใช่ใบขอให้หา' };
    const isOwner = canSeeBrand(req.account || req.user, project.brand);
    const isAssignee = row.assignee_id != null && String(row.assignee_id) === String(req.user.id);
    if (!isOwner && !isAssignee) return { ok: false, code: 403, message: 'ไม่มีสิทธิ์เข้าถึงใบขอให้หานี้' };
    return { ok: true, project, row, isOwner, isAssignee };
}

// เส้นที่คนจัดหาเรียกได้คืน hire_items กลับไป — ถ้าคนเรียกไม่มีสิทธิ์แบรนด์นี้ ให้เห็นแค่ใบที่ถูกมอบหมาย ไม่ใช่ทั้งแคมเปญ
const visibleItems = (items, acc, key) =>
    (acc.isOwner ? items : (Array.isArray(items) ? items : []).filter(it => it
        && (String(it.key) === String(key) || (it.from_request != null && String(it.from_request) === String(key)))));

// POST /api/projects/:id/hires — เพิ่มรายการจ้าง 1 แถวจากฟอร์มสั้นหน้า Talent
//  mode 'direct'  = มีคนแล้ว (รู้ชื่อ) · บันทึกได้โดยยังไม่มีค่าตัว (กำลังคุย) แต่ "ตกลงแล้ว" ต้องมีค่าตัว
//  mode 'casting' = ขอให้ช่วยหา (เกิดใบขอให้หา 1 ใบ สถานะเริ่มที่กำลังหาเสมอ)
// ทีมของแบรนด์เท่านั้น (คนช่วยหาที่ไม่มีสิทธิ์แบรนด์เพิ่มไม่ได้) · ช่องที่ระบบเป็นคนตั้งผ่าน newHireRow → mergeHireItems เหมือนฟอร์มเต็ม
// ต่อท้ายแถวเดียวใต้ล็อก ไม่ต้องส่ง expected_updated_at (ไม่ทับแถวของใคร) · ตอบ 201 { item, items, updated_at }
router.post('/:id/hires', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);          // 404 / 403
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const b = req.body;
        if (!b || typeof b !== 'object' || Array.isArray(b)) {
            return res.status(400).json({ status: 'error', message: 'ข้อมูลไม่ถูกต้อง' });
        }
        // ตีกลับเร็วจากข้อมูลที่อ่านมาแล้ว (ด่านจริงอยู่ใน guard ใต้ล็อกด้านล่าง เผื่องานเปลี่ยนระหว่างนั้น)
        const onlyTalent = job => ((job.campaign_type || 'kol') !== 'other'
            ? { error: { code: 400, message: 'เพิ่มรายการจ้างได้เฉพาะงาน Talent' } } : null);
        // งานจบแล้ว/ยกเลิก: ใบใหม่จะกลายเป็น "งานปิดแล้ว" ทันทีและไม่มีใครทำต่อได้ — คนที่มีตัวแล้วยังบันทึกเพิ่มได้
        const closedForCasting = job => (b.mode === 'casting' && HIRE_JOB_CLOSED.includes(job.status)
            ? { error: { code: 409, message: 'งานนี้จบแล้ว — ขอให้ช่วยหาเพิ่มไม่ได้' } } : null);
        const early = onlyTalent(check.project) || closedForCasting(check.project);
        if (early) return res.status(early.error.code).json({ status: 'error', message: early.error.message });

        // คนช่วยหาที่เลือกมาต้องเป็นผู้ใช้จริงที่ใช้งานอยู่ (ไม่ใช่เอเจนซี่) — merge ถอดคนที่ไม่ผ่านแบบเงียบ ๆ
        // แต่ฟอร์มที่ตั้งใจเลือกมาควรได้ข้อความ (เหมือนเส้น /assign)
        const want = b.mode === 'casting' && b.assignee_id !== null && b.assignee_id !== undefined && b.assignee_id !== ''
            ? b.assignee_id : null;
        const users = want !== null ? await resolveAssignees([{ assignee_id: want }]) : {};
        if (want !== null && !users[String(want)]) {
            return res.status(400).json({ status: 'error', message: 'เลือกคนช่วยหาไม่ถูกต้อง' });
        }
        const built = newHireRow(b, { userId: req.user.id, users, actor: actorName(req), at: new Date().toISOString() });
        if (built.error) return res.status(built.error.code).json({ status: 'error', message: built.error.message });

        const saved = await store.projects.addHireItem(req.params.id, built.item, {
            userId: req.user.id,
            guard: job => onlyTalent(job) || closedForCasting(job)
        });
        if (!saved) return res.status(404).json({ status: 'error', message: 'ไม่พบ Project' });
        if (saved.error) return res.status(saved.error.code).json({ status: 'error', message: saved.error.message });

        const it = saved.item;
        await record(req, req.params.id, 'update', it.mode === 'casting'
            ? `ขอให้ช่วยหา${it.kind || 'คน'} ${it.headcount} คน${it.assignee_name ? ' — มอบให้ ' + it.assignee_name : ' — ยังไม่ได้เลือกคนช่วยหา'}`
            : `เพิ่มคน ${it.name}${it.kind ? ' (' + it.kind + ')' : ''}${it.fee > 0 ? ' ค่าตัว ' + hireBaht(it.fee) : ' (ยังไม่ใส่ค่าตัว)'}`,
        check.project.name, check.project.team_id);
        res.status(201).json({ status: 'success', data: { item: saved.item, items: saved.items, updated_at: saved.updated_at } });
    } catch (err) { next(err); }
});

// ป้ายในประวัติการแก้คน — สถานะในฐาน "ทาบทาม" แสดงเป็น "กำลังคุย" (ตรงกับ HIRE_STATUS_LABEL ฝั่งหน้าเว็บ)
const PERSON_STATUS_LABEL = { 'ทาบทาม': 'กำลังคุย' };
const PERSON_FIELD_LABEL = {
    status: 'สถานะ', fee: 'ค่าตัว', name: 'ชื่อ', kind: 'ประเภทงาน', use_date: 'วันที่', use_time: 'เวลา', place: 'สถานที่',
    qty: 'ระยะเวลาทำงาน', agency: 'สังกัด', contact: 'เบอร์/LINE', link: 'ลิงก์', note: 'หมายเหตุ'
};
// ช่องสั้นบอก เดิม → ใหม่ · เบอร์/LINE ลิงก์ หมายเหตุ บอกแค่ว่าแก้ (ข้อมูลติดต่อไม่ควรไปค้างในประวัติ และหมายเหตุยาวเกินจะอ่าน)
const PERSON_LOG_VALUE = ['name', 'kind', 'use_date', 'use_time', 'place', 'qty', 'agency'];
function personSummary(before, after, changed) {
    const label = v => { const s = String(v == null ? '' : v).trim() || HIRE_BOOKED; return PERSON_STATUS_LABEL[s] || s; };
    const short = v => String(v == null ? '' : v).trim().slice(0, 60) || '—';
    const parts = Object.keys(PERSON_FIELD_LABEL).filter(k => changed.includes(k)).map(k => (
        k === 'status' ? `สถานะ ${label(before.status)} → ${label(after.status)}`
            : k === 'fee' ? `ค่าตัว ${hireBaht(before.fee)} → ${hireBaht(after.fee)}`
                : PERSON_LOG_VALUE.includes(k) ? `${PERSON_FIELD_LABEL[k]} ${short(before[k])} → ${short(after[k])}`
                    : `แก้${PERSON_FIELD_LABEL[k]}`));
    const who = String(after.name || after.kind || '').trim().slice(0, 100) || 'ผู้รับงาน';
    return `อัปเดต ${who}: ${parts.join(' · ')}`;
}

// PATCH /api/projects/:id/hires/:key/person — แก้คน 1 คนในงาน Talent (ปุ่ม "ถัดไป" / เลิกทำ / ลิ้นชักคนในหน้างาน)
// body { set: { ช่องที่แก้ }, expect: { ค่าของช่องเดียวกันที่หน้าเห็นก่อนแก้ } } — กติกาทั้งหมดอยู่ใน personPatch (logic.js)
// ไม่ต้องส่ง expected_updated_at ทั้งงาน: expect รายช่องพอ คนอื่นแก้คนอื่น/ช่องอื่นอยู่ไม่ทำให้ใครต้องโหลดใหม่
// ทีมของแบรนด์เท่านั้น (คนช่วยหาที่ไม่มีสิทธิ์แบรนด์แก้คนในงานไม่ได้ — ขั้นยืนยันคิวของเขาอยู่ในใบ)
// ตอบ 200 { item, items, updated_at } · ค่าที่เห็นไม่ตรงของในฐาน = 409 code STALE
router.patch('/:id/hires/:key/person', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);          // 404 / 403
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const onlyTalent = type => ((type || 'kol') !== 'other'
            ? { error: { code: 400, message: 'แก้คนในงานได้เฉพาะงาน Talent' } } : null);
        const early = onlyTalent(check.project.campaign_type);
        if (early) return res.status(400).json({ status: 'error', message: early.error.message });
        const b = req.body;
        if (!b || typeof b !== 'object' || Array.isArray(b)) {
            return res.status(400).json({ status: 'error', message: 'ข้อมูลไม่ถูกต้อง' });
        }
        // ตีกลับเร็วจากข้อมูลที่อ่านมาแล้ว ไม่ต้องเปิดทรานแซกชัน (personPatch ตรวจซ้ำใต้ล็อกอีกชั้น)
        const set = b.set && typeof b.set === 'object' && !Array.isArray(b.set) ? b.set : {};
        if (!PERSON_FIELDS.some(k => set[k] !== undefined)) {
            return res.status(400).json({ status: 'error', message: 'ไม่มีอะไรให้บันทึก' });
        }
        const seen = (Array.isArray(check.project.hire_items) ? check.project.hire_items : [])
            .find(it => it && String(it.key) === String(req.params.key));
        if (!seen) return res.status(404).json({ status: 'error', message: 'ไม่พบรายการนี้' });
        if (seen.mode === 'casting') {
            return res.status(400).json({ status: 'error', message: 'แก้ได้เฉพาะคนในงาน — ใบขอให้หาแก้ในใบ' });
        }

        let before = null;
        let changed = [];
        const saved = await store.projects.updateHireRow(req.params.id, req.params.key, (row, items, job) => {
            const bad = onlyTalent(job.campaign_type);
            if (bad) return bad;
            // ใบต้นทางยังอยู่ = ขั้นยืนยันคิวยังเดินต่อได้ในใบ → ล็อกสถานะไว้ให้ปุ่มในใบ
            const requestExists = row.from_request != null && items.some(it => it && it.mode === 'casting'
                && String(it.key) === String(row.from_request));
            const out = personPatch(row, b.set, b.expect, { requestExists });
            if (out.error) return out;
            before = row;
            changed = out.changed;
            return { row: out.row };
        }, { userId: req.user.id });
        if (!saved) return res.status(404).json({ status: 'error', message: 'ไม่พบรายการนี้' });
        if (saved.error) {
            const e = saved.error;
            return res.status(e.code || 400).json({ status: 'error', ...(e.stale ? { code: 'STALE' } : {}), message: e.message });
        }
        // ส่งค่าเดิมมา (เช่นกดเลิกทำซ้ำ) ไม่มีอะไรเปลี่ยน — ไม่ต้องลงประวัติ
        if (changed.length) {
            await record(req, req.params.id, 'update', personSummary(before, saved.item, changed),
                check.project.name, check.project.team_id);
        }
        res.json({ status: 'success', data: { item: saved.item, items: saved.items, updated_at: saved.updated_at } });
    } catch (err) { next(err); }
});

// PUT /api/projects/:id/hires/:key/assign — มอบหมาย / เปลี่ยน / ถอนคนรับผิดชอบจัดหา
router.put('/:id/hires/:key/assign', async (req, res, next) => {
    try {
        // มอบงานได้เฉพาะคนที่แก้แคมเปญนี้ได้ — คนจัดหาโยนงานต่อให้คนอื่นเองไม่ได้
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });

        const raw = req.body.assignee_id;
        let assignee = null;
        if (raw !== null && raw !== undefined && raw !== '') {
            const u = await store.users.findById(raw);
            if (!u || u.is_active === false || (u.status || 'active') !== 'active' || u.role === 'agency') {
                return res.status(400).json({ status: 'error', message: 'เลือกคนช่วยหาไม่ถูกต้อง' });
            }
            // เก็บทั้ง id และชื่อ: id คือตัวจริงที่ใช้เทียบสิทธิ์ ส่วนชื่อเก็บไว้โชว์ย้อนหลังแม้คนนั้นถูกลบไปแล้ว
            assignee = { id: u.id, name: u.nickname || u.full_name || u.username };
        }

        const items = await store.projects.patchHireItems(req.params.id, req.params.key, (row, list) => {
            if (row.mode !== 'casting') return null;
            return list.map(it => (String(it.key) === String(req.params.key) ? {
                ...it,
                assignee_id: assignee ? assignee.id : null,
                assignee_name: assignee ? assignee.name : null,
                assigned_at: assignee ? new Date().toISOString() : null,
                status: it.status || CAST_FIND
            } : it));
        });
        if (!items) return res.status(404).json({ status: 'error', message: 'ไม่พบใบขอให้หานี้' });
        await record(req, req.params.id, 'update',
            assignee ? `ให้ ${assignee.name} เป็นคนช่วยหา` : 'เอาคนช่วยหาออก (รอเลือกใหม่)');
        res.json({ status: 'success', data: items });
    } catch (err) { next(err); }
});


// PUT /api/projects/:id/hires/:key — แก้รายละเอียดใบขอจัดหา (ฝั่งคนขอเท่านั้น คนจัดหาแก้ใบไม่ได้)
// ส่งมาเฉพาะคีย์ที่จะแก้ คีย์ที่ไม่ส่งคงค่าเดิม · ห้ามแตะ candidates/filled ที่นี่ (มีเส้นของตัวเองอยู่แล้ว)
router.put('/:id/hires/:key', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });

        const b = req.body || {};
        let hit = null;
        const items = await store.projects.patchHireItems(req.params.id, req.params.key, (row, list) => {
            if (row.mode !== 'casting') return null;
            hit = row;
            const patch = { ...row };
            if (b.kind !== undefined) patch.kind = txt(b.kind);
            if (b.spec !== undefined) patch.spec = txt(b.spec);
            // Scope of Work — ความยาว/กติกาเดียวกับตอนสร้างใบ (hireScope) · ส่ง null / ว่าง = ลบออก
            if (b.scope !== undefined) patch.scope = hireScope(b.scope);
            if (b.place !== undefined) patch.place = txt(b.place);
            if (b.note !== undefined) patch.note = txt(b.note);
            if (b.use_date !== undefined) patch.use_date = b.use_date || null;
            if (b.deadline !== undefined) patch.deadline = b.deadline || null;
            if (b.fee !== undefined) patch.fee = cleanFee(b.fee);
            if (b.headcount !== undefined) {
                // ลดจำนวนที่ขอต่ำกว่าคนที่หาได้แล้วไม่ได้ — งบจะติดลบและใบจะค้างสถานะแปลก ๆ
                patch.headcount = Math.max(cleanHeadcount(b.headcount), Number(row.filled) || 0);
            }
            if (b.status !== undefined) patch.status = txt(b.status) || row.status;
            return list.map(it => (String(it.key) === String(req.params.key) ? patch : it));
        });
        if (!items) return res.status(404).json({ status: 'error', message: 'ไม่พบใบขอให้หานี้' });
        await record(req, req.params.id, 'update', `แก้ไขใบขอให้หา${hit && hit.kind ? ' (' + hit.kind + ')' : ''}`);
        res.json({ status: 'success', data: items });
    } catch (err) { next(err); }
});

// DELETE /api/projects/:id/hires/:key — ลบใบขอจัดหาทิ้งทั้งใบ (คนที่เลือกไปแล้วเป็นแถวของตัวเอง ไม่ถูกลบตาม)
router.delete('/:id/hires/:key', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });

        let gone = null;
        let openBookings = 0;
        const items = await store.projects.patchHireItems(req.params.id, req.params.key, (row, list) => {
            gone = row;
            if (row.mode === 'casting') {
                openBookings = hireBookings(list, row.key).rows.length;
                if (openBookings > 0) return null;
            }
            const rest = list.filter(it => String(it.key) !== String(req.params.key));
            // คนที่ได้จากใบขอจัดหา → คืนที่ว่างให้ใบนั้น ไม่งั้นใบค้างว่าได้ครบทั้งที่คนหายไปแล้ว
            return row.mode !== 'casting' && row.from_request != null
                ? releaseToRequest(rest, row, { reason: 'ถูกลบออกจากรายชื่อผู้รับงาน', actor: actorName(req), at: new Date().toISOString() })
                : rest;
        });
        if (openBookings > 0) {
            return res.status(409).json({ status: 'error', message: `ใบนี้ยังมี ${openBookings} คนที่เลือกแล้วแต่รอยืนยันคิว/รอตัดสินค่าตัวใหม่ — ยืนยันคิว หรือกด "คนนี้มาไม่ได้" ให้ครบก่อนจึงลบใบได้` });
        }
        if (!items) return res.status(404).json({ status: 'error', message: 'ไม่พบรายการนี้' });

        // เก็บกวาดไฟล์ของใบที่ถูกลบ — แต่ข้ามไฟล์ที่ยังมีแถวอื่นใช้อยู่ (คนที่เลือกไปแล้วใช้คอมการ์ดไฟล์เดียวกัน)
        if (gone) {
            removeFileIfUnused(gone.image, items);
            candsOf(gone).forEach(c => { removeFileIfUnused(c.image, items); removeFileIfUnused(c.video, items); });
        }
        await record(req, req.params.id, 'update',
            `ลบ${gone && gone.mode === 'casting' ? 'ใบขอให้หา' : 'รายการจ้าง'}${gone && gone.kind ? ' (' + gone.kind + ')' : ''}`);
        res.json({ status: 'success', data: items });
    } catch (err) { next(err); }
});

// POST /api/projects/:id/hires/:key/candidates — คนจัดหาเสนอชื่อเข้ามา (เสนอได้หลายคนต่อหนึ่งใบ)
router.post('/:id/hires/:key/candidates', async (req, res, next) => {
    try {
        const acc = await castingRow(req, req.params.id, req.params.key);
        if (!acc.ok) return res.status(acc.code).json({ status: 'error', message: acc.message });
        const name = txt(req.body.name);
        if (!name) return res.status(400).json({ status: 'error', message: 'กรุณาระบุชื่อคนที่เสนอ' });

        const cand = {
            key: 'c' + rnd(), name,
            contact: txt(req.body.contact), agency: txt(req.body.agency),
            fee: cleanFee(req.body.fee), link: txt(req.body.link), note: txt(req.body.note),
            // คอมการ์ด/คลิปแนบได้ 2 ทาง: อัปไฟล์ (image/video) หรือวางลิงก์ (image_link/video_link)
            image: null, image_link: txt(req.body.image_link),
            video: null, video_link: txt(req.body.video_link),
            status: CAND_NEW,
            by_id: req.user.id, by_name: actorName(req), at: new Date().toISOString()
        };
        const items = await store.projects.patchHireItems(req.params.id, req.params.key, (row, list) => {
            if (row.mode !== 'casting') return null;
            return list.map(it => (String(it.key) === String(req.params.key) ? {
                ...it,
                candidates: [...candsOf(it), cand],
                // ใบที่หาครบแล้วไม่ต้องย้อนสถานะกลับ — เสนอเพิ่มไว้เป็นตัวสำรองได้
                status: leftOf(it) > 0 ? CAST_PROPOSED : (it.status || CAST_DONE)
            } : it));
        });
        if (!items) return res.status(404).json({ status: 'error', message: 'ไม่พบใบขอให้หานี้' });
        await record(req, req.params.id, 'update', `เสนอชื่อ ${name} ในใบขอให้หา${acc.row.kind ? ' (' + acc.row.kind + ')' : ''}`);
        res.json({ status: 'success', data: visibleItems(items, acc, req.params.key) });
    } catch (err) { next(err); }
});

// PATCH /api/projects/:id/hires/:key/candidates/:ckey — คนขอเลือก / ไม่เอาคนที่เสนอมา
// เลือกแล้ว = เกิดแถว "ระบุคนเอง" ใหม่ 1 แถว และใบขอจัดหาเหลือจำนวนที่ต้องหาน้อยลง 1
router.patch('/:id/hires/:key/candidates/:ckey', async (req, res, next) => {
    try {
        // คนขอเป็นคนตัดสิน (คนจัดหากดเลือกให้ตัวเองไม่ได้) จึงใช้สิทธิ์แก้แคมเปญ ไม่ใช่ castingRow
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const want = String(req.body.status || '');
        if (![CAND_PICKED, CAND_DROPPED, CAND_NEW].includes(want)) {
            return res.status(400).json({ status: 'error', message: 'สถานะไม่ถูกต้อง' });
        }

        let pickedName = null;
        let candName = null;
        let full = false;
        // เหตุผลตอนไม่ผ่าน — คนหาเห็นบนการ์ด (จำกัดความยาวไว้ ไม่ให้ประวัติ/การ์ดบวม)
        const reason = (txt(req.body.note) || '').slice(0, 500) || null;
        const items = await store.projects.patchHireItems(req.params.id, req.params.key, (row, list) => {
            if (row.mode !== 'casting') return null;
            const cand = candsOf(row).find(c => String(c.key) === String(req.params.ckey));
            if (!cand) return null;
            candName = cand.name;
            if (want === CAND_PICKED && leftOf(row) <= 0) { full = true; return null; }
            // เลือกไปแล้วย้อนไม่ได้ — แถวผู้รับงานจริงเกิดไปแล้ว ถ้าปล่อยให้ย้อนจะมีแถวค้างและงบเพี้ยน
            if ((cand.status || CAND_NEW) === CAND_PICKED) return null;

            const stamped = candsOf(row).map(c => (String(c.key) === String(req.params.ckey) ? {
                ...c, status: want,
                decided_by: actorName(req), decided_at: new Date().toISOString(), decided_note: reason
            } : c));
            if (want !== CAND_PICKED) {
                return list.map(it => (String(it.key) === String(row.key) ? { ...it, candidates: stamped } : it));
            }

            pickedName = cand.name;
            const filled = (Number(row.filled) || 0) + 1;
            const left = Math.max(0, (Number(row.headcount) || 1) - filled);
            const hired = {
                key: 'h' + rnd(), mode: 'direct', kind: row.kind || null,
                name: cand.name, contact: cand.contact || null, agency: cand.agency || null,
                qty: row.qty || null,
                // ค่าตัวจริงของคนที่เลือกมาแทนงบที่ตั้งไว้ต่อคน (ถ้าไม่ได้ระบุ ใช้งบต่อคนไปก่อน)
                fee: Number(cand.fee) || Number(row.fee) || 0,
                use_date: row.use_date || null, use_time: null, place: row.place || null,
                link: cand.link || null, image: cand.image || null,
                // ยังไม่ตกลง — คนหาต้องคอนเฟิร์มคิว/ค่าตัวจริงก่อน (ขั้นนี้เดินด้วยปุ่มบนการ์ดใบขอจัดหา)
                status: HIRE_BOOKED, note: cand.note || null,
                booking: { state: BOOK_PENDING, approved_by: actorName(req), approved_at: new Date().toISOString() },
                from_request: row.key, from_candidate: cand.key
            };
            const out = [];
            list.forEach(it => {
                if (String(it.key) !== String(row.key)) { out.push(it); return; }
                out.push({ ...it, candidates: stamped, filled, status: left === 0 ? CAST_DONE : (it.status || CAST_FIND) });
                out.push(hired);   // วางต่อจากใบที่ขอ จะได้อ่านเป็นเรื่องเดียวกัน
            });
            return out;
        });
        if (full) return res.status(409).json({ status: 'error', message: 'ใบนี้ได้คนครบจำนวนที่ขอแล้ว — ถ้าต้องการเพิ่มคน ให้แก้จำนวนคนที่ต้องการในใบก่อน' });
        if (!items) return res.status(404).json({ status: 'error', message: 'ไม่พบชื่อที่เสนอนี้ หรือเลือกไปแล้ว' });
        await record(req, req.params.id, 'update', want === CAND_PICKED
            ? `เลือก ${pickedName} จากใบขอให้หา`
            : want === CAND_DROPPED
                ? `ไม่เอา ${candName || ''} ในใบขอให้หา${reason ? ' — ' + reason : ''}`
                : `เอา ${candName || ''} กลับมาพิจารณาในใบขอให้หา`);
        res.json({ status: 'success', data: items });
    } catch (err) { next(err); }
});

// POST /api/projects/:id/hires/:key/bookings/:rowKey/:action — ขั้นยืนยันคิวของคนที่ทีมเลือกแล้วจากใบ :key
//  confirm      คนช่วยหา (หรือทีมแบรนด์) ยืนยันคิว + ค่าตัวจริง → ตกลงแล้ว หรือรอทีมตัดสินค่าตัวใหม่ถ้าแพงกว่าที่ตกลงไว้
//               ค่าตัวสุดท้ายเป็น 0 (ไม่ได้ใส่ และตอนเลือกก็ไม่มีค่าตัว) → 400 ให้ใส่ค่าตัวก่อน
//  unavailable  คนนี้มาไม่ได้ → เอาออกจากงาน คืนที่ว่างให้คนช่วยหาหาใหม่
//  fee-approve / fee-reject  ทีมแบรนด์ตัดสินค่าตัวใหม่
router.post('/:id/hires/:key/bookings/:rowKey/:action', async (req, res, next) => {
    try {
        const { id, key, rowKey } = req.params;
        // ต้องตรงตัวอักษรเป๊ะ — router ของ Express ไม่สนตัวพิมพ์เล็ก/ใหญ่ ถ้าเทียบหลวม ๆ คนหาจะเรียกขั้นของทีมได้ (เช่น Fee-Reject)
        const action = String(req.params.action);
        if (!BOOKING_ACTIONS.includes(action)) return res.status(404).json({ status: 'error', message: 'ไม่พบคำสั่งนี้' });
        const feeDecision = action === 'fee-approve' || action === 'fee-reject';

        const acc = await castingRow(req, id, key);
        if (!acc.ok) return res.status(acc.code).json({ status: 'error', message: acc.message });
        // ค่าตัวเป็นเรื่องงบของแบรนด์ — คนหาอนุมัติ/ไม่อนุมัติค่าตัวเองไม่ได้
        if (feeDecision && !acc.isOwner) {
            return res.status(403).json({ status: 'error', message: 'การตัดสินค่าตัวใหม่ต้องเป็นทีมของแบรนด์นี้' });
        }
        // งานที่ปิดแล้ว (เสร็จสิ้น/ยกเลิก) เหลือให้ทีมแบรนด์เก็บคนที่ค้างอยู่ได้อย่างเดียว
        if (HIRE_JOB_CLOSED.includes(acc.project.status) && !acc.isOwner) {
            return res.status(409).json({ status: 'error', message: 'งานนี้ปิดแล้ว — ให้ทีมแบรนด์เป็นคนจัดการคนที่ยังรอยืนยันคิว' });
        }
        const b = req.body || {};
        const who = { actor: actorName(req), at: new Date().toISOString() };
        let result = null;
        const items = await store.projects.patchHireItems(id, key, (row, list) => {
            result = action === 'confirm' ? bookingConfirm(list, key, rowKey, b, who)
                : action === 'unavailable' ? bookingUnavailable(list, key, rowKey, b.reason, who)
                    // ต้องตัดสินยอดเดียวกับที่เห็นบนหน้าจอ (expected_fee) — ยอดเปลี่ยนระหว่างนั้นได้ 409 ให้โหลดใหม่
                    : bookingFeeDecision(list, key, rowKey, action === 'fee-approve', b.note,
                        { ...who, expected_fee: b.expected_fee, expected_confirmed_at: b.expected_confirmed_at });
            return result.error ? null : result.list;
        });
        // error จากขั้นตอน (รวม 400 "ใส่ค่าตัวที่ตกลงจริงก่อนยืนยันคิว") ส่งต่อรหัสและข้อความตามนั้น
        if (result && result.error) return res.status(result.error.code).json({ status: 'error', message: result.error.message });
        if (!items) return res.status(404).json({ status: 'error', message: 'ไม่พบใบขอให้หานี้' });

        const r = result.row || {};
        const summary = action === 'confirm'
            ? (r.booking && r.booking.state === BOOK_FEE
                ? `ยืนยันคิว ${r.name} — ขอค่าตัวใหม่ ${hireBaht(r.booking.requested_fee)} (ตกลงไว้ ${hireBaht(r.fee)}) รอทีมตัดสิน`
                : `ยืนยันคิว ${r.name} แล้ว (ค่าตัว ${hireBaht(r.fee)})`)
            : action === 'unavailable'
                ? `${r.name} มาไม่ได้ — คืนที่ว่างให้ใบขอให้หา${txt(b.reason) ? ' (' + String(txt(b.reason)).slice(0, 300) + ')' : ''}`
                : action === 'fee-approve'
                    ? `ยอมรับค่าตัวใหม่ของ ${r.name} ${hireBaht(r.booking && r.booking.requested_fee)}`
                    : `ไม่ยอมรับค่าตัวใหม่ของ ${r.name}${txt(b.note) ? ' — ' + String(txt(b.note)).slice(0, 300) : ''}`;
        await record(req, id, 'update', summary);
        res.json({ status: 'success', data: acc.isOwner ? items : visibleItems(items, acc, key) });
    } catch (err) { next(err); }
});

// DELETE /api/projects/:id/hires/:key/candidates/:ckey — ถอนชื่อที่เสนอไว้ (ที่ถูกเลือกแล้วถอนไม่ได้)
router.delete('/:id/hires/:key/candidates/:ckey', async (req, res, next) => {
    try {
        const acc = await castingRow(req, req.params.id, req.params.key);
        if (!acc.ok) return res.status(acc.code).json({ status: 'error', message: acc.message });
        const cand = candsOf(acc.row).find(c => String(c.key) === String(req.params.ckey));
        if (!cand) return res.status(404).json({ status: 'error', message: 'ไม่พบชื่อที่เสนอนี้' });
        if ((cand.status || CAND_NEW) === CAND_PICKED) {
            return res.status(400).json({ status: 'error', message: 'คนที่เลือกแล้วถอนชื่อออกจากใบไม่ได้ — ให้ลบคนนั้นออกจากรายชื่อคนในงานแทน' });
        }
        // คนอื่นที่ไม่ใช่คนเสนอเองต้องมีสิทธิ์ในแคมเปญนี้ถึงจะถอนให้ได้
        if (String(cand.by_id) !== String(req.user.id) && !acc.isOwner) {
            return res.status(403).json({ status: 'error', message: 'ถอนได้เฉพาะชื่อที่ตัวเองเสนอ' });
        }
        let pickedMeanwhile = false;
        const items = await store.projects.patchHireItems(req.params.id, req.params.key, (row, list) => {
            const fresh = candsOf(row).find(c => String(c.key) === String(req.params.ckey));
            if (!fresh) return null;
            if ((fresh.status || CAND_NEW) === CAND_PICKED) { pickedMeanwhile = true; return null; }
            return list.map(it => (String(it.key) === String(req.params.key)
                ? { ...it, candidates: candsOf(it).filter(c => String(c.key) !== String(req.params.ckey)) }
                : it));
        });
        if (pickedMeanwhile) {
            return res.status(409).json({ status: 'error', message: 'คนนี้เพิ่งถูกเลือกไปแล้ว ถอนชื่อออกจากใบไม่ได้' });
        }
        if (!items) return res.status(404).json({ status: 'error', message: 'ไม่พบใบขอให้หานี้' });
        // เก็บกวาดไฟล์ของชื่อที่ถอนออก (ข้ามไฟล์ที่ยังมีแถวอื่นใช้อยู่)
        removeFileIfUnused(cand.image, items);
        removeFileIfUnused(cand.video, items);
        await record(req, req.params.id, 'update', `ถอนชื่อ ${cand.name} ออกจากใบขอให้หา`);
        res.json({ status: 'success', data: visibleItems(items, acc, req.params.key) });
    } catch (err) { next(err); }
});

// POST /api/projects/:id/hires/:key/candidates/:ckey/image — รูป / คอมการ์ดของคนที่เสนอ
router.post('/:id/hires/:key/candidates/:ckey/image', guardCandidateFile, (req, res, next) => {
    hireImage.single('file')(req, res, async (err) => {
        if (err) return res.status(400).json({ status: 'error', message: err.message });
        if (!req.file) return res.status(400).json({ status: 'error', message: 'ไม่พบไฟล์' });
        const dropUploaded = () => fs.unlink(path.join(UPLOAD_DIR, req.file.filename), () => {});
        try {
            const acc = await castingRow(req, req.params.id, req.params.key);
            if (!acc.ok) { dropUploaded(); return res.status(acc.code).json({ status: 'error', message: acc.message }); }
            const cand = candsOf(acc.row).find(c => String(c.key) === String(req.params.ckey));
            if (!cand) { dropUploaded(); return res.status(404).json({ status: 'error', message: 'ไม่พบชื่อที่เสนอนี้' }); }
            if (String(cand.by_id) !== String(req.user.id) && !acc.isOwner) {
                dropUploaded();
                return res.status(403).json({ status: 'error', message: 'แก้ไฟล์ได้เฉพาะชื่อที่ตัวเองเสนอ' });
            }
            const oldImage = cand.image;
            const meta = {
                filename: req.file.filename,
                original: Buffer.from(req.file.originalname, 'latin1').toString('utf8'),
                size: req.file.size,
                uploaded_at: new Date().toISOString()
            };
            const items = await store.projects.patchHireItems(req.params.id, req.params.key, (row, list) =>
                list.map(it => (String(it.key) === String(req.params.key)
                    ? { ...it, candidates: candsOf(it).map(c => (String(c.key) === String(req.params.ckey) ? { ...c, image: meta } : c)) }
                    : it)));
            if (!items) { dropUploaded(); return res.status(404).json({ status: 'error', message: 'ไม่พบใบขอให้หานี้' }); }
            removeFileIfUnused(oldImage, items);
            res.json({ status: 'success', data: visibleItems(items, acc, req.params.key) });
        } catch (e) { dropUploaded(); next(e); }
    });
});

// GET /api/projects/:id/hires/:key/candidates/:ckey/image — เปิดรูปของคนที่เสนอ
router.get('/:id/hires/:key/candidates/:ckey/image', async (req, res, next) => {
    try {
        const acc = await castingRowFiles(req, req.params.id, req.params.key);
        if (!acc.ok) return res.status(acc.code).json({ status: 'error', message: acc.message });
        const cand = candsOf(acc.row).find(c => String(c.key) === String(req.params.ckey));
        const meta = cand && cand.image;
        if (!meta) return res.status(404).json({ status: 'error', message: 'ยังไม่มีรูปของคนที่เสนอคนนี้' });
        const filePath = uploadPath(meta.filename);
        if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ status: 'error', message: 'ไฟล์หายไป' });
        res.sendFile(filePath);
    } catch (err) { next(err); }
});

// PUT /api/projects/:id/hires/:key/candidates/:ckey — แก้รายละเอียดของชื่อที่เสนอไว้
// แก้ได้ทั้งคนที่เสนอเอง และคนที่แก้แคมเปญนี้ได้ · ส่งมาเฉพาะคีย์ที่จะแก้ คีย์ที่ไม่ส่งคงค่าเดิม
router.put('/:id/hires/:key/candidates/:ckey', async (req, res, next) => {
    try {
        const acc = await castingRow(req, req.params.id, req.params.key);
        if (!acc.ok) return res.status(acc.code).json({ status: 'error', message: acc.message });
        const cand = candsOf(acc.row).find(c => String(c.key) === String(req.params.ckey));
        if (!cand) return res.status(404).json({ status: 'error', message: 'ไม่พบชื่อที่เสนอนี้' });
        if (String(cand.by_id) !== String(req.user.id) && !acc.isOwner) {
            return res.status(403).json({ status: 'error', message: 'แก้ได้เฉพาะชื่อที่ตัวเองเสนอ' });
        }
        const b = req.body || {};
        const keep = (key, fn) => (b[key] === undefined ? (cand[key] === undefined ? null : cand[key]) : fn(b[key]));
        const name = b.name === undefined ? cand.name : txt(b.name);
        if (!name) return res.status(400).json({ status: 'error', message: 'กรุณาระบุชื่อคนที่เสนอ' });

        const patch = {
            name,
            fee: b.fee === undefined ? cleanFee(cand.fee) : cleanFee(b.fee),
            contact: keep('contact', txt), agency: keep('agency', txt),
            link: keep('link', txt), note: keep('note', txt),
            image_link: keep('image_link', txt), video_link: keep('video_link', txt)
        };
        // กดเอาไฟล์ออก — ลบไฟล์ในโฟลเดอร์ตามด้วย (เฉพาะเมื่อไม่มีแถวอื่นใช้อยู่)
        const dropImage = b.clear_image === true ? cand.image : null;
        const dropVideo = b.clear_video === true ? cand.video : null;
        if (b.clear_image === true) patch.image = null;
        if (b.clear_video === true) patch.video = null;

        const items = await store.projects.patchHireItems(req.params.id, req.params.key, (row, list) =>
            list.map(it => (String(it.key) === String(req.params.key)
                ? { ...it, candidates: candsOf(it).map(c => (String(c.key) === String(req.params.ckey) ? { ...c, ...patch } : c)) }
                : it)));
        if (!items) return res.status(404).json({ status: 'error', message: 'ไม่พบใบขอให้หานี้' });
        removeFileIfUnused(dropImage, items);
        removeFileIfUnused(dropVideo, items);
        await record(req, req.params.id, 'update', `แก้ข้อมูลของ ${name} ในใบขอให้หา`);
        res.json({ status: 'success', data: visibleItems(items, acc, req.params.key) });
    } catch (err) { next(err); }
});

// POST /api/projects/:id/hires/:key/candidates/:ckey/video — คลิปแนะนำตัวของคนที่เสนอ
router.post('/:id/hires/:key/candidates/:ckey/video', guardCandidateFile, (req, res, next) => {
    hireVideo.single('file')(req, res, async (err) => {
        if (err) return res.status(400).json({ status: 'error', message: err.message });
        if (!req.file) return res.status(400).json({ status: 'error', message: 'ไม่พบไฟล์' });
        const dropUploaded = () => fs.unlink(path.join(UPLOAD_DIR, req.file.filename), () => {});
        try {
            const acc = await castingRow(req, req.params.id, req.params.key);
            if (!acc.ok) { dropUploaded(); return res.status(acc.code).json({ status: 'error', message: acc.message }); }
            const cand = candsOf(acc.row).find(c => String(c.key) === String(req.params.ckey));
            if (!cand) { dropUploaded(); return res.status(404).json({ status: 'error', message: 'ไม่พบชื่อที่เสนอนี้' }); }
            if (String(cand.by_id) !== String(req.user.id) && !acc.isOwner) {
                dropUploaded();
                return res.status(403).json({ status: 'error', message: 'แก้ไฟล์ได้เฉพาะชื่อที่ตัวเองเสนอ' });
            }
            const oldVideo = cand.video;
            const meta = {
                filename: req.file.filename,
                original: Buffer.from(req.file.originalname, 'latin1').toString('utf8'),
                size: req.file.size,
                uploaded_at: new Date().toISOString()
            };
            const items = await store.projects.patchHireItems(req.params.id, req.params.key, (row, list) =>
                list.map(it => (String(it.key) === String(req.params.key)
                    ? { ...it, candidates: candsOf(it).map(c => (String(c.key) === String(req.params.ckey) ? { ...c, video: meta } : c)) }
                    : it)));
            if (!items) { dropUploaded(); return res.status(404).json({ status: 'error', message: 'ไม่พบใบขอให้หานี้' }); }
            removeFileIfUnused(oldVideo, items);
            res.json({ status: 'success', data: visibleItems(items, acc, req.params.key) });
        } catch (e) { dropUploaded(); next(e); }
    });
});

// GET /api/projects/:id/hires/:key/candidates/:ckey/video — เปิดคลิปแนะนำตัว (sendFile รองรับการกรอคลิปให้เอง)
router.get('/:id/hires/:key/candidates/:ckey/video', async (req, res, next) => {
    try {
        const acc = await castingRowFiles(req, req.params.id, req.params.key);
        if (!acc.ok) return res.status(acc.code).json({ status: 'error', message: acc.message });
        const cand = candsOf(acc.row).find(c => String(c.key) === String(req.params.ckey));
        const meta = cand && cand.video;
        if (!meta) return res.status(404).json({ status: 'error', message: 'ยังไม่มีคลิปของคนที่เสนอคนนี้' });
        const filePath = uploadPath(meta.filename);
        if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ status: 'error', message: 'ไฟล์หายไป' });
        res.sendFile(filePath);
    } catch (err) { next(err); }
});



// POST /api/projects/:id/product-brief/:code/file — อัปโหลดไฟล์บรีฟของสินค้าหนึ่งตัว
router.post('/:id/product-brief/:code/file', guardEdit, (req, res, next) => {
    briefUpload.single('file')(req, res, async (err) => {
        if (err) return res.status(400).json({ status: 'error', message: err.message });
        if (!req.file) return res.status(400).json({ status: 'error', message: 'ไม่พบไฟล์' });
        try {
            const check = await canEditProject(req, req.params.id);
            if (!check.ok) { fs.unlink(path.join(UPLOAD_DIR, req.file.filename), () => {}); return res.status(check.code).json({ status: 'error', message: check.message }); }
            const meta = { filename: req.file.filename, original: Buffer.from(req.file.originalname, 'latin1').toString('utf8'), size: req.file.size, uploaded_at: new Date().toISOString() };
            const data = await store.projects.setProductBriefFile(req.params.id, req.params.code, meta);
            await record(req, req.params.id, 'brief', `อัปโหลดบรีฟสินค้า ${req.params.code}`);
            res.json({ status: 'success', data });
        } catch (e) { next(e); }
    });
});

// GET /api/projects/:id/product-brief/:code/file — เปิดไฟล์บรีฟสินค้า (ฝั่งทีม)
router.get('/:id/product-brief/:code/file', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const project = await store.projects.findByIdFull(req.params.id);
        const meta = project && project.product_briefs && project.product_briefs[req.params.code] && project.product_briefs[req.params.code].file;
        if (!meta) return res.status(404).json({ status: 'error', message: 'ไม่พบไฟล์บรีฟ' });
        const filePath = uploadPath(meta.filename);
        if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ status: 'error', message: 'ไฟล์หายไป' });
        res.sendFile(filePath);
    } catch (err) { next(err); }
});

// POST /api/projects/:id/platform-brief/:platform/file — อัปโหลดไฟล์บรีฟหลักของ Platform
router.post('/:id/platform-brief/:platform/file', guardEdit, (req, res, next) => {
    briefUpload.single('file')(req, res, async (err) => {
        if (err) return res.status(400).json({ status: 'error', message: err.message });
        if (!req.file) return res.status(400).json({ status: 'error', message: 'ไม่พบไฟล์' });
        try {
            const check = await canEditProject(req, req.params.id);
            if (!check.ok) { fs.unlink(path.join(UPLOAD_DIR, req.file.filename), () => {}); return res.status(check.code).json({ status: 'error', message: check.message }); }
            const meta = { filename: req.file.filename, original: Buffer.from(req.file.originalname, 'latin1').toString('utf8'), size: req.file.size, uploaded_at: new Date().toISOString() };
            const data = await store.projects.setPlatformBriefFile(req.params.id, req.params.platform, meta);
            await record(req, req.params.id, 'brief', `อัปโหลดบรีฟ Platform ${req.params.platform}`);
            res.json({ status: 'success', data });
        } catch (e) { next(e); }
    });
});

// GET /api/projects/:id/platform-brief/:platform/file — เปิดไฟล์บรีฟ Platform (ฝั่งทีม)
router.get('/:id/platform-brief/:platform/file', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const project = await store.projects.findByIdFull(req.params.id);
        const meta = project && project.platform_briefs && project.platform_briefs[req.params.platform] && project.platform_briefs[req.params.platform].file;
        if (!meta) return res.status(404).json({ status: 'error', message: 'ไม่พบไฟล์บรีฟ' });
        const filePath = uploadPath(meta.filename);
        if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ status: 'error', message: 'ไฟล์หายไป' });
        res.sendFile(filePath);
    } catch (err) { next(err); }
});

// ---------- Agency Submissions (คัดเลือก KOL จากเอเจนซี่) ----------
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

// รหัสชั่วคราวสำหรับบัญชีเอเจนซี่ที่เพิ่งสร้าง — ตัดตัวที่อ่านสับสนออก (0/O, 1/l/I)
// เพราะรหัสนี้ต้องก๊อปไปส่งทางแชท/ไลน์ แล้วเอเจนซี่พิมพ์เอง
function tempPassword() {
    const LOW = 'abcdefghijkmnopqrstuvwxyz';
    const UP  = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const NUM = '23456789';
    const SYM = '!@#$%&';
    const pick = set => set[crypto.randomInt(set.length)];
    // การันตีว่ามีครบทุกประเภทอย่างน้อยอย่างละตัว แล้วสลับตำแหน่ง
    const chars = [pick(LOW), pick(UP), pick(NUM), pick(SYM)];
    const all = LOW + UP + NUM + SYM;
    while (chars.length < 12) chars.push(pick(all));
    for (let i = chars.length - 1; i > 0; i--) {
        const j = crypto.randomInt(i + 1);
        [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join('');
}
const { allowedBrands, seesAllBrands, canSeeBrand, isReviewerTeam } = require('../data/roles');

// POST /api/projects/:id/share — สร้าง/ดึงลิงก์แชร์ให้ Agency (ลิงก์รวมเดิม)
router.post('/:id/share', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        // KOL รายคนไม่มีลิงก์ให้เอเจนซี่ (ลิงก์แชร์แบบเก่าจะให้เอเจนซี่เพิ่มคนเข้ารายการได้)
        if (isSoloProject(check.project)) return res.status(400).json({ status: 'error', message: SOLO_ONLY_MSG });
        const token = await store.projects.setShareToken(req.params.id, crypto.randomBytes(9).toString('hex'));
        res.json({ status: 'success', token });
    } catch (err) { next(err); }
});

// ===== ลิงก์เอเจนซี่แบบแยกต่อเจ้า (แต่ละเจ้าเห็นเฉพาะ KOL ของตัวเอง) =====
// GET /api/projects/:id/agency-links — รายการลิงก์เอเจนซี่ทั้งหมด
router.get('/:id/agency-links', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        res.json({ status: 'success', data: await store.projects.listAgencyLinks(req.params.id) });
    } catch (err) { next(err); }
});

// แคมเปญที่ตั้งกลุ่มไว้แล้ว ลิงก์ต้องระบุกลุ่มเสมอ — ไม่งั้นเอเจนซี่จะเห็นทุกกลุ่มแบบเงียบ ๆ
// (แคมเปญที่ยังไม่ได้ตั้งกลุ่มยังออกลิงก์ได้ตามเดิม)
async function requireGroups(projectId, groups) {
    const proj = await store.projects.findByIdFull(projectId);
    const has = (proj && proj.ad_groups || []).length > 0;
    if (!has) return null;
    const picked = Array.isArray(groups) ? groups.filter(Boolean) : [];
    if (!picked.length) return 'กรุณาเลือกกลุ่มที่เอเจนซี่เจ้านี้รับผิดชอบอย่างน้อย 1 กลุ่ม';
    const keys = new Set(proj.ad_groups.map(g => g.key));
    if (picked.some(k => !keys.has(k))) return 'มีกลุ่มที่ไม่ได้อยู่ในแคมเปญนี้';
    return null;
}

// Platform ต่อกลุ่มของลิงก์ (30 พ.ย. 2026) — ตรวจกับกลุ่มที่ลิงก์เลือก (กลุ่มที่ไม่ได้เลือกตัดทิ้ง · Platform ที่กลุ่มไม่มี = 400)
// คืน { value } (undefined = ไม่ได้ส่งมา ไม่แตะของเดิม) หรือ { error }
async function checkGroupPlatforms(projectId, raw, groupKeys) {
    if (raw === undefined) return { value: undefined };
    const proj = await store.projects.findByIdFull(projectId);
    return checkLinkGroupPlatforms(raw, groupKeys, (proj && proj.ad_groups) || []);
}
// ฐานยังไม่ได้เพิ่มคอลัมน์ group_platforms (ยังไม่ setup-db) แต่มีคนตั้ง Platform ต่อกลุ่ม
const groupPlatformsNotReady = (err, res) => err && err.code === 'GROUP_PLATFORMS_COLUMN_MISSING'
    ? (res.status(409).json({ status: 'error', code: err.code, message: err.message }), true) : false;

// POST /api/projects/:id/agency-links — สร้างลิงก์ให้เอเจนซี่เจ้าใหม่
// body: agency_user_id = ผูกกับบัญชีเอเจนซี่ที่มีอยู่ · new_agency_username = สร้างบัญชีใหม่ (admin เท่านั้น)
router.post('/:id/agency-links', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        // KOL รายคนยังไม่มีลิงก์ให้ Agency (ช่วงต่อไปถ้าผู้ใช้ต้องการ)
        if (isSoloProject(check.project)) return res.status(400).json({ status: 'error', message: SOLO_ONLY_MSG });
        const { name, products, platforms, kol_count, groups, agency_user_id, new_agency_username } = req.body;
        const gErr = await requireGroups(req.params.id, groups);
        if (gErr) return res.status(400).json({ status: 'error', message: gErr });
        const gp = await checkGroupPlatforms(req.params.id, req.body.group_platforms, Array.isArray(groups) ? groups : []);
        if (gp.error) return res.status(400).json({ status: 'error', message: gp.error });

        // --- ตรวจให้ครบก่อนสร้างลิงก์ ไม่งั้นพลาดตรงบัญชีแล้วจะเหลือลิงก์ค้างที่ไม่มีใครเข้าได้ ---
        let account = null;                       // บัญชีเดิมที่จะผูกลิงก์ให้
        let newName = null;                       // ชื่อบัญชีใหม่ที่จะสร้าง
        if (new_agency_username) {
            // ออกรหัสผ่าน = ให้สิทธิ์เข้าถึงข้อมูลแคมเปญ จำกัดไว้ที่ admin เท่านั้น
            if ((req.account || req.user).role !== 'admin') {
                return res.status(403).json({ status: 'error', message: 'เฉพาะผู้ดูแลระบบเท่านั้นที่สร้างบัญชีเอเจนซี่ได้' });
            }
            newName = String(new_agency_username).trim();
            if (!newName) return res.status(400).json({ status: 'error', message: 'กรุณาระบุชื่อบัญชีเอเจนซี่' });
            if (await store.users.findByUsername(newName)) {
                return res.status(409).json({ status: 'error', message: 'มีบัญชีชื่อนี้อยู่แล้ว — เลือกจากรายการแทน' });
            }
        } else if (agency_user_id) {
            account = await store.users.findById(agency_user_id);
            if (!account || account.role !== 'agency') {
                return res.status(404).json({ status: 'error', message: 'ไม่พบบัญชีเอเจนซี่ที่เลือก' });
            }
        }

        const linkName = newName || (account && account.username) || name;
        const link = await store.projects.addAgencyLink(req.params.id, linkName, crypto.randomBytes(9).toString('hex'), { products, platforms, kol_count, groups, group_platforms: gp.value });
        if (!link) return res.status(404).json({ status: 'error', message: 'ไม่พบ Project' });

        // --- ผูกลิงก์เข้าบัญชี เพื่อไม่ต้องไปติ๊กเองที่หน้าผู้ใช้งาน ---
        let temp_password = null;
        let agency_account = null;
        if (newName) {
            temp_password = tempPassword();
            agency_account = await store.users.create({
                username: newName,
                password_hash: await bcrypt.hash(temp_password, 10),
                role: 'agency', brands: [], agency_tokens: [link.token], status: 'active'
            });
            await record(req, req.params.id, 'agency_link', 'สร้างบัญชีเอเจนซี่: ' + newName);
        } else if (account) {
            await store.users.bindAgencyToken(account.id, link.token);
            agency_account = { id: account.id, username: account.username };
        }

        await record(req, req.params.id, 'agency_link', 'สร้างลิงก์เอเจนซี่: ' + link.name);
        res.status(201).json({ status: 'success', data: { ...link, agency_account, temp_password } });
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ status: 'error', message: err.message });
        if (groupPlatformsNotReady(err, res)) return;
        next(err);
    }
});

// PUT /api/projects/:id/agency-links/:token — แก้ขอบเขตงาน + เปลี่ยนบัญชีที่ผูกไว้
router.put('/:id/agency-links/:token', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const { name, products, platforms, kol_count, groups, agency_user_id } = req.body;
        if (groups !== undefined) {
            const gErr = await requireGroups(req.params.id, groups);
            if (gErr) return res.status(400).json({ status: 'error', message: gErr });
        }
        // Platform ต่อกลุ่ม — ตรวจก่อนเปลี่ยนบัญชีที่ผูก (พลาดตรงนี้ต้องไม่มีอะไรเปลี่ยนไปครึ่งทาง)
        let gp = { value: undefined };
        if (req.body.group_platforms !== undefined) {
            let keys = Array.isArray(groups) ? groups : null;
            if (!keys) {
                const cur = (await store.projects.listAgencyLinks(req.params.id)).find(l => l.token === req.params.token);
                if (!cur) return res.status(404).json({ status: 'error', message: 'ไม่พบลิงก์นี้' });
                keys = cur.groups || [];
            }
            gp = await checkGroupPlatforms(req.params.id, req.body.group_platforms, keys);
            if (gp.error) return res.status(400).json({ status: 'error', message: gp.error });
        }

        // บัญชีที่จะผูก: ตรวจก่อน แต่เปลี่ยนจริงหลังบันทึกลิงก์สำเร็จ (30 พ.ย. 2026 ผลรีวิว)
        // เดิมผูกก่อนแล้วค่อยบันทึก — บันทึกพลาด (409 / 404) = บัญชีเปลี่ยนไปแล้วทั้งที่ผู้ใช้เห็นว่าไม่สำเร็จ
        let bindTo;   // undefined = ไม่แตะ · null = ถอดบัญชีออก · id = ผูกบัญชีนี้
        if (agency_user_id !== undefined) {
            if (agency_user_id) {
                const acc = await store.users.findById(agency_user_id);
                if (!acc || acc.role !== 'agency') {
                    return res.status(404).json({ status: 'error', message: 'ไม่พบบัญชีเอเจนซี่ที่เลือก' });
                }
                bindTo = acc.id;
            } else bindTo = null;
        }

        const link = await store.projects.updateAgencyLink(req.params.id, req.params.token, { name, products, platforms, kol_count, groups, group_platforms: gp.value });
        if (!link) return res.status(404).json({ status: 'error', message: 'ไม่พบลิงก์นี้' });
        // เปลี่ยนบัญชีที่ผูก: ถอนของเดิมออกก่อนแล้วค่อยผูกใหม่ ไม่งั้นเจ้าเก่ายังเข้าได้อยู่
        if (bindTo !== undefined) {
            await store.users.unbindAgencyToken(req.params.token);
            if (bindTo) await store.users.bindAgencyToken(bindTo, req.params.token);
        }
        await record(req, req.params.id, 'agency_link', 'แก้ไขลิงก์เอเจนซี่: ' + link.name);
        res.json({ status: 'success', data: link });
    } catch (err) {
        if (groupPlatformsNotReady(err, res)) return;
        next(err);
    }
});

// DELETE /api/projects/:id/agency-links/:token — ลบลิงก์เอเจนซี่
router.delete('/:id/agency-links/:token', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        // ลบลิงก์แล้วรายชื่อที่ส่งผ่านลิงก์นั้นต้องหายตามไปด้วย ไม่งั้นจะกลายเป็น
        // รายชื่อกำพร้า — หายจากหน้าแคมเปญ แต่ยังไปโผล่ใน Dashboard/Report
        const removed = await store.submissions.removeByAgencyToken(req.params.token, req.params.id);
        const ok = await store.projects.removeAgencyLink(req.params.id, req.params.token);
        // ถอนลิงก์ออกจากบัญชีเอเจนซี่ด้วย ไม่งั้นบัญชีจะเหลือ token ตายค้างอยู่
        if (ok) await store.users.unbindAgencyToken(req.params.token);
        if (ok) await record(req, req.params.id, 'remove_agency_link', `ลบลิงก์เอเจนซี่ (รายชื่อที่ส่งผ่านลิงก์นี้ถูกลบ ${removed} คน)`);
        res.json({ status: ok ? 'success' : 'error', data: { removed_submissions: removed } });
    } catch (err) { next(err); }
});

// POST /api/projects/:id/submissions — ทีมเพิ่ม KOL เข้าลิสต์เอง
router.post('/:id/submissions', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        if (isSoloProject(check.project)) return res.status(400).json({ status: 'error', message: SOLO_ONLY_MSG });
        // tier: แถวกรอกในกล่อง (TeamAddRows 6 ต.ค. 2026) ส่งมา · หน้าต่างเดิมไม่ส่ง = ว่างตามเดิม
        const { platform, product, agency, budget, link_account, followers, group_key, content_type, tier } = req.body;
        // TikTok / Instagram / Lemon8: ชื่อ Account = @ชื่อ ในลิงก์เสมอ (ไม่สนชื่อที่ส่งมา · ลิงก์ต้องอ่านชื่อได้) · Facebook = ชื่อที่พิมพ์มา (8 ธ.ค. 2026)
        const named = entryAccountName(platform, req.body.account_name, link_account);
        if (!named.error && !named.name) return res.status(400).json({ status: 'error', message: 'กรุณาระบุชื่อ Account' });
        if (isMixedTier(tier)) return mixedTierError(res);   // "คละ Tier" เป็นค่าของกลุ่ม ไม่ใช่ Tier ของคน (data/tiers.js)
        if (named.error) return res.status(400).json({ status: 'error', message: named.error });
        const account_name = named.name;
        const proj = await store.projects.findByIdFull(req.params.id);
        const grp = ((proj && proj.ad_groups) || []).find(g => g.key === group_key);
        const rows = await store.submissions.addPerson({
            project_id: req.params.id, account_name,
            platform: platform || null, product: product || null, agency: agency || null,
            budget: Number(budget) || 0, link_account: link_account || null, followers: Number(followers) || 0,
            tier: typeof tier === 'string' && tier.trim() ? tier.trim().slice(0, 60) : null,
            group_key: group_key || null,  // กลุ่มโฆษณาที่สังกัด — พา Target/Photo-VDO/Content Format มาด้วย
            content_type: content_type || null   // 1 Platform อาจมีหลาย Content Type ในกลุ่มเดียว ต้องระบุว่าคนนี้ทำอันไหน
            // Content ต่อคนตั้งแยกต่อ Platform ได้ จึงต้องอ่านตาม Platform ของคนนี้
        }, store.resolveGroupClips(grp, platform || null));
        const data = rows[0];
        await record(req, req.params.id, 'add_kol', `เพิ่ม KOL: ${account_name}` + (rows.length > 1 ? ` (${rows.length} คลิป)` : ''));
        res.status(201).json({ status: 'success', data, data_all: rows });
    } catch (err) { next(err); }
});

// GET /api/projects/:id/submissions — รายชื่อที่ Agency ส่งเข้ามา (ฝั่งทีม)
// ---------- คนตรวจคลิป (27 ต.ค. 2026 — หน้า "งานของฉัน" · server/src/data/reviewers.js) ----------
// เลือกได้เฉพาะคนในทีม (ใช้งานอยู่ ไม่ใช่เอเจนซี่) ที่เห็นแบรนด์ของแคมเปญนี้ · ตั้ง 3 ชั้น: ทั้งแคมเปญ → รายกลุ่ม → รายคลิป
// pick = เลือกเป็นคนตรวจได้ (เฉพาะทีม Reviewer · ผู้ใช้สั่ง 28 ต.ค. 2026) · คนทีมอื่นส่งชื่อไปด้วย (pick: false)
// ไว้โชว์ชื่อคนที่เคยตั้งไว้ก่อนหน้า ไม่ให้กลายเป็น "ผู้ใช้ #id"
async function reviewerPool(brand) {
    const all = await store.users.listWithTeam();
    return all
        .filter(u => u.is_active !== false && (u.status || 'active') === 'active' && u.role !== 'agency' && canSeeBrand(u, brand))
        .map(u => ({ id: u.id, name: u.nickname || u.full_name || u.username, pick: isReviewerTeam(u) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'th'));
}
// ค่าที่ส่งมา → id ของคนที่เลือกเป็นคนตรวจได้ (pick) · null / '' = ล้าง · ค่าอื่น = undefined (ไม่ถูกต้อง)
const pickReviewer = (v, pool) => {
    if (v === null || v === '' || v === undefined) return null;
    const hit = pool.find(u => u.pick && String(u.id) === String(v));
    return hit ? hit.id : undefined;
};
const PICK_ERR = 'เลือกคนตรวจไม่ได้ — ต้องเป็นคนในทีม Reviewer ที่เห็นแบรนด์นี้';
const reviewerName = (id, pool) => (id ? (pool.find(u => u.id === id) || {}).name || `#${id}` : 'ยังไม่มีคนตรวจ');

// GET /api/projects/:id/reviewer-options — รายชื่อคนที่เลือกเป็นคนตรวจของแคมเปญนี้ได้
router.get('/:id/reviewer-options', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        res.json({ status: 'success', data: await reviewerPool(check.project.brand) });
    } catch (err) { next(err); }
});

// PUT /api/projects/:id/review-assign { default?, groups?: { <group_key>: id | null } } — คนตรวจทั้งแคมเปญ / รายกลุ่ม
router.put('/:id/review-assign', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const pool = await reviewerPool(check.project.brand);
        const patch = {};
        const notes = [];
        if (req.body.default !== undefined) {
            const id = pickReviewer(req.body.default, pool);
            if (id === undefined) return res.status(400).json({ status: 'error', message: PICK_ERR });
            patch.default = id;
            notes.push(`ทั้งแคมเปญ = ${reviewerName(id, pool)}`);
        }
        if (req.body.groups !== undefined) {
            if (!req.body.groups || typeof req.body.groups !== 'object' || Array.isArray(req.body.groups)) {
                return res.status(400).json({ status: 'error', message: 'ข้อมูลกลุ่มไม่ถูกต้อง' });
            }
            const groups = check.project.ad_groups || [];
            patch.groups = {};
            for (const [key, v] of Object.entries(req.body.groups)) {
                const gi = groups.findIndex(g => g && g.key === key);
                if (gi < 0) return res.status(400).json({ status: 'error', message: 'ไม่พบกลุ่มนี้ในแคมเปญ — รีเฟรชหน้าแล้วลองใหม่' });
                const id = pickReviewer(v, pool);
                if (id === undefined) return res.status(400).json({ status: 'error', message: PICK_ERR });
                patch.groups[key] = id;
                notes.push(`กลุ่มที่ ${gi + 1} = ${id ? reviewerName(id, pool) : 'ตามแคมเปญ'}`);
            }
        }
        if (!notes.length) return res.status(400).json({ status: 'error', message: 'ไม่มีค่าที่จะบันทึก' });
        const data = await store.projects.setReviewAssign(req.params.id, patch);
        if (!data) return res.status(404).json({ status: 'error', message: 'ไม่พบ Project' });
        await record(req, req.params.id, 'assign_reviewer', `ตั้งคนตรวจคลิป: ${notes.join(' · ')}`, check.project.name, check.project.team_id);
        res.json({ status: 'success', data });
    } catch (err) { next(err); }
});

// PUT /api/projects/:id/clip-reviewer { sub_ids: [...], reviewer_id: id | null } — คนตรวจเฉพาะคลิป (null = กลับไปตามกลุ่ม / แคมเปญ)
router.put('/:id/clip-reviewer', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const pool = await reviewerPool(check.project.brand);
        const id = pickReviewer(req.body.reviewer_id, pool);
        if (id === undefined) return res.status(400).json({ status: 'error', message: PICK_ERR });
        const rows = await store.submissions.setReviewer(req.params.id, req.body.sub_ids, id);
        const names = [...new Set(rows.map(r => r.account_name).filter(Boolean))].join(', ');
        await record(req, req.params.id, 'assign_reviewer',
            `ตั้งคนตรวจคลิป: ${names || rows.length + ' คลิป'} = ${id ? reviewerName(id, pool) : 'ตามกลุ่ม / แคมเปญ'}`, check.project.name, check.project.team_id);
        res.json({ status: 'success', data: rows.map(r => ({ id: r.id, reviewer_id: r.reviewer_id })) });
    } catch (err) { next(err); }
});

router.get('/:id/submissions', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const data = await store.submissions.listByProject(req.params.id);
        res.json({ status: 'success', data });
    } catch (err) { next(err); }
});

// PUT /api/projects/:id/submissions/:subId — คัดเลือก/ไม่เลือก (confirmed | rejected | submitted)
// PUT /api/projects/:id/submissions/:subId/person-status { status, from_status }
// เลือก / ไม่เลือก / คืนสถานะ "ทั้งคน" ทีเดียว (ผู้ใช้สั่ง 27 ต.ค. 2026) — ทุกคลิปของคนนี้ที่ยังอยู่สถานะ from_status (ที่หน้าเว็บเห็น)
// คนทำ 10 คลิป = แถวคลิปมีครบ 10 แถวตามที่แคมเปญกำหนดตั้งแต่เพิ่มคน · ลงประวัติครั้งเดียวพร้อมจำนวนคลิป
const PERSON_STATUSES = ['confirmed', 'rejected', 'submitted'];
router.put('/:id/submissions/:subId/person-status', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const { status, from_status: from } = req.body || {};
        if (!PERSON_STATUSES.includes(status) || !PERSON_STATUSES.includes(from) || status === from) {
            return res.status(400).json({ status: 'error', message: 'สถานะไม่ถูกต้อง' });
        }
        if (isSoloProject(check.project)) return res.status(400).json({ status: 'error', message: SOLO_ONLY_MSG });
        const user = await store.users.findById(req.user.id);
        const byName = displayName(user);
        const rows = await store.submissions.setPersonStatus(req.params.subId, req.params.id, status, from, byName, { actor: 'team' });
        if (!rows) return res.status(404).json({ status: 'error', message: 'ไม่พบรายการ' });
        const label = status === 'confirmed' ? 'คัดเลือก KOL' : status === 'rejected' ? 'ไม่เลือก KOL' : 'รีเซ็ตสถานะ KOL';
        await record(req, req.params.id, 'select_kol', `${label}: ${rows[0].account_name}${rows.length > 1 ? ` (${rows.length} คลิป)` : ''}`,
            check.project.name, check.project.team_id);
        res.json({ status: 'success', data: rows });
    } catch (err) { next(err); }
});

// PUT /api/projects/:id/submissions/:subId/person — ทีมแก้ข้อมูลของ Account (ผู้ใช้สั่ง 16 พ.ย. 2026 — ปุ่มแก้ไขในตารางรายชื่อ)
// ช่อง "ตัวคน" ชุดเดียวกับฟอร์มแก้ไขฝั่งเอเจนซี่ · แก้ทีเดียวครบทุกคลิปของคนนี้ (updatePerson) · ไม่ส่งมา = ไม่แตะ
// ค่าตัวไม่รับที่เส้นนี้ (PUT /:id/fees ที่เดียว) · KOL รายคนแก้ที่หน้าของ KOL คนนั้น
// cart = ตะกร้ารายคน (16 พ.ย. 2026 · TikTok) true / false · null = ตามกลุ่ม
const PERSON_EDIT_FIELDS = ['account_name', 'followers', 'platform', 'content_type', 'tier', 'product', 'agency', 'link_account', 'cart'];
const PERSON_EDIT_LABEL = { account_name: 'ชื่อ', followers: 'ยอดฟอล', platform: 'Platform', content_type: 'Content Type', tier: 'Tier', product: 'Product', agency: 'KOL Contact', link_account: 'Link Account', cart: 'ตะกร้า' };
const CART_SHOW = v => (v === true ? 'ติดตะกร้า' : v === false ? 'ไม่ติดตะกร้า' : 'ตามกลุ่ม');
router.put('/:id/submissions/:subId/person', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        if (isSoloProject(check.project)) return res.status(400).json({ status: 'error', message: SOLO_ONLY_MSG });
        const body = req.body || {};
        if (!PERSON_EDIT_FIELDS.some(f => body[f] !== undefined)) return res.status(400).json({ status: 'error', message: 'ไม่มีข้อมูลให้แก้' });
        const text = (v, max) => (v === undefined ? undefined : ((v != null && String(v).trim()) ? String(v).trim().slice(0, max) : null));
        const fields = {
            account_name: text(body.account_name, 200),
            followers: body.followers === undefined ? undefined : Number(body.followers),
            platform: text(body.platform, 40),
            content_type: text(body.content_type, 80),
            tier: text(body.tier, 60),
            product: text(body.product, 1000),
            agency: text(body.agency, 200),
            link_account: text(body.link_account, 1000),
            cart: body.cart
        };
        if (fields.cart !== undefined && fields.cart !== null && typeof fields.cart !== 'boolean') {
            return res.status(400).json({ status: 'error', message: 'ค่าตะกร้าไม่ถูกต้อง' });
        }
        if (body.account_name !== undefined && !fields.account_name) return res.status(400).json({ status: 'error', message: 'กรุณาระบุชื่อ Account' });
        if (fields.followers !== undefined && !(Number.isFinite(fields.followers) && fields.followers >= 0)) {
            return res.status(400).json({ status: 'error', message: 'ยอดฟอลต้องเป็นตัวเลข 0 ขึ้นไป' });
        }
        if (fields.followers !== undefined) fields.followers = Math.round(fields.followers);
        if (body.platform !== undefined && !fields.platform) return res.status(400).json({ status: 'error', message: 'กรุณาเลือก Platform' });
        if (isMixedTier(fields.tier)) return mixedTierError(res);   // "คละ Tier" เป็นค่าของกลุ่ม ไม่ใช่ Tier ของคน
        if (fields.link_account && !/^https?:\/\//i.test(fields.link_account)) {
            return res.status(400).json({ status: 'error', message: 'Link Account ต้องขึ้นต้นด้วย http:// หรือ https://' });
        }
        // คนนี้ทั้งคน (ทุกคลิป) ต้องอยู่ในแคมเปญนี้
        const all = await store.submissions.listByProject(req.params.id);
        const target = all.find(s => Number(s.id) === Number(req.params.subId));
        if (!target) return res.status(404).json({ status: 'error', message: 'ไม่พบรายการ' });
        const sibs = target.person_key ? all.filter(s => s.person_key === target.person_key) : [target];
        // ตะกร้ารายคนต้องมีคอลัมน์ในฐานก่อน (setup-db) — ไม่งั้นบันทึกแล้วค่าหายเงียบ ๆ
        if (fields.cart !== undefined && !('cart' in target)) {
            return res.status(409).json({ status: 'error', message: 'ระบบยังไม่พร้อมเก็บตะกร้ารายคน (รอเพิ่มช่องในฐานข้อมูล) — แก้ช่องอื่นได้ตามปกติ' });
        }
        // ตะกร้ามีเฉพาะ TikTok — Platform สุดท้ายไม่ใช่ TikTok = ล้างค่ารายคน (ไม่ค้างไว้ไปโผล่ตอนย้ายกลับ)
        const finalPlat = fields.platform || target.platform || null;
        if (!CART_PLATFORMS.includes(finalPlat)) {
            if (fields.cart === true || fields.cart === false) return res.status(400).json({ status: 'error', message: 'ตะกร้าตั้งได้เฉพาะ TikTok' });
            if ('cart' in target && sibs.some(s => s.cart !== null && s.cart !== undefined)) fields.cart = null;
        }
        // เปลี่ยน Platform = ย้ายไปกล่องอื่น — กันข้อมูลเพี้ยน 3 ทาง
        if (fields.platform && fields.platform !== (target.platform || null)) {
            const grp = ((check.project.ad_groups || [])).find(g => g.key === target.group_key) || null;
            const plats = grp ? linkGroupPlatforms(grp) : [];
            if (plats.length && !plats.includes(fields.platform)) {
                return res.status(400).json({ status: 'error', message: `กลุ่มนี้ไม่มี ${fields.platform} — เลือกได้: ${plats.join(', ')}` });
            }
            // ลงโพสต์ / ยิงแอดแล้ว = ยอด PFM และหน้า Ads ผูกกับ Platform เดิมแล้ว
            if (sibs.some(s => s.ad_status === 'ยิงแล้ว' || s.post_url || s.id_post)) {
                return res.status(400).json({ status: 'error', message: 'เปลี่ยน Platform ไม่ได้ — คลิปของคนนี้ลงโพสต์หรือยิงแอดแล้ว' });
            }
            // จำนวนคลิปต่อคนตั้งแยกต่อ Platform — ไม่เท่ากัน = ต้องลบแล้วเพิ่มใหม่ในกล่องนั้น (ระบบสร้างคลิปให้ครบ)
            const need = grp ? Math.max(1, store.resolveGroupClips(grp, fields.platform).length) : sibs.length;
            if (need !== sibs.length) {
                return res.status(400).json({ status: 'error', message: `เปลี่ยน Platform ไม่ได้ — ${fields.platform} ในกลุ่มนี้ตั้งไว้ ${need} คลิป แต่คนนี้มี ${sibs.length} คลิป · ลบแล้วเพิ่มใหม่ในกล่อง ${fields.platform} แทน` });
            }
        }
        const user = await store.users.findById(req.user.id);
        const byName = displayName(user);
        const clean = {};
        PERSON_EDIT_FIELDS.forEach(f => { if (fields[f] !== undefined) clean[f] = fields[f]; });
        // ย้าย Platform = ชื่อคลิปต้องเป็นของ Platform ใหม่ (ตั้งแยกต่อ Platform ในกลุ่ม) — กติกาเดียวกับตอนเพิ่มคน (addPerson)
        // ไม่งั้น On Process / My Work / หน้าเอเจนซี่ยังขึ้นชื่องานของ Platform เดิม · จำนวนคลิปตรวจแล้วข้างบนว่าเท่ากัน
        let perRow = null;
        const movedGrp = clean.platform && clean.platform !== (target.platform || null)
            ? ((check.project.ad_groups || []).find(g => g.key === target.group_key) || null) : null;
        if (movedGrp) {
            const names = store.resolveGroupClips(movedGrp, clean.platform);
            perRow = {};
            sibs.forEach(s => {
                const no = Number(s.clip_no) || 1;
                perRow[s.id] = { clip_name: names.length < 2 ? (names[0] || null) : (names[no - 1] || null) };
            });
        }
        const data = await store.submissions.updatePerson(req.params.subId, req.params.id, clean, byName, perRow ? { actor: 'team', perRow } : { actor: 'team' });
        if (!data) return res.status(404).json({ status: 'error', message: 'ไม่พบรายการ' });
        // ลงประวัติเฉพาะช่องที่เปลี่ยนจริง (เดิม → ใหม่)
        const show = v => (v === null || v === undefined || v === '' ? '—' : String(v));
        const shown = (f, v) => (f === 'cart' ? CART_SHOW(v) : show(v));
        const diffs = PERSON_EDIT_FIELDS.filter(f => clean[f] !== undefined && shown(f, clean[f]) !== shown(f, target[f]))
            .map(f => `${PERSON_EDIT_LABEL[f]} ${shown(f, target[f])} → ${shown(f, clean[f])}`);
        if (diffs.length) {
            await record(req, req.params.id, 'update_kol', `แก้ข้อมูล KOL: ${target.account_name}${sibs.length > 1 ? ` (${sibs.length} คลิป)` : ''} · ${diffs.join(' · ')}`,
                check.project.name, check.project.team_id);
        }
        const rows = (await store.submissions.listByProject(req.params.id)).filter(s => sibs.some(x => x.id === s.id));
        res.json({ status: 'success', data: rows });
    } catch (err) { next(err); }
});

router.put('/:id/submissions/:subId', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const {
            status, gencode, approved, draft_status,
            draft_link, draft_link2, draft_link3, draft_link4, draft_link5,
            feedback, feedback2, feedback3, feedback4, feedback5,
            post_url, post_date, id_post, code_expire,
            account_name, platform, product, agency, link_account, concept, gen_date, team_note,
            views, likes, comments, saves, shares, reposts   // ผลงานคอนเทนต์ จากโมดัล Perf
        } = req.body;
        // Caption ของ KOL 1 ช่องต่อคลิป (30 ต.ค. 2026) — ทีมกรอกได้เหมือนเอเจนซี่ · ตัดช่องว่างหัวท้าย · ว่างล้วน = null · ไม่ส่งมา = ไม่แตะ · ยาวสุด 4,000 (เพดาน TikTok)
        const cap = req.body.kol_caption;
        const kol_caption = cap === undefined ? undefined : ((cap && String(cap).trim()) ? String(cap).trim().slice(0, 4000) : null);
        // ค่าตัว (budget) ไม่รับที่เส้นนี้แล้ว — ตั้งผ่าน PUT /:id/fees ที่เดียว (มีเช็คค่าเดิม + ลงประวัติ)
        if (status !== undefined && !['confirmed', 'rejected', 'submitted'].includes(status)) {
            return res.status(400).json({ status: 'error', message: 'สถานะไม่ถูกต้อง' });
        }
        // KOL รายคน: คลิปเป็น "จ้างแล้ว" ตั้งแต่เกิด — เปลี่ยนสถานะรายคลิปไม่ได้ (หน้าเว็บรุ่นเก่าที่เปิดค้างมีปุ่ม ยกเลิก / ไม่เลือก)
        // ไม่งั้นคลิปหายจากหน้าติดตามงาน แต่ยังนับในค่าตัวรวม · ยกเลิกทั้งการจ้างใช้สถานะของรายการแทน
        if (status !== undefined && isSoloProject(check.project)) return res.status(400).json({ status: 'error', message: SOLO_ONLY_MSG });
        const user = await store.users.findById(req.user.id);
        const byName = displayName(user);
        const data = await store.submissions.update(req.params.subId, req.params.id, {
            status, gencode, approved, draft_status,
            draft_link, draft_link2, draft_link3, draft_link4, draft_link5,
            feedback, feedback2, feedback3, feedback4, feedback5,
            kol_caption,
            post_url, post_date, id_post, code_expire,
            account_name, platform, product, agency,
            link_account, concept, gen_date,
            team_note: team_note !== undefined ? ((team_note && String(team_note).trim()) ? String(team_note).trim() : null) : undefined,
            views: views !== undefined ? Number(views) : undefined, likes: likes !== undefined ? Number(likes) : undefined, comments: comments !== undefined ? Number(comments) : undefined, saves: saves !== undefined ? Number(saves) : undefined, shares: shares !== undefined ? Number(shares) : undefined,
            reposts: reposts !== undefined ? Number(reposts) : undefined,
            perf_from: req.body.perf_from, perf_mode: req.body.perf_mode, perf_evidence_from: req.body.perf_evidence_from
        }, byName, { actor: 'team', actorId: req.user.id, adUnlock: req.body.ad_unlock === true });   // ทีมแก้ข้อมูลโพสต์เอง = นับว่าตรวจแล้ว · actorId = ใครตัดสินดราฟ
        if (!data) return res.status(404).json({ status: 'error', message: 'ไม่พบรายการ' });
        // แก้ลิงก์ / Gencode / ID Post ของคลิปที่ยิงแอดแล้ว (ปลดล็อก + ยืนยันคำเตือน · 22 ต.ค. 2026) — ลงประวัติของแคมเปญไว้ย้อนดู
        if (req.body.ad_unlock === true && data.ad_status === 'ยิงแล้ว' && [post_url, gencode, id_post].some(v => v !== undefined)) {
            await record(req, req.params.id, 'update_kol', `แก้ข้อมูลโพสต์หลังยิงแอด: ${data.account_name} · ลิงก์ ${data.post_url || '—'} · Gencode ${data.gencode || '—'} · ID Post ${data.id_post || '—'}`);
        }
        if (status !== undefined) {
            const label = status === 'confirmed' ? 'คัดเลือก KOL' : status === 'rejected' ? 'ไม่เลือก KOL' : 'รีเซ็ตสถานะ KOL';
            await record(req, req.params.id, 'select_kol', `${label}: ${data.account_name}`);
        } else if (draft_status !== undefined || draft_link !== undefined || feedback !== undefined) {
            await record(req, req.params.id, 'feedback_kol', `Feedback ดราฟ: ${data.account_name}`);
        }
        res.json({ status: 'success', data });
    } catch (err) { next(err); }
});

// ---------- ค่าตัว KOL (ต่อคลิป) — ทีมตั้งเองจากหน้า Dashboard ไม่ต้องรอเอเจนซี่ ----------
// คำนำหน้าในประวัติ แยกตามวิธีที่ตั้งค่าตัว
const FEE_REASONS = { manual: 'แก้ค่าตัว: ', divide: 'หารเฉลี่ย: ', clear: 'ล้างค่าตัว: ' };
const FEE_MAX = 10000000;      // ค่าตัวต่อคลิปสูงสุดที่รับ (กันพิมพ์ศูนย์เกิน)
const FEE_BATCH_MAX = 500;     // แถวต่อคำขอ — หารเฉลี่ยทั้งกลุ่มยังไม่ถึงหลักร้อย
const baht = n => '฿' + Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });

// ตรวจรูปคำขอก่อนแตะฐานข้อมูล — คืน { items, reason } ที่ปัดสตางค์แล้ว หรือ { error } เป็นข้อความภาษาไทย
function parseFeeBody(body) {
    const { items, reason } = body || {};
    if (typeof reason !== 'string' || !Object.prototype.hasOwnProperty.call(FEE_REASONS, reason)) {
        return { error: 'รูปแบบการตั้งค่าตัวไม่ถูกต้อง' };
    }
    if (!Array.isArray(items) || items.length < 1 || items.length > FEE_BATCH_MAX) {
        return { error: `ส่งรายการค่าตัวได้ครั้งละ 1-${FEE_BATCH_MAX} รายการ` };
    }
    const seen = new Set();
    const out = [];
    for (const it of items) {
        if (!it || typeof it !== 'object') return { error: 'รายการค่าตัวไม่ถูกต้อง' };
        const { sub_id, budget, from } = it;
        if (!Number.isInteger(sub_id) || sub_id <= 0) return { error: 'รหัสรายการไม่ถูกต้อง' };
        if (seen.has(sub_id)) return { error: 'มีรายการซ้ำกันในคำขอเดียว' };
        seen.add(sub_id);
        // ตัวเลขเท่านั้น — '' / null / สตริง ห้ามแปลงเป็น 0 เงียบ ๆ ไม่งั้นค่าตัวจะถูกล้างโดยไม่ตั้งใจ
        if (typeof budget !== 'number' || !Number.isFinite(budget) || budget < 0 || budget > FEE_MAX) {
            return { error: `ค่าตัวต้องเป็นตัวเลข 0 ถึง ${FEE_MAX.toLocaleString('en-US')} บาท` };
        }
        if (from !== undefined && (typeof from !== 'number' || !Number.isFinite(from))) {
            return { error: 'ค่าตัวเดิมที่ส่งมาไม่ถูกต้อง กรุณารีเฟรช' };
        }
        const item = { sub_id, budget: Math.round(budget * 100) / 100 };
        if (from !== undefined) item.from = from;
        out.push(item);
    }
    return { items: out, reason };
}

// สรุปลงประวัติ 1 บรรทัดต่อคำขอ — รวมคลิปของคนเดียวกัน (person_key) เป็นคนเดียว แสดงไม่เกิน 10 คน
// byId = รายชื่อทั้งแคมเปญ (ใช้หา person_key เพราะ changed ไม่มีช่องนี้)
function feeSummary(reason, changed, byId) {
    const people = new Map();
    for (const c of changed) {
        const sub = byId.get(Number(c.id));
        const key = (sub && sub.person_key) || `#${c.id}`;   // ไม่มี person_key = คนที่มีคลิปเดียว
        let p = people.get(key);
        if (!p) { p = { name: c.account_name || '-', from: new Set(), to: new Set(), clips: 0 }; people.set(key, p); }
        p.from.add(Number(c.from) || 0);
        p.to.add(Number(c.to) || 0);
        p.clips++;
    }
    const list = [...people.values()];
    const text = list.slice(0, 10).map(p =>
        `${p.name} ${[...p.from].map(n => baht(n)).join('/')}→${[...p.to].map(n => baht(n)).join('/')}`
        + (p.clips > 1 ? ` (${p.clips} คลิป)` : ''));
    const more = list.length > 10 ? ` และอีก ${list.length - 10} คน` : '';
    return FEE_REASONS[reason] + text.join(', ') + more;
}

// PUT /api/projects/:id/fees — ตั้งค่าตัวต่อคลิปหลายแถวในคำขอเดียว (กรอกรายคน / หารเฉลี่ย / ล้างค่าตัว)
// body: { items: [{ sub_id, budget, from? }], reason: 'manual' | 'divide' | 'clear' }
// from = ค่าที่หน้าเว็บเห็นก่อนแก้ ถ้าในฐานไม่ตรงแล้ว (มีคนแก้แทรก) ตอบ 409 ให้รีเฟรช ไม่เขียนทับ
router.put('/:id/fees', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const parsed = parseFeeBody(req.body);
        if (parsed.error) return res.status(400).json({ status: 'error', message: parsed.error });
        // KOL รายคน: 0 = ได้ฟรี (รอบ 4) ตั้งได้เฉพาะจากช่องค่าตัวในหน้าของ KOL คนนั้น (reason 'manual' — ตั้งใจพิมพ์ 0 เอง)
        // ปุ่ม "ล้างค่าตัว" / หารเฉลี่ยของกลุ่ม (หน้าเว็บรุ่นเก่า) ห้ามทำให้กลายเป็นได้ฟรีโดยไม่ตั้งใจ
        if (isSoloProject(check.project) && parsed.reason !== 'manual' && parsed.items.some(it => !(it.budget > 0))) {
            return res.status(400).json({ status: 'error', message: 'ล้างค่าตัวของ KOL รายคนไม่ได้ — ถ้าได้ฟรีให้พิมพ์ 0 ที่ช่องค่าตัวในหน้าของ KOL คนนั้น' });
        }
        // ทุกแถวต้องเป็นของแคมเปญนี้ — กันยิง sub_id ของแคมเปญ/แบรนด์อื่นเข้ามาแก้ผ่านแคมเปญที่ตัวเองมีสิทธิ์
        const all = await store.submissions.listByProject(req.params.id);
        const byId = new Map(all.map(s => [Number(s.id), s]));
        if (parsed.items.some(it => !byId.has(it.sub_id))) {
            return res.status(400).json({ status: 'error', message: 'มีรายการที่ไม่ได้อยู่ในแคมเปญนี้ กรุณารีเฟรช' });
        }
        // KOL รายคน (รอบ 4): ค่าตัวแยกต่อ Platform — หน้าเว็บรุ่นเก่าที่เปิดค้างมีช่องค่าตัวช่องเดียว ส่งทุกคลิปของการจ้างมาเป็นยอดเดียว
        // (ทับค่าตัวของ Platform อื่น รวมถึงที่ได้ฟรี) · ตอบ 400 ไม่ใช่ 409 — หน้าเว็บเก่าขึ้นข้อความนี้ตรง ๆ (409 จะกลายเป็น "มีคนแก้ไปแล้ว")
        if (isSoloProject(check.project) && new Set(parsed.items.map(it => byId.get(it.sub_id).platform || '')).size > 1) {
            return res.status(400).json({ status: 'error', message: 'ค่าตัวของ KOL รายคนแก้ทีละ Platform — กด F5 แล้วลองใหม่' });
        }
        const user = await store.users.findById(req.user.id);
        const byName = displayName(user);
        const { rows, changed } = await store.submissions.setFees(req.params.id, parsed.items, byName, { protectFree: parsed.reason !== 'manual' });
        // KOL รายคน: งบของรายการ = ผลรวมค่าตัว → อัปเดตตามทันที
        if (changed.length && isSoloProject(check.project)) await store.projects.syncSoloBudget(req.params.id);
        // บันทึกประวัติครั้งเดียวต่อคำขอ (ส่งค่าเดิมมาทั้งชุด = ไม่มีอะไรเปลี่ยน ไม่ต้องบันทึก)
        if (changed.length) await record(req, req.params.id, 'fee', feeSummary(parsed.reason, changed, byId));
        res.json({ status: 'success', data: { changed, rows } });
    } catch (err) {
        // 400/409 จาก store = ตั้งใจปฏิเสธ (ข้อมูลเปลี่ยนระหว่างทาง) ไม่ใช่บั๊กของระบบ
        if (err.status === 400 || err.status === 409) {
            return res.status(err.status).json({ status: 'error', message: err.message });
        }
        next(err);
    }
});

// PUT /api/projects/:id/fee-free { items: [{ sub_id, from? }], free: true | false } — KOL ที่ได้มาฟรี / ไม่มีค่าตัว (27 ต.ค. 2026)
// true = ค่าตัว 0 + ยืนยันว่าฟรี (ไม่ขึ้น "ยังไม่ใส่ค่าตัว") · false = เอาป้ายฟรีออก · หน้าเว็บส่งทุกคลิปของคนนั้นมาพร้อมกัน
// KOL รายคนไม่ใช้เส้นนี้ (ค่าตัว 0 = ได้ฟรีอยู่แล้ว) · ใส่ค่าตัว > 0 ทีหลังที่ช่องค่าตัว = ไม่ฟรีแล้วเอง (setFees)
router.put('/:id/fee-free', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        if (isSoloProject(check.project)) return res.status(400).json({ status: 'error', message: 'KOL รายคน: ได้ฟรีให้พิมพ์ค่าตัว 0 ที่ช่องค่าตัวในหน้าของ KOL คนนั้น' });
        const { items, free } = req.body || {};
        if (typeof free !== 'boolean' || !Array.isArray(items) || items.length < 1 || items.length > FEE_BATCH_MAX
            || items.some(it => !it || !Number.isInteger(it.sub_id) || it.sub_id <= 0 || (it.from !== undefined && (typeof it.from !== 'number' || !Number.isFinite(it.from))))) {
            return res.status(400).json({ status: 'error', message: 'รายการไม่ถูกต้อง' });
        }
        const user = await store.users.findById(req.user.id);
        const byName = displayName(user);
        const { rows, changed } = await store.submissions.setFeeFree(req.params.id, items.map(it => ({ sub_id: it.sub_id, from: it.from })), free, byName);
        if (changed.length) {
            const names = [...new Set(changed.map(c => c.account_name).filter(Boolean))];
            const wasFee = changed.filter(c => c.from > 0);
            await record(req, req.params.id, 'fee',
                (free ? 'ได้มาฟรี (ไม่มีค่าตัว): ' : 'ยกเลิกได้มาฟรี: ') + names.slice(0, 10).join(', ')
                + (changed.length > names.length ? ` (${changed.length} คลิป)` : '')
                + (free && wasFee.length ? ` · ค่าตัวเดิม ${[...new Set(wasFee.map(c => baht(c.from)))].join('/')} → ฿0` : ''),
                check.project.name, check.project.team_id);
        }
        res.json({ status: 'success', data: { changed, rows } });
    } catch (err) {
        if (err.status === 400 || err.status === 409 || err.status === 503) return res.status(err.status).json({ status: 'error', message: err.message });
        next(err);
    }
});

// POST /api/projects/:id/submissions/:subId/post-check — ทีมตรวจข้อมูลโพสต์ที่เอเจนซี่กรอก ก่อนขึ้นหน้า Ads
// body: { action: 'ok' | 'return', note } · ok = ยืนยันถูกต้อง · return = ส่งกลับให้เอเจนซี่แก้ (ต้องมีเหตุผล)
router.post('/:id/submissions/:subId/post-check', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const action = req.body && req.body.action;
        if (action !== 'ok' && action !== 'return') return res.status(400).json({ status: 'error', message: 'คำสั่งไม่ถูกต้อง' });
        const note = action === 'return' ? String((req.body && req.body.note) || '').trim() : null;
        if (action === 'return' && !note) return res.status(400).json({ status: 'error', message: 'ใส่เหตุผลที่ส่งกลับให้แก้ก่อน' });
        if (note && note.length > 500) return res.status(400).json({ status: 'error', message: 'เหตุผลยาวเกินไป (ไม่เกิน 500 ตัวอักษร)' });
        const cur = await store.submissions.get(req.params.subId);
        if (!cur || Number(cur.project_id) !== Number(req.params.id)) return res.status(404).json({ status: 'error', message: 'ไม่พบรายการ' });
        if (![cur.post_url, cur.gencode, cur.id_post].some(v => v && String(v).trim())) {
            return res.status(400).json({ status: 'error', message: 'ยังไม่มีข้อมูลโพสต์ให้ตรวจ' });
        }
        const user = await store.users.findById(req.user.id);
        const byName = displayName(user);
        const data = await store.submissions.setPostCheck(req.params.subId, req.params.id, action, note, byName, req.body.seen_at);
        if (!data) return res.status(404).json({ status: 'error', message: 'ไม่พบรายการ' });
        await record(req, req.params.id, 'update', action === 'ok'
            ? `ยืนยันข้อมูลโพสต์ของ ${cur.account_name || '-'}`
            : `ส่งข้อมูลโพสต์ของ ${cur.account_name || '-'} กลับให้เอเจนซี่แก้: ${note}`);
        res.json({ status: 'success', data });
    } catch (err) {
        // 409 = ข้อมูลเปลี่ยนระหว่างที่ทีมดูอยู่ (ตั้งใจปฏิเสธ) ไม่ใช่บั๊กของระบบ
        if (err.status === 409) return res.status(409).json({ status: 'error', message: err.message });
        next(err);
    }
});

// DELETE /api/projects/:id/submissions/:subId — ลบรายชื่อออกจากแคมเปญถาวร
router.delete('/:id/submissions/:subId', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        // KOL รายคน: ลบรายคลิปไม่ได้ (ลบทั้งคนจะล้างทุกคลิปรวมค่าแอด/สแตมป์ โดยไม่ผ่านตัวกันของการลบทั้งรายการ) — ลบ/ยกเลิกทั้งการจ้างแทน
        if (isSoloProject(check.project)) return res.status(400).json({ status: 'error', message: SOLO_ONLY_MSG });
        // รายชื่อที่มาจากเอเจนซี่ให้ลบได้เฉพาะฝั่งเอเจนซี่ ฝั่งทีมใช้ "ไม่เลือก" แทน
        // ยกเว้นลิงก์นั้นถูกลบไปแล้ว — ไม่งั้นแถวจะค้างและไม่มีใครลบได้เลย
        const target = await store.submissions.get(req.params.subId);
        if (target && target.project_id === Number(req.params.id) && target.agency_token) {
            const proj = await store.projects.findByIdFull(req.params.id);
            const alive = (proj?.agency_links || []).some(l => l.token === target.agency_token);
            if (alive) return res.status(403).json({ status: 'error', message: 'รายชื่อนี้มาจากเอเจนซี่ ให้เอเจนซี่ลบจากลิงก์ของตัวเอง' });
        }
        const gone = await store.submissions.removePerson(req.params.subId, req.params.id);
        if (!gone) return res.status(404).json({ status: 'error', message: 'ไม่พบรายการ' });
        await record(req, req.params.id, 'remove_kol', `ลบรายชื่อออกจากแคมเปญ: ${gone.account_name}`);
        res.json({ status: 'success', message: `ลบรายชื่อออกจากแคมเปญแล้ว (${gone.removed} คลิป)` });
    } catch (err) { next(err); }
});

// POST /api/projects/:id/submissions/:subId/fetch-tiktok — ดึงสถิติวิดีโอจาก TikTok API (ถ้าตั้งค่าไว้)
router.post('/:id/submissions/:subId/fetch-tiktok', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const sub = await store.submissions.get(req.params.subId);
        if (!sub || Number(sub.project_id) !== Number(req.params.id)) return res.status(404).json({ status: 'error', message: 'ไม่พบรายการ' });
        try {
            const brands = require('../store/logic').pfmSourceBrands('beauterry-pfm');
            if (!brands.some(b => b.trim().toLowerCase() === String(check.project.brand || '').trim().toLowerCase())) {
                return res.status(409).json({ status: 'error', message: 'แบรนด์นี้ยังไม่มีแหล่งยอด TikTok ที่เชื่อมไว้' });
            }
            if (!/^tiktok/i.test(String(sub.platform || '').trim()) || !/^\d{1,50}$/.test(String(sub.id_post || '').trim())) {
                return res.status(400).json({ status: 'error', message: 'ต้องเป็นโพสต์ TikTok และมี ID Post ที่ถูกต้อง' });
            }
            const rows = await tiktokEvidence.fetchBatch([String(sub.id_post).trim()]);
            const stored = await store.tiktokEvidence.apply(rows);
            if (stored.not_found.length) return res.status(409).json({ status: 'error', message: 'โพสต์เปลี่ยนหรือแบรนด์ยังไม่รองรับ กรุณาโหลดข้อมูลใหม่' });
            const data = await store.submissions.get(req.params.subId);
            if (!data || String(data.id_post || '').trim() !== String(sub.id_post).trim()) {
                return res.status(409).json({ status: 'error', message: 'ID Post เปลี่ยนระหว่างดึงยอด กรุณาโหลดข้อมูลใหม่' });
            }
            res.json({ status: 'success', data });
        } catch (e) {
            res.status(e.status || 502).json({ status: 'error', message: e.message });
        }
    } catch (err) { next(err); }
});

// GET /api/projects/:id/agency-reports/:token/:reportId/file — ทีมเปิดไฟล์ Report ที่เอเจนซี่ส่งมา
router.get('/:id/agency-reports/:token/:reportId/file', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const r = await store.projects.getAgencyReport(req.params.id, req.params.token, req.params.reportId);
        if (!r || r.kind !== 'file') return res.status(404).json({ status: 'error', message: 'ไม่พบไฟล์' });
        const fp = path.join(UPLOAD_DIR, r.filename);
        if (!fs.existsSync(fp)) return res.status(404).json({ status: 'error', message: 'ไฟล์หายไป' });
        res.sendFile(fp);
    } catch (err) { next(err); }
});

// ---------- แชทกับเอเจนซี่ (ฝั่งทีม) ----------
router.get('/:id/agency-links/:token/messages', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const data = await store.projects.listAgencyMessages(req.params.id, req.params.token);
        if (!data) return res.status(404).json({ status: 'error', message: 'ไม่พบห้องแชท' });
        res.json({ status: 'success', data });
    } catch (err) { next(err); }
});

router.post('/:id/agency-links/:token/messages', onlyMultipart(guardEdit), (req, res, next) => {
    if (!String(req.headers['content-type'] || '').startsWith('multipart/')) return next();
    chatImage.fields([{ name: 'image', maxCount: 1 }, { name: 'thumb', maxCount: 1 }])(req, res, err => {
        if (err) return res.status(400).json({ status: 'error', message: err.message });
        next();
    });
}, async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) { dropUploads(req); return res.status(check.code).json({ status: 'error', message: check.message }); }
        const text = String(req.body.text || '').trim();
        const full = req.files && req.files.image && req.files.image[0];
        const thumb = req.files && req.files.thumb && req.files.thumb[0];
        if (!text && !full) { dropUploads(req); return res.status(400).json({ status: 'error', message: 'พิมพ์ข้อความ หรือแนบรูปอย่างน้อยหนึ่งอย่าง' }); }
        const user = await store.users.findById(req.user.id);
        const row = await store.projects.addAgencyMessage(req.params.id, req.params.token, {
            from: 'team',
            by: displayName(user) || 'ทีม',
            text,
            image: full ? { filename: full.filename, original: full.originalname, size: full.size } : null,
            thumb: thumb ? { filename: thumb.filename, original: thumb.originalname, size: thumb.size } : null
        });
        if (!row) { dropUploads(req); return res.status(404).json({ status: 'error', message: 'ไม่พบห้องแชท' }); }
        chatHub.broadcast(req.params.token);
        res.status(201).json({ status: 'success', data: row });
    } catch (err) { dropUploads(req); next(err); }
});

router.post('/:id/agency-links/:token/messages/read', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        await store.projects.markAgencyRead(req.params.id, req.params.token, 'team');
        res.json({ status: 'success' });
    } catch (err) { next(err); }
});

router.get('/:id/agency-links/:token/messages/:msgId/:which(image|thumb)', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const img = await store.projects.getAgencyMessageImage(req.params.id, req.params.token, req.params.msgId, req.params.which);
        if (!img) return res.status(404).json({ status: 'error', message: 'ไม่พบรูป' });
        const fp = path.join(UPLOAD_DIR, img.filename);
        if (!fs.existsSync(fp)) return res.status(404).json({ status: 'error', message: 'ไฟล์หายไป' });
        res.sendFile(fp);
    } catch (err) { next(err); }
});

// PATCH / DELETE ข้อความแชทของทีมเอง
router.patch('/:id/agency-links/:token/messages/:msgId', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const text = String(req.body.text || '').trim();
        if (!text) return res.status(400).json({ status: 'error', message: 'ข้อความว่างไม่ได้ — ถ้าจะเอาออกให้กดลบแทน' });
        const out = await store.projects.editAgencyMessage(req.params.id, req.params.token, req.params.msgId, 'team', text);
        if (out.error === 404) return res.status(404).json({ status: 'error', message: 'ไม่พบข้อความ' });
        if (out.error === 403) return res.status(403).json({ status: 'error', message: 'แก้ได้เฉพาะข้อความของตัวเอง' });
        if (out.error === 410) return res.status(410).json({ status: 'error', message: 'ข้อความนี้ถูกลบไปแล้ว' });
        chatHub.broadcast(req.params.token);
        res.json({ status: 'success', data: out.data });
    } catch (err) { next(err); }
});

router.delete('/:id/agency-links/:token/messages/:msgId', async (req, res, next) => {
    try {
        const check = await canEditProject(req, req.params.id);
        if (!check.ok) return res.status(check.code).json({ status: 'error', message: check.message });
        const out = await store.projects.deleteAgencyMessage(req.params.id, req.params.token, req.params.msgId, 'team');
        if (out.error === 404) return res.status(404).json({ status: 'error', message: 'ไม่พบข้อความ' });
        if (out.error === 403) return res.status(403).json({ status: 'error', message: 'ลบได้เฉพาะข้อความของตัวเอง' });
        (out.files || []).forEach(f => {
            const fp = path.join(UPLOAD_DIR, f);
            try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch { /* ลบไฟล์ไม่ได้ก็ปล่อย */ }
        });
        chatHub.broadcast(req.params.token);
        res.json({ status: 'success', data: out.data });
    } catch (err) { next(err); }
});

module.exports = router;
