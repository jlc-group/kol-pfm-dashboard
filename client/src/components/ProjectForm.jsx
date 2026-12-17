import { useEffect, useRef, useState } from 'react';
import { api, uploadFile } from '../api/client.js';
import Icon from './Icon.jsx';
import DatePicker from './DatePicker.jsx';
import { pickableProducts, productLabel, targetsForProduct, asTargetArray } from '../data/products.js';
import { CONTENT_FORMATS } from '../data/contentFormats.js';
import MultiSelect from './MultiSelect.jsx';
import { useAuth } from '../auth/AuthContext.jsx';
import { visibleBrands } from '../data/brands.js';
import { readProjectDraft, saveProjectDraft, clearProjectDraft, refreshDraftTargets, fileLabel } from '../utils/projectDraft.js';
import {
    groupPlatforms, splitCsv, needTarget, contentTypesFor, campaignTypesFor,
    emptyTier, emptySet, emptyBlock, blocksKol, toBlocks, flattenBlocks,
    num, blocksBudget, platformBudgets, blocksProducts, withProductTargets, packProductTargets,
    needCampaign, campaignIsCtype, withCampaignFromCtype, packCampaigns, setTypeOk, isSplitBudget, productBudgetSum, packBudgets,
    isSplitConcept, isBlockSplitConcept, packConcepts, conceptParts,
    isKolSplit, productKolOf, productKolSum, kolSplitState, kolSplitProblem, packKols, kolAutoTier, syncAutoKols, seedKolSplit,
    blockTierNames, unifyTiers, setSetKols, setKol, settleKols, KOL_TIERS, MIXED_TIER,
    productRows, makeBundle, splitBundle, removeRow, addSingle, blockSingles, blockBundles, rowKeyOf, rowTargetsOf,
    packBundles, copyProductSet, sameProductSet,
    needCart, setCartOk, cartValue, packCart, withSetCart, cartConflicts
} from '../data/adGroups.js';
import { campaignProductCodes, readinessAnchor, earliestPost, readinessProblems, todayTH, isDay, minEndDay } from '../data/campaignTimeline.js';
import { fmtDate } from '../utils/date.js';

// รายชื่อทีมงานที่รับเป็น Owner ของแคมเปญ — แก้/เพิ่มชื่อตรงนี้ได้เลย
// ตั้งใจไม่ดึงจากรายชื่อผู้ใช้ในระบบ เพราะบัญชีล็อกอิน (admin/member) ไม่ใช่คนที่ดูแลแคมเปญจริง
// รายชื่อคนดูแล/คนสร้าง ดึงจากผู้ใช้จริงที่อนุมัติแล้ว (เดิมเป็นรายชื่อตายตัวในโค้ด
// คนเข้าใหม่เลยไม่โผล่ ต้องมาแก้โค้ดทุกครั้ง)
// กลุ่ม Target สำหรับการยิงแอด (ตามช่วงอายุ)
// Content Type ต่างกันตาม Platform — Facebook ใช้ชุดของแอด ไม่ใช่ Review/Sale เหมือนช่องทางอื่น
// Content Type / Target / โครงการแบ่งงาน 3 ชั้น อยู่ที่ data/adGroups.js (ใช้ร่วมกับหน้าอื่น)
// รูปแบบสื่อที่ต้องการจาก KOL กลุ่มนี้
// ชื่อที่หน้าเว็บใช้: media_type (Photo / VDO) = "Format" · content_format (Review, Tie-in ...) = "Style" · campaign = "Campaign"
// ชื่อช่องในฐานข้อมูลยังเป็นแบบเดิม เปลี่ยนแค่ป้ายที่คนเห็น
const MEDIA_TYPES = ['Photo', 'VDO'];
const CODE_EXPIRE_OPTS = [7, 30, 60, 180, 365]; // จำนวนวัน Gencode ให้เลือก
const GROUP_PLATFORMS = ['TikTok', 'Instagram', 'Facebook', 'Lemon8', 'X', 'YouTube'];
// ตัวเลือก Tier ของ Platform — 4 Tier ปกติ + "คละ Tier" (เอเจนซี่เลือก Tier ของแต่ละคนเองตอนกรอกรายชื่อ · 19 ต.ค. 2026)
const TIERS = [...KOL_TIERS, MIXED_TIER];
// จำนวน KOL รวมของกลุ่ม = ผลรวมทุกแถว allocation (Platform/Tier/จำนวน)
const groupTotalKol = g => ((g.blocks && g.blocks.length)
    ? blocksKol(g.blocks)
    : (g.allocations || []).reduce((s, a) => s + (Number(a.kols) || 0), 0));
// สร้าง "กลุ่มโฆษณา" เริ่มต้นจากข้อมูลเดิม (รองรับ ad_groups / products[{name,target}] / products[string])
// เลือกแบบ checkbox ติ๊กได้หลายตัวพร้อมกัน (ใช้ทั้งสินค้าและกลุ่ม Target)
// options = [{ value, label }]
// buttonText = ข้อความบนปุ่มแทนแบบปกติ (เช่นโชว์ชื่อที่เลือกไว้) · buttonTitle = tooltip ของปุ่ม
// ช่องข้อความที่ยืดสูงตามจำนวนบรรทัดเอง — ใช้กับ Concept ที่ใส่ได้หลายอัน (กด Enter ขึ้นบรรทัดใหม่)
// ไม่มีแถบเลื่อนในช่อง เห็นทุกบรรทัดพร้อมกัน · ยืดใหม่ทุกครั้งที่ค่าเปลี่ยน (รวมตอนโหลดค่าเดิมมาแก้)
// ช่องที่ยังว่างต้องปล่อยให้สูงเท่า 1 บรรทัดตามปกติ — scrollHeight นับความสูงของข้อความบอกใบ้ที่ตกบรรทัดด้วย
// ถ้าตั้งความสูงตามนั้น ช่องว่างจะสูงเกินแล้วหดวูบตอนพิมพ์ตัวแรก
function AutoTextarea({ value, ...rest }) {
    const ref = useRef(null);
    // scrollHeight ไม่รวมเส้นขอบ แต่ช่องนี้คิดความสูงแบบรวมขอบ (border-box) ถ้าไม่บวกคืนช่องจะเตี้ยลง 2px ตอนพิมพ์ตัวแรก
    const fit = el => {
        if (!el) return;
        el.style.height = 'auto';
        if (!el.value) { el.style.height = ''; return; }
        const cs = window.getComputedStyle(el);
        const edge = cs.boxSizing === 'border-box'
            ? (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0) : 0;
        el.style.height = (el.scrollHeight + edge) + 'px';
    };
    useEffect(() => { fit(ref.current); }, [value]);
    return <textarea {...rest} ref={ref} rows={1} value={value} onInput={e => fit(e.target)} />;
}

// skipAll = ค่าที่ปุ่ม "เลือกทั้งหมด" ไม่ต้องติ๊กให้ (ช่องเลือกสินค้า: สินค้าที่อยู่ในชุดแล้ว — ติ๊กเองทีละตัวได้ ผลรีวิว 12 พ.ย.)
// ค้นหา: ไม่สนตัวพิมพ์เล็ก/ใหญ่ ช่องว่าง - _ . ("bta102" เจอ "BTA1-02")
const searchKey = s => String(s == null ? '' : s).toLowerCase().replace(/[\s\-_.]/g, '');
// searchPlaceholder = มีช่องค้นหาบนสุดของกล่อง (15 ธ.ค. 2026 · กล่องเลือกสินค้า) · ค้นจาก option.search (ไม่มี = label)
//   ค้นอยู่ = ปุ่มเลือก/ยกเลิกทั้งหมดทำเฉพาะตัวที่ค้นเจอ · ปิดกล่อง = ล้างคำค้น
function CheckMultiSelect({ options, selected, onToggle, disabled, disabledText, placeholder, emptyText, allLabel = 'ทั้งหมด', buttonText, buttonTitle, skipAll = [], searchPlaceholder }) {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    if (disabled) return <div className="product-picker pms-disabled">{disabledText}</div>;
    const q = searchPlaceholder ? searchKey(query) : '';
    const shown = q ? options.filter(o => searchKey(o.search != null ? o.search : o.label).includes(q)) : options;
    // ตัวที่ปุ่มเลือก/ยกเลิกทั้งหมดแตะได้จริง = ที่ค้นเจอ ยกเว้น skipAll ที่ยังไม่ได้ติ๊ก (สินค้าในชุดที่ยังไม่มีแถวเดี่ยว — ต้องติ๊กเองทีละตัว)
    const actionable = shown.filter(o => !skipAll.includes(o.value) || selected.includes(o.value));
    const allSelected = actionable.length > 0 && actionable.every(o => selected.includes(o.value));
    // เลือก/ยกเลิกทุกตัว (ที่ค้นเจอ) ในครั้งเดียว (toggle เฉพาะตัวที่ต่างจากสถานะที่ต้องการ)
    const selectAll = () => actionable.forEach(o => { if (!selected.includes(o.value)) onToggle(o.value); });
    const clearAll = () => actionable.forEach(o => { if (selected.includes(o.value)) onToggle(o.value); });
    const close = () => { setOpen(false); setQuery(''); };
    return (
        <div className="pms">
            <button type="button" className="product-picker pms-toggle" onClick={() => (open ? close() : setOpen(true))} title={buttonTitle}>
                <span className="pms-text">{buttonText != null ? buttonText : `${placeholder} ${selected.length > 0 ? `(เลือกแล้ว ${selected.length})` : '(ติ๊กได้หลายตัว)'}`}</span>
                <span className="pms-caret">{open ? '▲' : '▼'}</span>
            </button>
            {open && (
                <div className="pms-panel">
                    {options.length === 0 ? (
                        <div className="pms-empty">{emptyText}</div>
                    ) : (
                        <>
                            {/* ช่องค้นหา + ปุ่มเลือกทั้งหมด ล็อกไว้บนสุดของกล่องตอนเลื่อน */}
                            <div className={'pms-head' + (searchPlaceholder ? ' with-search' : '')}>
                                {searchPlaceholder && (
                                    <input type="search" className="pms-search" autoFocus value={query} placeholder={searchPlaceholder} aria-label={searchPlaceholder}
                                        onChange={e => setQuery(e.target.value)}
                                        // Enter ในช่องค้นหาห้ามส่งฟอร์มแคมเปญ
                                        onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} />
                                )}
                                {actionable.length > 0 && (
                                    <button type="button" className="pms-all" onClick={allSelected ? clearAll : selectAll}>
                                        {q ? (allSelected ? `✕ ยกเลิกทุกตัวที่ค้นเจอ (${actionable.length})` : `☑ เลือกทุกตัวที่ค้นเจอ (${actionable.length})`)
                                            : (allSelected ? `✕ ยกเลิก${allLabel}` : `☑ เลือก${allLabel}`)}
                                    </button>
                                )}
                            </div>
                            {shown.length === 0 && <div className="pms-empty">ไม่พบ "{query.trim()}"</div>}
                            {shown.map(o => (
                                <label className={'pms-item' + (selected.includes(o.value) ? ' on' : '')} key={o.value}>
                                    <input type="checkbox" checked={selected.includes(o.value)} onChange={() => onToggle(o.value)} />
                                    <span>{o.label}</span>
                                </label>
                            ))}
                        </>
                    )}
                    <button type="button" className="pms-done" onClick={close}>เสร็จ ({selected.length})</button>
                </div>
            )}
        </div>
    );
}

// โครงการแบ่งงานในกลุ่ม 3 ชั้น:
//   บล็อก Platform (มี Target ของ Platform นั้น)
//     -> ชุด Content Type (Campaign / Content Type / Format / Style)
//        -> แถว Tier (Tier / จำนวน KOL)  <- จำนวนคนอยู่ชั้นนี้ที่เดียว
const emptyAlloc = () => ({ tier: '', kols: '' });
// งบใส่ 0 ได้ (ผู้ใช้สั่ง 12 พ.ย. 2026 — แคมเปญ / สินค้าที่ไม่เสียค่าใช้จ่าย) · ช่องว่าง = ยังไม่ได้ใส่ (ต่างจาก 0)
const moneyFilled = v => v !== undefined && v !== null && String(v).trim() !== '';
// รับเฉพาะตัวเลข · ตัด 0 นำหน้า ("007" → "7" · "0" ยังเป็น "0")
const cleanMoney = v => String(v).replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, '');
   // Platform ย้ายไปอยู่ระดับกลุ่มแล้ว (allocation เหลือแค่ Tier/จำนวน)
const genKey = () => 'g' + Math.random().toString(36).slice(2, 9);
const newGroup = (over = {}) => ({ key: genKey(), platform: '', concept: '', clips: [], target: [], content_type: '', media_type: '', content_format: '', products: [], allocations: [emptyAlloc()], blocks: [], brief: '', draft: '', budget: '', code_expire: 60, no_gencode: false, ...over });
// แปลงข้อมูลเดิม → allocations แบบใหม่ (เหลือ tier/kols) + คืน platform ของกลุ่ม
function migAllocations(g) {
    if (Array.isArray(g.allocations) && g.allocations.length) return g.allocations.map(a => ({ tier: a.tier || '', kols: a.kols ?? '' }));
    if (g.tier_kols && Object.keys(g.tier_kols).length) {
        const al = Object.entries(g.tier_kols).filter(([, v]) => Number(v) > 0).map(([tier, v]) => ({ tier, kols: v }));
        if (al.length) return al;
    }
    if (g.tier && g.kol_count) return [{ tier: g.tier, kols: g.kol_count }];
    return [emptyAlloc()];
}
// Platform ของกลุ่ม — ในฟอร์มเก็บเป็นสตริงคั่นคอมมา (MultiSelect ใช้รูปแบบนี้)

const migPlatform = g => groupPlatforms(g).join(',');

function initGroups(editing) {
    if (Array.isArray(editing?.ad_groups) && editing.ad_groups.length) {
        // ข้อมูลเดิมงบเก็บต่อ Platform — ถ้ากลุ่มยังไม่มี budget และ Platform นั้นมีกลุ่มเดียว ให้สืบค่าจากงบ Platform
        const pb = editing.platform_budgets || {};
        const groupsPerPlat = {};
        editing.ad_groups.forEach(g => { const p = migPlatform(g); groupsPerPlat[p] = (groupsPerPlat[p] || 0) + 1; });
        return editing.ad_groups.map(g => {
            const plat = migPlatform(g);
            const seededBudget = (g.budget != null && g.budget !== '') ? g.budget : ((groupsPerPlat[plat] === 1 && Number(pb[plat]) > 0) ? pb[plat] : '');
            return newGroup({ key: g.key || genKey(), platform: plat, concept: g.concept || '', clips: [...(g.clips || [])], target: asTargetArray(g.target), content_type: g.content_type || '', media_type: g.media_type || '', content_format: g.content_format || '', brief: g.brief || '', products: [...(g.products || [])], allocations: migAllocations(g), blocks: toBlocks(g, plat).map(withProductTargets).map(withCampaignFromCtype).map(seedKolSplit).map(unifyTiers), budget: seededBudget, code_expire: Number(g.code_expire) || 60, no_gencode: g.no_gencode === true });
        });
    }
    const prods = editing?.products || [];
    if (!prods.length) return [];
    if (typeof prods[0] === 'string') return [newGroup({ products: [...prods] })];
    const byT = {};
    prods.forEach(p => { const t = p.target || ''; (byT[t] = byT[t] || []).push(p.name); });
    return Object.entries(byT).map(([t, names]) => newGroup({ target: t ? [t] : [], products: names }));
}
const STATUS = [
    { value: 'Draft', label: 'ร่าง' },
    { value: 'Active', label: 'กำลังทำ' },
    { value: 'Completed', label: 'เสร็จสิ้น' },
    { value: 'Cancelled', label: 'ยกเลิก' }
];

// ช่องบนของฟอร์ม (ตอนเปิดฟอร์ม / ตอนกด "ล้างฟอร์ม")
const initForm = editing => ({
    name: editing?.name || '',
    brand: editing?.brand || '',
    objective: editing?.objective || '',
    brief_link: editing?.brief_link || '',
    // ไม่เติมชื่อคนที่ล็อกอินให้อัตโนมัติแล้ว — ให้เลือกจากรายชื่อทีมงานเอง
    // ช่องเดียว "Project Owner" (19 ต.ค. 2026: เดิมช่อง Project Creator) — แคมเปญเก่าที่ยังไม่มี owner ใช้ชื่อผู้สร้างเป็นค่าเริ่ม
    owner: editing?.owner || editing?.creator || '',
    creator: editing?.creator || '',
    budget: editing?.budget ?? '',
    kol_target: editing?.kol_target ?? '',
    start_date: editing?.start_date || '',
    end_date: editing?.end_date || '',
    status: editing?.status || 'Draft'
});

// ฟอร์มสร้าง/แก้ไขแคมเปญ (ใช้ร่วมกันทั้งหน้า Projects และ ProjectDetail)
// คลิกพื้นหลังไม่ปิดหน้าต่าง (ผู้ใช้สั่ง 21 ต.ค. 2026 — เผลอคลิกนอกกรอบแล้วข้อมูลหาย) ปิดได้ที่ × / ยกเลิก เท่านั้น
// สร้างใหม่: ข้อมูลที่กรอกเก็บเป็นร่างตลอด (utils/projectDraft.js) — ปิดก่อนกดสร้าง แล้วกดสร้างใหม่ ข้อมูลเดิมกลับมา
// focusGroup = ลำดับกลุ่ม (0, 1, ...) ที่กดมาจากการ์ดกลุ่มหน้าแคมเปญ (30 พ.ย. 2026) — เปิดมาแสดงเฉพาะกลุ่มนั้น
// บันทึกเหมือนแก้แคมเปญปกติ (ส่งทั้งแคมเปญ) ส่วนที่ซ่อนอยู่ไม่ถูกแตะ · กด "แสดงทั้งแคมเปญ" ดู/แก้ส่วนอื่นได้
export default function ProjectForm({ editing, onClose, onSaved, focusGroup = null }) {
    const isEdit = !!editing;
    // แบรนด์ให้เลือกเฉพาะที่ตัวเองมีสิทธิ์ (admin/manager เห็นครบ) — server ตรวจซ้ำอีกชั้นที่ routes/projects.js
    const { user } = useAuth();
    const uid = user ? user.id : null;
    // ร่างที่กู้มาตอนเปิด (สร้างใหม่เท่านั้น) — null = เริ่มฟอร์มเปล่า
    // Target ในร่างที่ Admin เปลี่ยนชื่อ/ซ่อนไปแล้วระหว่างนั้น เอาออก (แถวนั้นกลับเป็นยังไม่เลือก) แล้วบอกในป้าย
    const [restored, setRestored] = useState(() => {
        const d = isEdit ? null : readProjectDraft(uid);
        if (!d) return null;
        const { groups, dropped } = refreshDraftTargets(d.adGroups, targetsForProduct);
        return { ...d, adGroups: groups, dropped };
    });
    const [form, setForm] = useState(() => (restored ? { ...initForm(null), ...restored.form } : initForm(editing)));
    const [adGroups, setAdGroups] = useState(() => (restored ? restored.adGroups : initGroups(editing)));
    // ไทม์ไลน์ล็อก (30 พ.ย. 2026) — ประกาศก่อน effect เก็บร่างที่อ้างถึง (ไม่งั้น TDZ ตอน render)
    // ร่างที่กู้มาเก็บความพร้อม + admin ข้ามกติกาไว้ด้วย (ผลรีวิว) — วันที่ของเข้าที่ผ่านไปแล้ว (กู้ร่างวันหลัง) ล้างให้เลือกใหม่
    const [productReady, setProductReady] = useState(() => {
        const pr = restored && restored.productReady && typeof restored.productReady === 'object' ? restored.productReady : {};
        const t = todayTH();
        return Object.fromEntries(Object.entries(pr).map(([c, it]) => [c, it && it.status === 'pending' && it.eta && it.eta < t ? { ...it, eta: '' } : it]));
    });      // { CODE: { status: 'ready'|'pending', eta } } (สร้างใหม่เท่านั้น)
    const [tlOverride, setTlOverride] = useState(() => (restored && restored.tlOverride && typeof restored.tlOverride === 'object'
        ? { on: !!restored.tlOverride.on, reason: String(restored.tlOverride.reason || '') } : { on: false, reason: '' }));   // admin ข้ามกติกา 3 สัปดาห์
    // งานสั้น (17 ธ.ค. 2026): วันจบปกติต้องห่างจากวันเริ่มลงคลิป ≥ 1 เดือน · งานที่ต้องจบเร็ว (เช่น อีเว้นท์) ติ๊กแล้วใส่หมายเหตุ — ใครสร้างก็ได้
    const [tlShort, setTlShort] = useState(() => (restored && restored.tlShort && typeof restored.tlShort === 'object'
        ? { on: !!restored.tlShort.on, note: String(restored.tlShort.note || '') } : { on: false, note: '' }));
    const [focusIdx, setFocusIdx] = useState(() => (isEdit && Number.isInteger(focusGroup) && focusGroup >= 0 ? focusGroup : null));
    const focus = focusIdx !== null && focusIdx < adGroups.length ? focusIdx : null;   // กลุ่มหาย (ไม่น่าเกิด) = ฟอร์มเต็ม
    const groupEls = useRef({});
    // ออกจากโหมดกลุ่มเดียว → เลื่อนไปที่กลุ่มเดิมในฟอร์มเต็ม
    function showWholeCampaign() {
        const at = focus;
        setFocusIdx(null);
        if (at === null) return;
        requestAnimationFrame(() => { const el = groupEls.current[at]; if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start' }); });
    }
    // รหัสสินค้าที่แคมเปญนี้บันทึกไว้ตอนเปิดฟอร์ม — สินค้าที่ Admin ซ่อนแล้วแต่แคมเปญนี้ใช้อยู่ เผลอติ๊กออกยังติ๊กกลับได้
    // สร้างใหม่ (รวมร่างที่กู้มา) ไม่มี — สินค้าที่ซ่อนแล้วไม่ควรเข้าแคมเปญใหม่ (ที่ติ๊กอยู่ในร่างยังเห็นจนกว่าจะติ๊กออก)
    const [savedCodes] = useState(() => (isEdit ? [...new Set(adGroups.flatMap(g => [...(g.products || []), ...(g.blocks || []).flatMap(b => b.products || [])]))] : []));
    // ชุดสินค้า: แถวที่ติ๊กไว้รอกด 🔗 รวมเป็นชุด — { 'คีย์กลุ่ม::Platform': [รหัส] } (ไม่ถูกบันทึก)
    const [bundlePick, setBundlePick] = useState({});
    // Platform ไม่ใช่ state แยกอีกแล้ว — อ่านจากกลุ่มสินค้าที่มีอยู่
    // (บรีฟหลัก/validate/ตอนบันทึก ยังใช้ตัวแปรชื่อเดิม จึงไม่ต้องแก้ที่อื่น)
    const platforms = [...new Set(adGroups.flatMap(g => splitCsv(g.platform)))];
    const [briefFile, setBriefFile] = useState(() => (restored ? restored.briefFile : null));
    const [productBriefs, setProductBriefs] = useState(() => (restored ? restored.productBriefs : (editing?.product_briefs || {}))); // { code: { link, file } }
    const [pbFiles, setPbFiles] = useState(() => (restored ? restored.pbFiles : {})); // code -> File (รออัปโหลดหลังบันทึก)
    const setPbLink = (code, link) => { setProductBriefs(m => ({ ...m, [code]: { ...(m[code] || {}), link } })); setPbFiles(f => { const n = { ...f }; delete n[code]; return n; }); };
    const setPbFile = (code, file) => { setPbFiles(f => ({ ...f, [code]: file })); setProductBriefs(m => ({ ...m, [code]: { ...(m[code] || {}), link: '' } })); };
    // บรีฟต่อ Platform เลิกใช้แล้วทั้งหมด (ซ้ำกับบรีฟหลักของแคมเปญ) ไม่อ่านและไม่เขียนต่อ
    const briefInputRef = useRef(null);
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);
    const [owners, setOwners] = useState([]);
    useEffect(() => {
        api('/users/options')
            .then(res => setOwners((res.data || []).map(u => u.name)))
            .catch(() => setOwners([]));
    }, []);
    const OWNERS = owners;
    // เก็บร่างทุกครั้งที่ฟอร์มเปลี่ยน (สร้างใหม่เท่านั้น) — ปิดหน้าต่าง / รีเฟรช / ปิดแท็บ เมื่อไหร่ก็ได้ ไม่ต้องกดอะไร
    // created = สร้างสำเร็จแล้ว ห้ามเก็บซ้ำ (ไม่งั้นกดสร้างใหม่ได้ร่างของแคมเปญที่สร้างไปแล้ว)
    // รอบแรกตอนเปิดไม่เก็บ — แค่เปิดดูแล้วปิด เวลาในป้าย/อายุร่างต้องเป็นของตอนกรอกจริง และรายชื่อไฟล์ที่ต้องเลือกใหม่ไม่หาย
    // pending = ไฟล์จากร่างก่อนรีเฟรชที่ยังไม่ได้เลือกใหม่ — จำต่อไปจนกว่าจะเลือกไฟล์/ใส่ลิงก์แทน หรือกดล้างฟอร์ม
    const created = useRef(false);
    const mounted = useRef(false);
    useEffect(() => {
        if (!mounted.current) { mounted.current = true; return; }
        if (isEdit || created.current) return;
        saveProjectDraft(uid, { form, adGroups, productBriefs, briefFile, pbFiles, productReady, tlOverride, tlShort, pending: restored ? restored.lostFiles : [] });
    }, [isEdit, uid, form, adGroups, productBriefs, briefFile, pbFiles, productReady, tlOverride, tlShort, restored]);
    function clearForm() {
        if (!window.confirm('ล้างข้อมูลที่กรอกไว้ทั้งหมด แล้วเริ่มกรอกใหม่?')) return;
        clearProjectDraft(uid);
        setForm(initForm(null));
        setAdGroups([]);
        setProductBriefs({});
        setPbFiles({});
        setBriefFile(null);
        if (briefInputRef.current) briefInputRef.current.value = '';
        setBundlePick({});
        setProductReady({});
        setTlOverride({ on: false, reason: '' });
        setTlShort({ on: false, note: '' });
        setError('');
        setRestored(null);
    }
    // ===== ไทม์ไลน์ล็อก + สินค้าพร้อมส่ง (30 พ.ย. 2026 · กติกาที่ server/src/store/campaignTimeline.js) =====
    // สร้าง: วันที่ 0 = วันนี้ · บอกความพร้อมสินค้าทุกตัว · วันลงคลิป ≥ วันเริ่มนับ + 21 · สร้างแล้วล็อก
    // แก้ไขแคมเปญที่ล็อกแล้ว: วันที่ / คนสร้าง แก้ในฟอร์มนี้ไม่ได้ (ไม่ส่งไป server) — เปลี่ยนที่ปุ่ม "เลื่อนไทม์ไลน์" หน้าแคมเปญ
    const isAdmin = user?.role === 'admin';
    const tlLocked = isEdit && !!(editing && editing.timeline);
    const setReady = (code, patch) => setProductReady(m => ({ ...m, [code]: { ...(m[code] || {}), ...patch } }));
    const brandOpts = visibleBrands(user);
    // ตอนแก้ไข ถ้าแบรนด์เดิมไม่อยู่ในรายการ (เช่นชื่อแบรนด์เก่า) ต้องโชว์ไว้ ไม่งั้นช่องจะว่างแล้วบันทึกไม่ผ่าน
    const keepBrand = isEdit && editing.brand && !brandOpts.includes(editing.brand) ? editing.brand : null;

    function update(k, v) { setForm(f => ({ ...f, [k]: v })); }
    // เริ่มจากกลุ่มสินค้า แล้วค่อยเลือก Platform ในหัวกลุ่ม
    const addGroup = () => setAdGroups(g => [...g, newGroup()]);
    const removeGroup = i => setAdGroups(g => g.filter((_, idx) => idx !== i));
    // คลิปต่อคนของกลุ่ม (ชื่อคลิป) — ว่าง = 1 คน 1 คลิป
    // ---- แบ่งงานในกลุ่ม: บล็อก Platform -> ชุด Content Type -> แถว Tier ----
    // เลือก/เอา Platform ออก แล้วให้บล็อกตามไปด้วย (ของที่กรอกไว้ของ Platform เดิมยังอยู่)
    function setGroupPlatforms(i, csv) {
        setAdGroups(gs => gs.map((x, idx) => {
            if (idx !== i) return x;
            const plats = splitCsv(csv);
            // บล็อกใหม่แยกจำนวนคนต่อสินค้าเสมอ (6 ต.ค. 2026 — จำนวนคนใส่ที่สินค้า)
            const blocks = plats.map(p => (x.blocks || []).find(b => b.platform === p) || seedKolSplit(emptyBlock(p)));
            return { ...x, platform: csv, blocks };
        }));
    }
    // ทุกการแก้บล็อกผ่านตรงนี้ — Platform ที่มี Content Type เดียว + Tier เดียว เขียนจำนวนรวมจากสินค้าลงแถว Tier ให้ทุกครั้ง (syncAutoKols)
    const mapBlock = (i, bi, fn) => setAdGroups(gs => gs.map((x, idx) =>
        idx !== i ? x : ({ ...x, blocks: (x.blocks || []).map((b, j) => j !== bi ? b : syncAutoKols(settleKols(fn(b)))) })));
    // Target ของแถวสินค้าในบล็อก (1 แถว = 1 สินค้า หรือ 1 ชุด) — เก็บต่อแถว (row_targets) · Target ต่อรหัส / รวมของบล็อกคิดใหม่ตอนบันทึก
    // สินค้าเดียวกันอยู่หลายแถวได้ (12 พ.ย. 2026) — แถว L10 กับชุด L10 + L20 เลือก Target ต่างกันได้
    const toggleRowTarget = (i, bi, key, t) => mapBlock(i, bi, b => {
        const rt = { ...(b.row_targets || {}) };
        const cur = asTargetArray(rt[key]);
        rt[key] = cur.includes(t) ? cur.filter(v => v !== t) : [...cur, t];
        return { ...b, row_targets: rt };
    });
    // เพิ่มชุด Content Type — ก๊อป Campaign / Format (Photo/VDO) / Style ของชุดก่อนหน้ามาให้ กรอกน้อยลง
    // Facebook / Instagram ไม่ก๊อป Campaign — ช่องนี้คือตัวแยกชุด (แทน Content Type) ชุดใหม่ต้องเลือกเอง ไม่งั้นได้ชุดซ้ำ
    const addSet = (i, bi) => mapBlock(i, bi, b => {
        const last = b.sets[b.sets.length - 1] || {};
        const copyCampaign = needCampaign(b.platform) && !campaignIsCtype(b.platform);
        // Tier ใช้ร่วมทุกชุด — ชุดใหม่ได้ Tier ของ Platform ไปด้วย (จำนวนคนของชุดใหม่เริ่มว่าง)
        return { ...b, sets: [...b.sets, emptySet({ campaign: copyCampaign ? (last.campaign || '') : '', media_type: last.media_type || '', content_format: last.content_format || '',
            tiers: blockTierNames(b).map(tier => ({ tier, kols: '' })) })] };
    });
    const removeSet = (i, bi, si) => mapBlock(i, bi, b => ({ ...b, sets: b.sets.length > 1 ? b.sets.filter((_, j) => j !== si) : b.sets }));
    const setBlockBudget = (i, bi, v) => mapBlock(i, bi, b => ({ ...b, budget: cleanMoney(v) }));
    // งบของ Platform: รวมก้อนเดียว ↔ แยกต่อสินค้า — ตอนแยก b.budget = ผลรวมของสินค้าเสมอ (งบกลุ่ม/รวมทั้งกลุ่มอ่านค่านี้)
    // เปลี่ยนเป็นแยก: ช่องงบของแต่ละสินค้าเริ่มว่าง (ไม่เดาตัวเลขให้) · กลับเป็นก้อนเดียว: ยกผลรวมที่ใส่ไว้มา ถ้ายังไม่ได้ใส่คืนงบก้อนเดิม
    const setBudgetMode = (i, bi, mode) => mapBlock(i, bi, b => {
        if (mode === 'split') {
            if (isSplitBudget(b)) return b;
            const next = { ...b, budget_mode: 'split', product_budgets: { ...(b.product_budgets || {}) }, budget_before_split: b.budget };
            const sum = productBudgetSum(next);
            return { ...next, budget: sum > 0 ? String(sum) : '' };
        }
        if (!isSplitBudget(b)) return b;
        const sum = productBudgetSum(b);
        // ใส่งบของสินค้าไว้แล้ว (รวม 0 = ไม่มีค่าใช้จ่าย) = ยกผลรวมมา · ยังไม่ได้ใส่สักแถว = คืนงบก้อนเดิม
        const any = productRows(b).some(r => moneyFilled((b.product_budgets || {})[r.key]));
        return { ...b, budget_mode: 'total', budget: any ? String(sum) : (b.budget_before_split || '') };
    });
    // ค่าของแถว (งบ / Concept / จำนวนคน) เก็บที่ key ของแถว — สินค้าเดี่ยว = รหัส · ชุด = "L10+L20" (ดู productRows ใน adGroups.js)
    const setProductBudget = (i, bi, key, v) => mapBlock(i, bi, b => {
        const pb = { ...(b.product_budgets || {}), [key]: cleanMoney(v) };
        const sum = productBudgetSum({ ...b, product_budgets: pb });
        return { ...b, product_budgets: pb, budget: sum > 0 ? String(sum) : '' };
    });
    // สินค้า / คลิปต่อคน ย้ายมาอยู่ระดับ Platform แล้ว
    // เลือก/เอาสินค้าออก — แถว Target ของสินค้านั้นเกิด/หายตามไปด้วย
    // Target เริ่มต้นของสินค้าที่เพิ่งเข้ามาในบล็อก (ติ๊กเพิ่มทีละตัว / ใช้สินค้าเหมือน Platform อื่น)
    const seedTargetOf = (b, code) => {
        // สินค้าที่มี Target ให้เลือกตัวเดียว (เช่น Beauterry) ติ๊กให้เลย ไม่ต้องเปิดเลือกทีละแถว — กด × เอาออกได้
        const only = needTarget(b.platform) && targetsForProduct(code).length === 1 ? targetsForProduct(code) : [];
        // Target เดิมที่ค้างอยู่ (แคมเปญเก่า) และเป็นของสินค้าที่เพิ่งเพิ่ม → ติ๊กคืนให้ตามที่คำเตือนบอกไว้
        const back = asTargetArray(b.legacy_orphans).filter(t => targetsForProduct(code).includes(t));
        return [...new Set([...only, ...back])];
    };
    // ช่องเลือกสินค้า = แถวเดี่ยว (12 พ.ย. 2026 — สินค้าเดียวกันอยู่ได้หลายแถว)
    // ติ๊ก = เพิ่มแถวเดี่ยวของสินค้านั้น (รวมเป็นชุดไปแล้วก็ติ๊กเพิ่มแถวเดี่ยวได้อีก) · ติ๊กออก = เอาแถวเดี่ยวออก (ชุดที่มีสินค้านั้นไม่โดน)
    // สินค้าที่ไม่เหลือแถวไหนแล้ว = ออกจาก Platform นี้ · ค่าของแถวที่เอาออก (งบ / Concept / จำนวนคน / Target) หายไปด้วย งบรวมคิดใหม่ — removeRow
    const toggleBlockProduct = (i, bi, code) => mapBlock(i, bi, b => (blockSingles(b).includes(code)
        ? removeRow(b, code)
        : addSingle(b, code, seedTargetOf(b, code))));
    // × ที่แถว — แถวเดี่ยว = เอาแถวนั้นออก · ชุด = เอาชุดนั้นออก
    const removeBlockRow = (i, bi, key) => mapBlock(i, bi, b => removeRow(b, key));
    const addBlockClip = (i, bi) => mapBlock(i, bi, b => ({ ...b, clips: [...(b.clips || []), ''] }));
    const removeBlockClip = (i, bi, ci) => mapBlock(i, bi, b => ({ ...b, clips: (b.clips || []).filter((_, j) => j !== ci) }));
    const setBlockClip = (i, bi, ci, v) => mapBlock(i, bi, b => ({ ...b, clips: (b.clips || []).map((c, j) => j === ci ? v : c) }));
    const setSetField = (i, bi, si, k, v) => mapBlock(i, bi, b => ({
        ...b, sets: b.sets.map((s, j) => j !== si ? s : ({ ...s, [k]: v }))
    }));
    // Tier ระดับ Platform — ใช้ร่วมทุก Content Type ไม่มีจำนวนคน (ผู้ใช้สั่ง 6 ต.ค. 2026) · แก้ / เพิ่ม / ลบ พร้อมกันทุกชุด
    // (ข้อมูลยังเก็บรูปเดิม sets[].tiers — ดู unifyTiers / setSetKols ใน adGroups.js)
    const setBlockTier = (i, bi, ti, v) => mapBlock(i, bi, b => ({
        ...b, sets: b.sets.map(s => ({ ...s, tiers: s.tiers.map((t, k) => (k === ti ? { ...t, tier: v } : t)) }))
    }));
    // เพิ่ม Tier — เติม Tier ของแถวก่อนหน้ามาให้ (กลุ่มเดียวมักใช้ Tier เดิม)
    const addBlockTier = (i, bi) => mapBlock(i, bi, b => {
        const names = blockTierNames(b);
        const last = names[names.length - 1] || '';
        return { ...b, sets: b.sets.map(s => ({ ...s, tiers: [...s.tiers, { tier: last, kols: '' }] })) };
    });
    // ลบ Tier — จำนวนคนของชุดเก็บที่ Tier ตัวแรก ลบตัวไหนก็ย้ายยอดไปตัวแรกที่เหลือ
    const removeBlockTier = (i, bi, ti) => mapBlock(i, bi, b => ({
        ...b, sets: b.sets.map(s => {
            if (s.tiers.length <= 1) return s;
            const total = setKol(s);
            return { ...s, tiers: s.tiers.filter((_, k) => k !== ti).map((t, k) => ({ ...t, kols: k === 0 && total > 0 ? String(total) : '' })) };
        })
    }));
    // จำนวนคนของ Content Type (มีช่องเฉพาะตอนมีมากกว่า 1 Content Type) — รับเฉพาะตัวเลขจำนวนเต็ม
    const setSetCount = (i, bi, si, v) => mapBlock(i, bi, b => setSetKols(b, si, String(v).replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, '')));

    const setGroupField = (i, k, v) => setAdGroups(g => g.map((x, idx) => idx === i ? { ...x, [k]: v } : x));
    // Concept แยกต่อสินค้า (ต่อ Platform) — ปิดแล้วข้อความที่พิมพ์ไว้ยังอยู่ในฟอร์ม (เปิดใหม่ได้คืน) แต่ไม่ถูกบันทึก
    const toggleConceptSplit = (i, bi) => mapBlock(i, bi, b => ({ ...b, concept_split: !b.concept_split }));
    const setProductConcept = (i, bi, key, v) => mapBlock(i, bi, b => ({ ...b, product_concepts: { ...(b.product_concepts || {}), [key]: v } }));
    // จำนวน KOL ต่อสินค้า (ต่อ Platform) — ใส่ที่แถวสินค้าเสมอ (6 ต.ค. 2026 เอาปุ่มเปิด/ปิดออก)
    // รับเฉพาะตัวเลขจำนวนเต็ม (ตัด 0 นำหน้า) — 0 / ว่าง = ยังไม่ใส่ (แถวขึ้นแดง)
    const setProductKol = (i, bi, key, v) => mapBlock(i, bi, b => ({
        ...b, product_kols: { ...(b.product_kols || {}), [key]: String(v).replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, '') }
    }));
    // ชุดสินค้า (KOL 1 คนรีวิวหลายสินค้ารวมในคลิปเดียว) ต่อ Platform — ติ๊กแถว ☐ แล้วกด 🔗 รวมเป็นชุด · แถวชุดมีปุ่ม ✂ แยกชุด
    // ชุด = 1 แถว: งบ / จำนวนคน / Concept / Target ชุดเดียว (ดู makeBundle / splitBundle ใน adGroups.js)
    // ติ๊กเก็บเป็น key ของแถว (สินค้าเดียวกันอยู่หลายแถวได้ — แถว L10 กับชุด L10 + L20 เป็นคนละแถว)
    const pickKeyOf = (g, i, b) => (g.key || 'g' + i) + '::' + b.platform;
    const togglePick = (key, rowKey) => setBundlePick(m => {
        const cur = m[key] || [];
        return { ...m, [key]: cur.includes(rowKey) ? cur.filter(k => k !== rowKey) : [...cur, rowKey] };
    });
    const bundleRows = (i, bi, key, rowKeys) => {
        mapBlock(i, bi, b => makeBundle(b, rowKeys));
        setBundlePick(m => ({ ...m, [key]: [] }));
    };
    const unbundle = (i, bi, key) => mapBlock(i, bi, b => splitBundle(b, key));
    // ใช้สินค้าเหมือน Platform อื่นในกลุ่มเดียวกัน (ผู้ใช้สั่ง 6 ต.ค. 2026) — สินค้า + ชุดรวม + จำนวนคน แทนที่ของเดิมทั้งหมด
    // มีสินค้าเลือกไว้แล้ว = ถามยืนยันก่อน · งบ / Concept / Target ไม่คัดลอก (ดู copyProductSet ใน adGroups.js)
    const copyProductsFrom = (i, bi, srcPlatform) => {
        const g = adGroups[i];
        const dst = g && (g.blocks || [])[bi];
        const src = g && (g.blocks || []).find(x => x.platform === srcPlatform);
        if (!dst || !src || !(src.products || []).length) return;
        const n = (dst.products || []).length;
        if (n > 0 && !window.confirm(`ใช้สินค้าเหมือน ${srcPlatform}?\nสินค้าเดิมของ ${dst.platform} ${n} ตัว (รวมชุดและจำนวนคน) จะถูกแทนที่ทั้งหมด`)) return;
        mapBlock(i, bi, b => copyProductSet(b, src, code => seedTargetOf(b, code)));
        setBundlePick(m => ({ ...m, [pickKeyOf(g, i, dst)]: [] }));
    };
    // บล็อกที่แยกจำนวนคนแล้วยอดไม่ตรงจำนวน KOL ของ Platform — ตรวจทั้งตอนสร้างและตอนแก้ไข (ข้อความบอกว่าขาด/เกินกี่คน)
    // มีหลายกลุ่ม = บอกเลขกลุ่มด้วย จะได้รู้ว่าต้องไปแก้ที่กลุ่มไหน
    const kolProblems = (only = null) => adGroups.flatMap((g, gi) => {
        if (only !== null && gi !== only) return [];
        const plats = splitCsv(g.platform);
        return (g.blocks || []).filter(b => plats.includes(b.platform))
            .map(b => kolSplitProblem(b, adGroups.length > 1 ? `กลุ่มที่ ${gi + 1} · ${b.platform}` : b.platform))
            .filter(Boolean);
    });
    // ติดตะกร้า / ไม่ติดตะกร้า (TikTok · 11 พ.ย. 2026) — บังคับเลือกทุกชุด Content Type ทั้งตอนสร้างและตอนแก้ไข
    // (แคมเปญเดิมที่บันทึกก่อนมีช่องนี้ ต้องเลือกให้ครบก่อนบันทึกครั้งถัดไป) · บอกกลุ่ม / Platform / ชุดที่ยังไม่เลือก
    // + ชุดที่หน้าอื่นแยกไม่ออก (Content Type ซ้ำ / กลุ่มไม่ใช้ Gencode) เลือกต่างกันไม่ได้ — ดู cartConflicts
    const cartProblems = (only = null) => adGroups.flatMap((g, gi) => {
        if (only !== null && gi !== only) return [];
        const plats = splitCsv(g.platform);
        const where = b => `${adGroups.length > 1 ? `กลุ่มที่ ${gi + 1} · ` : ''}${b.platform}`;
        return (g.blocks || []).filter(b => plats.includes(b.platform) && needCart(b.platform))
            .flatMap(b => [
                ...(b.sets || []).map((s, si) => (setCartOk(b.platform, s) ? null
                    : `ติดตะกร้า / ไม่ติดตะกร้า (${where(b)} · ${s.content_type || s.campaign || 'ชุดที่ ' + (si + 1)})`)),
                ...cartConflicts(g, b).map(k => `ชุด ${k || 'ที่ไม่มี Content Type'} ของ ${where(b)} ต้องเลือกตะกร้าเหมือนกัน (หน้า Ads / เอเจนซี่แยกชุดตาม Content Type)`)
            ])
            .filter(Boolean);
    });
    // เลือกกลุ่ม Target ได้หลายอัน (array)

    // ไทม์ไลน์ตอนสร้าง: วันเริ่มนับ = วันนี้ / วันที่ของเข้าตัวที่ช้าที่สุด → วันลงคลิปเร็วสุด
    const tlToday = todayTH();
    const tlCodes = campaignProductCodes(adGroups);
    const tlItems = Object.fromEntries(tlCodes.filter(c => productReady[c]).map(c => [c, productReady[c]]));
    const tlAnchor = readinessAnchor(tlToday, tlItems);
    const tlEarliest = earliestPost(tlAnchor);
    const tlTooSoon = !isEdit && !!form.start_date && form.start_date < tlEarliest;
    const tlOverrideOk = isAdmin && tlOverride.on && tlOverride.reason.trim().length >= 5;
    // วันจบเร็วสุด: ปกติ = วันเริ่มลงคลิป + 1 เดือน · งานสั้น = ตั้งแต่วันเริ่มลงคลิป (ยังไม่เลือกวันเริ่ม = นับจากวันลงคลิปเร็วสุด)
    const tlEndBase = isDay(form.start_date) ? form.start_date : tlEarliest;
    const tlEndMin = minEndDay(tlEndBase);
    const tlEndShort = !isEdit && isDay(form.start_date) && isDay(form.end_date) && form.end_date >= form.start_date && form.end_date < minEndDay(form.start_date);
    const tlShortOk = tlShort.on && tlShort.note.trim().length >= 5;
    // ตรวจว่ากรอกครบทุกช่องไหม (คืน list ช่องที่ยังไม่ครบ)
    function validate() {
        const m = [];
        if (!form.name.trim()) m.push('ชื่อแคมเปญ');
        if (!form.brand) m.push('Brand');
        if (!form.objective.trim()) m.push('รายละเอียดแคมเปญ');
        // ตรวจทีละชั้น: กลุ่ม -> บล็อก Platform -> ชุด Content Type -> แถว Tier
        const groupsOk = adGroups.length > 0 && adGroups.every(g => {
            if (!g.platform) return false;
            const blocks = g.blocks || [];
            if (!blocks.length) return false;
            return blocks.every(b => {
                if (!(b.products || []).length) return false;
                // Target บังคับเฉพาะ Platform ที่ใช้ Target — ทุกสินค้าที่มี Target ให้เลือกต้องเลือกอย่างน้อย 1 กลุ่ม
                // ชุดสินค้า = 1 แถว เลือก Target ครั้งเดียวทั้งชุด
                if (needTarget(b.platform) && productRows(b).some(r => r.codes.some(code => targetsForProduct(code).length > 0)
                    && rowTargetsOf(b, r).length === 0)) return false;
                if (!(b.sets || []).length) return false;
                // Facebook / Instagram เลือกที่ช่อง Campaign แทน Content Type — ต้องเลือกทุกชุดเหมือนเดิม
                // ยกเว้นกลุ่มที่ไม่ใช้ Gencode (ไม่ได้ยิงแอด) ที่สองช่องนี้ถูกปิดไว้ — ดู setTypeOk
                return b.sets.every(s => setTypeOk(g, b.platform, s)
                    && (s.tiers || []).length > 0
                    // Tier ทุกแถวต้องเลือก · หลาย Content Type ต้องใส่จำนวนคนทุก Content Type (Content Type เดียว = จำนวนจากสินค้า ตรวจที่ kolSplitProblem)
                    && s.tiers.every(t => t.tier) && (kolAutoTier(b) || setKol(s) > 0));
            });
        });
        if (!groupsOk) m.push('กลุ่มสินค้า (Platform/สินค้า/Target ของทุกสินค้าใน TikTok/Content Type (Facebook/Instagram: Campaign — กลุ่มที่ไม่ใช้ Gencode ไม่ต้องใส่) + Tier ให้ครบ · หลาย Content Type ใส่จำนวนคนของแต่ละ Content Type ด้วย)');
        if (!form.owner) m.push('Project Owner');   // ช่องบนสุด (เดิม Project Creator) — บังคับเหมือนช่อง Owner เดิม
        // งบกรอกที่ชั้น Platform — ต้องมีทุกบล็อก
        // แยกงบต่อสินค้า = ทุกแถวสินค้าในบล็อกต้องใส่งบ (ชุด = งบเดียวที่หัวชุด) · ก้อนเดียว = งบของ Platform ต้องมากกว่า 0
        // ใส่ 0 ได้ (ไม่เสียค่าใช้จ่าย · 12 พ.ย. 2026) — บังคับแค่ว่าต้องใส่ ไม่ปล่อยว่าง
        const budgetOk = adGroups.length > 0 && adGroups.every(g => (g.blocks || []).length > 0
            && g.blocks.every(b => (isSplitBudget(b)
                ? (b.products || []).length > 0 && productRows(b).every(r => moneyFilled((b.product_budgets || {})[r.key]))
                : moneyFilled(b.budget))));
        if (!budgetOk) m.push('Budget ของแต่ละ Platform ในกลุ่มสินค้า (ไม่เสียค่าใช้จ่ายใส่ 0 · ถ้าแยกงบต่อสินค้า ทุกสินค้าต้องใส่งบ)');
        // แยกจำนวน KOL ต่อสินค้า: ทุกสินค้าใส่อย่างน้อย 1 คน และรวมแล้วต้องเท่าจำนวน KOL ของ Platform พอดี
        m.push(...kolProblems());
        m.push(...cartProblems());
        if (!form.start_date) m.push('วันเริ่มลงคลิป (KOL)');
        if (!form.end_date) m.push('วันจบแคมเปญ');
        // สินค้าพร้อมส่ง + วันลงคลิปเร็วสุด (30 พ.ย. 2026)
        m.push(...readinessProblems(tlCodes, productReady, tlToday).map(t => 'สินค้าพร้อมส่ง — ' + t));
        if (tlTooSoon && !tlOverrideOk) m.push(`วันเริ่มลงคลิปต้องไม่ก่อน ${fmtDate(tlEarliest)} (KOL ต้องมีเวลาอย่างน้อย 3 สัปดาห์)`);
        if (form.start_date && form.end_date && form.end_date < form.start_date) m.push('วันจบแคมเปญต้องไม่ก่อนวันเริ่มลงคลิป');
        if (tlEndShort && !tlShortOk) {
            m.push(tlShort.on ? 'หมายเหตุงานสั้น (อย่างน้อย 5 ตัวอักษร)'
                : `วันจบแคมเปญต้องไม่ก่อน ${fmtDate(minEndDay(form.start_date))} (ห่างจากวันเริ่มลงคลิป 1 เดือน) — งานที่ต้องจบเร็ว ติ๊ก "งานสั้น" แล้วใส่หมายเหตุ`);
        }
        return m;
    }

    async function handleSubmit(e) {
        e.preventDefault();
        if (!isEdit) {
            const m = validate();
            if (m.length) { setError('กรุณากรอกให้ครบทุกช่อง: ' + m.join(', ')); return; }
            // สร้างแล้วไทม์ไลน์ล็อก — ถามก่อน (เปลี่ยนวันทีหลังต้องเลื่อนพร้อมเหตุผล)
            if (!window.confirm(`ยืนยันสร้างแคมเปญ?\n\nหลังสร้าง ไทม์ไลน์จะถูกล็อก: KOL ลงคลิป ${fmtDate(form.start_date)} → จบ ${fmtDate(form.end_date)}\n${tlEndShort ? `งานสั้น (จบก่อน 1 เดือน): ${tlShort.note.trim()}\n` : ''}เปลี่ยนวันภายหลังต้องกด "เลื่อนไทม์ไลน์" ในหน้าแคมเปญ และใส่เหตุผล`)) return;
        } else {
            // ตอนแก้ไขไม่บังคับช่องอื่น (แคมเปญเก่าบางอันกรอกไม่ครบ) แต่จำนวน KOL ต่อสินค้าที่เปิดแยกไว้ต้องรวมได้ตรง
            // + ติดตะกร้าของ TikTok ต้องเลือกครบ (ผู้ใช้สั่งบังคับเลือก 11 พ.ย. 2026)
            const k = [...kolProblems(), ...cartProblems()];
            if (k.length) { setError('กรุณาแก้ให้ถูกต้องก่อนบันทึก: ' + k.join(', ')); return; }
        }
        setError(''); setSaving(true);
        try {
            // เก็บเฉพาะกลุ่มที่มีสินค้า + ทำ products แบบ flat ไว้ให้หน้าอื่นใช้ (เช่น Agency)
            const groups = adGroups.filter(g => g.platform && (g.blocks || []).some(b => (b.products || []).length)).map(g => {
                const plats = splitCsv(g.platform);
                // Target ต่อสินค้า: เก็บเฉพาะสินค้าที่ยังอยู่ + คิด Target รวมของบล็อกใหม่ (packProductTargets)
                // Campaign: Platform ที่ไม่ใช้ (ไม่ใช่ TikTok/Facebook/Instagram) เก็บเป็นว่าง · Facebook/Instagram เก็บซ้ำลง content_type (packCampaigns)
                // งบ: แยกต่อสินค้า → budget = ผลรวม (packBudgets)
                // Concept แยกต่อสินค้า: เก็บเฉพาะสินค้าที่ยังอยู่และมีข้อความ (packConcepts)
                // จำนวน KOL แยกต่อสินค้า: ส่ง kol_split เสมอ + จำนวนเฉพาะสินค้าที่ยังอยู่ (packKols — server carryProductKols ใช้แยกแท็บเก่า)
                // ชุดสินค้า: ส่ง bundles เป็นอาเรย์เสมอ (packBundles — server carryProductBundles ใช้แยกแท็บเก่า) · งบ / คน / Concept ของชุดเก็บที่หัวชุด
                // ไม่ใช้ Gencode: ส่ง no_gencode เป็น boolean เสมอ — server (carryNoGencode) ใช้แยกฟอร์มรุ่นใหม่ออกจากแท็บเก่าที่ไม่ส่งคีย์นี้
                // syncAutoKols ซ้ำอีกรอบกันพลาด — Content Type เดียว + Tier เดียว จำนวนคนของ Tier = ผลรวมจากสินค้า
                // ติดตะกร้า: ส่ง cart ทุกชุดเสมอ (true / false / null · Platform ที่ไม่ใช้ = null) — server carryCart ใช้แยกแท็บเก่าที่ไม่ส่งคีย์นี้
                const blocks = (g.blocks || []).filter(b => plats.includes(b.platform)).map(b => packCart(packCampaigns(packProductTargets(packBudgets(packConcepts(packKols(packBundles(syncAutoKols(settleKols(b))))))))));
                // แบนโครง 3 ชั้นออกเป็น allocations — 1 แถว = Platform + Content Type + Tier
                // หน้าอื่นที่ยังอ่านแบบเดิมจะยังทำงานได้ และมีข้อมูลพอให้แยกตาม Platform ได้ด้วย
                const allocations = flattenBlocks(blocks);
                // ค่าระดับกลุ่มแบบเดิม — เอาจากบล็อก/ชุดแรก เพื่อความเข้ากันได้ย้อนหลัง
                const b0 = blocks[0] || null;
                const s0 = (b0 && b0.sets && b0.sets[0]) || null;
                return { key: g.key || genKey(), platform: plats[0] || null, platforms: plats, blocks, concept: conceptParts(g.concept).join('\n') || null, target: b0 ? asTargetArray(b0.target) : [], content_type: s0 ? (s0.content_type || null) : null, media_type: s0 ? (s0.media_type || null) : null, content_format: s0 ? (s0.content_format || null) : null, clips: (s0 && b0 ? (b0.clips || []) : (g.clips || [])).map(c => String(c || '').trim()).filter(Boolean), brief: (g.brief && g.brief.trim()) ? g.brief.trim() : null, products: blocksProducts(blocks), allocations, kol_count: allocations.reduce((s, a) => s + a.kols, 0), budget: blocksBudget(blocks), code_expire: Number(g.code_expire) || 60, no_gencode: !!g.no_gencode };
            });
            const flatProducts = groups.flatMap(g => g.products);
            const totalKol = groups.reduce((s, g) => s + g.kol_count, 0); // KOL เป้าหมายรวม = ผลรวมทุกกลุ่ม
            // บรีฟต่อสินค้า (เฉพาะสินค้าที่ยังใช้อยู่) — เก็บ link + คง file meta เดิม (ไฟล์ใหม่จะอัปหลังบันทึก)
            const usedCodes = [...new Set(flatProducts)];
            const product_briefs = {};
            usedCodes.forEach(code => {
                const cur = productBriefs[code] || {};
                product_briefs[code] = { link: (cur.link && cur.link.trim()) ? cur.link.trim() : null, file: cur.file || null };
            });
            // บรีฟหลักต่อ Platform เลิกใช้แล้ว (ซ้ำกับบรีฟหลักของแคมเปญ)
            // ส่งค่าว่างไป ของเก่าที่ค้างอยู่จะถูกล้างตอนบันทึกแคมเปญครั้งถัดไป
            const platform_briefs = {};
            // งบต่อ Platform = ผลรวมงบของกลุ่มใน Platform นั้น (ไว้ให้หน้าอื่นที่ยังดูแบบต่อ Platform ใช้)
            // งบต่อ Platform = ยอดที่กรอกไว้ในบล็อกของ Platform นั้นจริง ๆ (ไม่ใช่หารเท่า ๆ กันแบบเดิม)
            const platform_budgets = platformBudgets(groups);
            const totalBudget = groups.reduce((s, g) => s + (Number(g.budget) || 0), 0); // งบรวม = ผลรวมทุกกลุ่ม
            const body = {
                name: form.name,
                brand: form.brand,
                objective: form.objective || null,
                brief_link: (form.brief_link && form.brief_link.trim()) ? form.brief_link.trim() : null,
                products: flatProducts,
                ad_groups: groups,
                product_briefs,
                platform_briefs,
                platform_budgets,
                owner: form.owner || null,
                // แคมเปญใหม่: ผู้สร้าง = Project Owner ที่เลือก (ทีมใช้บัญชีร่วมกัน บรรทัด "สร้างโดย" ส่วนหัวหน้าแคมเปญจะได้เป็นชื่อคนจริง)
                // แก้ไข: ผู้สร้างเดิมคงไว้ ไม่เปลี่ยนตาม Owner
                creator: isEdit ? (form.creator || null) : (form.owner || null),
                budget: totalBudget,
                kol_target: totalKol,
                start_date: form.start_date || null,
                end_date: form.end_date || null
            };
            if (isEdit) body.status = form.status;
            if (!isEdit) {
                // ความพร้อมของสินค้าทุกตัว (server ตรวจซ้ำ + ล็อกไทม์ไลน์) · admin ข้ามกติกา 3 สัปดาห์ต้องมีเหตุผล
                body.product_readiness = Object.fromEntries(tlCodes.map(c => [c, productReady[c]
                    ? { status: productReady[c].status, eta: productReady[c].status === 'pending' ? (productReady[c].eta || null) : null } : null]));
                if (tlTooSoon && tlOverrideOk) body.timeline_override = { reason: tlOverride.reason.trim() };
                if (tlEndShort && tlShortOk) body.timeline_short = { note: tlShort.note.trim() };
            }
            // แคมเปญที่ล็อกไทม์ไลน์แล้ว: วันที่ / คนสร้าง ไม่ส่ง (เปลี่ยนที่ปุ่มเลื่อนไทม์ไลน์) — ฟอร์มที่เปิดค้างระหว่างมีคนเลื่อนจะได้ไม่ชน
            if (tlLocked) { delete body.start_date; delete body.end_date; delete body.creator; }

            let saved;
            if (isEdit) {
                const res = await api(`/projects/${editing.id}`, { method: 'PUT', body });
                saved = res.data;
            } else {
                const res = await api('/projects', { method: 'POST', body });
                saved = res.data;
                // สร้างแล้ว = ลบร่างทันที (ก่อนอัปไฟล์) — กดสร้างใหม่ทีหลังต้องได้ฟอร์มเปล่า ไม่ใช่สร้างแคมเปญเดิมซ้ำ
                created.current = true;
                clearProjectDraft(uid);
            }
            const pid = isEdit ? editing.id : saved.id;
            // อัปโหลดไฟล์บรีฟหลักของแคมเปญ (ถ้าเลือกไฟล์ไว้)
            if (briefFile) {
                try { await uploadFile(`/projects/${pid}/brief/upload`, briefFile); }
                catch (e) { alert(`อัปโหลดบรีฟหลักไม่สำเร็จ: ${e.message}`); }
            }
            // อัปโหลดไฟล์บรีฟต่อสินค้า (ที่เพิ่งเลือกใหม่)
            for (const [code, file] of Object.entries(pbFiles)) {
                try { await uploadFile(`/projects/${pid}/product-brief/${code}/file`, file); }
                catch (e) { alert(`อัปโหลดบรีฟสินค้า ${code} ไม่สำเร็จ: ${e.message}`); }
            }
            onSaved(saved);
        } catch (err) {
            setError(err.message);
        } finally {
            setSaving(false);
        }
    }

    const missing = validate();
    // ตอนแก้ไขบังคับแค่จำนวน KOL ต่อสินค้า + ติดตะกร้าของ TikTok (ช่องอื่นไม่บังคับเหมือนเดิม)
    const editProblems = isEdit ? [...kolProblems(), ...cartProblems()] : [];
    const canSubmit = isEdit ? editProblems.length === 0 : missing.length === 0;
    // โหมดกลุ่มเดียว: บอกจุดที่ต้องแก้ของกลุ่มนี้ตรง ๆ · กลุ่มอื่นมีจุดค้าง (บันทึกไม่ได้) = บอกจำนวน + ปุ่มไปดูทั้งแคมเปญ
    const ownProblems = focus !== null ? [...kolProblems(focus), ...cartProblems(focus)] : editProblems;
    const otherProblems = editProblems.length - ownProblems.length;
    // โหมดกลุ่มเดียว: บันทึกแล้วกลุ่มที่ซ่อนอยู่จะเปลี่ยนด้วยไหม (ผลรีวิว 30 พ.ย.) — ฟอร์มเต็มมีคำเตือนในบล็อกของกลุ่มนั้นเอง
    // · Target เดิมที่ไม่มีแถวไหนใช้ (แคมเปญก่อนมี Target ต่อสินค้า) ถูกเอาออกตอนบันทึก (สูตรเดียวกับคำเตือน ptgt-orphan)
    // · กลุ่มที่ยังไม่มี Platform / สินค้า ถูกตัดออกตอนบันทึก (handleSubmit กรองทิ้ง)
    const hiddenChanges = focus === null ? [] : adGroups.flatMap((g, gi) => {
        if (gi === focus) return [];
        if (!g.platform || !(g.blocks || []).some(b => (b.products || []).length)) return [`กลุ่มที่ ${gi + 1} ยังไม่มี Platform / สินค้า — จะถูกเอาออก`];
        const plats = splitCsv(g.platform);
        return (g.blocks || []).filter(b => plats.includes(b.platform) && needTarget(b.platform)).flatMap(b => {
            const rows = productRows(b);
            const o = asTargetArray(b.legacy_orphans).filter(t => !rows.some(r => rowTargetsOf(b, r).includes(t)));
            return o.length ? [`กลุ่มที่ ${gi + 1} · ${b.platform}: Target เดิม ${o.join(', ')} จะถูกเอาออก`] : [];
        });
    });

    return (
        // ไม่มี onClick ที่พื้นหลัง — คลิกนอกกรอบไม่ปิดหน้าต่าง (ผู้ใช้สั่ง 21 ต.ค. 2026)
        <div className="modal-backdrop">
            <div className="modal wide" onClick={e => e.stopPropagation()}>
                <div className="modal-head">
                    <h3>{isEdit ? (focus !== null ? `แก้ไขกลุ่มที่ ${focus + 1}` : 'แก้ไขแคมเปญ') : 'สร้างแคมเปญใหม่'}</h3>
                    <button type="button" className="modal-x" onClick={onClose} disabled={saving}
                        title={isEdit ? 'ปิด (ไม่บันทึกที่แก้)' : 'ปิด — ข้อมูลที่กรอกเก็บไว้ให้ กดสร้างใหม่จะกลับมา'}>×</button>
                </div>
                {restored && (
                    <div className="form-draft-note" role="status">
                        <span>
                            กู้ข้อมูลที่กรอกค้างไว้ ({new Date(restored.at).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} น.)
                            {restored.lostFiles.length > 0 && <> · ไฟล์ที่เคยเลือกต้องเลือกใหม่: <b>{restored.lostFiles.map(fileLabel).join(', ')}</b></>}
                            {restored.dropped.length > 0 && <> · Target ที่ถูกเปลี่ยนชื่อ/ซ่อนไปแล้ว เอาออกให้ (เลือกใหม่): <b>{restored.dropped.join(', ')}</b></>}
                        </span>
                        <button type="button" className="btn-ghost" onClick={clearForm}>ล้างฟอร์ม เริ่มใหม่</button>
                    </div>
                )}
                {error && <div className="alert-error">{error}</div>}
                {focus !== null && (
                    <div className="pf-focus-bar" role="status">
                        <span>แคมเปญ <b>{form.name || editing.name}</b> · แก้เฉพาะกลุ่มที่ {focus + 1}{hiddenChanges.length ? '' : ' — ส่วนอื่นของแคมเปญไม่เปลี่ยน'}</span>
                        <button type="button" className="btn-ghost" onClick={showWholeCampaign}>แสดงทั้งแคมเปญ</button>
                    </div>
                )}
                <form onSubmit={handleSubmit}>
                    {focus === null && <>
                    {/* ทีมใช้บัญชีเดียวร่วมกัน ระบบจึงบันทึกได้แค่ "System Admin" ต้องเลือกชื่อจริงเอง
                        19 ต.ค. 2026: ช่องนี้เดิมคือ Project Creator → เปลี่ยนเป็น Project Owner (ช่อง Owner เดิมด้านล่างเอาออกแล้ว)
                        เก็บที่ owner = ที่หน้าแคมเปญ / Influencer List / การ์ดแคมเปญโชว์เป็น Project Owner */}
                    <div className="field">
                        <label>Project Owner</label>
                        <select value={form.owner} onChange={e => update('owner', e.target.value)}>
                            <option value="">— เลือก —</option>
                            {OWNERS.map(n => <option key={n} value={n}>{n}</option>)}
                            {form.owner && !OWNERS.includes(form.owner) && (
                                <option value={form.owner}>{form.owner}</option>
                            )}
                        </select>
                    </div>

                    <div className="field-row">
                        <div className="field">
                            <label>Brand</label>
                            <select value={form.brand} onChange={e => update('brand', e.target.value)}>
                                <option value="">{brandOpts.length || keepBrand ? 'เลือกแบรนด์' : 'ยังไม่ได้รับสิทธิ์แบรนด์ — ติดต่อผู้ดูแลระบบ'}</option>
                                {brandOpts.map(b => <option key={b} value={b}>{b}</option>)}
                                {keepBrand && <option value={keepBrand}>{keepBrand}</option>}
                            </select>
                        </div>
                    </div>

                    <div className="field">
                        <label>ชื่อแคมเปญ *</label>
                        {/* เปิดมาจากการ์ดกลุ่มแล้วกด "แสดงทั้งแคมเปญ" = ไม่ดึงโฟกัส/เลื่อนกลับขึ้นบน (เลื่อนไปที่กลุ่มเดิมแทน) */}
                        <input value={form.name} onChange={e => update('name', e.target.value)} required autoFocus={focusGroup === null} />
                    </div>

                    <div className="field">
                        <label>รายละเอียดแคมเปญ</label>
                        <textarea rows="3" value={form.objective}
                            onChange={e => update('objective', e.target.value)}
                            placeholder="รายละเอียดของแคมเปญ..." />
                    </div>

                    {/* บรีฟหลักของแคมเปญ — ลิงก์หรือไฟล์ ใช้กับทุกกลุ่ม
                        (บรีฟแยกต่อ Platform / ต่อกลุ่ม อยู่ในส่วนกลุ่มสินค้าด้านล่าง) */}
                    <div className="field">
                        <label>บรีฟหลัก <span className="dash-section-sub">วางลิงก์ หรืออัปไฟล์ก็ได้ อย่างใดอย่างหนึ่ง</span></label>
                        <div className="pbrief-row">
                            <input className="pbrief-link" type="url" value={form.brief_link}
                                onChange={e => update('brief_link', e.target.value)}
                                placeholder="ลิงก์บรีฟ (https://...)" disabled={!!briefFile} />
                            <label className={'pbrief-file-btn' + ((briefFile || editing?.brief_file) ? ' has-file' : '')}>
                                <Icon name="upload" size={14} /> {briefFile ? briefFile.name : (editing?.brief_file ? editing.brief_file.original : 'อัปไฟล์')}
                                <input ref={briefInputRef} type="file" hidden accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.ppt,.pptx"
                                    onChange={e => { if (e.target.files[0]) { setBriefFile(e.target.files[0]); update('brief_link', ''); } }} />
                            </label>
                            {briefFile && (
                                <button type="button" className="pbrief-file-clear" title="เอาไฟล์ออก"
                                    onClick={() => { setBriefFile(null); if (briefInputRef.current) briefInputRef.current.value = ''; }}>×</button>
                            )}
                        </div>
                    </div>

                    </>}
                    {/* สินค้า & กลุ่มโฆษณา — Platform ชั้นบน (มีบรีฟหลักต่อ Platform) */}
                    <div className="field">
                        <label>สินค้า &amp; กลุ่มโฆษณา {focus === null && <span className="dash-section-sub">กด “เพิ่มกลุ่มสินค้า” แล้วเลือก Platform ในหัวกลุ่ม เพิ่มได้หลายกลุ่ม</span>}</label>
                        <div className="adgroup-editor">
                            {adGroups.length === 0 && (
                                <p className="dash-section-sub" style={{ padding: '4px 2px' }}>ยังไม่มีกลุ่มสินค้า — กดปุ่มด้านล่างเพื่อเริ่ม</p>
                            )}
                            {adGroups.map((g, i) => {
                                // Target ย้ายไปอยู่ในบล็อกของแต่ละ Platform แล้ว ระดับกลุ่มไม่ต้องคิดอะไร
                                // โหมดกลุ่มเดียว = แสดงเฉพาะกลุ่มที่กดมา (กลุ่มอื่นยังอยู่ใน state บันทึกไปตามเดิม)
                                if (focus !== null && i !== focus) return null;
                                return (
                                <div className="adgroup-block" key={g.key || i} ref={el => { groupEls.current[i] = el; }}>
                                    <div className="adgroup-head">
                                        <span className="adgroup-no">กลุ่มที่ {i + 1}</span>
                                        <div className={'adgroup-platform' + (g.platform ? '' : ' empty')}>
                                            <MultiSelect value={g.platform} options={GROUP_PLATFORMS}
                                                onChange={v => setGroupPlatforms(i, v)}
                                                placeholder="— เลือก Platform —" itemName="Platform" />
                                        </div>
                                        {/* ใส่ได้หลาย Concept — กด Enter ขึ้นบรรทัดใหม่ ช่องยืดสูงให้เอง */}
                                        <AutoTextarea className="adgroup-concept" value={g.concept} autoFocus={focus !== null && i === focus}
                                            placeholder={(isSplitConcept(g) ? 'Concept หลักของกลุ่ม...' : 'Concept ของกลุ่ม...') + ' (Enter = เพิ่มอีกคอนเซปต์)'}
                                            onChange={e => setGroupField(i, 'concept', e.target.value)} />
                                        {focus === null && <button type="button" className="adgroup-rm" title="ลบกลุ่ม" onClick={() => removeGroup(i)}>×</button>}
                                    </div>


                                    {/* จำนวนวัน Gencode (โค้ดใช้ได้กี่วัน) — "-" = กลุ่มนี้ไม่ใช้ Gencode */}
                                    {/* เลือก "-" แค่ตั้ง no_gencode ไม่แตะ code_expire เวลาสลับกลับจะได้จำนวนวันเดิม · เลือกจำนวนวัน = ปลด "-" แล้วใช้วันนั้น */}
                                    <label className="platform-budget platform-budget-row">
                                        <span>⏳ จำนวนวัน Gencode</span>
                                        <select value={g.no_gencode ? '-' : String(Number(g.code_expire) || 60)}
                                            onChange={e => { const v = e.target.value; setAdGroups(gs => gs.map((x, idx) => idx !== i ? x
                                                : v === '-' ? { ...x, no_gencode: true } : { ...x, no_gencode: false, code_expire: Number(v) })); }}>
                                            <option value="-">- (ไม่ใช้ Gencode)</option>
                                            {CODE_EXPIRE_OPTS.map(d => <option key={d} value={d}>{d} Days</option>)}
                                            {/* จำนวนวันที่ไม่อยู่ในตัวเลือก (ยิง API ตรง) ต้องมีตัวเลือกของตัวเอง ไม่งั้นช่องจะโชว์ "-" ตัวแรกทั้งที่กลุ่มยังใช้ Gencode */}
                                            {!g.no_gencode && !CODE_EXPIRE_OPTS.includes(Number(g.code_expire) || 60) && <option value={String(Number(g.code_expire))}>{Number(g.code_expire)} Days</option>}
                                        </select>
                                    </label>
                                    {/* บรีฟเฉพาะกลุ่มนี้ */}
                                    <div className="target-multi">
                                        <input className="target-add" type="url" value={g.brief} onChange={e => setGroupField(i, 'brief', e.target.value)}
                                            placeholder="📄 บรีฟเฉพาะกลุ่มนี้ (ลิงก์ https://...) — เว้นว่างได้ถ้าใช้บรีฟหลัก" />
                                    </div>

                                    {/* แบ่งงานในกลุ่ม: Platform -> Content Type -> Tier
                                        จำนวน KOL ใส่ที่แถวสินค้า (6 ต.ค. 2026) · Content Type เดียว + Tier เดียว = จำนวนของ Tier รวมจากสินค้าเอง
                                        หลายชุด / หลาย Tier ใส่จำนวนที่ Tier ด้วยเพื่อแบ่งเป้า (ผลรวมสินค้าต้องเท่ากัน) */}
                                    {(g.blocks || []).length === 0 ? (
                                        <p className="blk-empty">เลือก Platform ด้านบนก่อน แล้วช่องแบ่งงานจะขึ้นตรงนี้</p>
                                    ) : (g.blocks || []).map((b, bi) => {
                                        const single = (g.blocks || []).length === 1;
                                        const withTarget = needTarget(b.platform);
                                        // แถวสินค้า: 1 แถว = 1 สินค้า หรือ 1 ชุดสินค้า (รีวิวรวมในคลิปเดียว) — ค่าของแถวเก็บที่ r.key
                                        // สินค้าเดียวกันอยู่ได้หลายแถว (12 พ.ย. 2026): แถว L10 + ชุด L10 + L20 + ชุด L10 + L23 — แต่ละแถวมีค่าของตัวเอง
                                        const rows = productRows(b);
                                        const rowNeedsTarget = r => r.codes.some(code => targetsForProduct(code).length > 0);
                                        const rowTargets = r => rowTargetsOf(b, r);
                                        const needCount = rows.filter(rowNeedsTarget).length;
                                        const doneCount = rows.filter(r => rowNeedsTarget(r) && rowTargets(r).length > 0).length;
                                        // ติ๊กแถวเพื่อรวมเป็นชุด (เก็บ key ของแถว) — ต้องมีอย่างน้อย 2 แถวถึงจะรวมได้
                                        const pickKey = pickKeyOf(g, i, b);
                                        const picked = (bundlePick[pickKey] || []).filter(k => rows.some(r => r.key === k));
                                        const rowPicked = r => picked.includes(r.key);
                                        const pickedRows = rows.filter(rowPicked);
                                        const canBundle = rows.length >= 2;
                                        // ชุดที่จะได้ซ้ำกับชุดที่มีอยู่แล้ว (ที่ไม่ได้ติ๊ก) = รวมไม่ได้ — บอกให้ใส่จำนวนเพิ่มที่ชุดเดิมแทน
                                        const pickedCodes = (b.products || []).filter(c => pickedRows.some(r => r.codes.includes(c)));
                                        const dupBundle = pickedRows.length >= 2
                                            ? rows.find(r => r.bundle && !rowPicked(r) && r.key === rowKeyOf(pickedCodes)) : null;
                                        const pickBox = r => canBundle && (
                                            <span className="pbd-pick" title="ติ๊กสินค้าที่ KOL 1 คนรีวิวรวมในคลิปเดียว แล้วกด 🔗 รวมเป็นชุด">
                                                <input type="checkbox" checked={rowPicked(r)} aria-label={`เลือก ${r.label} เพื่อรวมเป็นชุด`}
                                                    onChange={() => togglePick(pickKey, r.key)} />
                                            </span>
                                        );
                                        const splitBtn = r => (
                                            <button type="button" className="pbd-split" title="แยกกลับเป็นทีละสินค้า — สินค้าที่ยังไม่มีแถวเดี่ยวได้แถวเดี่ยว (งบ / จำนวนคน / Concept ของชุดไปอยู่แถวแรก) · ทุกสินค้ามีแถวเดี่ยวแล้ว = ค่าของชุดบวกเข้าแถวเดี่ยวแรก"
                                                onClick={() => unbundle(i, bi, r.key)}>✂ แยกชุด</button>
                                        );
                                        // ช่องสินค้าในแถว: ชุด = "🔗 L8A + L8B" + ปุ่มแยกชุด · สินค้าเดี่ยว = รหัส + ชื่อ (เหมือนเดิม)
                                        const prodCell = r => (
                                            <div className="ptgt-prod" title={r.codes.map(productLabel).join('\n')}>
                                                <b>{r.bundle ? '🔗 ' + r.label : r.label}</b>
                                                {r.bundle ? splitBtn(r) : <span>{productLabel(r.head).replace(r.head + ' - ', '')}</span>}
                                            </div>
                                        );
                                        // × ที่แถว: แถวเดี่ยว = เอาแถวนั้นออก (สินค้าที่ยังอยู่ในชุดยังอยู่) · ชุด = เอาชุดนั้นออก (12 พ.ย. 2026 ชุดมี × ด้วย)
                                        // สินค้าที่ไม่เหลือแถวไหนแล้ว = ออกจาก Platform นี้
                                        const rmBtn = r => (
                                            <button type="button" className="ptgt-rm" title={r.bundle ? `เอาชุด ${r.label} ออก` : `เอาแถว ${r.head} ออก`}
                                                aria-label={r.bundle ? `เอาชุด ${r.label} ออก` : `เอา ${r.head} ออก`}
                                                onClick={() => removeBlockRow(i, bi, r.key)}>×</button>
                                        );
                                        // Target เดิมที่ยังไม่มีแถวไหนใช้ — คิดสดทุกครั้ง (เลือกคืนให้สินค้าแล้วคำเตือนหายเอง)
                                        const orphans = withTarget ? asTargetArray(b.legacy_orphans).filter(t => !rows.some(r => rowTargets(r).includes(t))) : [];
                                        // งบแยกต่อสินค้า
                                        const split = isSplitBudget(b);
                                        const pbOf = key => num((b.product_budgets || {})[key]);
                                        // ใส่แล้ว = มีตัวเลข (รวม 0 = ไม่มีค่าใช้จ่าย · 12 พ.ย. 2026) · ช่องว่าง = ยังไม่ใส่
                                        const pbSet = key => moneyFilled((b.product_budgets || {})[key]);
                                        const budgetMissing = split ? rows.filter(r => !pbSet(r.key)) : [];
                                        // Concept แยกต่อสินค้า — ช่องในแถวสินค้า (ว่าง = ใช้ Concept หลักของกลุ่ม)
                                        const cSplit = isBlockSplitConcept(b);
                                        const cOf = key => String((b.product_concepts || {})[key] || '');
                                        // 1 สินค้าใส่ได้หลาย Concept — กด Enter ขึ้นบรรทัดใหม่ในช่องเดิม (ไม่ต้องกดปุ่มเพิ่ม)
                                        // ป้ายนับจำนวนขึ้นเมื่อมีตั้งแต่ 2 อัน เพื่อให้เห็นว่าระบบนับให้แล้วกี่คอนเซปต์
                                        const conceptField = (r, inline) => {
                                            const code = r.key;
                                            const n = conceptParts(cOf(code)).length;
                                            return (
                                                <div className={'pcon' + (inline ? ' inline' : '')}>
                                                    <span className="pcon-ico" aria-hidden="true">📝</span>
                                                    <AutoTextarea className={'pcon-in' + (cOf(code).trim() ? ' filled' : '')} value={cOf(code)}
                                                        placeholder="ว่าง = ใช้ Concept หลักของกลุ่ม · Enter = เพิ่มอีกคอนเซปต์"
                                                        aria-label={`Concept ของ ${r.label}`}
                                                        onChange={e => setProductConcept(i, bi, code, e.target.value)} />
                                                    {n > 1 && <span className="pcon-n">{n} คอนเซปต์</span>}
                                                </div>
                                            );
                                        };
                                        // จำนวน KOL แยกต่อสินค้า — ช่อง "คน" ในแถวสินค้า · รวมแล้วต้องเท่าจำนวน KOL ของ Platform (แถว Tier ด้านล่าง) พอดี
                                        const kSplit = isKolSplit(b);
                                        const kst = kolSplitState(b);
                                        const kOf = key => productKolOf(b, key);
                                        const kolDiff = kst ? kst.total - kst.sum : 0;
                                        // Content Type เดียว + Tier เดียว: จำนวนรวม = ผลรวมจากสินค้า (ไม่มีเป้าให้ขาด/เกิน) · แคมเปญเก่าที่ยังไม่แบ่งบอกยอดเดิมไว้
                                        const auto = kolAutoTier(b);
                                        const kolHint = kst && auto ? (kst.ok
                                            ? <span className="tgt-ok">✓ ใส่จำนวนครบ {kst.count} สินค้า · รวม {kst.sum} คน</span>
                                            : <span className="tgt-hint">ใส่จำนวนแล้ว {kst.filled} / {kst.count} สินค้า{kst.sum > 0 ? ` · รวม ${kst.sum} คน` : kst.total > 0 ? ` · เดิม ${kst.total} คน` : ''}</span>)
                                            : kst && (kst.ok
                                            ? <span className="tgt-ok">✓ ใส่จำนวนครบ {kst.count} สินค้า · รวม {kst.sum} / {kst.total} คน</span>
                                            : <span className={'tgt-hint' + (kolDiff < 0 ? ' over' : '')}>
                                                ใส่จำนวนแล้ว {kst.filled} / {kst.count} สินค้า · รวม {kst.sum} / {kst.total} คน
                                                {kolDiff !== 0 && (kolDiff > 0 ? ` — ขาด ${kolDiff} คน` : ` — เกิน ${-kolDiff} คน`)}
                                            </span>);
                                        const kolInput = ({ key: code, label }) => (
                                            // ช่องข้อความรับเฉพาะตัวเลข (แบบช่องงบ) — type=number ปล่อยให้พิมพ์จุด/e ได้แล้วค่าหายกลางคัน
                                            <div className={'ptgt-kol' + (kOf(code) >= 1 ? '' : ' need')}>
                                                <input type="text" inputMode="numeric" placeholder="0" aria-label={`จำนวน KOL ของ ${label}`}
                                                    value={String((b.product_kols || {})[code] ?? '')}
                                                    onChange={e => setProductKol(i, bi, code, e.target.value)} />
                                                <span>คน</span>
                                            </div>
                                        );
                                        const rowLabel = [withTarget && 'Target', split && 'งบ', kSplit && 'จำนวนคน', cSplit && 'Concept'].filter(Boolean).join(' + ') + ' ของแต่ละสินค้า';
                                        const moneyInput = ({ key: code, label }) => (
                                            // div ไม่ใช่ label — .field label ของฟอร์มบังคับเป็น block ตัวอักษรใหญ่ ทำให้ ฿ ตกบรรทัด
                                            <div className={'ptgt-money' + (pbSet(code) ? '' : ' need')}>
                                                <input type="text" inputMode="numeric" placeholder="ใส่งบ" aria-label={`งบของ ${label}`}
                                                    title="ไม่เสียค่าใช้จ่าย ใส่ 0"
                                                    value={pbSet(code) ? pbOf(code).toLocaleString('en-US') : ''}
                                                    onChange={e => setProductBudget(i, bi, code, e.target.value)} />
                                                <span>฿</span>
                                            </div>
                                        );
                                        return (
                                        <div className={'plat-blk' + (single ? ' single' : '')} key={b.platform}>
                                            <div className="plat-blk-head">
                                                {/* หัวบล็อก = ชื่อ (กลุ่มที่มี Platform เดียวเขียน BUDGET) + งบ · จำนวนคนรวมดูที่แถวสรุปท้ายกลุ่ม */}
                                                <span className="plat-blk-name">{single ? '💰 BUDGET' : '📱 ' + b.platform}</span>
                                                {split ? (
                                                    <span className="plat-blk-budget auto" title="รวมจากงบของแต่ละสินค้าอัตโนมัติ">
                                                        <b>฿{num(b.budget).toLocaleString('en-US')}</b>
                                                        <small>รวมจากสินค้า</small>
                                                    </span>
                                                ) : (
                                                    <label className="plat-blk-budget">
                                                        {/* placeholder ไม่ใช้ "0" แล้ว — ใส่ 0 ได้จริง (ไม่เสียค่าใช้จ่าย · 12 พ.ย. 2026) ต้องแยกออกจากช่องที่ยังว่าง */}
                                                        <input type="text" inputMode="numeric" placeholder="ใส่งบ" aria-label="งบของ Platform"
                                                            title="ไม่เสียค่าใช้จ่าย ใส่ 0"
                                                            value={moneyFilled(b.budget) ? num(b.budget).toLocaleString('en-US') : ''}
                                                            onChange={e => setBlockBudget(i, bi, e.target.value)} />
                                                        <span className="pb-baht">฿</span>
                                                    </label>
                                                )}
                                            </div>
                                            {/* สินค้าของ Platform นี้ — ติ๊ก = มีแถวเดี่ยว (12 พ.ย. 2026)
                                                สินค้าที่รวมเป็นชุดไปแล้วติ๊กอีกครั้งได้ = เพิ่มแถวเดี่ยวของสินค้านั้น (ชุดเดิมยังอยู่) · ติ๊กออก = เอาแถวเดี่ยวออก (ชุดไม่โดน) */}
                                            {(() => {
                                                const singles = blockSingles(b);
                                                const inBundle = new Set(blockBundles(b).flat());
                                                const nBundle = rows.filter(r => r.bundle).length;
                                                return (
                                                    <CheckMultiSelect
                                                        disabled={!form.brand}
                                                        disabledText="— เลือกแบรนด์ก่อน —"
                                                        placeholder="+ เลือกสินค้า"
                                                        emptyText="ไม่มีสินค้าในแบรนด์นี้"
                                                        allLabel="ทุกสินค้า"
                                                        buttonText={nBundle ? `+ เลือกสินค้า (สินค้าเดี่ยว ${singles.length} · ชุด ${nBundle})` : undefined}
                                                        buttonTitle={nBundle ? 'ติ๊ก = มีแถวเดี่ยว · สินค้าที่อยู่ในชุดแล้วติ๊กเพิ่มเป็นแถวเดี่ยวได้อีก (ชุดไม่โดน)' : undefined}
                                                        // สินค้าที่ Admin ซ่อน (หน้า Products & Targets) ไม่ขึ้นให้เลือก ยกเว้นที่เลือกไว้แล้ว / แคมเปญนี้บันทึกไว้ (เอาออกแล้วติ๊กกลับได้)
                                                        searchPlaceholder="🔍 ค้นหารหัส / ชื่อสินค้า"
                                                        options={pickableProducts(form.brand, [...savedCodes, ...(b.products || [])]).map(p => ({
                                                            value: p.code,
                                                            search: `${p.code} ${p.name}`,
                                                            label: `${p.code} - ${p.name}${inBundle.has(p.code) && !singles.includes(p.code) ? ' · อยู่ในชุดแล้ว (ติ๊ก = เพิ่มแถวเดี่ยว)' : ''}`
                                                        }))}
                                                        selected={singles}
                                                        // "เลือกทุกสินค้า" ไม่เพิ่มแถวเดี่ยวให้สินค้าที่อยู่ในชุดแล้ว (ต้องการแถวเดี่ยวด้วย ติ๊กเองทีละตัว)
                                                        skipAll={[...inBundle].filter(c => !singles.includes(c))}
                                                        onToggle={code => toggleBlockProduct(i, bi, code)}
                                                    />
                                                );
                                            })()}
                                            {/* ใช้สินค้าเหมือน Platform อื่นในกลุ่มนี้ (6 ต.ค. 2026) — 1 ปุ่มต่อ Platform ที่เลือกสินค้าไว้แล้ว
                                                คัดลอก สินค้า + ชุดรวม + จำนวนคน · เหมือนกันอยู่แล้ว = ปุ่มขึ้น ✓ กดไม่ได้ */}
                                            {(g.blocks || []).some((o, oj) => oj !== bi && (o.products || []).length > 0) && (
                                                <div className="pcopy">
                                                    {(g.blocks || []).filter((o, oj) => oj !== bi && (o.products || []).length > 0).map(o => {
                                                        const same = sameProductSet(b, o);
                                                        return (
                                                            <button type="button" key={o.platform} className={'pcopy-btn' + (same ? ' same' : '')} disabled={same}
                                                                title={same ? `สินค้า ชุดรวม และจำนวนคน เหมือน ${o.platform} แล้ว`
                                                                    : `ใช้สินค้า + ชุดรวม + จำนวนคน ชุดเดียวกับ ${o.platform} (${(o.products || []).length} สินค้า) — งบ / Concept / Target ของ ${b.platform} ไม่คัดลอก`}
                                                                onClick={() => copyProductsFrom(i, bi, o.platform)}>
                                                                {same ? `✓ สินค้าเหมือน ${o.platform}` : `📋 ใช้สินค้าเหมือน ${o.platform}`}
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                            )}
                                            {/* อยู่ใต้ช่องเลือกสินค้า (เลือกสินค้าก่อน แล้วค่อยเลือกว่าจะแยกงบ/Concept ไหม)
                                                ปกติ = งบรวมก้อนเดียว (ช่องงบที่หัวบล็อก) · กดปุ่มนี้ = แยกงบต่อสินค้า (ใส่งบในแถวของแต่ละสินค้า) กดอีกครั้งเพื่อกลับ */}
                                            <div className="bmode">
                                                <button type="button" className={split ? 'on' : ''} aria-pressed={split}
                                                    title={split ? 'กดอีกครั้งเพื่อกลับไปใช้งบรวมก้อนเดียว' : 'ใส่งบแยกของแต่ละสินค้า แล้วระบบรวมให้อัตโนมัติ'}
                                                    onClick={() => setBudgetMode(i, bi, split ? 'total' : 'split')}>
                                                    {split ? '☑' : '☐'} 📦 แยกงบต่อสินค้า
                                                </button>
                                                {/* กดแล้วแถวสินค้าได้ช่อง Concept ของตัวเอง — ว่าง = ใช้ Concept หลักของกลุ่ม */}
                                                <button type="button" className={cSplit ? 'on' : ''} aria-pressed={cSplit}
                                                    title={cSplit ? 'กดอีกครั้งเพื่อกลับไปใช้ Concept ของกลุ่มทุกสินค้า' : 'ใส่ Concept แยกของแต่ละสินค้าใน Platform นี้'}
                                                    onClick={() => toggleConceptSplit(i, bi)}>
                                                    {cSplit ? '☑' : '☐'} 📝 แยก Concept ต่อสินค้า
                                                </button>
                                                {/* ปุ่ม 👥 แยกจำนวน KOL ต่อสินค้า เอาออกแล้ว (6 ต.ค. 2026) — ช่อง "คน" อยู่ในแถวสินค้าเสมอ */}
                                            </div>
                                            {/* ชุดสินค้า: ติ๊ก ☐ หน้าสินค้าที่ KOL 1 คนรีวิวรวมในคลิปเดียว (อย่างน้อย 2 แถว) แล้วกดรวม
                                                ชุด = 1 แถว มีงบ / จำนวนคน / Concept / Target ชุดเดียว · แยกกลับได้ที่ปุ่ม ✂ แยกชุด ในแถวของชุด */}
                                            {canBundle && (
                                                <div className="pbd-bar">
                                                    <button type="button" className="pbd-make" disabled={pickedRows.length < 2 || !!dupBundle}
                                                        title="รวมสินค้าที่ติ๊กไว้เป็นชุดเดียว (KOL 1 คนรีวิวรวมในคลิปเดียว)"
                                                        onClick={() => bundleRows(i, bi, pickKey, picked)}>
                                                        🔗 รวมเป็นชุด{pickedRows.length >= 2 ? ` (${pickedRows.map(r => r.label).join(' + ')})` : ''}
                                                    </button>
                                                    <span className={'pbd-hint' + (dupBundle ? ' warn' : '')}>
                                                        {dupBundle ? `มีชุด ${dupBundle.label} อยู่แล้ว — ใส่จำนวนคนเพิ่มที่ชุดเดิมแทน`
                                                            : pickedRows.length >= 2 ? 'ชุดจะมีงบ / จำนวนคน / Concept / Target ชุดเดียว · ต้องการแถวเดี่ยวด้วย ติ๊กสินค้านั้นเพิ่มที่ช่องเลือกสินค้าได้อีก'
                                                            : 'ติ๊ก ☐ หน้าสินค้าที่ KOL 1 คนรีวิวรวมในคลิปเดียว (อย่างน้อย 2 ตัว) แล้วกดรวม · สินค้าเดียวกันอยู่ได้หลายแถว (เดี่ยว + หลายชุด)'}
                                                    </span>
                                                </div>
                                            )}
                                            {/* Platform ที่ใช้ Target (ตอนนี้ TikTok): 1 แถว = 1 สินค้า + Target ของสินค้านั้น
                                                Platform อื่นไม่มี Target — แสดงแค่รายการสินค้า */}
                                            {(b.products || []).length > 0 && !withTarget && (split || cSplit || kSplit) && (
                                                <div className="ptgt-list">
                                                    <div className="tgt-label">
                                                        <span>{split ? '💰' : kSplit ? '👥' : '📝'} {rowLabel}{(split || kSplit) && <b className="tgt-req"> *</b>}</span>
                                                        <span className="tgt-hints">
                                                            {split && (budgetMissing.length > 0
                                                                ? <span className="tgt-hint">ใส่งบแล้ว {rows.length - budgetMissing.length} / {rows.length} สินค้า</span>
                                                                : <span className="tgt-ok">✓ ใส่งบครบ {rows.length} สินค้า</span>)}
                                                            {kolHint}
                                                        </span>
                                                    </div>
                                                    {rows.map(r => (
                                                        <div className={'ptgt-row' + (r.bundle ? ' pbd-row' : '') + (split && !pbSet(r.key) ? ' need-budget' : '') + (kSplit && kOf(r.key) < 1 ? ' need-kol' : '')} key={r.key}>
                                                            {pickBox(r)}
                                                            {prodCell(r)}
                                                            {/* ไม่มีงบในแถว = Concept อยู่บรรทัดเดียวกับสินค้า (ช่อง "คน" เล็ก ชิดขวาได้) · มีงบด้วย = Concept ขึ้นบรรทัดที่สอง */}
                                                            {cSplit && !split && conceptField(r, true)}
                                                            {kSplit && kolInput(r)}
                                                            {split && moneyInput(r)}
                                                            {rmBtn(r)}
                                                            {cSplit && split && conceptField(r, false)}
                                                        </div>
                                                    ))}
                                                </div>
                                            )}
                                            {(b.products || []).length > 0 && !withTarget && !split && !cSplit && !kSplit && (
                                                <div className="prodchip-wrap" style={{ marginBottom: 8 }}>
                                                    {/* ไม่ได้แยกอะไรเลย ชุดก็ยังโชว์เป็นชิปเดียว "🔗 L8A + L8B" ให้เห็นว่ารวมกันอยู่ */}
                                                    {rows.map(r => r.bundle ? (
                                                        <span className="prodchip pbd-chip removable" key={r.key} title={r.codes.map(productLabel).join('\n')}>
                                                            {pickBox(r)}🔗 {r.label}{splitBtn(r)}
                                                            <button type="button" onClick={() => removeBlockRow(i, bi, r.key)} title={`เอาชุด ${r.label} ออก`} aria-label={`เอาชุด ${r.label} ออก`}>×</button>
                                                        </span>
                                                    ) : (
                                                        <span className="prodchip removable" key={r.key} title={productLabel(r.head)}>
                                                            {pickBox(r)}{r.head}<button type="button" onClick={() => removeBlockRow(i, bi, r.key)} title="เอาออก" aria-label={`เอา ${r.head} ออก`}>×</button>
                                                        </span>
                                                    ))}
                                                </div>
                                            )}
                                            {(b.products || []).length > 0 && withTarget && (
                                                <div className="ptgt-list">
                                                    <div className="tgt-label">
                                                        <span>🎯 {rowLabel} <b className="tgt-req">*</b></span>
                                                        <span className="tgt-hints">
                                                            {split ? (
                                                                // แยกงบ: ✓ ได้เมื่อครบทั้ง Target และงบ — ไม่งั้นบอกว่าขาดอะไรกี่สินค้า
                                                                (needCount === 0 || doneCount === needCount) && budgetMissing.length === 0
                                                                    ? <span className="tgt-ok">✓ Target และงบครบ {rows.length} สินค้า</span>
                                                                    : <span className="tgt-hint">
                                                                        {[needCount > 0 && doneCount < needCount ? `เลือก Target แล้ว ${doneCount} / ${needCount}` : null,
                                                                            budgetMissing.length > 0 ? `ใส่งบแล้ว ${rows.length - budgetMissing.length} / ${rows.length}` : null]
                                                                            .filter(Boolean).join(' · ')} สินค้า
                                                                    </span>
                                                            ) : needCount === 0 ? <span className="tgt-hint">สินค้าที่เลือกยังไม่มี Target ให้เลือก</span>
                                                                : doneCount < needCount
                                                                    ? <span className="tgt-hint">เลือกแล้ว {doneCount} / {needCount} สินค้า — ทุกสินค้าต้องมีอย่างน้อย 1 กลุ่ม</span>
                                                                    : <span className="tgt-ok">✓ เลือกครบ {needCount} สินค้า</span>}
                                                            {kolHint}
                                                        </span>
                                                    </div>
                                                    {rows.map(r => {
                                                        // ชุด: ตัวเลือก = Target ของทุกรหัสในชุด · เลือกครั้งเดียวได้ทุกรหัส
                                                        const opts = [...new Set([...r.codes.flatMap(targetsForProduct), ...rowTargets(r)])];
                                                        const sel = rowTargets(r);
                                                        const need = rowNeedsTarget(r) && sel.length === 0;
                                                        // ยังไม่ใส่งบ / จำนวนคน (ตอนแยก) — แถวแดง แต่ปุ่ม Target ไม่แดง (Target เลือกแล้ว)
                                                        const needBudget = split && !pbSet(r.key);
                                                        const needKol = kSplit && kOf(r.key) < 1;
                                                        return (
                                                            <div className={'ptgt-row' + (r.bundle ? ' pbd-row' : '') + (need ? ' need' : '') + (needBudget ? ' need-budget' : '') + (needKol ? ' need-kol' : '')} key={r.key}>
                                                                {pickBox(r)}
                                                                {prodCell(r)}
                                                                <div className="ptgt-pick">
                                                                    <CheckMultiSelect
                                                                        disabled={opts.length === 0}
                                                                        disabledText={r.bundle ? '— ชุดนี้ไม่มี Target —' : '— สินค้านี้ไม่มี Target —'}
                                                                        emptyText={r.bundle ? 'ชุดนี้ยังไม่มี Target' : 'สินค้านี้ยังไม่มี Target'}
                                                                        allLabel={r.bundle ? 'ทุก Target ของชุดนี้' : 'ทุก Target ของสินค้านี้'}
                                                                        buttonText={sel.length ? '🎯 ' + sel.join(', ') : '▾ เลือก Target (ติ๊กได้หลายตัว)'}
                                                                        buttonTitle={sel.length ? sel.join('\n') : undefined}
                                                                        options={opts.map(t => ({ value: t, label: t }))}
                                                                        selected={sel}
                                                                        onToggle={t => toggleRowTarget(i, bi, r.key, t)}
                                                                    />
                                                                </div>
                                                                {kSplit && kolInput(r)}
                                                                {split && moneyInput(r)}
                                                                {rmBtn(r)}
                                                                {cSplit && conceptField(r, false)}
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            )}
                                            {/* อยู่นอกรายการสินค้า — บล็อกที่มี Target เดิมแต่ไม่มีสินค้าเลยก็ต้องเตือน */}
                                            {orphans.length > 0 && (
                                                <div className="ptgt-orphan">
                                                    Target เดิมที่ยังไม่มีสินค้าไหนใช้: {orphans.join(', ')} — บันทึกแล้วจะถูกเอาออก
                                                    (ถ้ายังต้องใช้ ให้เลือกสินค้าที่ใช้ Target นี้เพิ่ม ระบบจะติ๊กคืนให้ หรือติ๊กในแถวของสินค้านั้นเอง)
                                                </div>
                                            )}
                                            {/* Tier ของ Platform — แยกออกจาก Content Type ใช้ร่วมทุกชุด ไม่มีจำนวนคน (ผู้ใช้สั่ง 6 ต.ค. 2026) */}
                                            {(() => {
                                                const names = blockTierNames(b);
                                                const total = (b.sets || []).reduce((n, s) => n + setKol(s), 0);
                                                return (
                                                    <div className="blk-tiers">
                                                        <div className="blk-tiers-head">
                                                            <span className="blk-tiers-title">Tier</span>
                                                            {kolAutoTier(b) ? (
                                                                <span className="tier-auto" title="รวมจากจำนวนคนที่ใส่ในแถวสินค้าด้านบน">
                                                                    {productKolSum(b) > 0 ? <><b>{productKolSum(b)}</b> คน · รวมจากสินค้า</> : 'ใส่จำนวนคนที่สินค้าด้านบน'}
                                                                </span>
                                                            ) : (
                                                                <span className="tier-auto" title="รวมจากจำนวนคนของแต่ละ Content Type ด้านล่าง">
                                                                    <b>{total}</b> คน · แบ่งตาม Content Type ด้านล่าง
                                                                </span>
                                                            )}
                                                        </div>
                                                        {names.map((name, ti) => (
                                                            <div className="tier-row" key={ti}>
                                                                <select value={name} aria-label={`Tier ที่ ${ti + 1}`} onChange={e => setBlockTier(i, bi, ti, e.target.value)}>
                                                                    <option value="">— Tier —</option>
                                                                    {TIERS.map(x => <option key={x} value={x}>{x}</option>)}
                                                                </select>
                                                                {names.length > 1 && (
                                                                    <button type="button" className="alloc-rm" title="ลบ Tier นี้"
                                                                        onClick={() => removeBlockTier(i, bi, ti)}>×</button>
                                                                )}
                                                            </div>
                                                        ))}
                                                        {names.includes(MIXED_TIER) && (
                                                            <div className="muted" style={{ fontSize: 12 }}>
                                                                คละ Tier = ตอนกรอกรายชื่อเลือก Tier ของแต่ละคนได้ทุก Tier ({KOL_TIERS.map(t => t.split(' ')[0]).join(' / ')})
                                                            </div>
                                                        )}
                                                        <button type="button" className="tier-add" onClick={() => addBlockTier(i, bi)}>
                                                            <Icon name="plus" size={13} /> เพิ่ม Tier
                                                        </button>
                                                    </div>
                                                );
                                            })()}
                                            {(b.sets || []).map((s, si) => (
                                                <div className="ctype-set" key={si}>
                                                    <div className="ctype-set-row">
                                                        {/* Campaign ใช้เฉพาะ TikTok / Facebook / Instagram — Platform อื่นปิดช่องไว้ ไม่ต้องเลือก
                                                            Facebook / Instagram: Campaign (Awareness / Engagement / Reels) ใช้แทน Content Type — ช่อง Content Type ปิดไว้
                                                            กลุ่มที่ตั้ง "-" (ไม่ใช้ Gencode) ไม่ได้ยิงแอด จึงปิดทั้งสองช่อง แต่ยังโชว์ค่าที่เคยกรอกไว้
                                                            (สลับกลับมาใช้ Gencode ได้ค่าเดิมคืน แบบเดียวกับช่องจำนวนวัน Gencode) */}
                                                        {g.no_gencode ? (
                                                            <select className="target-add" value={s.campaign || ''} disabled
                                                                title="กลุ่มนี้ตั้งไว้ว่าไม่ใช้ Gencode (ไม่ได้ยิงแอด) จึงไม่ต้องใส่ Campaign">
                                                                <option value="">— ไม่ต้องใส่ (ไม่ยิงแอด) —</option>
                                                                {s.campaign && <option value={s.campaign}>{s.campaign}</option>}
                                                            </select>
                                                        ) : needCampaign(b.platform) ? (
                                                            <select className="target-add" value={s.campaign || ''}
                                                                onChange={e => setSetField(i, bi, si, 'campaign', e.target.value)}>
                                                                <option value="">— Campaign —</option>
                                                                {campaignTypesFor(b.platform, s.campaign).map(c => <option key={c} value={c}>{c}</option>)}
                                                            </select>
                                                        ) : (
                                                            <select className="target-add" value="" disabled title="Campaign ใช้เฉพาะ TikTok / Facebook / Instagram">
                                                                <option value="">— ไม่ใช้ Campaign —</option>
                                                            </select>
                                                        )}
                                                        {g.no_gencode ? (
                                                            <select className="target-add" value={s.content_type || ''} disabled
                                                                title="กลุ่มนี้ตั้งไว้ว่าไม่ใช้ Gencode (ไม่ได้ยิงแอด) จึงไม่ต้องใส่ Content Type">
                                                                <option value="">— ไม่ต้องใส่ (ไม่ยิงแอด) —</option>
                                                                {s.content_type && <option value={s.content_type}>{s.content_type}</option>}
                                                            </select>
                                                        ) : campaignIsCtype(b.platform) ? (
                                                            <select className="target-add" value="" disabled title={`${b.platform} เลือกที่ช่อง Campaign แทน`}>
                                                                <option value="">— ไม่ใช้ Content Type —</option>
                                                            </select>
                                                        ) : (
                                                            <select className="target-add" value={s.content_type}
                                                                onChange={e => setSetField(i, bi, si, 'content_type', e.target.value)}>
                                                                <option value="">— Content Type —</option>
                                                                {contentTypesFor(b.platform, s.content_type).map(c => <option key={c} value={c}>{c}</option>)}
                                                            </select>
                                                        )}
                                                        <select className="target-add" value={s.media_type}
                                                            onChange={e => setSetField(i, bi, si, 'media_type', e.target.value)}>
                                                            <option value="">— Format —</option>
                                                            {MEDIA_TYPES.map(c => <option key={c} value={c}>{c}</option>)}
                                                        </select>
                                                        <MultiSelect value={s.content_format} options={CONTENT_FORMATS}
                                                            onChange={v => setSetField(i, bi, si, 'content_format', v)}
                                                            placeholder="— Style —" itemName="Style" />
                                                        {(b.sets || []).length > 1 && (
                                                            <button type="button" className="alloc-rm" title="ลบชุดนี้"
                                                                onClick={() => removeSet(i, bi, si)}>×</button>
                                                        )}
                                                    </div>
                                                    {/* ติดตะกร้า / ไม่ติดตะกร้า (TikTok · 11 พ.ย. 2026) — บังคับเลือกทุกชุด · KOL ทุกคนในชุดได้ค่านี้
                                                        หน้า Ads ขึ้นป้ายให้คนยิงแอด · หน้าเอเจนซี่เห็นว่าชุดนี้ต้องติดตะกร้าหรือไม่ */}
                                                    {needCart(b.platform) && (
                                                        <div className={'ctype-cart-row' + (cartValue(s.cart) === null ? ' need' : '')} role="radiogroup"
                                                            aria-label={`ตะกร้า · ${b.platform} · ${s.content_type || s.campaign || 'ชุดที่ ' + (si + 1)}`}>
                                                            <span className="ctype-cart-label">🛒 ตะกร้า <em>*</em></span>
                                                            {[true, false].map(v => (
                                                                <button type="button" key={String(v)} role="radio" aria-checked={cartValue(s.cart) === v}
                                                                    className={'ctype-cart-opt' + (cartValue(s.cart) === v ? ' on' : '')}
                                                                    onClick={() => mapBlock(i, bi, blk => withSetCart(g, blk, si, v))}>
                                                                    {v ? 'ติดตะกร้า' : 'ไม่ติดตะกร้า'}
                                                                </button>
                                                            ))}
                                                            {cartValue(s.cart) === null && <span className="ctype-cart-hint">ต้องเลือก</span>}
                                                        </div>
                                                    )}
                                                    {/* จำนวนคนของ Content Type — ขึ้นเฉพาะตอนมีมากกว่า 1 Content Type (ผลรวมต้องเท่าผลรวมจากสินค้า)
                                                        Content Type เดียว = จำนวนมาจากสินค้าเอง ไม่มีช่องนี้ (6 ต.ค. 2026) */}
                                                    {(b.sets || []).length > 1 && (
                                                        <div className="tier-row set-kol-row">
                                                            <span className="set-kol-label">จำนวนคน</span>
                                                            <input type="text" inputMode="numeric" placeholder="0"
                                                                aria-label={`จำนวนคนของ ${s.content_type || s.campaign || 'ชุดที่ ' + (si + 1)}`}
                                                                value={setKol(s) > 0 ? String(setKol(s)) : ''}
                                                                onChange={e => setSetCount(i, bi, si, e.target.value)} />
                                                            <span className="tier-unit">คน</span>
                                                        </div>
                                                    )}
                                                </div>
                                            ))}
                                            <button type="button" className="alloc-add" onClick={() => addSet(i, bi)}>
                                                <Icon name="plus" size={14} /> {g.no_gencode ? 'เพิ่มชุด' : campaignIsCtype(b.platform) ? 'เพิ่ม Campaign' : 'เพิ่ม Content Type'}
                                            </button>
                                            {/* คลิปต่อคนของ Platform นี้ — ไม่ตั้ง = 1 คน 1 คลิป */}
                                            <div className="clips-box">
                                                <div className="clips-head">
                                                    <span className="clips-title">🎬 Content / คน</span>
                                                    <span className="clips-count">{Math.max(1, (b.clips || []).length)} Content / คน</span>
                                                </div>
                                                {(b.clips || []).map((c, ci) => (
                                                    <div className="clip-row" key={ci}>
                                                        <span className="clip-no">{ci + 1}</span>
                                                        <input value={c} placeholder={`ชื่อ Content ที่ ${ci + 1} เช่น คลิปงาน Event`}
                                                            onChange={e => setBlockClip(i, bi, ci, e.target.value)} />
                                                        <button type="button" className="clip-rm" title="ลบ Content นี้" onClick={() => removeBlockClip(i, bi, ci)}>×</button>
                                                    </div>
                                                ))}
                                                <button type="button" className="clip-add" onClick={() => addBlockClip(i, bi)}>
                                                    <Icon name="plus" size={14} /> เพิ่ม Content
                                                </button>
                                                {(b.clips || []).length === 0 && (
                                                    <p className="clips-hint">ยังไม่ได้ตั้ง = 1 คนส่ง 1 Content</p>
                                                )}
                                            </div>
                                        </div>
                                        );
                                    })}
                                    <div className="grp-kol-sum">
                                        รวมทั้งกลุ่ม <b>{groupTotalKol(g)}</b> คน · งบ <b>฿{blocksBudget(g.blocks).toLocaleString('en-US')}</b>
                                        <span className="grp-kol-note">(คิดจากที่กรอกในแต่ละ Platform)</span>
                                    </div>
                                </div>
                                );
                            })}
                            {focus === null && (
                                <button type="button" className="adgroup-add" onClick={addGroup}>
                                    <Icon name="plus" size={15} /> เพิ่มกลุ่มสินค้า
                                </button>
                            )}
                        </div>
                    </div>

                    {/* ช่อง Project Owner เดิมตรงนี้เอาออกแล้ว (ผู้ใช้สั่ง 19 ต.ค. 2026) — ย้ายไปใช้ช่องบนสุดแทน (เดิม Project Creator) */}
                    {/* สินค้าพร้อมส่งให้ KOL (30 พ.ย. 2026) — สร้างใหม่ต้องบอกทุกตัว: พร้อมส่งแล้ว / ยังไม่พร้อม + วันที่คาดว่าของจะเข้า
                        ของที่ยังไม่พร้อม = วันลงคลิปเร็วสุดนับ 21 วันจากวันที่ของเข้า (ตัวที่ช้าที่สุด) · หลังสร้างอัปเดตได้ที่หน้าแคมเปญ */}
                    {!isEdit && tlCodes.length > 0 && (
                        <div className="field tl-ready">
                            <label>สินค้าพร้อมส่งให้ KOL * <span className="dash-section-sub">บอกทุกตัว — พร้อมส่งแล้ว หรือวันที่คาดว่าของจะเข้า</span></label>
                            <div className="tl-ready-list">
                                {tlCodes.map(code => {
                                    const it = productReady[code] || {};
                                    return (
                                        <div className={'tl-ready-row' + (it.status ? '' : ' need')} key={code}>
                                            <span className="tl-ready-code" title={productLabel(code)}><b>{code}</b> {productLabel(code).replace(code + ' - ', '')}</span>
                                            <div className="tl-ready-opts" role="radiogroup" aria-label={`ความพร้อมของ ${code}`}>
                                                <label className={'tl-ready-opt' + (it.status === 'ready' ? ' on ok' : '')}>
                                                    <input type="radio" name={'ready-' + code} checked={it.status === 'ready'} onChange={() => setReady(code, { status: 'ready' })} /> พร้อมส่งแล้ว
                                                </label>
                                                <label className={'tl-ready-opt' + (it.status === 'pending' ? ' on wait' : '')}>
                                                    <input type="radio" name={'ready-' + code} checked={it.status === 'pending'} onChange={() => setReady(code, { status: 'pending' })} /> ยังไม่พร้อม
                                                </label>
                                                {it.status === 'pending' && (
                                                    <span className="tl-ready-eta">ของเข้า <DatePicker value={it.eta || ''} min={tlToday} onChange={v => setReady(code, { eta: v })} placeholder="วันที่คาดว่าของจะเข้า" /></span>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                            {tlCodes.length > 1 && (
                                <button type="button" className="btn-ghost tl-ready-all" onClick={() => setProductReady(Object.fromEntries(tlCodes.map(c => [c, { status: 'ready' }])))}>✓ พร้อมส่งทุกตัว</button>
                            )}
                        </div>
                    )}
                    {focus === null && tlLocked && (
                        <div className="field">
                            <label>ไทม์ไลน์</label>
                            <div className="tl-locked-box">
                                🔒 KOL ลงคลิป <b>{fmtDate(form.start_date)}</b> → จบแคมเปญ <b>{fmtDate(form.end_date)}</b>
                                <span className="tl-locked-hint">ล็อกแล้ว — เปลี่ยนได้ที่ปุ่ม "เลื่อนไทม์ไลน์" ในหน้าแคมเปญ (ใส่เหตุผล)</span>
                            </div>
                        </div>
                    )}
                    {focus === null && !tlLocked && <>
                        {!isEdit && (
                            <div className={'tl-create-hint' + (tlTooSoon ? ' bad' : '')} role="status">
                                สร้างวันนี้ <b>{fmtDate(tlToday)}</b> · KOL ลงคลิปได้เร็วสุด <b>{fmtDate(tlEarliest)}</b>
                                {tlAnchor > tlToday ? <> (21 วันนับจากวันที่ของเข้า {fmtDate(tlAnchor)})</> : <> (ต้องสร้างล่วงหน้าอย่างน้อย 3 สัปดาห์)</>}
                            </div>
                        )}
                        <div className="field-row">
                            <div className="field">
                                <label>{isEdit ? 'Period (Start)' : 'วันเริ่มลงคลิป (KOL) *'}</label>
                                <DatePicker value={form.start_date} onChange={v => update('start_date', v)}
                                    min={!isEdit && !(isAdmin && tlOverride.on) ? tlEarliest : ''} />
                            </div>
                            <div className="field">
                                <label>{isEdit ? 'Period (End)' : 'วันจบแคมเปญ *'}</label>
                                <DatePicker value={form.end_date} onChange={v => update('end_date', v)}
                                    min={!isEdit ? (tlShort.on ? tlEndBase : tlEndMin) : ''} />
                            </div>
                        </div>
                        {/* วันจบห่างจากวันเริ่มลงคลิป ≥ 1 เดือน · งานสั้น (เช่น อีเว้นท์) ติ๊กแล้วใส่หมายเหตุ — เก็บในไทม์ไลน์ + ประวัติ (17 ธ.ค. 2026) */}
                        {!isEdit && (
                            <div className={'tl-override tl-short' + (tlEndShort && !tlShortOk ? ' bad' : '')}>
                                <span className="tl-short-hint">
                                    วันจบแคมเปญต้องห่างจากวันเริ่มลงคลิปอย่างน้อย 1 เดือน{isDay(form.start_date) ? <> — จบได้ตั้งแต่ <b>{fmtDate(tlEndMin)}</b></> : ''}
                                </span>
                                <label className="tl-override-check">
                                    <input type="checkbox" checked={tlShort.on} onChange={e => setTlShort(o => ({ ...o, on: e.target.checked }))} /> งานสั้น — ต้องจบภายในไม่ถึง 1 เดือน (เช่น งานอีเว้นท์)
                                </label>
                                {tlShort.on && (
                                    <input className="tl-override-reason" value={tlShort.note} maxLength={500} aria-label="หมายเหตุงานสั้น"
                                        onChange={e => setTlShort(o => ({ ...o, note: e.target.value }))} placeholder="หมายเหตุ: ทำไมต้องจบเร็ว เช่น งานอีเว้นท์วันที่ ... (อย่างน้อย 5 ตัวอักษร)" />
                                )}
                            </div>
                        )}
                        {isEdit && <p className="field-hint">แคมเปญนี้สร้างก่อนมีไทม์ไลน์ล็อก — แก้วันได้ตามเดิม · กด "ล็อกไทม์ไลน์" ในหน้าแคมเปญเพื่อใช้กติกาใหม่</p>}
                        {/* admin ข้ามกติกา 3 สัปดาห์ได้ (แคมเปญด่วน) — ต้องใส่เหตุผล เก็บไว้ในไทม์ไลน์ + ประวัติ */}
                        {/* โชว์กับ admin ตลอดตอนสร้าง (ผลรีวิว: เดิมขึ้นเฉพาะตอนเลือกวันเร็วไปแล้ว แต่ปฏิทินกดวันเร็วไม่ได้ → ช่องไม่เคยขึ้น) */}
                        {!isEdit && isAdmin && (
                            <div className="tl-override">
                                <label className="tl-override-check">
                                    <input type="checkbox" checked={tlOverride.on} onChange={e => setTlOverride(o => ({ ...o, on: e.target.checked }))} /> ข้ามกติกา 3 สัปดาห์ (admin · แคมเปญด่วน)
                                </label>
                                {tlOverride.on && (
                                    <input className="tl-override-reason" value={tlOverride.reason} maxLength={500}
                                        onChange={e => setTlOverride(o => ({ ...o, reason: e.target.value }))} placeholder="เหตุผลที่ต้องเร็วกว่า 3 สัปดาห์ (อย่างน้อย 5 ตัวอักษร)" />
                                )}
                            </div>
                        )}
                    </>}

                    {!isEdit && missing.length > 0 && (
                        <div className="form-missing-hint">⚠️ กรุณากรอกให้ครบก่อนบันทึก: {missing.join(' · ')}</div>
                    )}
                    {isEdit && ownProblems.length > 0 && (
                        <div className="form-missing-hint">⚠️ กรุณาแก้ให้ถูกต้องก่อนบันทึก: {ownProblems.join(' · ')}</div>
                    )}
                    {isEdit && focus !== null && otherProblems > 0 && (
                        <div className="form-missing-hint pf-focus-other">
                            <span>⚠️ กลุ่มอื่นในแคมเปญนี้ยังมี {otherProblems} จุดที่ต้องแก้ก่อนบันทึก</span>
                            <button type="button" className="btn-ghost" onClick={showWholeCampaign}>แสดงทั้งแคมเปญ</button>
                        </div>
                    )}
                    {isEdit && focus !== null && hiddenChanges.length > 0 && (
                        <div className="form-missing-hint pf-focus-other pf-hidden-changes">
                            <span>⚠️ บันทึกแล้วกลุ่มอื่นจะเปลี่ยนด้วย: {hiddenChanges.join(' · ')}</span>
                            <button type="button" className="btn-ghost" onClick={showWholeCampaign}>แสดงทั้งแคมเปญ</button>
                        </div>
                    )}
                    <div className="modal-actions">
                        {!isEdit && <span className="form-draft-hint">ปิดได้ ข้อมูลที่กรอกเก็บไว้ให้ — กดสร้างแคมเปญใหม่จะกลับมา</span>}
                        <button type="button" className="btn-ghost" onClick={onClose} disabled={saving}>ยกเลิก</button>
                        <button type="submit" className="btn-primary" disabled={saving || !canSubmit}>
                            {saving ? 'กำลังบันทึก...' : (isEdit ? 'บันทึกการแก้ไข' : 'สร้างแคมเปญ')}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
