// ===== หารค่าตัวเฉลี่ยของ 1 กลุ่ม × 1 Platform — แยกคนที่ทีมจ้างเองออกจากฝั่งเอเจนซี่ (ผู้ใช้สั่ง 15 ต.ค. 2026) =====
// คนที่ทีมจ้างเอง = แถวที่ทีมเพิ่มเองในหน้าแคมเปญ ไม่ได้ส่งมาทางลิงก์เอเจนซี่ (ไม่มี agency_token)
//   ค่าตัวของคนจ้างเองทีมใส่เองรายคน (ไม่เท่ากัน) — หารเฉลี่ยของเอเจนซี่ต้องไม่ไปแตะ และต้องหักเงินส่วนนี้ออกจากงบก่อน
// กลุ่มที่มีทั้งสองฝั่ง: ค่าตัวต่อคลิปของเอเจนซี่ = (งบ − ค่าตัวคนจ้างเองที่ใส่แล้ว) ÷ ((โควตา − จำนวนคนจ้างเอง) × คลิปต่อคน)
//   เช่น Jernis กลุ่มที่ 2 TikTok: (291,938 − 256,000) ÷ ((30 − 7) × 1) = 1,563
// กลุ่มที่ไม่มีเอเจนซี่เลย (ทีมจ้างเองทั้งกลุ่ม เช่น Review Watson) หรือไม่มีคนจ้างเอง = หารแบบเดิมทุกอย่าง: งบ ÷ (โควตา × คลิปต่อคน)
// ใช้ทั้งหน้าต่างหาร/ล้างค่าตัว (components/DivideFeesModal.jsx) และปุ่มในหน้าแคมเปญ — ไฟล์นี้ไม่แตะ DOM (เทสต์ใน node ได้)
import { toBlocks, isSplitBudget, isKolSplit, productRows, rowBudgetOf, productKolOf, rowOfProduct, productCodesIn } from './adGroups.js';

const fee = s => Number(s && s.budget) || 0;
const defaultKey = s => s.person_key || ('sub:' + s.id);

// ส่งมาทางลิงก์เอเจนซี่ = มี agency_token (ลิงก์ถูกลบไปแล้วก็ยังนับเป็นฝั่งเอเจนซี่)
export const isSelfHired = s => !String((s && s.agency_token) || '').trim();

// แผนการหาร — rows = คลิปของกลุ่ม × Platform ที่ไม่ได้ถูก "ไม่เลือก" (feeEligible)
// คืน targetRows = คลิปที่ปุ่มหาร/ล้างแตะได้ · mixed = กลุ่มนี้มีทั้งคนจ้างเองและเอเจนซี่
// forceMixed = ทั้ง Platform มีเอเจนซี่อยู่แล้ว (แยกงบต่อสินค้า) — คนจ้างเองในส่วนนี้ห้ามถูกแตะแม้ส่วนนี้จะไม่มีเอเจนซี่
export function splitPlan({ budget = 0, quota = 0, clips = 1, rows = [], personKey = defaultKey, forceMixed = false } = {}) {
    const own = rows.filter(isSelfHired);
    const agency = rows.filter(s => !isSelfHired(s));
    const mixed = own.length > 0 && (agency.length > 0 || forceMixed);
    const b = Number(budget) || 0, q = Number(quota) || 0, c = Number(clips) || 0;
    if (!mixed) {
        const divisor = q * c;
        const perClip = b > 0 && divisor > 0 ? Math.round(b / divisor) : 0;
        return { mixed, own, agency, targetRows: rows, ownPeople: 0, ownFees: 0, ownMissing: 0,
            budgetLeft: b, quotaLeft: q, divisor, perClip, rounding: perClip > 0 ? perClip * divisor - b : 0 };
    }
    const ownPeople = new Set(own.map(personKey)).size;
    const ownFees = own.reduce((n, s) => n + fee(s), 0);
    const ownMissing = own.filter(s => fee(s) <= 0 && s.fee_free !== true).length;   // ได้มาฟรี ≠ ยังไม่ใส่ (27 ต.ค.)
    const budgetLeft = b - ownFees;
    const quotaLeft = Math.max(0, q - ownPeople);
    const divisor = quotaLeft * c;
    const perClip = budgetLeft > 0 && divisor > 0 ? Math.round(budgetLeft / divisor) : 0;
    return { mixed, own, agency, targetRows: agency, ownPeople, ownFees, ownMissing,
        budgetLeft, quotaLeft, divisor, perClip, rounding: perClip > 0 ? perClip * divisor - budgetLeft : 0 };
}

// คลิปที่ปุ่มหาร/ล้างแตะได้ของกลุ่ม × Platform นี้ (ไม่ต้องรู้งบ) — ใช้เปิด/ปิดปุ่มล้างค่าตัวในหน้าแคมเปญ
export const feeTargets = rows => splitPlan({ rows }).targetRows;

// ===== งบแยกต่อสินค้า: หารเฉลี่ยในสินค้าเดียวกัน ไม่ใช่เอางบรวมทั้งกลุ่มมาหาร (ผู้ใช้สั่ง 8 ธ.ค. 2026) =====
// บล็อก Platform ที่ "แยกงบต่อสินค้า" (budget_mode 'split') → แต่ละแถวสินค้า (เดี่ยว / ชุด) หารของตัวเอง:
//   ค่าตัวต่อคลิปของแถว = งบของแถว ÷ (จำนวน KOL ของแถว × คลิปต่อคน)
//   เช่น Jula's Herb #86 กลุ่มที่ 3 TikTok: L13 ฿30,000 ÷ 2 คน = ฿15,000 · L19 ฿300,000 ÷ 5 คน = ฿60,000
//   (เดิมเอางบรวม ฿330,000 ÷ 7 คน = ฿47,143 ทุกคน)
// คลิปนับเข้าแถวที่รหัสในช่องสินค้าตรงกันพอดี (rowOfProduct — "L13" = แถว L13 · "L8A,L8B" = ชุด L8A + L8B)
//   ไม่ตรงพอดี = แถวเดียวที่มีทุกรหัสของคลิป (คลิปเก่าที่ใส่รหัสเดียวของชุด เช่น "L8A" → ชุด L8A + L8B) · ได้หลายแถว = ไม่แตะ
// คนจ้างเอง: ทั้ง Platform มีคลิปจากเอเจนซี่ = ไม่แตะค่าตัวคนจ้างเองทุกสินค้า (กติกาเดิม 15 ต.ค. ระดับกลุ่ม × Platform)
//   แต่ละสินค้าหักค่าตัว + จำนวนคนจ้างเองของสินค้านั้นออกจากงบ/จำนวน KOL ของสินค้า แล้วหารเฉพาะคลิปเอเจนซี่ของสินค้านั้น
//   ทั้ง Platform ไม่มีเอเจนซี่เลย = หารทุกคนตามสินค้าแบบปกติ
// โควตาของแถวมาจากจำนวน KOL ต่อสินค้า (kol_split) — ไม่ได้แยกจำนวนคนและมีหลายแถว = รู้โควตาแถวไม่ได้ → หารไม่ได้ (quotaMissing)
//   มีแถวเดียว = โควตาทั้ง Platform
// คลิปที่สินค้าไม่ตรงแถวไหน (ยังไม่เลือก / เลือกไม่ตรงชุด) = ไม่แตะ (unmatched) ให้หน้าต่างบอกจำนวน
// คืน null = บล็อกนี้ไม่ได้แยกงบ → ใช้ splitPlan ทั้งกลุ่มแบบเดิม
export function productSplitPlan({ group, platform, quota = 0, clips = 1, rows = [], personKey = defaultKey } = {}) {
    const b = group ? toBlocks(group).find(x => x && x.platform === platform) : null;
    if (!b || !isSplitBudget(b)) return null;
    const prs = productRows(b);
    const kolSplit = isKolSplit(b);
    const quotaMissing = !kolSplit && prs.length > 1;
    const rowKeyOf = s => {
        const exact = rowOfProduct(b, s && s.product);
        if (exact) return exact.key;
        const codes = productCodesIn(s && s.product, b.products);
        if (!codes.length) return null;
        const hits = prs.filter(r => codes.every(c => r.codes.includes(c)));
        return hits.length === 1 ? hits[0].key : null;
    };
    const keyOf = new Map(rows.map(s => [s, rowKeyOf(s)]));
    const forceMixed = rows.some(s => !isSelfHired(s));
    const parts = prs.map(r => {
        const mine = rows.filter(s => keyOf.get(s) === r.key);
        const budget = rowBudgetOf(b, r);
        const q = kolSplit ? productKolOf(b, r) : (prs.length === 1 ? (Number(quota) || 0) : 0);
        return { key: r.key, label: r.label, budget, quota: q, rows: mine, ...splitPlan({ budget, quota: q, clips, rows: mine, personKey, forceMixed }) };
    });
    return { parts, unmatched: rows.filter(s => !keyOf.get(s)), quotaMissing };
}
