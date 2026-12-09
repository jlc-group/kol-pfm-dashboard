const express = require('express');
const bcrypt = require('bcryptjs');
const store = require('../store');
const { authenticate, requireRole } = require('../middleware/auth');
const { normalizeRole, STATUSES, hasBrandList } = require('../data/roles');
const { displayName, nameKey, cleanNickname, nameTaken } = require('../data/userNames');
const { passwordAllowedFor } = require('../services/sso');
const ssoDirectory = require('../services/ssoDirectory');
const { createSsoUser } = require('../data/ssoUsers');

const router = express.Router();
router.use(authenticate);

// GET /api/users/options — รายชื่อผู้ใช้แบบย่อ (ชื่อเท่านั้น) สำหรับ dropdown Owner
// ทุกคนที่ล็อกอินเรียกได้ (ไม่ใช่ข้อมูลอ่อนไหว)
router.get('/options', async (req, res, next) => {
    try {
        const all = await store.users.listWithTeam();
        // เอาเฉพาะคนที่อนุมัติแล้วและไม่ใช่บัญชีเอเจนซี่ — คนพวกนี้คือคนที่ดูแลแคมเปญได้จริง
        // ใช้ชื่อเล่นเป็นหลัก เพราะทีมเรียกกันด้วยชื่อเล่น
        const data = all
            .filter(u => u.is_active !== false && (u.status || 'active') === 'active' && u.role !== 'agency')
            .map(u => ({ id: u.id, name: u.nickname || u.full_name || u.username }))
            .sort((a, b) => a.name.localeCompare(b.name, 'th'));
        res.json({ status: 'success', data });
    } catch (err) { next(err); }
});

// GET /api/users/agency-options — บัญชีเอเจนซี่ทั้งหมด (ไว้เลือกตอนสร้างลิงก์ในหน้าแคมเปญ)
// คนในทีมที่สร้างลิงก์ได้ต้องเรียกได้ด้วย ไม่ใช่แค่ admin — ส่งไปแค่ id/ชื่อ/ลิงก์ที่ถืออยู่
router.get('/agency-options', async (req, res, next) => {
    try {
        res.json({ status: 'success', data: await store.users.listAgencies() });
    } catch (err) { next(err); }
});

// GET /api/users/pending-count — จำนวนคนที่รออนุมัติ (ไว้ทำตัวเลขแจ้งเตือนบนเมนู)
router.get('/pending-count', requireRole('admin'), async (req, res, next) => {
    try {
        res.json({ status: 'success', data: { count: await store.users.countPending() } });
    } catch (err) { next(err); }
});

// GET /api/users — รายชื่อผู้ใช้ (admin เท่านั้น)
router.get('/', requireRole('admin'), async (req, res, next) => {
    try {
        const data = (await store.users.listWithTeam()).map(u => ({ ...u, sso_linked: !!u.sso_id }));
        res.json({ status: 'success', data });
    } catch (err) { next(err); }
});

// ===== เพิ่มพนักงานจาก JLC SSO (9 ธ.ค. 2026 · admin ทุกคนทำได้) =====
// ค้นใน SSO → เลือกคน → ให้สิทธิ์เปิดแอปนี้ใน SSO (USER) + สร้างบัญชี KOL ที่ผูก SSO แล้ว ใช้งานได้ทันที ไม่มีรหัสผ่าน
// ข้อมูลคน (ชื่อ / อีเมล) server ดึงจาก SSO เองทุกครั้ง ไม่เชื่อค่าที่หน้าเว็บส่งมา

const ssoDirectoryError = (res, err) => {
    if (err.code === 'SSO_DIRECTORY_DISABLED') return res.status(503).json({ status: 'error', message: 'ยังไม่ได้ตั้งค่าการค้นรายชื่อจาก JLC SSO (SSO_APP_ACCESS_KEY)' });
    if (err.status === 404) return res.status(404).json({ status: 'error', message: 'ไม่พบคนนี้ใน JLC SSO' });
    return res.status(502).json({ status: 'error', message: 'ติดต่อ JLC SSO ไม่ได้ในตอนนี้ ลองใหม่อีกครั้ง' });
};

// GET /api/users/sso-search?q= — ค้นพนักงานใน JLC SSO (ชื่อ / อีเมล / username / รหัสพนักงาน) พร้อมบอกว่ามีบัญชี KOL แล้วไหม
router.get('/sso-search', requireRole('admin'), async (req, res, next) => {
    try {
        const q = String(req.query.q || '').trim();
        if (q.length < 2 || q.length > 100) return res.status(400).json({ status: 'error', message: 'พิมพ์อย่างน้อย 2 ตัวอักษร' });
        let people;
        try { people = await ssoDirectory.searchPeople(q, 20); }
        catch (err) { return ssoDirectoryError(res, err); }
        const bySso = new Map((await store.users.listWithTeam()).filter(u => u.sso_id).map(u => [u.sso_id, u]));
        const data = people.map(p => {
            const k = bySso.get(p.id);
            return { ...p, kol_user: k ? { id: k.id, username: k.username, name: displayName(k), role: k.role, is_active: k.is_active !== false } : null };
        });
        res.json({ status: 'success', data });
    } catch (err) { next(err); }
});

// POST /api/users/from-sso — { sso_user_id, role, team_id, brands, nickname }
router.post('/from-sso', requireRole('admin'), async (req, res, next) => {
    try {
        const b = req.body || {};
        const role = normalizeRole(b.role);
        if (role === 'agency' || b.role === 'agency') return res.status(400).json({ status: 'error', message: 'เอเจนซี่เพิ่มด้วยชื่อผู้ใช้และรหัสผ่าน ไม่ใช่จาก JLC SSO' });
        if (typeof b.sso_user_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(b.sso_user_id)) return res.status(400).json({ status: 'error', message: 'กรุณาเลือกพนักงานจากผลค้นหา' });
        const nick = cleanNickname(b.nickname === undefined ? null : b.nickname, { allowEmpty: true });
        if (nick.error) return res.status(400).json({ status: 'error', message: nick.error });

        let p;
        try { p = await ssoDirectory.getPerson(b.sso_user_id); }
        catch (err) { return ssoDirectoryError(res, err); }
        if (!p) return res.status(404).json({ status: 'error', message: 'ไม่พบคนนี้ใน JLC SSO' });

        const existing = await store.users.findBySsoId(p.id);
        if (existing) return res.status(409).json({ status: 'error', message: `${p.name} มีบัญชี KOL แล้ว (@${existing.username})` });
        const shown = nick.value || p.name;
        if (nameTaken(await store.users.listWithTeam(), null, shown)) {
            return res.status(409).json({ status: 'error', message: `มีคนใช้ชื่อ "${shown}" แล้ว — ใส่ชื่อที่แสดงให้ต่างกัน` });
        }

        // ให้สิทธิ์ใน SSO ก่อน — ไม่ได้ = ยังไม่สร้างบัญชี KOL (คนนั้นจะเข้าระบบไม่ได้อยู่ดี)
        try { await ssoDirectory.grantAccess(p.id, req.account && req.account.sso_email); }
        catch (err) {
            if (err.code === 'USER_NOT_ACTIVE') return res.status(409).json({ status: 'error', message: 'บัญชี JLC SSO ของคนนี้ถูกปิดอยู่' });
            return ssoDirectoryError(res, err);
        }
        const created = await createSsoUser({ sub: p.id, email: p.email, name: p.name }, {
            role, status: 'active', nickname: nick.value || null, team_id: b.team_id || null,
            brands: hasBrandList(role) && Array.isArray(b.brands) ? b.brands.filter(Boolean) : []
        });
        if (created.existed) return res.status(409).json({ status: 'error', message: `${p.name} มีบัญชี KOL แล้ว (@${created.username})` });
        try {
            await store.activity.log({
                user_id: req.user.id, team_id: req.user.team_id, action: 'create', project_id: null, project_name: null,
                summary: `เพิ่มผู้ใช้จาก JLC SSO: ${p.name} (${p.email}) · ${role}`
            });
        } catch { /* บันทึกประวัติพลาดไม่ขวางงานหลัก */ }
        res.status(201).json({ status: 'success', data: { ...created, sso_linked: true } });
    } catch (err) { next(err); }
});

// ปิด / ลบบัญชีที่ผูก SSO → ถอนสิทธิ์เปิดแอปนี้ใน SSO ด้วย · เปิดคืน → ให้สิทธิ์คืน (9 ธ.ค. 2026)
// พลาด / SSO ไม่ยอม (SUPERUSER ถอนได้ที่ SSO admin เท่านั้น) ไม่ขวางงานใน KOL — บอกผลกลับไปใน sso_access
async function syncSsoAccess(user, active, actorEmail) {
    if (!user || !user.sso_id || !ssoDirectory.directoryEnabled()) return null;
    try {
        if (active) { await ssoDirectory.grantAccess(user.sso_id, actorEmail); return 'granted'; }
        const r = await ssoDirectory.revokeAccess(user.sso_id, actorEmail);
        return r.skipped === 'superuser' ? 'superuser_kept' : 'revoked';
    } catch { return 'failed'; }
}

// DELETE /api/users/:id/sso — ยกเลิกการผูก JLC SSO (admin เท่านั้น · 8 ธ.ค. 2026)
// ใช้ตอนผูกผิดคน — คนนั้นล็อกอิน SSO ครั้งถัดไปจะได้บัญชีใหม่ (รออนุมัติ) ไม่ได้สิทธิ์ของบัญชีนี้
router.delete('/:id/sso', requireRole('admin'), async (req, res, next) => {
    try {
        const target = await store.users.findById(req.params.id);
        if (!target) return res.status(404).json({ status: 'error', message: 'ไม่พบผู้ใช้' });
        const ok = await store.users.unlinkSso(target.id);
        if (!ok) return res.status(409).json({ status: 'error', message: 'บัญชีนี้ยังไม่ได้ผูก JLC SSO' });
        try {
            await store.activity.log({
                user_id: req.user.id, team_id: req.user.team_id, action: 'update', project_id: null, project_name: null,
                summary: `ยกเลิกการผูก JLC SSO ของ ${displayName(target)}${target.sso_email ? ` (${target.sso_email})` : ''}`
            });
        } catch { /* บันทึกประวัติพลาดไม่ขวางงานหลัก */ }
        res.json({ status: 'success', message: 'ยกเลิกการผูก JLC SSO แล้ว' });
    } catch (err) { next(err); }
});

// POST /api/users — สร้างผู้ใช้ใหม่ (admin เท่านั้น)
router.post('/', requireRole('admin'), async (req, res, next) => {
    try {
        const { username, password, full_name, role, team_id, brands, agency_tokens } = req.body;
        if (!username || !password) {
            return res.status(400).json({ status: 'error', message: 'กรุณาระบุ username และ password' });
        }
        // ชื่อที่แสดง (ไม่บังคับ) — กติกาเดียวกับที่เจ้าของบัญชีแก้เอง (data/userNames.js · 28 ต.ค. 2026)
        const nick = cleanNickname(req.body.nickname === undefined ? null : req.body.nickname, { allowEmpty: true });
        if (nick.error) return res.status(400).json({ status: 'error', message: nick.error });
        const nickname = nick.value || null;
        const safeRole = normalizeRole(role);
        // โหมด agency_only: บัญชีรหัสผ่านสร้างได้เฉพาะเอเจนซี่ · พนักงานเข้า JLC SSO เองแล้ว admin อนุมัติ (8 ธ.ค. 2026)
        if (!passwordAllowedFor(safeRole)) {
            return res.status(400).json({ status: 'error', message: 'บัญชีพนักงานให้เข้าด้วย JLC SSO เอง แล้วอนุมัติในหน้านี้ — สร้างพร้อมรหัสผ่านได้เฉพาะเอเจนซี่' });
        }
        // ตรวจชื่อที่จะโชว์จริง (ไม่ใส่ชื่อที่แสดง = โชว์ชื่อเต็ม / username) ไม่ใช่แค่ช่องชื่อที่แสดง (ผลรีวิว 28 ต.ค. รอบ 2)
        const shown = displayName({ nickname, full_name, username: String(username).trim() });
        if (safeRole !== 'agency' && nameTaken(await store.users.listWithTeam(), null, shown)) {
            return res.status(409).json({ status: 'error', message: `มีคนใช้ชื่อ "${shown}" แล้ว — ใส่ชื่อที่แสดงให้ต่างกัน` });
        }
        const password_hash = await bcrypt.hash(password, 10);
        // member / manager เก็บแบรนด์ที่ดูได้ · admin เห็นทุกแบรนด์อยู่แล้ว ไม่ต้องเก็บรายการแบรนด์ให้สับสน
        const safeBrands = hasBrandList(safeRole) && Array.isArray(brands) ? brands.filter(Boolean) : [];
        const safeTokens = safeRole === 'agency' && Array.isArray(agency_tokens) ? agency_tokens.filter(Boolean) : [];
        // admin สร้างให้เอง = อนุมัติทันที ไม่ต้องรอ
        const data = await store.users.create({ username, password_hash, full_name, nickname, role: safeRole, team_id, brands: safeBrands, agency_tokens: safeTokens, status: 'active' });
        res.status(201).json({ status: 'success', data });
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ status: 'error', message: err.message });
        next(err);
    }
});

// PUT /api/users/:id — แก้ไขผู้ใช้ (admin เท่านั้น)
router.put('/:id', requireRole('admin'), async (req, res, next) => {
    try {
        const { username, full_name, role, team_id, is_active, password, brands, agency_tokens, status } = req.body;
        const fields = { full_name, team_id };
        if (username && String(username).trim()) fields.username = String(username).trim();
        // สถานะบัญชี: pending (รออนุมัติ) / active (อนุมัติแล้ว) / rejected (ปฏิเสธ)
        if (status && STATUSES.includes(status)) fields.status = status;
        if (role) fields.role = normalizeRole(role);
        // เปลี่ยนเป็น admin / agency = ล้างรายการแบรนด์ทิ้ง (admin เห็นทุกแบรนด์อยู่แล้ว) · member / manager เก็บแบรนด์ที่ส่งมา
        if (fields.role && !hasBrandList(fields.role)) fields.brands = [];
        else if (Array.isArray(brands)) fields.brands = brands.filter(Boolean);
        if (fields.role && fields.role !== 'agency') fields.agency_tokens = [];
        else if (Array.isArray(agency_tokens)) fields.agency_tokens = agency_tokens.filter(Boolean);
        if (typeof is_active === 'boolean') fields.is_active = is_active;
        if (password) fields.password_hash = await bcrypt.hash(password, 10);
        // ชื่อที่แสดง — Admin ตั้ง / ล้างให้ได้ ('' = กลับไปโชว์ชื่อเต็ม / username) · หน้าเว็บส่งมาเฉพาะตอน Admin แก้ช่องนี้จริง
        // (ไม่งั้นฟอร์มที่เปิดค้างไว้จะเขียนทับชื่อที่เจ้าของเพิ่งแก้เอง · ผลรีวิว 28 ต.ค.)
        if (req.body.nickname !== undefined) {
            const nick = cleanNickname(req.body.nickname, { allowEmpty: true });
            if (nick.error) return res.status(400).json({ status: 'error', message: nick.error });
            fields.nickname = nick.value;
        }
        // แก้ชื่อ (ชื่อที่แสดง / username) แล้วชื่อที่โชว์จริงเปลี่ยน → ห้ามซ้ำคนอื่น — รวมกรณีล้างชื่อที่แสดงจนกลับไปโชว์ชื่อเต็ม / username (ผลรีวิว 28 ต.ค. รอบ 2)
        // อนุมัติ / เปลี่ยนสิทธิ์ / เปิดบัญชีคืน ไม่ตรวจ (ไม่ขวางงานเดิมของ Admin) · ชื่อเดิมที่ซ้ำกันอยู่แล้วไม่ขวางการแก้ช่องอื่น
        if (fields.nickname !== undefined || fields.username) {
            const cur = await store.users.findById(req.params.id);
            if (!cur) return res.status(404).json({ status: 'error', message: 'ไม่พบผู้ใช้' });
            const next = { ...cur };
            for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null) next[k] = v;   // กติกาเดียวกับ store.users.update
            const shown = displayName(next);
            if (next.role !== 'agency' && nameKey(shown) !== nameKey(displayName(cur))
                && nameTaken(await store.users.listWithTeam(), cur.id, shown)) {
                return res.status(409).json({ status: 'error', message: `มีคนใช้ชื่อ "${shown}" แล้ว — ตั้งชื่อที่แสดงให้ต่างกัน` });
            }
        }

        const before = typeof is_active === 'boolean' ? await store.users.findById(req.params.id) : null;
        const data = await store.users.update(req.params.id, fields);
        if (!data) return res.status(404).json({ status: 'error', message: 'ไม่พบผู้ใช้' });
        const sso_access = before && (before.is_active !== false) !== is_active
            ? await syncSsoAccess(before, is_active, req.account && req.account.sso_email) : null;
        res.json({ status: 'success', data, ...(sso_access ? { sso_access } : {}) });
    } catch (err) { next(err); }
});

// DELETE /api/users/:id — ลบผู้ใช้ (admin เท่านั้น, ห้ามลบตัวเอง)
router.delete('/:id', requireRole('admin'), async (req, res, next) => {
    try {
        if (Number(req.params.id) === req.user.id) {
            return res.status(400).json({ status: 'error', message: 'ลบบัญชีตัวเองไม่ได้' });
        }
        const target = await store.users.findById(req.params.id);
        const ok = await store.users.remove(req.params.id);
        if (!ok) return res.status(404).json({ status: 'error', message: 'ไม่พบผู้ใช้' });
        const sso_access = await syncSsoAccess(target, false, req.account && req.account.sso_email);
        res.json({ status: 'success', message: 'ลบผู้ใช้แล้ว', ...(sso_access ? { sso_access } : {}) });
    } catch (err) { next(err); }
});

module.exports = router;
