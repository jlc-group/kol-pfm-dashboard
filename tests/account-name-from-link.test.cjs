const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');

// ชื่อ Account มาจากลิงก์ตอนเพิ่มรายชื่อ KOL ใหม่ (ผู้ใช้สั่ง 8 ธ.ค. 2026 — กันพิมพ์ชื่อผิด · การ์ด Dashboard นับ Account ไม่ซ้ำได้ถูก)
//   TikTok / Instagram / Lemon8: ชื่อ = @ชื่อ ในลิงก์โปรไฟล์เสมอ · ลิงก์ย่อ / ลิงก์โพสต์ (อ่านชื่อไม่ได้) = บันทึกไม่ได้
//   Facebook: พิมพ์ชื่อเองเหมือนเดิม (ลิงก์ไม่มีชื่อเพจ)
//   เฉพาะตอนเพิ่มในแท็บรายชื่อ KOL (ทีม / เอเจนซี่) — ฟอร์มแก้ไขแก้ชื่อเองได้เหมือนเดิม · On Process ไม่เกี่ยว
//   KOL รายคนตอนเพิ่ม: ลิงก์อ่านชื่อได้ = ชื่อมาจากลิงก์ · ไม่มีลิงก์ / อ่านไม่ได้ = พิมพ์เองได้ (ไม่บังคับลิงก์)
// ทั้งหมดใช้ข้อมูลจำลอง ไม่แตะฐานข้อมูลจริง
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = crypto.randomBytes(48).toString('hex');
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kol-link-name-'));
const SRC = path.join(__dirname, '../server/src');

const pg = require(require.resolve('pg', { paths: [SRC] }));
const noRealDb = () => { throw new Error('Unexpected real database connection in account-name-from-link test'); };
pg.Pool.prototype.connect = async function () { noRealDb(); };
pg.Client.prototype.connect = async function () { noRealDb(); };
const { pool } = require(path.join(SRC, 'config/db'));
pool.query = async () => noRealDb();
pool.connect = async () => noRealDb();

const store = require(path.join(SRC, 'store'));
const linkName = require(path.join(SRC, 'data/accountLink'));
const solo = require(path.join(SRC, 'store/soloKol'));
const jwt = require(require.resolve('jsonwebtoken', { paths: [SRC] }));
const app = require(path.join(SRC, 'app'));

let c, sk;   // client/src/data/talentSocials.js · client/src/data/soloKol.js
let server, base;
const adminToken = jwt.sign({ id: 7, role: 'admin', team_id: 1 }, process.env.JWT_SECRET);
const agToken = jwt.sign({ id: 9, role: 'agency' }, process.env.JWT_SECRET);
const ADMIN = { id: 7, username: 'fixture', role: 'admin', team_id: 1, is_active: true, status: 'active' };
const AGENCY = { id: 9, username: 'ag', role: 'agency', status: 'active', is_active: true, agency_tokens: ['tok1'] };
let who = ADMIN;

const group = { key: 'g1', platforms: ['TikTok', 'Instagram', 'Facebook'], products: ['L3'], code_expire: 30,
    allocations: [{ platform: 'TikTok', tier: 'Nano 1k - 10k', kols: 5, content_type: 'Review' },
        { platform: 'Instagram', tier: 'Nano 1k - 10k', kols: 5, content_type: 'Reels' },
        { platform: 'Facebook', tier: 'Nano 1k - 10k', kols: 5, content_type: 'Awareness' }] };
const project = { id: 80, name: 'แคมเปญ', brand: "Jula's Herb", team_id: 1, campaign_type: 'kol', status: 'Active', ad_groups: [group] };
const sub = { id: 55, project_id: 80, agency_token: 'tok1', account_name: 'kol_a', link_account: 'https://www.tiktok.com/@kol_a',
    status: 'submitted', group_key: 'g1', platform: 'TikTok', tier: 'Nano 1k - 10k', person_key: 'p1' };
let added = [], written = [];

before(async () => {
    c = await import(pathToFileURL(path.join(__dirname, '../client/src/data/talentSocials.js')).href);
    sk = await import(pathToFileURL(path.join(__dirname, '../client/src/data/soloKol.js')).href);
    store.users.findById = async () => ({ ...who });
    store.projects.findByIdFull = async id => (String(id) === '80' ? structuredClone(project) : null);
    store.projects.resolveToken = async token => (token === 'tok1'
        ? { project: structuredClone(project), link: { token: 'tok1', name: 'เอเจนซี่ A', groups: ['g1'], products: [], platforms: [], kol_count: 0, reports: [], scoped: true } }
        : null);
    store.submissions.get = async () => structuredClone(sub);
    store.submissions.listByProject = async () => [structuredClone(sub)];
    store.submissions.addPerson = async f => { added.push(structuredClone(f)); return [{ ...f, id: 100 + added.length }]; };
    store.submissions.update = async (subId, pid, fields) => { written.push(structuredClone(fields)); return { ...sub, ...fields }; };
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
    await pool.end().catch(() => {});
    fs.rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true });
});

const call = (method, url, body, token) => fetch(base + url, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
});

// ลิงก์ที่ทีม/เอเจนซี่วางจริง → @ชื่อ ที่อ่านได้ ('' = อ่านไม่ได้) ต่อ Platform
const CASES = [
    ['TikTok', 'https://www.tiktok.com/@aom_chr', 'aom_chr'],
    ['TikTok', 'https://www.tiktok.com/@aom_chr?is_from_webapp=1&sender_device=pc', 'aom_chr'],
    ['TikTok', 'https://www.tiktok.com/@aom_chr/video/7400000000000000000', 'aom_chr'],
    ['TikTok', 'tiktok.com/@nong.a', 'nong.a'],
    ['TikTok', 'https://m.tiktok.com/@Mixed.Case', 'Mixed.Case'],
    ['TikTok', 'https://vt.tiktok.com/ZSabc123/', ''],
    ['TikTok', 'https://www.tiktok.com/t/ZTabc/', ''],
    ['TikTok', 'https://www.instagram.com/baitoey/', ''],
    ['TikTok', 'aom_chr', ''],
    ['TikTok', '', ''],
    ['Instagram', 'https://www.instagram.com/baitoey/', 'baitoey'],
    ['Instagram', 'https://www.instagram.com/baitoey/?igsh=abc', 'baitoey'],
    ['Instagram', 'https://instagram.com/p/Cabc123/', ''],
    ['Instagram', 'https://www.instagram.com/reel/xyz/?igsh=abc', ''],
    ['Instagram', 'https://www.tiktok.com/@aom_chr', ''],
    // ผลรีวิว 8 ธ.ค.: ลิงก์แชร์ / ไฮไลต์ / หน้าระบบ ไม่มีชื่อบัญชี (เดิมได้ "share" / "highlights") · /stories/ชื่อ · /_u/ชื่อ = ชื่อบัญชี
    ['Instagram', 'https://www.instagram.com/share/reel/BAabc123/', ''],
    ['Instagram', 'https://www.instagram.com/share/p/BAabc123', ''],
    ['Instagram', 'https://www.instagram.com/share/BAabc123', ''],
    ['Instagram', 'https://www.instagram.com/stories/highlights/17912345678901234/', ''],
    ['Instagram', 'https://www.instagram.com/profilecard/?username=aom', ''],
    ['Instagram', 'https://www.instagram.com/stories/kol.story/3400000000000/', 'kol.story'],
    ['Instagram', 'https://www.instagram.com/_u/kol.app', 'kol.app'],
    ['Instagram', 'https://www.instagram.com/_u/', ''],
    ['Lemon8', 'https://www.lemon8-app.com/@lemon.girl?region=th', 'lemon.girl']
];

test('ค่าคงที่ฝั่งหน้าเว็บตรงกับ server · Facebook ไม่อยู่ในรายการ (ลิงก์ไม่มีชื่อเพจ)', () => {
    assert.deepEqual(c.LINK_NAME_PLATFORMS, linkName.LINK_NAME_PLATFORMS);
    assert.deepEqual(linkName.LINK_NAME_PLATFORMS, ['TikTok', 'Instagram', 'Lemon8']);
    for (const p of ['Facebook', 'YouTube', 'X', '', undefined]) assert.equal(c.nameFromLink(p), false, String(p));
});

test('accountHandleOf: @ชื่อ จากลิงก์โปรไฟล์ — หน้าเว็บกับ server ได้ค่าเดียวกันทุกกรณี', () => {
    for (const [p, link, want] of CASES) {
        assert.equal(c.accountHandleOf(p, link), want, `${p} ${link}`);
        assert.equal(linkName.accountHandleOf(p, link), want, `server ${p} ${link}`);
    }
});

test('entryLinkProblem (หน้าเว็บ) ผ่าน = server entryAccountName ไม่ error · ชื่อที่ได้ตรงกัน', () => {
    for (const [p, link, want] of CASES) {
        const lp = c.entryLinkProblem(p, link);
        const sv = linkName.entryAccountName(p, 'ชื่อที่พิมพ์เอง', link);
        if (!link) {
            assert.equal(lp, '', 'ลิงก์ว่างให้ตัวเช็คกรอกไม่ครบของฟอร์มบอก');
            assert.match(sv.error, /ใส่ Link Account/);
            continue;
        }
        assert.equal(lp === '', !!want, `${p} ${link}: ${lp}`);
        assert.equal(!sv.error, !!want, `server ${p} ${link}: ${sv.error}`);
        if (want) assert.equal(sv.name, want, 'ชื่อ = @ชื่อ ในลิงก์ ไม่สนชื่อที่ส่งมา');
        assert.equal(c.entryAccountName(p, { account_name: 'ชื่อที่พิมพ์เอง', link_account: link }), want);
    }
    // ข้อความ: ลิงก์ย่อ / ลิงก์โพสต์ บอกให้ใส่ลิงก์หน้าโปรไฟล์ · ลิงก์ผิด Platform บอก Platform ของลิงก์
    assert.match(c.entryLinkProblem('TikTok', 'https://vt.tiktok.com/ZSabc123/'), /ไม่มีชื่อบัญชี.*tiktok\.com\/@/);
    assert.equal(c.entryLinkShort('TikTok', 'https://vt.tiktok.com/ZSabc123/'), 'ไม่มี @ชื่อบัญชี');
    assert.match(c.entryLinkProblem('Instagram', 'https://www.tiktok.com/@a'), /ของ TikTok ไม่ใช่ Instagram/);
    assert.match(linkName.entryAccountName('Instagram', '', 'https://www.tiktok.com/@a').error, /ของ TikTok ไม่ใช่ Instagram/);
    assert.match(linkName.entryAccountName('TikTok', '', 'https://example.com/x').error, /ไม่ใช่ลิงก์ TikTok/);
    assert.match(linkName.entryAccountName('TikTok', '', 'https://vt.tiktok.com/ZSabc123/').error, /ไม่มีชื่อบัญชี/);
});

test('Facebook / ไม่ระบุ Platform: ชื่อที่พิมพ์เองเหมือนเดิม · ลิงก์ profile.php / ชื่อย่อใช้ได้', () => {
    for (const link of ['https://www.facebook.com/nongaofficial', 'https://www.facebook.com/profile.php?id=1000123', '']) {
        assert.equal(c.entryLinkProblem('Facebook', link), '', link);
        assert.deepEqual(linkName.entryAccountName('Facebook', '  เพจน้องเอ  ', link), { name: 'เพจน้องเอ' });
        assert.equal(c.entryAccountName('Facebook', { account_name: ' เพจน้องเอ ', link_account: link }), 'เพจน้องเอ');
    }
    assert.match(c.entryLinkProblem('Facebook', 'https://www.tiktok.com/@a'), /ของ TikTok ไม่ใช่ Facebook/, 'ลิงก์ผิด Platform ยังเตือนเหมือนเดิม');
    assert.deepEqual(linkName.entryAccountName(null, 'kol', ''), { name: 'kol' }, 'แท็บเก่าไม่ส่ง Platform = เหมือนเดิม');
    assert.deepEqual(linkName.entryAccountName('Facebook', '', ''), { name: '' }, 'ชื่อว่าง → ผู้เรียกตอบ "กรุณาระบุชื่อ Account" เหมือนเดิม');
});

test('entryRowWithLink: TikTok/IG ชื่อที่แสดง/บันทึกตามลิงก์เสมอ · อ่านไม่ได้ = ว่าง · ชื่อที่พิมพ์ไว้ (ตอนเป็น Facebook) ไม่หาย', () => {
    const typed = { account_name: 'พิมพ์ผิด', autoName: '', link_account: '' };
    const shown = (p, link, row = typed) => c.entryAccountName(p, c.entryRowWithLink(row, p, link));
    assert.equal(shown('TikTok', 'https://www.tiktok.com/@kol_a'), 'kol_a');
    assert.equal(shown('TikTok', 'https://vt.tiktok.com/ZS1/'), '');
    assert.equal(shown('Instagram', 'https://www.instagram.com/kol.b/'), 'kol.b');
    assert.equal(c.entryRowWithLink({}, 'TikTok', 'https://www.tiktok.com/@kol_a').account_name, 'kol_a', 'ช่องว่าง = เก็บชื่อจากลิงก์');
    // ผลรีวิว: Facebook พิมพ์ชื่อเพจ → สลับไป TikTok → กลับ Facebook = ชื่อที่พิมพ์ยังอยู่ (เดิมกลายเป็นชื่อในลิงก์ / ว่าง)
    const fbRow = c.entryRowWithLink({ account_name: 'Beauty Page', autoName: '', link_account: '' }, 'Facebook', 'https://www.facebook.com/beautypage123');
    assert.equal(fbRow.account_name, 'Beauty Page');
    const viaTT = c.entryRowWithLink(fbRow, 'TikTok', fbRow.link_account);
    assert.equal(c.entryAccountName('TikTok', viaTT), '', 'ระหว่างเป็น TikTok: ลิงก์ FB อ่านชื่อ TikTok ไม่ได้');
    assert.equal(c.entryRowWithLink(viaTT, 'Facebook', viaTT.link_account).account_name, 'Beauty Page', 'กลับ Facebook ชื่อที่พิมพ์ไม่หาย');
    const viaIG = c.entryRowWithLink({ account_name: 'Beauty Channel TH', autoName: '' }, 'Instagram', 'https://www.youtube.com/@beautych');
    assert.equal(c.entryRowWithLink(viaIG, 'YouTube', viaIG.link_account).account_name, 'Beauty Channel TH');
    assert.equal(c.entryRowWithLink(typed, 'Facebook', 'https://www.facebook.com/kolpage').account_name, 'พิมพ์ผิด', 'Facebook = กติกาเดิม');
    assert.equal(c.entryRowWithLink({ account_name: '' }, 'Facebook', 'https://www.facebook.com/kolpage').account_name, 'kolpage', 'ช่องว่าง = เติมให้');
    // ย้ายจาก TikTok (ชื่อที่ระบบใส่) ไป Facebook = ล้างชื่อของลิงก์ TikTok (rowWithAccountLink: ชื่อที่ระบบเติม + ลิงก์ไม่ใช่ FB)
    const tt = c.entryRowWithLink({}, 'TikTok', 'https://www.tiktok.com/@kol_a');
    assert.equal(c.entryRowWithLink(tt, 'Facebook', tt.link_account).account_name, '');
});

test('KOL รายคนตอนเพิ่ม: ลิงก์อ่านชื่อได้ = ชื่อมาจากลิงก์ (ล็อก) · ไม่มี/อ่านไม่ได้ = พิมพ์เอง · Platform อื่นกติกาเดิม', () => {
    const acc = { account_name: 'พิมพ์เอง', link_account: '', autoName: '' };
    const a1 = sk.accWithLinkEntry(acc, 'TikTok', 'https://www.tiktok.com/@solo_a');
    assert.equal(a1.account_name, 'solo_a');
    assert.equal(sk.soloNameLocked('TikTok', a1.link_account), true);
    assert.match(sk.soloLinkHint('TikTok', a1.link_account, true), /มาจากลิงก์/);
    const a2 = sk.accWithLinkEntry(a1, 'TikTok', 'https://vt.tiktok.com/ZS1/');
    assert.equal(a2.account_name, '', 'ชื่อที่ระบบใส่ล้างทิ้ง ไม่ค้างชื่อของลิงก์เก่า');
    assert.equal(sk.soloNameLocked('TikTok', a2.link_account), false, 'อ่านไม่ได้ = พิมพ์เองได้');
    assert.equal(sk.accWithLinkEntry(acc, 'TikTok', 'https://vt.tiktok.com/ZS1/').account_name, 'พิมพ์เอง', 'ชื่อที่พิมพ์เองคงไว้');
    assert.equal(sk.accWithLinkEntry(acc, 'Facebook', 'https://www.facebook.com/x').account_name, 'พิมพ์เอง', 'Facebook กติกาเดิม');
    assert.equal(sk.soloNameLocked('Facebook', 'https://www.facebook.com/x'), false);
    assert.equal(sk.soloNameLocked('YouTube', 'https://www.youtube.com/@abc'), false);
});

// ข้อมูล KOL รายคน (TikTok) — ชื่อที่ส่งมาไม่ตรงลิงก์
const TT = {
    platform: 'TikTok', account_name: 'พิมพ์ผิด', link_account: 'https://www.tiktok.com/@flow3rgurrl', followers: 85000,
    tier: 'Micro 10k - 100k', fee: 5000, content_type: 'Review', campaign: 'VDO View', media_type: 'VDO', content_format: 'Review',
    target: ['F_Beauty-Make up_18-44'], cart: true
};
const SOLO = over => ({ contact_mode: 'self', brand: 'Beauterry', products: ['BTA4-01'], clips: 1, owner: 'แพรว', code_expire: 60,
    platforms: [{ ...TT, ...over }] });

test('server soloInput: เพิ่ม = ชื่อมาจากลิงก์ที่อ่านได้ · แก้ไข = ชื่อที่ส่งมา · อ่านไม่ได้/ไม่มีลิงก์ = ชื่อที่พิมพ์', () => {
    assert.equal(solo.soloInput(SOLO()).input.platforms[0].account_name, 'flow3rgurrl');
    assert.equal(solo.soloInput(SOLO({ account_name: '' })).input.platforms[0].account_name, 'flow3rgurrl', 'ไม่ส่งชื่อก็ได้');
    assert.equal(solo.soloInput(SOLO(), { editing: true }).input.platforms[0].account_name, 'พิมพ์ผิด', 'แก้ไข = แก้ชื่อเองได้');
    assert.equal(solo.soloInput(SOLO({ link_account: 'https://vt.tiktok.com/ZS1/' })).input.platforms[0].account_name, 'พิมพ์ผิด');
    assert.equal(solo.soloInput(SOLO({ link_account: '' })).input.platforms[0].account_name, 'พิมพ์ผิด');
    assert.equal(solo.soloInput(SOLO({ link_account: 'https://www.instagram.com/x/' })).input.platforms[0].account_name, 'พิมพ์ผิด', 'ลิงก์ผิด Platform ไม่เอาชื่อ');
    assert.match(solo.soloInput(SOLO({ link_account: 'www.tiktok.com/@x' })).error, /^TikTok: ลิงก์ช่อง/, 'ลิงก์ไม่มี http ยังโดนตรวจเหมือนเดิม');
    assert.match(solo.soloInput(SOLO({ link_account: '', account_name: '' })).error, /^TikTok: .*ชื่อบัญชี KOL/);
    const fb = { ...TT, platform: 'Facebook', account_name: 'เพจน้องเอ', link_account: 'https://www.facebook.com/nonga', content_type: 'Awareness', target: [] };
    delete fb.cart;
    assert.equal(solo.soloInput({ ...SOLO(), platforms: [fb] }).input.platforms[0].account_name, 'เพจน้องเอ', 'Facebook = ชื่อที่พิมพ์');
});

test('ทีมเพิ่มรายชื่อ: TikTok/IG ชื่อ = @ชื่อ ในลิงก์ (ไม่สนชื่อที่ส่งมา) · ลิงก์ใช้ไม่ได้ = 400 ไม่บันทึก · Facebook ชื่อตามที่พิมพ์', async () => {
    who = ADMIN; added = [];
    const person = over => ({ account_name: 'พิมพ์ผิด', platform: 'TikTok', group_key: 'g1', content_type: 'Review', product: 'L3',
        tier: 'Nano 1k - 10k', link_account: 'https://www.tiktok.com/@kol_x?lang=th', followers: 5000, budget: 0, ...over });
    let res = await call('POST', '/api/projects/80/submissions', person(), adminToken);
    assert.equal(res.status, 201);
    assert.equal(added.at(-1).account_name, 'kol_x');
    assert.equal(added.at(-1).link_account, 'https://www.tiktok.com/@kol_x?lang=th', 'ลิงก์เก็บตามที่ส่ง');
    res = await call('POST', '/api/projects/80/submissions', person({ account_name: '' }), adminToken);
    assert.equal(res.status, 201, 'ไม่ส่งชื่อก็ได้ — ชื่อมาจากลิงก์');
    assert.equal(added.at(-1).account_name, 'kol_x');
    res = await call('POST', '/api/projects/80/submissions', person({ platform: 'Instagram', content_type: 'Reels', link_account: 'https://www.instagram.com/kol.ig/' }), adminToken);
    assert.equal(res.status, 201);
    assert.equal(added.at(-1).account_name, 'kol.ig');
    const n = added.length;
    for (const [over, re] of [
        [{ link_account: '' }, /ใส่ Link Account/],
        [{ link_account: 'https://vt.tiktok.com/ZS1/' }, /ไม่มีชื่อบัญชี/],
        [{ platform: 'Instagram', content_type: 'Reels', link_account: 'https://www.instagram.com/p/Cabc/' }, /ไม่มีชื่อบัญชี/],
        [{ link_account: 'https://www.instagram.com/kol.ig/' }, /ของ Instagram ไม่ใช่ TikTok/]
    ]) {
        res = await call('POST', '/api/projects/80/submissions', person(over), adminToken);
        assert.equal(res.status, 400, JSON.stringify(over));
        assert.match((await res.json()).message, re);
    }
    assert.equal(added.length, n, 'ลิงก์ใช้ไม่ได้ = ไม่บันทึก');
    res = await call('POST', '/api/projects/80/submissions', person({ platform: 'Facebook', content_type: 'Awareness', account_name: ' เพจน้องเอ ', link_account: 'https://www.facebook.com/profile.php?id=1' }), adminToken);
    assert.equal(res.status, 201);
    assert.equal(added.at(-1).account_name, 'เพจน้องเอ');
    res = await call('POST', '/api/projects/80/submissions', person({ platform: 'Facebook', content_type: 'Awareness', account_name: '', link_account: 'https://www.facebook.com/x' }), adminToken);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).message, 'กรุณาระบุชื่อ Account');
    res = await call('POST', '/api/projects/80/submissions', person({ tier: 'คละ Tier', link_account: '' }), adminToken);
    assert.equal((await res.json()).code, 'MIXED_TIER', 'ด่านคละ Tier มาก่อนด่านลิงก์ (แท็บเก่าได้ข้อความให้รีเฟรช)');
});

test('เอเจนซี่เพิ่มรายชื่อ (ทีละคน / หลายคน): ชื่อจากลิงก์ · ลิงก์ใช้ไม่ได้ = 400 ไม่บันทึกสักคน · batch เก็บลิงก์ด้วย', async () => {
    who = AGENCY; added = [];
    const person = over => ({ account_name: 'พิมพ์ผิด', platform: 'TikTok', group_key: 'g1', content_type: 'Review', product: 'L3',
        tier: 'Nano 1k - 10k', link_account: 'https://www.tiktok.com/@kol_y', followers: 5000, ...over });
    let res = await call('POST', '/api/agency/tok1', person(), agToken);
    assert.equal(res.status, 201);
    assert.equal(added.at(-1).account_name, 'kol_y');
    res = await call('POST', '/api/agency/tok1', person({ link_account: 'https://vt.tiktok.com/ZS1/' }), agToken);
    assert.equal(res.status, 400);
    assert.match((await res.json()).message, /ไม่มีชื่อบัญชี/);
    res = await call('POST', '/api/agency/tok1', person({ platform: 'Facebook', content_type: 'Awareness', account_name: 'เพจ', link_account: 'https://www.facebook.com/x' }), agToken);
    assert.equal(res.status, 201);
    assert.equal(added.at(-1).account_name, 'เพจ');
    const n = added.length;
    res = await call('POST', '/api/agency/tok1/batch', { items: [person(), person({ account_name: 'คนที่สอง', link_account: 'https://www.instagram.com/p/x/' })] }, agToken);
    assert.equal(res.status, 400);
    assert.match((await res.json()).message, /^คนที่สอง: .*ของ Instagram ไม่ใช่ TikTok/);
    assert.equal(added.length, n, 'ไม่ลงครึ่งชุด');
    res = await call('POST', '/api/agency/tok1/batch', { items: [person({ account_name: '' }), person({ link_account: 'https://www.tiktok.com/@kol_z' })] }, agToken);
    assert.equal(res.status, 201);
    assert.deepEqual(added.slice(n).map(a => [a.account_name, a.link_account]),
        [['kol_y', 'https://www.tiktok.com/@kol_y'], ['kol_z', 'https://www.tiktok.com/@kol_z']]);
    // ผลรีวิว: ชื่อที่ไม่ใช่ข้อความ (Facebook ไม่อ่านชื่อจากลิงก์) = 400 ไม่บันทึกชื่อว่าง (เหมือนเส้นทีละคน)
    const m = added.length;
    const fbOdd = { platform: 'Facebook', content_type: 'Awareness', link_account: 'https://www.facebook.com/x' };
    res = await call('POST', '/api/agency/tok1/batch', { items: [person({ account_name: 'kol_ok' }), person({ ...fbOdd, account_name: true })] }, agToken);
    assert.equal(res.status, 400);
    assert.match((await res.json()).message, /กรุณาระบุชื่อ Account/);
    assert.equal(added.length, m, 'ไม่ลงครึ่งชุด');
});

test('แก้ไข (ทีม / เอเจนซี่) แก้ชื่อเองได้เหมือนเดิม — ชื่อไม่ต้องตรงลิงก์', async () => {
    who = AGENCY; written = [];
    let res = await call('PUT', '/api/agency/tok1/submissions/55', { account_name: 'ชื่อใหม่ที่ตั้งเอง' }, agToken);
    assert.equal(res.status, 200);
    assert.equal(written.at(-1).account_name, 'ชื่อใหม่ที่ตั้งเอง');
});
