const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// หารค่าตัวเฉลี่ย: แยกคนที่ทีมจ้างเองออกจากฝั่งเอเจนซี่ (client/src/data/feeSplit.js · ผู้ใช้สั่ง 15 ต.ค. 2026)
// กลุ่มที่มีทั้งสองฝั่ง: (งบ − ค่าตัวคนจ้างเอง) ÷ ((โควตา − คนจ้างเอง) × คลิปต่อคน) · แตะเฉพาะคลิปจากเอเจนซี่
// กลุ่มที่ไม่มีเอเจนซี่เลย / ไม่มีคนจ้างเอง = หารแบบเดิม
let f;
before(async () => {
    f = await import(pathToFileURL(path.join(__dirname, '../client/src/data/feeSplit.js')).href);
});

let seq = 0;
const own = budget => ({ id: ++seq, person_key: 'own' + seq, agency_token: null, budget });
const ag = (budget = 0, token = 'tok-mesaran') => ({ id: ++seq, person_key: 'ag' + seq, agency_token: token, budget });

test('เคสจริง Jernis กลุ่มที่ 2 TikTok: งบ 291,938 · 30 คน · ทีมจ้างเอง 7 คน 256,000 → เอเจนซี่ 23 คน คนละ 1,563', () => {
    const mine = [18000, 40000, 40000, 32000, 37000, 40000, 49000].map(own);
    const agency = [...Array(11).fill(9731), ...Array(12).fill(0)].map(b => ag(b));
    const p = f.splitPlan({ budget: 291938, quota: 30, clips: 1, rows: [...mine, ...agency] });
    assert.equal(p.mixed, true);
    assert.deepEqual([p.ownPeople, p.ownFees, p.ownMissing, p.budgetLeft, p.quotaLeft, p.divisor], [7, 256000, 0, 35938, 23, 23]);
    assert.equal(p.perClip, 1563);
    assert.equal(p.targetRows.length, 23);
    assert.ok(p.targetRows.every(s => s.agency_token), 'แตะเฉพาะคลิปจากเอเจนซี่');
    assert.equal(p.rounding, 1563 * 23 - 35938);
});

test('ไม่มีคนจ้างเอง = แบบเดิมทุกอย่าง (291,938 ÷ 30 = 9,731)', () => {
    const p = f.splitPlan({ budget: 291938, quota: 30, clips: 1, rows: [ag(), ag()] });
    assert.equal(p.mixed, false);
    assert.equal(p.perClip, 9731);
    assert.equal(p.targetRows.length, 2);
});

test('ทีมจ้างเองทั้งกลุ่ม (ไม่มีเอเจนซี่ เช่น Review Watson) = หารแบบเดิมให้คนจ้างเองเหมือนเดิม', () => {
    const rows = [own(0), own(0), own(5000)];
    const p = f.splitPlan({ budget: 30000, quota: 10, clips: 1, rows });
    assert.equal(p.mixed, false);
    assert.equal(p.perClip, 3000);
    assert.deepEqual(p.targetRows, rows);
    assert.deepEqual(f.feeTargets(rows), rows);
});

test('คลิปต่อคนมากกว่า 1 · คนจ้างเองคนเดียวหลายคลิปนับเป็น 1 คน', () => {
    const a = own(10000), b = { ...own(10000), person_key: a.person_key };   // คนเดียวกัน 2 คลิป
    const p = f.splitPlan({ budget: 100000, quota: 10, clips: 2, rows: [a, b, ag(), ag()] });
    assert.deepEqual([p.ownPeople, p.ownFees, p.quotaLeft, p.divisor], [1, 20000, 9, 18]);
    assert.equal(p.perClip, Math.round(80000 / 18));
});

test('คนจ้างเองยังไม่ใส่ค่าตัว = นับไว้เตือน (ยอดเอเจนซี่จะสูงเกินจริง)', () => {
    const p = f.splitPlan({ budget: 50000, quota: 10, clips: 1, rows: [own(0), own(10000), ag()] });
    assert.equal(p.ownMissing, 1);
    assert.equal(p.perClip, Math.round(40000 / 8));
});

test('ค่าตัวคนจ้างเองใช้งบหมด / ครบโควตา = หารไม่ได้ (0) ไม่ติดลบ', () => {
    assert.equal(f.splitPlan({ budget: 20000, quota: 10, clips: 1, rows: [own(25000), ag()] }).perClip, 0);
    assert.equal(f.splitPlan({ budget: 20000, quota: 10, clips: 1, rows: [own(20000), ag()] }).perClip, 0);
    const full = f.splitPlan({ budget: 99999, quota: 1, clips: 1, rows: [own(100), ag()] });
    assert.deepEqual([full.quotaLeft, full.divisor, full.perClip], [0, 0, 0]);
    assert.equal(full.targetRows.length, 1, 'ปุ่มล้างยังแตะได้เฉพาะฝั่งเอเจนซี่');
});

test('แยกฝั่งด้วย agency_token: ว่าง/ช่องว่าง = จ้างเอง · ลิงก์ถูกลบแล้ว (token ค้าง) = ยังเป็นเอเจนซี่', () => {
    assert.equal(f.isSelfHired({ agency_token: null }), true);
    assert.equal(f.isSelfHired({ agency_token: '   ' }), true);
    assert.equal(f.isSelfHired({}), true);
    assert.equal(f.isSelfHired({ agency_token: 'dead-link-token' }), false);
    const rows = [own(1000), ag(500, 'dead-link-token')];
    assert.deepEqual(f.feeTargets(rows).map(s => s.agency_token), ['dead-link-token']);
});

// ===== แยกงบต่อสินค้า: หารเฉลี่ยในสินค้าเดียวกัน (ผู้ใช้สั่ง 8 ธ.ค. 2026) =====
// เคสจริง Jula's Herb #86 กลุ่มที่ 3 TikTok: L13 งบ 30,000 · 2 คน · L19 งบ 300,000 · 5 คน (เดิมหารรวม 330,000 ÷ 7 = 47,143 ทุกคน)
const splitGroup = (over = {}) => ({
    key: 'g3', platform: 'TikTok',
    blocks: [{ platform: 'TikTok', products: ['L13', 'L19'], singles: ['L13', 'L19'], bundles: [], budget: '330000', budget_mode: 'split',
        product_budgets: { L13: '30000', L19: '300000' }, kol_split: true, product_kols: { L13: '2', L19: '5' }, clips: ['คลิป 1'], ...over }],
    allocations: [{ platform: 'TikTok', content_type: 'Review', tier: 'Micro 10k - 100k', kols: 7 }]
});
const clip = (product, budget = 0, token = 'tok-mesaran') => ({ id: ++seq, person_key: 'p' + seq, agency_token: token, product, budget });

test('แยกงบต่อสินค้า: L13 30,000 ÷ 2 = 15,000 · L19 300,000 ÷ 5 = 60,000 (ไม่หารรวม 47,143)', () => {
    const rows = [...['L19', 'L19', 'L13', 'L13', 'L19', 'L19', 'L19'].map(p => clip(p, 47143))];
    const pp = f.productSplitPlan({ group: splitGroup(), platform: 'TikTok', quota: 7, clips: 1, rows });
    assert.ok(pp, 'บล็อกแยกงบ = มีแผนต่อสินค้า');
    assert.deepEqual(pp.parts.map(p => [p.label, p.budget, p.quota, p.rows.length, p.divisor, p.perClip]),
        [['L13', 30000, 2, 2, 2, 15000], ['L19', 300000, 5, 5, 5, 60000]]);
    assert.equal(pp.unmatched.length, 0);
    assert.equal(pp.quotaMissing, false);
    // บล็อกงบรวม = null (ใช้ splitPlan ทั้งกลุ่มแบบเดิม)
    assert.equal(f.productSplitPlan({ group: splitGroup({ budget_mode: 'total' }), platform: 'TikTok', quota: 7, rows }), null);
    assert.equal(f.productSplitPlan({ group: splitGroup(), platform: 'Instagram', quota: 7, rows }), null, 'Platform ที่ไม่มีบล็อก = null');
});

test('แยกงบต่อสินค้า: คลิปต่อคน 4 · ชุดสินค้า (L8A + L8B) · คนจ้างเองปนในสินค้าเดียว · สินค้าไม่ตรงแถว = ไม่แตะ', () => {
    const g = splitGroup({ products: ['L8A', 'L8B', 'L3'], singles: ['L3'], bundles: [['L8A', 'L8B']],
        product_budgets: { 'L8A+L8B': '80000', L3: '120000' }, product_kols: { 'L8A+L8B': '1', L3: '2' }, clips: ['1', '2', '3', '4'] });
    const set = [1, 2, 3, 4].map(() => clip('L8B,L8A'));
    const ownL3 = [1, 2, 3, 4].map(() => ({ ...clip('L3', 10000, null), person_key: 'own-l3' }));
    const agL3 = [1, 2, 3, 4].map(() => clip('L3'));
    const stray = [clip(''), clip('L8A')];   // ยังไม่เลือก · คลิปเก่าใส่รหัสเดียวของชุด (ไม่มีแถวเดี่ยว L8A → นับเข้าชุด)
    const pp = f.productSplitPlan({ group: g, platform: 'TikTok', quota: 3, clips: 4, rows: [...set, ...ownL3, ...agL3, ...stray] });
    const [bundle, l3] = pp.parts;
    assert.deepEqual([bundle.label, bundle.rows.length, bundle.divisor, bundle.perClip, bundle.mixed], ['L8A + L8B', 5, 4, 20000, false]);
    // L3: (120,000 − จ้างเอง 40,000) ÷ ((2 − 1) × 4) = 20,000 · แตะเฉพาะเอเจนซี่
    assert.deepEqual([l3.mixed, l3.ownPeople, l3.ownFees, l3.budgetLeft, l3.quotaLeft, l3.divisor, l3.perClip], [true, 1, 40000, 80000, 1, 4, 20000]);
    assert.ok(l3.targetRows.every(s => s.agency_token));
    assert.deepEqual(pp.unmatched.map(s => s.product), ['']);
    // รหัสที่อยู่ได้หลายแถว (มีทั้งแถวเดี่ยว L8A และชุด L8A + L8B — "L8A" ตรงแถวเดี่ยวพอดี) · "L3,L8B" ไม่มีแถวไหนมีครบ = ไม่แตะ
    const g2 = splitGroup({ products: ['L8A', 'L8B', 'L3'], singles: ['L8A', 'L3'], bundles: [['L8A', 'L8B']],
        product_budgets: { L8A: '10000', 'L8A+L8B': '80000', L3: '120000' }, product_kols: { L8A: '1', 'L8A+L8B': '1', L3: '2' } });
    const pp2 = f.productSplitPlan({ group: g2, platform: 'TikTok', quota: 4, clips: 1, rows: [clip('L8A'), clip('L8B'), clip('L3,L8B')] });
    assert.deepEqual(pp2.parts.map(p => [p.label, p.rows.map(s => s.product)]), [['L8A', ['L8A']], ['L8A + L8B', ['L8B']], ['L3', []]]);
    assert.deepEqual(pp2.unmatched.map(s => s.product), ['L3,L8B']);
});

test('แยกงบต่อสินค้า: Platform มีเอเจนซี่ = ไม่แตะคนจ้างเองทุกสินค้า (แม้สินค้านั้นมีแต่คนจ้างเอง) · ไม่มีเอเจนซี่เลย = หารทุกคน', () => {
    // L13 มีแต่คนจ้างเอง 2 คน (ใส่ค่าตัวแล้ว 12,000 / ยังไม่ใส่) · L19 เอเจนซี่ 5 คน
    const ownL13 = [clip('L13', 12000, null), clip('L13', 0, null)];
    const agL19 = [1, 2, 3, 4, 5].map(() => clip('L19'));
    const pp = f.productSplitPlan({ group: splitGroup(), platform: 'TikTok', quota: 7, clips: 1, rows: [...ownL13, ...agL19] });
    const [l13, l19] = pp.parts;
    assert.deepEqual([l13.mixed, l13.targetRows.length, l13.ownPeople, l13.ownFees, l13.ownMissing, l13.quotaLeft, l13.perClip], [true, 0, 2, 12000, 1, 0, 0]);
    assert.deepEqual([l19.mixed, l19.targetRows.length, l19.perClip], [false, 5, 60000]);
    // L19 มีคนจ้างเอง 1 คน ค่าตัว 100,000 ปนกับเอเจนซี่ 4 คน: (300,000 − 100,000) ÷ (5 − 1) = 50,000
    const mix = f.productSplitPlan({ group: splitGroup(), platform: 'TikTok', quota: 7, clips: 1,
        rows: [...ownL13, clip('L19', 100000, null), ...agL19.slice(0, 4)] });
    assert.deepEqual([mix.parts[1].mixed, mix.parts[1].targetRows.length, mix.parts[1].perClip], [true, 4, 50000]);
    assert.equal(mix.parts[0].targetRows.length, 0, 'L13 ยังไม่แตะคนจ้างเอง');
    // ทั้ง Platform ทีมจ้างเองหมด = หารแบบปกติทุกสินค้า (กติกาเดิม: กลุ่มที่ไม่มีเอเจนซี่)
    const allOwn = f.productSplitPlan({ group: splitGroup(), platform: 'TikTok', quota: 7, clips: 1,
        rows: [...ownL13, ...[1, 2, 3, 4, 5].map(() => clip('L19', 0, null))] });
    assert.deepEqual(allOwn.parts.map(p => [p.mixed, p.targetRows.length, p.perClip]), [[false, 2, 15000], [false, 5, 60000]]);
});

test('แยกงบแต่ไม่แยกจำนวนคน: หลายสินค้า = หารไม่ได้ (quotaMissing) · สินค้าเดียว = ใช้โควตาทั้ง Platform', () => {
    const rows = [clip('L13'), clip('L19')];
    const pp = f.productSplitPlan({ group: splitGroup({ kol_split: false, product_kols: {} }), platform: 'TikTok', quota: 7, clips: 1, rows });
    assert.equal(pp.quotaMissing, true);
    assert.ok(pp.parts.every(p => p.perClip === 0), 'ไม่มีโควตาต่อสินค้า = ไม่หาร');
    const one = f.productSplitPlan({ group: splitGroup({ kol_split: false, product_kols: {}, products: ['L19'], singles: ['L19'], product_budgets: { L19: '70000' } }),
        platform: 'TikTok', quota: 7, clips: 1, rows: [clip('L19')] });
    assert.deepEqual([one.quotaMissing, one.parts[0].quota, one.parts[0].perClip], [false, 7, 10000]);
    // สินค้าที่ยังไม่ใส่งบ / จำนวนคน 0 = หารไม่ได้เฉพาะสินค้านั้น
    const zero = f.productSplitPlan({ group: splitGroup({ product_budgets: { L13: '0', L19: '300000' } }), platform: 'TikTok', quota: 7, clips: 1, rows });
    assert.deepEqual(zero.parts.map(p => p.perClip), [0, 60000]);
});
