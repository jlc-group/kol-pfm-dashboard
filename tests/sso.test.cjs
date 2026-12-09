const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { once } = require('node:events');

// เข้าสู่ระบบด้วย JLC SSO (8 ธ.ค. 2026) · server จริง + store จำลอง + SSO จำลอง (ไม่ต่อฐาน ไม่เรียก sso.jlcgroup.co)
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = crypto.randomBytes(48).toString('hex');
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kol-sso-test-'));
process.env.BEAUTERRY_PFM_SYNC_ENABLED = 'false';
process.env.WEBOOSTX_PFM_SYNC_ENABLED = 'false';
const SRC = path.join(__dirname, '../server/src');
const pg = require(require.resolve('pg', { paths: [SRC] }));
const noRealDb = () => { throw new Error('Unexpected real database connection in sso test'); };
pg.Pool.prototype.connect = async function () { noRealDb(); };
pg.Client.prototype.connect = async function () { noRealDb(); };
const { pool } = require(path.join(SRC, 'config/db'));
pool.query = async () => noRealDb();
pool.connect = async () => noRealDb();

const store = require(path.join(SRC, 'store'));
const jwt = require(require.resolve('jsonwebtoken', { paths: [SRC] }));
const bcrypt = require(require.resolve('bcryptjs', { paths: [SRC] }));
const app = require(path.join(SRC, 'app'));

// ---------- store จำลอง ----------
const HASH = bcrypt.hashSync('right-pass-1', 4);
let ACCOUNTS, LOGS, nextId;
const base0 = { status: 'active', is_active: true, team_id: 2, team_name: 'Team A', brands: ['Jernis'], agency_tokens: [], password_hash: HASH, sso_id: null, sso_email: null };
function reset() {
    ACCOUNTS = {
        1: { ...base0, id: 1, username: 'admin1', role: 'admin', team_id: 1, team_name: 'Admin' },
        2: { ...base0, id: 2, username: 'mook', role: 'member' },
        3: { ...base0, id: 3, username: 'agencyA', role: 'agency', team_id: null, team_name: null, agency_tokens: ['tok1'] },
        4: { ...base0, id: 4, username: 'linked', role: 'manager', sso_id: 'sub-linked', sso_email: 'linked@jlcgroup.co' },
        5: { ...base0, id: 5, username: 'gone', role: 'member', is_active: false, sso_id: 'sub-gone' },
        6: { ...base0, id: 6, username: 'ssoonly', role: 'member', password_hash: null, sso_id: 'sub-ssoonly' }
    };
    LOGS = [];
    nextId = 100;
}
reset();
const pub = u => { const { password_hash, ...safe } = u; return { ...safe }; };
store.users.findById = async id => (ACCOUNTS[Number(id)] ? { ...ACCOUNTS[Number(id)] } : null);
store.users.findByUsername = async name => { const u = Object.values(ACCOUNTS).find(x => x.username === name); return u ? { ...u } : null; };
store.users.findBySsoId = async sub => { const u = Object.values(ACCOUNTS).find(x => x.sso_id === sub); return u ? { ...u } : null; };
store.users.listWithTeam = async () => Object.values(ACCOUNTS).map(pub);
store.users.create = async u => {
    if (Object.values(ACCOUNTS).some(x => x.username === u.username)) { const e = new Error('dup'); e.code = '23505'; throw e; }
    const row = { ...base0, team_id: null, team_name: null, ...u, id: nextId++, is_active: true };
    ACCOUNTS[row.id] = row;
    return pub(row);
};
store.users.linkSso = async (id, { sso_id, sso_email }) => {
    const u = ACCOUNTS[Number(id)];
    if (!u) return { error: 'not_found' };
    if (u.sso_id && u.sso_id !== sso_id) return { error: 'has_other' };
    if (Object.values(ACCOUNTS).some(x => x.sso_id === sso_id && x.id !== u.id)) return { error: 'already_linked' };
    u.sso_id = sso_id; u.sso_email = sso_email;
    return { ok: true };
};
store.users.update = async (id, fields) => { Object.assign(ACCOUNTS[Number(id)], fields); return pub(ACCOUNTS[Number(id)]); };
store.users.unlinkSso = async id => { const u = ACCOUNTS[Number(id)]; if (!u || !u.sso_id) return false; u.sso_id = null; u.sso_email = null; return true; };
store.activity.log = async e => { LOGS.push(e); return e; };

// ---------- SSO จำลอง ----------
// code -> userinfo ที่จะตอบ (null = ไม่มีสิทธิ์เปิดแอป → 404)
const CODES = new Map();
let TOKEN_CALLS = [];
const sso = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
        if (req.method === 'POST' && req.url === '/oauth/token') {
            const b = JSON.parse(body || '{}');
            TOKEN_CALLS.push(b);
            if (b.client_secret !== 'test-secret' || !CODES.has(b.code)) { res.writeHead(400); return res.end('{}'); }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ access_token: `at-${b.code}`, token_type: 'Bearer', expires_in: 3600 }));
        }
        if (req.method === 'GET' && req.url === '/oauth/userinfo') {
            const code = String(req.headers.authorization || '').replace('Bearer at-', '');
            const info = CODES.get(code);
            if (!info) { res.writeHead(404); return res.end('{}'); }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ is_active: true, ...info }));
        }
        res.writeHead(404); res.end();
    });
});

let server, base;
before(async () => {
    sso.listen(0, '127.0.0.1'); await once(sso, 'listening');
    server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
    for (const s of [server, sso]) { if (s) { s.closeAllConnections(); await new Promise(r => s.close(r)); } }
    const until = Date.now() + 3000;
    while (process.getActiveResourcesInfo().includes('TCPSocketWrap') && Date.now() < until) await new Promise(r => setTimeout(r, 10));
    await new Promise(r => setTimeout(r, 300));
    await pool.end().catch(() => {});
    fs.rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true });
});

function ssoEnv(mode = 'all') {
    process.env.SSO_BASE_URL = `http://127.0.0.1:${sso.address().port}`;
    process.env.SSO_CLIENT_ID = 'kol-test';
    process.env.SSO_CLIENT_SECRET = 'test-secret';
    process.env.SSO_REDIRECT_URI = 'https://kol.example/api/auth/sso/callback';
    process.env.AUTH_PASSWORD_MODE = mode;
}
function ssoOff() {
    for (const k of ['SSO_BASE_URL', 'SSO_CLIENT_ID', 'SSO_CLIENT_SECRET', 'SSO_REDIRECT_URI', 'AUTH_PASSWORD_MODE']) delete process.env[k];
}
beforeEach(() => { reset(); CODES.clear(); TOKEN_CALLS = []; ssoEnv('all'); });

const tokenOf = id => jwt.sign({ id, username: ACCOUNTS[id].username, role: ACCOUNTS[id].role }, process.env.JWT_SECRET, { expiresIn: '1h' });
const cookieOf = res => {
    const c = (res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')]).find(x => x && x.startsWith('kol_sso_nonce=') && !x.startsWith('kol_sso_nonce=;'));
    return c ? c.split(';')[0] : null;
};

// เริ่ม login → คืน { state, cookie }
async function startLogin() {
    const r = await fetch(base + '/api/auth/sso/start', { redirect: 'manual' });
    assert.equal(r.status, 302);
    const loc = new URL(r.headers.get('location'));
    assert.equal(loc.pathname, '/oauth/authorize');
    assert.equal(loc.searchParams.get('client_id'), 'kol-test');
    assert.equal(loc.searchParams.get('redirect_uri'), 'https://kol.example/api/auth/sso/callback');
    return { state: loc.searchParams.get('state'), cookie: cookieOf(r) };
}
async function startLink(uid) {
    const r = await fetch(base + '/api/auth/sso/link-start', { method: 'POST', headers: { Authorization: `Bearer ${tokenOf(uid)}` } });
    const j = await r.json();
    if (r.status !== 200) return { status: r.status, message: j.message };
    return { status: 200, state: new URL(j.url).searchParams.get('state'), cookie: cookieOf(r) };
}
async function callback({ state, cookie, code }) {
    const q = new URLSearchParams({ ...(code ? { code } : {}), ...(state ? { state } : {}) });
    const r = await fetch(`${base}/api/auth/sso/callback?${q}`, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} });
    assert.equal(r.status, 302);
    const loc = r.headers.get('location');
    assert.ok(loc.startsWith('/sso/complete'), loc);
    const u = new URL(loc, 'http://x');
    const token = new URLSearchParams(u.hash.slice(1)).get('token');
    return { error: u.searchParams.get('error'), linked: u.searchParams.get('linked'), token, claims: token ? jwt.verify(token, process.env.JWT_SECRET) : null };
}
const passwordLogin = (username, password = 'right-pass-1') => fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password })
});

test('config: ตั้ง SSO ไม่ครบ = ปิด และโหมดรหัสผ่านเป็น all เสมอ (กันล็อกทุกคนออก)', async () => {
    ssoOff();
    process.env.AUTH_PASSWORD_MODE = 'agency_only';
    let j = await (await fetch(base + '/api/auth/sso/config')).json();
    assert.deepEqual(j.data, { enabled: false, password_mode: 'all', directory: false });
    assert.equal((await passwordLogin('mook')).status, 200);
    ssoEnv('agency_only');
    j = await (await fetch(base + '/api/auth/sso/config')).json();
    assert.deepEqual(j.data, { enabled: true, password_mode: 'agency_only', directory: false });
});

test('login: บัญชีที่ผูกแล้ว ได้ JWT ของ users.id เดิม · ส่ง client secret จาก server', async () => {
    const s = await startLogin();
    assert.ok(s.cookie);
    CODES.set('c1', { sub: 'sub-linked', email: 'linked@jlcgroup.co', name: 'Linked' });
    const r = await callback({ ...s, code: 'c1' });
    assert.equal(r.error, null);
    assert.equal(r.claims.id, 4);
    assert.equal(r.claims.role, 'manager');
    assert.equal(TOKEN_CALLS[0].client_secret, 'test-secret');
    assert.equal(TOKEN_CALLS[0].redirect_uri, 'https://kol.example/api/auth/sso/callback');
    // token ใช้กับ API ได้เหมือน token จากรหัสผ่าน · /me บอกว่าผูกแล้ว ไม่ส่ง sso_id ออกไป
    const me = await (await fetch(base + '/api/auth/me', { headers: { Authorization: `Bearer ${r.token}` } })).json();
    assert.equal(me.user.id, 4);
    assert.equal(me.user.sso_linked, true);
    assert.equal(me.user.has_password, true);
    assert.equal('sso_id' in me.user, false);
});

test('login: คนใหม่ = สร้างบัญชี pending 1 แถว (ไม่เดาจับคู่คนเดิม) · ล็อกอินซ้ำไม่สร้างเพิ่ม', async () => {
    CODES.set('n1', { sub: 'sub-new', email: 'Mook@jlcgroup.co', name: 'มุก ใหม่' });
    const r = await callback({ ...(await startLogin()), code: 'n1' });
    assert.equal(r.error, null);
    const created = ACCOUNTS[r.claims.id];
    assert.ok(r.claims.id >= 100, 'ต้องเป็นแถวใหม่ ไม่ใช่ mook เดิม (id 2)');
    assert.equal(created.status, 'pending');
    assert.equal(created.role, 'member');
    assert.deepEqual(created.brands, []);
    assert.equal(created.password_hash, null);
    assert.equal(created.sso_id, 'sub-new');
    assert.equal(created.username, 'mook-2', 'username ชนกับ mook เดิม (ไม่สนตัวพิมพ์) → เติม -2');
    assert.equal(created.full_name, 'มุก ใหม่');
    const before = Object.keys(ACCOUNTS).length;
    CODES.set('n2', { sub: 'sub-new', email: 'mook@jlcgroup.co', name: 'มุก ใหม่' });
    const again = await callback({ ...(await startLogin()), code: 'n2' });
    assert.equal(again.claims.id, r.claims.id);
    assert.equal(Object.keys(ACCOUNTS).length, before);
    // pending เปิดข้อมูลไม่ได้ (กติกาเดิม)
    const data = await fetch(base + '/api/kols', { headers: { Authorization: `Bearer ${r.token}` } });
    assert.equal(data.status, 403);
});

test('login: ไม่มีสิทธิ์เปิดแอปใน SSO → no_access ไม่สร้าง user', async () => {
    const before = Object.keys(ACCOUNTS).length;
    const r = await callback({ ...(await startLogin()), code: 'unknown-code' });
    assert.equal(r.error, 'state');   // code ไม่ผ่านที่ /oauth/token
    CODES.set('na', null);            // แลก token ผ่าน แต่ userinfo ตอบ 404 (ไม่มีสิทธิ์เปิดแอป / บัญชีถูกปิด)
    const r2 = await callback({ ...(await startLogin()), code: 'na' });
    assert.equal(r2.error, 'no_access');
    assert.equal(r2.token, null);
    assert.equal(Object.keys(ACCOUNTS).length, before);
});

test('login: บัญชีถูกปิด / เอเจนซี่ ที่มี sso_id → ปฏิเสธ ไม่ออก token', async () => {
    CODES.set('g', { sub: 'sub-gone' });
    assert.equal((await callback({ ...(await startLogin()), code: 'g' })).error, 'account_disabled');
    ACCOUNTS[3].sso_id = 'sub-agency';
    CODES.set('a', { sub: 'sub-agency' });
    const r = await callback({ ...(await startLogin()), code: 'a' });
    assert.equal(r.error, 'agency_password');
    assert.equal(r.token, null);
});

test('state: ไม่มี cookie / cookie ไม่ตรง / state ปลอม / ผู้ใช้กดยกเลิก → ไม่ออก token', async () => {
    CODES.set('c1', { sub: 'sub-linked' });
    const s = await startLogin();
    assert.equal((await callback({ state: s.state, code: 'c1' })).error, 'state');
    assert.equal((await callback({ state: s.state, cookie: 'kol_sso_nonce=wrong', code: 'c1' })).error, 'state');
    const forged = jwt.sign({ purpose: 'kol_sso', nonce: 'n', mode: 'login' }, 'not-the-secret');
    assert.equal((await callback({ state: forged, cookie: 'kol_sso_nonce=n', code: 'c1' })).error, 'state');
    const expired = jwt.sign({ purpose: 'kol_sso', nonce: 'n', mode: 'login', exp: Math.floor(Date.now() / 1000) - 5 }, process.env.JWT_SECRET);
    assert.equal((await callback({ state: expired, cookie: 'kol_sso_nonce=n', code: 'c1' })).error, 'state');
    const r = await fetch(`${base}/api/auth/sso/callback?error=access_denied&state=${s.state}`, { redirect: 'manual', headers: { Cookie: s.cookie } });
    assert.equal(r.headers.get('location'), '/sso/complete?error=cancelled');
    assert.equal(TOKEN_CALLS.length, 0, 'ไม่ผ่านด่าน state ต้องไม่ไปแลก code');
});

test('link: ผูกเข้าแถวเดิม users.id ไม่เปลี่ยน + ลงประวัติ · แล้ว SSO login ได้ id เดิม', async () => {
    const s = await startLink(2);
    assert.equal(s.status, 200);
    CODES.set('l1', { sub: 'sub-mook', email: 'mook@jlcgroup.co' });
    const r = await callback({ ...s, code: 'l1' });
    assert.equal(r.linked, '1');
    assert.equal(r.token, null, 'ผูกบัญชีไม่ออก token ใหม่');
    assert.equal(ACCOUNTS[2].sso_id, 'sub-mook');
    assert.ok(LOGS.some(l => l.user_id === 2 && /ผูกบัญชี JLC SSO/.test(l.summary)));
    CODES.set('l2', { sub: 'sub-mook' });
    assert.equal((await callback({ ...(await startLogin()), code: 'l2' })).claims.id, 2);
});

test('link: sub ของคนอื่น → already_linked · เอเจนซี่ผูกไม่ได้ · ผูกแล้วกดซ้ำ 409', async () => {
    const s = await startLink(2);
    CODES.set('l1', { sub: 'sub-linked' });
    assert.equal((await callback({ ...s, code: 'l1' })).error, 'already_linked');
    assert.equal(ACCOUNTS[2].sso_id, null);
    assert.equal((await startLink(3)).status, 403);
    assert.equal((await startLink(4)).status, 409);
    const anon = await fetch(base + '/api/auth/sso/link-start', { method: 'POST' });
    assert.equal(anon.status, 401);
});

test('link: state ของการผูกใช้กับเบราว์เซอร์อื่นไม่ได้ (nonce อยู่ใน cookie ของคนกด)', async () => {
    const s = await startLink(2);
    const other = await startLogin();
    CODES.set('l1', { sub: 'sub-attacker' });
    assert.equal((await callback({ state: s.state, cookie: other.cookie, code: 'l1' })).error, 'state');
    assert.equal(ACCOUNTS[2].sso_id, null);
});

test('agency_only: พนักงานใช้รหัสผ่านไม่ได้ (USE_SSO) · เอเจนซี่ได้ · สมัครปิด 410 · admin สร้างได้แค่เอเจนซี่', async () => {
    ssoEnv('agency_only');
    const m = await passwordLogin('mook');
    assert.equal(m.status, 403);
    assert.equal((await m.json()).code, 'USE_SSO');
    const wrong = await passwordLogin('mook', 'wrong-pass-1');
    assert.equal(wrong.status, 401, 'รหัสผิดยังตอบ 401 เหมือนเดิม (ไม่บอกใบ้)');
    const a = await passwordLogin('agencyA');
    assert.equal(a.status, 200);
    const reg = await fetch(base + '/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'newone', password: 'abcdefgh1' }) });
    assert.equal(reg.status, 410);
    const mk = role => fetch(base + '/api/users', {
        method: 'POST', headers: { Authorization: `Bearer ${tokenOf(1)}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: `u-${role}`, password: 'abcdefgh1', role })
    });
    assert.equal((await mk('member')).status, 400);
    assert.equal((await mk('agency')).status, 201);
    const pw = await fetch(base + '/api/auth/password', {
        method: 'PUT', headers: { Authorization: `Bearer ${tokenOf(2)}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ current_password: 'right-pass-1', new_password: 'another-pass-2' })
    });
    assert.equal(pw.status, 403);
    // แก้ชื่อที่แสดงยังได้ · ชื่อล็อกอินไม่ได้
    const nick = await fetch(base + '/api/auth/profile', {
        method: 'PUT', headers: { Authorization: `Bearer ${tokenOf(2)}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ nickname: 'มุกมุก' })
    });
    assert.equal(nick.status, 200);
    const uname = await fetch(base + '/api/auth/profile', {
        method: 'PUT', headers: { Authorization: `Bearer ${tokenOf(2)}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'mook2', current_password: 'right-pass-1' })
    });
    assert.equal(uname.status, 403);
});

test('บัญชีที่ไม่มีรหัสผ่าน (เกิดจาก SSO) ส่งรหัสผ่านมา → 401 ไม่ใช่ 500 · เปลี่ยนรหัสไม่ได้', async () => {
    const r = await passwordLogin('ssoonly', 'anything-1');
    assert.equal(r.status, 401);
    const pw = await fetch(base + '/api/auth/password', {
        method: 'PUT', headers: { Authorization: `Bearer ${tokenOf(6)}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ current_password: 'anything-1', new_password: 'another-pass-2' })
    });
    assert.equal(pw.status, 403);
    const me = await (await fetch(base + '/api/auth/me', { headers: { Authorization: `Bearer ${tokenOf(6)}` } })).json();
    assert.equal(me.user.has_password, false);
});

test('admin: รายชื่อผู้ใช้บอก sso_linked ไม่ส่ง sso_id · ยกเลิกการผูกได้ + ลงประวัติ · member ทำไม่ได้', async () => {
    const list = await (await fetch(base + '/api/users', { headers: { Authorization: `Bearer ${tokenOf(1)}` } })).json();
    const linked = list.data.find(u => u.id === 4);
    assert.equal(linked.sso_linked, true);
    assert.equal(linked.sso_email, 'linked@jlcgroup.co');
    assert.equal('sso_id' in linked, false);
    assert.equal(list.data.find(u => u.id === 2).sso_linked, false);
    const no = await fetch(base + '/api/users/4/sso', { method: 'DELETE', headers: { Authorization: `Bearer ${tokenOf(2)}` } });
    assert.equal(no.status, 403);
    const ok = await fetch(base + '/api/users/4/sso', { method: 'DELETE', headers: { Authorization: `Bearer ${tokenOf(1)}` } });
    assert.equal(ok.status, 200);
    assert.equal(ACCOUNTS[4].sso_id, null);
    assert.ok(LOGS.some(l => /ยกเลิกการผูก JLC SSO/.test(l.summary)));
    const again = await fetch(base + '/api/users/4/sso', { method: 'DELETE', headers: { Authorization: `Bearer ${tokenOf(1)}` } });
    assert.equal(again.status, 409);
});

test('SSO app role SUPERUSER = admin ของ KOL: คนใหม่ได้ admin ใช้งานได้ทันที · คนเดิมถูกยกเป็น admin · ไม่ลดสิทธิ์', async () => {
    CODES.set('su1', { sub: 'sub-boss', email: 'boss@jlcgroup.co', name: 'Boss', app_role: 'SUPERUSER' });
    const r = await callback({ ...(await startLogin()), code: 'su1' });
    const boss = ACCOUNTS[r.claims.id];
    assert.equal(boss.role, 'admin');
    assert.equal(boss.status, 'active');
    const kols = await fetch(base + '/api/users', { headers: { Authorization: `Bearer ${r.token}` } });
    assert.equal(kols.status, 200, 'admin จาก SSO เปิดหน้า admin ได้');
    // คนเดิม (manager ที่ผูกแล้ว) ล็อกอินพร้อม SUPERUSER → admin + ลงประวัติ
    CODES.set('su2', { sub: 'sub-linked', app_role: 'SUPERUSER' });
    await callback({ ...(await startLogin()), code: 'su2' });
    assert.equal(ACCOUNTS[4].role, 'admin');
    assert.ok(LOGS.some(l => l.user_id === 4 && /SUPERUSER/.test(l.summary)));
    // ไม่มี SUPERUSER แล้ว ไม่ถูกลดสิทธิ์
    CODES.set('su3', { sub: 'sub-linked', app_role: 'USER' });
    await callback({ ...(await startLogin()), code: 'su3' });
    assert.equal(ACCOUNTS[4].role, 'admin');
    // ผูกบัญชีพร้อม SUPERUSER → ยกบัญชีเดิมเป็น admin (id เดิม)
    const s = await startLink(2);
    CODES.set('su4', { sub: 'sub-mook', app_role: 'SUPERUSER' });
    assert.equal((await callback({ ...s, code: 'su4' })).linked, '1');
    assert.equal(ACCOUNTS[2].role, 'admin');
});

test('SSO ปิดอยู่: /start และ callback ตอบ disabled · โหมด all พนักงานใช้รหัสผ่านได้ตามเดิม', async () => {
    ssoOff();
    const r = await fetch(base + '/api/auth/sso/start', { redirect: 'manual' });
    assert.equal(r.headers.get('location'), '/sso/complete?error=disabled');
    ssoEnv('all');
    assert.equal((await passwordLogin('mook')).status, 200);
    assert.equal((await passwordLogin('admin1')).status, 200);
});
