const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');

// Platform ต่อกลุ่มของลิงก์เอเจนซี่ (30 พ.ย. 2026)
// ผู้ใช้: "เอเจนซี่ดู 5 กลุ่ม เป็น TikTok ทั้งหมด แต่มีอยู่ 1 กลุ่มที่ต้องการให้ดู Facebook ด้วย"
// link.platforms = ค่ากลางของทุกกลุ่ม · link.group_platforms = { key: [ทั้งชุดของกลุ่มนั้น] } ตั้งเฉพาะกลุ่มที่ต่าง
// ทั้งหมดใช้ข้อมูลจำลอง ไม่แตะฐานข้อมูลจริง
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = crypto.randomBytes(48).toString('hex');
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kol-group-plats-'));
const SRC = path.join(__dirname, '../server/src');

const pg = require(require.resolve('pg', { paths: [SRC] }));
const noRealDb = () => { throw new Error('Unexpected real database connection in agency-group-platforms test'); };
pg.Pool.prototype.connect = async function () { noRealDb(); };
pg.Client.prototype.connect = async function () { noRealDb(); };
const { pool } = require(path.join(SRC, 'config/db'));
pool.query = async () => noRealDb();
pool.connect = async () => noRealDb();

const store = require(path.join(SRC, 'store'));
const logic = require(path.join(SRC, 'store/logic'));
const jwt = require(require.resolve('jsonwebtoken', { paths: [SRC] }));
const app = require(path.join(SRC, 'app'));

let web;
let server, base;
const adminToken = jwt.sign({ id: 7, role: 'admin', team_id: 1 }, process.env.JWT_SECRET);
const agToken = jwt.sign({ id: 9, role: 'agency' }, process.env.JWT_SECRET);
const ADMIN = { id: 7, username: 'fixture', role: 'admin', team_id: 1, is_active: true, status: 'active' };
const AGENCY = { id: 9, username: 'ag', role: 'agency', status: 'active', is_active: true, agency_tokens: ['tok1'] };
let who = ADMIN;

// 5 กลุ่ม: กลุ่ม 1, 3, 4 TikTok อย่างเดียว · กลุ่ม 2 และ 5 มี TikTok + Facebook (เหมือนภาพที่ผู้ใช้ส่งมา)
const G = [
    { key: 'g1', platforms: ['TikTok'], products: ['L3'], allocations: [{ platform: 'TikTok', kols: 10 }] },
    { key: 'g2', platforms: ['TikTok', 'Facebook'], products: ['L3', 'L8A'], allocations: [{ platform: 'TikTok', kols: 10 }, { platform: 'Facebook', kols: 5 }],
        blocks: [{ platform: 'TikTok', products: ['L3'] }, { platform: 'Facebook', products: ['L8A'] }] },
    { key: 'g3', platforms: ['TikTok'], products: ['L10'], allocations: [{ platform: 'TikTok', kols: 3 }] },
    { key: 'g4', platforms: ['Facebook'], products: ['L20'], allocations: [{ platform: 'Facebook', kols: 6 }] },
    { key: 'g5', platforms: ['Facebook', 'TikTok'], products: ['L23'], allocations: [{ platform: 'Facebook', kols: 10 }, { platform: 'TikTok', kols: 15 }] }
];
const project = { id: 80, name: 'แคมเปญ', brand: "Jula's Herb", team_id: 1, campaign_type: 'kol', status: 'Active', ad_groups: G };
// ลิงก์ที่ server resolve แล้ว: TikTok ทุกกลุ่ม · กลุ่ม 2 ทำ Facebook ด้วย
const RAW_LINK = { token: 'tok1', name: 'เอเจนซี่ A', groups: ['g1', 'g2', 'g5'], products: [], platforms: ['TikTok'], group_platforms: { g2: ['TikTok', 'Facebook'] }, kol_count: 0 };
const resolvedLink = () => {
    const gs = G.filter(g => RAW_LINK.groups.includes(g.key));
    const sc = logic.linkScopeByGroup(RAW_LINK, gs);
    return { ...structuredClone(RAW_LINK), platforms: sc.all, group_platforms: sc.byGroup, reports: [], scoped: true };
};
let subs = {};
let added = [], written = [], addLinkCalls = [], updLinkCalls = [], binds = [];
let addLinkError = null, updLinkError = null;

before(async () => {
    web = await import(pathToFileURL(path.join(__dirname, '../client/src/data/adGroups.js')).href);
    store.users.findById = async id => (Number(id) === 9 ? { ...AGENCY } : { ...who });
    store.users.bindAgencyToken = async (...a) => { binds.push(a); };
    store.users.unbindAgencyToken = async (...a) => { binds.push(['unbind', ...a]); };
    store.projects.findByIdFull = async id => (String(id) === '80' ? structuredClone(project) : null);
    store.projects.listAgencyLinks = async id => (String(id) === '80' ? [structuredClone(RAW_LINK)] : []);
    store.projects.addAgencyLink = async (id, name, token, opts) => {
        addLinkCalls.push(structuredClone(opts));
        if (addLinkError) throw addLinkError;
        return { token, name: name || 'เอเจนซี่ 1', ...structuredClone(opts) };
    };
    store.projects.updateAgencyLink = async (id, token, fields) => {
        updLinkCalls.push(JSON.parse(JSON.stringify(fields)));
        if (updLinkError) throw updLinkError;
        if (String(token) !== 'tok1') return null;
        return { ...structuredClone(RAW_LINK), ...JSON.parse(JSON.stringify(fields)) };
    };
    store.projects.resolveToken = async token => (token === 'tok1' ? { project: structuredClone(project), link: resolvedLink() } : null);
    store.submissions.listByProject = async () => [];
    store.submissions.get = async id => (subs[id] ? structuredClone(subs[id]) : null);
    store.submissions.addPerson = async f => { added.push(structuredClone(f)); return [{ ...f, id: 100 + added.length }]; };
    store.submissions.update = async (subId, pid, fields) => { written.push(structuredClone(fields)); return { ...subs[subId], ...fields }; };
    store.submissions.updatePerson = store.submissions.update;
    store.activity.log = async () => {};
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    // รอซ็อกเก็ตปิดจริงก่อนจบ — ไม่งั้น --test-force-exit (build.cjs ตอน deploy) บน Windows แครช libuv UV_HANDLE_CLOSING
    const until = Date.now() + 3000;
    while (process.getActiveResourcesInfo().includes('TCPSocketWrap') && Date.now() < until) await new Promise(r => setTimeout(r, 10));
    await new Promise(r => setTimeout(r, 300));
    await pool.end();
    fs.rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true });
});
beforeEach(() => {
    who = ADMIN; added = []; written = []; addLinkCalls = []; updLinkCalls = []; binds = []; addLinkError = null; updLinkError = null;
    subs = {
        55: { id: 55, project_id: 80, agency_token: 'tok1', account_name: 'น้องเอ', status: 'submitted', group_key: 'g1', platform: 'TikTok' },
        56: { id: 56, project_id: 80, agency_token: 'tok1', account_name: 'น้องบี', status: 'submitted', group_key: 'g2', platform: 'TikTok' },
        57: { id: 57, project_id: 80, agency_token: 'tok1', account_name: 'น้องซี', status: 'submitted', group_key: 'g5', platform: 'Facebook' }
    };
});

const call = (method, url, body, token) => fetch(base + url, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body)
});
const person = over => ({ account_name: 'kol_x', platform: 'TikTok', group_key: 'g1', content_type: 'Review', link_account: 'https://www.tiktok.com/@kol_x', followers: 50000, ...over });

// ---------------- สูตร (server) ----------------
test('linkPlatformsForGroup: ตั้งเฉพาะกลุ่ม → ค่ากลาง ∩ กลุ่ม → ทุก Platform ของกลุ่ม · ไม่ตรงเลย = ทั้งกลุ่ม · เรียงตามกลุ่ม', () => {
    const f = logic.linkPlatformsForGroup;
    const link = { platforms: ['TikTok'], group_platforms: { g2: ['Facebook', 'TikTok'] } };
    assert.deepEqual(f(link, G[0]), ['TikTok']);
    assert.deepEqual(f(link, G[1]), ['TikTok', 'Facebook'], 'กลุ่ม 2 ทำ Facebook ด้วย (เรียงตาม Platform ของกลุ่ม)');
    assert.deepEqual(f(link, G[4]), ['TikTok'], 'กลุ่ม 5 มี Facebook แต่ไม่ได้ตั้ง = ตามค่ากลาง');
    assert.deepEqual(f(link, G[3]), ['Facebook'], 'ค่ากลาง TikTok แต่กลุ่มมีแค่ Facebook = ทั้งกลุ่ม (พฤติกรรมเดิมของหน้าเอเจนซี่)');
    assert.deepEqual(f({ platforms: [] }, G[4]), ['Facebook', 'TikTok'], 'ไม่ได้ตั้งค่ากลาง = ทุก Platform ของกลุ่ม');
    assert.deepEqual(f({ platforms: ['TikTok'], group_platforms: { g2: ['Facebook'] } }, G[1]), ['Facebook'], 'ตั้งเฉพาะกลุ่ม = แทนค่ากลาง (ไม่ใช่บวกเพิ่ม)');
    assert.deepEqual(f({ platforms: ['TikTok'], group_platforms: { g1: ['Facebook'] } }, G[0]), ['TikTok'], 'ค่าที่ค้าง (กลุ่มไม่มีแล้ว) ไม่มีผล');
    assert.deepEqual(f({ platforms: ['TikTok'], group_platforms: ['x'] }, G[1]), ['TikTok'], 'map รูปแบบผิด = ไม่มี');
    assert.deepEqual(f(null, G[0]), ['TikTok']);
    assert.deepEqual(f(link, null), []);
});

test('linkScopeByGroup: ค่าต่อกลุ่ม + ชุดรวม (ป้ายหัวหน้า / ตัวกรอง)', () => {
    const sc = logic.linkScopeByGroup({ platforms: ['TikTok'], group_platforms: { g2: ['TikTok', 'Facebook'] } }, [G[0], G[1], G[4]]);
    assert.deepEqual(sc.byGroup, { g1: ['TikTok'], g2: ['TikTok', 'Facebook'], g5: ['TikTok'] });
    assert.deepEqual(sc.all, ['TikTok', 'Facebook']);
    assert.deepEqual(logic.linkScopeByGroup({}, []), { byGroup: {}, all: [] });
});

test('checkLinkGroupPlatforms: ไม่ส่ง = ไม่แตะ · null = ล้าง · กลุ่มที่ไม่ได้เลือกตัดทิ้ง · Platform ที่กลุ่มไม่มี = บอกเลขกลุ่ม', () => {
    const c = logic.checkLinkGroupPlatforms;
    assert.deepEqual(c(undefined, ['g1'], G), { value: undefined });
    assert.deepEqual(c(null, ['g1'], G), { value: {} });
    assert.ok(c('x', ['g1'], G).error);
    assert.ok(c([], ['g1'], G).error);
    assert.ok(c({ g2: 'Facebook' }, ['g2'], G).error, 'ค่าต้องเป็น array');
    assert.deepEqual(c({ g2: ['Facebook', 'TikTok', 'Facebook', ' '], g3: ['TikTok'], gx: ['X'], g5: [] }, ['g2', 'g5'], G),
        { value: { g2: ['TikTok', 'Facebook'] } }, 'เรียงตามกลุ่ม · ตัดซ้ำ/ว่าง · ตัดกลุ่มที่ไม่ได้เลือก · ค่าว่างไม่เก็บ');
    assert.deepEqual(c({ g1: ['Facebook'] }, ['g1'], G), { error: 'กลุ่มที่ 1 ไม่มี Facebook — เลือกได้: TikTok' });
});

// ---------------- สูตรหน้าเว็บต้องตรงกับ server ----------------
test('หน้าเว็บ linkPlatformsForGroup ตรงกับ server ทุกกรณี · hasCustomGroupPlatforms', () => {
    const links = [
        { platforms: ['TikTok'], group_platforms: { g2: ['Facebook', 'TikTok'] } },
        { platforms: [], group_platforms: { g5: ['Facebook'] } },
        { platforms: ['Facebook'] },
        { platforms: ['TikTok'], group_platforms: { g1: ['Facebook'], g4: ['TikTok'] } },
        {}
    ];
    for (const l of links) for (const g of G) {
        assert.deepEqual(web.linkPlatformsForGroup(l, g), logic.linkPlatformsForGroup(l, g), JSON.stringify(l) + ' ' + g.key);
    }
    assert.equal(web.hasCustomGroupPlatforms(links[0], G[1]), true);
    assert.equal(web.hasCustomGroupPlatforms(links[0], G[0]), false);
    assert.equal(web.hasCustomGroupPlatforms(links[3], G[0]), false, 'ค่าที่ค้าง (กลุ่มไม่มี Facebook) ไม่นับว่าตั้ง');
});

test('หน้าเอเจนซี่ agencyGroupPlatforms: ใช้ค่าที่ server คิดให้ · server รุ่นเก่า (ไม่มี map) = สูตรเดิม', () => {
    const scope = { platforms: ['TikTok', 'Facebook'], group_platforms: { g1: ['TikTok'], g2: ['TikTok', 'Facebook'], g5: ['TikTok'] } };
    assert.deepEqual(web.agencyGroupPlatforms(scope, G[0]), ['TikTok']);
    assert.deepEqual(web.agencyGroupPlatforms(scope, G[1]), ['TikTok', 'Facebook']);
    assert.deepEqual(web.agencyGroupPlatforms(scope, G[4]), ['TikTok'], 'กลุ่ม 5 ไม่เห็น Facebook แม้ชุดรวมมี Facebook');
    // server ยังไม่รีสตาร์ต: ไม่มี group_platforms → ชุดรวม ∩ กลุ่ม (เหมือนก่อนแก้)
    assert.deepEqual(web.agencyGroupPlatforms({ platforms: ['TikTok'] }, G[4]), ['TikTok']);
    assert.deepEqual(web.agencyGroupPlatforms({ platforms: [] }, G[4]), ['Facebook', 'TikTok']);
    assert.deepEqual(web.agencyGroupPlatforms({ platforms: ['TikTok'] }, G[3]), ['Facebook'], 'ไม่ตรงเลย = ทั้งกลุ่ม (เดิม contentCells([]) ก็โชว์ทั้งกลุ่ม)');
    assert.deepEqual(web.agencyGroupPlatforms(undefined, G[1]), ['TikTok', 'Facebook']);
});

test('kolInScope นับตาม Platform ต่อกลุ่ม · ไม่ส่ง map = เหมือนเดิม', () => {
    const keys = ['g1', 'g2', 'g5'];
    assert.equal(web.kolInScope(G, keys, ['TikTok']), 10 + 10 + 15, 'เดิม: TikTok ทุกกลุ่ม');
    assert.equal(web.kolInScope(G, keys, ['TikTok'], { g2: ['TikTok', 'Facebook'] }), 10 + 15 + 15, 'กลุ่ม 2 นับ Facebook 5 คนด้วย');
    assert.equal(web.kolInScope(G, keys, [], { g5: ['Facebook'] }), 10 + 15 + 10, 'ค่ากลางว่าง: กลุ่ม 5 นับแค่ Facebook');
    assert.equal(web.kolInScope(G, ['g4'], ['TikTok']), 6, 'ค่ากลางไม่ตรงกับกลุ่มเลย = นับทั้งกลุ่ม');
});

// ---------------- ทีมสร้าง / แก้ลิงก์ ----------------
test('POST agency-links: ส่ง group_platforms ต่อให้ store (ตัด/เรียงแล้ว) · Platform ที่กลุ่มไม่มี = 400 ไม่สร้าง', async () => {
    let r = await call('POST', '/api/projects/80/agency-links',
        { name: 'A', groups: ['g1', 'g2'], platforms: ['TikTok'], group_platforms: { g2: ['Facebook', 'TikTok'], g5: ['Facebook'] } }, adminToken);
    assert.equal(r.status, 201, await r.clone().text());
    assert.deepEqual(addLinkCalls.at(-1).group_platforms, { g2: ['TikTok', 'Facebook'] });
    r = await call('POST', '/api/projects/80/agency-links', { name: 'A', groups: ['g1'], platforms: ['TikTok'], group_platforms: { g1: ['Facebook'] } }, adminToken);
    assert.equal(r.status, 400);
    assert.match((await r.json()).message, /กลุ่มที่ 1 ไม่มี Facebook/);
    assert.equal(addLinkCalls.length, 1, 'ไม่เรียก store');
    // ไม่ส่งมาเลย (หน้าเว็บรุ่นเก่า) = undefined
    r = await call('POST', '/api/projects/80/agency-links', { name: 'B', groups: ['g1'], platforms: ['TikTok'] }, adminToken);
    assert.equal(r.status, 201);
    assert.equal(addLinkCalls.at(-1).group_platforms, undefined);
});

test('POST agency-links: ฐานยังไม่มีคอลัมน์ (ยังไม่ setup-db) = 409 บอกให้ติดต่อผู้ดูแล', async () => {
    addLinkError = Object.assign(new Error('ระบบยังไม่พร้อมเก็บ Platform แยกต่อกลุ่ม (รอเพิ่มช่องในฐานข้อมูล) — ติดต่อผู้ดูแลระบบ'), { code: 'GROUP_PLATFORMS_COLUMN_MISSING' });
    const r = await call('POST', '/api/projects/80/agency-links', { name: 'A', groups: ['g2'], group_platforms: { g2: ['Facebook'] } }, adminToken);
    assert.equal(r.status, 409);
    const j = await r.json();
    assert.equal(j.code, 'GROUP_PLATFORMS_COLUMN_MISSING');
    assert.match(j.message, /ยังไม่พร้อม/);
});

test('PUT agency-links: ไม่ส่ง groups = ตรวจกับกลุ่มเดิมของลิงก์ · ผิด = 400 ก่อนเปลี่ยนบัญชีที่ผูก · ไม่ส่ง group_platforms = undefined', async () => {
    let r = await call('PUT', '/api/projects/80/agency-links/tok1', { group_platforms: { g5: ['Facebook'], g3: ['TikTok'] } }, adminToken);
    assert.equal(r.status, 200, await r.clone().text());
    assert.deepEqual(updLinkCalls.at(-1).group_platforms, { g5: ['Facebook'] }, 'g3 ไม่ได้อยู่ในลิงก์ — ตัดทิ้ง');
    r = await call('PUT', '/api/projects/80/agency-links/tok1', { agency_user_id: 9, groups: ['g1'], group_platforms: { g1: ['Facebook'] } }, adminToken);
    assert.equal(r.status, 400);
    assert.deepEqual(binds, [], 'ไม่แตะบัญชีที่ผูก');
    r = await call('PUT', '/api/projects/80/agency-links/tok1', { group_platforms: {} }, adminToken);
    assert.equal(r.status, 200);
    assert.deepEqual(updLinkCalls.at(-1).group_platforms, {}, '{} = ล้าง');
    r = await call('PUT', '/api/projects/80/agency-links/tok1', { kol_count: 5 }, adminToken);
    assert.equal(r.status, 200);
    assert.equal('group_platforms' in updLinkCalls.at(-1), false, 'ไม่ส่ง = ไม่แตะของเดิม');
    r = await call('PUT', '/api/projects/80/agency-links/nope', { group_platforms: { g2: ['TikTok'] } }, adminToken);
    assert.equal(r.status, 404);
});

// ---------------- หน้าเอเจนซี่ ----------------
test('GET /api/agency/:token: agency_scope มี group_platforms ที่คิดแล้ว + platforms เป็นชุดรวม', async () => {
    who = AGENCY;
    const r = await call('GET', '/api/agency/tok1', undefined, agToken);
    assert.equal(r.status, 200);
    const sc = (await r.json()).data.agency_scope;
    assert.deepEqual(sc.group_platforms, { g1: ['TikTok'], g2: ['TikTok', 'Facebook'], g5: ['TikTok'] });
    assert.deepEqual(sc.platforms, ['TikTok', 'Facebook']);
});

test('เอเจนซี่ส่งรายชื่อ: Facebook ในกลุ่ม 2 ได้ · Facebook ในกลุ่ม 1 / 5 ไม่ได้ (400 ไม่บันทึก) · batch ผิดคนเดียว = ไม่บันทึกเลย', async () => {
    who = AGENCY;
    let r = await call('POST', '/api/agency/tok1', person({ group_key: 'g2', platform: 'Facebook' }), agToken);
    assert.equal(r.status, 201);
    for (const g of ['g1', 'g5']) {
        r = await call('POST', '/api/agency/tok1', person({ group_key: g, platform: 'Facebook' }), agToken);
        assert.equal(r.status, 400, g);
        assert.match((await r.json()).message, /เฉพาะ TikTok/);
    }
    assert.equal(added.length, 1);
    // กลุ่มที่ไม่อยู่ในลิงก์ / ไม่ระบุกลุ่ม = ไม่ตรวจ (เหมือนเดิม)
    r = await call('POST', '/api/agency/tok1', person({ group_key: 'g3', platform: 'Facebook' }), agToken);
    assert.equal(r.status, 201);
    added = [];
    r = await call('POST', '/api/agency/tok1/batch', { items: [person({ group_key: 'g2', platform: 'Facebook' }), person({ account_name: 'b', group_key: 'g1', platform: 'Facebook' })] }, agToken);
    assert.equal(r.status, 400);
    assert.equal(added.length, 0);
    r = await call('POST', '/api/agency/tok1/batch', { items: [person({ group_key: 'g2', platform: 'Facebook' }), person({ account_name: 'b' })] }, agToken);
    assert.equal(r.status, 201);
    assert.equal(added.length, 2);
});

test('เอเจนซี่แก้รายชื่อ: ย้ายไป Platform นอกขอบเขตกลุ่ม = 400 · ส่ง Platform เดิมกลับมา = ผ่าน (แถวเก่าที่อยู่นอกขอบเขตยังแก้ช่องอื่นได้)', async () => {
    who = AGENCY;
    let r = await call('PUT', '/api/agency/tok1/submissions/55', { platform: 'Facebook' }, agToken);
    assert.equal(r.status, 400);
    assert.equal(written.length, 0);
    r = await call('PUT', '/api/agency/tok1/submissions/56', { platform: 'Facebook' }, agToken);
    assert.equal(r.status, 200, 'กลุ่ม 2 ย้ายไป Facebook ได้');
    // แถว 57 เป็น Facebook ในกลุ่ม 5 (ทีมย้ายมา / ก่อนตั้งขอบเขต) — ฟอร์มส่ง Platform เดิมกลับมาพร้อมชื่อ = ไม่บล็อก
    r = await call('PUT', '/api/agency/tok1/submissions/57', { platform: 'Facebook', account_name: 'ชื่อใหม่' }, agToken);
    assert.equal(r.status, 200);
    assert.equal(written.at(-1).account_name, 'ชื่อใหม่');
});

test('PUT agency-links: เปลี่ยนบัญชีที่ผูกหลังบันทึกลิงก์สำเร็จเท่านั้น — 409 (ฐานยังไม่มีคอลัมน์) / 404 = บัญชีไม่เปลี่ยน', async () => {
    updLinkError = Object.assign(new Error('ระบบยังไม่พร้อมเก็บ Platform แยกต่อกลุ่ม'), { code: 'GROUP_PLATFORMS_COLUMN_MISSING' });
    let r = await call('PUT', '/api/projects/80/agency-links/tok1', { agency_user_id: 9, group_platforms: { g2: ['Facebook'] } }, adminToken);
    assert.equal(r.status, 409);
    assert.deepEqual(binds, [], 'บันทึกไม่สำเร็จ = ไม่แตะบัญชีที่ผูก');
    updLinkError = null;
    r = await call('PUT', '/api/projects/80/agency-links/nope', { agency_user_id: 9 }, adminToken);
    assert.equal(r.status, 404);
    assert.deepEqual(binds, [], 'ไม่พบลิงก์ = ไม่แตะบัญชี');
    r = await call('PUT', '/api/projects/80/agency-links/tok1', { agency_user_id: 9, kol_count: 3 }, adminToken);
    assert.equal(r.status, 200);
    assert.deepEqual(binds, [['unbind', 'tok1'], [9, 'tok1']], 'สำเร็จ = ถอนของเดิมแล้วผูกใหม่');
    binds = [];
    r = await call('PUT', '/api/projects/80/agency-links/tok1', { agency_user_id: null }, adminToken);
    assert.equal(r.status, 200);
    assert.deepEqual(binds, [['unbind', 'tok1']], 'null = ถอดบัญชีออกอย่างเดียว');
});
