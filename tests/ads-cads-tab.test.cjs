const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');

// หน้า Ads แท็บ C-ADS (ผู้ใช้สั่ง 2 ธ.ค. 2026): คลิปติดตะกร้าไปอยู่แท็บ C-ADS และช่องสถานะกดยิงแล้วเองได้
// (TikTok ของแบรนด์ PFM ปกติล็อก — สถานะมาจาก PFM) · ข้อมูลจำลองในหน่วยความจำ — ฐานข้อมูลของระบบคือ production ห้ามแตะ
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = crypto.randomBytes(48).toString('hex');
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kol-ads-cads-test-'));
process.env.BEAUTERRY_PFM_SYNC_ENABLED = 'false';
const SRC = path.join(__dirname, '../server/src');
const pg = require(require.resolve('pg', { paths: [SRC] }));
const noRealDb = () => { throw new Error('Unexpected real database connection in ads-cads-tab test'); };
pg.Pool.prototype.connect = async function () { noRealDb(); };
pg.Client.prototype.connect = async function () { noRealDb(); };
const { pool } = require(path.join(SRC, 'config/db'));
pool.query = async () => noRealDb();
pool.connect = async () => noRealDb();

const SUB = over => ({
    project_id: 91, person_key: null, clip_no: 1, platform: 'TikTok', product: 'BTA4-01', agency: 'A', status: 'confirmed',
    budget: 0, ad_spend: 0, ad_reach: 0, ad_status: 'ยังไม่ยิง', views: 0, likes: 0, comments: 0, saves: 0, shares: 0, reposts: 0,
    post_url: 'https://example.invalid/p', post_date: '2026-11-20', content_type: 'Review', gencode: '#G', id_post: null,
    perf_stamp: null, ad_synced_at: null, post_check: null, cart: null, ...over
});
// กลุ่ม gC: TikTok ชุด Review ติดตะกร้า · ชุด Unbox ไม่ติด — gN: กลุ่มไม่ใช้ Gencode แต่ติดตะกร้า — gI: Instagram ไม่ใช้ Gencode
const FIXTURE = {
    projects: [{ id: 91, name: 'Beauterry Dec', brand: 'Beauterry', team_id: 1, campaign_type: 'kol',
        ad_groups: [
            { key: 'gC', platforms: ['TikTok', 'Instagram'], platform: 'TikTok',
                blocks: [{ platform: 'TikTok', sets: [{ content_type: 'Review', cart: true }, { content_type: 'Unbox', cart: false }] }, { platform: 'Instagram', sets: [{ content_type: 'Review' }] }] },
            { key: 'gN', platforms: ['TikTok'], platform: 'TikTok', no_gencode: true,
                blocks: [{ platform: 'TikTok', sets: [{ content_type: 'Review', cart: true }] }] },
            { key: 'gI', platforms: ['Instagram'], platform: 'Instagram', no_gencode: true, blocks: [{ platform: 'Instagram', sets: [{ content_type: 'Review' }] }] }
        ] }],
    teams: [{ id: 1, name: 'ทีม' }],
    submissions: [
        SUB({ id: 1, group_key: 'gC', ad_status: 'ยิงแล้ว', ad_spend: 500, ad_reach: 1000, budget: 1000, likes: 10 }),  // ติดตะกร้า (ชุด) → C-ADS
        SUB({ id: 2, group_key: 'gC', content_type: 'Unbox', ad_spend: 300, ad_reach: 600 }),                          // ไม่ติด → ต้องยิง (ล็อก)
        SUB({ id: 3, group_key: 'gC', content_type: 'Unbox', cart: true }),                                            // รายคนติดตะกร้า → C-ADS
        SUB({ id: 4, group_key: 'gC', cart: false }),                                                                  // รายคนไม่ติด → ต้องยิง (ล็อก)
        SUB({ id: 5, group_key: 'gN', gencode: null }),                                                                // ไม่ใช้ Gencode + ติดตะกร้า → C-ADS ก่อน
        SUB({ id: 6, group_key: 'gI', platform: 'Instagram', gencode: null }),                                         // ไม่ต้องยิง
        SUB({ id: 7, group_key: 'gC', platform: 'Instagram' })                                                         // Instagram → ต้องยิง (กดเองได้)
    ]
};
const snapshot = require(path.join(SRC, 'store/pg/_snapshot'));
snapshot.loadSnapshot = async (only = Object.keys(FIXTURE)) => {
    const snap = {};
    for (const t of only) snap[t] = structuredClone(FIXTURE[t] || []);
    return snap;
};
// subContext อ่านตรงด้วย SQL — ตอบจาก FIXTURE
const base = require(path.join(SRC, 'store/pg/_base'));
base.query = async (text, params) => {
    if (/FROM submissions WHERE id = \$1/.test(text)) return { rows: FIXTURE.submissions.filter(s => s.id === Number(params[0])).map(s => structuredClone(s)) };
    if (/FROM projects WHERE id = \$1/.test(text)) return { rows: FIXTURE.projects.filter(p => p.id === Number(params[0])).map(p => structuredClone(p)) };
    return { rows: [] };
};
const logic = require(path.join(SRC, 'store/logic'));
const { ads: pgAds } = require(path.join(SRC, 'store/pg/ads'));
const realList = pgAds.list.bind(pgAds);
const realSubContext = pgAds.subContext.bind(pgAds);

const store = require(path.join(SRC, 'store'));
const jwt = require(require.resolve('jsonwebtoken', { paths: [SRC] }));
const app = require(path.join(SRC, 'app'));
const ACCOUNTS = {
    1: { id: 1, username: 'admin1', full_name: 'Admin', role: 'admin', status: 'active', is_active: true, team_id: 1, brands: [] },
    2: { id: 2, username: 'mem1', full_name: 'Member', role: 'member', status: 'active', is_active: true, team_id: 1, brands: ['Beauterry'] }
};
store.users.findById = async id => (ACCOUNTS[Number(id)] ? { ...ACCOUNTS[Number(id)] } : null);
const writes = [], logs = [];
store.submissions.update = async (id, _p, fields) => {
    writes.push({ id: Number(id), fields });
    const s = FIXTURE.submissions.find(x => x.id === Number(id));
    Object.assign(s, fields);
    return { ...s, sub_id: Number(id) };
};
store.activity.log = async e => { logs.push(e); return e; };

let server, baseUrl;
before(async () => { server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); baseUrl = 'http://127.0.0.1:' + server.address().port; });
after(async () => {
    if (server) { server.closeAllConnections(); await new Promise(r => server.close(r)); }
    // รอซ็อกเก็ตปิดจริง — กัน --test-force-exit (build.cjs ตอน deploy) บน Windows แครช libuv UV_HANDLE_CLOSING
    const until = Date.now() + 3000;
    while (process.getActiveResourcesInfo().includes('TCPSocketWrap') && Date.now() < until) await new Promise(r => setTimeout(r, 10));
    await new Promise(r => setTimeout(r, 300));
    await pool.end().catch(() => {});
    fs.rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true });
});
const tokenOf = id => jwt.sign({ id, username: ACCOUNTS[id].username, role: ACCOUNTS[id].role }, process.env.JWT_SECRET, { expiresIn: '1h' });
const call = async (method, url, body, who = 1) => {
    const res = await fetch(baseUrl + url, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tokenOf(who) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
};

test('logic.adsTabOf / adStatusLocked · หน้าเว็บ (data/adsTabs.js) แยกแท็บด้วยกติกาเดียวกับ server', async () => {
    const client = await import(pathToFileURL(path.join(__dirname, '../client/src/data/adsTabs.js')).href);
    const cases = [
        [{ cart: true }, 'cads'], [{ cart: true, no_gencode: true }, 'cads'], [{ cart: false, no_gencode: true }, 'noads'],
        [{ cart: null, no_gencode: true }, 'noads'], [{ cart: false }, 'ads'], [{ cart: null }, 'ads'], [{}, 'ads'], [null, 'ads'],
        [{ cart: 'true' }, 'ads'], [{ no_gencode: 'true' }, 'ads']
    ];
    for (const [row, want] of cases) {
        assert.equal(logic.adsTabOf(row), want, JSON.stringify(row));
        assert.equal(client.adsTabOf(row), want, 'client ' + JSON.stringify(row));
    }
    assert.deepEqual([client.cleanAdsTab('cads'), client.cleanAdsTab('noads'), client.cleanAdsTab('x'), client.cleanAdsTab(null)], ['cads', 'noads', 'ads', 'ads']);
    // ล็อก = TikTok แบรนด์ PFM ที่ไม่ได้ติดตะกร้า
    assert.equal(logic.adStatusLocked({ platform: 'TikTok' }, 'Beauterry', true), false);
    assert.equal(logic.adStatusLocked({ platform: 'TikTok' }, 'Beauterry', false), true);
    assert.equal(logic.adStatusLocked({ platform: 'TikTok' }, 'Beauterry', null), true);
    assert.equal(logic.adStatusLocked({ platform: 'TikTok' }, 'Beauterry', undefined), true, 'ไม่รู้ตะกร้า = ล็อกแบบเดิม');
    assert.equal(logic.adStatusLocked({ platform: 'TikTok' }, "Jula's Herb", null), false, 'แบรนด์ไม่ต่อ PFM กดเองได้เหมือนเดิม');
    assert.equal(logic.adStatusLocked({ platform: 'Instagram' }, 'Beauterry', null), false);
});

test('ads.list: แถวมี cart / status_locked · status_auto ความหมายเดิม · การ์ดสรุปแยก summary_ads (ต้องยิง) / summary_cads (C-ADS) · summary คงความหมายเดิม', async () => {
    const { rows, summary, summary_ads, summary_cads } = await realList({});
    const by = id => rows.find(r => r.sub_id === id);
    assert.equal(rows.length, 7, 'แถวส่งครบ หน้าเว็บแยกแท็บเอง');
    const tabs = { ads: [], cads: [], noads: [] };
    rows.forEach(r => tabs[logic.adsTabOf(r)].push(r.sub_id));
    assert.deepEqual(Object.fromEntries(Object.entries(tabs).map(([k, v]) => [k, v.sort()])), { ads: [2, 4, 7], cads: [1, 3, 5], noads: [6] });
    assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map(id => by(id).cart), [true, false, true, false, true, null, null]);
    assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map(id => by(id).status_locked), [false, true, false, true, false, false, false]);
    assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map(id => by(id).status_auto), [true, true, true, true, true, false, false], 'status_auto ยังเป็น TikTok แบรนด์ PFM (ใช้คิดเหตุผลยอดวิว)');
    // summary ความหมายเดิม (หน้าเว็บรุ่นก่อนที่เปิดค้างตอน deploy แยกแท็บด้วย no_gencode อย่างเดียว) = ทุกคลิปยกเว้นกลุ่มไม่ใช้ Gencode
    assert.equal(summary.total_posts, 5, 'แถว 1,2,3,4,7');
    assert.equal(summary.no_gencode_posts, 2, 'แถว 5,6');
    assert.equal(summary.total_spend, 800);
    assert.equal(summary.cads_posts, 3);
    // การ์ดแท็บต้องยิง (หน้าเว็บรุ่นใหม่) ไม่รวม C-ADS / ไม่ต้องยิง
    assert.equal(summary_ads.total_posts, 3);
    assert.equal(summary_ads.total_spend, 300);
    assert.equal(summary_ads.done_count, 1, 'แถว 2 มีค่าแอด = ยิงแล้ว');
    assert.deepEqual(summary_ads.by_brand.map(b => [b.brand, b.posts, b.spend]), [['Beauterry', 3, 300]]);
    assert.equal(summary_ads.check_waiting, undefined, 'ป้ายรอทีมตรวจอยู่ที่ summary ก้อนเดียว');
    // การ์ดแท็บ C-ADS
    assert.equal(summary_cads.total_posts, 3);
    assert.equal(summary_cads.done_count, 1);
    assert.equal(summary_cads.pending_count, 2);
    assert.equal(summary_cads.total_spend, 500);
    assert.equal(summary_cads.total_reach, 1000);
    assert.equal(summary_cads.cpe, 100, 'ค่าตัว 1000 / 10 engagement');
    assert.equal(summary_cads.check_waiting, undefined, 'ป้ายรอทีมตรวจอยู่ที่ summary ก้อนเดียว');
});

test('ads.subContext ส่ง cart ของคลิป (รายคนก่อน → ชุด Content Type ของกลุ่ม)', async () => {
    const ctxs = await Promise.all([1, 2, 3, 4, 5, 6, 7].map(id => realSubContext(id)));
    assert.deepEqual(ctxs.map(c => c.cart), [true, false, true, false, true, null, null]);
    assert.deepEqual([ctxs[0].brand, ctxs[0].project_name], ['Beauterry', 'Beauterry Dec'], 'ช่องเดิมยังครบ');
    assert.equal(await realSubContext('abc'), null);
});

test('PUT /api/ads/:id — คลิปติดตะกร้า (Beauterry TikTok) กดยิงแล้ว / กลับเป็นยังไม่ยิงเองได้ · ไม่ติดตะกร้ายังล็อก (409)', async () => {
    store.ads.subContext = realSubContext;
    const n = writes.length;
    const locked = await call('PUT', '/api/ads/2', { ad_status: 'ยิงแล้ว', ad_end: '2026-12-02' });
    assert.equal(locked.status, 409);
    assert.match(locked.body.message, /TikTok ยิงแอดผ่านระบบ PFM/);
    const own = await call('PUT', '/api/ads/4', { ad_status: 'ยิงแล้ว', ad_end: '2026-12-02' });
    assert.equal(own.status, 409, 'รายคนตั้งไม่ติดตะกร้า = ล็อก');
    assert.equal(writes.length, n, 'ไม่มีอะไรถูกเขียน');

    const a = await call('PUT', '/api/ads/3', { ad_status: 'ยิงแล้ว', ad_end: '2026-12-02' });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.deepEqual(writes.at(-1), { id: 3, fields: { ad_status: 'ยิงแล้ว', ad_end: '2026-12-02' } });
    assert.match(logs.at(-1).summary, /\(ยิงแล้ว · C-ADS\)$/);
    const b = await call('PUT', '/api/ads/3', { ad_status: 'ยังไม่ยิง', ad_end: null });
    assert.equal(b.status, 200, 'กดกลับได้');
    assert.equal(FIXTURE.submissions.find(s => s.id === 3).ad_status, 'ยังไม่ยิง');
    const c = await call('PUT', '/api/ads/5', { ad_status: 'ยิงแล้ว', ad_end: '2026-12-02' });
    assert.equal(c.status, 200, 'กลุ่มไม่ใช้ Gencode แต่ติดตะกร้า = C-ADS กดได้');
    const ig = await call('PUT', '/api/ads/7', { ad_status: 'ยิงแล้ว', ad_end: '2026-12-02' });
    assert.equal(ig.status, 200);
    assert.doesNotMatch(logs.at(-1).summary, /C-ADS/);
    // ค่าแอด TikTok แบรนด์ PFM ยังกรอกเองไม่ได้ แม้ติดตะกร้า (กติกาเดิม: มี ID Post = PFM ซิงก์)
    FIXTURE.submissions.find(s => s.id === 3).id_post = '7600000000000000003';
    const spend = await call('PUT', '/api/ads/3', { ad_spend: 100, ad_spend_from: 0 });
    assert.equal(spend.status, 409);
});

test('GET /api/ads — member ถูกปิดต้นทุนทุกก้อน (summary / summary_ads / summary_cads) · admin เห็นครบ', async () => {
    store.ads.list = realList;
    const mem = await call('GET', '/api/ads', null, 2);
    assert.equal(mem.status, 200, JSON.stringify(mem.body));
    for (const k of ['summary', 'summary_ads', 'summary_cads']) {
        const s = mem.body.data[k];
        assert.ok(s, k);
        assert.deepEqual([s.total_spend, s.cpm, s.cpe], [null, null, null], k);
        assert.ok(s.by_brand.every(b => b.spend === null && b.cpm === null), k);
    }
    assert.equal(mem.body.data.summary_cads.total_posts, 3, 'จำนวนโพสต์ยังเห็น');
    const adm = await call('GET', '/api/ads', null, 1);
    assert.equal(adm.body.data.summary_cads.total_spend, 500);
    const row3 = adm.body.data.rows.find(r => r.sub_id === 3);
    assert.deepEqual([row3.cart, row3.status_locked], [true, false]);
});

test('หน้าเว็บ Ads.jsx: แท็บ C-ADS · ปุ่มสถานะใช้ status_locked (server รุ่นก่อนถอยไป status_auto) · การ์ดใช้ summary_ads / summary_cads (server รุ่นก่อน = —)', () => {
    const page = fs.readFileSync(path.join(__dirname, '../client/src/pages/Ads.jsx'), 'utf8');
    assert.ok(page.includes("const statusLocked = row => (typeof row.status_locked === 'boolean' ? row.status_locked : adStatusAuto(row));"));
    assert.ok(page.includes('const autoStatus = statusLocked(row);'));
    assert.ok(page.includes("const s = tab === 'cads' ? data?.summary_cads : data?.summary_ads;"));
    assert.ok(page.includes('const sAll = data?.summary;'), 'ป้ายรอทีมตรวจยังอ่าน summary');
    assert.ok(page.includes("aria-selected={tab === 'cads'}"));
    // C-ADS เป็นแท็บสุดท้าย (ผู้ใช้สั่ง 2 ธ.ค. 2026)
    const at = k => page.indexOf("aria-selected={tab === '" + k + "'}");
    assert.ok(at('ads') < at('noads') && at('noads') < at('cads'), 'ลำดับแท็บ ต้องยิง | ไม่ต้องยิง | C-ADS');
    assert.ok(page.includes('rowsByTab[adsTabOf(r)].push(r)'));
    const route = fs.readFileSync(path.join(SRC, 'routes/ads.js'), 'utf8');
    assert.ok(route.includes('adStatusLocked(ctx.submission, ctx.brand, ctx.cart)'));
    assert.ok(route.includes('[data.summary, data.summary_ads, data.summary_cads].forEach'));
});
