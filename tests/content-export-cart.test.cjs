const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// ฟีด content-candidates (PFM ดึงไปยิงแอด) ไม่ส่งคลิปติดตะกร้า (ผู้ใช้สั่ง 2 ธ.ค. 2026 "ไม่ต้องส่งคลิปติดตะกร้าไป PFM")
// คลิปติดตะกร้า = แท็บ C-ADS ของหน้า Ads (ทีมยิงเอง) · ตะกร้าคิดด้วย logic.effectiveCart กติกาเดียวกับหน้า Ads
// ตัดจำนวน (limit) หลังกรอง — หน้าแรกที่มีแต่คลิปติดตะกร้าต้องไม่ว่าง · ฐานจำลอง ไม่แตะฐานจริง
// (ลองกับฐานจริงแบบอ่านอย่างเดียวแล้ว: ฟีดใหม่ = ฟีดเดิมลบคลิปติดตะกร้า ทุกช่องเหมือนเดิม — scratchpad feed-compare.cjs)
const SRC = path.join(__dirname, '../server/src');
const base = require(path.join(SRC, 'store/pg/_base'));
const SQL = [];
let ROWS = [];
base.query = async (text, params) => {
    SQL.push({ text: String(text), params });
    if (/FROM catalog_products/.test(text)) return { rows: [] };
    return { rows: ROWS.map(r => structuredClone(r)) };
};
const { contentExport } = require(path.join(SRC, 'store/pg/contentExport'));
const logic = require(path.join(SRC, 'store/logic'));
beforeEach(() => { SQL.length = 0; ROWS = []; });
const feedSql = () => SQL.find(q => /FROM submissions s/.test(q.text));

// แคมเปญ 1: กลุ่ม g1 TikTok ชุด Review ติดตะกร้า · ชุด Unbox ไม่ติด — แคมเปญ 2: กลุ่มก่อนมีช่องตะกร้า
const G1 = { key: 'g1', platform: 'TikTok', platforms: ['TikTok'], products: ['BTA4-01'],
    blocks: [{ platform: 'TikTok', products: ['BTA4-01'], sets: [{ content_type: 'Review', cart: true }, { content_type: 'Unbox', cart: false }] }],
    allocations: [{ platform: 'TikTok', content_type: 'Review', cart: true }, { platform: 'TikTok', content_type: 'Unbox', cart: false }] };
const G2 = { key: 'g2', platform: 'TikTok', platforms: ['TikTok'], products: ['JNP1'], blocks: [{ platform: 'TikTok', products: ['JNP1'] }] };
let t = 0;
const row = over => ({ submission_id: over.id, id_post: '76' + String(over.id).padStart(3, '0'), gencode: 'G', brand: 'Beauterry', platform: 'TikTok', status: 'confirmed',
    ad_status: 'ยังไม่ยิง', post_check: null, post_url: 'u', post_date: '2026-11-20', product: null, group_key: 'g1', project_id: 1,
    content_type: 'Review', cart: null, ad_groups: null, updated_at: `2026-12-01T00:00:0${t++ % 10}.000Z`, ...over });
const rowsFixture = () => {
    t = 0;
    return [
        row({ id: 1, ad_groups: [G1] }),                                   // ชุด Review ติดตะกร้า → ตัด (แถวแรกของแคมเปญ 1 มี ad_groups)
        row({ id: 2, content_type: 'Unbox' }),                             // ชุด Unbox ไม่ติด → ส่ง
        row({ id: 3, cart: false }),                                       // รายคนไม่ติด (ในชุดที่ติด) → ส่ง
        row({ id: 4, content_type: 'Unbox', cart: true }),                 // รายคนติด → ตัด
        row({ id: 5, content_type: null }),                                // ไม่มี Content Type → ถอยไปชุดแรกของกลุ่ม (Review ติด) → ตัด
        row({ id: 6, platform: 'TikTok Shop', cart: true }),               // Platform ไม่ใช่ TikTok ตรงตัว → หน้า Ads ไม่นับเป็นตะกร้า → ส่ง
        row({ id: 7, project_id: 2, group_key: 'g2', ad_groups: [G2] })     // กลุ่มก่อนมีช่องตะกร้า → ส่ง
    ];
};

test('ไม่ส่งคลิปติดตะกร้า — กติกาเดียวกับหน้า Ads (รายคนก่อน → ชุด Content Type) · ลำดับเดิม · ช่องที่ส่งออกเหมือนเดิม', async () => {
    ROWS = rowsFixture();
    const items = await contentExport.listCandidates({ brand: 'Beauterry', limit: 100 });
    assert.deepEqual(items.map(i => i.submission_id), [2, 3, 6, 7]);
    // ตรงกับแท็บของหน้า Ads (logic.adsTabOf ใช้ cart จาก effectiveCart แบบเดียวกัน)
    for (const r of rowsFixture()) {
        const grp = [G1, G2].find(g => g.key === r.group_key);
        const cart = logic.effectiveCart(r, grp, r.content_type || logic.resolveGroupCtype(grp, r.platform));
        assert.equal(items.some(i => i.submission_id === r.submission_id), cart !== true, 'แถว ' + r.submission_id);
    }
    const keys = Object.keys(items[0]).sort();
    assert.deepEqual(keys, ['ad_status', 'brand', 'gencode', 'id_post', 'platform', 'post_check', 'post_date', 'post_url', 'product', 'status', 'submission_id', 'target', 'updated_at'].sort(),
        'ไม่มี ad_groups / project_id / cart / content_type หลุดออกไป');
    assert.equal(items.find(i => i.submission_id === 7).product, 'JNP1', 'แถวของแคมเปญ 2 ใช้กลุ่มของแคมเปญ 2 (ad_groups มากับแถวแรกของแคมเปญนั้น)');
});

test('limit ตัดหลังกรองตะกร้า — หน้าแรกที่ขึ้นต้นด้วยคลิปติดตะกร้าไม่ว่าง · route ขอ limit + 1 แล้วรู้ has_more ได้ถูก', async () => {
    ROWS = rowsFixture();
    assert.deepEqual((await contentExport.listCandidates({ brand: 'Beauterry', limit: 1 })).map(i => i.submission_id), [2]);
    ROWS = rowsFixture();
    assert.deepEqual((await contentExport.listCandidates({ brand: 'Beauterry', limit: 2 })).map(i => i.submission_id), [2, 3]);
    ROWS = rowsFixture();
    assert.equal((await contentExport.listCandidates({ brand: 'Beauterry', limit: 5 })).length, 4, 'มีแค่ 4 คลิปที่ส่งได้ = has_more false');
    ROWS = [rowsFixture()[0], rowsFixture()[3], rowsFixture()[4]];
    assert.deepEqual(await contentExport.listCandidates({ brand: 'Beauterry', limit: 10 }), [], 'มีแต่คลิปติดตะกร้า = ว่างจริง (หมดแล้ว)');
});

test('SQL: ไม่มี LIMIT แล้ว · ดึง cart / content_type / project_id ของคลิป · ad_groups มาแถวแรกของแต่ละแคมเปญ · ตัวกรองเดิมครบ', async () => {
    await contentExport.listCandidates({ brand: 'Jernis', limit: 5, updatedSince: '2026-11-10T00:00:00.000Z' });
    const q = feedSql();
    const sql = q.text.replace(/\s+/g, ' ');
    assert.doesNotMatch(sql, /\bLIMIT\b/);
    for (const col of ['s.project_id', 's.content_type', 's.cart']) assert.ok(sql.includes(col), col);
    assert.match(sql, /CASE WHEN ROW_NUMBER\(\) OVER \(PARTITION BY c\.project_id ORDER BY c\.updated_at, c\.submission_id\) = 1 THEN p\.ad_groups END AS ad_groups/);
    assert.match(sql, /ORDER BY c\.updated_at, c\.submission_id$/);
    for (const re of [/p\.brand = \$1/, /s\.ad_status = \$2/, /s\.platform ILIKE 'tiktok%'/, /BTRIM\(s\.id_post\) ~ '\^\[0-9\]\+\$'/, /'no_gencode', true/, /s\.post_check = ANY\(\$3::text\[\]\)/, / > \$4/]) assert.match(sql, re);
    assert.deepEqual(q.params, ['Jernis', 'ยังไม่ยิง', logic.POST_CHECK_WAITING, '2026-11-10T00:00:00.000Z']);
});
