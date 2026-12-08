const express = require('express');
const path = require('path');
const fs = require('fs');
const store = require('../store');
const multer = require('multer');
const chatHub = require('../services/chatHub');
const { authenticate } = require('../middleware/auth');
const { canSeeCostMetrics, canSeeBrand } = require('../data/roles');
const { isMixedTier, mixedTierError } = require('../data/tiers');
const { entryAccountName } = require('../data/accountLink');   // ชื่อ Account มาจากลิงก์ตอนเพิ่มรายชื่อ (8 ธ.ค. 2026)
const { displayName } = require('../data/userNames');   // ชื่อคนบันทึก = ชื่อที่แสดงก่อน (เจ้าของบัญชีตั้งเองได้ 28 ต.ค. 2026)

const { UPLOAD_DIR, uploadPath } = require('../config/uploads');
const router = express.Router();

// ===== ต้องล็อกอินก่อนถึงจะเปิดลิงก์งานได้ =====
// ยกเว้น 2 เส้นที่เบราว์เซอร์แนบ token ไปด้วยไม่ได้ (รูปในแชท + ช่อง SSE)
// สองเส้นนั้นยังกันด้วย token ในลิงก์เหมือนเดิม — ฝั่งทีมก็ใช้เส้นเดียวกันนี้
// เส้นที่ยังต้องเปิดไว้ (เบราว์เซอร์แนบ token ไปกับ <img> และ EventSource ไม่ได้)
function isPublicPath(pathname) {
    return pathname.endsWith('/stream') || pathname.endsWith('/image') || pathname.endsWith('/thumb');
}

// token ตัวเดียวกับที่ handler ใช้ — req.params.token ของ handler ถูก Express ถอด %xx แล้ว แต่ req.path ไม่ถอด
// ถ้าเช็คด้วยตัวที่ยังไม่ถอด ส่ง %61%31... มาแทน a1... จะหลบด่านแบรนด์ได้ (รีวิว 21 ต.ค. 2026) · ถอดไม่ได้ = null
function tokenOf(req) {
    try { return decodeURIComponent(req.path.split('/')[1] || ''); } catch { return null; }
}

function requireAgencyAccess(req, res, next) {
    if (isPublicPath(req.path)) return next();
    authenticate(req, res, (error) => {
        if (error) return next(error);
        const u = req.user;
        if (!u) return res.status(401).json({ status: 'error', message: 'กรุณาเข้าสู่ระบบก่อน' });
        if ((req.account.status || 'active') !== 'active') {
            return res.status(403).json({ status: 'error', message: 'บัญชียังไม่ได้รับอนุมัติให้ใช้งาน', code: 'PENDING' });
        }
        // ทีมเปิดดูได้เฉพาะลิงก์ของแบรนด์ที่ตัวเองมีสิทธิ์ — กติกาเดียวกับหน้าแคมเปญ (admin ได้ทุกแบรนด์ · manager / member เฉพาะแบรนด์ที่ได้รับ)
        // member ของแบรนด์อื่นที่ได้ token มา (เช่นจากรายชื่อเอเจนซี่) จะเปิดหรือแก้ข้อมูลผ่านลิงก์ไม่ได้
        // ลิงก์ที่หาไม่เจอ = 404 ตรงนี้เลย (เดิมปล่อยผ่านให้ handler — ถ้า token ที่ด่านเห็นต่างจากของ handler จะหลุดด่าน)
        const token = tokenOf(req);
        if (!token) return res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ' });
        if (u.role !== 'agency') {
            return store.projects.resolveToken(token).then(resolved => {
                if (!resolved) return res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ' });
                if (!canSeeBrand(req.account || u, resolved.project.brand)) {
                    return res.status(403).json({ status: 'error', message: 'ไม่มีสิทธิ์เปิดลิงก์ของแบรนด์อื่น' });
                }
                next();
            }).catch(next);
        }
        // บัญชีเอเจนซี่ เปิดได้เฉพาะลิงก์ที่ admin ผูกไว้ให้
        store.users.findById(u.id).then(acc => {
            const own = (acc && acc.agency_tokens) || [];
            if (!own.includes(token)) {
                return res.status(403).json({ status: 'error', message: 'ลิงก์นี้ไม่ใช่งานของบัญชีคุณ' });
            }
            next();
        }).catch(next);
    });
}
router.use(requireAgencyAccess);

// ลิงก์ต้องมีอยู่จริงก่อนรับไฟล์ — ลิงก์ผิด/หมดอายุจะได้ไม่ต้องเขียนไฟล์ลงเครื่องแล้วค้างไว้
const requireLiveLink = (req, res, next) => store.projects.resolveToken(req.params.token)
    .then(r => (r ? next() : res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ' })))
    .catch(next);
// ด่านข้างบนใช้เฉพาะคำขอที่แนบไฟล์ — ข้อความ/ลิงก์ล้วน handler เช็คลิงก์เองอยู่แล้ว ไม่ต้องโหลดซ้ำ
const onlyMultipart = guard => (req, res, next) =>
    (String(req.headers['content-type'] || '').startsWith('multipart/') ? guard(req, res, next) : next());
// ลบไฟล์ที่ multer เพิ่งเขียน เมื่อคำขอนั้นไม่ได้บันทึกอะไรลงฐาน
function dropUploads(req) {
    const files = [];
    if (req.file) files.push(req.file);
    if (req.files) Object.values(req.files).forEach(v => (Array.isArray(v) ? v : [v]).forEach(f => files.push(f)));
    files.forEach(f => { const p = f && f.filename ? uploadPath(f.filename) : null; if (p) fs.unlink(p, () => {}); });
}

// ---------- ไฟล์ Report ที่เอเจนซี่อัปเข้ามา ----------
const REPORT_EXT = ['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.ppt', '.pptx', '.xls', '.xlsx', '.doc', '.docx', '.csv'];
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const reportUpload = multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => cb(null, UPLOAD_DIR),
        // ตั้งชื่อไฟล์เดาไม่ได้ ป้องกันคนสุ่มเปิดไฟล์ของเจ้าอื่น
        filename: (req, file, cb) => cb(null, `report_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${path.extname(file.originalname)}`)
    }),
    limits: { fileSize: 25 * 1024 * 1024 },   // 25MB — เผื่อเด็คสไลด์
    fileFilter: (req, file, cb) => {
        const ok = REPORT_EXT.includes(path.extname(file.originalname).toLowerCase());
        cb(ok ? null : new Error('รองรับเฉพาะ PDF / รูป / PowerPoint / Excel / Word / CSV'), ok);
    }
});

// รูปแนบในแชท — รูปเท่านั้น และเล็กกว่าไฟล์ Report เพราะเป็นภาพประกอบการคุย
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

// บรีฟต่อสินค้า เฉพาะที่เอเจนซี่เจ้านี้รับผิดชอบ (ตามขอบเขตสินค้าของลิงก์)
function scopedProductBriefs(project, link) {
    const pb = project.product_briefs || {};
    const out = {};
    Object.keys(pb).forEach(code => {
        if (!link.scoped || !link.products.length || link.products.includes(code)) {
            out[code] = { link: pb[code].link || null, file: pb[code].file ? { original: pb[code].file.original } : null };
        }
    });
    return out;
}
// บรีฟหลักต่อ Platform เฉพาะที่เอเจนซี่เจ้านี้รับผิดชอบ (ตามขอบเขต Platform ของลิงก์)
function scopedPlatformBriefs(project, link) {
    const pb = project.platform_briefs || {};
    const out = {};
    Object.keys(pb).forEach(pf => {
        if (!link.scoped || !link.platforms.length || link.platforms.includes(pf)) {
            out[pf] = { link: pb[pf].link || null, file: pb[pf].file ? { original: pb[pf].file.original } : null };
        }
    });
    return out;
}
// งบต่อ Platform เฉพาะที่เอเจนซี่เจ้านี้รับผิดชอบ (ตามขอบเขต Platform ของลิงก์)
function scopedPlatformBudgets(project, link) {
    const pb = project.platform_budgets || {};
    const out = {};
    Object.keys(pb).forEach(pf => {
        if (!link.scoped || !link.platforms.length || link.platforms.includes(pf)) {
            out[pf] = Number(pb[pf]) || 0;
        }
    });
    return out;
}
// หมายเหตุ: เส้นทางนี้ "สาธารณะ" (ไม่ต้องล็อกอิน) — ให้ Agency เข้าผ่านลิงก์ token

// Platform ต่อกลุ่ม (30 พ.ย. 2026): ลิงก์ที่เลือกกลุ่มไว้ ส่ง / ย้ายคนได้เฉพาะ Platform ที่ลิงก์รับผิดชอบในกลุ่มนั้น
// link.group_platforms = ค่าที่ resolveToken คิดให้แล้วทีละกลุ่ม · กลุ่มที่ไม่อยู่ในนั้น / ลิงก์รวมเดิม = ไม่ตรวจ (เหมือนเดิม)
function platformOutOfScope(link, groupKey, platform) {
    if (!link.scoped || !platform || !groupKey) return null;
    const map = link.group_platforms;
    if (!map || !Object.prototype.hasOwnProperty.call(map, groupKey)) return null;
    const allowed = Array.isArray(map[groupKey]) ? map[groupKey] : [];
    if (allowed.includes(platform)) return null;
    return 'กลุ่มนี้คุณรับผิดชอบเฉพาะ ' + (allowed.join(' / ') || '—') + ' — ใส่ ' + platform + ' ไม่ได้ (ติดต่อทีมถ้าต้องการเพิ่ม)';
}

// เฉพาะ submissions ที่เจ้านี้เห็นได้ (ลิงก์แยกต่อเจ้า = เห็นเฉพาะ agency_token ตัวเอง / ลิงก์รวมเดิม = เห็นทั้งหมด)
function scopeSubs(subs, link) {
    return link.scoped ? subs.filter(s => s.agency_token === link.token) : subs;
}
// platform ของกลุ่ม (รองรับข้อมูลเดิมที่เก็บ platform ไว้ใน allocation)
function groupPlatforms(g) {
    const set = new Set();
    if (Array.isArray(g.platforms)) g.platforms.forEach(p => { if (p) set.add(p); });
    if (g.platform) set.add(g.platform);
    (g.allocations || []).forEach(a => { if (a.platform) set.add(a.platform); });
    return [...set];
}
// กลุ่มโฆษณาเฉพาะที่เอเจนซี่เจ้านี้รับผิดชอบ (ตาม Platform + สินค้าของลิงก์)
function scopedAdGroups(project, link) {
    const groups = project.ad_groups || [];
    if (!link.scoped) return groups;   // ลิงก์รวมเดิม = เห็นทุกกลุ่ม
    // เลือกกลุ่มไว้ชัดเจนแล้วก็ใช้อันนั้นเลย — สองกลุ่มที่ Platform/สินค้าซ้ำกันจะแยกกันได้ก็ตรงนี้
    if (Array.isArray(link.groups) && link.groups.length) {
        return groups.filter(g => link.groups.includes(g.key));
    }
    return groups.filter(g => {
        const gPlats = groupPlatforms(g);
        const platOk = !link.platforms.length || gPlats.length === 0 || gPlats.some(p => link.platforms.includes(p));
        const prodOk = !link.products.length || (g.products || []).some(c => link.products.includes(c));
        return platOk && prodOk;
    });
}

// ===== ตัวเลขเงินที่บัญชีเอเจนซี่ไม่ควรเห็น =====
// งบที่ทีมตั้ง (งบต่อ Platform / งบกลุ่ม / งบของแต่ละ Platform ในกลุ่ม), ค่าตัว KOL และต้นทุนแอดของบริษัท
// ตัดเฉพาะตอนส่งให้บัญชี agency — ทีมที่เปิดลิงก์เดียวกันเพื่อตรวจงานยังเห็นครบ และข้อมูลใน DB ไม่ถูกแตะ
// ค่าตัว KOL (budget ของแต่ละแถว) ทีมเป็นคนตั้งที่หน้าแคมเปญแล้ว — เอเจนซี่แจ้งราคาทางแชท / หมายเหตุถึงทีม
const hidesTeamMoney = req => (req.account || req.user || {}).role === 'agency';
function withoutGroupBudgets(groups) {
    return groups.map(g => {
        const out = { ...g };
        delete out.budget;   // งบก้อนเดียวของกลุ่มแบบเก่า — หน้าเว็บเกลี่ยกลับเป็นงบต่อ Platform ได้ จึงต้องตัดด้วย
        // งบแยกต่อสินค้าก็เป็นงบของทีม — ตัดเหมือนงบของ Platform
        if (Array.isArray(g.blocks)) out.blocks = g.blocks.map(b => { const nb = { ...b }; delete nb.budget; delete nb.product_budgets; return nb; });
        return out;
    });
}
// ad_status ต้องคงไว้ — แท็บ On Process ใช้ล็อกช่องลิงก์/Gencode/ID Post หลังยิงแอด
const AD_COST_KEYS = ['ad_spend', 'total_cost', 'cpm', 'cpe'];
function withoutAdCost(row) {
    if (!row) return row;
    const out = { ...row };
    delete out.ad_spend;
    // KOL PFM / เกรดจาก WeBoostX เป็นข้อมูลภายใน (สัญญา WeBoostX: เอเจนซี่ห้ามเห็น) — ตัดพร้อมต้นทุนแอด
    delete out.weboostx_pfm;
    delete out.weboostx_pfm_grade;
    if (out.perf_stamp && typeof out.perf_stamp === 'object') {
        out.perf_stamp = { ...out.perf_stamp };
        AD_COST_KEYS.forEach(k => { delete out.perf_stamp[k]; });
    }
    return out;
}
// ค่าตัว KOL ของบัญชีเอเจนซี่ = null
// ต้องคงคีย์ไว้ ห้ามลบทิ้ง: แท็บเก่าที่เปิดค้างทำ Number(s.budget) — ไม่มีคีย์จะขึ้น ฿NaN ส่วน null ได้ ฿0
function withoutFee(row) {
    // fee_free (ได้มาฟรี · 27 ต.ค. 2026) เป็นเรื่องค่าตัวเหมือนกัน — บัญชีเอเจนซี่ไม่ได้รับ
    return row ? { ...row, budget: null, fee_free: null } : row;
}
// ต้นทุนแอดใช้กติกาเดียวกับหน้าโฆษณา/KOL Analytics — เห็นเฉพาะ admin/manager (member และเอเจนซี่ไม่เห็น)
// ต่างจากงบที่ทีมตั้งและค่าตัว KOL ซึ่งซ่อนเฉพาะบัญชีเอเจนซี่ (member ที่เปิดดูลิงก์ยังเห็น)
const hidesAdCost = req => !canSeeCostMetrics(req.account || req.user);
// คนตรวจคลิป / ใครตัดสินดราฟ (27 ต.ค. 2026) เป็นข้อมูลภายในทีม — บัญชีเอเจนซี่ไม่ได้รับ (ทีมที่เปิดลิงก์เดียวกันยังเห็น)
const REVIEW_KEYS = ['reviewer_id', 'draft_checked_by_id', 'draft_checked_by', 'draft_checked_at'];
function withoutReviewer(row) {
    if (!row) return row;
    const out = { ...row };
    REVIEW_KEYS.forEach(k => { delete out[k]; });
    return out;
}
// ทุกแถว submission ที่ส่งออกจากไฟล์นี้ต้องผ่านตัวนี้ (GET / POST / PUT / batch)
const rowsFor = (req, rows) => rows.map(row => {
    const out = hidesAdCost(req) ? withoutAdCost(row) : row;
    return hidesTeamMoney(req) ? withoutReviewer(withoutFee(out)) : out;
});

// GET /api/agency/:token — ข้อมูลแคมเปญ + รายชื่อที่ส่งไปแล้ว (พร้อมสถานะคัดเลือก)
router.get('/:token', async (req, res, next) => {
    try {
        const resolved = await store.projects.resolveToken(req.params.token);
        if (!resolved) return res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ' });
        const { project, link } = resolved;
        const subs = scopeSubs(await store.submissions.listByProject(project.id), link);
        const hideMoney = hidesTeamMoney(req);
        const groups = scopedAdGroups(project, link);
        res.json({
            status: 'success',
            data: {
                project_name: project.name,
                brand: project.brand,
                objective: project.objective,
                brief_link: project.brief_link,
                products: project.products || [],
                ad_groups: hideMoney ? withoutGroupBudgets(groups) : groups,
                kol_target: project.kol_target || 0,
                agency_name: link.name,        // ชื่อเจ้าของลิงก์ (ถ้าเป็นลิงก์แยกต่อเจ้า)
                // ขอบเขตงานที่รับผิดชอบ · group_platforms = Platform ที่ใช้จริงของแต่ละกลุ่ม (30 พ.ย. 2026 · หน้าเอเจนซี่คิดทีละกลุ่มจากตัวนี้)
                agency_scope: { products: link.products || [], platforms: link.platforms || [], group_platforms: link.group_platforms || {}, kol_count: link.kol_count || 0 },
                product_briefs: scopedProductBriefs(project, link),   // บรีฟต่อสินค้า เฉพาะของเจ้านี้
                platform_briefs: scopedPlatformBriefs(project, link), // บรีฟหลักต่อ Platform เฉพาะของเจ้านี้
                platform_budgets: hideMoney ? {} : scopedPlatformBudgets(project, link), // งบต่อ Platform เฉพาะของเจ้านี้ (บัญชีเอเจนซี่ไม่เห็น)
                submissions: rowsFor(req, subs),
                reports: Array.isArray(link.reports) ? link.reports : []   // Report ที่เจ้านี้ส่งเข้ามาแล้ว
            }
        });
    } catch (err) { next(err); }
});

// POST /api/agency/:token — Agency ส่งรายชื่อ KOL
router.post('/:token', async (req, res, next) => {
    try {
        const resolved = await store.projects.resolveToken(req.params.token);
        if (!resolved) return res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ' });
        const { project, link } = resolved;
        // budget ที่แท็บเก่าส่งมาไม่ถูกใช้ — ค่าตัว KOL ทีมตั้งที่หน้าแคมเปญ
        const { followers, platform, product, agency, link_account, group_key, tier, content_type } = req.body;
        // TikTok / Instagram / Lemon8: ชื่อ Account = @ชื่อ ในลิงก์เสมอ (ไม่สนชื่อที่ส่งมา · ลิงก์ต้องอ่านชื่อได้) · Facebook = ชื่อที่พิมพ์มา (8 ธ.ค. 2026)
        const named = entryAccountName(platform, req.body.account_name, link_account);
        if (!named.error && !named.name) return res.status(400).json({ status: 'error', message: 'กรุณาระบุชื่อ Account' });
        if (isMixedTier(tier)) return mixedTierError(res);   // "คละ Tier" เป็นค่าของกลุ่ม ไม่ใช่ Tier ของคน (data/tiers.js)
        const outScope = platformOutOfScope(link, group_key, platform);
        if (outScope) return res.status(400).json({ status: 'error', message: outScope });
        if (named.error) return res.status(400).json({ status: 'error', message: named.error });
        const account_name = named.name;
        // จำนวนวัน Gencode เริ่มต้น = ตามที่ตั้งไว้ในกลุ่มสินค้านั้น (ถ้ามี)
        const grp = (project.ad_groups || []).find(g => g.key === group_key);
        // กลุ่มนี้กำหนดให้ 1 คนส่งหลายคลิป -> สร้างแถวให้ครบทุกคลิปเลย เอเจนซี่กรอกชื่อครั้งเดียว
        const rows = await store.submissions.addPerson({
            project_id: project.id,
            account_name,
            followers: Number(followers) || 0,
            platform: platform || null,
            product: product || null,
            budget: 0,                                  // ค่าตัวเริ่มที่ 0 เสมอ ทีมตั้งทีหลังที่หน้าแคมเปญ
            agency: agency || link.name || null,        // ค่าเริ่มต้น = ชื่อเจ้าของลิงก์
            link_account: link_account || null,
            group_key: group_key || null,
            tier: tier || null,
            content_type: content_type || null,
            code_expire: grp ? (Number(grp.code_expire) || 60) : 60,
            agency_token: link.scoped ? link.token : null   // ติดตราเจ้าของ (เฉพาะลิงก์แยกต่อเจ้า)
            // จำนวน Content ต่อคนตั้งแยกต่อ Platform ได้ ต้องดูจาก Platform ของ KOL คนนี้ ไม่ใช่ของกลุ่ม
        }, store.resolveGroupClips(grp, platform || null));
        const shown = rowsFor(req, rows);
        res.status(201).json({ status: 'success', data: shown[0], data_all: shown });
    } catch (err) { next(err); }
});

// ช่องที่ PUT ด้านล่างรับบันทึก — ใช้แยกคำขอ "มีแต่ค่าตัว" ออกจากคำขอที่มีช่องอื่นมาด้วย
// เพิ่มช่องใหม่ให้เส้นนั้นเมื่อไหร่ ต้องเพิ่มที่นี่ด้วย ไม่งั้นคำขอที่มีช่องใหม่ + budget จะโดนตอบ 409
// หมายเหตุต่อดราฟ: ตัดช่องว่างหัวท้าย · ว่างล้วน = null · ไม่ได้ส่งมา = undefined (store จะไม่แตะคอลัมน์นั้น)
// max = ความยาวสูงสุด (Remark 2,000 · Caption ของ KOL 4,000 ตามเพดาน TikTok)
function remarkFields(src, max = 2000) {
    const out = {};
    for (const [k, v] of Object.entries(src)) {
        out[k] = v === undefined ? undefined : ((v && String(v).trim()) ? String(v).trim().slice(0, max) : null);
    }
    return out;
}

const AGENCY_PUT_FIELDS = [
    'account_name', 'followers', 'platform', 'product', 'agency', 'link_account', 'agency_note', 'content_type', 'tier',
    'draft_link', 'draft_link2', 'draft_link3', 'draft_link4', 'draft_link5',
    'gencode', 'feedback', 'feedback2', 'feedback3', 'feedback4', 'feedback5',
    'draft_remark', 'draft_remark2', 'draft_remark3', 'draft_remark4', 'draft_remark5',
    'kol_caption',
    'approved', 'draft_status', 'post_url', 'post_date', 'id_post', 'code_expire',
    'views', 'likes', 'comments', 'saves', 'shares', 'reposts'
];

// PUT /api/agency/:token/submissions/:subId — Agency อัปเดตดราฟงาน (ลิงค์งาน/Gencode/feedback/approve)
router.put('/:token/submissions/:subId', async (req, res, next) => {
    try {
        // ค่าตัว KOL ย้ายไปให้ทีมตั้งที่หน้าแคมเปญแล้ว (PUT /api/projects/:id/fees) — เส้นนี้ไม่เขียนค่าตัว ไม่ว่าใครเปิดลิงก์
        // คำขอที่มีแต่ budget / budget_per_clip = แท็บเก่าที่เปิดค้างไว้ก่อน deploy (ช่องกรอกค่าตัว / หารเฉลี่ย / ล้างงบ)
        // ตอบ 409 ให้รีเฟรชทันที ไม่แตะฐานข้อมูล ดีกว่าตอบว่าบันทึกแล้วแต่ค่าตัวไม่เปลี่ยน
        // ถ้ามีช่องอื่นมาด้วย (ฟอร์มแก้ข้อมูล KOL รุ่นเก่า) ตัดค่าตัวทิ้งแล้วบันทึกที่เหลือตามปกติ
        const sentFee = req.body.budget !== undefined || req.body.budget_per_clip !== undefined;
        if (sentFee && !AGENCY_PUT_FIELDS.some(f => req.body[f] !== undefined)) {
            return res.status(409).json({ status: 'error', code: 'FEE_MOVED', message: 'ค่าตัว KOL ย้ายไปให้ทีมกรอกที่หน้าแคมเปญแล้ว กรุณารีเฟรชหน้า (กด F5)' });
        }
        const resolved = await store.projects.resolveToken(req.params.token);
        if (!resolved) return res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ' });
        const { project, link } = resolved;
        // ลิงก์แยกต่อเจ้า: แก้ได้เฉพาะ KOL ของตัวเอง
        if (link.scoped) {
            const existing = await store.submissions.get(req.params.subId);
            if (!existing || existing.project_id !== project.id || existing.agency_token !== link.token) {
                return res.status(403).json({ status: 'error', message: 'ไม่มีสิทธิ์แก้ไขรายการนี้' });
            }
            // ย้าย Platform ได้เฉพาะ Platform ที่ลิงก์รับผิดชอบในกลุ่มนี้ · ส่ง Platform เดิมกลับมา (ฟอร์มส่งทุกช่อง) = ไม่ตรวจ
            const pf = req.body.platform;
            if (pf !== undefined && pf !== existing.platform) {
                const outScope = platformOutOfScope(link, existing.group_key, pf);
                if (outScope) return res.status(400).json({ status: 'error', message: outScope });
            }
        }
        const {
            account_name, followers, platform, product, agency, link_account, agency_note,
            content_type, tier,   // ระบุย้อนหลังได้ สำหรับรายชื่อที่ส่งมาก่อนมีการแยกช่อง
            draft_link, draft_link2, draft_link3, draft_link4, draft_link5,
            gencode, feedback, feedback2, feedback3, feedback4, feedback5,
            draft_remark, draft_remark2, draft_remark3, draft_remark4, draft_remark5,   // หมายเหตุต่อดราฟ (เอเจนซี่เขียน)
            kol_caption,   // Caption ของ KOL 1 ช่องต่อคลิป (30 ต.ค. 2026)
            approved, draft_status, post_url, post_date, id_post, code_expire,
            views, likes, comments, saves, shares, reposts   // ผลงานคอนเทนต์ จากโมดัล Perf
        } = req.body;
        if (account_name !== undefined && !String(account_name).trim()) {
            return res.status(400).json({ status: 'error', message: 'กรุณาระบุชื่อ Account' });
        }
        if (isMixedTier(tier)) return mixedTierError(res);
        // ช่อง "ตัวคน" (ชื่อ/ยอดฟอล/Platform/สินค้า/ลิงก์ช่อง/ผู้ติดต่อ) แก้ทีเดียวให้ครบทุกคลิป
        // ช่อง "ตัวงาน" (Gencode/ดราฟ/โพสต์/ยอดวิว) เป็นของแต่ละคลิป จึงแก้เฉพาะแถวนั้น
        // ค่าตัว (budget / budget_per_clip) ไม่ส่งต่อให้ store เลย — ถึงหลุดมาก็ไม่เขียน (updateOne ตัดทิ้งอีกชั้น)
        const personFields = ['account_name', 'followers', 'platform', 'product', 'link_account', 'agency', 'content_type', 'tier'];
        const isPersonEdit = personFields.some(f => req.body[f] !== undefined);
        const writer = isPersonEdit ? store.submissions.updatePerson : store.submissions.update;
        // ใครแก้: บัญชีเอเจนซี่ = ข้อมูลโพสต์ต้องรอทีมตรวจก่อนขึ้นหน้า Ads · ทีมที่เปิดลิงก์เดียวกัน = นับว่าตรวจแล้ว
        const actor = (req.account || req.user || {}).role === 'agency' ? 'agency' : 'team';
        // ผลตรวจดราฟ (Revise / Approve) เป็นของทีม — บัญชีเอเจนซี่อนุมัติงานตัวเองไม่ได้
        // ยอมให้ "ล้างผลตรวจ" (null / false) ได้อย่างเดียว เพราะส่งดราฟรอบใหม่ต้องล้างผลรอบก่อนออก
        // ค่าอื่นเมินทิ้งเงียบ ๆ ไม่ตอบ error เพราะแท็บเก่าที่เปิดค้างก่อน deploy ยังส่งสถานะเดิมกลับมาด้วย
        // ถ้าตอบ error จะกลายเป็นบันทึกลิงก์ดราฟไม่ได้เลย · คำตอบคืนแถวจริงกลับไป หน้าเว็บจึงเห็นค่าที่แท้จริง
        const decide = actor === 'agency'
            ? { draft_status: draft_status === null ? null : undefined, approved: approved === false ? false : undefined }
            : { draft_status, approved };
        let byName = link.name ? `${link.name} (เอเจนซี่)` : 'เอเจนซี่';   // ฝั่งนี้ไม่มีบัญชีผู้ใช้ ใช้ชื่อจากลิงก์แทน
        if (actor === 'team') {
            const me = await store.users.findById(req.user.id);
            if (me) byName = displayName(me);
        }
        const data = await writer.call(store.submissions, req.params.subId, project.id, {
            account_name: account_name !== undefined ? String(account_name).trim() : undefined,
            followers: followers !== undefined ? (Number(followers) || 0) : undefined,
            platform, product, agency, content_type, tier,
            link_account,
            agency_note: agency_note !== undefined ? ((agency_note && String(agency_note).trim()) ? String(agency_note).trim() : null) : undefined,
            draft_link, draft_link2, draft_link3, draft_link4, draft_link5,
            gencode, feedback, feedback2, feedback3, feedback4, feedback5,
            // ตัดช่องว่างหัวท้าย · ว่าง = เก็บเป็น null (กติกาเดียวกับ agency_note) · ไม่ส่งมา = ไม่แตะของเดิม
            ...remarkFields({ draft_remark, draft_remark2, draft_remark3, draft_remark4, draft_remark5 }),
            ...remarkFields({ kol_caption }, 4000),
            ...decide,
            post_url, post_date, id_post, code_expire,
            views: views !== undefined ? (Number(views) || 0) : undefined, likes: likes !== undefined ? (Number(likes) || 0) : undefined, comments: comments !== undefined ? (Number(comments) || 0) : undefined, saves: saves !== undefined ? (Number(saves) || 0) : undefined, shares: shares !== undefined ? (Number(shares) || 0) : undefined,
            reposts: reposts !== undefined ? (Number(reposts) || 0) : undefined
            // ad_unlock = กดปลดล็อก + ยืนยันคำเตือน แก้ลิงก์ / Gencode / ID Post ของคลิปที่ยิงแอดแล้วได้ (22 ต.ค. 2026 · ทุกคนรวมเอเจนซี่)
            // เอเจนซี่แก้ = ป้าย "แก้หลังยิงแอด" พร้อมรายการเดิม→ใหม่ ให้ทีมตรวจ (store/logic.js nextPostCheck)
        }, byName, { actor, actorId: actor === 'team' ? req.user.id : undefined, adUnlock: req.body.ad_unlock === true });
        if (!data) return res.status(404).json({ status: 'error', message: 'ไม่พบรายการ' });
        res.json({ status: 'success', data: rowsFor(req, [data])[0] });
    } catch (err) { next(err); }
});

// DELETE /api/agency/:token/submissions/:subId — Agency ลบรายชื่อของตัวเองออก
router.delete('/:token/submissions/:subId', async (req, res, next) => {
    try {
        const resolved = await store.projects.resolveToken(req.params.token);
        if (!resolved) return res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ' });
        const { project, link } = resolved;
        const target = await store.submissions.get(req.params.subId);
        if (!target || target.project_id !== project.id) {
            return res.status(404).json({ status: 'error', message: 'ไม่พบรายการ' });
        }
        // ลิงก์แยกต่อเจ้า: ลบได้เฉพาะรายชื่อที่ส่งผ่านลิงก์ตัวเอง
        if (link.scoped && target.agency_token !== link.token) {
            return res.status(403).json({ status: 'error', message: 'ไม่มีสิทธิ์ลบรายการนี้' });
        }
        // ลบทั้งคน (ทุกคลิปของคนนี้) — หน้าคัดเลือกยุบเป็นแถวเดียว การลบจึงต้องลบทั้งชุด
        const gone = await store.submissions.removePerson(req.params.subId, project.id);
        res.json({ status: 'success', message: `ลบรายชื่อแล้ว (${gone.removed} คลิป)` });
    } catch (err) { next(err); }
});

// POST /api/agency/:token/batch — Agency ส่งรายชื่อหลายคนพร้อมกัน
router.post('/:token/batch', async (req, res, next) => {
    try {
        const resolved = await store.projects.resolveToken(req.params.token);
        if (!resolved) return res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ' });
        const { project, link } = resolved;
        const items = Array.isArray(req.body.items) ? req.body.items : [];
        // TikTok / Instagram / Lemon8 ชื่อมาจากลิงก์ (ส่งชื่อมาหรือไม่ก็ได้) · Platform อื่นต้องมีชื่อเหมือนเดิม (8 ธ.ค. 2026)
        const valid = items.filter(it => it && ((it.account_name && String(it.account_name).trim()) || entryAccountName(it.platform, '', it.link_account).name));
        if (valid.length === 0) return res.status(400).json({ status: 'error', message: 'กรุณากรอกอย่างน้อย 1 รายชื่อ' });
        // ตรวจก่อนบันทึกคนแรก — มีคนไหนส่ง "คละ Tier" มา = ไม่บันทึกเลยสักคน (ไม่ให้ลงไปครึ่งชุด)
        if (valid.some(it => isMixedTier(it.tier))) return mixedTierError(res);
        // Platform นอกขอบเขตของกลุ่ม — ไม่บันทึกเลยสักคน (แบบเดียวกับคละ Tier)
        for (const it of valid) {
            const outScope = platformOutOfScope(link, it.group_key, it.platform);
            if (outScope) return res.status(400).json({ status: 'error', message: outScope });
        }
        // ชื่อจากลิงก์ — ลิงก์ของคนไหนใช้ไม่ได้ = ไม่บันทึกเลยสักคน (แบบเดียวกับคละ Tier / Platform นอกขอบเขต)
        const names = [];
        for (const it of valid) {
            const named = entryAccountName(it.platform, it.account_name, it.link_account);
            if (named.error) {
                const who = String(it.account_name || '').trim();
                return res.status(400).json({ status: 'error', message: (who ? who + ': ' : '') + named.error });
            }
            if (!named.name) return res.status(400).json({ status: 'error', message: 'กรุณาระบุชื่อ Account' });
            names.push(named.name);
        }

        const added = [];
        for (const [i, it] of valid.entries()) {
            const grp = (project.ad_groups || []).find(g => g.key === it.group_key);
            const rows = await store.submissions.addPerson({
                project_id: project.id,
                account_name: names[i],
                // ชื่อมาจากลิงก์ จึงเก็บลิงก์ด้วย (เดิมเส้นนี้ทิ้งลิงก์)
                link_account: typeof it.link_account === 'string' && it.link_account.trim() ? it.link_account.trim() : null,
                followers: Number(it.followers) || 0,
                platform: it.platform || null,
                product: it.product || null,
                budget: 0,                      // ค่าตัวทีมตั้งที่หน้าแคมเปญ ไม่รับจากเอเจนซี่
                agency: link.name || null,
                agency_token: link.scoped ? link.token : null,
                group_key: it.group_key || null,
                tier: it.tier || null,
                content_type: it.content_type || null
            }, store.resolveGroupClips(grp, it.platform || null));
            added.push(...rows);
        }
        res.status(201).json({ status: 'success', count: added.length, data: rowsFor(req, added) });
    } catch (err) { next(err); }
});

// GET /api/agency/:token/product-brief/:code/file — เอเจนซี่เปิดไฟล์บรีฟสินค้า (สาธารณะ, จำกัดตามขอบเขต)
router.get('/:token/product-brief/:code/file', async (req, res, next) => {
    try {
        const resolved = await store.projects.resolveToken(req.params.token);
        if (!resolved) return res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้อง' });
        const { project, link } = resolved;
        const code = req.params.code;
        if (link.scoped && link.products.length && !link.products.includes(code)) {
            return res.status(403).json({ status: 'error', message: 'ไม่มีสิทธิ์เปิดไฟล์นี้' });
        }
        const pb = project.product_briefs || {};
        const meta = pb[code] && pb[code].file;
        if (!meta) return res.status(404).json({ status: 'error', message: 'ไม่พบไฟล์บรีฟ' });
        // ชื่อไฟล์บรีฟมาจาก JSON ของแคมเปญ ต้องเป็นชื่อไฟล์ล้วนในโฟลเดอร์อัปโหลดเท่านั้น
        const filePath = uploadPath(meta.filename);
        if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ status: 'error', message: 'ไฟล์หายไป' });
        res.sendFile(filePath);
    } catch (err) { next(err); }
});

// GET /api/agency/:token/platform-brief/:platform/file — เอเจนซี่เปิดไฟล์บรีฟ Platform (สาธารณะ, จำกัดตามขอบเขต)
router.get('/:token/platform-brief/:platform/file', async (req, res, next) => {
    try {
        const resolved = await store.projects.resolveToken(req.params.token);
        if (!resolved) return res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้อง' });
        const { project, link } = resolved;
        const pf = req.params.platform;
        if (link.scoped && link.platforms.length && !link.platforms.includes(pf)) {
            return res.status(403).json({ status: 'error', message: 'ไม่มีสิทธิ์เปิดไฟล์นี้' });
        }
        const pb = project.platform_briefs || {};
        const meta = pb[pf] && pb[pf].file;
        if (!meta) return res.status(404).json({ status: 'error', message: 'ไม่พบไฟล์บรีฟ' });
        // ชื่อไฟล์บรีฟมาจาก JSON ของแคมเปญ ต้องเป็นชื่อไฟล์ล้วนในโฟลเดอร์อัปโหลดเท่านั้น
        const filePath = uploadPath(meta.filename);
        if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ status: 'error', message: 'ไฟล์หายไป' });
        res.sendFile(filePath);
    } catch (err) { next(err); }
});

// ---------- Report ที่เอเจนซี่ส่งเข้ามา ----------
// POST /api/agency/:token/reports — อัปไฟล์ (field "file") หรือส่งลิงก์ ({ url, note })
router.post('/:token/reports', onlyMultipart(requireLiveLink), (req, res, next) => {
    const isFile = String(req.headers['content-type'] || '').startsWith('multipart/');
    if (!isFile) return next();
    reportUpload.single('file')(req, res, err => {
        if (err) return res.status(400).json({ status: 'error', message: err.message });
        next();
    });
}, async (req, res, next) => {
    try {
        const resolved = await store.projects.resolveToken(req.params.token);
        if (!resolved) { dropUploads(req); return res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ' }); }
        const { project } = resolved;
        let meta;
        if (req.file) {
            meta = { kind: 'file', original: req.file.originalname, filename: req.file.filename, size: req.file.size };
        } else {
            const url = (req.body.url || '').trim();
            const okUrl = url.toLowerCase().startsWith('http://') || url.toLowerCase().startsWith('https://');
            if (!okUrl) return res.status(400).json({ status: 'error', message: 'ลิงก์ต้องขึ้นต้นด้วย http:// หรือ https://' });
            meta = { kind: 'link', original: (req.body.note || '').trim() || url, url };
        }
        const row = await store.projects.addAgencyReport(project.id, req.params.token, meta);
        if (!row) { dropUploads(req); return res.status(404).json({ status: 'error', message: 'ไม่พบลิงก์เอเจนซี่' }); }
        res.status(201).json({ status: 'success', data: row });
    } catch (err) { dropUploads(req); next(err); }
});

// GET /api/agency/:token/reports/:reportId/file — เปิด/ดาวน์โหลดไฟล์
router.get('/:token/reports/:reportId/file', async (req, res, next) => {
    try {
        const resolved = await store.projects.resolveToken(req.params.token);
        if (!resolved) return res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ' });
        const r = await store.projects.getAgencyReport(resolved.project.id, req.params.token, req.params.reportId);
        if (!r || r.kind !== 'file') return res.status(404).json({ status: 'error', message: 'ไม่พบไฟล์' });
        const fp = path.join(UPLOAD_DIR, r.filename);
        if (!fs.existsSync(fp)) return res.status(404).json({ status: 'error', message: 'ไฟล์หายไป' });
        res.sendFile(fp);
    } catch (err) { next(err); }
});

// DELETE /api/agency/:token/reports/:reportId — เอเจนซี่ลบของตัวเองได้ (เผื่อส่งผิดไฟล์)
router.delete('/:token/reports/:reportId', async (req, res, next) => {
    try {
        const resolved = await store.projects.resolveToken(req.params.token);
        if (!resolved) return res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ' });
        const gone = await store.projects.removeAgencyReport(resolved.project.id, req.params.token, req.params.reportId);
        if (!gone) return res.status(404).json({ status: 'error', message: 'ไม่พบรายการ' });
        if (gone.kind === 'file' && gone.filename) {
            const fp = path.join(UPLOAD_DIR, gone.filename);
            try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch { /* ลบไฟล์ไม่ได้ก็ปล่อย ข้อมูลถูกลบไปแล้ว */ }
        }
        res.json({ status: 'success', data: gone });
    } catch (err) { next(err); }
});

// ---------- แชทกับทีม ----------
// GET /api/agency/:token/messages
router.get('/:token/messages', async (req, res, next) => {
    try {
        const r = await store.projects.resolveToken(req.params.token);
        if (!r) return res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ' });
        const data = await store.projects.listAgencyMessages(r.project.id, req.params.token);
        if (!data) return res.status(404).json({ status: 'error', message: 'ไม่พบห้องแชท' });
        res.json({ status: 'success', data });
    } catch (err) { next(err); }
});

// POST /api/agency/:token/messages — ข้อความ (+ รูป 1 ใบ)
router.post('/:token/messages', onlyMultipart(requireLiveLink), (req, res, next) => {
    if (!String(req.headers['content-type'] || '').startsWith('multipart/')) return next();
    chatImage.fields([{ name: 'image', maxCount: 1 }, { name: 'thumb', maxCount: 1 }])(req, res, err => {
        if (err) return res.status(400).json({ status: 'error', message: err.message });
        next();
    });
}, async (req, res, next) => {
    try {
        const r = await store.projects.resolveToken(req.params.token);
        if (!r) { dropUploads(req); return res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ' }); }
        const text = String(req.body.text || '').trim();
        const full = req.files && req.files.image && req.files.image[0];
        const thumb = req.files && req.files.thumb && req.files.thumb[0];
        if (!text && !full) { dropUploads(req); return res.status(400).json({ status: 'error', message: 'พิมพ์ข้อความ หรือแนบรูปอย่างน้อยหนึ่งอย่าง' }); }
        const row = await store.projects.addAgencyMessage(r.project.id, req.params.token, {
            from: 'agency',
            by: r.link.name || 'เอเจนซี่',
            text,
            image: full ? { filename: full.filename, original: full.originalname, size: full.size } : null,
            thumb: thumb ? { filename: thumb.filename, original: thumb.originalname, size: thumb.size } : null
        });
        if (!row) { dropUploads(req); return res.status(404).json({ status: 'error', message: 'ไม่พบห้องแชท' }); }
        chatHub.broadcast(req.params.token);   // เด้งให้ทุกคนที่เปิดห้องอยู่รู้ทันที
        res.status(201).json({ status: 'success', data: row });
    } catch (err) { dropUploads(req); next(err); }
});

// POST /api/agency/:token/messages/read — บอกว่าอ่านถึงตอนนี้แล้ว
router.post('/:token/messages/read', async (req, res, next) => {
    try {
        const r = await store.projects.resolveToken(req.params.token);
        if (!r) return res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ' });
        await store.projects.markAgencyRead(r.project.id, req.params.token, 'agency');
        res.json({ status: 'success' });
    } catch (err) { next(err); }
});

// GET /api/agency/:token/messages/:msgId/image
// :which = image (รูปเต็ม ตอนกดขยาย) | thumb (รูปย่อ ที่โชว์ในแชท)
router.get('/:token/messages/:msgId/:which(image|thumb)', async (req, res, next) => {
    try {
        const r = await store.projects.resolveToken(req.params.token);
        if (!r) return res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ' });
        const img = await store.projects.getAgencyMessageImage(r.project.id, req.params.token, req.params.msgId, req.params.which);
        if (!img) return res.status(404).json({ status: 'error', message: 'ไม่พบรูป' });
        const fp = path.join(UPLOAD_DIR, img.filename);
        if (!fs.existsSync(fp)) return res.status(404).json({ status: 'error', message: 'ไฟล์หายไป' });
        // รูปในข้อความไม่มีวันเปลี่ยน (URL ผูกกับ id ข้อความ) เก็บ cache ยาวไปเลย
        // เปิดแชทซ้ำจะได้ไม่ต้องวิ่งถาม server ใหม่ทุกรูป
        res.set('Cache-Control', 'public, max-age=31536000, immutable');
        res.sendFile(fp);
    } catch (err) { next(err); }
});

// GET /api/agency/:token/stream — ช่องแจ้งว่ามีข้อความใหม่ (ใช้ร่วมกันทั้งทีมและเอเจนซี่)
// ส่งแค่สัญญาณ ไม่มีเนื้อข้อความ ระดับความลับจึงเท่ากับตัวลิงก์เอเจนซี่เอง
router.get('/:token/stream', async (req, res, next) => {
    try {
        const r = await store.projects.resolveToken(req.params.token);
        if (!r) return res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ' });
        chatHub.subscribe(req.params.token, req, res);
    } catch (err) { next(err); }
});

// PATCH /api/agency/:token/messages/:msgId — แก้ข้อความของตัวเอง
router.patch('/:token/messages/:msgId', async (req, res, next) => {
    try {
        const r = await store.projects.resolveToken(req.params.token);
        if (!r) return res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ' });
        const text = String(req.body.text || '').trim();
        if (!text) return res.status(400).json({ status: 'error', message: 'ข้อความว่างไม่ได้ — ถ้าจะเอาออกให้กดลบแทน' });
        const out = await store.projects.editAgencyMessage(r.project.id, req.params.token, req.params.msgId, 'agency', text);
        if (out.error === 404) return res.status(404).json({ status: 'error', message: 'ไม่พบข้อความ' });
        if (out.error === 403) return res.status(403).json({ status: 'error', message: 'แก้ได้เฉพาะข้อความของตัวเอง' });
        if (out.error === 410) return res.status(410).json({ status: 'error', message: 'ข้อความนี้ถูกลบไปแล้ว' });
        chatHub.broadcast(req.params.token);
        res.json({ status: 'success', data: out.data });
    } catch (err) { next(err); }
});

// DELETE /api/agency/:token/messages/:msgId — ลบข้อความของตัวเอง
router.delete('/:token/messages/:msgId', async (req, res, next) => {
    try {
        const r = await store.projects.resolveToken(req.params.token);
        if (!r) return res.status(404).json({ status: 'error', message: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ' });
        const out = await store.projects.deleteAgencyMessage(r.project.id, req.params.token, req.params.msgId, 'agency');
        if (out.error === 404) return res.status(404).json({ status: 'error', message: 'ไม่พบข้อความ' });
        if (out.error === 403) return res.status(403).json({ status: 'error', message: 'ลบได้เฉพาะข้อความของตัวเอง' });
        (out.files || []).forEach(f => {
            const fp = path.join(UPLOAD_DIR, f);
            try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch { /* ลบไฟล์ไม่ได้ก็ปล่อย ข้อมูลถูกลบไปแล้ว */ }
        });
        chatHub.broadcast(req.params.token);
        res.json({ status: 'success', data: out.data });
    } catch (err) { next(err); }
});

module.exports = router;
