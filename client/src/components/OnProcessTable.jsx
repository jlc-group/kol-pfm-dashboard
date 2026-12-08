import { useState, useEffect, useRef } from 'react';
import { workStage, STAGES } from '../data/workStage.js';
import Icon from './Icon.jsx';
import DatePicker from './DatePicker.jsx';
import DraftModal from './DraftModal.jsx';
import PerfModal from './PerfModal.jsx';
import { asTargetArray } from '../data/products.js';
import { mediaFor, contentTypesOf, quotaOf, targetFor, conceptText, conceptOneLine, groupNoGencode, postNoGencode, productKolProgress, cartOf } from '../data/adGroups.js';
import CartTag from './CartTag.jsx';
import { productLabel } from '../data/products.js';
import { ProductSummary } from './ProductChips.jsx';
import ProductFilter from './ProductFilter.jsx';
import { knownProductCodes, matchProducts, productFilterOptions, pickProduct } from '../data/productFilter.js';
import { NO_GROUP, groupKeySet, matchGroup, normalizeGroupSel, groupFilterOptions } from '../data/groupFilter.js';
import { draftIsNew, markDraftSeen } from '../utils/tabUpdates.js';
import { platformOfUrl, KNOWN_LINK_PLATFORMS } from '../data/talentSocials.js';
import { reviewerOf } from '../data/reviewers.js';

// ===== คนตรวจคลิป (27 ต.ค. 2026 — หน้า "งานของฉัน") — ฝั่งทีมเท่านั้น (หน้าเอเจนซี่ไม่ส่ง prop review มา = ไม่มีส่วนนี้เลย) =====
// review = { me, options: [{ id, name }], assign: { default, groups }, setDefault(id), setGroup(key, id), setClip(subIds, id) }
// ตั้งได้ 3 ชั้น ชั้นล่างทับชั้นบน: ทั้งแคมเปญ → หัวกลุ่ม → รายคลิป (data/reviewers.js reviewerOf)
const reviewerLabel = (id, options) => {
    if (!id) return '';
    const hit = (options || []).find(o => o.id === id);
    return hit ? hit.name : `ผู้ใช้ #${id}`;
};
// ดรอปดาวน์เลือกคนตรวจ · ค่าว่าง = ตามชั้นบน (emptyLabel บอกว่าตามใคร) · คนที่ตั้งไว้แต่ไม่มีสิทธิ์แบรนด์นี้แล้ว ยังโชว์ไว้ให้เปลี่ยนออก
// options = null → รายชื่อยังโหลดไม่เสร็จ / โหลดไม่ได้: ล็อกไว้ก่อน ไม่ขึ้นว่า "ไม่มีสิทธิ์แบรนด์นี้แล้ว" ผิด ๆ (ผลรีวิว 27 ต.ค.)
function ReviewerSelect({ value, options, onChange, emptyLabel, label, title, className = '' }) {
    if (!Array.isArray(options)) {
        return (
            <select className={'rev-select ' + className} aria-label={label} title="กำลังโหลดรายชื่อคนตรวจ" value="" disabled onChange={() => {}}>
                <option value="">{value ? `ผู้ใช้ #${value}` : emptyLabel}</option>
            </select>
        );
    }
    // เลือกได้เฉพาะทีม Reviewer (pick · 28 ต.ค. 2026) — คนทีมอื่นที่ตั้งไว้ก่อนหน้ายังโชว์ชื่อไว้ให้เปลี่ยนออก (server รุ่นก่อนไม่มี pick = เลือกได้ทุกคน)
    const picks = options.filter(o => o.pick !== false);
    const known = !value || picks.some(o => o.id === value);
    const other = known ? null : options.find(o => o.id === value);
    return (
        <select className={'rev-select ' + className} aria-label={label} title={title || label} value={value || ''}
            onChange={e => onChange(e.target.value ? Number(e.target.value) : null)}>
            <option value="">{emptyLabel}</option>
            {!known && <option value={value}>{other ? `${other.name} (ไม่อยู่ทีม Reviewer)` : `ผู้ใช้ #${value} (ไม่มีสิทธิ์แบรนด์นี้แล้ว)`}</option>}
            {picks.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
    );
}

// ค่าที่เก็บเป็นสตริงคั่นด้วย , (เช่น content_format) → แยกเป็นรายตัว
const splitCsv = v => (v ? String(v).split(',').map(x => x.trim()).filter(Boolean) : []);

const EXPIRE_OPTS = [30, 45, 60, 90, 120];
// แพลตฟอร์มที่ไม่ใช้ ID Post → ช่องขึ้น "-" อัตโนมัติ (กรอกไม่ได้)
const NO_IDPOST = ['Facebook', 'Lemon8', 'YouTube', 'X'];

// แถวตาราง On Process — อัปเดตงานของ KOL ที่ถูกคัดเลือกแล้ว
// putSubmission(subId, payload) = ผู้เรียกเป็นคนยิง API (agency ใช้ token / ทีมใช้ /projects)
// ช่องข้อมูลโพสต์ที่ทีมตรวจ — ชื่อที่โชว์ในป้าย "แก้หลังยืนยัน"
const POST_CHECK_LABEL = { post_url: 'ลิงก์โพสต์', post_date: 'วันที่โพสต์', gencode: 'Gencode', id_post: 'ID Post', code_expire: 'Code Expire' };
// แถบสถานะขึ้นเมื่อ: รอทีมตรวจ / ทีมส่งกลับให้แก้ / เอเจนซี่แก้หลังยิงแอด (ยังอยู่หน้า Ads)
const postCheckShown = s => s.post_check === 'pending' || s.post_check === 'returned' || s.post_check === 'changed';
const postCheckTeamTodo = s => s.post_check === 'pending' || s.post_check === 'changed';

// onPostCheck(subId, action, note) = ฝั่งทีมเท่านั้น (ยืนยัน / ส่งกลับให้แก้) · ฝั่งเอเจนซี่ไม่ส่งมา = เห็นแค่สถานะ
// rev = คนตรวจของคลิปนี้ (ฝั่งทีม) { id, from, inherit: { id, from }, options, onChange(id|null) } · null = หน้าเอเจนซี่ ไม่มีส่วนนี้
function ProcessRow({ sub, putSubmission, reload, showAds = false, group = null, scope = '', directEdit = false, seq = 1, onPostCheck, canRemark = false, canDecide = true, rev = null }) {
    const [draftNew, setDraftNew] = useState(false);
    useEffect(() => { setDraftNew(draftIsNew(scope, sub)); }, [scope, sub.id, sub.draft_updated_at]);
    const openDraft = () => { markDraftSeen(scope, sub); setDraftNew(false); setShowDraft(true); };
    // เด้ง "ดราฟใหม่" เฉพาะดราฟที่ยังไม่ได้ตัดสิน — พอกด Revise/Approve (มี draft_status) แล้วไม่ต้องขึ้นอีก
    const showDraftNew = draftNew && !sub.draft_status;
    const [postUrl, setPostUrl] = useState(sub.post_url || '');
    const [postDate, setPostDate] = useState(sub.post_date || '');
    const [gencode, setGencode] = useState(sub.gencode || '');
    const [idPost, setIdPost] = useState(sub.id_post || '');
    const [codeExpire, setCodeExpire] = useState(sub.code_expire || 60);
    // ข้อมูลโหลดใหม่เป็นระยะ — ช่องที่ผู้ใช้ยังไม่ได้พิมพ์ทับ ต้องเปลี่ยนตามค่าล่าสุด
    // (ไม่งั้นทีมเห็นค่าเก่าแล้วกดยืนยันค่าใหม่ที่เอเจนซี่เพิ่งแก้ โดยไม่เคยเห็น)
    const serverVals = useRef({ post_url: sub.post_url || '', post_date: sub.post_date || '', gencode: sub.gencode || '', id_post: sub.id_post || '', code_expire: Number(sub.code_expire) || 60 });
    const [showDraft, setShowDraft] = useState(false);
    const [showPerf, setShowPerf] = useState(false);
    const perfFetchUrl = directEdit ? `/agency/${scope}/submissions/${sub.id}/fetch-tiktok` : `/projects/${scope}/submissions/${sub.id}/fetch-tiktok`;
    const hasPerf = (Number(sub.views) || 0) > 0;
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [editing, setEditing] = useState(false); // false = ล็อก (อ่านอย่างเดียว), true = กำลังแก้ไข
    // ปลดล็อกลิงก์ / Gencode / ID Post ของคลิปที่ยิงแอดแล้ว (ผู้ใช้สั่ง 22 ต.ค. 2026 — ทุกคนรวมเอเจนซี่ · ต้องยืนยันคำเตือนก่อน)
    const [adUnlock, setAdUnlock] = useState(false);
    useEffect(() => {
        const prev = serverVals.current;
        const next = { post_url: sub.post_url || '', post_date: sub.post_date || '', gencode: sub.gencode || '', id_post: sub.id_post || '', code_expire: Number(sub.code_expire) || 60 };
        serverVals.current = next;
        if (editing) return;   // ทีมกำลังแก้อยู่ ไม่ทับ (กดยกเลิกแล้วจะได้ค่าล่าสุด)
        if (postUrl === prev.post_url) setPostUrl(next.post_url);
        if (postDate === prev.post_date) setPostDate(next.post_date);
        if (gencode === prev.gencode) setGencode(next.gencode);
        if (idPost === prev.id_post) setIdPost(next.id_post);
        if (Number(codeExpire) === prev.code_expire) setCodeExpire(next.code_expire);
    }, [sub.post_url, sub.post_date, sub.gencode, sub.id_post, sub.code_expire]);
    // ตรวจข้อมูลโพสต์ที่เอเจนซี่ส่งมา (ฝั่งทีม)
    const [returning, setReturning] = useState(false);
    const [returnNote, setReturnNote] = useState('');
    const [checking, setChecking] = useState(false);
    async function decide(action) {
        if (action === 'return' && !returnNote.trim()) return;
        setChecking(true);
        try {
            // ส่ง post_check_at ที่เห็นไปด้วย — เอเจนซี่แก้แทรกระหว่างนี้ server จะตอบ 409 ให้โหลดใหม่
            await onPostCheck(sub.id, action, action === 'return' ? returnNote.trim() : null, sub.post_check_at);
            setReturning(false); setReturnNote('');
        } catch (err) { alert(err.message); }
        finally { setChecking(false); }
    }
    const checkChanges = sub.post_check_changes && typeof sub.post_check_changes === 'object'
        ? Object.entries(sub.post_check_changes).filter(([f]) => POST_CHECK_LABEL[f]) : [];
    const unlocked = directEdit || editing; // directEdit (ฝั่งเอเจนซี่) = กรอกได้เลยไม่ต้องกดแก้ไข
    const noIdPost = NO_IDPOST.includes(sub.platform); // แพลตฟอร์มนี้ไม่ใช้ ID Post
    // กลุ่มนี้ตั้ง "-" (ไม่ใช้ Gencode) และแถวนี้ไม่มี Gencode → ช่อง GENCODE / CODE EXPIRE IN ขึ้น "—" แบบเดียวกับ NO_IDPOST
    // ตัดสินจาก sub.gencode ที่ server ส่งมา ไม่ใช่ค่าในช่องที่กำลังพิมพ์ — ช่องจะได้ไม่หายไปกลางคันตอนลบค่าออก
    // แถวที่มี Gencode อยู่แล้วกรอก/แก้ได้ตามเดิม · ตอนบันทึกส่งค่าเดิมกลับไป (ช่องที่ซ่อนแก้ไม่ได้) จึงไม่โดน 409 และ post-check ไม่ขึ้นรายการแก้
    const noGencode = postNoGencode(sub, group);
    // Content Type ผูกกับคน (1 Platform ในกลุ่มเดียวมีได้หลายอย่าง) — ของเก่าที่ยังไม่ระบุค่อยถอยไปใช้ของกลุ่ม
    const ctype = sub.content_type || (group ? (contentTypesOf(group, sub.platform)[0] || null) : null);
    const media = group ? mediaFor(group, sub.platform, ctype) : { media_type: null, content_format: null };
    // ติดตะกร้า (TikTok · 11 พ.ย. 2026) — ตาม Content Type ของคลิปนี้ · ช่องที่เอเจนซี่ใส่ลิงก์โพสต์ จึงเตือนตรงนี้ด้วย
    // ตั้งรายคนได้ (16 พ.ย. 2026) — ค่ารายคนก่อน ไม่ได้ตั้งค่อยตามกลุ่ม
    const cart = cartOf(sub, group, ctype);
    // Target ตามสินค้าของคลิปนี้ (แคมเปญที่ตั้ง Target ต่อสินค้า) — ไม่รู้สินค้าก็ใช้ Target รวมของ Platform
    const tgt = group ? asTargetArray(targetFor(group, sub.platform, sub.product)) : [];
    // ยิงแอดไปแล้ว = ล็อก ลิงก์โพสต์ / Gencode / ID Post ไว้ก่อน เพราะเป็นข้อมูลที่แอดที่ยิงไปแล้วอ้างอิงอยู่
    // แก้ได้เมื่อกดปุ่มปลดล็อก (🔓) + ยืนยันคำเตือน — บันทึกส่ง ad_unlock ไปด้วย (server ไม่มีธงนี้ = ปฏิเสธเหมือนเดิม)
    const adLocked = sub.ad_status === 'ยิงแล้ว';
    const canEditPost = unlocked && (!adLocked || adUnlock);
    const lockTip = adUnlock ? 'ปลดล็อกแล้ว — แก้ได้ (คลิปนี้ยิงแอดไปแล้ว)' : 'ยิงแอดไปแล้ว ช่องนี้ถูกล็อก — กดปุ่ม 🔓 ช่องจัดการเพื่อปลดล็อกแก้';
    function unlockAd() {
        if (!window.confirm('คลิปนี้ยิงแอดไปแล้ว — แอดที่วิ่งอยู่อ้างอิงลิงก์โพสต์ / Gencode / ID Post ชุดเดิม\n'
            + 'ถ้าเปลี่ยนเป็นโพสต์ใหม่ ยอดวิว / Engagement / ผล 🔒 ของโพสต์เดิมจะยังค้างอยู่จนกว่ายอดของโพสต์ใหม่จะแซง'
            + (directEdit ? '\nแก้แล้วขึ้นป้าย "แก้หลังยิงแอด" ให้ทีมตรวจ' : '') + '\n\nยืนยันจะปลดล็อกเพื่อแก้?')) return;
        setAdUnlock(true);
        if (!directEdit) setEditing(true);
    }
    // ลิงก์ที่กดเปิดได้จริง — อ่านจากช่องกรอกสด ๆ จะได้เช็คได้ทันทีตั้งแต่ยังไม่กดบันทึก
    // รับเฉพาะ http/https: ค่านี้มาจากช่องกรอก ถ้าปล่อยผ่านจะเปิด javascript: ที่ฝังสคริปต์มาได้
    const openablePostUrl = (() => {
        const v = String(postUrl || '').trim();
        if (!v) return null;
        try {
            const u = new URL(v);
            return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : null;
        } catch { return null; }
    })();

    // มีการแก้ไขที่ยังไม่บันทึกหรือไม่ (เทียบกับค่าที่บันทึกไว้ล่าสุด = sub prop)
    const dirty =
        postUrl !== (sub.post_url || '') ||
        postDate !== (sub.post_date || '') ||
        gencode !== (sub.gencode || '') ||
        idPost !== (sub.id_post || '') ||
        Number(codeExpire) !== (Number(sub.code_expire) || 60);

    // ลิงก์โพสต์ต้องเป็นของ Platform ของแถวนี้ (ผู้ใช้สั่ง 6 ต.ค. 2026) — เช่นแถว TikTok ใส่ลิงก์ instagram.com = ขึ้นเตือนว่าลิงก์ผิด
    // เช็คเฉพาะ Platform ที่รู้จักโดเมน · ลิงก์ย่อของแพลตฟอร์มเอง (vt.tiktok.com / youtu.be / fb.watch) ผ่าน · ทั้งฝั่งทีมและเอเจนซี่
    const linkPlat = openablePostUrl ? platformOfUrl(openablePostUrl) : '';
    const linkWrong = !!openablePostUrl && KNOWN_LINK_PLATFORMS.includes(sub.platform) && linkPlat !== sub.platform;
    const linkWarn = linkWrong ? `ลิงก์ผิด — ไม่ใช่ลิงก์ ${sub.platform}${linkPlat ? ` (เป็นลิงก์ ${linkPlat})` : ''}` : '';

    // ฝั่งเอเจนซี่ (directEdit): ต้องกรอกครบก่อนกดบันทึก — ลิงก์โพสต์ / วันที่โพสต์ / Gencode / Code Expire (ผู้ใช้สั่ง 6 ต.ค. 2026)
    // ID Post บังคับเฉพาะ TikTok (Platform อื่นไม่บังคับ) · ลิงก์โพสต์ต้องตรง Platform · กลุ่มไม่ใช้ Gencode = ไม่ถาม Gencode / Code Expire
    // ช่องที่ล็อกเพราะยิงแอดแล้ว (แก้ไม่ได้) ไม่นับ — ไม่งั้นแถวที่ขาดค่าตั้งแต่ก่อนยิงจะกดบันทึกช่องอื่นไม่ได้เลย
    // ฝั่งทีมไม่บังคับ (แก้ทีละช่องได้ตามเดิม)
    const missing = (() => {
        if (!directEdit) return [];
        const miss = [];
        const url = String(postUrl || '').trim();
        if (canEditPost && !url) miss.push('ลิงก์โพสต์');
        else if (canEditPost && !openablePostUrl) miss.push('ลิงก์โพสต์ (ต้องขึ้นต้นด้วย http:// หรือ https://)');
        else if (canEditPost && linkWrong) miss.push(`ลิงก์โพสต์ (ไม่ใช่ลิงก์ ${sub.platform})`);
        if (!postDate) miss.push('วันที่โพสต์');
        if (!noGencode && canEditPost && !String(gencode || '').trim()) miss.push('Gencode');
        if (sub.platform === 'TikTok' && canEditPost && !String(idPost || '').trim()) miss.push('ID Post');
        if (!noGencode && !(Number(codeExpire) > 0)) miss.push('Code Expire');
        return miss;
    })();
    // กรอบแดงที่ช่องที่ยังขาด — ขึ้นเมื่อเริ่มแก้แถวนี้แล้ว (แถวที่ยังไม่แตะไม่ต้องแดงทั้งตาราง)
    const need = label => (dirty && missing.some(m => m.startsWith(label)) ? ' need' : '');

    // ยกเลิกการแก้ไข — คืนค่ากลับเป็นค่าที่บันทึกไว้ล่าสุด แล้วล็อก
    function cancelEdit() {
        setPostUrl(sub.post_url || '');
        setPostDate(sub.post_date || '');
        setGencode(sub.gencode || '');
        setIdPost(sub.id_post || '');
        setCodeExpire(sub.code_expire || 60);
        setEditing(false);
        setAdUnlock(false);
    }

    // บันทึกเฉพาะฟิลด์ในตาราง (โพสต์/วันที่/gencode/id/หมดอายุ) — ต้องกดบันทึกเอง ข้อมูลถึงจะขึ้นฝั่ง Dashboard
    async function save() {
        if (!dirty) { setEditing(false); setAdUnlock(false); return; }   // ไม่ได้แก้อะไร = ล็อกกลับด้วย (ไม่งั้นกด ✎ ครั้งหน้าแก้ 3 ช่องได้โดยไม่มีคำเตือน)
        if (missing.length) return;   // ปุ่มปิดอยู่แล้ว — กันกดผ่านทางอื่น
        setSaving(true); setSaved(false);
        try {
            await putSubmission(sub.id, {
                post_url: postUrl || null,
                post_date: postDate || null,
                gencode: gencode || null,
                // แพลตฟอร์มที่ไม่ใช้ช่อง ID Post (Facebook ...) = ไม่ส่งเลย ไม่แตะค่าเดิม — เดิมส่ง null ทุกครั้งที่บันทึก
                // ทำให้ ID POST ของ Facebook ที่คนยืนยันจาก WeBoostX (หน้า Ads) / ที่ซิงก์เติมไว้ หายทุกครั้ง (ผลรีวิว 26 ต.ค. 2026)
                id_post: noIdPost ? undefined : (idPost || null),
                code_expire: Number(codeExpire) || 60,
                // ปลดล็อกแก้คลิปที่ยิงแอดแล้ว — ไม่ส่ง = server ปฏิเสธการแก้ 3 ช่องที่ล็อกเหมือนเดิม
                ...(adLocked && adUnlock ? { ad_unlock: true } : {})
            });
            setSaved(true); setEditing(false); setAdUnlock(false); reload();
            setTimeout(() => setSaved(false), 1800);
        } catch (err) { alert(err.message); }
        finally { setSaving(false); }
    }

    return (
        <div className="proc-row">
            <div className={'proc-name' + (rev ? ' has-rev' : '')}>
                <span className="proc-seq">{seq}</span>
                <span className="proc-name-txt">
                    {sub.account_name}
                    {/* คนเดียวกันอาจมีหลายแถว = หลายคลิป บอกให้ชัดว่าแถวนี้คือคลิปไหน */}
                    {sub.clip_name && <span className="proc-clip-tag">🎬 {sub.clip_name}</span>}
                </span>
                {/* คนตรวจคลิปนี้ — ค่าว่าง = ตามกลุ่ม / แคมเปญ (ตัวเลือกแรกโชว์แค่ชื่อคนตรวจ · ผู้ใช้สั่ง 28 ต.ค. 2026 เอา "· ตามกลุ่ม" ออก — ที่มาอยู่ใน tooltip) · เลือกคน = เฉพาะคลิปนี้ */}
                {rev && (
                    <span className={'proc-rev ' + (rev.from === 'clip' ? 'own' : rev.id ? 'inherit' : 'none')}>
                        <span aria-hidden="true">👤</span>
                        <ReviewerSelect value={rev.from === 'clip' ? rev.id : null} options={rev.options}
                            label={`คนตรวจคลิปของ ${sub.account_name || 'KOL'}`}
                            title={rev.id
                                ? `คนตรวจ: ${reviewerLabel(rev.id, rev.options)} (${rev.from === 'clip' ? 'เฉพาะคลิปนี้' : rev.from === 'group' ? 'ตามกลุ่ม' : 'ตามแคมเปญ'}) — เปลี่ยนเฉพาะคลิปนี้ได้`
                                : 'ยังไม่มีคนตรวจ — เลือกคนตรวจเฉพาะคลิปนี้ หรือตั้งที่หัวกลุ่ม / ทั้งแคมเปญ'}
                            emptyLabel={rev.inherit.id ? reviewerLabel(rev.inherit.id, rev.options) : 'ยังไม่มีคนตรวจ'}
                            onChange={rev.onChange} />
                    </span>
                )}
            </div>
            <div className="proc-cell">
                <ProductSummary value={sub.product} max={2} />
            </div>
            {showAds && (
                <div className="proc-cell">
                    {/* Target ตั้งต่อ Platform และมีเฉพาะ Platform ที่ใช้ยิงแอด */}
                    {tgt.length > 0
                        ? tgt.map(t => <span className="proc-ads-tgt" key={t} title={t}>🎯 {t}</span>)
                        : <span className="muted">—</span>}
                </div>
            )}
            <div className="proc-cell">
                {ctype
                    ? <span className="proc-ctype-chip">{ctype}</span>
                    : <span className="ctype-none">— ยังไม่ระบุ —</span>}
            </div>
            <div className="proc-cell proc-fmt-cell">
                {media.media_type || media.content_format || cart !== null ? (
                    <>
                        {media.media_type && <span className="proc-ctype-chip media">{media.media_type}</span>}
                        {splitCsv(media.content_format).map(x => <span className="proc-ctype-chip fmt" key={x}>{x}</span>)}
                        <CartTag value={cart} agency />
                    </>
                ) : <span className="muted">—</span>}
            </div>
            <div className="proc-cell"><span className="proc-plat">{sub.platform || '—'}</span></div>
            <div className="proc-cell proc-draft-cell">
                <button type="button" className={'proc-viewdraft' + (showDraftNew ? ' has-new' : '')} onClick={openDraft}>
                    <Icon name="eye" size={14} /> View Draft
                </button>
                {/* ป้ายนี้เคยอยู่ในปุ่ม ทำให้ปุ่มกว้างเกินคอลัมน์แล้วล้นไปทับช่อง Post */}
                {showDraftNew && <span className="draft-new-pill" title="มีดราฟอัปเดตใหม่">ดราฟใหม่</span>}
                {sub.draft_status === 'approve' && <span className="draft-verdict approved" title="ทีมอนุมัติดราฟแล้ว">✓ Approved</span>}
                {sub.draft_status === 'revise' && <span className="draft-verdict revise" title="ทีมขอให้แก้ไขดราฟ">↻ ขอแก้ไข</span>}
                {/* ใครตัดสินดราฟล่าสุด · คนละคนกับคนตรวจของคลิป = "แทน" (ผู้ใช้เลือก 27 ต.ค.: ตรวจแทนได้ แต่ต้องเห็นว่าใครตรวจ) */}
                {rev && (sub.draft_status === 'approve' || sub.draft_status === 'revise') && sub.draft_checked_by && (
                    <span className="draft-by" title={sub.draft_checked_at ? `ตรวจเมื่อ ${new Date(sub.draft_checked_at).toLocaleString('th-TH')}` : undefined}>
                        โดย {sub.draft_checked_by}
                        {rev.id && sub.draft_checked_by_id && Number(sub.draft_checked_by_id) !== rev.id ? ` (แทน ${reviewerLabel(rev.id, rev.options)})` : ''}
                    </span>
                )}
                <button type="button" className={'proc-perf-btn' + (hasPerf ? ' has' : '')} onClick={() => setShowPerf(true)} title="กรอก/ดูผลงานคอนเทนต์ (Views/Engagement)">
                    📊 {hasPerf ? `${Number(sub.views).toLocaleString()} วิว` : 'Perf'}
                </button>
            </div>
            <div className={'proc-cell' + need('ลิงก์โพสต์') + (linkWrong ? ' link-bad' : '')} title={adLocked ? lockTip : (linkWarn || undefined)}>
                <input type="url" value={postUrl} onChange={e => setPostUrl(e.target.value)} placeholder="ลิงก์โพสต์" disabled={!canEditPost}
                    aria-invalid={linkWrong || undefined} />
                {/* กดดูคลิปได้แม้แถวถูกล็อก — ล็อกแค่ห้ามแก้ ไม่ได้ห้ามดู */}
                {openablePostUrl
                    ? <a className="proc-openpost" href={openablePostUrl} target="_blank" rel="noreferrer" title="เปิดลิงก์คลิปในแท็บใหม่"><Icon name="eye" size={14} /></a>
                    : <span className="proc-openpost off" title={postUrl.trim() ? 'ลิงก์ไม่ถูกต้อง — ต้องขึ้นต้นด้วย http:// หรือ https://' : 'ยังไม่มีลิงก์โพสต์'}><Icon name="eye" size={14} /></span>}
                {linkWrong && <span className="proc-link-warn" role="alert">⚠ {linkWarn}</span>}
            </div>
            <div className={'proc-cell' + need('วันที่โพสต์')}><DatePicker value={postDate} onChange={setPostDate} disabled={!unlocked} placeholder="เลือกวัน" /></div>
            <div className={'proc-cell' + need('Gencode')} title={adLocked && !noGencode ? lockTip : undefined}>{noGencode
                ? <span className="muted" title="กลุ่มนี้ไม่ใช้ Gencode">—</span>
                : <input value={gencode} onChange={e => setGencode(e.target.value)} placeholder="Gencode" disabled={!canEditPost} />}</div>
            <div className={'proc-cell' + need('ID Post')} title={adLocked && !noIdPost ? lockTip : undefined}>{noIdPost
                ? <span className="muted" title="แพลตฟอร์มนี้ไม่ใช้ ID Post">—</span>
                : <input value={idPost} onChange={e => setIdPost(e.target.value)} placeholder="ID Post" disabled={!canEditPost}
                    title={[idPost, adLocked ? lockTip : ''].filter(Boolean).join('\n') || undefined} />}</div>
            <div className="proc-cell">{noGencode
                ? <span className="muted" title="กลุ่มนี้ไม่ใช้ Gencode">—</span>
                : <select value={codeExpire} onChange={e => setCodeExpire(e.target.value)} disabled={!unlocked}>
                    {EXPIRE_OPTS.map(d => <option key={d} value={d}>{d}</option>)}
                </select>}</div>
            <div className="proc-cell proc-act-cell">
                {/* คลิปที่ยิงแอดแล้ว: ปุ่มปลดล็อกลิงก์ / Gencode / ID Post (ยืนยันคำเตือนก่อน) */}
                {adLocked && !adUnlock && !saving && (
                    <button type="button" className="proc-ibtn unlock" onClick={unlockAd}
                        title="ยิงแอดแล้ว — ปลดล็อกเพื่อแก้ลิงก์โพสต์ / Gencode / ID Post" aria-label="ปลดล็อกแก้ลิงก์โพสต์ Gencode ID Post">🔓</button>
                )}
                {directEdit ? (
                    saved ? (
                        <button type="button" className="proc-ibtn done" disabled title="บันทึกแล้ว"><Icon name="check" size={16} /></button>
                    ) : (
                        // กรอกไม่ครบ = กดไม่ได้ · tooltip บอกว่าขาดช่องไหน (ช่องที่ขาดมีกรอบแดง)
                        <>
                            <button type="button" className="proc-ibtn ok" onClick={save} disabled={saving || !dirty || missing.length > 0}
                                title={dirty && missing.length ? 'ยังกรอกไม่ครบ ขาด: ' + missing.join(', ') : 'บันทึก'}><Icon name="check" size={16} /></button>
                            {/* ปลดล็อกอยู่ = มีปุ่มยกเลิก (คืนค่าเดิม + ล็อกกลับ) */}
                            {adUnlock && <button type="button" className="proc-ibtn x" onClick={cancelEdit} disabled={saving} title="ยกเลิก — คืนค่าเดิมและล็อกกลับ">✕</button>}
                        </>
                    )
                ) : editing ? (
                    <>
                        <button type="button" className="proc-ibtn ok" onClick={save} disabled={saving} title="บันทึก"><Icon name="check" size={16} /></button>
                        <button type="button" className="proc-ibtn x" onClick={cancelEdit} disabled={saving} title="ยกเลิก">✕</button>
                    </>
                ) : saved ? (
                    <button type="button" className="proc-ibtn done" disabled title="บันทึกแล้ว"><Icon name="check" size={16} /></button>
                ) : (
                    <button type="button" className="proc-ibtn edit" onClick={() => setEditing(true)} title="แก้ไข"><Icon name="edit" size={15} /></button>
                )}
            </div>

            {/* ตรวจข้อมูลโพสต์: เอเจนซี่ส่งมา/แก้ = รอทีมตรวจก่อนขึ้นหน้า Ads · ทีมส่งกลับให้แก้พร้อมเหตุผลได้ */}
            {postCheckShown(sub) && (
                <div className={'proc-check ' + sub.post_check}>
                    <div className="proc-check-msg">
                        {sub.post_check === 'returned'
                            ? <b>{onPostCheck ? '↩ ส่งกลับให้เอเจนซี่แก้แล้ว' : '↩ ทีมให้แก้ข้อมูลโพสต์'}</b>
                            : sub.post_check === 'changed'
                                ? <b>{onPostCheck ? '✏ เอเจนซี่แก้ข้อมูลหลังยิงแอดแล้ว' : '✏ แก้ข้อมูลหลังยิงแอดแล้ว'}</b>
                                : <b>{onPostCheck ? '🕵 รอตรวจข้อมูลโพสต์ที่เอเจนซี่ส่งมา' : '🕵 รอทีมตรวจข้อมูลโพสต์'}</b>}
                        <span className="proc-check-sub">{sub.post_check === 'changed'
                            ? (onPostCheck ? ' — ยังอยู่หน้า Ads (แอดวิ่งอยู่) เช็คว่าค่าที่แก้ถูกต้อง' : ' — ทีมได้รับแจ้งแล้ว โพสต์ยังอยู่หน้า Ads ตามเดิม')
                            : ' — ยังไม่ขึ้นหน้า Ads จนกว่าทีมจะยืนยัน'}</span>
                        {sub.post_check_note && <div className="proc-check-note">เหตุผล: {sub.post_check_note}</div>}
                        {checkChanges.length > 0 && (
                            <div className="proc-check-changes">
                                <span>แก้หลังทีมยืนยัน:</span>
                                {checkChanges.map(([f, c]) => (
                                    <span className="proc-check-chg" key={f} title={`${c.from || '(ว่าง)'} → ${c.to || '(ว่าง)'}`}>
                                        <b>{POST_CHECK_LABEL[f]}</b> {c.from || '(ว่าง)'} → {c.to || '(ว่าง)'}
                                    </span>
                                ))}
                            </div>
                        )}
                    </div>
                    {onPostCheck && (
                        returning ? (
                            <div className="proc-check-return">
                                <input value={returnNote} onChange={e => setReturnNote(e.target.value)} maxLength={500} autoFocus
                                    placeholder="บอกเอเจนซี่ว่าต้องแก้อะไร เช่น ID Post ไม่ตรงกับลิงก์" />
                                <button type="button" className="proc-check-btn warn" disabled={checking || !returnNote.trim()} onClick={() => decide('return')}>ส่งกลับ</button>
                                <button type="button" className="proc-check-btn" disabled={checking} onClick={() => { setReturning(false); setReturnNote(''); }}>ยกเลิก</button>
                            </div>
                        ) : (
                            <div className="proc-check-actions">
                                <button type="button" className="proc-check-btn ok" disabled={checking || editing || dirty} onClick={() => decide('ok')}
                                    title={editing || dirty ? 'บันทึกหรือยกเลิกการแก้ไขในแถวนี้ก่อน' : sub.post_check === 'changed' ? 'ค่าที่แก้ถูกต้อง — เอาป้ายออก' : 'ข้อมูลถูกต้อง — ขึ้นหน้า Ads'}>✓ ยืนยันถูกต้อง</button>
                                {/* ยิงแอดแล้ว: ไม่ส่งกลับ (จะดึงแถวออกจากหน้า Ads ทั้งที่แอดวิ่งอยู่) — ค่าผิดให้ทีมกดแก้ไขในแถวเอง */}
                                {sub.post_check !== 'returned' && sub.post_check !== 'changed' && (
                                    <button type="button" className="proc-check-btn" disabled={checking} onClick={() => setReturning(true)}>ส่งกลับให้แก้</button>
                                )}
                            </div>
                        )
                    )}
                </div>
            )}

            {showDraft && (
                <DraftModal
                    canRemark={canRemark}
                    canDecide={canDecide}
                    sub={sub}
                    onClose={() => setShowDraft(false)}
                    onSave={async (payload) => {
                        const res = await putSubmission(sub.id, payload); if (res?.data) markDraftSeen(scope, res.data); setDraftNew(false); reload();
                        // เลขแดงเมนู "งานของฉัน" นับใหม่ทันที (ตัดสินดราฟแล้วงานหายจากรอตรวจ)
                        window.dispatchEvent(new Event('kol:my-work-changed'));
                    }}
                />
            )}
            {showPerf && (
                <PerfModal
                    sub={sub}
                    fetchUrl={perfFetchUrl}
                    onClose={() => setShowPerf(false)}
                    onSave={async (payload) => { await putSubmission(sub.id, payload); reload(); }}
                />
            )}
        </div>
    );
}

// หัวตาราง (ใช้ซ้ำในแต่ละกลุ่ม) — showAds = โชว์คอลัมน์ Target/Content Type (เฉพาะฝั่ง Dashboard)
const procHead = (showAds = false) => (
    <div className="proc-tbl-head">
        <span>KOL NAME</span><span>PRODUCT</span>
        {showAds && <span>TARGET</span>}
        <span>CONTENT TYPE</span><span>FORMAT / STYLE</span>
        <span>PLATFORM</span><span>CONTENT DRAFT</span>
        <span>POST</span><span>POST DATE</span><span>GENCODE</span>
        <span>ID POST</span><span>CODE EXPIRE IN</span><span className="ta-c">จัดการ</span>
    </div>
);

// แถบหัวกลุ่มสินค้า (กลุ่มที่ N + รหัสสินค้า + concept + จำนวน)
// scope = { products, platforms } ที่ผู้ดูเห็น (หน้าเอเจนซี่) — Concept แยกต่อสินค้าโชว์เฉพาะของขอบเขตนี้
// kolNeeds = จำนวน KOL แยกต่อสินค้า (productKolProgress) — [] = กลุ่มนี้ไม่ได้แยก ไม่มีแถวนี้
// onPickProduct(code, add) / pickedProducts = กดรหัสสินค้าที่หัวกลุ่มเพื่อกรองตามสินค้า (ตัวกรอง "สินค้า:" ของแท็บนี้ · ผู้ใช้สั่ง 21 ต.ค. 2026)
// rev = คนตรวจของกลุ่ม (ฝั่งทีม) { value, inheritName, options, onChange } · ไม่ส่ง = หน้าเอเจนซี่
function GroupBar({ group, gi, count, scope, kolNeeds = [], onPickProduct, pickedProducts = [], pickableCodes = null, rev = null }) {
    const concept = conceptText(group, false, scope && scope.products, scope && scope.platforms);
    const multiPlat = kolNeeds.length > 1;
    return (
        <div className="grp-bar">
            <span className="grp-no">กลุ่มที่ {gi + 1}</span>
            {rev && (
                <span className={'grp-rev' + (rev.value ? ' set' : '')}>
                    คนตรวจกลุ่มนี้
                    <ReviewerSelect value={rev.value} options={rev.options} onChange={rev.onChange}
                        label={`คนตรวจคลิปของกลุ่มที่ ${gi + 1}`}
                        emptyLabel={rev.inheritName || 'ยังไม่มีคนตรวจ'} />
                </span>
            )}
            <div className="grp-chips">
                <ProductSummary value={group.products || []} max={4} onPick={onPickProduct} picked={pickedProducts} pickable={pickableCodes} />
            </div>
            {/* Concept แยกต่อสินค้า = "L3, L10 = ... · L4 = ..." · ไม่แยก = Concept ของกลุ่มเหมือนเดิม */}
            {concept && <span className="grp-concept" title={conceptText(group, true, scope && scope.products, scope && scope.platforms)}>📝 Concept: {concept}</span>}
            {/* กลุ่มที่ตั้ง "-" ในฟอร์มแคมเปญ — บอกไว้ที่หัวกลุ่มว่าช่อง Gencode ว่างได้ ไม่ใช่ลืมกรอก */}
            {groupNoGencode(group) && <span className="grp-concept" title="กลุ่มนี้ไม่ใช้ Gencode — แถวที่ไม่มี Gencode ไม่ต้องกรอก">ไม่ใช้ Gencode</span>}
            <span className="grp-count">{count} คน</span>
            {/* แยกจำนวน KOL ต่อสินค้า: คัดเลือกแล้ว / ต้องการ ของแต่ละสินค้า (นับคนที่ทีมคัดเลือกแล้ว · 8 ธ.ค. 2026 เดิม "ส่งแล้ว") — เกินโควตาขึ้นสีแดงแต่ไม่ได้ห้าม
                ชุดสินค้า = ชิปเดียว "L8A + L8B 1/3" */}
            {kolNeeds.length > 0 && (
                <div className="grp-pkol">
                    <span className="grp-pkol-lbl">👥 คนต่อสินค้า (คัดเลือกแล้ว/ต้องการ)</span>
                    {kolNeeds.map(p => p.rows.map(r => (
                        <span className={'grp-pkol-chip' + (r.over ? ' over' : r.full ? ' full' : '')} key={p.platform + '::' + r.code}
                            title={`${(r.codes || [r.code]).map(productLabel).join(' + ')} · ${p.platform} — คัดเลือกแล้ว ${r.sent} คน / ต้องการ ${r.need} คน${r.over ? ` (เกิน ${r.sent - r.need})` : ''}`}>
                            {multiPlat && <small>{p.platform}</small>}<b>{r.code}</b> {r.sent}/{r.need}
                        </span>
                    )))}
                </div>
            )}
        </div>
    );
}

/**
 * ตาราง On Process — แสดง KOL ที่ถูกคัดเลือกแล้ว ให้ทีม/เอเจนซี่อัปเดตงาน + ดราฟ
 * props: subs, groups (ad_groups — ถ้ามีจะแบ่งเป็นกลุ่มสินค้า), putSubmission(subId, payload), reload()
 */
// conceptScope(group) → { products, platforms } = ขอบเขตที่ผู้ดูเห็น (หน้าเอเจนซี่ส่งมา · หน้าทีมไม่ส่ง = เห็นทั้งกลุ่ม)
// onPostCheck(subId, action, note, seenAt) = ฝั่งทีมยืนยัน/ส่งกลับข้อมูลโพสต์ (ฝั่งเอเจนซี่ไม่ส่ง = เห็นแค่สถานะ)
// initialCheckOnly = เปิดมาพร้อมตัวกรอง "รอตรวจ" (ลิงก์จากหน้า Ads)
// canRemark / canDecide ตัดสินจาก role ของบัญชี ไม่ใช่จากหน้าที่เปิด — ทีมที่เปิดลิงก์เอเจนซี่ยังตรวจดราฟได้ตามปกติ
// review = คนตรวจคลิป (ฝั่งทีมเท่านั้น · 27 ต.ค. 2026) — ดูคำอธิบายที่ ReviewerSelect ด้านบน · ไม่ส่ง = ไม่มีส่วนคนตรวจเลย (หน้าเอเจนซี่)
export default function OnProcessTable({ subs = [], groups = [], showAds = false, scope = '', putSubmission, reload, directEdit = false, stage = 'all', onClearStage, conceptScope, onPostCheck, initialCheckOnly = false, canRemark = false, canDecide = true, review = null }) {
    const [revFilter, setRevFilter] = useState('all');     // ตัวกรองคนตรวจ: 'all' | 'me' | 'none' | id ของคน
    const [platFilter, setPlatFilter] = useState('all');   // ตัวกรองตามแพลตฟอร์ม
    const [ctypeFilter, setCtypeFilter] = useState('all'); // ตัวกรองย่อยตาม Content Type
    const [clipFilter, setClipFilter] = useState('all');   // ตัวกรองตามคลิป (กลุ่มที่ 1 คนส่งหลายคลิป)
    const [groupFilter, setGroupFilter] = useState('all'); // ตัวกรองตามกลุ่มสินค้า ('__none' = คนที่ไม่อยู่กลุ่มไหน)
    const [prodFilter, setProdFilter] = useState([]);      // ตัวกรองตามสินค้า — เลือกได้หลายตัว ([] = ทุกสินค้า)
    const [checkOnly, setCheckOnly] = useState(!!initialCheckOnly);   // ดูเฉพาะแถวที่ข้อมูลโพสต์รอทีมตรวจ / ถูกส่งกลับ / แก้หลังยิงแอด
    // เรียงเก่า -> ใหม่ ให้ตรงกับแท็บรายชื่อและฝั่งลิงก์เอเจนซี่ (API ส่งมาแบบใหม่สุดขึ้นก่อน)
    const confirmed = subs.filter(s => s.status === 'confirmed')
        .slice().sort((a, b) => (a.submitted_at || '').localeCompare(b.submitted_at || '') || (a.id - b.id));
    if (confirmed.length === 0) {
        return <p className="empty" style={{ padding: '20px 0' }}>ยังไม่มี KOL ที่ถูกคัดเลือก — คัดเลือก KOL ก่อนจึงจะอัปเดตงานได้</p>;
    }
    // แพลตฟอร์มที่มีจริงในลิสต์ (ทำเป็นปุ่มกรอง)
    const platforms = [...new Set(confirmed.map(s => s.platform).filter(Boolean))];
    // สินค้าที่มีจริงในลิสต์ (1 แถว = 1 คลิป จึงกรองตามสินค้าของคลิปนั้นตรง ๆ)
    const knownCodes = knownProductCodes(groups, confirmed);
    // Content Type ของแพลตฟอร์มที่เลือกอยู่ (เช่น Facebook: Awareness / Engagement)
    // หน้าเอเจนซี่ (มี conceptScope): นับเฉพาะกลุ่มที่ลิงก์รับ Platform นั้น (Platform ต่อกลุ่ม 30 พ.ย. 2026)
    // เช่น ทำ Facebook แค่กลุ่ม 2 = เป้า Facebook ต้องเป็นของกลุ่ม 2 ไม่ใช่รวมทุกกลุ่ม · หน้าทีมไม่ส่ง = ทุกกลุ่มเหมือนเดิม
    const groupsFor = p => (conceptScope ? groups.filter(g => (conceptScope(g).platforms || []).includes(p)) : groups);
    const ctypesOfPlat = p => [...new Set(groupsFor(p).flatMap(g => contentTypesOf(g, p)))];
    const quotaFor = (p, ct) => groupsFor(p).reduce((n, g) => n + quotaOf(g, p, ct), 0);
    const subCtypes = platFilter === 'all' ? [] : ctypesOfPlat(platFilter);
    // ชื่อคลิปที่มีจริงในลิสต์ (กลุ่มที่ 1 คนส่ง 2 คลิปจะมีมากกว่า 1 ชื่อ)
    const clipNames = [...new Set(confirmed.map(s => s.clip_name).filter(Boolean))];
    // ตัวเลือกกลุ่ม = ทุกกลุ่มของแคมเปญตามลำดับ รวมกลุ่มที่ยังไม่มีคน (เหมือนแท็บรายชื่อ · ผู้ใช้ขอ 2 ต.ค. 2026)
    // + "ไม่ระบุกลุ่ม" เมื่อมีคนตกกลุ่มจริง · ตัวเลขนับเป็นแถว (คลิป) เหมือนชิปอื่นในแท็บนี้
    const groupOpts = groupFilterOptions(groups, confirmed);
    const curGroup = normalizeGroupSel(groupFilter, groupOpts);
    const gKeys = groupKeySet(groups);
    // คนตรวจของแต่ละคลิป (ฝั่งทีม) · กรองตามคนตรวจ: ของฉัน / รายคน / ยังไม่มีคนตรวจ
    const revOf = s => (review ? reviewerOf(s, review.assign, gKeys) : { id: null, from: null });
    const revIds = review ? confirmed.map(s => revOf(s).id) : [];
    // คนที่เลือกกรองไว้ไม่มีคลิปแล้ว (เพิ่งเปลี่ยนคนตรวจ) = ดูทั้งหมด ไม่ให้ตารางว่างค้างโดยไม่มีปุ่มกดคืน
    const curRev = typeof revFilter === 'number' && !revIds.includes(revFilter) ? 'all' : revFilter;
    // ล้างค่าที่จำไว้ด้วย ไม่งั้นคนนั้นได้คลิปกลับมาเมื่อไหร่ ตัวกรองจะกลับมาเองโดยไม่ได้กด (ผลรีวิว 27 ต.ค. · ตั้ง state ระหว่าง render ได้เมื่อมีเงื่อนไขกันวน)
    if (curRev !== revFilter) setRevFilter(curRev);
    const revMatch = s => {
        if (!review || curRev === 'all') return true;
        const id = revOf(s).id;
        if (curRev === 'none') return !id;
        if (curRev === 'me') return !!id && id === review.me;
        return id === curRev;
    };
    // ทุกตัวกรองยกเว้นสินค้า — ใช้ทั้งตารางและตัดสินว่ารหัสไหนที่หัวกลุ่มกดกรองได้
    const preProduct = confirmed
        .filter(s => platFilter === 'all' || (s.platform || '') === platFilter)
        .filter(s => ctypeFilter === 'all' || (s.content_type || '') === ctypeFilter)
        .filter(s => clipFilter === 'all' || (s.clip_name || '') === clipFilter)
        .filter(s => matchGroup(s, curGroup, gKeys))
        .filter(s => !checkOnly || postCheckShown(s))
        .filter(revMatch)
        .filter(s => stage === 'all' || workStage(s) === stage);   // ตัวกรองจากการ์ดสรุปด้านบน
    const view = preProduct.filter(s => matchProducts(s, prodFilter, knownCodes));
    // รหัสที่หัวกลุ่มกดกรองได้ = มีคลิปในตารางตอนนี้ (รีวิว 21 ต.ค. 2026) — กดรหัสที่ไม่มีคลิป ตารางว่างทั้งหมด หัวกลุ่มหาย กดซ้ำเอาออกไม่ได้
    // (เช่น สินค้าที่ยังไม่มีคนคัดเลือก · หน้าเอเจนซี่ = สินค้าของ Platform / เอเจนซี่อื่น) · ตัวที่กรองอยู่กดได้เสมอ (ไว้เอาออก)
    const pickableCodes = new Set(productFilterOptions(preProduct, knownCodes).map(o => o.code));

    const groupMap = {};
    groups.forEach(g => { groupMap[g.key] = g; });
    const tblCls = 'proc-tbl' + (showAds ? ' with-ads' : '');
    // คนตรวจของแถว: ตัวเลือกแรกของดรอปดาวน์ = คนที่จะได้ถ้าไม่ตั้งเฉพาะคลิป (ตามกลุ่ม / แคมเปญ)
    const revFor = s => {
        if (!review) return null;
        const cur = revOf(s);
        return {
            ...cur, options: review.options,
            inherit: reviewerOf({ ...s, reviewer_id: null }, review.assign, gKeys),
            onChange: id => review.setClip([s.id], id)
        };
    };
    const rowsFor = list => list.map((s, i) => (
        <ProcessRow key={s.id} sub={s} seq={i + 1} putSubmission={putSubmission} reload={reload} showAds={showAds} scope={scope} group={groupMap[s.group_key] || null} directEdit={directEdit} onPostCheck={onPostCheck} canRemark={canRemark} canDecide={canDecide} rev={revFor(s)} />
    ));
    const assign = review ? (review.assign || {}) : {};
    const defaultName = review ? reviewerLabel(Number(assign.default) || null, review.options) : '';
    const groupRev = g => (review ? {
        value: Number((assign.groups || {})[g.key]) || null, inheritName: defaultName, options: review.options,
        onChange: id => review.setGroup(g.key, id)
    } : null);

    // แถบคนตรวจ (ฝั่งทีม): คนตรวจทั้งแคมเปญ + ตัวกรอง ของฉัน / รายคน / ยังไม่มีคนตรวจ — นับจากทุกคลิปที่คัดเลือก
    let revBar = null;
    if (review) {
        const ids = revIds;
        const people = [...new Set(ids.filter(Boolean))]
            .map(id => ({ id, name: reviewerLabel(id, review.options), n: ids.filter(x => x === id).length }))
            .sort((a, b) => a.name.localeCompare(b.name, 'th'));
        const mine = review.me ? ids.filter(x => x === review.me).length : 0;
        const none = ids.filter(x => !x).length;
        const chip = (key, text, extra = '') => (
            <button type="button" key={String(key)} className={'proc-plat-chip' + extra + (curRev === key ? ' on' : '')} onClick={() => setRevFilter(key)}>{text}</button>
        );
        revBar = (
            <div className="proc-platfilter proc-revbar">
                <span className="proc-platfilter-lbl">คนตรวจ:</span>
                {chip('all', `ทั้งหมด (${confirmed.length})`)}
                {chip('me', `👤 ของฉัน (${mine})`)}
                {people.filter(p => p.id !== review.me).map(p => chip(p.id, `${p.name} (${p.n})`))}
                {(none > 0 || curRev === 'none') && chip('none', `ยังไม่มีคนตรวจ (${none})`, ' rev-none-chip')}
                <span className="proc-rev-default">
                    คนตรวจทั้งแคมเปญ
                    <ReviewerSelect value={Number(assign.default) || null} options={review.options} onChange={review.setDefault}
                        label="คนตรวจคลิปทั้งแคมเปญ" emptyLabel="— ยังไม่ตั้ง —" />
                </span>
            </div>
        );
    }

    // บอกให้ชัดว่าตารางถูกกรองอยู่ ไม่งั้นงงว่าทำไมรายชื่อหายไป
    const stageLabel = (STAGES.find(x => x.key === stage) || {}).label;
    const stageBar = stageLabel ? (
        <div className="proc-stagebar">
            <span>กำลังดูเฉพาะ <b>{stageLabel}</b> · {view.length} รายการ</span>
            {onClearStage && <button type="button" onClick={onClearStage}>× ดูทั้งหมด</button>}
        </div>
    ) : null;

    // แถบปุ่มกรองกลุ่มสินค้า — โชว์เมื่อแบ่งเกิน 1 กลุ่ม (นับ "ไม่ระบุกลุ่ม" เป็นหนึ่งกลุ่มด้วย)
    // วางไว้บนสุดเพราะกลุ่มเป็นการแบ่งระดับใหญ่กว่าแพลตฟอร์มและคลิป
    const groupBar = groupOpts.length > 1 ? (
        <div className="proc-platfilter">
            <span className="proc-platfilter-lbl">กลุ่ม:</span>
            <button type="button" className={'proc-plat-chip' + (curGroup === 'all' ? ' on' : '')}
                onClick={() => setGroupFilter('all')}>ทั้งหมด ({confirmed.length})</button>
            {groupOpts.map(o => (
                <button type="button" key={o.key}
                    className={'proc-plat-chip' + (curGroup === o.key ? ' on' : '')}
                    title={o.key === NO_GROUP ? 'KOL ที่ยังไม่ได้ถูกจัดเข้ากลุ่มไหน'
                        : [o.products.join(', '), conceptOneLine(o.concept)].filter(Boolean).join(' · ')}
                    onClick={() => setGroupFilter(o.key)}>
                    {o.key === NO_GROUP ? 'ไม่ระบุกลุ่ม' : `กลุ่มที่ ${o.no}${o.concept ? ' · ' + conceptOneLine(o.concept) : ''}`} ({o.count})
                </button>
            ))}
        </div>
    ) : null;

    // แถบปุ่มกรองคลิป — โชว์เมื่อแคมเปญนี้มีคนที่ต้องส่งมากกว่า 1 คลิป
    const clipBar = clipNames.length > 1 ? (
        <div className="proc-platfilter">
            <span className="proc-platfilter-lbl">คลิป:</span>
            <button type="button" className={'proc-plat-chip' + (clipFilter === 'all' ? ' on' : '')} onClick={() => setClipFilter('all')}>ทั้งหมด ({confirmed.length})</button>
            {clipNames.map(c => (
                <button type="button" key={c} className={'proc-plat-chip' + (clipFilter === c ? ' on' : '')} onClick={() => setClipFilter(c)}>
                    {c} ({confirmed.filter(s => s.clip_name === c).length})
                </button>
            ))}
        </div>
    ) : null;

    // แถบปุ่มกรองแพลตฟอร์ม (โชว์เมื่อมีมากกว่า 1 แพลตฟอร์ม) + ตัวกรองสินค้า (โชว์เมื่อมีมากกว่า 1 สินค้า)
    const filterBar = (
        <>
            <ProductFilter options={productFilterOptions(confirmed, knownCodes)} value={prodFilter}
                onChange={setProdFilter} total={confirmed.length} unit="" />
            {/* แถวที่ข้อมูลโพสต์รอทีมตรวจ / ถูกส่งกลับ — โชว์เมื่อมี (หรือกำลังกรองค้างอยู่) */}
            {(confirmed.some(postCheckShown) || checkOnly) && (
                <div className="proc-platfilter">
                    <button type="button" aria-pressed={checkOnly}
                        className={'proc-plat-chip check-filter-chip' + (checkOnly ? ' on' : '')}
                        onClick={() => setCheckOnly(v => !v)}>
                        {checkOnly ? '✓ ' : ''}🕵 {onPostCheck
                            // ฝั่งทีม: ที่ต้องตรวจ (รอตรวจ + แก้หลังยิงแอด) · ที่ส่งกลับไปแล้ว (รอเอเจนซี่)
                            ? `รอตรวจ ${confirmed.filter(postCheckTeamTodo).length}` + (confirmed.some(s => s.post_check === 'returned') ? ` · ส่งกลับแล้ว ${confirmed.filter(s => s.post_check === 'returned').length}` : '')
                            : [['รอทีมตรวจ', 'pending'], ['ทีมให้แก้', 'returned'], ['แก้หลังยิงแอด', 'changed']]
                                .map(([label, st]) => [label, confirmed.filter(s => s.post_check === st).length])
                                .filter(([, n]) => n > 0).map(([label, n]) => `${label} ${n}`).join(' · ')}
                    </button>
                </div>
            )}
            {platforms.length > 1 && (
                <div className="proc-platfilter">
                    <span className="proc-platfilter-lbl">แพลตฟอร์ม:</span>
                    <button type="button" className={'proc-plat-chip' + (platFilter === 'all' ? ' on' : '')}
                        onClick={() => { setPlatFilter('all'); setCtypeFilter('all'); }}>ทั้งหมด ({confirmed.length})</button>
                    {platforms.map(p => (
                        <button type="button" key={p} className={'proc-plat-chip' + (platFilter === p ? ' on' : '')}
                            onClick={() => { setPlatFilter(p); setCtypeFilter('all'); }}>
                            {p} ({confirmed.filter(s => s.platform === p).length}{quotaFor(p) ? '/' + quotaFor(p) : ''})
                        </button>
                    ))}
                </div>
            )}
            {/* แบ่งย่อยตาม Content Type ของแพลตฟอร์มนั้น */}
            {platFilter !== 'all' && subCtypes.length > 1 && (
                <div className="proc-platfilter proc-ctypefilter">
                    <span className="proc-platfilter-lbl">Content Type:</span>
                    <button type="button" className={'proc-plat-chip' + (ctypeFilter === 'all' ? ' on' : '')}
                        onClick={() => setCtypeFilter('all')}>
                        ทั้งหมด ({confirmed.filter(s => s.platform === platFilter).length}{quotaFor(platFilter) ? '/' + quotaFor(platFilter) : ''})
                    </button>
                    {subCtypes.map(ct => (
                        <button type="button" key={ct} className={'proc-plat-chip' + (ctypeFilter === ct ? ' on' : '')}
                            onClick={() => setCtypeFilter(ct)}>
                            {ct} ({confirmed.filter(s => s.platform === platFilter && s.content_type === ct).length}{quotaFor(platFilter, ct) ? '/' + quotaFor(platFilter, ct) : ''})
                        </button>
                    ))}
                </div>
            )}
        </>
    );

    // มีกลุ่มสินค้า → แบ่งเป็นกลุ่ม
    if (groups.length > 0) {
        const groupKeys = new Set(groups.map(g => g.key));
        const ungrouped = view.filter(s => !s.group_key || !groupKeys.has(s.group_key));
        const visibleGroups = groups.filter(g => view.some(s => s.group_key === g.key));
        // จำนวน KOL ต่อสินค้า: นับคนที่คัดเลือกแล้วจากรายชื่อทั้งหมด (ไม่ใช่ตามตัวกรอง · 8 ธ.ค. 2026 เดิมนับทุกคนที่ส่งมา) เทียบกับโควตาของแต่ละสินค้า
        // Platform = ที่กรองอยู่ หรือขอบเขตของผู้ดู (หน้าเอเจนซี่) · ไม่ได้กรอง = ทุก Platform ของกลุ่ม
        // หน้าเอเจนซี่: กรอง Platform = เฉพาะที่กลุ่มนี้รับ (ไม่รับ = ไม่มีความต้องการ ไม่ใช่ "ทุก Platform")
        const kolNeedsOf = g => {
            if (!conceptScope) return productKolProgress(g, subs, platFilter !== 'all' ? [platFilter] : []);
            const mine = conceptScope(g).platforms || [];
            const pl = platFilter !== 'all' ? mine.filter(p => p === platFilter) : mine;
            return pl.length ? productKolProgress(g, subs, pl) : [];
        };
        return (
            <div>
                {stageBar}
                {revBar}
                {groupBar}
                {filterBar}
                {clipBar}
                <div className="proc-tbl-scroll">
                    <div className={tblCls}>
                        {visibleGroups.map((g) => {
                            const gi = groups.indexOf(g);
                            const gs = view.filter(s => s.group_key === g.key);
                            return (
                                <div className="proc-group" key={g.key || gi}>
                                    <GroupBar group={g} gi={gi} count={gs.length} scope={conceptScope ? conceptScope(g) : null} kolNeeds={kolNeedsOf(g)}
                                        pickedProducts={prodFilter} pickableCodes={pickableCodes} onPickProduct={(code, add) => setProdFilter(v => pickProduct(v, code, add))}
                                        rev={groupRev(g)} />
                                    {procHead(showAds)}{rowsFor(gs)}
                                </div>
                            );
                        })}
                        {ungrouped.length > 0 && (
                            <div className="proc-group">
                                <div className="grp-bar"><span className="grp-no muted-bar">ไม่ระบุกลุ่ม</span><span className="grp-count">{ungrouped.length} คน</span></div>
                                {procHead(showAds)}{rowsFor(ungrouped)}
                            </div>
                        )}
                        {view.length === 0 && <div className="proc-group-empty" style={{ padding: '16px 4px' }}>ไม่มี KOL ตรงกับตัวกรอง</div>}
                    </div>
                </div>
            </div>
        );
    }

    // ไม่มีกลุ่ม → ตารางเดียว
    return (
        <div>
            {stageBar}
            {revBar}
            {groupBar}
            {filterBar}
            {clipBar}
            <div className="proc-tbl-scroll">
                <div className={tblCls}>
                    {procHead(showAds)}
                    {rowsFor(view)}
                    {view.length === 0 && <div className="proc-group-empty" style={{ padding: '16px 4px' }}>ไม่มี KOL ตรงกับตัวกรอง</div>}
                </div>
            </div>
        </div>
    );
}
