const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { once } = require('node:events');

// เพิ่มพนักงานจาก JLC SSO ในหน้า Users (9 ธ.ค. 2026) · server จริง + store จำลอง + SSO app-access จำลอง
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = crypto.randomBytes(48).toString('hex');
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kol-sso-dir-test-'));
process.env.BEAUTERRY_PFM_SYNC_ENABLED = 'false';
process.env.WEBOOSTX_PFM_SYNC_ENABLED = 'false';
const SRC = path.join(__dirname, '../server/src');
const pg = require(require.resolve('pg', { paths: [SRC] }));
const noRealDb = () => { throw new Error('Unexpected real database connection in sso-directory test'); };
pg.Pool.prototype.connect = async function () { noRealDb(); };
pg.Client.prototype.connect = async function () { noRealDb(); };
const { pool } = require(path.join(SRC, 'config/db'));
pool.query = async () => noRealDb();
pool.connect = async () => noRealDb();

const store = require(path.join(SRC, 'store'));
const jwt = require(require.resolve('jsonwebtoken', { paths: [SRC] }));
const app = require(path.join(SRC, 'app'));

const KEY = 'k'.repeat(40);
const U1 = '11111111-1111-4111-8111-111111111111';   // คนใหม่
const U2 = '22222222-2222-4222-8222-222222222222';   // มีบัญชี KOL แล้ว
const U3 = '33333333-3333-4333-8333-333333333333';   // SUPERUSER ใน SSO
let ACCOUNTS, LOGS, nextId, SSO_PEOPLE, SSO_CALLS;
const base0 = { status: 'active', is_active: true, team_id: 2, team_name: 'Reviewer', brands: [], agency_tokens: [], password_hash: 'x', sso_id: null, sso_email: null };
function reset() {
    ACCOUNTS = {
        1: { ...base0, id: 1, username: 'boss', role: 'admin', team_id: 1, team_name: 'Admin', sso_email: 'boss@jlc.co' },
        2: { ...base0, id: 2, username: 'mook', role: 'member', sso_id: U2, sso_email: 'mook@jlc.co' },
        3: { ...base0, id: 3, username: 'su', role: 'admin', sso_id: U3, sso_email: 'su@jlc.co' },
        4: { ...base0, id: 4, username: 'plain', role: 'member' }
    };
    LOGS = []; nextId = 100; SSO_CALLS = [];
    SSO_PEOPLE = {
        [U1]: { id: U1, email: 'Napat.New@gmail.com', name: 'นภัส ใหม่', employeeCode: 'JLC-1030', position: 'Marketing Executive', department: 'Operations', isActive: true, allowed: false, appAccess: null },
        [U2]: { id: U2, email: 'mook@jlc.co', name: 'มุก', employeeCode: 'JLC-1013', isActive: true, allowed: true, appAccess: { allowed: true, appRole: 'USER' } },
        [U3]: { id: U3, email: 'su@jlc.co', name: 'ซู', employeeCode: 'JLC-1042', isActive: true, allowed: true, appAccess: { allowed: true, appRole: 'SUPERUSER' } }
    };
}
reset();
const pub = u => { const { password_hash, ...safe } = u; return { ...safe }; };
store.users.findById = async id => (ACCOUNTS[Number(id)] ? { ...ACCOUNTS[Number(id)] } : null);
store.users.findBySsoId = async sub => { const u = Object.values(ACCOUNTS).find(x => x.sso_id === sub); return u ? { ...u } : null; };
store.users.listWithTeam = async () => Object.values(ACCOUNTS).map(pub);
store.users.create = async u => { const row = { ...base0, team_name: null, ...u, id: nextId++ }; ACCOUNTS[row.id] = row; return pub(row); };
store.users.update = async (id, f) => { Object.assign(ACCOUNTS[Number(id)], f); return pub(ACCOUNTS[Number(id)]); };
store.users.remove = async id => { if (!ACCOUNTS[Number(id)]) return false; delete ACCOUNTS[Number(id)]; return true; };
store.activity.log = async e => { LOGS.push(e); return e; };

// SSO /api/service/app-access จำลอง — ต้องส่ง key ถูก
const sso = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
        const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
        if (req.headers['x-service-app-key'] !== KEY) return send(401, { success: false, error: { code: 'UNAUTHORIZED' } });
        const u = new URL(req.url, 'http://x');
        SSO_CALLS.push({ method: req.method, path: u.pathname, body: body ? JSON.parse(body) : null });
        if (req.method === 'GET' && u.pathname === '/api/service/app-access/users/search') {
            const q = u.searchParams.get('search').toLowerCase();
            return send(200, { success: true, data: { users: Object.values(SSO_PEOPLE).filter(p => (p.name + p.email + p.employeeCode).toLowerCase().includes(q)) } });
        }
        const m = u.pathname.match(/^\/api\/service\/app-access\/users\/([0-9a-f-]+)$/);
        const p = m && SSO_PEOPLE[m[1]];
        if (!p) return send(404, { success: false, error: { code: 'USER_NOT_FOUND' } });
        if (req.method === 'GET') return send(200, { success: true, data: { clientId: 'kol', ...p } });
        if (req.method === 'PUT') { p.allowed = true; p.appAccess = { allowed: true, appRole: p.appAccess?.appRole || 'USER' }; return send(200, { success: true, data: { changed: true } }); }
        if (req.method === 'DELETE') {
            if (p.appAccess && p.appAccess.appRole === 'SUPERUSER') return send(409, { success: false, error: { code: 'SUPERUSER_REVOCATION_FORBIDDEN' } });
            p.allowed = false; p.appAccess = null; return send(200, { success: true, data: { revoked: true } });
        }
        send(404, {});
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
beforeEach(() => {
    reset();
    process.env.SSO_BASE_URL = `http://127.0.0.1:${sso.address().port}`;
    process.env.SSO_CLIENT_ID = 'kol';
    process.env.SSO_CLIENT_SECRET = 's';
    process.env.SSO_REDIRECT_URI = 'https://kol.example/api/auth/sso/callback';
    process.env.SSO_APP_ACCESS_KEY = KEY;
});

const tokenOf = id => jwt.sign({ id, username: ACCOUNTS[id].username, role: ACCOUNTS[id].role }, process.env.JWT_SECRET, { expiresIn: '1h' });
const req = (uid, method, p, body) => fetch(base + '/api' + p, {
    method, headers: { Authorization: `Bearer ${tokenOf(uid)}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
});

test('ค้นหา: admin ค้นได้ · บอกคนที่มีบัญชี KOL แล้ว · member ค้นไม่ได้ · คำสั้นเกิน 400', async () => {
    const r = await req(1, 'GET', '/users/sso-search?q=jlc');
    assert.equal(r.status, 200);
    const { data } = await r.json();
    const fresh = data.find(p => p.id === U1);
    assert.equal(fresh.email, 'napat.new@gmail.com');
    assert.equal(fresh.employee_code, 'JLC-1030');
    assert.equal(fresh.kol_user, null);
    assert.equal(data.find(p => p.id === U2).kol_user.username, 'mook');
    assert.equal((await req(4, 'GET', '/users/sso-search?q=jlc')).status, 403);
    assert.equal((await req(1, 'GET', '/users/sso-search?q=j')).status, 400);
});

test('ไม่ได้ตั้ง SSO_APP_ACCESS_KEY: ค้นตอบ 503 · config บอก directory=false', async () => {
    delete process.env.SSO_APP_ACCESS_KEY;
    assert.equal((await req(1, 'GET', '/users/sso-search?q=jlc')).status, 503);
    const cfg = await (await fetch(base + '/api/auth/sso/config')).json();
    assert.equal(cfg.data.directory, false);
});

test('เพิ่มจาก SSO: ให้สิทธิ์ใน SSO ก่อน แล้วสร้างบัญชีผูก SSO ใช้งานได้ทันที ไม่มีรหัสผ่าน · ชื่อ/อีเมลจาก SSO ไม่ใช่จากหน้าเว็บ', async () => {
    const r = await req(1, 'POST', '/users/from-sso', { sso_user_id: U1, role: 'member', team_id: 2, brands: ['Jernis'], nickname: 'นภัส', name: 'ปลอม', email: 'fake@x.com' });
    assert.equal(r.status, 201);
    const row = Object.values(ACCOUNTS).find(u => u.sso_id === U1);
    assert.equal(row.username, 'napat.new');
    assert.equal(row.full_name, 'นภัส ใหม่');
    assert.equal(row.sso_email, 'napat.new@gmail.com');
    assert.equal(row.status, 'active');
    assert.equal(row.password_hash, null);
    assert.equal(row.nickname, 'นภัส');
    assert.deepEqual(row.brands, ['Jernis']);
    assert.equal(row.team_id, 2);
    const put = SSO_CALLS.find(c => c.method === 'PUT');
    assert.ok(put && put.path.endsWith(U1));
    assert.equal(put.body.actorEmail, 'boss@jlc.co');
    assert.ok(LOGS.some(l => /เพิ่มผู้ใช้จาก JLC SSO/.test(l.summary)));
});

test('เพิ่มจาก SSO: คนที่มีบัญชี KOL แล้ว 409 · ไม่พบใน SSO 404 · agency ไม่ได้ · member ทำไม่ได้', async () => {
    assert.equal((await req(1, 'POST', '/users/from-sso', { sso_user_id: U2, role: 'member' })).status, 409);
    assert.equal((await req(1, 'POST', '/users/from-sso', { sso_user_id: '99999999-9999-4999-8999-999999999999', role: 'member' })).status, 404);
    assert.equal((await req(1, 'POST', '/users/from-sso', { sso_user_id: U1, role: 'agency' })).status, 400);
    assert.equal((await req(4, 'POST', '/users/from-sso', { sso_user_id: U1, role: 'member' })).status, 403);
    assert.equal(Object.values(ACCOUNTS).some(u => u.sso_id === U1), false);
    assert.equal(SSO_CALLS.some(c => c.method === 'PUT'), false, 'ไม่ผ่านการตรวจ = ไม่ให้สิทธิ์ใน SSO');
});

test('ปิดบัญชี → ถอนสิทธิ์ใน SSO · เปิดคืน → ให้สิทธิ์คืน · SUPERUSER ไม่ถูกถอน (บอกผลกลับ)', async () => {
    let r = await (await req(1, 'PUT', '/users/2', { is_active: false })).json();
    assert.equal(r.sso_access, 'revoked');
    assert.equal(SSO_PEOPLE[U2].allowed, false);
    r = await (await req(1, 'PUT', '/users/2', { is_active: true })).json();
    assert.equal(r.sso_access, 'granted');
    assert.equal(SSO_PEOPLE[U2].allowed, true);
    r = await (await req(1, 'PUT', '/users/3', { is_active: false })).json();
    assert.equal(r.sso_access, 'superuser_kept');
    assert.equal(ACCOUNTS[3].is_active, false, 'ใน KOL ยังปิดได้ตามปกติ');
    // แก้อย่างอื่นที่ไม่ใช่ is_active ไม่แตะ SSO · บัญชีไม่ผูก SSO ไม่แตะ SSO
    const before = SSO_CALLS.length;
    r = await (await req(1, 'PUT', '/users/2', { full_name: 'มุก' })).json();
    assert.equal(r.sso_access, undefined);
    r = await (await req(1, 'PUT', '/users/4', { is_active: false })).json();
    assert.equal(r.sso_access, undefined);
    assert.equal(SSO_CALLS.length, before);
});

test('ลบบัญชีที่ผูก SSO → ถอนสิทธิ์ใน SSO · SSO ล่มก็ยังลบใน KOL ได้ (sso_access=failed)', async () => {
    let r = await (await req(1, 'DELETE', '/users/2')).json();
    assert.equal(r.sso_access, 'revoked');
    assert.equal(ACCOUNTS[2], undefined);
    ACCOUNTS[5] = { ...base0, id: 5, username: 'x', role: 'member', sso_id: U1 };
    process.env.SSO_APP_ACCESS_KEY = 'wrong-key-'.repeat(4);
    r = await (await req(1, 'DELETE', '/users/5')).json();
    assert.equal(r.status, 'success');
    assert.equal(r.sso_access, 'failed');
});
