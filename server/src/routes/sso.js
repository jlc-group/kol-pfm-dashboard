const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const store = require('../store');
const { authenticate } = require('../middleware/auth');
const { cleanUsername, usernameTaken } = require('../data/userNames');
const sso = require('../services/sso');

// ===== เข้าสู่ระบบด้วย JLC SSO (8 ธ.ค. 2026) =====
// โหมด login: หาคนจาก users.sso_id → ออก JWT ตัวเดียวกับ /api/auth/login
//             ไม่เจอ = สร้างบัญชีใหม่สถานะ pending (แทนหน้าสมัคร) — ห้ามเดาจับคู่คนเดิมจากชื่อ / username
// โหมด link:  คนที่ล็อกอินอยู่ผูกบัญชี SSO เข้าแถวเดิมของตัวเอง (users.id ไม่เปลี่ยน)
// เอเจนซี่ไม่ใช้ SSO — ล็อกอินด้วยรหัสผ่านเหมือนเดิม (Joe ตัดสิน 8 ธ.ค. 2026)
//
// กัน CSRF / ล็อกอินใส่บัญชีคนอื่น: state = JWT อายุ 10 นาที (nonce + mode + uid)
// และ nonce เดียวกันอยู่ใน cookie httpOnly ของเบราว์เซอร์ที่กดเริ่ม — callback ต้องตรงทั้งสองอย่าง
// ผลลัพธ์ส่งกลับหน้าเว็บที่ /sso/complete — token อยู่หลัง # (ไม่ไปอยู่ใน log ของ server / Cloudflare)

const router = express.Router();
const COOKIE = 'kol_sso_nonce';
const COOKIE_PATH = '/api/auth/sso';
const STATE_TTL_SEC = 600;
const DONE = '/sso/complete';

const secureCookie = () => process.env.NODE_ENV === 'production';
function setNonceCookie(res, nonce) {
    res.append('Set-Cookie', `${COOKIE}=${nonce}; Path=${COOKIE_PATH}; Max-Age=${STATE_TTL_SEC}; HttpOnly; SameSite=Lax${secureCookie() ? '; Secure' : ''}`);
}
function clearNonceCookie(res) {
    res.append('Set-Cookie', `${COOKIE}=; Path=${COOKIE_PATH}; Max-Age=0; HttpOnly; SameSite=Lax${secureCookie() ? '; Secure' : ''}`);
}
function readNonceCookie(req) {
    for (const part of String(req.headers.cookie || '').split(';')) {
        const i = part.indexOf('=');
        if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
    }
    return null;
}

function newState(res, mode, uid) {
    const nonce = crypto.randomBytes(24).toString('base64url');
    setNonceCookie(res, nonce);
    return jwt.sign({ purpose: 'kol_sso', nonce, mode, ...(uid ? { uid } : {}) }, process.env.JWT_SECRET,
        { algorithm: 'HS256', expiresIn: STATE_TTL_SEC });
}
function readState(req) {
    const cookie = readNonceCookie(req);
    if (!cookie || typeof req.query.state !== 'string') return null;
    try {
        const s = jwt.verify(req.query.state, process.env.JWT_SECRET, { algorithms: ['HS256'] });
        const a = Buffer.from(String(s.nonce || '')), b = Buffer.from(cookie);
        if (s.purpose !== 'kol_sso' || a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
        if (s.mode !== 'login' && s.mode !== 'link') return null;
        return s;
    } catch { return null; }
}

const done = (res, params) => res.redirect(302, `${DONE}?${new URLSearchParams(params)}`);
const fail = (res, code) => done(res, { error: code });

function signLogin(user) {
    return jwt.sign(
        { id: user.id, username: user.username, role: user.role, team_id: user.team_id },
        process.env.JWT_SECRET,
        { expiresIn: process.env.SSO_JWT_EXPIRES_IN || '12h' }
    );
}

// username ของบัญชีใหม่จาก SSO = อีเมลส่วนหน้า @ (ชนกันเติม -2, -3 …) · ไม่มีอีเมล = sso-<sub 8 ตัว>
function usernameBase(info) {
    const local = String(info.email || '').split('@')[0].replace(/[^A-Za-z0-9._-]/g, '');
    const base = local.length >= 3 ? local : `sso-${info.sub.replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}`;
    return base.slice(0, 34);
}
async function createPendingUser(info) {
    const users = await store.users.listWithTeam();
    const base = usernameBase(info);
    for (let i = 1; i <= 50; i++) {
        const name = i === 1 ? base : `${base}-${i}`;
        const u = cleanUsername(name);
        if (u.error || usernameTaken(users, null, u.value)) continue;
        try {
            return await store.users.create({
                username: u.value, password_hash: null, full_name: info.name || null,
                role: 'member', brands: [], agency_tokens: [], status: 'pending',
                sso_id: info.sub, sso_email: info.email
            });
        } catch (err) {
            if (err.code !== '23505') throw err;
            // sub เดียวกันล็อกอินซ้อนกันพอดี — อีกคำขอสร้างไปแล้ว ใช้แถวนั้น
            const again = await store.users.findBySsoId(info.sub);
            if (again) return again;
        }
    }
    throw new Error('Could not allocate username for SSO user');
}

// SSO app role SUPERUSER = admin ของ KOL (Joe สั่ง 8 ธ.ค. 2026 · แบบเดียวกับ WePartner)
// ให้สิทธิ์จาก SSO admin ที่เดียวได้ · เพิ่มอย่างเดียว ไม่ลดสิทธิ์อัตโนมัติ (ถอด admin ทำที่หน้า Users)
async function promoteSuperuser(user, info) {
    if (!info.superuser || user.role === 'agency') return user;
    if (user.role === 'admin' && (user.status || 'active') === 'active') return user;
    await store.users.update(user.id, { role: 'admin', status: 'active' });
    await logActivity(user, `ได้สิทธิ์ผู้ดูแลระบบจาก JLC SSO (SUPERUSER)${info.email ? ` · ${info.email}` : ''}`);
    return { ...user, role: 'admin', status: 'active' };
}

async function logActivity(user, summary) {
    try {
        await store.activity.log({ user_id: user.id, team_id: user.team_id || null, action: 'update', project_id: null, project_name: null, summary });
    } catch { /* บันทึกประวัติพลาดไม่ขวางการล็อกอิน */ }
}

// GET /api/auth/sso/config — หน้า Login ใช้ตัดสินว่าจะโชว์ปุ่ม SSO / ฟอร์มรหัสผ่านแบบไหน
router.get('/config', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ status: 'success', data: { enabled: sso.ssoConfig().enabled, password_mode: sso.passwordMode() } });
});

// GET /api/auth/sso/start — ปุ่ม "เข้าด้วย JLC SSO"
router.get('/start', (req, res) => {
    if (!sso.ssoConfig().enabled) return fail(res, 'disabled');
    res.redirect(302, sso.authorizeUrl(newState(res, 'login')));
});

// POST /api/auth/sso/link-start — คนที่ล็อกอินด้วยรหัสผ่านอยู่ กดผูกบัญชี JLC SSO (ตอบ url ให้หน้าเว็บพาไป)
router.post('/link-start', authenticate, (req, res) => {
    if (!sso.ssoConfig().enabled) return res.status(503).json({ status: 'error', message: 'ยังไม่ได้เปิดใช้ JLC SSO' });
    const me = req.account;
    if (me.role === 'agency') return res.status(403).json({ status: 'error', message: 'บัญชีเอเจนซี่ใช้รหัสผ่านเหมือนเดิม ไม่ต้องผูก JLC SSO' });
    if (me.sso_id) return res.status(409).json({ status: 'error', message: 'บัญชีนี้ผูก JLC SSO แล้ว' });
    res.json({ status: 'success', url: sso.authorizeUrl(newState(res, 'link', me.id)) });
});

// GET /api/auth/sso/callback — SSO ส่งกลับมาพร้อม code + state
router.get('/callback', async (req, res, next) => {
    clearNonceCookie(res);
    try {
        if (req.query.error) return fail(res, 'cancelled');
        if (!sso.ssoConfig().enabled) return fail(res, 'disabled');
        const state = readState(req);
        if (!state) return fail(res, 'state');
        if (typeof req.query.code !== 'string' || !req.query.code) return fail(res, 'state');

        let info;
        try {
            info = await sso.fetchUserinfo(await sso.exchangeCode(req.query.code));
        } catch (err) {
            return fail(res, err.code === 'SSO_CODE' ? 'state' : 'sso_unreachable');
        }
        if (!info) return fail(res, 'no_access');

        if (state.mode === 'link') {
            const me = await store.users.findById(state.uid);
            if (!me || me.is_active === false || me.role === 'agency') return fail(res, 'link_denied');
            const r = await store.users.linkSso(me.id, { sso_id: info.sub, sso_email: info.email });
            if (r.error === 'already_linked') return fail(res, 'already_linked');
            if (r.error === 'has_other') return fail(res, 'has_other');
            if (!r.ok) return fail(res, 'link_denied');
            await logActivity(me, `ผูกบัญชี JLC SSO${info.email ? ` (${info.email})` : ''}`);
            await promoteSuperuser(me, info);
            return done(res, { linked: '1' });
        }

        let user = await store.users.findBySsoId(info.sub);
        if (user) {
            if (user.is_active === false) return fail(res, 'account_disabled');
            if (user.role === 'agency') return fail(res, 'agency_password');
        } else {
            user = await createPendingUser(info);
            await logActivity(user, `สมัครผ่าน JLC SSO${info.email ? ` (${info.email})` : ''} — รออนุมัติ`);
        }
        user = await promoteSuperuser(user, info);
        res.redirect(302, `${DONE}#token=${encodeURIComponent(signLogin(user))}`);
    } catch (err) {
        // ผู้ใช้มาจากการ redirect ของเบราว์เซอร์ — ตอบเป็นหน้าแจ้งผล ไม่ใช่ JSON error
        console.error(`SSO callback failed (${err.code || err.name || 'error'})`);
        fail(res, 'server');
    }
});

module.exports = router;
